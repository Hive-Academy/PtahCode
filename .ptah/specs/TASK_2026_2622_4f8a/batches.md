# Batches

| Batch | Outcome | Executor | Depends on | State |
| --- | --- | --- | --- | --- |
| B1 | Load and continue a session during a running turn | codex | - | COMMITTED |
| B1b | A failed history load does not block a send | codex | B1 | COMMITTED |
| B2 | Live usage, context window, reload totals, compaction marker | codex | - | COMMITTED |
| B3 | Remove main-process stalls from analytics:spendSummary | gemini | - | COMMITTED |
| D4 | Design for long turns and slash commands | gemini | - | B5 APPROVED (round 2); B4 not approved |
| B5a | Slash command contracts, templates, menu | gemini | commit of B1-B3 | COMMITTED (PR #2050) |
| B5b | Slash command runtime, dispatch, /compact | codex | commit of B1-B3, B5a contracts | COMMITTED (PR #2050) |
| B4a | Steer inside a running turn | codex | B5 | WAITS for the user (history rebuild) |
| B4b-1 | Background state and stuck notice: runtime, turn state, reload | gemini (router) | B5, shared contracts | IN REVIEW |
| B4b-2 | Background state and stuck notice: renderer | gemini | B5, shared contracts | IN REVIEW |

Write sets of parallel lanes are disjoint. A lane reports a needed file outside its set.
