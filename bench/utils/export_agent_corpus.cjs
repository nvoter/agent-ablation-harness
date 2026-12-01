"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

function getDiff(scratch, target, original, proposed) {
  const before = path.join(scratch, "before.java");
  const after = path.join(scratch, "after.java");
  fs.writeFileSync(before, original);
  fs.writeFileSync(after, proposed);
  const result = spawnSync("diff", ["-u", "-L", `a/${target}`, "-L", `b/${target}`, before, after], {
    encoding: "utf8", maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && result.status !== 1) throw new Error(`diff failed: ${result.stderr}`);
  return result.stdout;
}

function getDiagnostics(score, parser) {
  const log = fs.readFileSync(score.log_path, "utf8");
  const marker = "\n--- TEST ---\n";
  const boundary = log.indexOf(marker);
  if (boundary === -1) throw new Error(`Missing diagnostics separator: ${score.log_path}`);
  const compiler = log.slice(0, boundary);
  const tests = log.slice(boundary + marker.length);
  const compileSuccess = score.can_replace ? score.compile_errors === 0 && score.compile_returncodes?.length > 0 &&
    score.compile_returncodes.every(code => code === 0) : null;
  const ranTests = score.can_replace && Number.isInteger(score.test_returncode);
  const timedOut = ranTests && score.test_returncode === 124 && score.test_report_error?.startsWith("Test command timed out");
  const [passed, total] = score.test_result;
  const hasTestCounts = ranTests && !score.test_report_error && (total > 0 || score.skipped_tests > 0);
  const compileFailures = score.can_replace ? parser.parse(compiler).failures : [];
  const testFailures = ranTests ? parser.parse(tests).failures : [];
  const failures = [...compileFailures, ...testFailures].filter(failure => !failure.source);
  return {
    compile_success: compileSuccess,
    compile_errors: compileSuccess === false ? compileFailures : [],
    compile_error_count: score.can_replace ? score.compile_errors : null,
    compile_diagnostics: score.can_replace ? compiler : null,
    compile_returncodes: score.can_replace ? score.compile_returncodes : [],
    can_replace: score.can_replace,
    evaluation_error: score.can_replace ? null : "The evaluator could not substitute the candidate class",
    has_todo: score.has_todo,
    test_status: timedOut ? "timed_out" : ranTests ? (score.test_success ? "passed" : "failed") : "not_run",
    tests_passed: hasTestCounts ? passed : null,
    tests_failed: hasTestCounts ? total - passed : null,
    tests_skipped: ranTests ? score.skipped_tests : null,
    test_returncode: ranTests ? score.test_returncode : null,
    test_report_error: ranTests ? score.test_report_error : null,
    test_errors: ranTests ? testFailures : null,
    test_diagnostics: ranTests ? tests : null,
    exception_types: [...new Set(failures.map(failure => failure.exception))],
    stack_traces: failures.filter(failure => failure.frames.length),
  };
}

async function exportCorpus({ benchmarkRoot, harnessRoot, tasks, samples, scores, output }) {
  process.env.BENCH_JAVABENCH_ROOT = benchmarkRoot;
  process.env.BENCH_SUBSET = path.join(benchmarkRoot, "datasets/subset100.json");
  const vscode = require(path.join(harnessRoot, "bench/register-shim"));
  const adapter = require(path.join(harnessRoot, "bench/javabench-adapter"));
  const { JavaEnricher } = require(path.join(harnessRoot, "src/memory/JavaEnricher"));
  const { StackTraceParser } = require(path.join(harnessRoot, "src/memory/StackTraceParser"));
  const enricher = new JavaEnricher();
  const stackParser = new StackTraceParser();
  const byId = new Map(tasks.map((task, index) => [task.task_id, { task, index }]));
  const findFiles = vscode.workspace.findFiles;
  const withoutTests = "**/{test,tests}/**";
  vscode.workspace.findFiles = (include, exclude, limit) =>
    findFiles(include, exclude ? `{${exclude},${withoutTests}}` : withoutTests, limit);

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "javabench-corpus-"));
  const temporaryOutput = `${output}.tmp`;
  try {
    const fd = fs.openSync(temporaryOutput, "w");
    try {
      for (const [position, sample] of samples.entries()) {
        const selected = byId.get(sample.task_id);
        if (!selected || sample.target !== selected.task.target) throw new Error(`Unknown sample: ${sample.task_id}`);
        const { task, index } = selected;
        const workspace = path.join(benchmarkRoot, "projects", `${task.projectId}-Solution`);
        const file = adapter.targetAbsPath(workspace, task.target);
        const canonical = fs.readFileSync(file, "utf8");
        const skeleton = adapter.stripFence(task.code);
        const prefix = canonical.indexOf("public");
        const start = skeleton.indexOf("public");
        if (prefix < 0 || start < 0) throw new Error(`Cannot reconstruct source: ${task.task_id}`);
        // Use the exact source written by javabench-adapter.materializeWorkspace.
        const original = canonical.slice(0, prefix) + skeleton.slice(start);
        const fenceStart = "```java\n";
        const fenceEnd = "\n```\n";
        if (!sample.completion.startsWith(fenceStart) || !sample.completion.endsWith(fenceEnd)) {
          throw new Error(`Unexpected agent completion format: ${task.task_id}`);
        }
        const proposed = sample.completion.slice(fenceStart.length, -fenceEnd.length);
        const target = path.relative(workspace, file);
        vscode.__harness.setWorkspaceRoot(workspace);
        const context = await enricher.enrichChanges([{
          path: target, originalContent: original, proposedContent: proposed,
        }]);
        const record = {
          record_id: `K${String(index + 1).padStart(3, "0")}`,
          task_id: task.task_id,
          task_description: sample.prompt,
          protocol: sample.protocol,
          model: sample.model,
          llm_calls: sample.llm_calls,
          change_summary: sample.k.summary,
          original_code: original,
          diff: getDiff(scratch, target, original, proposed),
          changed_methods: context.affectedMethods,
          call_context: { callers: context.callers, callees: context.callees },
          bytecode_features: null,
          ...getDiagnostics(scores[position], stackParser),
        };
        fs.writeFileSync(fd, JSON.stringify(record) + "\n");
      }
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporaryOutput, output);
  } finally {
    vscode.workspace.findFiles = findFiles;
    fs.rmSync(temporaryOutput, { force: true });
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  console.log(`Saved ${samples.length} history records to ${output}`);
}

module.exports = { exportCorpus };
