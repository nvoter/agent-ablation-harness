"use strict";

const fs = require("fs");
const path = require("path");
const settings = require("./settings");

const subset = JSON.parse(fs.readFileSync(settings.subset, "utf8"));
const expected = subset.task_ids?.length;
if (!Number.isInteger(expected) || expected < 1) throw new Error(`Invalid subset: ${settings.subset}`);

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

function percent(value, total) {
  return total ? `${(100 * value / total).toFixed(1)}%` : "—";
}

console.log(`Всего задач в subset: ${expected}`);
console.log("| Конфигурация | Оценено | CompileRate | Tests green | Pass@1 | Статус |");
console.log("|---|---:|---:|---:|---:|---|");

const configs = fs.existsSync(settings.resultsDir)
  ? fs.readdirSync(settings.resultsDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => entry.name).sort()
  : [];

for (const config of configs) {
  const dir = path.join(settings.resultsDir, config);
  const filtered = path.join(dir, "score-filtered.json");
  const normal = path.join(dir, "score.json");
  const source = fs.existsSync(filtered) ? filtered : normal;
  if (!fs.existsSync(source)) {
    console.log(`| ${config} | 0/${expected} | — | — | — | не оценено |`);
    continue;
  }

  let rows;
  try { rows = JSON.parse(fs.readFileSync(source, "utf8")); }
  catch (_) {
    console.log(`| ${config} | ?/${expected} | — | — | — | файл оценки повреждён |`);
    continue;
  }

  const total = rows.length;
  if (!total) {
    console.log(`| ${config} | 0/${expected} | — | — | — | не оценено |`);
    continue;
  }
  const c = rows.filter(compiled).length;
  const t = rows.filter(testsGreen).length;
  const p = rows.filter(passed).length;
  let status;
  if (total === expected) {
    status = "полная оценка";
  } else if (fs.existsSync(filtered)) {
    const filteredInput = [
      "score-filtered-samples.jsonl",
      "score-filtered-samples.jsonl",
    ].map(name => path.join(dir, name)).find(fs.existsSync);
    const eligible = filteredInput
      ? fs.readFileSync(filteredInput, "utf8").split("\n").filter(Boolean).length
      : expected;
    const excluded = expected - eligible;
    const pending = Math.max(0, eligible - total);
    status = `отфильтровано: ${excluded}; ожидают оценки: ${pending}`;
  } else {
    status = "частичная оценка";
  }
  console.log(`| ${config} | ${total}/${expected} | ${percent(c, total)} (${c}/${total}) | ${percent(t, total)} (${t}/${total}) | ${percent(p, total)} (${p}/${total}) | ${status} |`);
}
