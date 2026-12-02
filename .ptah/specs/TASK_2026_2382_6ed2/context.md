# Context — Fix git status timeout toast on session switch (Electron)

Closes GitHub issue #1602.

## Root cause

1. **Retry storm (the real bug).** `GitStatusService.switchWorkspace()`
   (`libs/frontend/git-ui/src/lib/services/git-status.service.ts`) eagerly
   calls `git:info` on every switch to a workspace whose cached state is not
   "fresh" (`CACHE_TTL_MS` = 5 s). After a `git status` read times out —
   whether the backend's own `GIT_STATUS_TIMEOUT_MS` (30 s,
   `libs/backend/vscode-core/src/services/git-info.service.ts`) fires, or the
   renderer's 75 s `rpcCall` itself gives up — `markReadFailed()` clears the
   cache entry's `fetchedAt`, so the *very next* switch back to that
   workspace is never "fresh" and always re-fetches. Under load (several
   worktrees, several `npm run verify` checks), a timeout almost always means
   the host is overloaded; the backend already knows this and skips its own
   watcher-driven refresh for `GIT_STATUS_TIMEOUT_BACKOFF_MS` (30 s) after a
   timeout — but that backoff was never applied to the on-demand `git:info`
   path the UI uses. So every switch back to a slow workspace queued another
   `git status` child behind the same stalled host, reproducing the timeout
   (and the toast) on every switch, and making the overload worse.
2. **Misleading label (secondary).** `GitStatusAttentionService` never sets
   `sessionTitle` on its notice (it is workspace-scoped, not session-scoped),
   so the shared notification card's `sessionName()` fallback
   (`libs/frontend/notification-center/.../notification-center.component.ts`
   and `notification-snackbar.component.ts`) always printed the literal
   string "Session unavailable" for a git-status notice — even for a
   perfectly live session, as seen in the issue ("`Session unavailable` —
   `host-routing-hooks`"). `host-routing-hooks` there is just the worktree's
   folder name.

## Fix

1. Added a frontend-only timeout backoff (`GitStatusService.TIMEOUT_BACKOFF_MS`
   = 30 s, mirroring the backend's `GIT_STATUS_TIMEOUT_BACKOFF_MS`) tracked in
   a new `lastTimeoutAt` map, set from `noteTimeout()` whenever a `git:info`
   read resolves with `statusUnavailable: 'timeout'` (both the backend-origin
   success-shaped timeout and the renderer-level `RPC timeout` failure).
   `switchWorkspace()` now skips its automatic eager re-fetch while a root is
   within this window, showing the last-known (still accurate) state
   instead of spawning another doomed `git status` process. This is scoped
   to the *automatic* switch path only: `fetchGitInfo()`'s own guard (and
   therefore the explicit Retry action, which calls `refresh()` directly)
   is untouched, so a user's explicit Retry always attempts — this already
   matched the existing precedent for `root-unavailable` (frontend
   `unavailableRoots` backoff) and for 'timeout'/'locked' in
   `git-status.service.spec.ts`'s "keeps the last good data across repeated
   failures" test, which this change must not (and does not) break.
2. `sessionName()` in both notification components now returns the workspace
   name for a `source: 'git'` item instead of the generic session fallback.

## Not changed

`GitStatusAttentionService`'s existing "resolve the old workspace's notice on
switch, recreate for the new one" behavior is left as is — it is covered by
an existing passing test (`git-status-attention.service.spec.ts`: "resolves
on recovery and on workspace change") and is a separate, intentional design
choice, not the root cause of the repeated-toast symptom.

## Verification

- `npm run verify -- --related -p @ptah-extension/git-ui,@ptah-extension/notification-center`
  — 2 tasks succeeded (log: `.ptah/tmp/verify-related.log`).
- `npm run verify -- -t lint,typecheck -p @ptah-extension/git-ui,@ptah-extension/notification-center`
  — 4 tasks succeeded (log: `.ptah/tmp/verify-lint-typecheck.log`).
- No Angular template changed; `typecheck-templates` not required.
- Electron is the priority host; this fix is in shared libs the Electron
  renderer (`apps/ptah-extension-webview`) consumes. No visual/UI shape
  change beyond the notice's primary-line text, covered by the new specs.
