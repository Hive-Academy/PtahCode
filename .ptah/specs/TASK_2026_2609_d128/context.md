# Context

## Defect (Major, macOS, release v2.1.5)

Code from PR 2011 (merge 63af8a549f). A repository clone or create in the onboarding Project step
continues after the user closes the window. The reopened window has a new `webContents` ID. It
cannot see or cancel the operation, new operations return `busy`, and completion is never shown.
A GitHub CLI installation has the same problem. Proved by code reading, not reproduced.

## Design choice: adoption

The next main window adopts the work of a destroyed window.

- Adoption moves the owner window ID. It happens in `GithubSetupService.getState`, only for the
  current desktop main window and only from destroyed windows. The RPC window check does not change,
  so another window or a remote client gets no new access.
- Clone and CLI installation continue. The new window sees state, progress and result, and can
  cancel.
- Create: if the window closes before the create request starts, the request is never sent and the
  new window sees `cancelled`. If the request already started, the flow continues and the new window
  sees that the repository exists (`remote.createdByPtah`).
- Sign-in: cancelled on window close, because the one-time code belongs to the old document. The new
  window sees the result and can retry a stop that failed.
- Quit behavior (`terminateAll`) does not change.

Reason: the change is small (ownership transfer in the runner and the service, no renderer change)
and it loses no user work. It meets the preferred design of the request.

## Electron window port

The adoption depends on two facts of `electronGithubWindow`:

- A closed window stays referenced while the app runs without a window. The port now checks
  `isDestroyed()` before it reads `webContents`, so a change report cannot throw into the work.
- The `destroyed` handler uses the window ID read when the listener was attached.

## Verification

- Related tests, lint, `typecheck` and `typecheck-spec` of `cli-agent-runtime` and `ptah-electron`
  pass.
- 23 of the first 24 regression tests failed on the unchanged sources. The other one is a guard.
- Independent logic review: approve, after one Major and one Minor finding were fixed.
- Not done: no reproduction in a real Electron window on macOS. No rendered UI changes.

## Pull request review (PR 2015)

- CodeRabbit (Minor, fixed): when a window close cancelled the retry of an unconfirmed create, the
  next refusal named the cancelled retry. It now names the unconfirmed attempt, so Check Created
  works.

## Follow-ups

- A sign-out that still runs when the window closes makes the next window busy until it ends.

## Minor findings of the review

- m3 (unconfirmed create blocks owner/name after a new window): fixed by adoption.
- m1 (quit during a clone leaves a partial folder that no later launch shows): follow-up. It needs a
  persisted record of operations.
- m2 (Windows publish can replace a file that appears between the check and the rename):
  follow-up. It needs a different publish primitive.
