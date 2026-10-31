"use strict";
// Offline fixture: agent wiring, all factors, Maven paths, nested test handling.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "bench-smoke-"));
process.env.BENCH_SUBSET = path.join(root, "subset.json");
process.env.BENCH_JAVABENCH_ROOT = path.join(root, "JavaBench");
const relative = "module/src/main/java/demo/A.java";
const id = "PA04/" + relative;
fs.writeFileSync(process.env.BENCH_SUBSET, JSON.stringify({ task_ids: [id] }));
function write(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }
const project = path.join(process.env.BENCH_JAVABENCH_ROOT, "projects", "PA04-Solution");
write(path.join(project, "pom.xml"), "<project/>");
write(path.join(project, relative), "package demo;\nimport demo.Helper;\npublic class A { public int f() { return 1; } }\n");
write(path.join(project, "module/src/main/java/demo/Helper.java"), "package demo; public class Helper {}\n");
write(path.join(project, "module/src/test/java/Hidden.java"), "GRADING_SECRET");
write(path.join(project, "module/target/surefire-reports/TEST-hidden.xml"), "GRADING_SECRET");
const dataset = path.join(process.env.BENCH_JAVABENCH_ROOT, "datasets/minimum-context/data-PA04.jsonl");
write(dataset, JSON.stringify({ task_id: id, target: relative, code: "```java\npackage demo;\npublic class A { public int f() { // TODO\nreturn 0; } }\n```", code_context: "" }) + "\n");
require("./register-shim");
const vscode = require("./vscode-shim");
const adapter = require("./javabench-adapter");
const { CONFIGS } = require("./configs");
const { configFor, buildPrompt } = require("./agent-driver");
const { ContextCollector } = require("../src/agent/ContextCollector");
async function main() {
  assert.equal(CONFIGS.length, 16);
  assert.equal(new Set(CONFIGS.map(c => c.name)).size, 16);
  const task = adapter.loadSubsetTasks()[0];
  const ws = adapter.materializeWorkspace(task, path.join(root, "workspace"));
  assert.equal(ws.targetPath, path.join(ws.workspaceRoot, relative));
  assert(fs.readFileSync(ws.targetPath, "utf8").includes("import demo.Helper;"));
  assert(fs.readFileSync(ws.targetPath, "utf8").includes("// TODO"));
  assert(!fs.existsSync(path.join(ws.workspaceRoot, "module/src/test")));
  assert(!fs.existsSync(path.join(ws.workspaceRoot, "module/target")));
  assert.equal(adapter.compileCommand(ws.workspaceRoot).executable, "mvn");
  assert.throws(() => adapter.targetAbsPath(root, "../../../../escape/src/main/java/A.java"));
  vscode.__harness.setWorkspaceRoot(ws.workspaceRoot);
  vscode.__harness.setActiveFile(ws.targetPath);
  for (const config of CONFIGS) {
    vscode.__harness.resetConfig();
    const raw = configFor(config.axes, { runDir: root, model: "test", baseUrl: "http://invalid" });
    vscode.__harness.setConfig(raw);
    assert.equal(raw["aiAgentAssistant.agent.maxIterations"], config.axes.budget);
    assert.equal(raw["aiAgentAssistant.memory.enabled"], config.axes.memory);
    assert.equal(raw["aiAgentAssistant.context.maxTests"], 0);
    const context = await new ContextCollector().collectContext("implement");
    assert.equal(context.tests.length, 0);
    if (!config.axes.rag) assert.equal(context.imports.length, 0);
    else assert.equal(context.imports.length, 1);
    if (config.axes.fb) assert(buildPrompt(task, config.axes).includes("mvn compile"));
  }
  assert((await adapter.readCompletion(ws.workspaceRoot, task.target)).startsWith("```java\n"));
  console.log("SMOKE OK: 16 configs; nested Maven paths; imports; hidden tests/artifacts; RAG; budgets; no model calls");
}
main().catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => fs.rmSync(root, { recursive: true, force: true }));
