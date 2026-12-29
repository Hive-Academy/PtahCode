# Test Report - TASK_2026_2474_1631

## Scope

- User request: strengthen `chat:tab-closed` test coverage per issue #1631
  (follow-up to #1577), covering the broadcaster end-record mutation, the
  same-session/different-tab guard, the service delegation and the
  parent-delivery outcome.
- Criteria tested (extracted from the issue text and the round-2 review note):
  1. Matching (tabId, sessionId) marks the end record `stopped: true` directly,
     not only through the active-run path.
  2. Same session, different tab: nothing is stopped.
  3. `ChatSessionService.noteTabClosed` delegates the pair to
     `streamBroadcaster.noteTabClosed`.
  4. After a matching close, a parent-delivery resume into the tab is declined.
  5. After an unrelated close, the tab/session stays eligible for recovery.
- Regressions covered: #1577's cross-tab over-stop (existing test at
  `chat-stream-broadcaster.service.spec.ts` still passes; M5 shows it fails
  under the old broad match).
- Review findings covered: the Minor note in
  `.ptah/specs/TASK_2026_2388_2db8/review-codex-round2.md`.
- Deliberately not tested: the renderer side of `chat:tab-closed` (out of the
  issue's scope; no renderer change in this task).

## Suites

### ChatStreamBroadcaster.noteTabClosed - unit

- Requirement: the end-record mutation and the paired (tab, session) guards.
- Cases: matching end record with no active run; same session on another tab
  with a completed end record; same session live on another tab.
- Files: `F:\My Apps\PtahCode\.claude-worktrees\tab-closed-coverage\libs\backend\rpc-handlers\src\lib\chat\streaming\chat-stream-broadcaster.service.spec.ts`

### ChatSessionService.noteTabClosed delegation - unit

- Requirement: the service forwards the exact pair to the broadcaster.
- Cases: delegated arguments (via a jest.fn double in the existing harness).
- Files: `F:\My Apps\PtahCode\.claude-worktrees\tab-closed-coverage\libs\backend\rpc-handlers\src\lib\chat\session\chat-session.follow-up-queue.spec.ts`

### Parent-delivery activation after a tab close - integration

- Requirement: `activateOfflineParent` declines a resume into a closed tab and
  keeps an unrelated pair eligible.
- Cases: matching close declines with `stopped`; another tab for the same
  session still activates; another session on the closed tab still activates.
- Files: `F:\My Apps\PtahCode\.claude-worktrees\tab-closed-coverage\libs\backend\rpc-handlers\src\lib\chat\session\chat-session-parent-delivery-activation.spec.ts`

## Execution

- Command run: `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/streaming/chat-stream-broadcaster.service.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session.follow-up-queue.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session-parent-delivery-activation.spec.ts`
- Result: 106 passed, 0 failed, 0 skipped (3 suites).
- Also run: `npm run verify -- -t lint,typecheck -p @ptah-extension/rpc-handlers`
  (2 tasks succeeded) and `npm run verify -- --related -p @ptah-extension/rpc-handlers`
  (1 task succeeded).
- Mutation checks: M1-M5 all made the intended tests fail; see `decisions.md`.
- Failures: none.
- Not executed: none.

## Verdict

- Criteria proven: 1, 2, 3, 4, 5.
- Criteria not proven: none.
- Risks a reader should know about: the positive end-record test depends on the
  stream loop having exited and left a record; if the broadcaster ever stops
  keeping end records for completed streams the test fails, which is intended.
  The parent-delivery eligibility test resumes through the harness's stubbed
  `autoResumeIfInactive`, so it proves the activation gate, not the SDK resume
  itself (already covered by the other tests in that file).
