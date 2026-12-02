# Status — TASK_2026_2382_6ed2 (GitHub issue #1602)

Paused for user-requested data migration (parent instruction). No commit or
push is in flight; the working tree is clean at the branch head below.

## Done

- Root cause found and fixed:
  1. `GitStatusService.switchWorkspace()` (libs/frontend/git-ui) eagerly
     re-fetched `git:info` on every switch to a workspace whose last read had
     timed out, with no backoff — unlike the backend's own watcher refresh,
     which already backs off for 30s after a timeout. Fixed with a new
     frontend-only `TIMEOUT_BACKOFF_MS` (30s) consulted only by the automatic
     switch-triggered fetch; explicit Retry (`refresh()`) is untouched and
     always attempts.
  2. The shared notification card always showed "Session unavailable" for
     the git-status notice (it has no session concept). Fixed: `sessionName()`
     shows the workspace name for `source: 'git'`; a new `identityPhrase()`
     helper avoids the resulting "for X in X" repeat in aria-labels.
- Independent Codex CLI review run on the diff before the first push. Its
  findings: 1 Serious, 1 Moderate, 2 Minor, no Blocking.
  - Moderate (late-resolving timeout for a root the user had switched away
    from was never recorded, defeating the backoff) — fixed.
  - Both Minor (stale backoff marker not cleared on a healthy watcher push;
    aria-label repeat) — fixed.
  - Serious (toast still re-animates on switching back into a *still*-broken
    workspace, because `GitStatusAttentionService` only watches the active
    workspace and resolves-then-recreates on every switch-away — an
    existing, separately-tested design) — **deliberately not fixed in this
    PR**; recorded as a follow-up in `context.md` under "Follow-up (not in
    this PR)". Rationale: fixing it needs a new per-workspace status API
    `GitStatusService` doesn't expose today; the resource-hammering part of
    the symptom is already gone (no new backend load/timeouts); changing the
    tested resolve-on-switch contract is a product decision, not a local
    code fix.
- Verification (memory-safe, scoped), both before and after the Codex-review
  fix round:
  - `npm run verify -- --related -p @ptah-extension/git-ui,@ptah-extension/notification-center`
    → 2 tasks succeeded.
  - `npm run verify -- -t lint,typecheck -p @ptah-extension/git-ui,@ptah-extension/notification-center`
    → 4 tasks succeeded.
  - No Angular template changed, so `typecheck-templates` was not run.
  - Logs: `.ptah/tmp/verify-related.log`, `.ptah/tmp/verify-related-2.log`,
    `.ptah/tmp/verify-lint-typecheck.log`, `.ptah/tmp/verify-lint-typecheck-2.log`.
- Regression tests added: 3 in `git-status.service.spec.ts` (switch-triggered
  backoff skips auto re-fetch but not Retry; re-fetches once the window
  passes; still backs off a root whose timeout resolves after switch-away),
  1 each in `notification-center.component.spec.ts` and
  `notification-snackbar.component.spec.ts` (workspace name shown instead of
  "Session unavailable"; no aria-label repeat).
- Three commits pushed to `fix/git-status-timeout-toast`:
  - `3ccc5244` — the main fix (backoff + label).
  - `9a0f0852` — Codex-review fix round (generation-guard gap, stale marker,
    aria-label repeat).
  - `6632b2c4` — `task.md` → `in_review`.
- PR opened: **https://github.com/Hive-Academy/PtahCode/pull/1611**
  ("Closes #1602" in the body). `task.md` status is `in_review`.

## Open / next step

- CI had not finished as of the pause: last `gh pr checks 1611` showed
  `webview-e2e` **pending** and `GitGuardian Security Checks` **pass**.
  **Next step on resume:** run `gh pr checks 1611` again; if green, report
  done; if red, read the failing job's log (`gh run view --log-failed`) and
  fix with a new commit, then push and re-check. No review comments had
  arrived yet.
- No uncommitted changes, no destructive or in-flight git operation. Branch
  head is `6632b2c4f2` on `fix/git-status-timeout-toast`, pushed to origin.
- Worktree and branch are untouched otherwise; nothing needs rollback.
