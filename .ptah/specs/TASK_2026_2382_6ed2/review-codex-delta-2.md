Verdict: changes-needed

### Serious — A new outage can inherit suppression from a resolved outage

`libs/frontend/git-ui/src/lib/services/git-status-attention.service.ts:58` and `:63`

1. With the dock hidden, workspace A times out and shows its warning. Switch to B.
2. While A is inactive, the listening status service accepts a healthy A update and then a new A timeout. Both updates go to A's cache through `applyGitInfo`. The attention effect observes B throughout. For example, the dock can be opened on B while those updates arrive and closed before returning to A.
3. Return to A within the new timeout's backoff. Attention sees the same key and reason it recorded for the first outage and dismisses the new warning. Recent still contains Retry, but the fresh outage never toasts.

Track a per-root outage identity in the status service and advance it when the root recovers or its failure reason changes, including when applying updates to inactive roots. Deduplicate using that identity. Add a regression test that applies the recovery and second failure while B is active. The current test ticks the effect while A is active and healthy, which explicitly clears the map entry.

### Moderate — Inline suppression can erase the first opportunity to toast

`libs/frontend/git-ui/src/lib/services/git-status-attention.service.ts:63`

1. A first reports a timeout while the dock is visible. Inline suppression hides the snackbar, but `shownReasons` records the timeout.
2. Switch to B, close the dock, and return to A while its timeout is still current.
3. The warning is dismissed as already shown even though its snackbar has never been eligible to appear. The same problem occurs if the user returns with the dock visible and then immediately hides it. The existing same-workspace visibility test expects a still-live warning to become visible when the dock hides.

Record snackbar eligibility separately from observing the failure. Preserve the inline visibility behavior while the warning is still eligible. Add a dock-visible → switch away → dock-hidden → return test, followed by a second return to demonstrate deduplication.

### Moderate — A synthesized timeout can survive expiry and a different failure

`libs/frontend/git-ui/src/lib/services/git-status.service.ts:432` and `:747`

1. Switch away from A before its first read resolves. It times out in the background. Switch back within 30 seconds to synthesize `statusUnavailable: 'timeout'` with no last good data.
2. Switch away again. `saveCurrentState` persists the live marker at line 775. After the backoff ends, switch back. The expired backoff permits a new read, but restoring the saved snapshot still publishes the timeout.
3. Let the new read fail with a non-timeout transport error. `noteTimeout` clears the backoff timestamp, but `markReadFailed` returns early without last good data. The UI can keep reporting a timeout indefinitely, including on later switches and failed retries.

Publish the latest failure reason when replacing an existing unavailable marker even if there is no last good data. Keep `staleReason` null in that case. A last-known timeout can remain visible while awaiting a fresh result because backoff expiry alone does not establish recovery. Test expiry, a different transport failure, and successful Retry starting from the synthesized no-data state.

### Moderate — An older RPC can reintroduce a timeout after a good read

`libs/frontend/git-ui/src/lib/services/git-status.service.ts:679`

1. Start a read for A, then start a newer Retry for A. Let the Retry succeed and clear the timeout marker.
2. Let the original read complete with a timeout. It loses the generation check for publishing data, but its timeout timestamp is written before that check.
3. Switch away and return to A within the new backoff. The uncommitted overlay turns the healthy cached snapshot into unavailable, stale data and suppresses the eager read.

Order backoff updates per root against newer accepted results, including watcher updates. Keep accepting a timeout after switch-away if no newer observation superseded that read. Add a good-read → older timeout → switch-back assertion. The committed placement of `noteTimeout` predates this delta, but the new snapshot overlay makes the race visible as an incorrect warning over healthy data.

### Claims and coverage

- The CodeRabbit claim holds for the immediate restore during backoff. The two status cases cover the service signals with and without last good data. The never-read case also asserts that the RPC is skipped and loading is cleared. The existing successful-read spec verifies marker clearing for a normal active timeout. An accepted healthy result replaces both markers and clears the timestamp. The specs do not cover the subsequent save of a synthesized marker or an older RPC reintroducing the timestamp after recovery.
- The earlier deferred Serious finding is closed for the original repeated A↔B scenario with a continuously unresolved reason, a retained map entry, and an initially eligible snackbar. The new attention spec demonstrates that scenario, keeps the active warning in Recent, and demonstrates a changed reason and a recovery explicitly observed by the active effect. It does not establish suppression across eviction or correct re-presentation after background recovery or an initially suppressed warning.
- The synchronous order is inline suppression, `upsert`, then `dismissPresentation`. Dismissal needs the entry created by `upsert` and operates on presentation state only. There is a transient eligible value between those two calls with the dock hidden, with no asynchronous boundary. The test observes the final snackbar list after `TestBed.tick()`. The Recent entry retains its generation and Retry action. Retry still calls `refresh()` without consulting the 30-second switch backoff. Existing Retry specs exercise the handler directly and do not dispatch Retry from the restored Recent row.
- The map is bounded at 32. Deleting and reinserting makes the observed key most recent, and insertion of a 33rd distinct key evicts the oldest. Returning to an evicted unresolved root can toast again. The specs do not exercise eviction.

### Not checked

- Jest execution, live Electron rendering or animation, and end-to-end host or watcher behavior. The findings are from static review of the four-file delta, the committed PR diff, notification consumers, and the earlier review recorded in `context.md` and `status.md`.
- Remote PR and issue state, other changes outside the requested review, and workspace-wide checks.
