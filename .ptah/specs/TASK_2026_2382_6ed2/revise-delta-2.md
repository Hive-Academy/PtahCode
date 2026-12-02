# Revise delta 2 — response to review-codex-delta-2.md

All four findings were confirmed against the code and closed. Files changed:
`libs/frontend/git-ui/src/lib/services/git-status.service.ts`,
`git-status-attention.service.ts` and both specs.

## 1. Serious — new outage inherits suppression — closed

Confirmed: inactive-root updates only wrote the cache (`applyGitInfo` ->
`writeCache`), and the attention map keyed on key+reason, so a recovery plus
a new same-reason failure while B was active was dismissed as already shown.

Fix: `GitStatusService` tracks a per-root outage identity (`trackOutage`,
called from `writeCache` for any root and `setSignals` for the active root);
it keeps the id while the reason is unchanged, starts a new one on a changed
reason, and deletes it on recovery, on cache eviction and in
`removeWorkspaceState`. The active root's id is exposed as `outageId()`.
`GitStatusAttentionService` deduplicates on that id (`presentedOutages`).

Tests: `git-status.service.spec.ts` "keeps the outage id for an unchanged
outage and advances it when an inactive root recovers and fails again";
`git-status-attention.service.spec.ts` "toasts a new outage that replaced a
resolved one while the workspace was inactive" (fails on the old key+reason
logic).

## 2. Moderate — inline suppression erases the first toast — closed

Confirmed: `shownReasons` was written whenever a failure was observed,
including with the dock visible.

Fix: an outage is remembered only when its snackbar was eligible
(`!visible`). Inline suppression and same-workspace visibility behaviour are
unchanged (dismissal still requires a switch).

Tests: "toasts on return when the first failure was only seen with the dock
visible" (dock-visible -> away -> dock hidden -> return toasts; second return
deduplicated), and "shows the warning when the dock hides after returning
with it visible".

## 3. Moderate — synthesized timeout survives expiry and a different failure — closed

Confirmed: `markReadFailed` returned early without last good data, so a saved
no-data `statusUnavailable: 'timeout'` stayed after a later `error` read.

Fix: without last good data, `markReadFailed` now replaces an existing
unavailable marker with the latest reason (`staleReason` stays null); with no
marker it still leaves the state alone (TASK_2026_576 RC3 unchanged).

Test: "replaces a saved no-data timeout marker with a later failure, and a
good Retry clears it" (synthesize, save, backoff expiry, `error` read, Retry
success).

## 4. Moderate — older RPC re-introduces a timeout after a good read — closed

Confirmed: `noteTimeout` ran before the generation check, unordered.

Fix: each read takes an order stamp when it starts; a watcher push takes one
when it arrives. `noteTimeout` keeps a per-root newest accepted stamp and
drops older outcomes; `fetchGitInfo` also drops publication of a superseded
outcome (a current-generation read overtaken by a watcher push otherwise
re-published the timeout over the pushed healthy data). A timeout that
resolves after switch-away with no newer observation is still accepted
(existing test "still backs off a root whose timeout resolves only after the
user switched away" passes).

Tests: `it.each(['retry', 'watcher push'])` "ignores an older read that times
out after a newer healthy %s" (good read -> older timeout -> switch back past
the 5 s TTL: healthy data, eager read issued).

## Verification

- `npm run verify -- --related -p @ptah-extension/git-ui`: 22 suites, 751
  tests passed.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/git-ui`: 2 tasks
  succeeded.
- No template change; `typecheck-templates` not run.

## Open

None of the four. Known limits are listed under "Follow-up" in `context.md`.
