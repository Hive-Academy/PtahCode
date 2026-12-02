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
   A new `identityPhrase()` helper collapses the "X in X" repeat this would
   otherwise cause in every aria-label and the Dismiss button's label
   (git has no session, so `sessionName` and `workspaceName` are now the
   same string for it).

## Independent review (Codex CLI, before first push)

Reviewed `HEAD` (commit 3ccc524403). Findings and disposition:

- **Serious** — `git-status-attention.service.ts:43`. Switching away
  resolves the notice; switching back re-publishes it as a brand-new
  snackbar even when the backoff correctly skipped the RPC, so the toast
  still visually re-pops on every switch back to a still-broken workspace.
  **Not fixed in this PR.** `GitStatusAttentionService` only observes the
  *active* workspace's signals, so it cannot know a backgrounded
  workspace is still broken without an explicit per-workspace status API
  from `GitStatusService` (none exists today) — a bigger, riskier change
  to a service with two prior hardening passes (TASK_2026_576,
  TASK_2026_855). It is also the exact behavior an existing, deliberately
  written test enforces (`git-status-attention.service.spec.ts`: "resolves
  on recovery and on workspace change"), so changing it is a product
  decision, not a local code fix. The retry-storm fix above already
  removes the part of this that mattered most — no new backend load, no
  new timeout — so what is left is a cosmetic re-animation, not a
  resource or correctness problem. Recorded here as a named follow-up
  rather than silently dropped.
- **Moderate** — `git-status.service.ts` (`fetchGitInfo`). The generation
  guard discarded a late timeout for a root the user had already switched
  away from, so `noteTimeout` never ran for it and a later switch back
  would immediately re-fetch (defeating the backoff for exactly the
  multi-worktree switch-storm scenario issue #1602 asks about). **Fixed**:
  `noteTimeout` now runs unconditionally on every resolved/thrown result,
  before the `isCurrent()` check; only the signal/cache update
  (`applyGitInfo`/`markReadFailed`) stays gated on it. New test: "still
  backs off a root whose timeout resolves only after the user switched
  away (#1602)".
- **Minor** — a healthy watcher push left a stale timeout marker in place
  (it could suppress a switch re-fetch for up to 30 s after the root had
  already recovered), and a thrown transport error didn't clear/set the
  marker like a resolved one does. **Fixed**: `applyGitInfo` (reached by
  both the RPC and the push path) now also calls `noteTimeout`, and the
  `catch` branch of `fetchGitInfo` now does too.
- **Minor** — the git-card aria-labels and Dismiss label read "for
  host-routing-hooks in host-routing-hooks" once `sessionName` started
  returning the workspace name. **Fixed**: added `identityPhrase()`,
  used everywhere a label concatenated `sessionName + ' in ' +
  workspaceName`; it collapses to just the workspace name for `source:
  'git'`. Covered by new aria-label assertions in both component specs.

No Blocking findings. All fixable findings addressed in this same round
per the project's one-fix-round rule; the Serious finding's disposition
is recorded above rather than silently skipped.

## Verification

- `npm run verify -- --related -p @ptah-extension/git-ui,@ptah-extension/notification-center`
  — 2 tasks succeeded both before and after the review fix round (logs:
  `.ptah/tmp/verify-related.log`, `.ptah/tmp/verify-related-2.log`).
- `npm run verify -- -t lint,typecheck -p @ptah-extension/git-ui,@ptah-extension/notification-center`
  — 4 tasks succeeded both before and after the review fix round (logs:
  `.ptah/tmp/verify-lint-typecheck.log`, `.ptah/tmp/verify-lint-typecheck-2.log`).
- No Angular template changed; `typecheck-templates` not required.
- Electron is the priority host; this fix is in shared libs the Electron
  renderer (`apps/ptah-extension-webview`) consumes. No visual/UI shape
  change beyond the notice's primary-line text and label wording, covered
  by the new specs.

## Follow-up (not in this PR)

The switch-back re-toast is fixed in this PR: `GitStatusService.outageId`
gives each root's current outage an identity (advanced on recovery or a
changed reason, also for updates to inactive roots), and
`GitStatusAttentionService` gives each outage its own notice presentation
and suppresses a repeat snackbar only for an outage whose snackbar was
listed as eligible after publication. A healthy read that resolves after
the user switched away still updates that root's cache and ends its outage;
a failure from a read that started before a newer healthy observation is
dropped, while that order guard never drops a healthy outcome (arrival order is not
host read order). Remaining limits, not in
this PR: the attention service remembers at most 32 presented outages and
the status service drops a root's outage identity when its cache entry is
evicted (12 roots), so returning to an evicted, still-failing root can toast
again; Retry from a restored Recent row ignores the 30 s switch backoff by
design (explicit user action); a healthy read that resolves after the user
already returned to its root without a new fetch is still dropped by the
generation guard until the next read or push; an outage whose warning
expired while the dock was visible is not toasted when the dock hides, only
on the next return to that root.
