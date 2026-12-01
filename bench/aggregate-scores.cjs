"use strict";

// Aggregate independently scored configurations from standard score.json files.
const fs = require("fs");
const path = require("path");
const settings = require("./settings");

const subset = JSON.parse(fs.readFileSync(settings.subset, "utf8"));
const expected = subset.task_ids?.length;
const percent = (value) => `${(100 * value).toFixed(1)}%`;

function compiled(row) {
  return row.compile_errors === 0 && Array.isArray(row.compile_returncodes) &&
    row.compile_returncodes.length > 0 && row.compile_returncodes.every(code => code === 0);
}
function testsGreen(row) {
  return row.test_returncode === 0 && !row.test_report_error && row.test_success === true &&
    Array.isArray(row.test_result) && row.test_result[1] > 0 && row.test_result[0] === row.test_result[1];
}
function passed(row) {
  return compiled(row) && testsGreen(row) && row.can_replace === true && row.has_todo === false;
}
function axes(name) {
  const match = name.match(/^fb([01])_b(3|8)_mem([01])_rag([01])$/);
  return match ? { fb: Number(match[1]), budget: Number(match[2]), memory: Number(match[3]), rag: Number(match[4]) } : null;
}
function mean(values) { return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null; }

const configs = fs.readdirSync(settings.resultsDir, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && axes(entry.name)).map(entry => entry.name).sort();
const rows = configs.map(name => {
  const scorePath = path.join(settings.resultsDir, name, "score.json");
  if (!fs.existsSync(scorePath)) return { name, axes: axes(name), total: 0, expected, status: "not scored" };
  const score = JSON.parse(fs.readFileSync(scorePath, "utf8"));
  const total = score.length;
  const c = score.filter(compiled).length;
  const t = score.filter(testsGreen).length;
  const p = score.filter(passed).length;
  return { name, axes: axes(name), total, expected, compiled: c, testsGreen: t, passed: p,
    compileRate: c / total, testsRate: t / total, passAt1: p / total,
    status: total === expected ? "complete" : `partial: ${expected - total} pending` };
});

const measured = rows.filter(row => row.total === expected);
function factor(key, high, low, metric, include = () => true) {
  const highValues = measured.filter(row => include(row) && row.axes[key] === high).map(row => row[metric]);
  const lowValues = measured.filter(row => include(row) && row.axes[key] === low).map(row => row[metric]);
  const highMean = mean(highValues), lowMean = mean(lowValues);
  return highMean === null || lowMean === null ? null : highMean - lowMean;
}
const effects = [
  ["Compiler feedback (1 − 0), b=3", factor("fb", 1, 0, "compileRate", row => row.axes.budget === 3), factor("fb", 1, 0, "passAt1", row => row.axes.budget === 3)],
  ["Compiler feedback (1 − 0), b=8", factor("fb", 1, 0, "compileRate", row => row.axes.budget === 8), factor("fb", 1, 0, "passAt1", row => row.axes.budget === 8)],
  ["Budget (8 − 3), fb=0", factor("budget", 8, 3, "compileRate", row => row.axes.fb === 0), factor("budget", 8, 3, "passAt1", row => row.axes.fb === 0)],
  ["Budget (8 − 3), fb=1", factor("budget", 8, 3, "compileRate", row => row.axes.fb === 1), factor("budget", 8, 3, "passAt1", row => row.axes.fb === 1)],
  ["Memory (1 − 0)", factor("memory", 1, 0, "compileRate"), factor("memory", 1, 0, "passAt1")],
  ["RAG (1 − 0)", factor("rag", 1, 0, "compileRate"), factor("rag", 1, 0, "passAt1")],
];

const markdown = [
  "# JavaBench ablation", "", `Subset: ${expected} gold-valid tasks.`,
  "", "Feedback and budget effects are reported conditionally; QKV-memory and RAG effects are marginal over the remaining factors.", "",
  "| Configuration | Coverage | CompileRate | Tests green | Pass@1 | Status |",
  "|---|---:|---:|---:|---:|---|",
  ...rows.map(row => row.total
    ? `| ${row.name} | ${row.total}/${expected} | ${percent(row.compileRate)} (${row.compiled}/${row.total}) | ${percent(row.testsRate)} (${row.testsGreen}/${row.total}) | ${percent(row.passAt1)} (${row.passed}/${row.total}) | ${row.status} |`
    : `| ${row.name} | 0/${expected} | — | — | — | ${row.status} |`),
  "", "## Mean marginal effects", "", "| Factor | Δ CompileRate | Δ Pass@1 |", "|---|---:|---:|",
  ...effects.map(([name, compileRate, passAt1]) => `| ${name} | ${compileRate === null ? "—" : `${(100 * compileRate).toFixed(1)} pp`} | ${passAt1 === null ? "—" : `${(100 * passAt1).toFixed(1)} pp`} |`), "",
].join("\n");
const csv = ["configuration,coverage,compile_rate,tests_green_rate,pass_at_1,status",
  ...rows.map(row => [row.name, `${row.total}/${expected}`, row.compileRate ?? "", row.testsRate ?? "", row.passAt1 ?? "", row.status].join(",")),
].join("\n") + "\n";

fs.writeFileSync(path.join(settings.resultsDir, "report.md"), markdown);
fs.writeFileSync(path.join(settings.resultsDir, "report.csv"), csv);
fs.writeFileSync(path.join(settings.resultsDir, "results.json"), JSON.stringify({ expected, rows, effects }, null, 2) + "\n");
console.log(`Wrote ${path.join(settings.resultsDir, "report.md")}`);
