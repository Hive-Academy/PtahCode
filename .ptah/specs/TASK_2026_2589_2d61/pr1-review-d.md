REVISE

# Code Logic Review (pass D): TASK_2026_2589_2d61

Score 5/10. 0 Blocking, 7 Serious, 8 Moderate, 3 Minor.

All of this code is dormant, so no user is affected today. The Serious items should be fixed before M2 wires it. A 6 would need no path that stalls or misroutes without a signal. A 4 would need a defect that corrupts stored data on a normal path, and I found none.

Paths: `RM` = `libs/backend/remote-machines/src/lib`, `MU` = `libs/frontend/machines-ui/src/lib/services`.

## Serious

### S1. Command workspace is not checked against the authorised location
- `RM/chat-connection.ts:882-922`
- Scenario: the grant check and the ledger use `location.workspaceId`, but the wire sends `params` unchanged. `params.workspaceId` (or `params.target.workspaceId` for `session.mode.set`) can name another workspace.
- Impact: the command runs in the wrong project, and the ledger records a different one. Only the worker's own grant check is left.
- Fix: before `ledger.record`, reject with `INVALID_PARAMS` when any workspace in `params` differs from `location.workspaceId`.

### S2. A received receipt is discarded if the connection changes
- `RM/chat-connection.ts:922-929`
- Scenario: `callV2` resolves with `accepted`, then the socket is replaced or closed before `requireCurrent`. The method throws `NOT_CONNECTED`, and the ledger stays `pending`.
- Impact: the caller sees "not sent" for work that was accepted. A retry with a new operationId sends the prompt twice.
- Fix: persist the receipt before `requireCurrent`, because it belongs to this operationId whatever socket is active. After the send, report a distinct "unknown" outcome, not `NOT_CONNECTED`.

### S3. The ledger is never pruned, so sending eventually fails for good
- `RM/controller-receipts.ts:19-21,427-448,654-660`
- Scenario: entries are only added. The 4 MiB cap on pretty-printed JSON is reached after several thousand commands, well before the 10,000 entry cap (estimate from the entry shape).
- Impact: every later `record` throws `LEDGER_TOO_LARGE`, so no command can be sent until the file is edited by hand.
- Fix: evict the oldest terminal entries (`ended`, `refused`, `applied`) inside the serialised write, and test the limit.

### S4. Frame overflow or a gap stalls a view with no signal
- `RM/chat-connection.ts:1349-1351` (1024 buffer) and the hold branch at the end of `processAttachedFrame` (512 held).
- Scenario: more than 1024 frames arrive during an attach, or one frame is missing. Extra frames are dropped silently. `applied` stops at the gap, later frames are held and then dropped.
- Impact: the transcript freezes while the view still says attached.
- Fix: on overflow, or when the held set is full, mark the view as gapped, notify through a callback, and re-attach once from `applied`.

### S5. Multi-page watch updates leave the store stuck
- `MU/remote-work-store.ts:406-452`
- Scenario: a `watch` page has `next !== null`. It is staged and `catchUp` becomes `catching-up`. Line 407 then rejects the next `watch` page because `catchUp` is not `ready`.
- Impact: the machine stays disabled until reconnect. If the caller switches to `snapshot` mode to finish, line 454 replaces the whole committed set with only the delta pages.
- Fix: accept watch continuations that match the staged epoch and revision, and merge the staged pages into `committed` on the last page.

### S6. Replay gating contradicts itself
- `MU/remote-work-store.ts:685,859` and `MU/remote-chat-adapter.ts:187-197`
- Scenario A: a session never passed to `setSessionCaughtUp` counts as caught up, and a new generation clears the map (line 328). Send is enabled after reconnect before session replay has started.
- Scenario B: once M2 sets `caughtUp=false` during replay, `resolveGrant` returns null, so `projectEvent` rejects the replayed events themselves. They never reach the view cursor. The same happens during work-list catch-up.
- Fix: for `bound` sessions require `get(sKey) === true` for actions, and give `projectEvent` an authority check that does not depend on catch-up.

### S7. The adapter allows the same draft to be sent twice
- `MU/remote-chat-adapter.ts:200-217`
- Scenario: Enter pressed twice, or Enter plus click, dispatches two `send` intents with the same `draftRevision`. Both reach the transport. The intent has no operationId, so later layers cannot tell them apart. The M0 note says "the dispatcher owns surface policy", but no dispatcher exists yet.
- Fix: keep the in-flight and last-delivered (`done` or `unknown`) `draftRevision` in the adapter and block repeats. A rebuilt adapter needs the same guard in M2 or main.

## Moderate

- **M1. Older draft overwrites newer.** `RM/controller-receipts.ts:556-567`: `saveProtectedDraft` has no revision check, so a late save of revision 3 replaces revision 4. Reject a lower revision.
- **M2. No cross-process or cross-instance lock.** `RM/controller-receipts.ts:293-316,418-451`: two first opens can mint two installation ids, and two writers can lose each other's entries. Use an exclusive create or a lock file, or state and enforce a single owner.
- **M3. Swallowed receipt write.** `RM/chat-connection.ts:928`: `.catch(() => null)` hides a full disk or corrupt ledger. Report it through an error callback.
- **M4. Auto-attach failure is invisible.** `RM/chat-connection.ts` in `open()` (`attachOwnerInternal(...).catch(() => undefined)`): a non-history failure leaves the view detached while the machine shows `connected`, with no retry and no callback.
- **M5. A throwing view callback loses the event.** `RM/chat-connection.ts:1376-1378` (same order in the contiguous and drain paths): `applied` advances before `onEvent`, so replay skips the event. A throw during attach is also reported as `CONNECTION_CLOSED`. Advance after the callback, or catch and mark the view failed.
- **M6. Leaked wire subscriptions and owners.** `RM/chat-connection.ts:1003-1012`: replacing a view drops its ref without `session.detach`. The old in-flight attach can then delete the new view's ref for the same key (`if (!hadRef)`), so the later detach sends nothing. `detachView` (`:1270`) never removes the owner from `owners`, so callbacks pile up for the life of the connection.
- **M7. Revoked workspaces stay visible.** `MU/remote-work-store.ts:312-327,777-838`: when the authorised set shrinks, `committed` keeps the old items and `workItems`, `workView` and `backgroundWork` do not filter them. Prune on register.
- **M8. Remote work items are only partly validated.** `MU/remote-work-store.ts:142-157,171-177`: `state`, `cards`, `title` and `lock` are unchecked. A null item or `live: {}` throws instead of being rejected. This relies on main validating the data, which M2 must guarantee.

## Minor

- `RM/chat-connection.ts:906-915`: if the connection changes after `record` and before the send, a never-sent command stays `pending`, and retrying its id gives `DUPLICATE_OPERATION`. Mark it `refused`.
- `RM/controller-receipts.ts:163,218,323`: error messages contain file paths, against the repository's no-path error rule. `mkdir` at `:167` can also throw an unwrapped error.
- `RM/chat-connection.ts:1334-1335`: events and wire refs are keyed by session id only, not workspace.

## Five logic questions

1. Silent failure: S4, M3, M4, M5.
2. Unexpected user action: double submit (S7), view replacement (M6).
3. Wrong result from input: mismatched workspace (S1), paged watch (S5).
4. Dependency failure: disconnect around send (S2), ledger full (S3).
5. Unspecified: ledger retention, and who sets session catch-up and when.

## Scope and limits

- Read: the listed files in ranges. Some parts of `chat-connection.ts` and `transcript-event-validators.ts` were only seen elided, including `rejectToken`, `schedule` and the small validator helpers.
- `chat-intent.ts`, `chat-target.ts`, `remote-chat.types.ts` and the validator field tables: no finding. I did not do a field-by-field comparison with the producer types.
- No tests, type check or diagnostics were run (read-only review). Findings come from reading the code.
