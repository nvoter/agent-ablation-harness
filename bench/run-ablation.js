"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const settings = require("./settings");
const adapter = require("./javabench-adapter");
const { CONFIGS } = require("./configs");
const { runTask } = require("./agent-driver");
const { ChatClient } = require("./chat-client");
const argv = new Set(process.argv.slice(2));
for (const arg of argv) if (!["--check", "--probe", "--generate-only", "--score-only"].includes(arg)) throw new Error(`Unknown option: ${arg}`);
if (argv.has("--generate-only") && argv.has("--score-only")) throw new Error("Choose generation or scoring, not both");
function atomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + ".tmp", JSON.stringify(value, null, 2) + "\n");
  fs.renameSync(file + ".tmp", file);
}
function fingerprint(dir) {
  const hash = crypto.createHash("sha256");
  function visit(root, relative = "") {
    for (const entry of fs.readdirSync(root, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".backup-qwen-") || ["node_modules", "JavaBench", "experiments", "runs", "output", ".venv", ".git"].includes(entry.name)) continue;
      const rel = path.join(relative, entry.name), full = path.join(root, entry.name);
      if (entry.isDirectory()) visit(full, rel);
      else if (entry.isFile() && /\.(js|py)$/.test(entry.name)) hash.update(rel).update(fs.readFileSync(full));
    }
  }
  visit(dir);
  return hash.digest("hex");
}
function isCompiled(row) {
  return row?.compile_errors === 0 && Array.isArray(row.compile_returncodes) && row.compile_returncodes.length > 0 && row.compile_returncodes.every(n => n === 0);
}
function isPass(row) {
  return isCompiled(row) && row.can_replace === true && row.has_todo === false &&
    row.test_returncode === 0 && !row.test_report_error && row.test_success === true &&
    row.test_result?.[1] > 0 && row.test_result[0] === row.test_result[1];
}
function subset() {
  let tasks = adapter.loadSubsetTasks();
  if (process.env.BENCH_TASK_LIMIT) {
    const limit = Number(process.env.BENCH_TASK_LIMIT);
    if (!Number.isInteger(limit) || limit < 1) throw new Error("BENCH_TASK_LIMIT must be a positive integer");
    tasks = tasks.slice(0, limit);
  }
  return tasks;
}
function preflight(tasks) {
  if (Number(process.versions.node.split(".")[0]) < 20) throw new Error("Node.js >=20 required");
  if (process.env.BENCH_JAVA_HOME) {
    process.env.JAVA_HOME = process.env.BENCH_JAVA_HOME;
    process.env.PATH = path.join(process.env.JAVA_HOME, "bin") + path.delimiter + process.env.PATH;
  }
  // -version usually writes to stderr, so query a property on stdout/stderr instead.
  const cp = require("child_process").spawnSync("java", ["-XshowSettings:properties", "-version"], { encoding: "utf8" });
  const info = cp.stdout + cp.stderr;
  if (!/java\.specification\.version\s*=\s*21\b/.test(info)) throw new Error("Use JDK 21 for all three validated projects (set JAVA_HOME/BENCH_JAVA_HOME)");
  execFileSync("mvn", ["-version"], { stdio: "ignore" });
  execFileSync(settings.python, ["-c", "import click,pandas,tree_sitter,tree_sitter_languages"], { stdio: "inherit" });
  for (const file of ["evaluation.py", "app/test_env.py"]) if (!fs.existsSync(path.join(settings.jbRoot, file))) throw new Error(`Missing evaluator: ${file}`);
  const gold = JSON.parse(fs.readFileSync(path.join(settings.jbRoot, "datasets", "gold_validation.json"), "utf8"));
  if (!gold.validation_version || !gold.evaluation) throw new Error("Need a fresh gold-validation report");
  const valid = new Set(gold.valid_task_ids);
  for (const task of tasks) {
    if (!valid.has(task.task_id)) throw new Error(`Task not gold-validated: ${task.task_id}`);
    for (const project of [task.projectId, task.projectId + "-Solution"]) {
      if (!fs.existsSync(adapter.targetAbsPath(path.join(settings.jbRoot, "projects", project), task.target))) throw new Error(`Missing target: ${project}/${task.target}`);
    }
  }
  console.log(`Preflight OK: ${tasks.length} gold-valid tasks; Node ${process.version}; Java 21; Maven; Python`);
}
async function probe() {
  const client = new ChatClient();
  const result = await client.createChatCompletion({
    messages: [{ role: "user", content: 'Call bench_ping with value "ok". Do not write code.' }],
    tools: [{ type: "function", function: { name: "bench_ping", description: "Verify tool calling",
      parameters: { type: "object", properties: { value: { type: "string", enum: ["ok"] } }, required: ["value"] } } }],
    toolChoice: { type: "function", function: { name: "bench_ping" } },
  });
  const call = result.choices[0].message.tool_calls?.[0];
  if (call?.function?.name !== "bench_ping" || JSON.parse(call.function.arguments).value !== "ok") throw new Error("Model/server did not return a valid tool_call. Enable the model's tool/chat template on the server.");
  console.log("Model API and tool calling OK", client.stats);
}
function scoreConfig(samples, score) {
  const env = { ...process.env };
  if (settings.skipCheckstyle) env.JAVABENCH_SKIP_CHECKSTYLE = "1";
  else delete env.JAVABENCH_SKIP_CHECKSTYLE;
  if (settings.testTimeoutSecs) env.JAVABENCH_TEST_TIMEOUT = String(settings.testTimeoutSecs);
  else delete env.JAVABENCH_TEST_TIMEOUT;
  execFileSync(settings.python, [path.join(__dirname, "score-samples.py"), "--root", settings.jbRoot,
    "--samples", samples, "--output", score], { stdio: "inherit", env });
  return JSON.parse(fs.readFileSync(score, "utf8"));
}
async function main() {
  const tasks = subset();
  preflight(tasks);
  if (argv.has("--check")) return;
  if (argv.has("--probe")) return probe();
  const only = (process.env.BENCH_ONLY || "").split(",").filter(Boolean);
  for (const name of only) if (!CONFIGS.some(c => c.name === name)) throw new Error(`Unknown config: ${name}`);
  const configs = only.length ? CONFIGS.filter(c => only.includes(c.name)) : CONFIGS;
  const manifest = { version: 4, model: settings.model, endpoint: settings.endpoint,
    temperature: settings.temperature, maxTokens: settings.maxTokens,
    maxActiveFileChars: settings.maxActiveFileChars,
    maxFileChars: settings.maxFileChars, compileTimeoutMs: settings.compileTimeoutMs,
    skipCheckstyle: settings.skipCheckstyle, testTimeoutSecs: settings.testTimeoutSecs,
    sourceHash: fingerprint(path.join(__dirname, "..", "src")) + fingerprint(__dirname),
    evaluatorHash: crypto.createHash("sha256").update(fs.readFileSync(path.join(settings.jbRoot, "evaluation.py")))
      .update(fs.readFileSync(path.join(settings.jbRoot, "app", "test_env.py"))).digest("hex"),
    taskHash: crypto.createHash("sha256").update(JSON.stringify(tasks)).digest("hex"),
    taskIds: tasks.map(t => t.task_id), configs: CONFIGS,
  };
  fs.mkdirSync(settings.resultsDir, { recursive: true });
  const manifestPath = path.join(settings.resultsDir, "manifest.json");
  if (fs.existsSync(manifestPath)) {
    if (JSON.stringify(JSON.parse(fs.readFileSync(manifestPath))) !== JSON.stringify(manifest)) throw new Error("Experiment settings/code/dataset changed. Use a new BENCH_RESULTS_DIR.");
  } else atomic(manifestPath, manifest);
  const resultsPath = path.join(settings.resultsDir, "results.json");
  const results = fs.existsSync(resultsPath) ? JSON.parse(fs.readFileSync(resultsPath)) :
    { model: settings.model, baseUrl: settings.endpoint, createdAt: new Date().toISOString(), configs: {} };
  console.log(`Model=${settings.model}; configs=${configs.length}; tasks=${tasks.length}; results=${settings.resultsDir}`);
  for (const config of configs) {
    const dir = path.join(settings.resultsDir, config.name);
    fs.mkdirSync(dir, { recursive: true });
    const checkpointDir = path.join(dir, "checkpoints");
    fs.mkdirSync(checkpointDir, { recursive: true });
    const memoryPath = path.join(dir, "memory-store.json");
    const records = [];
    let gap = false;
    for (let i = 0; i < tasks.length; i++) {
      const file = path.join(checkpointDir, `${String(i).padStart(4, "0")}.json`);
      if (!fs.existsSync(file)) { gap = true; continue; }
      if (gap) throw new Error("Checkpoint gap; use a new results directory");
      const record = JSON.parse(fs.readFileSync(file));
      if (record.sample.task_id !== tasks[i].task_id) throw new Error("Checkpoint task mismatch");
      records.push(record);
    }
    if (!argv.has("--score-only")) {
      // Roll back memory changed by any uncommitted/interrupted task.
      atomic(memoryPath, records.at(-1)?.memoryAfter || { version: 1, entries: [] });
      for (let i = records.length; i < tasks.length; i++) {
        const task = tasks[i], safeId = task.task_id.replace(/[^\w.-]+/g, "_");
        const workspace = path.join(dir, "work", safeId);
        fs.rmSync(workspace, { recursive: true, force: true });
        console.log(`[${config.name}] ${i + 1}/${tasks.length}: ${task.task_id}`);
        const started = Date.now();
        try {
          const { sample, meta } = await runTask({ task, axes: config.axes, runDir: dir,
            model: settings.model, baseUrl: settings.endpoint, apiKey: settings.apiKey, logger: console.log });
          const memoryAfter = JSON.parse(fs.readFileSync(memoryPath));
          const record = { sample, meta: { task_id: task.task_id, ...meta, ms: Date.now() - started }, memoryAfter };
          atomic(path.join(checkpointDir, `${String(i).padStart(4, "0")}.json`), record);
          records.push(record);
        } finally { fs.rmSync(workspace, { recursive: true, force: true }); }
        fs.writeFileSync(path.join(dir, "samples.jsonl"), records.map(r => JSON.stringify(r.sample)).join("\n") + "\n");
      }
    }
    if (records.length !== tasks.length) throw new Error(`Incomplete generation for ${config.name}: ${records.length}/${tasks.length}`);
    const samples = path.join(dir, "samples.jsonl");
    fs.writeFileSync(samples, records.map(r => JSON.stringify(r.sample)).join("\n") + "\n");
    if (argv.has("--generate-only")) continue;
    const scored = scoreConfig(samples, path.join(dir, "score.json"));
    if (scored.length !== tasks.length) throw new Error("Incomplete scoring; no rates were computed");
    const compiled = scored.filter(isCompiled).length, passed = scored.filter(isPass).length;
    results.configs[config.name] = { axes: config.axes, compiled, passed, total: tasks.length,
      compileRate: compiled / tasks.length, passAt1: passed / tasks.length,
      perTask: scored.map(row => ({ ...row, compiled: isCompiled(row), pass: isPass(row) })),
      meta: records.map(r => r.meta),
    };
    atomic(resultsPath, results);
    console.log(`[${config.name}] compile=${compiled}/${tasks.length}; pass@1=${passed}/${tasks.length}`);
  }
}
if (require.main === module) {
  fs.mkdirSync(settings.resultsDir, { recursive: true });
  const lock = path.join(settings.resultsDir, ".run.lock");
  let fd;
  try { fd = fs.openSync(lock, "wx"); fs.writeSync(fd, String(process.pid)); }
  catch { console.error(`Run lock exists: ${lock}. Check for a running process before removing a stale lock.`); process.exit(1); }
  main().catch(error => { console.error(error); process.exitCode = 1; })
    .finally(() => { fs.closeSync(fd); fs.unlinkSync(lock); });
}
module.exports = { isPass, isCompiled, probe, preflight, fingerprint, atomic };
