"use strict";

const fs = require("fs");

const scorePath = process.argv[2];
if (!scorePath) {
  console.error("Usage: node summarize-score.cjs /absolute/or/relative/score.json");
  process.exit(2);
}

const rows = JSON.parse(fs.readFileSync(scorePath, "utf8"));
if (!Array.isArray(rows) || rows.length === 0) {
  console.error("Score file contains no evaluated tasks yet.");
  process.exit(1);
}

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

const total = rows.length;
const count = predicate => rows.filter(predicate).length;
const percent = value => `${(100 * value / total).toFixed(1)}%`;
const compileCount = count(compiled);
const testsCount = count(testsGreen);
const passCount = count(passed);

console.log(`Оценено: ${total}`);
console.log(`Компилируется: ${compileCount}/${total} (${percent(compileCount)})`);
console.log(`Все тесты проходят: ${testsCount}/${total} (${percent(testsCount)})`);
console.log(`Pass@1 (полное решение): ${passCount}/${total} (${percent(passCount)})`);
