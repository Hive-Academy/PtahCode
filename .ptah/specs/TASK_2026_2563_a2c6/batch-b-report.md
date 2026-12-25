# Batch B — paced local re-embedding

## Files changed

- `libs/backend/memory-curator/src/lib/reembed-coordinator.ts`
- `libs/backend/memory-curator/src/lib/reembed-coordinator.spec.ts`
- `libs/backend/vscode-core/src/diagnostics/background-work-governor.ts`
- `libs/backend/vscode-core/src/diagnostics/background-work-governor.spec.ts`

Governor changes are confined to ceiling comments and the log message at background-work-governor.ts:410 and its expectation at background-work-governor.spec.ts:449. No production change outside this list was needed. The integration test imports Batch A2's InferenceQueue from the concurrent lane. I did not edit that lane's files.

## Acceptance evidence

1. **Admission and shutdown.** reembed-coordinator.ts:266–289,302–383,473–477. An observed clear ends the episode. Only a timeout still busy in the same episode admits paced work. Disposal or admission AbortError uses the stop path, which detaches listeners, releases ownership, rejects manual work with Rebuild stopped and prevents scheduling. reembed-coordinator.spec.ts:292,867,891 cover cancellation, disposal before and during admission, both pauses and rapid state changes.
2. **Timing.** reembed-coordinator.ts:48–50,302–342,473–477,573–592,625,723–731. The deadline survives refresh and retry. Zero marks an admitted busy episode before its first pause. Successful local continuations reset backoff and use 5,000 ms for actual warm-up or document inference and 250 ms otherwise. Clear retains zero delay. reembed-coordinator.spec.ts:816,891,915 check one wait, repeated covered pages, renewed admission and wakeups.
3. **Leases and scans.** reembed-coordinator.ts:588–591,603–605,652–665,673–679,854–900. Paced release uses the updated lease after successful ordinary inference publication. Warm-up, count, covered pages and coverage repairs keep ownership. A raced repair checks renewal before deciding whether to keep its scan. reembed-coordinator.spec.ts:816,915,1013,1043 exercise blocked and successful peer claims, a competing checkpoint, a stale acknowledgment and actual lease loss.
4. **Fairness.** reembed-coordinator.ts:531–538,589,661,743–851. Namespace, generation and selection revision bind the saved turn. Dirty pages keep cursor counts. Cursor pages acknowledge no dirty keys. Exhaustion switches to draining, including tombstones, before reconciliation. Only embedding cursor pages filter memory hits. The registry still checks the dirty queue under the publication lock at vector-index-registry.ts:320. See reembed-coordinator.spec.ts:139,157,957 for full rebuild and both kinds of refill.
5. **Heartbeat.** reembed-coordinator.ts:624–628,700–741 share renewal every third of the lease and clean up on abort and in finally. reembed-coordinator.spec.ts:292,557,1035,1057 cover cancellation, errors and continuous searches through the real queue with both waits exceeding 120 seconds.
6. **Snapshots.** reembed-coordinator.ts:531–545,680–686 emit committed cursor counts when a sequence advances and keep them on uncontested reclaim. A peer sequence change triggers a fresh read under ownership. reembed-coordinator.spec.ts:915 checks published and reclaimed counts including peer progress.
7. **Existing outcomes.** reembed-coordinator.ts:386–412,478–518,548–581,687–697,902–931 preserve failure, WAL pressure, low disk, standalone retirement, workspace page timing and manual priority. The paced transformation applies only to successful zero-delay local work. See reembed-coordinator.spec.ts:139,186,440,476,497,530,850,1035.
8. **Completion.** reembed-coordinator.spec.ts:698,816 runs the 513-row fixture through start and the timer scheduler with a permanently busy governor. It verifies late repair, orphan removal and ready for both indexes. Empty and manual completion are at reembed-coordinator.spec.ts:850. The old timeout assertion was replaced at reembed-coordinator.spec.ts:292 with in-flight cancellation retained.

## Verification

Commands ran individually from the worktree root. Results below are the final runs. During development a missing fixture destructuring and two timeout failures were corrected before rerunning the coordinator suite.

- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/reembed-coordinator.spec.ts` — 41 passed.
- `npx jest --config libs/backend/vscode-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-core/src/diagnostics/background-work-governor.spec.ts` — 27 passed. Node printed a Jest config module-loading warning.
- `npx jest --config libs/backend/thoth-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/thoth-runtime/src/lib/reembed-bridge.spec.ts` — 2 passed.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json` — passed.
- `npx tsc --noEmit --project libs/backend/vscode-core/tsconfig.lib.json` — passed.
- `npx eslint libs/backend/memory-curator/src/lib/reembed-coordinator.ts libs/backend/memory-curator/src/lib/reembed-coordinator.spec.ts libs/backend/vscode-core/src/diagnostics/background-work-governor.ts libs/backend/vscode-core/src/diagnostics/background-work-governor.spec.ts` — exit 0, zero errors. One max-lines warning for the coordinator (870 lines counted, limit 700). The Nx module-boundary rule skipped because no cached project graph was available.

## Scope and limits

The scheduler tests use simulated time and SQLite. The queue test uses controlled model callbacks. Built-app CPU, thread count and latency measurements belong to the parent verification work and were outside the permitted commands. No app build or broad verification ran.
