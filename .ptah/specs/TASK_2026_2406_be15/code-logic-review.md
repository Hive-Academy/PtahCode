# Code Logic Review — `TASK_2026_2406_be15`

Review family: antigravity/gemini; implementer family: codex

Verdict: REVISE

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 4/10 |
| Assessment | NEEDS_REVISION |
| Blocking issues | 2 |
| Serious issues | 3 |
| Moderate issues | 1 |
| Minor issues | 1 |
| Failure modes found | 7 |

Scoring justification: The core direction (replacing edge-only background tracking with `background_tasks_changed` level semantics, excluding ambient tasks and wake-ups from handoff blockers, adding readable labels, and holding blocked `/session-handoff` commands) addresses real root causes, and all 12 focused Jest test suites (539 tests) pass. However, two Blocking defects break key promises in production: (1) wrapping the subagent handoff in `<agent-report … cli="ptah-budget-monitor">` does not render a card in the live transcript (it is dropped on `--replay-user-messages` echo or rendered as a "You" bubble because `pushParentMessage` stamps `origin: { kind: 'coordinator' }`), and (2) `reconcileBackground` compares `record.agentId` against SDK `task_id` and measures grace from `registeredAt` (lost when `setTaskId` clones the record), which can prematurely complete still-running background subagents, teammates/workflow agents, or newly backgrounded long-running foreground agents. Three Serious defects also affect the slash handoff queue and Stop-hook precedence. This separates 4/10 (needs another pass) from 5–6/10 (sound core with edge gaps) or 1–2/10 (wrong foundation).

---

## Numbered Findings

### 1. [Blocking] Live subagent handoff (`<agent-report … cli="ptah-budget-monitor">`) has `origin.kind === 'coordinator'` and never renders as a card in the live stream

- **File**: `libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-handoff-delivery.ts:96-100`, `libs/backend/agent-sdk/src/lib/helpers/subagent-message-dispatcher.ts:190-223`, `libs/backend/agent-sdk/src/lib/sdk-message-transformer.ts:125-133,319-388,445-451`, `libs/frontend/chat/src/lib/components/organisms/transcript/transcript-lane-events.ts:57-59`
- **Failure scenario**: `SubagentHandoffDelivery.send()` wraps `handoff.text` in `<agent-report … cli="ptah-budget-monitor">` and delivers it via `SubagentMessageDispatcher.pushParentMessage()`, which calls `pushUserMessage(sessionId, session.query, content, 'coordinator')` (`subagent-message-dispatcher.ts:202,217`) without registering an `awaitingEcho` entry. In `SdkMessageTransformer.transform()`:
  1. When the SDK echoes the turn with `isReplay: true` (`--replay-user-messages`), `takeAwaitingEcho` returns `null`, `resolveInboundPeerLabel` (`sdk-message-transformer.ts:125-133`) returns `undefined` because `origin?.kind !== 'peer'`, and line 445 (`if (isReplayMessage(sdkMessage)) return [];`) drops the turn from the live stream completely.
  2. If the SDK emits it as a non-replay `user` message, `inboundPeer` is still `undefined`, so `groupLaneEvents` (`transcript-lane-events.ts:57`: `message.inboundPeer ? parseLaneEnvelope(...) : null`) ignores the envelope and renders a "You" bubble with raw `<agent-report …>` XML tags.
  3. Only after closing/reloading from JSONL (`session-replay.service.ts:478-496`) does `parseLaneEnvelope` populate `inboundPeer`. (`transcript-turns.inbound-peer.spec.ts:270` masked this by manually fabricating `{ ...user, inboundPeer: { label: 'Ptah budget monitor' } }`.)
- **Impact**: During a live session, the budget-monitor subagent handoff either vanishes from the live transcript or renders as a raw-XML "You" bubble until session reload.
- **Concrete fix**: In `SubagentMessageDispatcher.pushParentMessage` (or `SubagentHandoffDelivery` via `pushParentMessage` options) stamp `origin: { kind: 'peer', from: 'ptah-budget-monitor', name: 'Ptah budget monitor' }` (already treated as a host turn by `false-cancellation-guard.ts:100`), AND/OR in `SdkMessageTransformer` handle live/replayed `origin?.kind === 'coordinator'` (or envelopes parsed by `parseLaneEnvelope` when `origin?.kind !== 'human'`) by setting `inboundPeer` from `laneEnvelopePeerLabel(envelope)` so live stream parity matches JSONL replay.

### 2. [Blocking] `reconcileBackground` can prematurely mark still-running background subagents as `completed`

- **File**: `libs/backend/vscode-core/src/services/subagent-registry.service.ts:73,128,441,928-940`, `libs/backend/agent-sdk/src/lib/sdk-message-transformer.ts:524-525`, `libs/backend/agent-sdk/src/lib/message-transform/system-message.transformer.ts:245`, `node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts:4025`
- **Failure scenario**: Four independent mechanisms cause `reconcileBackground` to delete (`update(toolCallId, { status: 'completed' })`) a subagent that is still running:
  1. **`task_id` vs `agentId` mismatch**: `sdk-message-transformer.ts:524-525` passes `SDKBackgroundTasksChangedMessage.tasks[].task_id` into `liveAgentIds`, while `reconcileBackground` (`subagent-registry.service.ts:934`) checks only `!liveAgentIds.has(record.agentId)` and ignores `record.taskId` (set by `setTaskId(toolUseId, msg.task_id)` at `system-message.transformer.ts:245`). Whenever SDK `task_id` differs from `SubagentStartHookInput.agent_id` (as modeled in `subagent-registry.types.ts:89,147`, `subagent-handoff-message.ts:123`, `session-handoff-rpc.handlers.ts:95`), every background subagent older than 15 s is falsely completed on the next `background_tasks_changed` frame.
  2. **Teammates, workflow agents, and non-`local_agent` task types**: `sdk-message-transformer.ts:524` retains only `task.task_type === 'local_agent'`. Per `sdk.d.ts:4025`, teammates and agents inside a workflow have no `task_id` of their own in `background_tasks_changed` (nor do non-`local_agent` types). Any such record with `status: 'background'` is absent from `liveAgentIds` and gets falsely completed after 15 s.
  3. **Foreground subagents backgrounded mid-run**: A foreground subagent running >15 s moved to background (`Ctrl+B` / `task_updated { is_backgrounded: true }`) sets `backgroundStartedAt: Date.now()` (`system-message.transformer.ts:557`), but `reconcileBackground` (`subagent-registry.service.ts:933`) measures grace from `registeredAt` (`> 15_000`). Because `sdk.d.ts:4004` warns ordering relative to `background_tasks_changed` is unspecified, an unrelated `background_tasks_changed` before the newly-backgrounded task appears in the level immediately deletes it.
  4. **`WeakMap` key invalidated by `setTaskId`**: `this.registeredAt` (`subagent-registry.service.ts:73,128`) is a `WeakMap<SubagentRecord, number>` keyed by object identity, while `setTaskId` (`subagent-registry.service.ts:441`) overwrites the store entry with a cloned `{ ...record, taskId }` object, dropping `registeredAt` and falling back to `record.startedAt`.
- **Impact**: Running background subagents disappear from `getBackgroundAgents`, `readHandoffWorkStatus`, and `subagent:stop`/`send-message`, allowing handoff to close a session while subagents are still executing.
- **Concrete fix**: Key registration/background timestamps by `toolCallId` (or store `registeredAt` on `SubagentRecord`) rather than `WeakMap<SubagentRecord, number>`; measure the 15 s grace from `record.backgroundStartedAt ?? registeredAt`; check `liveAgentIds.has(record.agentId) || (record.taskId !== undefined && liveAgentIds.has(record.taskId))`; and exclude records without a `taskId` when `record.teammateName` / `record.isCliAgent` indicates a teammate, workflow-managed agent, or CLI-orchestrating agent not tracked as `local_agent` in `background_tasks_changed`.

### 3. [Serious] `/session-handoff` when work status is `'unknown'` (e.g. failed turn or detached stream) enters an infinite queue loop and hides Stop instructions

- **File**: `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:2128-2133,2170-2173,3950-3954`, `libs/backend/rpc-handlers/src/lib/handlers/session-handoff-rpc.handlers.ts:120-121,138`, `libs/frontend/chat/src/lib/services/chat-store/handoff-work-blocker.ts:3-11`, `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:679-692,720-727`, `libs/frontend/chat/src/lib/services/chat-store/message-dispatch.service.ts:150,198`
- **Failure scenario**: `readHandoffWorkStatus` returns `{ state: 'unknown' }` whenever `turn?.phase === 'failed'` (`session-handoff-rpc.handlers.ts:121` allows only `'idle' | 'sleeping'`), when `!attached` (`!stream.isStreaming`, and `chat-session.service.ts:2130` skips `endDeadRecordBeforeSlashCommand` for `/session-handoff`), or when `readLiveWork()` is `undefined`. `readHandoffSlashBlocker` returns `'The session could not check which work is still running. If nothing is running, press Stop on this session…'` and `continueSession` (`chat-session.service.ts:2172`) returns `errorCode: 'HANDOFF_WORK_RUNNING'`. Because `isHandoffWorkBlocker` (`handoff-work-blocker.ts:8-10`) matches both `HANDOFF_WORK_RUNNING` and `'The session could not check which work is still running'`, `MessageDispatchService` suppresses the error and enqueues `/session-handoff`, where `checkHeldHandoff` polls `{ state: 'unknown' }` every 30 s indefinitely and blocks all later messages on that tab behind index 0 (`follow-up-queue.service.ts:150,679-692`).
- **Impact**: Users on a failed or stream-detached session never see the "press Stop" recovery message, `/session-handoff` stalls forever, and subsequent typed prompts queue behind it unable to send.
- **Concrete fix**: Distinguish `'busy'` vs `'unknown'` at `chat-session.service.ts:2170-2173` (e.g. return `HANDOFF_WORK_RUNNING` only when `status.state === 'busy'`, and `HANDOFF_WORK_UNKNOWN` or omit `HANDOFF_WORK_RUNNING` when `'unknown'`), remove `outcome.error?.startsWith('The session could not check which work is still running')` from `isHandoffWorkBlocker`, and consider whether `turn?.phase === 'failed'` with an attached query, `work.length === 0`, and `liveWork !== undefined` should treat the query as `'quiet'` in `session-handoff-rpc.handlers.ts:121`.

### 4. [Serious] `MessageSenderService` leaves duplicate `/session-handoff` user bubbles and clobbers tab status on `HANDOFF_WORK_RUNNING`

- **File**: `libs/frontend/chat/src/lib/services/message-sender.service.ts:1106-1122,1163-1170,1203-1222,1265-1297`, `libs/frontend/chat/src/lib/services/chat-store/message-dispatch.service.ts:198-203`, `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:940-945`
- **Failure scenario**: `MessageSenderService.runContinueConversation` optimistically appends `userMessage` (`rawContent: '/session-handoff'`) to `activeTab.messages` (`message-sender.service.ts:1117-1120`) and sets status `'resuming'` before calling `chat:continue`. On `TURN_IN_FLIGHT` (`lines 1163-1170`), it calls `withdrawRefusedPrompt` to remove the optimistic bubble and restore `previousTabStatus`. On `HANDOFF_WORK_RUNNING`, it falls into `lines 1203-1222`, calling `rollBackUnsentPrompt` (`lines 1265-1267`, which keeps the failed user bubble in `tab.messages`) and `markLoaded` / `markTabIdle` (overwriting `awaiting-background` / `sleeping`). When the queued/re-held `/session-handoff` later sends and succeeds, `MessageSenderService` appends a second `/session-handoff` bubble (plus one extra bubble per `sendCommand` re-hold on `line 940`).
- **Impact**: Every blocked `/session-handoff` leaves an extra orphan `/session-handoff` user bubble in the transcript and resets the tab's `awaiting-background`/`sleeping` status indicator.
- **Concrete fix**: In `MessageSenderService.runContinueConversation`, detect `HANDOFF_WORK_RUNNING` (or `isHandoffWorkBlocker` before falling into line 1203) and call `this.withdrawRefusedPrompt(activeTabId, userMessage.id, previousTabStatus)` before returning `{ success: false, errorCode, error }`.

### 5. [Serious] `Stop` hook (`recordStop`) arriving after `background_tasks_changed` overwrites level-signal `backgroundTasks` and does not filter `ambient` tasks

- **File**: `libs/backend/agent-sdk/src/lib/helpers/session-turn-state.registry.ts:357-362,370-372,388-393,433-446`, `libs/backend/agent-sdk/src/lib/helpers/stop-hook-handler.ts:54,89-99`, `libs/backend/agent-sdk/src/lib/sdk-message-transformer.ts:516-531`
- **Failure scenario**:
  1. `applySnapshot(..., { levelSignal: true })` updates `record.stopSnapshot.backgroundTasks` only when `record.stopSnapshot` already exists (`session-turn-state.registry.ts:444-446`). Because the SDK `Stop` hook fires at turn end and `sdk.d.ts:4004` notes ordering with `background_tasks_changed` is unspecified, a `background_tasks_changed` snapshot that cleared a finished task or excluded an `ambient` task *before* `Stop` fires has its work overwritten when `recordStop` writes raw `input.background_tasks` (`stop-hook-handler.ts:54,89`; `StopHookInput.background_tasks` is not filtered for `ambient`). `settleTurn` then prefers `stop.backgroundTasks` and settles to `'awaiting-background'` with no further `background_tasks_changed` event expected.
  2. If `background_tasks_changed` with live tasks arrives before `markGenerating(sessionId)` (e.g. on `initialize` reconnect), `markGenerating` commits `backgroundTasks: []` (`session-turn-state.registry.ts:359`), wiping those tasks from `record.state.backgroundTasks` if `Stop` hook fails or is absent.
- **Impact**: Turns can still wedge in `'awaiting-background'` when `background_tasks_changed` precedes `Stop` or when `StopHookInput.background_tasks` includes an ambient task.
- **Concrete fix**: Track the latest level-signal `backgroundTasks` on `TurnRecord` (or record a flag/epoch when `levelSignal` runs during the open turn) so `recordStop` does not overwrite a level snapshot from the same turn (and `markGenerating` preserves active `backgroundTasks` if a level signal already populated them), or have `settleTurn` prefer the level snapshot over `stopSnapshot.backgroundTasks` once any `background_tasks_changed` has been observed.

### 6. [Moderate] `FollowUpQueueService`: shared `workSince` collides between held `/session-handoff` and `budgetAdvisory`, stale note written before `sendCommand`, and `advisoryDelay` / cleanup gaps

- **File**: `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:200-207,235,255-299,698-728,940-945`
- **Failure scenario**:
  1. `hasQuietBudgetWork` and `checkHeldHandoff` share `this.workSince` keyed only by `sessionId`. Settling a held `/session-handoff` (`line 705`) or settling a `budgetAdvisory` (`line 284`) calls `this.workSince.delete(sessionId)`, resetting the other's 10-minute escalation timer if both are active on the same session.
  2. `checkHeldHandoff` (`line 720`) writes `this.noteFor(entry, this.advisoryWaitText(sessionId, status))` *before* checking `status.state === 'quiet'` (`line 721`), overwriting `entry.note` with `'Waiting for the session to be quiet'` right as `sendCommand` runs; if `sendCommand` is then refused with `HANDOFF_WORK_RUNNING` (`line 940`), the stale `'Waiting for the session to be quiet'` note remains until the next timer tick (up to 30 s).
  3. On re-hold in `sendCommand` (`line 943`), `scheduleAdvisoryCheck(this.advisoryDelay)` uses the previously backed-off `advisoryDelay` (up to 30 s) if the timer stopped while `sender.send` was in flight; similarly `enqueueBudgetAdvisory` (`line 235`) calls `scheduleAdvisoryCheck(0)` which is a no-op if `advisoryTimer !== null` from a held handoff. Also `onDestroy` (`lines 200-207`) clears `heldHandoffTabs` and `budgetAdvisories` but omits `observedHandoffs.clear()` and `workSince.clear()`.
- **Impact**: Reset 10-minute escalation clocks when both handoff paths overlap, stale UI notes on re-held `/session-handoff`, and up to 30 s initial wait on `enqueueBudgetAdvisory` or re-held `/session-handoff`.
- **Concrete fix**: Namespace `workSince` keys (e.g. `advisory:${sessionId}` vs `handoff:${clientMessageId}`), only call `noteFor` when not immediately dispatching `sendCommand`, reset `advisoryDelay = ADVISORY_RECHECK_MS` on re-hold (and trigger immediate check in `enqueueBudgetAdvisory`), and clear `observedHandoffs` and `workSince` in `onDestroy`.

### 7. [Minor] `groupLaneEvents` merges contiguous envelopes by `agentId` alone, ignoring `cli`

- **File**: `libs/frontend/chat/src/lib/components/organisms/transcript/transcript-lane-events.ts:75-96`
- **Failure scenario**: `groupLaneEvents` merges adjacent envelopes when `previousRow?.row.agentId === envelope.agentId` (`line 75`). If an SDK subagent message (`<agent-message from="a1">`, `cli: 'subagent'`) is immediately followed by a budget-monitor handoff for the same agent (`<agent-report agent-id="a1" … cli="ptah-budget-monitor">`), both share `agentId: "a1"` and merge into the SDK subagent's row instead of rendering as a `Ptah budget monitor` card.
- **Impact**: A budget-monitor handoff appearing immediately after an `<agent-message>` from the same subagent is mislabeled with the subagent's header rather than `Ptah budget monitor`.
- **Concrete fix**: Require `previousRow.row.cli === mappedCli` (alongside `previousRow.row.agentId === envelope.agentId`) before merging into `previousRow`.

---

## Five Logic Questions

### 1. How does this fail silently?
- **Live subagent handoff silently dropped or misrendered (`sdk-message-transformer.ts:369-388,445-451`)**: `pushParentMessage` stamps `origin: { kind: 'coordinator' }`, so `--replay-user-messages` echoes fail `resolveInboundPeerLabel` (`origin.kind !== 'peer'`) and hit `if (isReplayMessage(sdkMessage)) return []` with no error or warning, omitting the handoff card from the live transcript until session reload.
- **`reconcileBackground` silent premature deletion (`subagent-registry.service.ts:931-939`)**: When `task_id` differs from `record.agentId`, or a teammate/workflow/newly-backgrounded agent lacks a matching `local_agent` entry, `reconcileBackground` silently deletes the `SubagentRecord` via `this.update(toolCallId, { status: 'completed' })` with no log distinguishing reconciliation from real completion.
- **`ensure()` on `levelSignal` (`session-turn-state.registry.ts:438`)**: Calling `applySnapshot(owner, tasks, { levelSignal: true })` creates a `SessionTurnStateRegistry` entry for any non-empty `owner` (including harness/wizard streams or post-`clear` late messages), though bounded by `TURN_RECORD_MAP_LIMIT = 256`.

### 2. What user action produces unexpected behaviour?
- **Running `/session-handoff` on a failed or stream-detached session (`chat-session.service.ts:2172,3950-3953`, `handoff-work-blocker.ts:7-11`)**: Instead of seeing the backend's instruction to press Stop, the user sees `/session-handoff` silently queued as "Waiting for the session work status" forever, blocking all subsequent messages on that tab.
- **Running `/session-handoff` while work is active (`message-sender.service.ts:1213-1221`)**: Leaves a duplicate `/session-handoff` "You" bubble in the transcript each time `chat:continue` rejects with `HANDOFF_WORK_RUNNING`, and resets `tab.status` to `'loaded'` even if background tasks are still running.
- **Backgrounding a long-running foreground subagent with Ctrl+B (`subagent-registry.service.ts:933`)**: Because the 15 s grace is checked against `registeredAt` instead of `backgroundStartedAt`, a foreground agent backgrounded after >15 s can be immediately purged by the next `background_tasks_changed` snapshot.

### 3. What input data produces a wrong answer?
- **Subagent where SDK `task_id !== agent_id` (`sdk-message-transformer.ts:524-525`, `subagent-registry.service.ts:934`)**: `reconcileBackground` checks only `record.agentId`, treating the still-running subagent as missing.
- **Stop hook carrying `ambient` or stale `background_tasks` after `background_tasks_changed` (`stop-hook-handler.ts:89`, `session-turn-state.registry.ts:370-372,444-446`)**: `recordStop` overwrites the level snapshot if `Stop` fires after `background_tasks_changed`, causing `settleTurn` to emit `'awaiting-background'`.
- **`sessionId` vs `tabId` before rekey (`sdk-message-transformer.ts:517`)**: Before rekey completes, `callerSessionId` is `tabId` while `SubagentHookHandler` prefers `input.session_id` (real UUID), so `reconcileBackground(tabId, ...)` misses records registered under the real UUID (safe direction — won't falsely complete — until rekey/next snapshot).

### 4. What happens when a dependency fails?
- **`session:handoffWorkStatus` RPC failure (`follow-up-queue.service.ts:363-373`)**: Returns `{ state: 'unknown' }`, logs a warning, clears `workSince`, sets `'Waiting for the session work status'`, and retries on exponential backoff up to 30 s.
- **`pushParentMessage` failure (`subagent-handoff-delivery.ts:91-120`)**: Retries 3 times (except `SEND_TIMEOUT` / `SESSION_NOT_FOUND`), then falls back to `postMainThreadNotice(liveId, handoff.text, ...)` (the unwrapped `handoff.text`, which is appropriate for a tool-result notice).
- **CLI process restart (`sdk.d.ts:4004`)**: SDK emits no `background_tasks_changed` at startup; `NoActivityWatchdog` resets with the new query, while prior `status: 'background'` records in `SubagentRegistryService` remain until the next `background_tasks_changed` (safe against premature handoff, though stale until next background task change).

### 5. What is missing that the requirements never mentioned?
- **Live-stream `inboundPeer` attribution for `pushParentMessage` (`subagent-message-dispatcher.ts:202,217`, `sdk-message-transformer.ts:369-388`)**: Wrapping `<agent-report>` in `SubagentHandoffDelivery` only fixed JSONL replay (`session-replay.service.ts`), not the live stream.
- **Background-transition timestamp for `reconcileBackground`**: Measuring grace from `registeredAt` fails for mid-run backgrounded foreground subagents (`backgroundStartedAt`).
- **Separating `HANDOFF_WORK_RUNNING` (`state: 'busy'`) from `'unknown'` (`state: 'unknown'`)**: Reusing `HANDOFF_WORK_RUNNING` for `'unknown'` hijacks the queue-hold path and hides the backend's Stop guidance.

---

## Verification Evidence

### Focused Jest checks (executed after last workspace state, no cache writes)
- `libs/backend/vscode-core/src/services/subagent-registry.service.spec.ts`: **PASS** (1 suite, 8/8 tests passed).
- `libs/backend/agent-sdk` (`no-activity-watchdog.spec.ts`, `session-turn-state.registry.spec.ts`, `sdk-message-transformer.spec.ts`, `subagent-handoff-delivery.spec.ts`, `subagent-budget-monitor.spec.ts`): **PASS** (5 suites, 350/350 tests passed).
- `libs/backend/rpc-handlers` (`session-handoff-rpc.handlers.spec.ts`, `chat-continue-slash-before-resume.spec.ts`): **PASS** (2 suites, 74/74 tests passed).
- `libs/frontend/chat` (`transcript-turns.inbound-peer.spec.ts`, `follow-up-queue.service.spec.ts`, `message-dispatch.service.spec.ts`, `handoff-work-blocker.spec.ts`): **PASS** (4 suites, 107/107 tests passed).

### TypeScript diagnostics (`ptah_get_diagnostics`)
- **Unavailable / incomplete**: Checked across all 14 modified source files; `ptah_get_diagnostics` exceeded its 1024 MB memory limit (`14 files unchecked`), so type-check status across the monorepo remains unverified by tool output here.

### Residual uncertainty
- Live Electron runtime behavior of Claude CLI `--replay-user-messages` for `origin: { kind: 'coordinator' }` and exact SDK `task_id` vs `agent_id` values across all agent types (standard `local_agent`, teammates, workflow agents) were inferred from `sdk.d.ts`, `sdk-message-transformer.ts`, and existing specs rather than observed against a live CLI process.
