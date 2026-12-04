# Code Logic Review — `TASK_2026_2398_d365`

## Summary

| Metric              | Value    |
| ------------------- | -------- |
| Overall score       | 8/10     |
| Assessment          | APPROVED |
| Blocking issues     | 0        |
| Serious issues      | 0        |
| Moderate issues     | 1        |
| Failure modes found | 4        |

Verdict: **APPROVE**. The bounded-worker capture keeps the old map contract: the same first 512 entries in the same order, failed folders left uncached, and the same eviction. It shares no mutable state across workers except a single-threaded array iterator and a slot array that each worker writes only at its own index. No finding blocks a merge. The remaining items are test gaps, one cross-root resource note and pre-existing issues outside the diff.

Why 8 and not 9: the 512 cap, the 128-entry rejection and the 1 MiB truncation have no direct test, and this change rewrote the code that feeds them. Why not 7: I found no behavioural defect on any path I traced.

Scope read in full: `captureFingerprints` (task-index.service.ts:1052-1103), `fingerprintFolder` (1032-1050), `rebuild` (851-1030), `onWatchEvent`/`flush` (640-760), `rebuild-timing.ts` (1-53), both new specs (spec.ts:201-274), the changed timing spec (spec.ts:1748-1770), and `FakeFs` (spec.ts:57-132). Task docs read: `implement-report.md` and `decisions.md`.

## Five logic questions

### 1. How does this fail silently?

- A folder that throws (more than 128 entries, a truncated file, an I/O error) is logged at debug and left out of the map (task-index.service.ts:1065-1070, 1077). This matches the old behaviour. The next event for that folder counts as a change, because `!state.fingerprints.has(name)` at :729 is true. That costs one extra rebuild and corrupts nothing. The catch has a `degradation-audit:` marker.
- If the specs directory disappears or `readDirectory` throws, the outer catch at :1096-1102 clears the baselines. It is marked, and the result degrades safely: every later event triggers a rebuild.
- No catch in the diff is missing its marker. The catch at :730 in `flush` is pre-existing and outside the diff. It has no marker, but it does not swallow the error: it pushes the folder to `changed`. See the minor issues below.

### 2. What user action produces unexpected behaviour?

Editing a task while a cold start captures fingerprints. The watcher adds the folder to `eventsDuringRebuild` (:653), and the code drops that folder's fingerprint after the scan (:1001). This holds whether a worker hashed the folder before or after the edit, so concurrency does not open a new window. The serial pass behaved the same way.

### 3. What input data produces a wrong answer?

None found. The code now slices before the map (`filter -> slice(0,512) -> map`, :1056-1057), which gives the same result as the old `filter -> map -> slice` loop. Results go into `fingerprints[index]` and are published by enumeration index (:1075-1078), so the order in which reads finish cannot reorder the map. `null` (folder missing at :1034) is kept as a baseline, separate from `undefined` (a failed folder), as before.

### 4. What happens when a dependency fails?

- `fingerprintFolder` rejects: the worker's own catch handles it, and the worker takes the next item from the shared iterator.
- Something inside a worker's catch throws (only `logger.debug` could): `Promise.all` rejects, the outer catch clears the baselines, and the other workers keep running until the iterator runs out. They write only to the local `fingerprints` array, which is then discarded, so they cannot touch `state` afterwards. `Promise.all` attaches handlers to every worker promise, so a later rejection is not an unhandled rejection. Array iterators have no `return()`, so a worker that leaves early does not close the shared iterator for the others.
- `dispose()` during capture: workers finish and assign `state.fingerprints` on a state object that has already been removed. The serial code did the same.
- A provider that hangs: one hung read now holds one of four workers, not the whole pass, and capture still waits for it. No timeout existed before either.

### 5. What is missing that the requirements never mentioned?

- The concurrency cap applies per root, not per process. N roots starting together run 4×N concurrent folder hashes. Each one can buffer a file of up to 1 MiB. `implement-report.md` lists multi-root contention as a follow-up and does not measure it. See Moderate below.
- Option 3 from `decisions.md` (drop the duplicated outer `lstat`) was not done. The report gives the contract reason (`file-system-provider.interface.ts:77`). That is a scope decision, not a defect.

## Failure modes

### Folder fingerprint error at activation

- Trigger: a folder with more than 128 entries, a file over 1 MiB, or a read error.
- Symptom: the folder has no baseline, so its first unchanged echo starts a folder rebuild.
- Evidence: task-index.service.ts:1064-1070, 1077, 729. Tested at spec.ts:246-274.
- Current handling: logged at debug and left uncached. Other folders are unaffected.
- Recommendation: none. Unchanged behaviour, now covered by a test.

### Specs directory removed mid-capture

- Trigger: `.ptah/specs` deleted after the enumeration step.
- Symptom: workers get `exists === false`, which stores a `null` baseline, or `readDirectory` throws, which leaves the folder uncached. If the top-level `readDirectory` throws, all baselines are cleared.
- Evidence: :1034-1035, :1055, :1096-1101.
- Current handling: safe. A later scan or event repairs the state.
- Recommendation: none.

### A worker's catch throws

- Trigger: `logger.debug` throws (only in theory).
- Symptom: capture is abandoned and the baselines are cleared.
- Evidence: :1066-1073, :1096-1101.
- Current handling: the other workers finish harmlessly and nothing goes unhandled.
- Recommendation: none.

### Many roots starting together

- Trigger: several workspace roots activate at the same time.
- Symptom: 4 concurrent hashes per root, each buffering up to 1 MiB, compete with each other for disk I/O.
- Evidence: :124 (`FULL_FINGERPRINT_WORKERS = 4`), :1073.
- Current handling: no global limit.
- Recommendation: measure as the report plans. If contention shows, use a process-wide semaphore.

## Blocking issues

None.

## Serious issues

None.

## Moderate and minor issues

- **Moderate — the cap is per root, with no global bound** (task-index.service.ts:124, :1073). In the worst case, total concurrency grows with the number of active roots. Peak memory stays small (about 4 MiB × roots in buffers), so this is a throughput and contention risk, not a correctness one. Follow up after the live Electron measurement.
- Minor — no test for the 512 cap. The diff moved `slice(0, 512)` to :1057, and no spec builds more than 512 folders to confirm it is still applied, or that the published map keeps exactly the first 512 in enumeration order.
- Minor — no test under concurrent workers for the more-than-128-entry rejection or for 1 MiB truncation (:1036, :1046). The code path is unchanged and the read-failure test exercises the same catch, so the risk is low.
- Minor — the overlap test (spec.ts:201-245) depends on the scanner reading through `readFile` (task-scanner.service.ts:282), not `readFileBoundedNoFollow`. If the scanner switches to the bounded read, the test hangs at `await started` instead of failing clearly. Consider gating the block on `fingerprint capture` paths only, or on a call counter.
- Minor, pre-existing and outside the diff — the catch at :730 in `flush` has no `degradation-audit:` marker. Also, the folder-write retry at :983 re-enters `rebuild`, which clears `eventsDuringRebuild` at :875. Events recorded during the first attempt are then lost, and the stale fingerprints for those folders survive. This exists on `main`, so track it separately.

## Data flow

1. `ensureStarted` / `flush` → `scheduleRebuild` → `rebuild` (:851). OK.
2. `eventsDuringRebuild.clear()`, then `fingerprintStarted = now()` (:875-876). OK.
3. `captureFingerprints`, full mode: `readDirectory(specs)` → filter, then the first 512 entries (:1055-1057). OK.
4. Workers take `[index, name]` from the shared iterator, then `fingerprintFolder`, then write slot `index` (:1061-1072). OK: one writer per slot.
5. `Promise.all` over at most 4 workers (:1073). OK: an empty list gives length 0 and resolves at once.
6. Publish in index order and skip `undefined` (:1075-1078). OK: enumeration order is kept and `null` baselines are kept.
7. Touched pass: serial, only when not in full mode (:1080-1089). OK, unchanged.
8. Evict above 512 (:1090-1094). In full mode the map never exceeds 512 after the slice, so this matters only in incremental mode, as before. OK.
9. `fingerprintMs` is set after capture and before `scanStarted` (:878-880), so it is never counted in `scanMs`. Capture cannot throw, so the value is always set when a state exists. OK.
10. Scan and write, then drop fingerprints for events seen during the rebuild (:1001), then clear on failure (:1016). OK, unchanged.
11. `logRebuildTiming` includes the rounded `fingerprintMs` (:1024, rebuild-timing.ts:33). The warn and info thresholds still use `totalMs - waitedMs`, which includes capture time. OK.

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| At most 4 folder workers per root in full capture | COMPLETE | Per root only (Moderate) |
| Files within a folder still processed serially | COMPLETE | `fingerprintFolder` unchanged |
| First 512 selected, published in enumeration order | COMPLETE | 512 cap not tested |
| A folder failure leaves it uncached | COMPLETE | Tested (spec.ts:246) |
| More than 128 entries rejected; 1 MiB no-follow bounded read | COMPLETE | Unchanged code; no new test |
| Eviction above 512 | COMPLETE | Unchanged |
| Rebuild-time event invalidation | COMPLETE | Unchanged (:1001) |
| Serial incremental pass | COMPLETE | :1080-1089 |
| `fingerprintMs` timing | COMPLETE | Tested (spec.ts:1748; rebuild-timing.spec.ts) |
| Degradation-audit markers on swallowed catches in the diff | COMPLETE | :1066, :1083, :1097 |

Implicit requirements not addressed: a global concurrency bound across roots.

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| 0 folders | YES | `Math.min(4, 0)` = 0 workers; `Promise.all([])` | none |
| Fewer than 4 folders | YES | Worker count = number of names | none |
| More than 512 folders | YES | Slice at :1057 | not tested |
| Reads finish out of order | YES | Index slots; tested with reversed releases | none |
| Folder removed mid-capture | YES | `null` baseline or uncached | none |
| Specs directory removed | YES | Outer catch clears the baselines | none |
| Watcher event during capture | YES | `eventsDuringRebuild` → delete (:1001) | none |
| `dispose` mid-capture | YES | Writes go to a detached state | same as before |
| Concurrent `flush` | YES | `flush` waits for `state.running` (:724) | none |
| Several roots at once | PARTIAL | 4 workers per root | contention not measured |

## Tests: what they prove

- The overlap/cap test (spec.ts:201): with 6 folders, exactly 4 reads are pending after one tick. A serial implementation would show 1 and an unbounded one 6, so the test cannot pass trivially. Each release starts exactly one new read (the `5 + index` assertion), which proves workers refill slots. The folder names are not sorted (`006, 001, ...`) and `FakeFs.readDirectory` keeps insertion order (spec.ts:96-107), so the final key check proves enumeration order, not sorted order. Completion order is deliberately different from key order.
- The failure test (spec.ts:246): the map holds exactly `[001, 003]`, and one echo across all three folders rescans only `002`.
- The timing test (spec.ts:1748): an injected clock moves 17 ms only inside the first bounded read, which runs during capture. The test asserts `fingerprintMs: 17` and `scanMs: 0`, which proves the timer is placed before `scanStarted`.

## Verification performed

- `npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath task-index.service.spec.ts rebuild-timing.spec.ts`: 2 suites, 100 tests, all passed.
- `ptah_get_diagnostics` on `task-index.service.ts` and `rebuild-timing.ts`: 0 errors.
- Callers of the changed exports: a search of `libs/` for `logRebuildTiming` / `RebuildTiming` finds only `task-index.service.ts:1022` and the spec, so making `fingerprintMs` a required field breaks no other caller.

## Verdict

- Recommendation: APPROVE
- Confidence: HIGH
- Top risk: with several roots starting together, total concurrency is 4×N, and its effect on a real Electron start is not measured.
- What a robust implementation would add: a spec with more than 512 folders that checks the cap and order; a more-than-128-entry folder in the concurrent path; a process-wide semaphore if the live measurement shows contention; a follow-up for the pre-existing re-entrant `rebuild` that clears `eventsDuringRebuild` (:875 via :983).
