# Task index cold start implementation

## Changes

- `libs/backend/task-specs/src/lib/task-index.service.ts:124` and `libs/backend/task-specs/src/lib/task-index.service.ts:1052` cap full capture at four folder workers per root. Workers store results by enumeration index. Capture publishes the map after the workers finish and skips failed folders.
- `libs/backend/task-specs/src/lib/task-index.service.ts:869` and `libs/backend/task-specs/src/lib/task-index.service.ts:1024` measure capture before scanner timing starts and pass it to the existing rebuild log. `libs/backend/task-specs/src/lib/rebuild-timing.ts:8` and `libs/backend/task-specs/src/lib/rebuild-timing.ts:33` expose and round `fingerprintMs`.
- `libs/backend/task-specs/src/lib/task-index.service.spec.ts:201` uses blocked provider reads to prove four-way overlap and the cap. It releases the first four folders in reverse order, with the later folders finishing ahead of the first two, and verifies enumeration order in the published map. `libs/backend/task-specs/src/lib/task-index.service.spec.ts:246` injects a read error and verifies that only the uncached folder rebuilds on its first unchanged event.
- `libs/backend/task-specs/src/lib/task-index.service.spec.ts:1748` uses an injected clock to verify 17 ms of capture appears in `fingerprintMs` while `scanMs` remains zero. `libs/backend/task-specs/src/lib/rebuild-timing.spec.ts:4` checks the rounded field in the log payload.

## Behaviour kept

- Full capture selects the first 512 eligible folders in directory enumeration order. Successful baselines, including missing-folder `null` values, enter the map in that order. Failed folders stay uncached. Incremental capture remains serial and evicts oldest-inserted keys above 512.
- Each folder still processes files serially and hashes names, entry types, file sizes, and bytes. It still rejects folders above 128 entries and files that exceed the 1 MiB no-follow bounded read.
- Rebuild-time watcher events still invalidate affected fingerprints and failed persistence still clears the cache. The existing mutation-during-scan and unchanged-first-echo, same-size edit, and deletion regressions passed. See `libs/backend/task-specs/src/lib/task-index.service.ts:1001`, `libs/backend/task-specs/src/lib/task-index.service.spec.ts:957`, and `libs/backend/task-specs/src/lib/task-index.service.spec.ts:981`.

## Tests

Windows PowerShell blocked `npx.ps1` before Jest started. The checks used `npx.cmd`, the Windows command shim for the same runner.

| Command | Result |
| --- | --- |
| `npx.cmd jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-specs/src/lib/task-index.service.spec.ts libs/backend/task-specs/src/lib/rebuild-timing.spec.ts` | 2 suites passed, 0 failed. 100 tests passed, 0 failed. |
| `npx.cmd tsc --noEmit --project libs/backend/task-specs/tsconfig.lib.json` | Exit 0, 0 diagnostics. |
| `npx.cmd tsc --noEmit --project libs/backend/task-specs/tsconfig.spec.json` | Exit 0, 0 diagnostics. |
| `npx.cmd eslint libs/backend/task-specs/src/lib/task-index.service.ts libs/backend/task-specs/src/lib/task-index.service.spec.ts libs/backend/task-specs/src/lib/rebuild-timing.ts libs/backend/task-specs/src/lib/rebuild-timing.spec.ts` | Exit 0, 0 errors, 2 existing warnings for file length and a test fake's non-null assertion. The module-boundary rule was skipped because the cached ProjectGraph was unavailable. |

## Timing before and after

`node .ptah/tmp/task-index-start-timing.cjs . baseline` exited 0 before and after the change. Both runs used Windows Node v26.13.1, the Electron filesystem provider, the worktree data root, and an in-memory SQLite index with fresh service state.

| Phase | Before | After | Reduction |
| --- | ---: | ---: | ---: |
| `ensureStarted` | 3,752.75 ms | 1,423.15 ms | 62.1% |
| Fingerprint capture | 3,681.08 ms | 1,345.97 ms | 63.4% |
| Full scan | 60.24 ms | 61.99 ms | |
| SQLite replace | 5.27 ms | 8.33 ms | |

The post-change rebuild log reported `fingerprintMs: 1346`. Both runs attempted 494 folder fingerprints, cached 493, read 35,965,708 bounded bytes, indexed 427 tasks, excluded 67, and persisted successfully. These are single-root harness measurements with uncontrolled OS cache and filesystem load. Live Electron app timing on the incident roots remains unmeasured for this change.

## Option 3

The outer `lstat` remains in `libs/backend/task-specs/src/lib/task-index.service.ts:1043`. The bounded-read result exposes bytes and truncation only. Returning size or stat metadata would require changing the shared platform contract outside the approved write set. See `libs/backend/platform-core/src/interfaces/file-system-provider.interface.ts:77`.

## Follow-ups

- Measure `fingerprintMs` and total startup in the live Electron app on the original slow roots. Include overlapping root starts to assess contention before changing the worker cap.
- Use the live results to decide whether lazy activation baselines are worth the extra first-echo rebuilds.

WROTE: C:\projects\PtahCode\.claude-worktrees\task-index-cold-start\.ptah\specs\TASK_2026_2398_d365\implement-report.md
Verdict: Implemented and verified in the worktree harness, with a 62.1% startup reduction in the paired runs.
