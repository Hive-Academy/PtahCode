# Score table — TASK_2026_2354_d7a8

Generated 2026-11-29T18:40Z by scripts/routing-scoring-table.mjs from the JSONL that the three metric specs write with PTAH_SCORING_OUT (lane-routing, rpc-handlers, vscode-lm-tools). Baselines: task-description.md § Scoring.

| ID | Metric | Baseline | Target | Value | Pass |
| --- | --- | --- | --- | --- | --- |
| 1 | Successful spawns with complete routed facts | 0 of 105 | 100% | 100% | true |
| 2 | Admitting-turn spawns with complete facts through R1 or R2 | 0 of 105 | 100% | 100% | true |
| 3 | Eligible cold or unknown results that queue a reminder | 0 | 100% | 4 of 4 | true |
| 4 | Reminders with lane list and executor roster | 0 of 2 recent reminders | 100% | 100% | true |
| 5 | At-limit lane chosen or shown as runner-up | grok ranked second, total 71 | 0 | 0 | true |
| 6 | Fresh seed rows matching an installed lane | 0 | At least 2 families when evidence supports 2; otherwise all evidenced families plus a reported gap | 2 | true |
| 7 | Seed values with complete cited provenance | Existing row is stale and unmatched | 100%, with 0 inferred values | 100% | true |
| 8 | Routing text added to a reminded turn | Cap 600 characters; no lane list or roster | At most 600 characters, complete and untruncated | 273 | true |
| 9 | Decision-model requests for automatic spawn routing | Path absent | 0 | 0 | true |
| 10 | POST requests while an Ollama model is not resident | 17 local requests in one day | 0 when request budget is shorter than 60,000 ms, local or remote | 0 | true |
| 11 | Full gate trace added to a turn | Gate result for 8 phases is about 25,000 tokens | 0 full traces; reminder only | 0 | true |
| 12 | Route spawns with session classification and proposal record | No record exists | 100%, including explicit null proposal fields | 100% | true |

Note on row 9: the vscode-lm-tools row counts calls on a fake route port. The real RouteDecideService zero-call proof is route-decide.rank-for-spawn.spec.ts (decision-model spy).
