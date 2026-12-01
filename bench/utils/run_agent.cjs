"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { parseArgs } = require("node:util");
const { exportCorpus } = require("./export_agent_corpus.cjs");

const harnessRoot = path.resolve(__dirname, "..", "..");
const benchmarkRoot = path.resolve(process.env.BENCH_JAVABENCH_ROOT || path.join(harnessRoot, "..", "javabench-remaster-gold"));
const runtimeFile = path.join(harnessRoot, "src/agent/AgentRuntime.js");
const subset = path.join(benchmarkRoot, "datasets/subset100.json");
const dataset = path.join(benchmarkRoot, "datasets/gold-valid/minimum-context.jsonl");
const model = "gpt-5.4-nano";
const protocol = "unbounded-agent-v1";
const options = { fb: false, memory: false, rag: false };
const shellTools = new Set(["run_shell_command", "run_bash_script", "read_terminal_output"]);

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function readJsonl(file) {
  return fs.readFileSync(file, "utf8").split("\n").filter(line => line.trim()).map(line => JSON.parse(line));
}

function writeJsonl(file, rows) {
  fs.writeFileSync(file + ".tmp", rows.map(row => JSON.stringify(row) + "\n").join(""));
  fs.renameSync(file + ".tmp", file);
}

function loadTasks() {
  const { count, task_ids: ids } = readJson(subset);
  const rows = readJsonl(dataset);
  if (new Set(ids).size !== count || rows.length !== count || rows.some((row, index) => row.task_id !== ids[index])) {
    throw new Error("minimum-context.jsonl does not match subset100.json");
  }
  return rows.map(row => ({ ...row, projectId: row.task_id.split("/")[0] }));
}

async function scoreAndExport(samplesFile, tasks, withoutCheckstyle, testTimeout) {
  const samples = readJsonl(samplesFile);
  if (samples.length !== tasks.length || samples.some((row, i) => !row.k || row.model !== model ||
      row.protocol !== protocol || row.task_id !== tasks[i].task_id)) {
    throw new Error(`Expected ${tasks.length} unbounded agent samples in subset order.`);
  }
  const samplesDir = path.dirname(samplesFile);
  const runDir = withoutCheckstyle ? path.join(samplesDir, "without-checkstyle") : samplesDir;
  fs.mkdirSync(runDir, { recursive: true });
  const evaluationConfig = path.join(runDir, "evaluation_config.json");
  if (fs.existsSync(evaluationConfig)) {
    if (readJson(evaluationConfig).test_timeout_seconds !== (testTimeout ?? null)) {
      throw new Error("Test timeout changed. Use the timeout in evaluation_config.json to resume this run.");
    }
  } else if (testTimeout !== undefined) {
    fs.writeFileSync(evaluationConfig, JSON.stringify({ test_timeout_seconds: testTimeout }, null, 2) + "\n");
  }
  if (withoutCheckstyle) {
    fs.copyFileSync(samplesFile, path.join(runDir, "samples.jsonl"));
    if (fs.existsSync(`${samplesFile}.config.json`)) {
      fs.copyFileSync(`${samplesFile}.config.json`, path.join(runDir, "samples.jsonl.config.json"));
    }
  }
  const scoresFile = path.join(runDir, "score.json");
  const python = process.env.BENCH_PYTHON || path.join(harnessRoot, ".venv", "bin", "python");
  const scorer = path.join(harnessRoot, "bench", "score-samples.py");
  const env = { ...process.env };
  if (withoutCheckstyle) env.JAVABENCH_SKIP_CHECKSTYLE = "1";
  else delete env.JAVABENCH_SKIP_CHECKSTYLE;
  if (testTimeout !== undefined) env.JAVABENCH_TEST_TIMEOUT = String(testTimeout);
  else delete env.JAVABENCH_TEST_TIMEOUT;
  execFileSync(python, [scorer, "--root", benchmarkRoot, "--samples", samplesFile, "--output", scoresFile], { stdio: "inherit", env });
  const scores = readJson(scoresFile);
  if (scores.length !== samples.length || samples.some((row, i) => row.task_id !== scores[i].task_id)) {
    throw new Error("Expected a matching score row for every agent sample, in order");
  }
  await exportCorpus({ benchmarkRoot, harnessRoot, tasks, samples, scores, output: path.join(runDir, "memory_corpus.jsonl") });
  writeJsonl(path.join(runDir, "kv.jsonl"), samples.map(({ task_id, k }, i) => ({ task_id, k, v: scores[i] })));
}

async function generate(tasks, output) {
  process.env.BENCH_JAVABENCH_ROOT = benchmarkRoot;
  process.env.BENCH_SUBSET = subset;
  const vscode = require(path.join(harnessRoot, "bench/register-shim"));
  const adapter = require(path.join(harnessRoot, "bench/javabench-adapter"));
  const settings = require(path.join(harnessRoot, "bench/settings"));
  const { ChatClient } = require(path.join(harnessRoot, "bench/chat-client"));
  const { buildPrompt, configFor } = require(path.join(harnessRoot, "bench/agent-driver"));
  const { AgentRuntime } = require(runtimeFile);
  const { ContextCollector } = require(path.join(harnessRoot, "src/agent/ContextCollector"));
  const { ToolExecutor } = require(path.join(harnessRoot, "src/agent/ToolExecutor"));
  const { DiffNormalizer } = require(path.join(harnessRoot, "src/memory/DiffNormalizer"));

  if (!settings.apiKey) throw new Error("Set OPENAI_API_KEY or BENCH_API_KEY in the environment");

  class FileTools extends ToolExecutor {
    getToolDefinitions() {
      return super.getToolDefinitions().filter(tool => !shellTools.has(tool.function.name));
    }

    async executeToolCall(call, hooks) {
      try {
        if (!this.getToolDefinitions().some(tool => tool.function.name === call.function?.name)) {
          throw new Error("Tool unavailable in this run");
        }
        return await super.executeToolCall(call, hooks);
      } catch (error) {
        if (["ENOSPC", "EACCES", "EROFS"].includes(error.code)) throw error;
        return { summary: error.message, toolMessage: {
          role: "tool", tool_call_id: call.id, content: JSON.stringify({ error: error.message }),
        } };
      }
    }
  }

  const existing = fs.existsSync(output) ? readJsonl(output) : [];
  if (existing.some((row, i) => row.model !== model || row.protocol !== protocol || !row.k || row.task_id !== tasks[i]?.task_id)) {
    throw new Error("Saved samples differ from this agent run. Choose a new output file.");
  }
  const configFile = `${output}.config.json`;
  const config = {
    protocol, model, endpoint: settings.endpoint, temperature: settings.temperature,
    max_completion_tokens: settings.maxTokens,
    max_active_file_chars: settings.maxActiveFileChars,
    max_context_file_chars: settings.maxFileChars,
    fb: 0, mem: 0, rag: 0, iteration_budget: null,
    agent_runtime_sha256: createHash("sha256").update(fs.readFileSync(runtimeFile)).digest("hex"),
    dataset_sha256: createHash("sha256").update(fs.readFileSync(dataset)).digest("hex"),
    task_ids: readJson(subset).task_ids,
  };
  if (fs.existsSync(configFile)) {
    if (JSON.stringify(readJson(configFile).config) !== JSON.stringify(config)) {
      throw new Error("Agent or dataset settings changed. Use the saved settings or choose a new output file.");
    }
  } else {
    fs.writeFileSync(`${configFile}.tmp`, JSON.stringify({ config }, null, 2) + "\n");
    fs.renameSync(`${configFile}.tmp`, configFile);
  }

  for (let index = existing.length; index < tasks.length; index += 1) {
    const task = tasks[index];
    console.log(`[${index + 1}/${tasks.length}] ${task.task_id}`);
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "javabench-agent-"));
    try {
      const workspace = path.join(scratch, "workspace");
      const { targetPath } = adapter.materializeWorkspace(task, workspace);
      const before = fs.readFileSync(targetPath, "utf8");
      vscode.__harness.resetConfig();
      const agentConfig = configFor(options, { runDir: scratch, model, baseUrl: settings.endpoint });
      delete agentConfig["aiAgentAssistant.agent.maxIterations"];
      vscode.__harness.setConfig(agentConfig);
      vscode.__harness.setWorkspaceRoot(workspace);
      vscode.__harness.setActiveFile(targetPath);
      const channel = vscode.window.createOutputChannel("bench");
      const client = new ChatClient({ model });
      const runtime = new AgentRuntime({
        contextCollector: new ContextCollector(channel),
        openRouterClient: client,
        toolExecutor: new FileTools(channel),
        outputChannel: channel,
      });
      const prompt = buildPrompt(task, options);
      const result = await runtime.runTurn({
        prompt, history: [], unbounded: true,
        onStatus: status => console.log(`  ${status}`),
      });
      if (result.status !== "completed") throw new Error(`Unexpected agent status: ${result.status}`);

      const after = fs.readFileSync(targetPath, "utf8");
      const { rawDiff, methods } = new DiffNormalizer().buildQuery([{
        path: task.target, originalContent: before, proposedContent: after,
      }]);
      const sample = {
        task_id: task.task_id,
        target: task.target,
        protocol,
        prompt,
        completion: await adapter.readCompletion(workspace, task.target),
        model,
        llm_calls: client.stats.requests,
        k: { summary: result.assistantMessage, rawDiff, methods },
      };
      fs.appendFileSync(output, JSON.stringify(sample) + "\n", { flush: true });
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }
  console.log(`Saved ${tasks.length} agent samples to ${output}`);
}

async function main() {
  const { values } = parseArgs({ options: {
    output: { type: "string", default: path.join(harnessRoot, "runs/gpt54nano-agent-unbounded-subset100/samples.jsonl") },
    limit: { type: "string" },
    score: { type: "boolean" },
    "without-checkstyle": { type: "boolean" },
    "test-timeout": { type: "string" },
  } });
  if (values["without-checkstyle"] && !values.score) throw new Error("--without-checkstyle requires --score");
  const timeout = values["test-timeout"] === undefined ? undefined : Number(values["test-timeout"]);
  if (timeout !== undefined && (!values.score || !Number.isSafeInteger(timeout) || timeout < 1)) {
    throw new Error("--test-timeout requires --score and a positive number of seconds");
  }
  const output = path.resolve(values.output);
  const lock = output + ".lock";
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const fd = fs.openSync(lock, "wx");
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    fs.closeSync(fd);
    fs.rmSync(lock, { force: true });
  };
  const onInterrupt = () => { release(); process.exit(130); };
  const onTerminate = () => { release(); process.exit(143); };
  try {
    fs.writeFileSync(fd, `${process.pid}\n`);
    process.once("SIGINT", onInterrupt);
    process.once("SIGTERM", onTerminate);
    const tasks = loadTasks();
    const limit = values.limit === undefined ? tasks.length : Number(values.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > tasks.length) throw new Error("Invalid --limit");
    const selected = tasks.slice(0, limit);
    if (values.score) await scoreAndExport(output, selected, values["without-checkstyle"], timeout);
    else await generate(selected, output);
  } finally {
    process.off("SIGINT", onInterrupt);
    process.off("SIGTERM", onTerminate);
    release();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
