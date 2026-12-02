Verdict: changes-needed

### Earlier findings

- **Serious — new outage inherits suppression.** Closed for the original inactive watcher scenario. A healthy push clears the root's outage ID, and a subsequent failure assigns a new one even when the root is inactive. Returning to a continuously failing root with a retained ID suppresses the repeat toast. An RPC that completes after switch-away still has a gap, described below.
- **Moderate — inline suppression erases the first opportunity to toast.** Not closed. The immediate dock-hide and dock-hidden return cases work, but a warning can expire while inline-suppressed and still be recorded as shown on dock hide.
- **Moderate — synthesized timeout survives a different failure.** Closed for a current, accepted read. `markReadFailed` replaces an existing no-data timeout with the new reason and keeps `staleReason` null. The spec covers expiry, a different failure and successful Retry. Keeping the previous marker while a new read is pending is consistent with last-known status.
- **Moderate — older RPC reintroduces a timeout after a good read.** Closed for the two reported orderings. The spec covers both a newer Retry and a healthy watcher push, then checks that the delayed timeout neither changes status nor blocks an eager read on return. The guard also drops healthy outcomes, which is unsafe when the watcher delivery order differs from the actual read order.

### Serious — A healthy Retry can be lost when the user switches away

`libs/frontend/git-ui/src/lib/services/git-status.service.ts:732` and `:734`

1. A times out and shows a warning. Start Retry on A, then switch to B before it completes. Switching saves A's unavailable snapshot and its outage identity.
2. Retry returns a healthy result while B is active. It clears A's timeout timestamp, but the current-generation guard drops it before updating A's snapshot or clearing its outage ID.
3. Return to A. It restores the expired outage. In particular, if the original timeout was a structured Git result and the snapshot is still within the five-second freshness window, no eager fetch corrects it. If the next accepted read fails with the same reason, it inherits the old ID and its warning is suppressed even though the intervening Retry recovered.

Apply accepted inactive-root RPC results to the root cache and outage lifecycle, preserving the guard for live signals. Cover a successful inactive Retry followed by another same-reason failure. The existing inactive-root spec uses watcher pushes for both transitions.

### Moderate — An expired inline warning is recorded as shown

`libs/frontend/git-ui/src/lib/services/git-status-attention.service.ts:63` and `:65`, with expiry in `libs/frontend/core/src/lib/services/notification.service.ts:261`

1. A first times out with the dock open. The warning enters Recent, and its ten-second snackbar clock runs while inline suppression hides it.
2. Keep the dock open past expiry, then hide it while still on A. The effect remembers A's outage because the dock is hidden, but upserting the existing notice with the same presentation key does not rearm its expired clock.
3. Switch to B and back to A while the outage continues. The freshly created warning has a clock and could show, but the remembered ID causes immediate dismissal. A never had an eligible snackbar.

Record the outage only after publication and only if the key is actually eligible in the snackbar list. Add a fake-timer test that expires the inline-suppressed warning before hiding the dock, then asserts that the first eligible return to A toasts.

### Moderate — Watcher delivery can discard a newer successful read

`libs/frontend/git-ui/src/lib/services/git-status.service.ts:583` and `:734`

1. Start Retry for A. The host RPC resolves the requested root asynchronously before starting its Git read (`libs/backend/rpc-handlers/src/lib/handlers/git-rpc.handlers.ts:221`).
2. While Retry is pending, a watcher update delivers a timeout from an earlier host observation. The renderer assigns that push a higher sequence because it arrived after Retry was dispatched.
3. Retry gets a healthy result from its later host read. The renderer drops it and retains the timeout. Retry can report the status still unavailable even though its read succeeded. The renderer cannot infer host read order from dispatch and arrival stamps alone.

Use a shared host-side observation order if both sources must supersede each other. If that metadata is unavailable, narrow the renderer rule to the demonstrated race and preserve a current healthy read after an intervening unavailable push. Add the inverse of the existing watcher-order test.

### Moderate — A changed reason can leave a new outage without a toast on the active root

`libs/frontend/git-ui/src/lib/services/git-status-attention.service.ts:65` and `:70`

1. A times out with the dock hidden and its warning expires.
2. Without switching roots, Retry reports a different reason. The status service assigns a new outage ID and the attention service records it as presented.
3. The upsert changes the title but uses the existing notice and the same presentation key. The notification service keeps it dismissed. A later switch back also suppresses this new outage because its ID was recorded.

Give a new outage its own notification presentation lifecycle and record it only when eligible. Test a reason change on the active root after expiration. The changed-reason assertion in the current spec also switches roots, which recreates the notice.

### Other checks

- The backoff restore overlays the timeout markers and preserves last good data where present. The 32-entry presentation map evicts the oldest remembered key. The 12-root cache evicts the matching outage entry and workspace removal explicitly deletes it. Those declared eviction limits can allow another toast.
- Inline suppression runs before upsert. Repeat dismissal runs synchronously after upsert because it needs the new notice. It removes the snackbar presentation and leaves the Recent entry and Retry action. Retry bypasses the switch timeout backoff by calling `refresh()`.
- Static review only. I did not run Jest, Nx, build, serve or end-to-end checks. I did not inspect a live renderer, animation, notification action dispatch from Recent, remote PR state, or changes outside the requested delta and its relevant call paths. I did not run eviction or workspace-removal scenarios.
