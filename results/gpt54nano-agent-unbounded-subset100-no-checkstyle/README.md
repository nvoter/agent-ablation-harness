# GPT-5.4 nano: clean agent baseline on JavaBench subset100

This directory records the compact, commit-friendly result of the clean agent
baseline. The benchmark source is `javabench-remaster-gold` and the task order
is the 100-task `datasets/subset100.json` sequence.

## Protocol

- model: `gpt-5.4-nano`;
- feedback: off;
- QKV memory: off;
- RAG: off;
- iteration budget: unbounded — the agent ends when the model returns no tool
  calls;
- evaluation: Maven Checkstyle disabled only in the temporary evaluator
  workspace; each test command has a 600-second wall-clock limit.

## Main outcome

| Metric | Result |
| --- | ---: |
| Evaluated tasks | 100 / 100 |
| Compile rate | 83 / 100 (83.0%) |
| Pass@1 | 63 / 100 (63.0%) |

`samples.jsonl.config.json` is the generation manifest and
`evaluation_config.json` fixes the test timeout. `score.json` is the complete
per-task evaluator output; `samples.jsonl` contains the generated candidates;
and `kv.jsonl` contains the compact K/V dataset.

The assistant-produced retrieval annotations are not independent human gold
labels. Their aggregate metrics and label summary are retained only as a
clearly marked pilot result.

The 1 GB enriched `memory_corpus.jsonl` and the 726 MB evaluator cache are not
committed. They remain in the archived run directory and must be supplied as a
separate artifact if exact retrieval-corpus reconstruction is required.
