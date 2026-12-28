# Relevance review of the open tasks (Phase 2b)

Date: 2026-12-29. Code base: origin/main.

## Method
- Scope: the 138 tasks that were open after the sync.
- Old tasks (created before 2026-12-07) had two independent checks from two vendors (codex lanes and Claude subagents). New tasks had one check, and a second check when the first result was not "still needed".
- Different results got a third check (a codex lane) or a decision by the coordinator. Tasks with an "unsure" result got a third check too: all of them became firm verdicts.
- The coordinator checked the evidence of all "already done" verdicts (PRs are merged, files exist) and 10 random "still needed" verdicts (seed 20261228). No verdict changed.

## Result (138 public tasks)
| Verdict | Count |
|---|---|
| still needed | 67 |
| needed, but scope rewritten | 68 |
| already done | 3 |
| unsure | 0 |
| replaced, obsolete or duplicate | 0 |

Already done: TASK_2026_2447_d531, TASK_2026_2484_b68b, TASK_2026_2560_2e6c.

TASK_2026_2484_b68b is done for its phases A to D only. Its epic carrier stays in progress because TASK_2026_2501_7d45 is open.

The full list with evidence and the corrected scope is in `relevance-review.json`.
