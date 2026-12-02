# Context — TASK_2026_2389_1846

Fixes GitHub issue [#1580](https://github.com/Hive-Academy/PtahCode/issues/1580):
"Race between chat:resume of another session and an offline parent activation in the
same tab". Relates to #1575 (offline-parent delivery), #1577 (tab close with no RPC).

## Root cause

`ChatSessionService.activateOfflineParent(S1)` resumes an offline parent session `S1`
into tab `T1` through `activateSession(...)`. After the resume settles, it makes one
final ownership check (`chat-session.service.ts`, now ~3117) before declaring the
activation successful:

```ts
if ('resumed' in activation && activation.resumed &&
    (end.tabRebound || !this.followUpQueue?.isTabBoundToSession(sessionId, end.tabId))) {
  await this.endRecoveredSession(sessionId);
  return { activated: false, reason: 'not-owned' };
}
```

`end.tabRebound` is set by `streamBroadcaster.invalidateStreamEndsForTab(tabId, newSessionId)`,
and `isTabBoundToSession` reads `followUpQueue.noteTabSession(sessionId, tabId)`'s map. Both of
those setters, however, were only called from inside `resumeSessionUnderIntent` (the `chat:resume`
handler for session `S2`) **after** `await Promise.all([historyPromise, cliPromise])` — i.e. after
`readForResume` (disk I/O) completed. The handler's own request-admission signal
(`beginUserIntent`, which `activateOfflineParent`'s `preflight()` does consult) is registered
synchronously up front, but `activateSession`'s internal `cancelled` callback (which wraps
`preflight()`) is only invoked at two checkpoints — after `gateAccount` and after
`beginDrive` — not again once the actual SDK resume (`autoResumeIfInactive`) is in flight. The
final ownership check after that resume completes therefore relies solely on `tabRebound` /
`isTabBoundToSession`, not on `hasUserIntent`.

### Triggering interleaving

1. `activateOfflineParent(S1)` for tab `T1` passes both `cancelled()` checkpoints inside
   `activateSession` and enters the real SDK resume (`sdkAdapter.resumeSession(S1)` via
   `autoResumeIfInactive`).
2. `chat:resume(S2, T1, activate: false)` arrives. `resumeSession` registers `beginUserIntent`
   synchronously, then the handler proceeds into `resumeSessionUnderIntent`, awaiting
   `metadataLoad` / `folderCheck` / `readForResume` before it used to call `noteTabSession` /
   `invalidateStreamEndsForTab` (old code, ~line 2662-2668).
3. `sdkAdapter.resumeSession(S1)` finishes **before** step 2's `readForResume` resolves, so
   `S1`'s tab/session binding (`followUpQueue.tabSessions.get(T1)`) still reads `S1`, and no
   `end.tabRebound` flag has been set yet.
4. `activateOfflineParent`'s final check at line ~3117 sees `isTabBoundToSession(S1, T1) === true`
   and `tabRebound === false`, so it returns `{ activated: true }` for `S1` in tab `T1`.
5. `chat:resume(S2, T1)` later finishes and calls `noteTabSession(S2, T1)`, rebinding the tab to
   `S2` — but `S1` was already (wrongly) activated/driving in that tab in the meantime.

## Fix

Move the tab-binding registration (`streamBroadcaster.invalidateStreamEndsForTab` +
`followUpQueue.noteTabSession`) from inside `resumeSessionUnderIntent` (after `readForResume`)
to the synchronous top of the public `resumeSession` method, right next to the existing
`beginUserIntent(...)` call and before any `await`. This is the issue's proposed option 1:
"Register the tab binding change at `chat:resume` entry, before its first await."

Because this now runs synchronously as soon as the `chat:resume(S2, T1)` RPC handler starts
(same turn as `beginUserIntent`), `end.tabRebound` is set well before `activateOfflineParent`'s
final ownership check can run, regardless of how slow `readForResume` or the SDK resume are.
No behavior other than the ordering changes: the same two idempotent, synchronous, in-memory
calls run unconditionally on `params.tabId`, just earlier.

File: `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts`.

## Test plan

Add a focused unit/integration-style test in
`libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.spec.ts` (or the closest
existing spec for this service) that:
- Starts `activateOfflineParent(S1)` for tab `T1` and lets it pass into the SDK resume stage
  (stub `autoResumeIfInactive`/`sdkAdapter` to resolve only after a controlled gate).
- While that SDK resume is still pending, calls `resumeSession({ sessionId: S2, tabId: T1 })`.
- Resolves the SDK resume for `S1`.
- Asserts `activateOfflineParent` returns `{ activated: false, reason: 'not-owned' }` (and that
  the recovered `S1` session was ended), proving the rebind signal is visible in time.

This fails before the fix (old call site, after `readForResume`) and passes after (call site
moved to the synchronous top of `resumeSession`).
