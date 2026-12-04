# Code Logic Review

Review family: claude (implementer family: codex)

Verdict: REVISE

Scope: the complete production diff `.ptah/tmp/prod.diff` (14 files), and greps of the
worktree outside the diff (spec files excluded) for consumers of `assessAdmission`,
`checkPausedTool`, `notesGate.pause`, `'paused'` dispositions, `'runtime-cap'`,
`capReached`, `telemetry-unavailable`, `evaluate(...).stopReason`, `budgetReached`,
`isLanePaused` and the removed exports. Nothing was run: no jest, tsc or nx.

## Findings

### 1. Blocking: the subagent budget still refuses SendMessage and the UI send-message RPC

- Location: `libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-resume-advice.ts:36-37`
  and `:46-47`. Callers: `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:214-226`
  (`budgetSendMessageRefusal`, run from canUseTool and from PreToolUse) and
  `libs/backend/rpc-handlers/src/lib/handlers/subagent-rpc.handlers.ts:421-428`
  (`subagent:send-message` throws `RpcUserError`). Also
  `libs/backend/rpc-handlers/src/lib/chat/session/chat-subagent-context-injector.service.ts:392`.
- What happens: `buildBudgetResumeRefusal` returns refusal text in two cases:
  - An idle subagent that is `warned` or whose context is past `warnRatio x handoffTokens`
    gets "Ptah's budget monitor refuses this resume at the 85% budget warning" (`:47`).
  - A subagent that returned after the budget advisory (`lifecycle === 'settled'`) gets
    "already returned its handoff to Ptah ... Start a new agent" (`:36-37`).

  The permission handler turns either text into a tool denial for the parent's SendMessage
  call. The RPC handler refuses the user's own message to the subagent. So a token or
  context budget still denies a tool and makes the caller replace the agent. That breaks
  the user rule. It is also the same budget-driven "fresh instead of resume" decision
  that batch 2 removed from `lane-resume-gate.ts`, so subagents and lanes now behave
  differently. `effectiveBudgetReached` (`subagent-context-limit.ts:10-12`) feeds a
  `budgetReached` flag into `adviseSubagentResume` (`subagent-resume-advice.ts:71`). That
  path is advice only, but it gives the same budget-driven `fresh` answer.
- Smallest fix: in `buildBudgetResumeRefusal`, drop the budget-warning refusal (`:46-47`
  should return `null`). Do the same for the post-advisory `settled` case (`:36-37`)
  unless an explicit stop caused it. Keep only the SDK-outcome, explicit-stop and
  finalizing-in-flight refusals. Optionally, turn `budgetReached` into advisory text in
  the context injector instead of a `fresh` verdict.

### 2. Moderate: every resumed lane past its lifetime threshold gets the advisory at the start of its first turn

- Location: `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-budget-telemetry.ts:92`,
  together with `agent-process-manager.service.ts:2010-2036`,
  `lane-budget-deadline.ts:8` and `agent-budget-coordinator.ts:46-48`.
- What happens: `armDeadline` now calls `assess()` right away. A resumed lane reloads the
  previous ledger with `startedAtMs` from its first launch. The duration dimension
  therefore counts wall-clock time, including the idle gap between resumes. A lane resumed
  more than about 76 minutes (0.85 x 90) after its first launch gets the duration advisory
  steered into its first turn. Each resume is a new `TrackedAgent`, so
  `laneNoticesAnnounced` starts empty and the advisory repeats on every later resume.
  Before this change the resume gate sent these lanes to a fresh session, so the case
  never came up.
- Effect: the agent is told at the start of a new task to return at its next milestone.
  It never pauses, but it is noise on every resume and pushes the lane toward early
  handoffs.
- Smallest fix: carry the announced budget keys over from the previous record (for
  example, persist `laneAdmission.budget` and its keys with `agentBudget`). Or skip the
  immediate `assess()` when the bound ledger already crossed the threshold in an earlier
  lane.

### 3. Minor: the parent receives the agent-directed advisory text for a lane advisory

- Location: `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:756-757`,
  which resolves through `libs/shared/src/lib/types/agent-action.types.ts:369-372` to
  `formatBudgetAskReadOnly` (`:198-199`).
- What happens: `laneNoticeParentText` sends `formatAgentActionNotice(notice, { id })` to
  the parent for an `asked-handoff` notice. That renders "This is advice, not a stop. Do
  not stop mid-task. Finish your current task or milestone. Return only at that
  boundary..." The text is for the lane, but the parent session receives it and can read
  it as an instruction to itself. This existed before the change, but the new wording is
  more directive.
- Smallest fix: for `asked-handoff` in `laneNoticeParentText`, use
  `formatBudgetAskNotice(notice, agentId)`, which already says "advised X to hand off at
  its next milestone ... The execution continues".

### 4. Minor: stale runtime-cap ask copy remains reachable through the shared formatter

- Location: `libs/shared/src/lib/types/agent-action.types.ts:309-314` and `:361-362`.
- What happens: `formatChildRuntimeAsk` still says "approaching its N-minute runtime
  cap ... call ptah_session_handoff, then return normally". `formatAgentActionNotice`
  still selects it for `reason: 'runtime-cap'` with `context.childSession`. No producer
  emits that notice now; `session-child-succession.ts` renders its own advisory. Any future
  caller would still get the old text, which omits "finish your current task or
  milestone". The runtime-cap `paused` branch (`:363-367`) is dead in the same way.
- Smallest fix: reword `formatChildRuntimeAsk` to the advisory wording, or delete it and
  the `runtime-cap` branch.

## Checked and fine

- `AgentBudgetPolicy.assessAdmission` (`agent-budget-policy.ts:165`) never returns
  `paused` and ignores `unavailableTurns`. So `laneBudgetNotice` and `latchAdmission`
  cannot miss an advisory because of a direct jump past 2x.
- Subagent monitor: the duration timer fires at `askAt` even while token use stays low
  (`subagent-budget-monitor.ts:1520-1537`). The timer is cleared on latch (`:661-662`)
  and does not re-arm once the state reaches `asked-handoff`. `notesGate.pause` is no
  longer called. `SubagentNotesGate.check` denies tools only in the `paused` phase
  (`subagent-notes-gate.ts:137`), so the advisory gate (`asked`) is permissive.
  `checkPausedTool` only runs `guardSuccessor` and that permissive check.
- Missing telemetry: the subagent logs it without asking. `laneBudgetNotice` ignores
  `telemetry-unavailable`. `codex-child-budget-observer.ts:75-90` only logs `stopReason`.
- Lanes:
  - The budget source never latches `paused`, so `isLanePaused`, `assertLaneAdmitsTurn`,
    `assertResumeOwnerNotPaused`, `releaseIdleForResume` and the message-router hold now
    trigger only for the repeat guard and the inactivity watchdog, which are kept.
  - The deadline timer re-arms only while the threshold is in the future, and the settings
    subscription re-arms running lanes only.
  - The resume gate keeps its account, context, idle and restart criteria.
  - `laneAdmission` is never restored from persisted records.
- Child sessions:
  - `armRuntimeCap` re-arms a warning and period pair after each period and keeps
    `runtimeStartedAt`.
  - `clearTimers` covers stop, release and failed start.
  - `onRuntimeWarning` skips terminal, paused, stopping and idle children.
  - The send goes through `sendMessageToSession` with no admission option, so a mid-turn
    message is held, not interrupting (`sdk-agent-adapter.ts:2076-2078`).
  - No `runtime-cap` pause, grace timer, interrupt or `runtime-cap-interrupted`
    succession producer remains.
  - `pauseChild` is reached only for `succession-limit` and `successor-start-failed`.
- Agent-initiated handoff: `succeedChild` keeps the 60-second retire for an unpaused
  predecessor, the turn-end retire for a paused one and the `session-ended` close path.
- Removed exports and signatures: grep finds no remaining non-spec callers of
  `releaseLaneBudgetNotice`, the `pausedBudgetNotice`, `budget`, `stopReason` and
  `budgetSettings` fields of `LaneResumeGateInput`, `onRuntimeExceeded`, `capReached` or
  `handoffGraceTimer`. Persisted enum values (`runtime-cap`, `paused`, budget stop
  reasons) are still in the shared unions and schemas, so old records still parse.
- Advisory text: `formatBudgetAskWritable`, `formatBudgetAskReadOnly`,
  `renderRuntimeCapWarning` and the child contract all say to finish the current task or
  milestone and not to stop mid-task, and none of them claims a pause.
