# Research review - TASK_2026_2398_d365

## Verdict: REVISE (diagnosis APPROVED; fix ranking and expected gain need adjustment)

The root cause is correct and matches the live Electron evidence. The report overstates how much option 1 alone will recover in Electron, and it is not strict on why option 2 is ranked below it. Details below.

## Verified claims

1. **Capture is inside totalMs and before the scanner clock.** In `libs/backend/task-specs/src/lib/task-index.service.ts`, `rebuild()` sets `started = this.now()` at :859. It then awaits `captureFingerprints(root, state, folderNames)` at :874 and sets `scanStarted` at :876. `scanMs` is computed at :928 from `scanStarted`. `totalMs` in the `finally` block (:1022) is `now() - started + waitedMs`. The capture time therefore lands in neither scanMs nor any sub-timer (enumerate/read/parseValidate/replace/listener), only in totalMs. This fits the live run: totalMs 11,429 against about 280 ms of sub-timers leaves about 11.1 s unattributed. The incremental writer rebuild took 10 ms because `captureFingerprints` then fingerprints only the touched folders (:1063-1071) and `full` is false (:1050).
2. **Nothing else in the window plausibly costs seconds.** Inside `started` to `totalMs` the other steps are:
   - the in-memory `eventsDuringRebuild.clear()`;
   - `safeGetMeta`, a synchronous SQLite read;
   - `listByWorkspace`, folder mode only;
   - the scanner (measured);
   - `replaceWorkspace` (measured, `replaceMs`);
   - `fireChange` (`listenerMs`), which is skipped for activation because `emit` is false.

   `waitedMs` is passed in separately (0 here). `ensureSpecsReadme` and the watcher setup are outside `rebuild()`. The only unmeasured I/O-heavy step is the capture. The 4-worker and skip-capture prototypes (2.0 s and 74 ms) support this causally.
3. **Purpose of the baseline.** The baseline is used only in `flush` (:727-728). A folder counts as changed when it is a writer folder, has no baseline entry, or its current fingerprint differs from the baseline. So the baseline suppresses unchanged watcher events. Missing or failed baselines are treated as changed, which is conservative. The report describes this correctly. The index rows come from the scanner, not from the fingerprints.
4. **Cap and eviction behaviour.** The full pass takes `names.slice(0, 512)` in readDirectory order (:1055). The touched pass appends the touched folders and the loop at :1072-1076 evicts the oldest-inserted keys. The report's "first-512 selection" is accurate.
5. **Rebuild invalidation.** `eventsDuringRebuild` is cleared at :873. Folders that received events while `state.running` is set are added at :652 and their fingerprints are deleted at :997. If the index write failed, all fingerprints are cleared (:996, :1012). The report's list of invariants to preserve matches the code.

## Wrong or unsupported claims

- **Inferred (not file-cited): "The same serial pass explains the 29.86-40.75 s rebuilds" (research-report.md:6).** This is plausible but unproven. The local script shows 3.7-6.7 s for about 494 folders, and the live Electron run shows 11.1 s for 493 carriers, so Electron is already about 2-3x slower than the script. The incident is a further 3x slower again. The report acknowledges this at :39 but still headlines the "98%" figure. That 98% describes the script, not production. Expect the live gain from 4 workers to be roughly 2-2.5x (about 11 s to about 4.5-5.5 s), not sub-second.
- **"Smallest safe fix" (:7) is not equivalent to "fixes the slow start".** After option 1 the cold start would still be about 5 s in Electron. The report's own prototype shows only 2 s locally.
- **Option 3 is described as "unmeasured, smaller gain" (:45).** The report also measured the outer lstat at 0.47-0.87 s of 3.7-6.7 s, which is 12-13%. That is not negligible for what is a deletion of one call.
- **Unverified here.** I did not re-check these claims: the spec line references `task-index.service.spec.ts:880-928` in the options, the watcher line references `recursive-file-watcher.ts:188-291`, and the "~9 fs calls per small file" estimate. I also did not rerun the timing script, since the coordinator's live run already corroborates it.
- The "~2,400 immediate task directories" never reproduced locally (the report says so at :22). The 512-cap scaling arithmetic at :39 is therefore speculative.

## Risks of each fix option

### Option 1 - four bounded workers
- **Correctness risks (all manageable).**
  - Results must be stored by original index and then written into the `next` map in enumeration order. Insertion order matters for the 512 eviction in later incremental passes.
  - Per-folder failures must still be swallowed per folder (no entry set, as at :1057-1061). Do not let one worker rejection cancel the others. Use a `Promise.allSettled`-style design or a try/catch per worker.
  - Mutation during capture is no worse than today. Events arriving during capture land in `eventsDuringRebuild` (the run is registered as `state.running` synchronously) and are purged at :997. A shorter window only reduces exposure. `state.fingerprints` is replaced only at :1077, and `flush` awaits `state.running` first (:723).
  - Cancellation: nothing cancels capture today, so workers do not need to either. They must still never write to `state` after `state.fingerprints = next` is assigned.
- **Performance risks.**
  - Node's libuv threadpool defaults to 4 threads, and `fs` calls plus other native work share it. Four workers may saturate it and starve other fs work (watcher stats, scanner reads of other roots). `captureFingerprints` runs once per active root, so two roots means up to 8 concurrent folder workers. Real parallelism may plateau at about 4 whatever the worker count. Measure before raising it.
  - Windows Defender and real-time scanning latency is per-open, so more concurrency helps but with diminishing returns.
- **The touched-folder pass (:1063) must stay serial.** It is small, and `touched` order feeds the eviction order.
- **`flush` (:725-735) is also serial.** It fingerprints each pending folder in series. A burst of up to `MAX_FOLDER_REBUILD` folders hits the same cost. It is out of scope for the cold start but worth noting.

### Option 2 - lazy activation baselines
- **Behaviour.** Safe in the conservative direction: a missing baseline entry means "changed" (:728), so the first event per folder triggers a scoped rebuild that seeds that folder's baseline. The baseline is captured before the scan in `rebuild()`, and the events-during-rebuild purge still applies. This removes the 3.7-11 s entirely.
- **Cost.**
  - One extra scoped rebuild (about 10 ms) and a change push for the first unchanged echo of each folder. Whether that is visible to users depends on what produces unchanged echoes at startup. On Windows these are mostly the app's own writes, which are `writerFolders` and already treated as changed.
  - A lazy variant that captures after the scan is unsafe. A change between the scan and the capture would be baked into the baseline, and the next event would be suppressed while the index is stale. Baselines must stay pre-scan. The report already states the "seed from event without scan is unsafe" case; the same applies here.
  - Gating on `reason === 'reindex' && !emit` (the activation trigger at :1013) must not also skip captures for later full rebuilds that should have a baseline.
- **Ranking.** This gives the largest latency gain at low code size and a conservative failure mode. I would rank it at least equal to option 1 on benefit per risk. The report's ranking prefers option 1 mainly because it keeps the baseline semantics.

### Option 3 - drop the outer lstat
- `fingerprintFolder` at :1039-1040 hashes `stat.size` and then also hashes the bytes read at :1041-1043, so the size is redundant for equality: different content of a different size already gives different bytes. Dropping it changes the hash value, but both `captureFingerprints` and `flush` use `fingerprintFolder`, and nothing persists fingerprints. So the change is safe if both callers go through the same function.
- Removing the lstat also removes a TOCTOU inconsistency (size from lstat versus bytes from the later read). It does not need an interface change. The report suggests returning the size from the handle, which would touch the platform-core interface and all host providers and is not needed.
- Expected gain: about 12-13% of capture cost (the report's 0.47-0.87 s of 3.7-6.7 s).

### Combining 1 + 3
Safe. They touch the same function and are orthogonal. Do 3 inside `fingerprintFolder` and 1 inside `captureFingerprints`. Retain the readDirectory type check (`entry.type !== FileType.File`) for non-regular entries and `readFileBoundedNoFollow` for symlink protection. No hash value persists across processes, so there is no migration concern.

## Recommended fix scope and tests

**Scope.**
1. Option 3, as the in-function deletion of the outer `lstat` (no interface change). Keep `entries.length > 128` and the 1 MiB truncated checks.
2. Option 1, as a bounded 4-worker pool in the full-capture loop only (:1055-1062). Store results by index, then insert into `next` in enumeration order, skipping folders that failed.
3. Add an `fingerprintMs` field to `rebuild-timing.ts` and the `logRebuildTiming` call (:1018), so the next live run attributes the residual directly. Also log candidate and success counts.
4. Treat option 2 as the follow-up decision, not a rejected one. Do it in the same task if the post-1+3 live Electron run still shows more than about 1 s of capture. Gate it to `trigger === 'activation'` only.

**Tests** (in `task-index.service.spec.ts`, `rebuild-timing.spec.ts`).
- A blocking fake `FileSystemProvider` proves the concurrency cap (never more than 4 in-flight folders) and that overlap occurs.
- Reverse the completion order of folders and assert the map's key order still matches the enumeration order (guards the eviction order).
- Inject a failure in one folder and assert the others still get baselines and the failed one is treated as changed on its first event.
- Keep and extend the first-echo, same-size-edit and delete regressions, and the mutation-during-scan test, so that the mutation also lands during the initial (capture) phase and gets invalidated.
- Test more than 512 folders for the first-512 cap and eviction.
- A same-size content edit must still be detected after dropping the lstat (the bytes are hashed).
- `rebuild-timing.spec.ts` covers the new `fingerprintMs` field.
- Run only the inner-loop checks from CLAUDE.md for `task-specs` (`npm run verify -- --related -p task-specs`), then a live Electron startup on the slow roots to confirm `fingerprintMs`.
