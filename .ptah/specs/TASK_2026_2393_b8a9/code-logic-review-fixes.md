# Code Logic Review - fix round

Review family: claude (implementer family: codex)

Verdict: APPROVED

The four original findings are resolved. One new Moderate finding, about the duration advisory on resumed lanes, does not violate the "advisory only" rule. It can be fixed after this PR.

## Original findings

- Finding 1: resolved. `libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-resume-advice.ts:17-31`
  - `buildBudgetResumeRefusal` now refuses in three cases only: `sdkOutcome`, an explicit stop (`stopState === 'stopped' || lifecycle === 'stopped'`), and finalization in flight. It returns `null` for every budget, warning or `settled` state.
  - A normal advisory return cannot trigger the explicit-stop test:
    - `budgetLifecycle` (`subagent-budget-monitor.ts:1953-1957`) returns `'stopped'` only for `stopState === 'stopped'` or `sdkOutcome`.
    - A completed advisory handoff sets `stopFired` and maps to `'settled'`.
    - `getAgentBudgetState` (`:1246`) sets `stopState` to `'pending'` only while finalizing.
    - The monitor never assigns `'stopped'` to `stopState` on any advisory path. The only writes are the `'none'` initialisers (`:1499`).
  - `adviseSubagentResume` (`:49`) now answers `fresh` only for `stopped` or a cold cache.
  - Callers checked:
    - `sdk-permission-handler.ts:224` and `subagent-rpc.handlers.ts:422` now refuse only on the three remaining reasons.
    - `chat-subagent-context-injector.service.ts:392-415` returns `resume` with milestone-sized advisory copy when the budget or context warning is reached. It also hard-codes `stopped: false` (explicit stops are handled earlier through the refusal).
  - Resuming a settled subagent is safe for monitor state when the SDK opens a new run or task. In that case `recordTaskStarted` (`subagent-budget-monitor.ts:1132-1144`) drops the old state, and `subagentState` (`:1481-1510`) creates a clean one.
- Finding 2: resolved. `lane-budget-telemetry.ts` (`seedResumedBudgetNotices`, `sendAsk` guard), `lane-session-binding.ts:16-19`, `agent-process-manager.service.ts:2014-2023`, `agent-budget-coordinator.ts:52-62`
  - A fresh lane is never seeded. `previousResumeRecord` returns `undefined` without a `cliSessionId` and skips the lane's own record (`currentAgentId`, `lane-restore.ts`).
  - The seed covers both dimensions that lane accounting assesses. `assessAdmission` with `laneAccounting` (`libs/shared/src/lib/utils/agent-budget-policy.ts:165-179`) checks weighted tokens and duration only: raw is skipped and no context is passed from `admission()`. So the immediate `armDeadline` dispatch at resume finds the key already announced and sends nothing.
  - A crossing during the run still produces exactly one advisory:
    - Weighted tokens are seeded from the prior record's weighted tokens only. The merged ledger crosses later through `accept`, and the key-per-reason dedup (`tracked-agent.ts` `laneNoticeKey`) blocks repeats.
    - Duration fires once from the timer through `durationAdmission`.
- Finding 3: resolved. `agent-process-manager.service.ts:758-759`
  - `asked-handoff` from `ptah-budget` (excluding `repeat-call`) now renders `formatBudgetAskNotice`.
  - `repeat-call` and the other notices still reach `formatAgentActionNotice`, and the pause branches (`:760-764`) are unchanged.
- Finding 4: resolved. `libs/shared/src/lib/types/agent-action.types.ts` (`formatChildRuntimeAsk`, hunk at `:305-318`)
  - The wording is now advisory: "advice, not a stop ... finish your current task or milestone ... only if substantial work remains ... call ptah_session_handoff at that boundary".
  - The signature is unchanged. The `'runtime-cap'` reason and the `formatAgentActionNotice` branch are not touched by the diff, so they still compile and render.

## New findings

### 1. Moderate: a resumed lane first launched more than `askAt` ago never gets a duration advisory

- Location:
  - `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-budget-coordinator.ts:60`: `durationAdmission(nowMs, record.startedAtMs)`
  - `agent-budget-coordinator.ts:68-72`: `nextAdmissionDeadlineMs`
  - `agent-budget-coordinator.ts:101`: `rebindRecord` uses `Math.min(startedAtMs, record.startedAtMs)`
- What happens:
  - Duration is wall-clock time from the first launch, and it includes idle gaps between resumes.
  - Example: a lane ran for 10 minutes, idled for 2 hours, and was then resumed. At resume:
    - `seedResumedBudgetNotices` marks `budget:asked-handoff:duration` as announced, although the lane never received that advisory.
    - `nextAdmissionDeadlineMs` returns `undefined`, so no timer is armed.
  - This resumed run can then run for hours with no duration advisory, on this resume and every later one. Weighted-token advisories still work.
  - This trades the original noise (Finding 2) for a dimension that can never fire on old sessions. It denies nothing, but it loses the advisory.
- Smallest fix: measure the duration advisory from the current launch rather than the ledger's first launch. Base `durationAdmission` and `nextAdmissionDeadlineMs` on a per-launch start. Alternatively, seed the duration key only when the prior record's own active run reached `askAt`.

## Residual uncertainty

- Suppose the SDK resumes a settled subagent with the same `taskId` and no newer `runId`. Then `recordTaskStarted` (`subagent-budget-monitor.ts:1132`) keeps the old state with `stopFired`. `isFinalized` (`:1966`) then silences further advisories for that run (`:643`, `:1523`). Nothing is denied. I did not verify whether the SDK always opens a new run id on a SendMessage resume.
- I did not run any checks (read-only review, as instructed). I assessed the compile safety of the `'runtime-cap'` enum from the diff alone.
