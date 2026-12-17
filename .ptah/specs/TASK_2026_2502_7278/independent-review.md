# Independent review of TASK_2026_2502_7278

Reviewed the 12 modified and four untracked files in the initial status, the subsequent context.md and f3-deferral.md changes, the investigation and the relevant callers, scheduler, host and exclusion contracts. This was a static review. I did not rerun tests, exercise the desktop app or measure watch counts.

## Confirmed defects

### Major — A released root can acquire a permanent watcher

`libs/backend/task-specs/src/lib/task-index.service.ts:395–399, 433–436, 932–941, 984–1004`

Start A, hold its asynchronous existence check, then call stop(A) or dispose. The continuation installs a watcher on the detached state. No later release can find it. Restarting A gives two subscriptions whose callbacks both look up the new state by root. Even without explicit stop, starting nine roots together can evict the first while all probes are pending. The idle test ignores startup. Concurrent callers also probe before joining startPromise, so a second positive result can disarm a newly installed host subscription and start it again.

Join startup first, serialize rearming per state, check state identity after each probe and before proceeding with startup, and skip a completed upgrade. Protect startup and rearming from eviction. Retry deferred pruning as work settles so a burst of protected starts does not leave the map over capacity indefinitely.

### Major — A successful host handoff can miss the only change

`libs/backend/task-specs/src/lib/task-index.service.ts:395–400, 470–473, 996–1004` and `libs/backend/platform-core/src/workspace-watch/workspace-watch-supervisor.ts:261–282, 406–408`

With an initially missing directory, create a populated specs tree and call list before the fallback delivers the create. The upgrade disposes the fallback and returns without rescanning. The host can take its initial snapshot with the new files already present and emit nothing. A later list still returns the old rows and possibly specsDirExists=false. A write after the initial scan but before native readiness has the same problem on cold start. The normal first acknowledgement does not cause overflow (host-core.ts:506, 801–813). A synchronous host refusal followed by fallback construction failure also leaves no watcher until another call.

Expose readiness or request a one-time reconciliation signal on successful initial subscription. Reconcile from disk after coverage starts, including the directory-existence flag. Keep the working fallback until takeover succeeds. A scan immediately after watch() alone leaves the asynchronous gap open.

### Major — The new exclusions can hide changes the scanner accepts

`libs/backend/task-specs/src/lib/task-index.service.ts:227–232` and `libs/backend/task-specs/src/lib/task-scanner.service.ts:117–138, 178–181`

The scanner considers every non-dot folder. A folder named dist can appear in the index or excluded-folder metadata after a full scan, but deleting or renaming it away is filtered before onWatchBatch. More seriously, a .git marker event inside an ordinary task folder makes nestedRepoDetection suppress later task.md edits for the subscription lifetime, even after marker removal (workspace-watcher.interface.ts:113–118). The previous scoped glob supplied no such exclusions (glob-watch-plan.ts:110–115). Neither case owes an overflow.

Use exclusions consistent with the scanner on this dedicated subtree. Remove broad directory-name and nested-repository filtering where it can hide task paths. Test with the real coalescer and a subsequent carrier edit.

### Major — Closing folders can leave their watches behind

`libs/backend/task-specs/src/lib/di/start-index.ts:113–142`

Warm A, switch to B while A stays open, then close A. The remembered root is B and the equality return skips A. Closing the last folder returns before any cleanup. A failed folder query also loses the previous key. Two synchronous changes can stop A before its queued warm-up starts, then start A after closure. Below the cap these watchers can survive for the session. Electron updates its list before firing removal (electron-workspace-provider.ts:152–167).

Track the normalized roots warmed here and reconcile all of them against each successful folder snapshot, including an empty one. Retain the set on lookup failure, protect the current active key, and invalidate stale queued warm-ups. Leave RPC-only roots to the cap.

### Major — A stopped writer can lose its queued persistence on shutdown

`libs/backend/task-specs/src/lib/task-index.service.ts:811–832, 855–873` and `libs/backend/task-specs/src/lib/task-index-rebuild-queue.ts:76–82`

With both queue slots busy on unrelated starts, stop a third root with a debounced writer, then dispose the service. stop schedules the write and discards its settlement promise. The root has left states and the write is absent from activeFlushes. Disposal can immediately reject the queued job. The writer receives an error and the index update is lost. This does not strand the promise or erase the file on disk.

Track stop-initiated drains in the service's outstanding work until settled and include them in the disposal barrier. Exercise this with two blocked scans and a pending writer.

### Minor — The idle test misses a flush in progress

`libs/backend/task-specs/src/lib/task-index.service.ts:932–941, 1177–1201`

After flush clears its timer, pending sets and waiters, fingerprintFolder can still be awaiting I/O before running is set. A ninth root can evict this root mid-write. The local waiters still settle, but the watcher disappears and a failed flush cannot rearm its retry on the detached state (line 1242). Track a per-state active flush count through finally and include it in isIdle.

### Minor — A provider exception permits the eviction the warning says was skipped

`libs/backend/task-specs/src/lib/task-index.service.ts:897–903, 945–957`

An exception returns undefined. The filter then allows every idle noncurrent root, including an open one. A permanently absent provider reasonably uses the reference service's LRU fallback. Distinguish a failed snapshot and skip this pruning pass or retain known open keys. Retry on a successful snapshot. Also use a monotonic access sequence as in the reference service if strict LRU matters. Date.now ties can evict a just-retouched first entry by insertion order.

### Minor — Queued subscriptions charge earlier roots to later ones

`libs/backend/platform-core/src/workspace-watch/workspace-watch-host-core.ts:605–621`

A and B can both sample 100 before either queued walk starts. If A adds 50 and B adds 10, B reports 60. A queued unsubscribe can instead hide a positive delta. Sample inside the serialized callback after the current-root check, bracketing the actual engine call. Describe this as an incremental process delta since overlapping trees and live filesystem activity preclude exact attribution.

### Minor — The high-water warning misses a new crossing

`libs/backend/platform-core/src/workspace-watch/workspace-watch-host-core.ts:647–659` and `libs/backend/platform-core/src/utils/inotify-watch-budget.ts:99–115`

After a warning at 85%, an unsubscribe can lower usage to 70%. If the next subscribe reads 70% before and 85% after, the latch never resets. Conversely, an unreadable limit yields 0%, logs zero allowed and rearms the warning spuriously. Reset on either valid below-threshold sample. Treat an unknown limit as unknown for formatting and latch updates. Add both sequences to the host tests.

### Minor — Equal-root subscribers can lose native ignores

`libs/backend/task-specs/src/lib/task-index.service.ts:227–232` and `libs/backend/platform-core/src/workspace-watch/native-ignore-set-planner.ts:59–106`

Host keys are exact normalized roots (host-core.ts:407–409). An ordinary ancestor Git or folder watch has a separate plan. If specs itself is opened as a workspace or repository, the empty glob list removes the folder index's native globs, even for node_modules, because names and globs intersect separately. Missing seeds remove Git or folder-index seeded ignores. Detection true preserves runtime detections only. This can add watches. The test claiming universal preservation only compares constants.

Correct the guarantee and test both root arrangements with the planner. Preserve compatible common globs and seeds only where task semantics allow. If identical keys must never widen coverage, isolate incompatible plans or explicitly accept the extra cost. Blindly copying seeds can lose task events.

### Minor — The documentation overstates measurable savings and coverage

`.ptah/specs/TASK_2026_2502_7278/f3-deferral.md:41–45` and `.ptah/specs/TASK_2026_2502_7278/context.md:29–34, 45–46`

The 2,740 directories counted before F1 may still need watches from F1 itself or other subscribers after F3. Label that number as historical coverage and measure incremental savings before quoting a percentage. The warning samples one process only after successful subscriptions, so it can miss user-wide exhaustion. The degraded supervisor signals overflow instead of throwing (workspace-watch-supervisor.ts:269–271). Document that separately from synchronous refusal.

## Sound areas and test gaps

- For delivered paths, onWatchBatch correctly treats all kinds as invalidations. Both sides of file and directory renames map to affected folders. Duplicate creates and late Linux child events reread disk. Overflow and truncation force full reconciliation even with no paths.
- Ordinary stop clears the timer and drains pending writers. A flush already holding waiters resolves or rejects them locally. List, reindex and writer paths refresh recency through ensureStarted. Direct detail and artifact reads bypass the cache and do not refresh it.
- F3 deferral is sound. A tracked carrier edit can leave Git metadata untouched. GitWatcherService uses workspace batches for both status refresh and editor updates (git-watcher.service.ts:813–831, 1146, 1280–1287). The task push cannot replace those signals. The proposed saving is unverified given overlapping trees and intersection rules.
- The probe catches filesystem failures and the host catches thrown probes. The CLI and Electron wiring, notice codes and supervisor severity agree. The README link and sysctl instructions are consistent. The 705 figure in linux-inotify-limits.md:28 is an estimate for the investigated tree.
- task-index.service.spec.ts:2608–2673 exercises carrier paths and eventual rows. Add directory-only moves, an update in place, split rename batches, duplicate creates, a delayed child, and truncation with retained paths. Assert scan count and push contents with controlled timers. The swap test should assert fallback disposal and actual indexed rows. Exercise deferred probes, a touched LRU entry, throwing provider, folder closure and writer drainage. Host-core.spec.ts:1347–1360 covers consecutive highs only. Queue two roots without flushing between them.

## Open questions

- Verify Linux delivery to both overlapping native roots and continued delivery after either unsubscribes. The planner establishes separate host entries but does not prove native descriptor ownership or zero additional cost. Ptah's scoped dependency lookup resolved outside this worktree, so I did not inspect external dependency sources.
- Two synchronous fdinfo sweeps per subscription are off the event path and scale with descriptors and watches. Measure host heartbeat delay during a large resubscribe burst before claiming the cost is negligible. Probe exceptions are contained. A throwing notice transport at host-core.ts:1057–1069 could still reject an otherwise successful subscribe before its handle is returned. Confirm the transport's no-throw guarantee or isolate diagnostic posting.

## Style preferences

None affecting the verdict.

## Verdict

**Hold merge.** Prevent detached watcher creation, close the readiness gap, align filtering with the scanner, reconcile closed roots and protect active and draining writes. Add deterministic regression coverage for those cases. Correct the budget attribution and warning latch before relying on F4. Keep F3 deferred.
