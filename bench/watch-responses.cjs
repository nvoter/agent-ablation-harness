"use strict";

// Read-only progress viewer for a running ablation. Checkpoints are written
// atomically by run-ablation.js, so this never observes partially-written JSON.

const fs = require("fs");
const path = require("path");
const settings = require("./settings");

const full = process.argv.includes("--full");
const intervalMs = Number(process.env.BENCH_WATCH_INTERVAL_MS || 2000);
const seen = new Set();

function checkpointFiles(root) {
  if (!fs.existsSync(root)) return [];
  const files = [];
  for (const config of fs.readdirSync(root, { withFileTypes: true })) {
    if (!config.isDirectory()) continue;
    const checkpoints = path.join(root, config.name, "checkpoints");
    if (!fs.existsSync(checkpoints)) continue;
    for (const entry of fs.readdirSync(checkpoints, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".json")) {
        files.push(path.join(checkpoints, entry.name));
      }
    }
  }
  return files.sort();
}

function show(file) {
  const record = JSON.parse(fs.readFileSync(file, "utf8"));
  const config = path.basename(path.dirname(path.dirname(file)));
  const meta = record.meta || {};
  const completion = String(record.sample?.completion || "").trim();
  const limit = full ? Infinity : 3000;
  const displayed = completion.length > limit
    ? `${completion.slice(0, limit)}\n… [ещё ${completion.length - limit} символов; запусти с --full]`
    : completion;

  console.log(`\n[${new Date().toLocaleTimeString()}] ${config}`);
  console.log(`${meta.task_id || record.sample?.task_id || "unknown task"}`);
  console.log(`status=${meta.status || "unknown"}; llmCalls=${meta.llmCalls ?? "?"}; toolErrors=${meta.toolErrors ?? "?"}`);
  if (meta.errorMessage) console.log(`error=${meta.errorMessage}`);
  console.log(displayed || "[Модель не изменила файл]");
}

function poll() {
  for (const file of checkpointFiles(settings.resultsDir)) {
    if (seen.has(file)) continue;
    try {
      show(file);
      seen.add(file);
    } catch (error) {
      // A checkpoint can disappear only if a user deliberately removes it;
      // retry it on the next poll rather than disrupting the viewer.
      console.error(`Не удалось прочитать ${file}: ${error.message}`);
    }
  }
}

console.log(`Наблюдение за ответами: ${settings.resultsDir}`);
console.log(full ? "Показывается полный completion. Ctrl-C остановит только watcher."
  : "Показывается до 3000 символов каждого completion. Добавь --full для полного текста.");
poll();
setInterval(poll, Math.max(250, intervalMs));
