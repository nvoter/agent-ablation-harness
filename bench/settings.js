"use strict";
const path = require("path");
const fs = require("fs");
const bundledRoot = path.join(__dirname, "JavaBench");
const siblingRoot = path.resolve(__dirname, "../../../JavaBench-Remaster");
// The old checkout may have an incomplete JavaBench directory. Prefer a complete
// bundled evaluator, otherwise use the adjacent validated Remaster checkout.
const defaultRoot = fs.existsSync(path.join(bundledRoot, "evaluation.py")) ? bundledRoot
  : fs.existsSync(path.join(siblingRoot, "evaluation.py")) ? siblingRoot : bundledRoot;
const positive = (key, fallback) => {
  const value = Number(process.env[key] || fallback);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${key} must be positive`);
  return value;
};
module.exports = {
  jbRoot: path.resolve(process.env.BENCH_JAVABENCH_ROOT || defaultRoot),
  subset: path.resolve(process.env.BENCH_SUBSET || path.join(__dirname, "subset.json")),
  resultsDir: path.resolve(process.env.BENCH_RESULTS_DIR || path.join(__dirname, "experiments", "full")),
  python: process.env.BENCH_PYTHON || path.join(__dirname, ".venv", "bin", "python"),
  endpoint: process.env.BENCH_BASE_URL || "https://api.openai.com/v1/chat/completions",
  model: process.env.BENCH_MODEL || "gpt-5.4-nano",
  apiKey: process.env.BENCH_API_KEY || process.env.OPENAI_API_KEY || "",
  temperature: Number(process.env.BENCH_TEMPERATURE || "0.1"),
  // The served models have a 16k-token context window. Keep the active class
  // useful while restricting each auxiliary RAG file more aggressively.
  maxActiveFileChars: positive("BENCH_ACTIVE_FILE_CHARS", 8000),
  maxFileChars: positive("BENCH_CONTEXT_FILE_CHARS", 500),
  maxTokens: positive("BENCH_MAX_TOKENS", 8192),
  timeoutMs: positive("BENCH_REQUEST_TIMEOUT_MS", 1800000),
  compileTimeoutMs: positive("BENCH_COMPILE_TIMEOUT_MS", 600000),
};
