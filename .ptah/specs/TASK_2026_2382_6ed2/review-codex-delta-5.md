Verdict: changes-needed

### Moderate — Removed roots retain ordering state indefinitely

`libs/frontend/git-ui/src/lib/services/git-status.service.ts:519`, `:648`, `:845`

1. Open and remove many distinct workspace roots or worktrees, even when no RPC is pending.
2. Each removal adds a permanent `removedAtSeq` entry. Reopening and settling reads never deletes it. Failed roots that are switched away from and evicted without explicit removal also retain their `lastFailureSeq` entries.
3. The root service retains those paths after the 12-entry snapshot cache has turned over.

Use an invalidatable lifetime token captured by pending reads, or keep a removal stamp only until all reads it invalidates have settled. Retain failure watermarks only while they can fence older pending reads, including across cache eviction.

### Moderate — An older same-root RPC can overwrite a newer inactive snapshot (existing race)

`libs/frontend/git-ui/src/lib/services/git-status.service.ts:764`, `:774`

1. Start two reads of A, then switch to B.
2. Resolve the newer A read with branch `new`, then the older A read with branch `old`.
3. Switch back within cache freshness. The older read has overwritten A's cache and refreshed its timestamp, so the dock restores `old` without reading again.

Apply same-root request ownership before changing cache or backoff for superseded RPCs. Keep the current healthy RPC eligible after a watcher failure, since watcher arrival order does not establish host read order. Add an inactive variant of the existing out-of-order spec. The same ordering hole lets an older healthy RPC clear a newer same-root RPC timeout before the active-publication guard. This predates the delta.

### Minor — The inactive structured-failure spec can pass without the publication guard

`libs/frontend/git-ui/src/lib/services/git-status.service.spec.ts:1218`

1. Run the watcher-versus-RPC test with the new failure watermark in place.
2. The watcher gets a later sequence and the older RPC exits at the watermark before reaching the inactive cache branch.

Add a case where A has a healthy cached snapshot, the pending structured failure settles with B active, and no intervening observation fences that failure. Also extend the removal table to reject the RPC promise and cover a pre-removal read settling after reopening while the new read still owns loading. The current timeout row resolves an error envelope and exercises the normal return path.

### Thread status

- **qeBw — Closed.** Inactive RPC cache publication requires usable, healthy data. Older failures are fenced before touching backoff when a newer observation exists.
- **qeB4 — Closed for the reported active-root race.** The skipped return preserves A's read ownership and the healthy Retry publishes. A newer same-root read still wins live publication, even after it settles. Global loading ownership is preserved, including clearing loading on a skipped switch and preventing older completions from clearing a newer spinner. The earlier inactive recovery, healthy Retry after a watcher failure, no-data failure replacement, expired inline warning and changed-reason presentation scenarios remain intact. The inactive same-root race above remains.
- **qeCB and qeCK — Closed.** Older failures cannot clear or restart a newer timeout backoff from a watcher or RPC. The failure watermark does not reject healthy outcomes.
- **qeB- and qeCZ — Closed.** Pre-removal reads exit before changing state when the RPC resolves or throws. Their cleanup cannot clear a newer read's ownership or loading. Tombstone retention is a separate lifecycle issue.
- **qeCQ — Not closed. Deferral acceptable for this delta.** `libs/frontend/git-ui/src/lib/services/git-status-attention.service.ts:89` sees service eligibility. The shell owns notification-panel state and passes it to `libs/frontend/notification-center/src/lib/notification-snackbar.component.ts:29`, which hides the cards. (1) With the Git dock hidden and the notification panel open, trigger A's first warning. (2) Switch away, close the panel, and return while the outage persists. (3) The first visible snackbar can be suppressed. Have the presenter acknowledge rendered items in the follow-up. Recent and Retry remain available.

### Not checked

Both requested Jest specs passed (82 tests). The additional sequences above were traced statically. No Nx, verify, build, serve, end-to-end checks, live Electron rendering or remote PR state checks.
