# Batches

Run in order, one lane at a time. Each batch ends with focused checks only (lane rule).

## B1 — level-signal reconciliation (agent-sdk, vscode-core) — PENDING
Write set:
- libs/backend/agent-sdk/src/lib/helpers/no-activity-watchdog.ts (+ spec)
- libs/backend/agent-sdk/src/lib/helpers/session-turn-state.registry.ts (+ spec)
- the agent-sdk file that routes SDK `system` messages (where `background_tasks_changed` reaches the watchdog; find via `isBackgroundTasksChanged` in `libs/backend/agent-sdk/src/lib/types/sdk-types/claude-sdk.types.ts:427`) (+ spec)
- libs/backend/vscode-core/src/services/subagent-registry.service.ts (+ spec)
Acceptance:
1. On every `background_tasks_changed` for a session, turn-state `backgroundTasks` becomes the non-ambient tasks of the payload (REPLACE). Phase transitions follow `applySnapshot` rules; during `generating` the list is stored without changing phase.
2. `status:'background'` subagent records of that parent session whose agent id is not in the payload's `local_agent` task ids, and that were registered more than 15 s ago, leave `background` (status `completed`; no interruption semantics). New registry method, unit-tested.
3. `readLiveWork()` excludes ambient tasks. New `readLiveWork({ includeWakeups: false })` option excludes wake-ups; the default keeps today's result for other callers (`cli-agent-runtime/.../handoff-sdk-work.ts`).
4. Existing specs pass; new specs cover 1–3.

## B2 — contract, readable blockers, tagged handoff (shared, rpc-handlers, agent-sdk) — PENDING
Write set:
- libs/shared: the `session:handoffWorkStatus` result type (add optional `items?: {id: string; label: string}[]` per work group)
- libs/backend/rpc-handlers/src/lib/handlers/session-handoff-rpc.handlers.ts (+ spec)
- libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts (`readHandoffSlashBlocker` only)
- libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-handoff-delivery.ts (+ spec)
Acceptance:
1. Wake-up group and wake-up ids no longer make the status `busy` (pass `includeWakeups:false`); they are reported in a non-blocking way only if the contract allows it without breaking callers, else dropped.
2. Each group fills `items` with human labels: subagent → `agentType: description`; lane → agent name + first task line (≤60 chars); background task → its SDK description; child → session name; fall back to the id.
3. Slash blocker text uses labels: `Work is still running: 2 subagents (frontend-developer: Implement B6b…, …)`. Ids not shown.
4. Subagent handoff text sent with `pushParentMessage` is wrapped: `<subagent-handoff agent-id="…" record="…">\n…\n</subagent-handoff>` (attribute values escaped). The record file content is unchanged.

## B3 — renderer (chat, chat-streaming) — PENDING
Acceptance:
1. `advisoryWaitText` and the banner use `items` labels.
2. Same work signature unchanged for 10 min → wait text: `No change for 10 min: <labels>. Stop them, or Cancel the handoff.`
3. A typed `/session-handoff` rejected by the backend because work is running is held in the queue (existing `heldHandoffTabs` path) instead of a "Message delivery failed" error.
4. `<subagent-handoff>` user turns render as a peer card (same path as `<agent-report>`), with a short summary and expandable body.
