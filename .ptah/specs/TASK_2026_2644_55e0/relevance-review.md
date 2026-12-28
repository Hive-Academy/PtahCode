# Relevance review of the open tasks (Phase 2b)

Date: 2026-12-29. Code base: origin/main. GitHub was read only.

## Method
- Scope: the 138 tasks that stay open after the sync.
- Old tasks (created before 2026-12-07) had two independent checks from two vendors (codex lanes and Claude subagents). New tasks had one check, and a second check when the first result was not "still needed".
- Different results got a third check (a codex lane) or a decision by the coordinator. 11 tasks needed this.
- The coordinator checked the evidence of all "already done" verdicts (PRs are merged, files exist) and 10 random "still needed" verdicts (seed 20261228). No verdict changed.

## Result (138 public tasks)
| Verdict | Count |
|---|---|
| still needed | 65 |
| needed, but scope rewritten | 66 |
| already done | 3 |
| unsure (stays open, no issue) | 4 |
| replaced, obsolete or duplicate | 0 |

Already done: TASK_2026_2447_d531, TASK_2026_2484_b68b, TASK_2026_2560_2e6c.
Unsure: TASK_2026_2475_6884, TASK_2026_407, TASK_2026_450_8383, TASK_2026_704_8918.

The full list with evidence and the corrected scope is in `relevance-review.json`.
