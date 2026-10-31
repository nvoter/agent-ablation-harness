# GPT-5.4-nano JavaBench ablation

Subset: 100 gold-valid tasks.

| Configuration | Coverage | CompileRate | Tests green | Pass@1 | Status |
|---|---:|---:|---:|---:|---|
| fb0_b3_mem0_rag0 | 100/100 | 26.0% (26/100) | 17.0% (17/100) | 17.0% (17/100) | complete |
| fb0_b3_mem0_rag1 | 100/100 | 28.0% (28/100) | 16.0% (16/100) | 16.0% (16/100) | complete |
| fb0_b3_mem1_rag0 | 100/100 | 28.0% (28/100) | 18.0% (18/100) | 17.0% (17/100) | complete |
| fb0_b3_mem1_rag1 | 100/100 | 28.0% (28/100) | 18.0% (18/100) | 18.0% (18/100) | complete |
| fb0_b8_mem0_rag0 | 100/100 | 30.0% (30/100) | 20.0% (20/100) | 20.0% (20/100) | complete |
| fb0_b8_mem0_rag1 | 100/100 | 29.0% (29/100) | 17.0% (17/100) | 17.0% (17/100) | complete |
| fb0_b8_mem1_rag0 | 100/100 | 27.0% (27/100) | 16.0% (16/100) | 16.0% (16/100) | complete |
| fb0_b8_mem1_rag1 | 100/100 | 30.0% (30/100) | 20.0% (20/100) | 20.0% (20/100) | complete |
| fb1_b3_mem0_rag0 | 100/100 | 27.0% (27/100) | 17.0% (17/100) | 17.0% (17/100) | not completed; counted as failure |
| fb1_b3_mem0_rag1 | 100/100 | 30.0% (30/100) | 17.0% (17/100) | 17.0% (17/100) | complete |
| fb1_b3_mem1_rag0 | 100/100 | 27.0% (27/100) | 17.0% (17/100) | 16.0% (16/100) | not completed; counted as failure |
| fb1_b3_mem1_rag1 | 100/100 | 28.0% (28/100) | 16.0% (16/100) | 16.0% (16/100) | not completed; counted as failure |
| fb1_b8_mem0_rag0 | 100/100 | 45.0% (45/100) | 33.0% (33/100) | 33.0% (33/100) | complete |
| fb1_b8_mem0_rag1 | 100/100 | 46.0% (46/100) | 35.0% (35/100) | 34.0% (34/100) | complete |
| fb1_b8_mem1_rag0 | 100/100 | 45.0% (45/100) | 36.0% (36/100) | 35.0% (35/100) | complete |
| fb1_b8_mem1_rag1 | 100/100 | 47.0% (47/100) | 38.0% (38/100) | 38.0% (38/100) | complete |

## Mean marginal effects

| Factor | Δ CompileRate | Δ Pass@1 |
|---|---:|---:|
| Compiler feedback (1 − 0) | 8.6 pp | 8.1 pp |
| Budget (8 − 3) | 9.6 pp | 9.9 pp |
| Memory (1 − 0) | -0.1 pp | 0.6 pp |
| RAG (1 − 0) | 1.4 pp | 0.6 pp |

## Qualification

In three fb1/budget-3 configurations, evaluation of `CachedRandomBits` did not complete. The task is retained as one failed sample (0 for compilation, tests, and Pass@1).
