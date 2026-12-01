"use strict";

// Full 2^4 ablation plan with conditional analysis of feedback and budget.
//
//   fb       — compiler feedback available to the agent (0/1)
//   budget   — maximum agent iterations: 3 or 8
//   memory   — QKV similar-change memory (src/memory/*)
//   rag      — ContextCollector retrieval of imports/related sources
//
// The agent loop can still make multiple LLM calls without compiler feedback.
// Keep fb=0/b=3 and fb=0/b=8, then report budget effects separately for fb=0
// and fb=1 rather than as one unconditional main effect.

function name(axes) {
  return [
    `fb${axes.fb ? 1 : 0}`,
    `b${axes.budget}`,
    `mem${axes.memory ? 1 : 0}`,
    `rag${axes.rag ? 1 : 0}`,
  ].join("_");
}

const CONFIGS = [];

for (const fb of [false, true]) {
  for (const budget of [3, 8]) {
    for (const memory of [false, true]) {
      for (const rag of [false, true]) {
        const axes = {
          fb,
          budget,
          memory,
          rag,
        };

        CONFIGS.push({
          name: name(axes),
          axes,
        });
      }
    }
  }
}

module.exports = { CONFIGS, name };
