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
