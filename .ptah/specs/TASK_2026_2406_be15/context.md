# TASK_2026_2406_be15 — stale handoff work status, readable blockers, handoff cards

## User request
`/session-handoff` (manual and the automatic budget handoff) waits forever: background jobs or
subagents that already finished still count as running, so the session never hands off.
Blocker messages show raw uuids. The budget-monitor subagent handoff renders as a "You" bubble
instead of a card like lane reports. The user approved the proposed fix ("lets do that").

## Root causes (evidence)
- `readHandoffWorkStatus` (`libs/backend/rpc-handlers/src/lib/handlers/session-handoff-rpc.handlers.ts:62`)
  returns `quiet` only when every source is empty. Sources rely on edge events and never use the
  SDK level signal:
  - `SubagentRegistryService.getBackgroundAgents` (`libs/backend/vscode-core/src/services/subagent-registry.service.ts:486`):
    `status:'background'` records live until the 24 h TTL if the completion edge is missed.
  - `SessionTurnStateRegistry.backgroundTasks`: changed only by Stop hook and `task_notification`
    (`system-message.transformer.ts:731`); `applySnapshot` ignores `generating` (`session-turn-state.registry.ts:439`).
  - `NoActivityWatchdog.readLiveWork` (`no-activity-watchdog.ts:217`) includes `wakeups` and all tasks,
    including `ambient` ones (live-update watchers), and stale `stopTasks`/`launchedTasks`.
- SDK `SDKBackgroundTasksChangedMessage` (`node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts:4003`)
  is a REPLACE-semantics level signal designed so "a missed bookend cannot wedge a stale running
  indicator"; `ambient` tasks "should be excluded from activity indicators". Only the watchdog
  consumes it today, and it ignores `ambient`.
- Wake-ups/crons (`ScheduleWakeup`, `CronCreate`) block the handoff forever.
- Blocker text prints ids only (`chat-session.service.ts:3924`, `follow-up-queue.service.ts:78`).
- Subagent handoff is pushed as an untagged user turn (`subagent-handoff-delivery.ts:91`,
  text from `subagent-budget-monitor.ts:1836`), so the transcript renders it as the user.

## Gate 0.1
- Preference: none stored (memory search: only "one lane at a time when memory low").
- Lane mode: enabled. Approval mode: lane-review (no document gate in BUGFIX flow).
- Route: 4d6c4968-eef1-47be-946b-da6b8aaf1f15. Implement phases → codex (gpt-6.2-astra, max);
  review → antigravity (gemini-4-hydrogen-high). codex weekly 95% (near limit): fallback to
  subagents (backend-developer / frontend-developer) on a confirmed limit.
- Lanes run one at a time (memory rule).

## Batches
See `batches.md`.
