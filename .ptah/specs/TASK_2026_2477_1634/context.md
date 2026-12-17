# Context

## Origin

GitHub issue #1634 (upstream Hive-Academy/PtahCode), a follow-up from the
round-3 Codex review of #1580 (PR #1633):

> Minor - Session and tab UUIDs share a lookup key. `beginUserIntent` inserts
> under both raw IDs, and `hasOtherSessionIntent` reads the raw tab key
> (`chat-session.service.ts:3314-3335`, `:3353-3360`). If the recovering tab's
> ID equals another session's ID, an open request for that session in a
> different tab can appear to contend for the recovering tab and interrupt its
> stream (`:3138-3140`). Track the intent's tab as well as its owner, or
> namespace the keys.

## Relevant code

`libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts`

- `UserIntent` (owner session id), `userIntents`, `recoveryWatches`,
  `activationGates`.
- `beginUserIntent` registers one `UserIntent` under the raw session id and
  the raw tab id; `hasUserIntent` reads those raw keys; `hasOtherSessionIntent`
  reads the raw tab key and compares the intent's owner.
- `withRecoveryWatch` registers a `RecoveryWatch` under the same raw ids and
  `beginUserIntent` / `withActivationGate` mark them `userArrived` by raw id.
- `recoverAfterWatchdogStop` / `recoverCancelledContinuation` /
  `activateOfflineParent` build the key list with
  `[...new Set([sessionId, tabId])]` and pass it to all of the above.

## Failure scenario

Recovering tab `T` for session `S1`. An unrelated session has id `T` and opens
`chat:resume` in tab `T2`: `beginUserIntent([T, T2])` stores its intent under
`T`. When `S1`'s SDK resume settles, `hasOtherSessionIntent(T, S1)` finds that
intent (owner `T` != `S1`), concludes the tab is contested, ends the stream it
just resumed and reports `user-active`. The same shared key also lets the
unrelated intent mark `S1`'s recovery watch as `userArrived`, standing a
watchdog recovery down.

## Constraints

- Work only in the `user-intent-keys` worktree.
- Keep all existing behavior and specs passing.
- Memory-safe verification only (see `CLAUDE.md`).
