Verdict: approved

### Findings

No new blocking findings.

### Minor — Removing the active root can leave loading set (existing behavior)

`libs/frontend/git-ui/src/lib/services/git-status.service.ts:522`, `:823`

1. Start a read for A and remove A while it is active.
2. Leave the service without an active root. The snapshot resets, but `isLoading` stays true until the removed read settles or a later switch takes ownership.

Clear loading and invalidate its generation when removing the active root. Reopening with a new read already works and is covered by the new spec.

### Delta-5 findings

- **Ordering state retained indefinitely — Closed.** Removal deletes the record, and the last settlement deletes it only if it is still the mapped record. A watcher failure with no pending read still updates timeout backoff and the snapshot without allocating a record. Any subsequent read starts at a newer sequence.
- **Older RPC overwrites a newer inactive snapshot or clears its timeout — Closed.** The record and generation guard runs before either settlement path mutates state. The record retains the latest generation while older reads are pending, even after the latest read settles. The inactive newer-healthy and newer-timeout cases cover this settlement order.
- **Regression coverage gaps — Closed.** The unfenced structured failure reaches the inactive publication check. The removal cases include a rejected promise and an old success settling after reopen while the new read owns loading.

### Thread status

- **qeBw — Closed.** Only usable healthy RPC results publish to inactive snapshots.
- **qeB4 — Closed.** A skipped switch-back leaves the pending Retry eligible to publish, and stale reads cannot publish to either active signals or inactive cache. Loading still follows the global generation. An older completion cannot clear a newer spinner, and a skipped switch clears the previous spinner.
- **qeCB and qeCK — Closed.** Superseded RPCs exit before backoff mutation. A newer watcher failure fences older failures for the lifetime of the pending read. A current healthy RPC still clears a watcher timeout.
- **qeB- and qeCZ — Closed.** Removal invalidates the old record on both return paths. Reopening creates a distinct record that old settlement and cleanup cannot mutate.
- **qeCQ — Not closed.** The prior deferral remains acceptable. Actual snackbar visibility depends on the presenter's panel state, and Recent still offers Retry.

### Delta-4 findings

- **Healthy Retry lost after switch-away — Still closed.** An owning healthy read can update its inactive cache and end its outage.
- **Expired inline warning counted as shown — Still closed.** The attention service still checks snackbar eligibility after upsert.
- **Watcher delivery discards a healthy read — Still closed.** The watermarks reject older failures while allowing a healthy result from the owning read.
- **Reason change reuses a dismissed presentation — Still closed.** A changed reason advances the outage ID and presentation key. The existing no-data failure replacement and recovery tests also pass.

### Not checked

The two requested Jest specs passed (88 tests) using `npx.cmd`. The removal-without-reopen loading sequence was traced statically. No Nx, verify, build, serve, end-to-end, live Electron or remote PR checks were run.