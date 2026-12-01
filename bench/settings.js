"use strict";
const path = require("path");
const fs = require("fs");
const bundledRoot = path.join(__dirname, "JavaBench");
const siblingGoldRoot = path.resolve(__dirname, "..", "..", "javabench-remaster-gold");
// A portable bundle contains a minimal evaluator under bench/JavaBench.  For
// normal development and reproduction, the adjacent gold benchmark is the
// authoritative source of projects, tasks and evaluator code.
const defaultRoot = fs.existsSync(path.join(siblingGoldRoot, "evaluation.py")) ? siblingGoldRoot
  : fs.existsSync(path.join(bundledRoot, "evaluation.py")) ? bundledRoot : siblingGoldRoot;
const jbRoot = path.resolve(process.env.BENCH_JAVABENCH_ROOT || defaultRoot);
const positive = (key, fallback) => {
  const value = Number(process.env[key] || fallback);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${key} must be positive`);
  return value;
};
module.exports = {
  jbRoot,
  subset: path.resolve(process.env.BENCH_SUBSET || path.join(jbRoot, "datasets", "subset100.json")),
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
  skipCheckstyle: process.env.BENCH_SKIP_CHECKSTYLE === "1",
  testTimeoutSecs: process.env.BENCH_TEST_TIMEOUT_SECONDS
    ? positive("BENCH_TEST_TIMEOUT_SECONDS", 600)
    : null,
};
