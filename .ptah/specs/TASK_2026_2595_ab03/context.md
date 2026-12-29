# Context

Type BUGFIX, depth Partial. Phases: implement -> review -> completion. Follows TASK_2026_2594_6a40
(pull request 1991), which made a successful Gemini reading count.

## Problem

Lane routing gathers all inputs in 2 s. The Gemini usage command (`agy -p /usage`) needs 3-4 s. At the
cutoff the last waiter left, so `PlanUsageService` stopped the command and saved nothing. The next cold
route started again. Logs of 2026-12-21 to 2026-12-23: 63 failed readings, 41 of them within 1 s after a
route; Antigravity limits timed out in 41 of 197 routes, Codex in 60.

## Change

- `GATHER_BUDGET_MS` 2 s -> 5 s (user request). The gate deadline goes from 8 s to 11 s, so the decision
  model keeps its 6 s.
- `background` option from routing to `PlanUsageService`: an available reading up to 15 minutes old
  (`FRESHNESS_MS`) answers at once while one read refreshes it, and a started read finishes after
  routing stops waiting. The reader's own time limit still ends it.

## Not in this task

- 22 failed readings outside routes, many at about 12 s on the evening of 2026-12-22. Cause unknown.
