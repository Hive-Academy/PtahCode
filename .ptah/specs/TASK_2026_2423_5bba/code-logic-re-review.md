# Code Logic Re-Review (round 1) — `TASK_2026_2423_5bba`

Verdict: APPROVED
Review family: antigravity (implementer: claude subagents)
Scope: only the fixes for findings 1–4 of `code-logic-review.md`. Finding 5 (continuation/stop counter telemetry tests) was deferred as a follow-up and is accepted as deferred.

## Fix verification

| # | Original finding | Status | Evidence |
| - | ---------------- | ------ | -------- |
| 1 | `hostStopLine()` labelled provider stops as repeat-call stops | Fixed | `lane-completion-envelope.ts:44-45`: `if (signal.stopReason !== 'repeat-call') return undefined;` runs after the budget branch. `usage-limit`/`auth`/`session-mismatch`/`host-restart` now fall through to `Tool calls: N.` (`:111-114`). The legacy `repeat-call` rendering is unchanged, and the snapshot still passes (`lane-completion-envelope.spec.ts:51-58`). New `it.each` at `lane-completion-envelope.spec.ts:59-65` covers all four reasons. |
| 2 | Electron design-preview shot asserted removed Lane guards DOM | Fixed | `settings-field-info.shot.ts:2,275,280-281,296,302-311`: the `guards` locator, `lane-guards-repeat` assertion, `guardField` and the guards iteration are gone, and the comments are updated. No `lane-guards`, `guardField` or `LaneGuards` remains anywhere under `apps/`. The tuple loop at `:311` is still a valid `as const` single-entry array. `ptah_get_diagnostics` reports 0 errors for the file. |
| 3 | Skill text said the inactivity timeout stops a lane | Fixed | `.claude/skills/agent-lanes/SKILL.md:303` and `plugins/ptah-core/skills/agent-lanes/SKILL.md:300` now match the code: `agent-process-manager.service.ts:4007-4010` asks at W and schedules the pause at 2W, and `:4022-4049` never kills the lane or marks it `timeout`. The stale `§4` loop-guard reference was removed, and no `laneRepeat`/`loop guard` text remains in either skill. |
| 4 | Notifier forwarded `repeatedCalls` for any stop | Fixed | `lane-completion-notifier.service.ts:1312-1314` gates on `info.stopReason === 'repeat-call'`. Spec coverage: `lane-completion-notifier.service.spec.ts:832-915` (repeat-call keeps the count) and `:917-926` (no stopReason drops it). |

Verification run (memory-safe, focused):
`npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --ci --runTestsByPath lane-completion-envelope.spec.ts lane-completion-notifier.service.spec.ts`
→ 2 suites, 130 tests passed, 1 snapshot passed.

## Findings

1. **[Minor] The `timeout` parameter row still says the lane is stopped, which contradicts the corrected bullet in the same file**
   - **Location:** `.claude/skills/agent-lanes/SKILL.md:52` and `plugins/ptah-core/skills/agent-lanes/SKILL.md:52`
   - **Problem:** The parameter table still reads "Inactivity window in milliseconds: the lane is stopped after this long with no output." Fix 3 corrected the bullet at `:303`/`:300` to "asks … for a handoff, then pauses … it never kills the lane". The skill now says two different things. This line predates the diff and fix 3 did not introduce it, but an orchestrator reading only the table would still expect the lane to be killed. The behavior of the code is correct.
   - **Suggested fix:** Reword the row to "Inactivity window in milliseconds: after this long with no output the lane is asked for a handoff, and at twice the window its new tool calls are paused; it is never killed." Keep the default and `0` wording.

No new behavioral defect was introduced by fixes 1–4.
