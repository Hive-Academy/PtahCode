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

Fix (first pass): add `watch.userArrived || this.hasUserIntent(keys)` to that final post-resume
branch. Note `preflight()` itself cannot be reused verbatim here: its first branch,
`hasLiveSessionStream(sessionId, end.tabId)`, becomes true as soon as `S1`'s resume has started
streaming — calling the whole closure would short-circuit to `{ activated: true }` before ever
reaching the `hasUserIntent` check.

### Round-2 Codex review: same-session false positive

A second Codex review round (`review-codex-round-2.md`) confirmed the round-1 findings were
resolved, then found a new Serious issue with the first pass above: `hasUserIntent`/
`watch.userArrived` are keyed only by `sessionId`/`tabId`, with no notion of *which* session
registered the intent. A plain `chat:resume(S1, T1, activate: false)` for the **same** session
`S1` (e.g. the webview re-reading its own transcript) also calls `beginUserIntent([S1, T1])`
synchronously, which already sets `watch.userArrived = true` for `S1`'s own recovery watch and
makes `hasUserIntent([S1, T1])` true — with no real conflict (there is no other session
contending for the tab). Before this task's fix, that was harmless: the old final check never
consulted either signal, so the successful resume stood. With the first-pass fix, the final
check now tore down (`endRecoveredSession` → `interruptSession('user-stop')`) the
just-successfully-resumed `S1` stream for no reason, whenever a benign same-session history load
happened to overlap with its SDK resume.

Fix (adopted): `UserIntent` gained a `readonly ownerSessionId: string` field, set from `keys[0]`
in `beginUserIntent` (every caller already passes `[sessionId, tabId]`). A new
`hasOtherSessionIntent(tabId, sessionId)` walks the intents registered for `tabId` and returns
true only when one belongs to a *different* session — unlike `hasUserIntent`, it does not trip on
the same session's own open call. `activateOfflineParent`'s final check now: (1) checks
`tabRebound` / `isTabBoundToSession` first and returns the durable, nonretryable `'not-owned'`
when the other session's resume has already finished (fixing a round-2 Minor finding too: the
delivery drainer backs off and retries `'user-active'` but treats `'not-owned'` as terminal, so
the already-settled case must report the latter); (2) only then checks `hasOtherSessionIntent`
and returns the retryable `'user-active'` while that other session's resume is still in flight.
`watch.userArrived` is intentionally *not* used in this new check — unlike `hasUserIntent`, it is
also legitimately set by this *same* session's own explicit activation attempts
(`withActivationGate(keys, 'user', ...)`, e.g. `chat:continue`/`chat:resume(activate: true)`,
`ensureSessionActiveForRewind`), which already serialize against the recovery's
`withActivationGate(keys, 'recovery', ...)` through the shared `activationGates` map — they do
not run concurrently with it, so no post-resume re-check is needed for them, and reusing
`watch.userArrived` here would reintroduce the same same-session false positive.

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

A second test, "does not end its own just-resumed stream for a concurrent same-session history
load (#1580)", reproduces the round-2 regression: same setup, but the concurrent call is
`resumeHistory(sessionId)` — the *same* session `S1`, not `other`. Asserts the activation still
resolves `{ activated: true }` and `adapter.interruptSession` is never called. Verified to fail
(`{ activated: false, reason: 'user-active' }`) against the prior commit (before
`hasOtherSessionIntent` existed) and pass with the fix. The full spec (14 tests) passes, and was
also verified end-to-end against the exact `origin/main` content of `chat-session.service.ts`
(no fix at all): the first new test fails there too (`{ activated: true }`, the original bug).

## Review

Cross-family review by Codex lanes, two rounds:
- Round 1 (`review-codex.md`) reviewed the first attempt (moving the tab-binding writes early
  into `resumeSession`). `VERDICT: CHANGES_REQUESTED`: Serious (a failing resume still committed
  tab/queue ownership), Moderate (`adoptFollowUps` ordering interacting with the new early
  write), Minor (test clarity). Resolved by reverting that attempt in favor of the
  `hasUserIntent`-based post-resume check (see "Fix" above) — both the Serious and Moderate
  findings are moot once `resumeSession` / `resumeSessionUnderIntent` are back to their
  `origin/main` form.
- Round 2 (`review-codex-round-2.md`) reviewed the `hasUserIntent`-based check. Confirmed the
  round-1 Serious/Moderate findings resolved. Found a new Serious issue (the same-session false
  positive — a benign same-session history load could tear down the just-resumed stream) and a
  Minor issue (reporting the retryable `'user-active'` even when the durable `'not-owned'` was
  already determinable). Both resolved by the `hasOtherSessionIntent` fix and check reordering
  (see "Round-2 Codex review" above).
- Round 3 (`review-codex-round-3.md`, run on PR #1633 at `e6ee0abd4f`) confirmed both round-2
  findings resolved and found no new blocking issue. One new Minor finding: `beginUserIntent`
  registers under raw `sessionId`/`tabId` strings in the same map, so a session UUID that
  happens to equal another tab's ID could theoretically cross-contend (pre-existing pattern,
  not introduced by this fix — `hasUserIntent` has the same property). `VERDICT: APPROVED`.
  Deferred to a follow-up issue per the coordinator (do not block this fix on it).
