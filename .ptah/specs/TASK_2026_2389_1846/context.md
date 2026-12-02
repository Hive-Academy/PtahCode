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

## Fix (revised after Codex review — see below)

The first attempt moved the tab-binding registration
(`streamBroadcaster.invalidateStreamEndsForTab` + `followUpQueue.noteTabSession`) to the
synchronous top of `resumeSession`, before any `await`. A cross-family Codex review (Serious
finding, `review-codex.md`) correctly flagged that this makes a `chat:resume` that ultimately
*fails* (account-gate refusal, missing folder, a `readForResume` exception) still commit the
tab/queue ownership change, which it previously never did — a different regression (one tab
could seize follow-up ownership for a session whose resume never actually succeeded, and an
offline parent's stream-end could stay marked `tabRebound` from a resume that didn't pan out).

The adopted fix instead reuses a signal that is **already** registered synchronously, with no
such side effect: `beginUserIntent([sessionId, tabId])`, called at the very top of
`resumeSession` before any `await` (unchanged, pre-existing code). `beginUserIntent` only ever
sets a transient marker consumed by `hasUserIntent`, cleaned up in a `finally` (`intent.end()`)
regardless of whether the call later succeeds or fails — so leaning on it has no failure-mode
side effect.

`activateOfflineParent`'s `preflight()` closure already checks `hasUserIntent(keys)` before
starting the SDK resume, but only at discrete checkpoints *before* `activateSession` is called
(`beforeRead` / `afterMetadata` / `afterFolder`) and via the `cancelled` callback passed into
`activateSession`, which is itself only polled after `gateAccount` and after `beginDrive` — not
again once the real SDK resume is in flight. The **final** post-resume ownership check (originally
only `end.tabRebound || !isTabBoundToSession(...)`) never re-checked `hasUserIntent` at all.

Fix: add the same `watch.userArrived || this.hasUserIntent(keys)` check to that final
post-resume branch, before the existing `tabRebound` / `isTabBoundToSession` check (which stays,
unchanged, as a second line of defense for the case where the other session's resume completed
quickly enough to have already rebound the tab). Note `preflight()` itself cannot be reused
verbatim here: its first branch, `hasLiveSessionStream(sessionId, end.tabId)`, becomes true as
soon as `S1`'s resume has started streaming — calling the whole closure would short-circuit to
`{ activated: true }` before ever reaching the `hasUserIntent` check.

File: `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts`. No change to
`resumeSession` / `resumeSessionUnderIntent` remains in the final diff — the late
`invalidateStreamEndsForTab` + `noteTabSession` call site (after `readForResume`) is unchanged.

## Test plan

`chat-session-parent-delivery-activation.spec.ts` gained one new test, "declines when a
concurrent chat:resume of another session starts before this SDK resume settles (#1580)":
- Pauses `S1`'s SDK resume mid-flight (mocked `adapter.resumeSession`, gated on a deferred).
- Starts `activateOfflineParent(S1)` for tab `T1`; waits until it is inside the paused resume.
- Starts `resumeHistory(other)` for the same tab, with `historyRead.readForResume` deliberately
  left pending (deferred), so the old tab-binding signal cannot have fired yet.
- Releases `S1`'s resume (it settles first) and asserts the activation now resolves
  `{ activated: false, reason: 'user-active' }` — not `{ activated: true }`.
- Then resolves the pending history read and asserts the `other` resume still succeeds and ends
  up bound to the tab, confirming the parent's decline didn't block the real request.

Verified by temporarily restoring `chat-session.service.ts` to the exact `origin/main` content
(no fix) and running only this test: it fails with `{ activated: true }` (the bug). With the fix
restored, the full spec (13 tests) passes.

## Review

Cross-family review by a Codex lane (`review-codex.md`) on the first attempt returned
`VERDICT: CHANGES_REQUESTED` with one Serious finding (the failure-mode side effect described
above) and one Moderate finding about `adoptFollowUps` ordering interacting with the new early
write — both are moot under the revised fix, which makes no change to `resumeSession` /
`resumeSessionUnderIntent`. Its Minor finding (test clarity) was addressed by renaming the test
and tightening its comments. A second Codex review round ran on the revised diff.
