# Context - Strengthen chat:tab-closed test coverage (issue #1631)

## Request

GitHub issue #1631, a follow-up to #1577 / PR #1630. Codex review round 2
approved the #1577 fix but left one Minor note on coverage breadth
(`.ptah/specs/TASK_2026_2388_2db8/review-codex-round2.md`):

> The new specs cover both old tab-only failure modes. They leave the positive
> stream-end case and the same-session/different-tab guard untested. All three
> would pass if the end mutation were removed or changed to stop every end found
> by session ID. The session-level specs at `chat-session.follow-up-queue.spec.ts:614`
> also pass without the broadcaster call, so they do not lock in the delegation
> or the parent-delivery outcome.

The issue asks for exactly these tests:

- `ChatStreamBroadcaster.noteTabClosed`: a positive test that the matching
  (tabId, sessionId) pair's end record is marked `stopped: true` directly, not
  only through the active-run path, and a same-session/different-tab negative
  case.
- `ChatSessionService.noteTabClosed`: assert it delegates to
  `streamBroadcaster.noteTabClosed` (spy), and extend the
  `activateOfflineParent` / parent-delivery tests so that after `noteTabClosed`
  a resume into the closed tab is declined and an unrelated tab/session pair
  stays eligible for recovery.

Every new assertion must be able to fail; mutation evidence belongs in
`decisions.md`. No production code changes.

## Code under test

- `libs/backend/rpc-handlers/src/lib/chat/streaming/chat-stream-broadcaster.service.ts:162`
  (`noteTabClosed` marks only the exactly matching run/end records).
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:3173`
  (`ChatSessionService.noteTabClosed` clears the tab binding and delegates).
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:3375`
  (`activateOfflineParent` reads the end record and declines with
  `reason: 'stopped'` when it is clean but stopped).

## Changes

Three spec files, no production code:

1. `chat-stream-broadcaster.service.spec.ts` - three cases:
   - matching end record marked stopped directly (no active run);
   - same session, different tab, completed end record untouched;
   - same session live on a different tab, live run untouched.
2. `chat-session.follow-up-queue.spec.ts` - the broadcaster double now records
   `noteTabClosed`, and one test asserts the service delegates the exact pair.
3. `chat-session-parent-delivery-activation.spec.ts` - the harness exposes the
   real `noteTabClosed` RPC path; one test proves a matching close declines the
   parent-delivery resume with `reason: 'stopped'`, and an `it.each` proves an
   unrelated tab or session keeps recovery eligible.

## Verification

- Focused Jest run of the three specs: 106 passed, 0 failed.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/rpc-handlers`:
  2 tasks succeeded.
- `npm run verify -- --related -p @ptah-extension/rpc-handlers`: 1 task succeeded.
- Mutation checks M1-M5 recorded in `decisions.md`.
