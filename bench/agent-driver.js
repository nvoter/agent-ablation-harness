"use strict";

// Runs ONE JavaBench task under ONE ablation config, fully headless.
// Requires register-shim to have been loaded by the entrypoint BEFORE this file
// pulls in any src/* module.

require("./register-shim");

const path = require("path");
const { execFile } = require("child_process");

const vscode = require("./vscode-shim");
const { ContextCollector } = require("../src/agent/ContextCollector");
const { ChatClient } = require("./chat-client");
const settings = require("./settings");
const fs = require("fs");
const { ToolExecutor } = require("../src/agent/ToolExecutor");
const { AgentRuntime } = require("../src/agent/AgentRuntime");
const { MemoryManager } = require("../src/memory/MemoryManager");
const adapter = require("./javabench-adapter");


// Tools that provide compiler / shell feedback.
// When fb = false, they are hidden from the agent.
const FEEDBACK_TOOLS = new Set([
  "run_shell_command",
  "run_bash_script",
  "read_terminal_output",
]);



function buildPrompt(task, axes, command = "mvn compile -B -DskipTests=true -Dmaven.test.skip=true") {
  const lines = [
    `Implement the Java class in the active file: ${task.target}.`,
    `Replace every \`// TODO\` with a correct implementation so the class is complete and compiles.`,
    `Keep the package declaration, import statements, and all class/field/method signatures EXACTLY as given.`,
    `Do NOT add, remove, or change import statements — the grader keeps the Solution prefix and discards generated imports, so any symbol needing a new import will fail.`,
    `Write the COMPLETE final class back to the active file using the replace_active_file tool (one call, full file).`,
  ];

  if (axes.fb) {
    lines.push(
      `You may run \`${command}\` to check compilation and fix errors. Only edit the active target file. Do NOT run tests.`
    );
  } else {
    lines.push(
      `Compiler feedback is not available. Do not run shell commands; produce the implementation directly.`
    );
  }

  return lines.join("\n");
}


function configFor(axes, { runDir, model, baseUrl }) {
  // Keys are read via:
  // getConfiguration("aiAgentAssistant").get("<key>")
  //
  // Therefore the shim stores them under the
  // "aiAgentAssistant." prefix.

  const P = "aiAgentAssistant.";

  const raw = {
    "execution.autoApplyFileChanges": true,
    "execution.requireConfirmation": false,
    "execution.commandTimeoutMs": settings.compileTimeoutMs,

    "openRouter.model": model,
    "openRouter.baseUrl": baseUrl,
    "openRouter.requestTimeoutMs": 180000,

    // Independent experimental factor:
    // budget = 3 or 8
    "agent.maxIterations": axes.budget,

    // QKV memory factor
    "memory.enabled": !!axes.memory,
    "memory.storagePath": path.join(
      runDir,
      "memory-store.json"
    ),

    "memory.java.enabled": true,

    // Classes are not compiled in the agent workspace by default.
    "memory.java.bytecodeProbe": "off",

    "memory.rerank.enabled": true,

    // RAG factor
    "context.maxImportedFiles": axes.rag ? 8 : 0,
    "context.maxTests": 0, // grading tests are never in the workspace
    "context.maxActiveFileChars": settings.maxActiveFileChars,
    "context.maxFileChars": settings.maxFileChars,

    // Benchmark workspaces are ephemeral —
    // don't write JSONL session logs there.
    "logging.enabled": false,
  };

  const out = {};

  for (const [k, v] of Object.entries(raw)) {
    out[P + k] = v;
  }

  return out;
}


function compileProbe(workspaceRoot) {
  const command = adapter.compileCommand(workspaceRoot);
  return new Promise(resolve => {
    execFile(command.executable, command.args, {
      cwd: workspaceRoot, timeout: settings.compileTimeoutMs,
      maxBuffer: 32 * 1024 * 1024, env: process.env,
    }, (error, stdout, stderr) => resolve({
      ok: !error, stdout: stdout || "", stderr: stderr || "",
      commandText: [command.executable, ...command.args].join(" "),
    }));
  });
}


async function runTask({
  task,
  axes,
  runDir,
  model,
  baseUrl,
  apiKey,
  logger,
}) {
  const log = logger || (() => {});

  const safeId = task.task_id.replace(
    /[^\w.-]+/g,
    "_"
  );

  const workspaceRoot = path.join(
    runDir,
    "work",
    safeId
  );

  const { targetPath } =
    adapter.materializeWorkspace(
      task,
      workspaceRoot
    );


  // --------------------------------------------------
  // Configure experiment
  // --------------------------------------------------

  vscode.__harness.resetConfig();

  vscode.__harness.setConfig(
    configFor(
      axes,
      {
        runDir,
        model,
        baseUrl,
      }
    )
  );

  vscode.__harness.setWorkspaceRoot(
    workspaceRoot
  );

  vscode.__harness.setActiveFile(
    targetPath
  );


  // --------------------------------------------------
  // Initialize agent components
  // --------------------------------------------------

  const outputChannel =
    vscode.window.createOutputChannel(
      "bench"
    );

  const traceDir = path.join(runDir, "traces");
  fs.mkdirSync(traceDir, { recursive: true });
  const tracePath = path.join(traceDir, safeId + ".jsonl");
  const openRouterClient = new ChatClient({ model, baseUrl, apiKey, tracePath });

  const memoryManager =
    new MemoryManager(
      outputChannel
    );

  const toolExecutor =
    new ToolExecutor(
      outputChannel,
      memoryManager
    );

  const contextCollector =
    new ContextCollector(
      outputChannel
    );


  // --------------------------------------------------
  // Compiler-feedback factor
  //
  // fb = false:
  // shell / terminal tools are unavailable.
  //
  // fb = true:
  // agent can invoke compileJava and inspect
  // compiler output.
  //
  // IMPORTANT:
  // this no longer affects iteration budget.
  // --------------------------------------------------

  if (!axes.fb) {
    const originalGetToolDefinitions =
      toolExecutor.getToolDefinitions.bind(
        toolExecutor
      );

    toolExecutor.getToolDefinitions = () =>
      originalGetToolDefinitions().filter(
        (tool) =>
          !FEEDBACK_TOOLS.has(
            tool.function &&
              tool.function.name
          )
      );
  }


  // Enforce disabled tools during execution too; a hallucinated shell call
  // must not bypass the feedback factor. Tool mistakes consume budget normally.
  let toolErrors = 0;
  const execute = toolExecutor.executeToolCall.bind(toolExecutor);
  toolExecutor.executeToolCall = async (call, hooks) => {
    try {
      const allowed = new Set(toolExecutor.getToolDefinitions().map(t => t.function.name));
      if (!allowed.has(call.function?.name)) throw new Error("Tool unavailable in this configuration");
      return await execute(call, hooks);
    } catch (error) {
      if (["ENOSPC", "EACCES", "EROFS"].includes(error.code)) throw error;
      toolErrors++;
      return { ok: false, summary: String(error.message), toolMessage: {
        role: "tool", tool_call_id: call.id, content: JSON.stringify({ error: String(error.message) }),
      } };
    }
  };

  const runtime =
    new AgentRuntime({
      contextCollector,
      openRouterClient,
      toolExecutor,
      outputChannel,
    });


  // --------------------------------------------------
  // Independent iteration-budget factor
  // --------------------------------------------------

  const iterationLimit =
    axes.budget;

  const compile = adapter.compileCommand(workspaceRoot);
  const prompt = buildPrompt(task, axes, [compile.executable, ...compile.args].join(" "));


  const onToolEvent = () => {};

  const onStatus = () => {};


  // --------------------------------------------------
  // Run agent
  // --------------------------------------------------

  let status = "unknown";
  let errorMessage = null;

  try {
    let result =
      await runtime.runTurn({
        prompt,
        history: [],
        iterationLimit,
        onStatus,
        onToolEvent,
      });

    status =
      result
        ? result.status
        : "unknown";
  } catch (e) {
    errorMessage =
      e && e.message
        ? e.message
        : String(e);

    // llama-server returns HTTP 500 when a model emits malformed JSON for a
    // tool call. The response body identifies this specific model-output
    // failure, so record it as an unsuccessful agent attempt rather than
    // aborting an entire experiment. Other API errors remain infrastructure
    // failures and must stop the run.
    if (/Failed to parse tool call arguments as JSON/i.test(errorMessage)) {
      status = "invalidModelToolCall";
      log(`[task ${task.task_id}] ${status}: ${errorMessage.slice(0, 300)}`);
    } else {
      status = "error";
      throw e;
    }
  }


  // --------------------------------------------------
  // Memory compile-probe
  //
  // IMPORTANT:
  // this is independent of BOTH:
  //
  //   fb
  //   budget
  //
  // Even with fb = false, memory may perform one
  // post-agent compile probe to populate Value.
  //
  // The result is stored in memory but is NOT
  // returned to the agent during the current task.
  // --------------------------------------------------

  if (axes.memory) {
    try {
      const probe =
        await compileProbe(workspaceRoot);

      if (!probe.ok) probe.stderr += "\njava.lang.RuntimeException: Compile probe failed (nonzero exit or timeout)\n";
      await memoryManager.maybeRecordTestOutput({
        commandText: probe.commandText,

        stdout:
          probe.stdout,

        stderr:
          probe.stderr,
      });
    } catch (e) {
      log(
        `[task ${task.task_id}] memory probe failed: ${
          e && e.message
            ? e.message
            : String(e)
        }`
      );
    }
  }


  // --------------------------------------------------
  // Read final generated class
  // --------------------------------------------------

  const completion =
    await adapter.readCompletion(
      workspaceRoot,
      task.target
    );


  return {
    sample: {
      task_id:
        task.task_id,

      target:
        task.target,

      prompt,

      completion,
    },

    meta: {
      status,

      errorMessage,

      llmCalls: openRouterClient.stats.requests,
      memoryEntries: (await memoryManager.store.getEntries()).length,
      apiStats: openRouterClient.stats,
      toolErrors,
      tracePath,
      budgetExhausted: status === "needsContinuation",

      workspaceRoot,

      fb:
        !!axes.fb,

      budget:
        axes.budget,

      memory:
        !!axes.memory,

      rag:
        !!axes.rag,
    },
  };
}


module.exports = {
  runTask,
  configFor,
  buildPrompt,
  compileProbe,
};
