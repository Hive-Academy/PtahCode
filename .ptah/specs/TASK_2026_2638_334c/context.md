# TASK_2026_2638_334c context

PR: https://github.com/Hive-Academy/PtahCode/pull/2062

## Background

The PtahCode Review bot reported on #2050, #2052 and #2056 (rated Major on #2056) that
`ProviderSessionPool.sameConnection` compared the Antigravity workspace root with strict
equality. On Windows a drive or folder case difference made `acquire()` reopen a warm
process, or refuse a steer with `unavailable` while a turn ran. The v2.1.5 orchestrator
decided to fix it in a separate PR after the three PRs merged and before the release.

## Change

- `sameConnection` uses `sameWorkspaceRoot()`, like `peekAvailableCommands()`.
- New spec sets `process.platform` to `win32` and restores it in `finally`. It fails
  without the fix.

## Not in scope (follow-up after v2.1.5)

- A typed Antigravity slash command on a live session does not apply the new model and
  effort (`chat-slash-command-router.service.ts`, `resumeSession` logs
  `provider-session-resume-options-not-applied`). The fix changes settings on a session that
  can be busy, so it waits for a separate task.

## Review

Independent logic review of 94116a1ee3: no confirmed defect. Empty roots cannot reach the
pool (chat and history paths reject them), `resolve` is still used, and both reads of
`entry.workspaceRoot` now use the helper.
