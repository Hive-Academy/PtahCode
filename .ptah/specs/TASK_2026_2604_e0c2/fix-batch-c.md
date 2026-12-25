# Batch C: findings R2-1 and R2-2

Read first: fix-common.md, and `## Round 2` of code-review-pr1.md (same folder). Batches A and B are in the worktree, uncommitted. No other writer is active.

Write set
- libs/backend/agent-sdk/src/lib/delegate-first/delegate-first.service.ts and its spec
- libs/backend/rpc-handlers/src/lib/chat/session/user-lane-submission-recorder.ts and its spec
- libs/backend/rpc-handlers/src/lib/chat/session/chat-session.delegate-first.spec.ts, only if its fake needs the new method

## 1. The reset stays with the gate record (R2-1)
Add `captureUserMessage(ref: SessionRef): () => void` to `DelegateFirstService`. It resolves the record now. The returned function resets that same record object, whatever id or tab it has by then. If there was no record at capture time, or the record is no longer in `records`, the function falls back to `noteUserMessage(ref)`.
The recorder captures in `note()` for a message that waits for the queue, and calls the function at acceptance. A direct message keeps `noteUserMessage` at acceptance. Errors stay contained and logged as now.

## 2. A moved session id leads to the same record
Lane events and spawn failures can also arrive with an id that the session had before (`noteLaneEnded`, `noteLaneChanges`, `noteSpawnFailure`, `isGated`). Today that id restores a second record from storage.
In `onSessionIdResolved`, when the tab record moves because `previousSessionId` equals its old id and `isNewSession` is not true, remember old -> new in a map with a fixed bound. `resolveBySessionIdOnly` looks in memory first, then follows this map (safe against a cycle), then storage. When an id becomes a real session id again (resolved event, `inherit` target), drop its entry. A new conversation in the same tab (`isNewSession: true`) must not create an entry: the old session is separate then.

## 3. Pending follow-ups live outside the tab map (R2-2)
Keep them in one recorder-level map with key session id + client message id. Remove an entry on settle and on undo only. `clear`, `bind` and a tab that changes session do not touch it. Limit the map to 256 entries, oldest first out.
Acceptance must not depend on the tab entry (`this.tabs.get(tabId) !== tab`), also for a direct message: a tab closed during the send must not lose the reset. Keep "once per message".

## Tests
With the real `DelegateFirstService` and the real recorder where possible:
- queue under `old`, id moves to `new`, `delivered` with `old`: the budget of the live record is renewed.
- lane ended with parent id `old` after the move reaches the live record; after `isNewSession: true` it does not.
- queue in tab A, `clear(A)`, `delivered`: renewed. Replace the present test "discards pending follow-ups on undo and clear": undo discards, clear does not.
- a direct send whose tab is cleared before it is accepted: renewed once.

Report: append the results as `## Batch C` to fix-batch-b-report.md.
