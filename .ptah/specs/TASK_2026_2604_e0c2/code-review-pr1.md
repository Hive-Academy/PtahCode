Reviewed-Run: subagent:a38e30bd806b6d576
REVISE

1. Serious — `libs/backend/vscode-lm-tools/src/lib/code-execution/lane-availability-snapshot.ts:109–111`. After an available reading, a forced refresh can return undefined limits. The early return leaves the old available result in place for up to 15 minutes (lines 75–76). A chat that used its small edit can still be refused even though section 3 requires unknown and direct editing. Clear `this.value` before returning on missing limits so the next read fails open until a successful refresh.

2. Serious — `libs/backend/rpc-handlers/src/lib/chat/session/user-lane-submission-recorder.ts:86` and `chat-session.service.ts:2731–2745,2765–2767,2883`. Queuing a next-turn message resets the budget while the current turn is still streaming. After editing A, that turn can now edit B, consuming the queued turn’s allowance before it starts. Even a rejected submission leaves the reset in place because undo only restores the lane pin and message ID. Separate the gate reset from provisional pin recording. Apply it once when the adapter admits the message to the executing turn, at dequeue for held messages, before its first tool call. Discard it on rejection or cancellation.

3. Serious — `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.ts:556–560,634–657,1550–1555`. If the parent reads a finished implementation lane before notification or during signal construction, both acknowledgment paths skip outcome recording. The first also discards the callback returned by `noteLaneEnded`. An unverified lane with tool calls and zero changed files then grants only a repair window and never opens the gate. Factor terminal processing into one operation per run key that registers the changed-file callback with the outcome recorder before either acknowledgment return. Keep duplicate delivery suppressed.

4. Serious — `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-failure-cause.ts:82–93` and `protocol-dispatcher.ts:1725–1730`. A Claude subagent calling spawn through the chat’s Ptah server uses the session URL and token built in `sdk-query-options-builder.ts:2919–2955`. The dispatcher gets its agent ID only from the transport (`mcp-caller.ts:60–67`), so the lane guard sees no ID. A ranking-unavailable refusal opens the parent’s gate even though the SDK hook skipped the subagent. Carry a trusted per-call main-thread identity from the SDK to the dispatcher, or give subagents distinct credentials. Require positive main-thread attribution before reporting spawn failures and exclude subagent-owned runs from parent gate events.

5. Serious — `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.ts:558,1550–1553`. Even with the setting off, the registered singleton supplies a terminal port (`cli-agent-runtime/src/lib/di/register.ts:400–405`). An already acknowledged completion now awaits a fresh deliverable check before consuming the acknowledgment. A stalled filesystem stat at line 160 can hold settlement indefinitely. Preserve immediate acknowledgment settlement. Check whether the parent is gated before starting extra work and run any required acknowledged-outcome processing separately with error handling and deduplication by run key.

6. Minor — `libs/backend/agent-sdk/src/lib/delegate-first/delegate-first-hooks.ts:140–149`. If the user switches the gate off during file reads or the snapshot wait, the pending edit can still be denied. `delegate-first.service.ts:222–228` reserves against any existing record without checking its current mode. Recheck `service.isActive(ref)` immediately after the last await and before the notice or synchronous reservation. Return an empty hook result when inactive.

## Round 2

Reviewed-Run: 31395fbd-f769-455a-9ca8-c99807892ef5
Reviewed-Run: 1a637395-1574-4790-9ac9-0f7ae1d06720

REVISE

### Status of the six findings

1. Closed. `lane-availability-snapshot.ts:111-115` stores `unknown` with a time.
2. Partly closed. The reset moved to acceptance and a rejected send no longer resets. Two paths now lose the reset (R2-1, R2-2).
3. Closed. Both acknowledged paths record one outcome per run key with `onChanges` for a gated parent.
4. Closed, with the limit in D34. The pending entry exists before the MCP call, and the failure is reported before the MCP reply, so before `PostToolUse` removes the entry. Tab id and session id resolve to the same record.
5. Closed. `consumeAcknowledged` no longer waits for `buildSignal`; an ungated parent returns before the deliverable check.
6. Closed. `isActive` is checked again after the last await, with no await before the reservation.

### New findings

R2-1. Serious: a held follow-up loses its reset when the session id changes. `user-lane-submission-recorder.ts:110-114`, `delegate-first.service.ts:302-315,338-355,367-381`.
- Scenario: the gate is on, and the current turn used its small edit. The user queues a follow-up under session id `old`. The SDK query then reports id `new` for the same record (`session-registry.service.ts:477-503`, `rebound`), and `onSessionIdResolved` moves the gate record to `new`. The adapter reports `delivered` with the id stored on the item, `old` (`session-stream-pump.service.ts:354-359,667`). The recorder finds the entry, but calls `noteUserMessage({ tabId, sessionId: 'old' })`. `resolveBySessionIdOnly('old')` restores a second record from the persisted entry, and that record gets the reset. The next turn is refused its small edit.
- Before this diff the reset ran at record time, when the id was still current, so this is a regression.
- Reproduced with the real recorder and service: an edit of a second file after `delivered` returns `allow: false`. The same test without the id change returns `allow: true`.
- Correction: keep the original id only as the match key. Reset with the current session id of the conversation at acceptance time (follow `bind` and `previousSessionId`). Do not let an id that was moved restore a second record. Add a test with the real `DelegateFirstService`.

R2-2. Serious: closing the tab that queued a follow-up drops its reset, although the message is still delivered. `user-lane-submission-recorder.ts:111,148,248-253`, `chat-session.service.ts:3363-3365`.
- Scenario: one session is open in tabs A and B. The user queues a follow-up in A and closes A. The renderer sends `chat:tab-closed`, not an abort, because B still shows the session. `noteTabClosed` calls `clear(A)`, which deletes the pending entry with the tab. The adapter still holds and delivers the message, `settleFollowUp` finds nothing, and the next turn is refused its small edit.
- `note()` and `bind(..., resume=true)` call the same `clear` when a tab changes to another session (lines 92 and 221), so they drop entries of a session that can still be live.
- Reproduced with the real classes: `clear('tab')`, then `settleFollowUp(..., true)`, gives `allow: false`.
- The spec `discards pending follow-ups on undo and clear` fixes this behavior in place for `clear`. The brief asked for it, but it conflicts with the rule that a false refusal is worse than a missed write.
- Correction: keep pending follow-ups outside the tab map. Remove them on settle, undo, session delete, or retirement, not when a tab is closed or reused. Withdrawal and session end already settle them through `onStateChange`.

R2-3. Minor: a Ptah CLI follow-up still resets early. `chat-ptah-cli.service.ts:302-305` sends without `queueIntent` and accepts when `sendMessageToSession` resolves, which is at enqueue if a turn is running. The running turn can use the allowance of the next one. This is a missed write, not a false refusal.

### Traced, no defect found

- DI: `chat/di.ts:77` registers the recorder with `registerSingleton`, so the queue service, `ChatSessionService` and the other consumers in a container share one instance. Electron (`phase-4-handlers.ts:129`) and `cli-engine` (`container.ts:1150`) use this function. No VS Code composition root in this worktree calls it.
- Order: the pending entry exists before the send. `delivered` settles it with a reset before `settleAccepted` calls `unbind`, so the later `unbind` finds nothing. A held item returns before `unbind`. A follow-up delivered by a native resume resets in `acceptResumed`, once.
- Retry with the same `clientMessageId`: `acceptedRetry` returns before `record`; `messageIds` stops a second reset.
- Start, live continue, native resume, slash command, local command, surface submit and Ptah CLI start each call `accept` once on success.
- Notifier with the gate off: no outcome is recorded and there is no deliverable check on the first acknowledged path. The new `remember(key)` calls have no visible effect while the key stays acknowledged. `outcomeKeys` stops a second outcome when durable delivery is retried, and it does not stop the delivery itself.

### Checks

- Focused Jest: agent-sdk 111, cli-agent-runtime 156, rpc-handlers 91, vscode-lm-tools 23, all passed. They do not cover R2-1; one of them expects the R2-2 behavior.
- R2-1 and R2-2 were reproduced at class level with a temporary spec in `.ptah/tmp`, now removed. They were not reproduced in a running app.
- Not run: typecheck, lint, e2e.

## Round 3

Reviewed-Run: a3389236-4eaf-415a-9cdf-55b90390a806

REVISE

### Status

- R2-1: the reported scenario is closed. `user-lane-submission-recorder.ts:113-122` captures the gate record when the message is queued, and `delegate-first.service.ts:157-166` resets that same record at delivery. I confirmed this with the payload that production sends. The second part of the correction, "a moved id must not restore a second record", is not closed. See R3-1.
- R2-2: closed. Pending resets are in their own map (`user-lane-submission-recorder.ts:35,128-134`). `clear` and `bind` do not touch it (`:220-267`). `settleFollowUp` removes the entry first (`:170-173`), and `open` stops a second reset (`:116-119`). A direct message no longer depends on the tab entry (`:137-139`).

### New findings

R3-1. Serious: the map from an old session id to its new id is never filled in production. `delegate-first.service.ts:332-338`, `sdk-agent-adapter.ts:2160-2166`.
- Cause: the map gets an entry only if `isNewSession !== true`. The only code that sends `previousSessionId` is `sdk-agent-adapter.ts:2163`, and it always sends `isNewSession: true` too (`:2164`). The other three senders (`sdk-agent-adapter.ts:1956`, `codex-chat-adapter.ts:613`, `provider-session-chat-adapter.ts:352`) do not send `previousSessionId`. The condition comes from `fix-batch-c.md` item 2, so the author followed the brief; the brief read the flag incorrectly.
- Scenario: the gate is on, and a child session used its small edit. It starts a lane under session id `old`. The same query then reports id `new` (`rebound`). The lane fails without a result. Its parent is still `old`, because `agent-process-manager.service.ts:3163-3167` moves only lanes whose parent is the tab id. `noteLaneEnded` with `old` restores a second record from storage (`delegate-first.service.ts:399,415-428`), and that record opens. The live record stays closed, and the next direct edit is refused although the lane failed. A successful lane loses its repair window in the same way. `noteLaneChanges` and `isGated` use the same lookup.
- Reproduced with the real service: after the production payload, `openReason({ sessionId: 'new' })` is `null`. With the same payload without `isNewSession`, it is `lane-no-result`.
- The tests hide this. `delegate-first.service.spec.ts:155-180` expects the wrong result for `isNewSession: true` with a `previousSessionId`, and the recorder spec (`user-lane-submission-recorder.spec.ts:36-42`) sends a payload that production does not send.
- Correction: remove the `event.isNewSession !== true` condition at `:335`. `previousSessionId` is set only when the same record moved (`session-id-resolved-callback-registry.ts:57-64`). A new conversation in the same tab has no `previousSessionId` (`sdk-agent-adapter.spec.ts:5162-5191`), so it still makes no entry. In the tests, use `isNewSession: true` with `previousSessionId` for the move, and `isNewSession: true` without it for the new conversation.
- Limit: this needs an id change in the middle of a query, the same trigger as R2-1, so I gave it the same severity. I did not see it in a running app. The gate is off by default in this pull request.

### Checks

- Focused Jest: agent-sdk `delegate-first.service.spec.ts`, 37 passed. rpc-handlers recorder, `chat-session.delegate-first` and follow-up queue specs: all passed.
- Temporary spec with the real service and recorder (now removed): 3 cases. The held follow-up with the production payload and a closed tab passed, with one reset only. The lane ending passed without `isNewSession` and failed with it (R3-1).
- Traced, no defect found: undo, eviction at 256, a second settle, a tab reused by another session, a captured record that was evicted, and the cycle guard of the map.
- Not checked: typecheck, lint, e2e, a running app, and the rest of the pull request.

## Round 4 (batch D)

Reviewed-Run: b42c5aed-80a6-4207-96d6-f7f52e6cb328

APPROVED

### Status

- R3-1: closed. `delegate-first.service.ts:332-334` now records old id -> new id when `previousSessionId` matches the old id of the tab record. The payload that production sends (`sdk-agent-adapter.ts:2160-2166`) meets this condition, so a lane that ends under the old id reaches the live record.

### New findings

None.

### Traced

- Chain A to B to C: a lane event for A reaches the record under C.
- An id that comes back (A to B to A): the event deletes the entry of A (`:303`) before it adds B -> A, so there is no cycle.
- Resume of the old id in the same tab or in another tab: the entry is deleted, the old session gets its own gated record, and the live session does not change.
- New conversation in the same tab after a move: it has no `previousSessionId`, so events of the earlier session do not reach it.
- `inherit`: an aliased source id gives the role of the live record. An aliased target id gets its own record, and its entry is deleted (`:134`).
- Storage: if the live record was evicted, the old id restores the record under the current id. The map is not saved, so after a restart both ids restore their own saved records, and both stay gated.
- Known limit, not a finding: when the old id is resumed, an event that arrives before the id is resolved goes to the live record. A message in this interval gives the live session extra room. An edit here could use the budget of the live session, but a tool call follows the start message of the query, so the interval is very short. I did not reproduce this.

### Tests

- The tests use production payloads: `isNewSession: true` on each new-chat event, with `previousSessionId` only for a move.
- I ran the new service spec against the service from HEAD. The move test failed (`null` instead of `lane-no-result`), and the other 36 passed.
- The recorder spec also passes without this correction, because the captured record covers its case. This is correct: it tests R2-1.

### Checks

- Focused Jest on the changed tree: `delegate-first.service.spec.ts` 37 passed, `user-lane-submission-recorder.spec.ts` 12 passed.
- Temporary spec in `.ptah/tmp` with the real service (now removed): 8 cases for the chain, returning id, resume, new conversation, `inherit`, restart and eviction. All passed.
- Not checked: typecheck, lint, e2e, a running app. The author reports that typecheck and lint passed; I did not repeat them.
