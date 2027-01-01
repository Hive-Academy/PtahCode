# Review of 5930d9db9b (ended sessions in the sidebar)

Scope: `git diff origin/main...HEAD`, plus the callers and listeners it touches.
Blocking: 0. Serious: 0. Moderate: 2. Minor: 1.

Path prefix for findings 1 to 3: `libs/backend/agent-sdk/src/lib/codex-app-server/`.

## 1. Moderate: the end event can hit a session that lives on

`codex-chat-session-controls.ts:229-239` (`closeFor`). New in this change.

`close()` removes the session from the map at once, but `closeFor` sends the
`tab-close` event only after `context.close()` and the scope disposal finish.
The same thread can be resumed during that wait. The driver gate does not stop
it: `admitNative` adds a second native owner and does not wait for the first.

Scenario: the user closes an idle Codex tab and opens the session again from the
sidebar before the old context has closed. The resume succeeds. Then the old
close finishes and sends `tab-close` with the same session id. Listeners key on
that id, so they treat the new session as ended. `ChatSessionService`
(`subscribeToSessionEnd`) clears its lane pins, applied role and restart level.
The spawner clears a child pause and arms its grace timer. The grace timer
itself is harmless, because it checks that the child is live again.

Confirmed with a temporary spec, now removed: with `context.close` held, the
resumed session was active, and one end event for its id came after the release.

Fix: start the close, send the event, then await the close. The map entry is
already gone at that point, so the event is true and comes before any resume:

    const closing = this.deps.close(session);
    if (held && cause === 'tab-close') this.deps.ended?.(session, cause);
    await closing;

This also sends the event on time when a context closes slowly. Add a spec that
holds `context.close`, resumes the same id and expects no later event.

## 2. Moderate: a tab close during turn admission of a resume is lost

`codex-chat-session-controls.ts:187-192`, with `codex-chat-adapter.ts:829-854`
and the `finally` at 884. An older gap, but it breaks the new rule D3.

`open()` publishes the session first. With `checkBeforeDispatch` it then waits in
`startUntilAdmitted` for the `startTurn` reply, and the `opening` entry stays in
the map. `interruptSession` finds that entry, sets `cancelled`, aborts the opening
signal and returns. Nothing reads either one after the session is published.

Scenario: the user resumes an idle Codex session with a Space open beside it
(this is when the resume path passes `checkBeforeDispatch`) and closes the tab
before `startTurn` replies. The turn runs on with no tab, the session stays live
and no end event is sent. If it is a live child, a reload opens its tab again.

Confirmed with a temporary spec, now removed: after `tab-close` in this window
the session was active, with 0 context closes and 0 end events.

A first start that is closed by its real session id is not affected, because its
`opening` entry has only the tab id as key.

Fix: after cancelling the opening, return only when no session is published for
it. Otherwise continue with the normal path. The Pi adapter does this:
`provider-session-session-controls.ts` returns early only if
`opening && !opening.session`. Keep the published session on the opening entry,
so that a close by tab id finds it too. Add a spec with a held `startTurn`.

## 3. Minor: new branches have no test

`codex-chat-tab-close.spec.ts`

- No case for a refused interrupt (`interrupt` returns false while busy) with
  `tab-close`.
- No case for a turn that ends on its own during the interrupt
  (`!accepted && !session.busy`), which is a new close path.
- The spec passes the registry to the constructor by hand. The diff adds no test
  that `registerCodexChatServices` passes it in `di/register.ts:1509`. The
  parameter is optional, so a lost argument would be silent and the original bug
  would return.

Fix: add the two cases and one container test that closes a tab and expects the
registered `SessionEndCallbackRegistry` to be called.

## Checked, no defect found

- Second close: `held` compares the session object, so one session sends at most
  one event. This also holds for a close after a pending soft stop.
- User stop and then tab close: no end event, as the context file says. The child
  is not listed after a settled turn.
- Busy child: if the turn event settles during the grace, `endOutside` does not
  report it again.
- `listUiDescriptors`: it only feeds the adoption of missing tabs. A child in its
  first turn, a paused child and a resumed child stay listed.
- Stored parent: on each path that keeps a handoff, `bindAdoptedChildren` runs
  before `bindAdoptedChildOwner`, so the "already bound" skip loses no write. A
  provisional move and a revert write nothing. A chained handoff writes the newest
  successor.
- Dependency injection: the new constructor parameters are last and optional, and
  their positions match the call in `register.ts`. The end registry is registered
  earlier in the same file.

## Checks run

- `codex-chat-tab-close.spec.ts`: passed (run with the first probe; the probe's
  own failure was a fixture error, corrected in the second run).
- `session-spawner.closed-tab.spec.ts` and `session-handoff-stored-parent.spec.ts`:
  2 suites, 313 tests passed. The count includes the spawner spec that the first
  one imports.
- Not run: type check, lint, other suites, a real Electron app.

REVISE

# Re-review of 8e3d5f3379

Scope: `git diff 5930d9db9b..8e3d5f3379`. Blocking: 0. Serious: 0. Moderate: 1. Minor: 1.

## Earlier findings

- Finding 1 (late end event): closed. `close()` removes the session from the map
  before it returns, and the event follows in the same tick, before any resume can
  publish. The registry isolates a listener that throws, so the close is still
  awaited. The new spec covers it.
- Finding 2 (close lost during turn admission): closed. The published session is
  used for both the session id and the tab id. My probe confirms one end event
  and a refused open.
- Finding 3 (tests): mostly closed. The refused interrupt and the registry wiring
  have tests. See finding 5 for the rest.

## 4. Moderate: the failed open can remove a resumed session from the map

`libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.ts`, `catch` of
`open()`: `this.sessions.delete(session.id)` and the `closed(stagedId)` block after it.

The delete does not check that the map still holds the session of this open. A tab
close during admission now makes the open fail after its session has already left
the map. If the same thread was resumed in between, the delete removes the new
session. The next check then finds no session and also sends the `closed` hook for
the id, which drops the new session's profile, tab and identity binding.

Scenario: a first start waits for `startTurn`. The user closes the tab and opens the
session from the sidebar in a new tab. The first open is keyed only by the old tab
id, so the resume is not refused as busy. If it publishes before the first open
fails, the new session keeps its context and driver lease, but the adapter reports
it as not active. Stop and close no longer reach it.

Confirmed with a temporary spec, now removed, for a close by session id and by tab
id. Before the first open failed: session active, 1 `closed` hook. After: session
not active, 2 `closed` hooks. One end event in total.

Likelihood: low. Closing the context normally rejects `startTurn` quickly, and the
resume must publish first. The unguarded delete is older, and a close by session id
could already reach it. This change adds the close by tab id. A resumed open is
safe, because its session id is also an opening key and a second resume is refused.

Fix: clean up only what this open still owns:

    const owned = !session || this.sessions.get(session.id) === session;
    if (session) {
      session.releasePageQuestions = undefined;
      if (owned) this.sessions.delete(session.id);
    }
    if (owned && stagedId && !this.sessions.has(stagedId)) { ... closed hook ... }

When `owned` is false, `close()` has already sent the hook, so this also removes the
duplicate hook. Add a spec: hold `startTurn` and `context.close`, close the tab,
resume the id from another tab, let the first open fail, and expect the new session
to be active with one `closed` hook.

## 5. Minor: one new branch still has no test

`codex-chat-session-controls.ts`, `interruptSession`: the turn that ends on its own
during the interrupt (`!accepted && !session.busy`). Fix: make `interrupt` finish the
turn and then return false, and expect one end event.

## Double cleanup

`close()` and the failed open both clean up the same session. In the Electron host
these repeats are harmless: `CodexContext.close`, the scope disposal, the driver
lease release and the credential release each act once. The repeated `closed` hook
is not harmless when the session was resumed; finding 4 covers it.

## Checks run

- `codex-chat-tab-close.spec.ts` and `register.codex-runtime.spec.ts`: passed.
- Not run: type check, lint, other suites, a real Electron app.

REVISE

# Re-review of 3be71d7ebf

Scope: `git diff 8e3d5f3379..3be71d7ebf`. No new findings. Findings 4 and 5 are closed.

## `owned` on each path into the catch of `open()`

- Fails before publish: `session` is unset, so `owned` is true. There is no map
  entry to delete. The `closed` hook runs if this open staged the id and no live
  session holds it, as before.
- Fails after publish, no close: the map still holds this session, so `owned` is
  true. The entry is deleted and the hook runs once, as before.
- Tab closed first, no resume: the map has no entry, so `owned` is false. `close()`
  already deleted the entry and sent the hook. The old duplicate hook is gone.
- Resumed in between: the map holds a different session object, so `owned` is
  false. The new session and its staged state stay.

No cleanup is lost. Apart from this catch, `close()` is the only code that deletes
from the session map, and it sends the hook in the same step. The page question,
credential, sink, context, scope, lease and child limit releases do not depend on
`owned` and still run on every path.

## Tests

- Finding 4: the spec repeats my failing sequence for a close by tab id. It checks
  that the resumed session stays active, with one hook and one end event.
- Finding 5: the spec covers the branch. It sets `busy` directly instead of ending a
  real turn, which is enough for this branch.

## Checks run

- `codex-chat-tab-close.spec.ts`, `codex-chat-adapter.spec.ts` and
  `codex-chat-adapter.queued-input.spec.ts`: 3 suites, 226 tests passed.
- Not run: type check, lint, other suites, a real Electron app.

APPROVED
