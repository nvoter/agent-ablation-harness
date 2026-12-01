"use strict";
const fs = require("fs");
const path = require("path");
const { jbRoot: JB_ROOT, subset: SUBSET } = require("./settings");
const EXCLUDED = new Set([".git", ".gradle", ".idea", "target", "build", "out", "node_modules", ".aiAgentAssistant"]);
function selectedIds() {
  const ids = JSON.parse(fs.readFileSync(SUBSET, "utf8")).task_ids;
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) throw new Error("Invalid/duplicate subset task_ids");
  return ids;
}
const PROJECTS = [...new Set(selectedIds().map(id => id.split("/")[0]))];
function loadTasks(projectId) {
  // javabench-remaster-gold keeps the frozen subset in one ordered JSONL.
  // The split layout remains supported only for self-contained legacy bundles.
  const combined = path.join(JB_ROOT, "datasets", "gold-valid", "minimum-context.jsonl");
  const source = fs.existsSync(combined)
    ? combined
    : path.join(JB_ROOT, "datasets", "minimum-context", `data-${projectId}.jsonl`);
  return fs.readFileSync(source, "utf8").split("\n").filter(l => l.trim())
    .map(l => JSON.parse(l)).filter(task => task.task_id.startsWith(`${projectId}/`))
    .map(task => ({ ...task, projectId }));
}
function loadAllTasks(projectIds = PROJECTS) { return projectIds.flatMap(loadTasks); }
function loadSubsetTasks() {
  const all = loadAllTasks();
  const byId = new Map();
  for (const task of all) {
    if (byId.has(task.task_id)) throw new Error(`Duplicate dataset task: ${task.task_id}`);
    byId.set(task.task_id, task);
  }
  return selectedIds().map(id => {
    if (!byId.has(id)) throw new Error(`Subset task missing from datasets: ${id}`);
    return byId.get(id);
  });
}
function stripFence(code) {
  const match = String(code || "").match(/```(?:java)?\r?\n([\s\S]*?)```/);
  return match ? match[1] : String(code || "");
}
function targetAbsPath(root, target) {
  const normalized = target.replace(/\\/g, "/");
  const relative = normalized.includes("src/main/java/") ? normalized : `src/main/java/${normalized}`;
  const result = path.resolve(root, relative);
  if (!result.startsWith(path.resolve(root) + path.sep)) throw new Error(`Target outside workspace: ${target}`);
  return result;
}
function copyFiltered(src, dest, parts = []) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const next = [...parts, entry.name];
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (EXCLUDED.has(entry.name) ||
          (parts.at(-1) === "src" && entry.name === "test") ||
          (parts.length === 0 && ["test", "tests"].includes(entry.name))) continue;
      copyFiltered(path.join(src, entry.name), path.join(dest, entry.name), next);
    } else fs.copyFileSync(path.join(src, entry.name), path.join(dest, entry.name));
  }
}
function compileCommand(root) {
  if (fs.existsSync(path.join(root, "pom.xml"))) {
    return { executable: fs.existsSync(path.join(root, "mvnw")) ? "./mvnw" : "mvn", args: ["compile", "-B", "-DskipTests=true", "-Dmaven.test.skip=true"] };
  }
  return { executable: fs.existsSync(path.join(root, "gradlew")) ? "./gradlew" : "gradle", args: ["compileJava", "--console=plain", "--rerun-tasks"] };
}
function materializeWorkspace(task, destRoot) {
  const solution = path.join(JB_ROOT, "projects", `${task.projectId}-Solution`);
  if (!fs.existsSync(solution)) throw new Error(`Solution project missing: ${solution}`);
  if (fs.existsSync(destRoot)) throw new Error(`Workspace already exists: ${destRoot}`);
  copyFiltered(solution, destRoot);
  const skeleton = stripFence(task.code);
  const gold = fs.readFileSync(targetAbsPath(solution, task.target), "utf8");
  const a = gold.indexOf("public"), b = skeleton.indexOf("public");
  if (a < 0 || b < 0) throw new Error(`Cannot reconstruct target: ${task.task_id}`);
  // Match evaluation.py: preserve Solution package/import prefix, replace the class.
  const targetPath = targetAbsPath(destRoot, task.target);
  fs.writeFileSync(targetPath, gold.slice(0, a) + skeleton.slice(b));
  return { workspaceRoot: destRoot, targetPath };
}
async function readCompletion(root, target) {
  return "```java\n" + fs.readFileSync(targetAbsPath(root, target), "utf8") + "\n```\n";
}
module.exports = { JB_ROOT, PROJECTS, loadTasks, loadAllTasks, loadSubsetTasks, selectedIds,
  stripFence, targetAbsPath, copyFiltered, compileCommand, materializeWorkspace, readCompletion };
