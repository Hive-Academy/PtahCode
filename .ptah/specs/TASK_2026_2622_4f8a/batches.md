# Batches

| Batch | Outcome | Executor | Depends on | State |
| --- | --- | --- | --- | --- |
| B1 | Load and continue a session during a running turn | codex | - | COMMITTED |
| B1b | A failed history load does not block a send | codex | B1 | COMMITTED |
| B2 | Live usage, context window, reload totals, compaction marker | codex | - | COMMITTED |
| B3 | Remove main-process stalls from analytics:spendSummary | gemini | - | COMMITTED |
| D4 | Design for long turns and slash commands | gemini | - | B5 APPROVED (round 2); B4 not approved |
| B4 | Long turns: steer, background state, stuck detection | codex | B1, B2, B5 | WAITING, design not approved |
| B5a | Slash command contracts, templates, menu | gemini | commit of B1-B3 | RUNNING |
| B5b | Slash command runtime, dispatch, /compact | codex | commit of B1-B3, B5a contracts | RUNNING |

Write sets of B1, B2 and B3 are disjoint. A lane reports a needed file outside its set.
