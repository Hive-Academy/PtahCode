Verdict: APPROVED

Review family: antigravity/gemini; implementer family: codex

# Code Logic Re-Review — `TASK_2026_2406_be15`

Scoped re-review of the fixes for findings 1–7 from `code-logic-review.md`, including `libs/backend/agent-sdk/src/lib/di/register.ts:774-775` and `reports/F1-backend.md` / `reports/F1-frontend.md`.

---

## Findings 1–7 Resolution Status

### 1. Live subagent handoff (`<agent-report … cli="ptah-budget-monitor">`) — **RESOLVED**
- **Evidence**:
  - `libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-handoff-delivery.ts:32-36,46-50,110,146`: `SubagentHandoffDelivery.send()` wraps the handoff in `<agent-report ... cli="ptah-budget-monitor">` and passes `BUDGET_MONITOR_ORIGIN` (`{ kind: 'peer', from: 'ptah-budget-monitor', name: 'Ptah budget monitor' }`) to `pushParentMessage` on the initial send and all retries.
  - `libs/backend/agent-sdk/src/lib/di/register.ts:774-775`: forwards `(sessionId, content, origin) => dispatcher().pushParentMessage(sessionId, content, origin)` while keeping `{ kind: 'coordinator' }` as the default for other callers (`subagent-message-dispatcher.ts:213`).
  - `libs/backend/agent-sdk/src/lib/helpers/subagent-message-dispatcher.ts:53-68,244-265,286-288`: when `parentSession && origin.kind === 'peer'`, `pushUserMessage` records the minted `uuid` in `parentPeerEchoes` (a `WeakMap<ActiveSession, Map<string, PeerOrigin | null>>` bounded to `MAX_PARENT_PEER_ECHOES = 64`), deleting it on non-timeout errors (`errorCode !== 'SEND_TIMEOUT'`) and retaining it across `SEND_TIMEOUT` in case the transport still accepts the message. `takeParentPeerEcho` returns the `PeerOrigin` once and overwrites the entry with `null`.
  - `libs/backend/agent-sdk/src/lib/sdk-message-transformer.ts:314-386`:
    - **Human turns cannot be misattributed**: `takeAwaitingEcho(rec, sdkMessage)` (line 320) still runs first for `isReplay` frames and only consumes `rec.awaitingEcho` on an exact `uuid` match (`echo-identity.ts:19`), leaving a queued human turn in `rec.awaitingEcho` untouched when a direct peer push echo arrives first. `parentPeerEchoes` only tracks `randomUUID()` values generated inside `pushUserMessage` for `origin.kind === 'peer'`, so human turns (`SessionStreamPump` or `sendToSubagent` with `{ kind: 'human' }` and no `parentSession`) never hit `takeParentPeerEcho`. Across `bindRealSessionId`, `SessionRegistry` maps both `tabId` and `realSessionId` to the same `SessionRecord` instance, so `WeakMap` lookup by `sessionLifecycle.find(sessionId)` matches across rekey.
    - **Handoffs cannot be dropped or rendered twice**: whether the SDK echoes the direct push as `isReplay: true` or `isReplay: false`, and even if `origin` is stripped on the wire, the first frame resolves `directPeer` at line 366 and renders via `userTransformer.transform(..., inboundPeer)` at line 379 before the generic replay drop (`line 443`). Any subsequent duplicate frame with the same `uuid` (even if carrying `origin`) receives `directPeer === null` from `takeParentPeerEcho` and returns `[]` at line 367.

### 2. `reconcileBackground` premature completion — **RESOLVED**
- **Evidence**:
  - `libs/backend/vscode-core/src/services/subagent-registry.service.ts:55-56,117-120`: stores registration time on the record via a module-private symbol `[registeredAt]: now` (populated from `this.store.now()`). Enumerable symbol properties survive `{ ...record, taskId }` object spread in `setTaskId` (`line 445`), are ignored by JSON/structured serialization, and are garbage-collected along with the record on every removal path (`update` completion, `remove`, `pruneSession`, `removeBySessionId`, and `lazyCleanup`).
  - `libs/backend/vscode-core/src/services/subagent-registry.service.ts:932-962`: `reconcileBackground` skips `teammateName || isCliAgent` unconditionally (even after `taskId` is assigned), computes `graceStartedAt = record.backgroundStartedAt ?? record[registeredAt] ?? record.startedAt`, and preserves records within the 15 s grace window or matching `liveAgentIds` on either `record.agentId` or `record.taskId`.

### 3. `/session-handoff` `'unknown'` work-status infinite queue loop — **RESOLVED**
- **Evidence**:
  - `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:2170-2177,2189,3937-3965`: `readHandoffSlashBlocker` returns `{ busy: false, text: ... }` for `status.state === 'unknown'` and `{ busy: true, text: ... }` only for `status.state === 'busy'`. `continueSession` attaches `errorCode: 'HANDOFF_WORK_RUNNING'` only when `handoffBlocker.busy` is `true`, while still passing `() => readHandoffBlocker()?.text` for the late query-replacement check.
  - `libs/frontend/chat/src/lib/services/chat-store/handoff-work-blocker.ts:3-11`: `isHandoffWorkBlocker` matches only `errorCode === 'HANDOFF_WORK_RUNNING'` or `error.startsWith('Work is still running')`, so an initial `'unknown'` refusal surfaces the backend's Stop instructions instead of entering the queue.
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:265-274`: for an already-held `/session-handoff` that subsequently reads `status.state === 'unknown'`, `advisoryWaitText` tracks the `'unknown'` state in `workSince` and escalates to `'The session work status could not be read for 10 min. If nothing is running, press Stop.'` at `>= 600_000 ms`.

### 4. `MessageSenderService` duplicate `/session-handoff` bubbles & tab-status clobbering — **RESOLVED**
- **Evidence**:
  - `libs/frontend/chat/src/lib/services/message-sender.service.ts:1163-1174`: `runContinueConversation` treats `HANDOFF_WORK_RUNNING` alongside `TURN_IN_FLIGHT`, calling `this.withdrawRefusedPrompt(activeTabId, userMessage.id, previousTabStatus)` (removing the optimistic bubble and its prompt boundary, and restoring `previousTabStatus` while the tab is still `'resuming'`) and forwarding `{ success: false, errorCode, error }`.
  - `libs/frontend/chat/src/lib/services/chat-store/message-dispatch.service.ts:198-203` & `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:942-959`: the held entry is re-held cleanly without leaving duplicate bubbles on initial refusal or re-holds.

### 5. `Stop` hook vs `background_tasks_changed` precedence & `ambient` filtering — **RESOLVED**
- **Evidence**:
  - `libs/backend/agent-sdk/src/lib/helpers/session-turn-state.registry.ts:124-127,290-305,370-379,405-410,464-466`:
    - `applySnapshot(..., { levelSignal: true })` records `levelSnapshot = { turnId: record.openTurnId, tasks }` only when `record.turnOpen` is `true` (`lines 464-466`).
    - `markGenerating` preserves `record.state.backgroundTasks` across generation start and clears `record.levelSnapshot = null` only when `!record.turnOpen` (`lines 370-374`), keeping any level received during a hook-opened turn while resetting stale snapshots from prior turns.
    - `settleTurn` (`lines 405-410`) prefers `levelSnapshot.tasks` iff `record.turnOpen && levelSnapshot?.turnId === record.openTurnId`, and otherwise falls back to `stop?.backgroundTasks` (or `record.state.backgroundTasks` if `generating` without `Stop`). Because `settleTurn` / `forceIdle` close `turnOpen` (`lines 424, 495`) and the next `openTurn()` allocates a new `openTurnId = nextTurnSeq++` (`lines 537-540`), an earlier turn's `levelSnapshot` cannot bleed into a subsequent turn even if `Stop` fires before `markGenerating`.
    - `mergeRecords` (`lines 290-305`) preserves the open turn's `levelSnapshot` across `rekey(placeholderId, realId)` and re-tags its `turnId` to the surviving `openTurnId`.
  - `libs/backend/agent-sdk/src/lib/helpers/stop-hook-handler.ts:54-57`: filters out `ambient === true` tasks from `input.background_tasks` before notifying callbacks, calling `recordStop`, and emitting `turnEnded`. (`libs/backend/agent-sdk/src/lib/helpers/no-activity-watchdog.ts:218-231,469,559-562` also updates and filters `ambient` on snapshots.)

### 6. `FollowUpQueueService` `workSince` collision, premature note write, `advisoryDelay`, and cleanup — **RESOLVED**
- **Evidence**:
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:292,368,371,717,734,738`: `workSince` keys are namespaced as `` `advisory:${sessionId}` `` vs `` `handoff:${clientMessageId}` ``, preventing cross-reset of 10-minute escalation clocks.
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:732-740`: `checkHeldHandoff` dispatches `sendCommand` on quiet/idle before calling `this.noteFor(entry, this.advisoryWaitText(...))`, avoiding stale wait notes during immediate dispatch.
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:237,302-306,956-957`: `enqueueBudgetAdvisory` calls `scheduleAdvisoryCheck(0, true)` (replacing any pending timer when `reschedule` is `true`), and `sendCommand` resets `this.advisoryDelay = ADVISORY_RECHECK_MS` and reschedules on re-hold.
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:206-207`: `onDestroy` clears `observedHandoffs` and `workSince`.

### 7. `groupLaneEvents` contiguous-envelope merge ignoring `cli` — **RESOLVED**
- **Evidence**:
  - `libs/frontend/chat/src/lib/components/organisms/transcript/transcript-lane-events.ts:55,75,88,94`: `previousRow` tracks the raw `cli: envelope.cli` and merges only when `previousRow?.row.agentId === envelope.agentId && previousRow.cli === envelope.cli`, keeping adjacent `<agent-message>` (`subagent`) and `<agent-report cli="ptah-budget-monitor">` rows from the same `agentId` distinct with their proper headers.

---

## New Blocking / Serious Defects Introduced by the Fixes

None found.

---

## Verification Evidence Observed

- **Focused Jest suites (all 16 changed/affected suites executed directly)**:
  - `libs/backend/agent-sdk` (5 suites: `subagent-handoff-delivery.spec.ts`, `subagent-message-dispatcher.spec.ts`, `sdk-message-transformer.replay.spec.ts`, `session-turn-state.registry.spec.ts`, `stop-hook-handler.spec.ts`): **PASS** (161/161 tests).
  - `libs/backend/agent-sdk` (3 suites: `no-activity-watchdog.spec.ts`, `sdk-message-transformer.spec.ts`, `subagent-budget-monitor.spec.ts`): **PASS** (269/269 tests).
  - `libs/backend/vscode-core` (`subagent-registry.service.spec.ts`): **PASS** (13/13 tests).
  - `libs/backend/rpc-handlers` (2 suites: `session-handoff-rpc.handlers.spec.ts`, `chat-continue-slash-before-resume.spec.ts`): **PASS** (74/74 tests).
  - `libs/frontend/chat` (5 suites: `transcript-turns.inbound-peer.spec.ts`, `handoff-work-blocker.spec.ts`, `follow-up-queue.service.spec.ts`, `message-dispatch.service.spec.ts`, `message-sender.service.spec.ts`): **PASS** (217/217 tests).
- **TypeScript diagnostics**:
  - `ptah_get_diagnostics` on changed `agent-sdk` files, `subagent-registry.service.ts`, and changed `shared` files: **0 errors, 0 warnings** (`clean: true`).
  - `ptah_get_diagnostics` on changed `frontend/chat` files: **0 errors in requested files** (`clean: true`; 388 pre-existing errors reported in untouched sibling `.spec.ts` files).
  - `ptah_get_diagnostics` on `rpc-handlers` exceeded the 1024 MB memory limit; standalone `npx tsc -p libs/backend/rpc-handlers/tsconfig.lib.json --noEmit` exited **0**.
