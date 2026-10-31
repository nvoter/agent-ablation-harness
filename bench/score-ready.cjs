"use strict";

// Score only configurations whose generation is complete. This intentionally
// has a separate lock from run-ablation.js: generation writes checkpoints for
// its current configuration while this script reads only earlier, complete ones.
// The .cjs extension keeps this operational helper out of the experiment hash.

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const settings = require("./settings");

const watch = process.argv.includes("--watch");
const watchIntervalMs = Math.max(1000, Number(process.env.BENCH_SCORE_WATCH_INTERVAL_MS || 30000));
const skippedConfigs = new Set((process.env.BENCH_SCORE_SKIP_CONFIGS || "")
  .split(",").map(value => value.trim()).filter(Boolean));
const skippedTaskIds = new Set((process.env.BENCH_SCORE_SKIP_TASK_IDS || "")
  .split(",").map(value => value.trim()).filter(Boolean));
const taskSkipConfigs = new Set((process.env.BENCH_SCORE_SKIP_TASK_CONFIGS || "")
  .split(",").map(value => value.trim()).filter(Boolean));
const subset = JSON.parse(fs.readFileSync(settings.subset, "utf8"));
const expected = subset.task_ids?.length;
if (!Number.isInteger(expected) || expected < 1) {
  throw new Error(`Invalid subset: ${settings.subset}`);
}

const lock = path.join(settings.resultsDir, ".score-ready.lock");
fs.mkdirSync(settings.resultsDir, { recursive: true });
let fd;
try {
  fd = fs.openSync(lock, "wx");
  fs.writeSync(fd, String(process.pid));
} catch {
  throw new Error(`Another score-ready process is active: ${lock}`);
}

function cleanup() {
  try { if (fd !== undefined) fs.closeSync(fd); } catch (_) {}
  try { fs.unlinkSync(lock); } catch (_) {}
}

function scoreReadyConfigs() {
  const configs = fs.readdirSync(settings.resultsDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && fs.existsSync(path.join(settings.resultsDir, entry.name, "checkpoints")))
    .map(entry => entry.name)
    .sort();

  let scored = 0;
  for (const config of configs) {
    if (skippedConfigs.has(config)) {
      console.log(`[${config}] skipped by configuration filter`);
      continue;
    }
    const dir = path.join(settings.resultsDir, config);
    const checkpoints = fs.readdirSync(path.join(dir, "checkpoints"))
      .filter(name => name.endsWith(".json"));
    const samples = path.join(dir, "samples.jsonl");
    if (checkpoints.length !== expected || !fs.existsSync(samples)) {
      console.log(`[${config}] skipped: generation ${checkpoints.length}/${expected}`);
      continue;
    }

    const sampleCount = fs.readFileSync(samples, "utf8").split("\n").filter(Boolean).length;
    if (sampleCount !== expected) {
      console.log(`[${config}] skipped: samples ${sampleCount}/${expected}`);
      continue;
    }

    const taskFilters = taskSkipConfigs.has(config) ? skippedTaskIds : new Set();
    const rows = fs.readFileSync(samples, "utf8").split("\n").filter(Boolean);
    const selectedRows = taskFilters.size === 0 ? rows : rows.filter(line => {
      try { return !taskFilters.has(JSON.parse(line).task_id); } catch (_) { return false; }
    });
    const filteredCount = rows.length - selectedRows.length;
    const input = filteredCount === 0 ? samples : path.join(dir, "score-filtered-samples.jsonl");
    if (filteredCount > 0) fs.writeFileSync(input, selectedRows.join("\n") + "\n");
    const output = path.join(dir, filteredCount > 0 ? "score-filtered.json" : "score.json");
    const expectedScores = selectedRows.length;
    if (fs.existsSync(output)) {
      try {
        if (JSON.parse(fs.readFileSync(output, "utf8")).length === expectedScores) continue;
      } catch (_) {
        // Re-run the resumable scorer below.
      }
    }

    console.log(`[${config}] scoring ${expectedScores} generated tasks${filteredCount ? `; filtered tasks=${filteredCount}` : ""}`);
    execFileSync(settings.python, [path.join(__dirname, "score-samples.py"),
      "--root", path.resolve(settings.jbRoot),
      "--samples", path.resolve(input),
      "--output", path.resolve(output)], { stdio: "inherit", env: process.env });
    scored += 1;
  }
  if (scored) console.log(`Completed scoring for ${scored} ready configuration(s).`);
}

process.on("SIGINT", () => { cleanup(); process.exit(0); });
process.on("SIGTERM", () => { cleanup(); process.exit(0); });

try {
  scoreReadyConfigs();
  if (watch) {
    console.log(`Watching for completed configurations every ${watchIntervalMs / 1000}s. Ctrl-C stops only this scorer.`);
    setInterval(scoreReadyConfigs, watchIntervalMs);
  } else {
    cleanup();
  }
} catch (error) {
  cleanup();
  throw error;
}
