# Phase 2 — Electron TypeScript diagnostics

Added the main heap diagnostic first, then moved Electron compiler work to a capped utility process per active lane. The shared queue, wire messages, 300-second run timeout and 60-second idle termination remain in place.

## Files changed

- `apps/ptah-electron/src/ipc/ipc-bridge.ts`
- `apps/ptah-electron/src/ipc/ipc-bridge.cpu-profile.spec.ts`
- `apps/ptah-electron/src/preload.ts`
- `apps/ptah-electron/src/di/phase-2-libraries.ts`
- `apps/ptah-electron/src/di/ts-diagnostics-worker-composition.ts`
- `apps/ptah-electron/src/di/ts-diagnostics-worker-composition.spec.ts`
- `libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker.ts`
- `libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker-source.ts`
- `libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker-entry.ts`
- `libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker.spec.ts`
- `libs/backend/workspace-intelligence/src/diagnostics/type-script-diagnostics-provider.ts`
- `libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker-entry.spec.ts`
- `apps/ptah-electron/project.json`
- `apps/ptah-electron/tsconfig.ts-diagnostics-worker.json`
- `.ptah/specs/TASK_2026_2487_01f9/phase2-report.md`

## Decisions

- Extended the trusted main-window `ptahDiag` IPC surface alongside CPU profiling. This keeps heap dumps out of general RPC and lets the main process choose a private directory under Electron logs. The handler and preload method can be removed together.
- Kept the process-wide pool shared by providers. The provider exposes its spawner token through the existing public class, and Electron installs the resolved transport before diagnostics registration. A pool per provider would multiply the two-lane budget. Omitting the installation preserves worker threads in CLI and VS Code. Partial Electron builds without the bundle warn and use threads, matching tree-sitter.
- Shared the compiler program between the eval thread and the bundled Electron entry to avoid duplicating containment checks. The entry lives beside the program in workspace-intelligence like the tree-sitter entry. It uses its own createRequire binding. The new target joins the same build, development, watch and packaging paths as tree-sitter.
- Electron passes 1024 MB scoped and 1792 MB unscoped via `--max-old-space-size`. A V8 heap failure signature in the fatal report or stderr maps to the existing memory-limit error. A plain exit retains the crash error because its code alone cannot identify an OOM. Termination waits for child exit before lane reuse.

## Before and after

1. Use two fresh sessions with identical workspace, compiler, scope and background activity. For the baseline use the snapshot-enabled app without the new worker bundle in a separate staging directory. Confirm the missing-bundle warning. For the second session include `ts-diagnostics-worker.mjs` next to main and confirm a `ptah-ts-diagnostics` child during compilation.
2. From the main window DevTools console run `await window.ptahDiag.captureHeapSnapshot()` at rest, after the same uncached scoped checks, and again after at least 65 seconds without diagnostics. Record the returned path, memoryUsage.rss, memoryUsage.heapUsed, heapStatistics.used_heap_size and heapStatistics.heap_size_limit in bytes. Confirm the idle child exits. Compare RSS deltas against each session’s baseline and record peak child RSS separately.
3. Load the returned files in DevTools Memory to compare retained main-isolate objects. Thread heaps are separate isolates, so use process RSS for their impact. Statistics are sampled before the synchronous snapshot. Capture can pause main and consume substantial extra RAM and disk. Keep dumps private and remove them after analysis.

## Checks

- ptah_get_diagnostics exceeded 1024 MB on the combined files. Retrying per project was clean for workspace-intelligence and exceeded the same cap for Electron, leaving the six Electron files unchecked by Ptah.

- Workspace-intelligence Jest passed 155 tests in five suites. Node warned about loading the Jest TS config as ESM and Jest completed.
- Electron Jest passed 17 tests in three suites.
- Both project TypeScript checks passed. The Electron app config excludes preload and specs.
- ESLint passed with two max-lines warnings in ipc-bridge.ts and phase-2-libraries.ts.

```bash
npx jest --config libs/backend/workspace-intelligence/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/workspace-intelligence/src/diagnostics/{ts-diagnostics-worker-entry,ts-diagnostics-worker,ts-diagnostics-worker-containment,type-script-diagnostics-provider,language-aware-diagnostics-provider}.spec.ts
npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/{di/ts-diagnostics-worker-composition,di/phase-2-diagnostics-override,ipc/ipc-bridge.cpu-profile}.spec.ts
npx tsc --noEmit --project libs/backend/workspace-intelligence/tsconfig.lib.json
npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
npx eslint apps/ptah-electron/src/ipc/ipc-bridge.ts apps/ptah-electron/src/ipc/ipc-bridge.cpu-profile.spec.ts apps/ptah-electron/src/preload.ts apps/ptah-electron/src/di/phase-2-libraries.ts apps/ptah-electron/src/di/ts-diagnostics-worker-composition.ts apps/ptah-electron/src/di/ts-diagnostics-worker-composition.spec.ts libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker.ts libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker-source.ts libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker-entry.ts libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker.spec.ts libs/backend/workspace-intelligence/src/diagnostics/type-script-diagnostics-provider.ts libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker-entry.spec.ts
```

## Outstanding verification

No builds, live Electron runs, real snapshots, forced child OOMs or RSS measurements were performed. Runtime isolation and the OS-specific V8 failure signals still need confirmation in a packaged app. A silent OS kill will appear as a crash. Isolation leaves the compiler budget unchanged and adds process overhead, so total system memory savings are unmeasured.


## Fix round 1

All seven findings in `phase2-code-logic-review.md` were addressed in source.

1. **Bundle gate.** Registered `build-ts-diagnostics-worker` in both expected target lists and mapped the entry guard in `esm-bundle-gate.spec.ts`. The discovery, dependency, guard, conditional require and bare-process tests passed. The gate used the existing dist bundle. It still contains the old argument lookup, so the new source guard was independently tested in Jest.
2. **Bounded termination.** The Electron transport retries a refused pre-spawn kill on spawn. After five seconds it attempts SIGKILL for a positive child PID, then releases the waiter after two more seconds even if exit never arrives. Tests cover false returns, idempotence, no PID, escalation, missing exit and exit cleanup. The final deadline releases the lane without proving OS termination.
3. **Heap failure classification.** Unexpected exit waits for stderr end or close for up to 200 ms. Failure is emitted once. Tests cover a late split heap signature, duplicate evidence, pipe errors, sanitized fatal reports and ordinary crashes with a stalled pipe. Failures without a recognizable signature within the grace period can still appear as generic exits.
4. **Startup guard.** The entry reads argv[2]. Entry tests cover no port, no compiler argument, an empty argument and a real compiler path followed by a flag.
5. **Heap snapshot.** The handler creates the logs directory recursively, logs trusted child refusals and removes partial dumps on failure while preserving the capture error. IPC tests cover both child roles, directory creation order, failed write, retry, handler removal and successful retention.
6. **Regression coverage.** A real pool with mocked Electron processes now verifies cap rejection, queued retry, exit before respawn and disposal. Pool tests cover a throwing postMessage without ref or unref. Composition tests check the missing-bundle warning and the failure cases above.
7. **Shutdown.** The language-aware provider forwards disposal to TypeScript. Boot captures the disposable provider next to the parser. Quit starts cleanup beside tree-sitter and waits under a 7.5-second nonfatal budget in parallel with other cleanup. Tests verify forwarding, capture, rejection during quit, and removal of child and stderr listeners.

### Changed files in this round

- `apps/ptah-electron/src/config/esm-bundle-gate.spec.ts`
- `apps/ptah-electron/src/di/ts-diagnostics-worker-composition.ts`
- `apps/ptah-electron/src/di/ts-diagnostics-worker-composition.spec.ts`
- `apps/ptah-electron/src/ipc/ipc-bridge.ts`
- `apps/ptah-electron/src/ipc/ipc-bridge.cpu-profile.spec.ts`
- `apps/ptah-electron/src/ipc/ipc-bridge.display-window.spec.ts`
- `apps/ptah-electron/src/ipc/ipc-bridge.git-window.spec.ts`
- `apps/ptah-electron/src/activation/boot-coordinator.ts`
- `apps/ptah-electron/src/activation/shutdown.ts`
- `apps/ptah-electron/src/activation/shutdown.spec.ts`
- `apps/ptah-electron/src/activation/wire-runtime.ts`
- `apps/ptah-electron/src/activation/wire-runtime.spec.ts`
- `libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker-entry.ts`
- `libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker-entry.spec.ts`
- `libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker.spec.ts`
- `libs/backend/workspace-intelligence/src/diagnostics/language-aware-diagnostics-provider.ts`
- `libs/backend/workspace-intelligence/src/diagnostics/language-aware-diagnostics-provider.spec.ts`
- `.ptah/specs/TASK_2026_2487_01f9/phase2-report.md`

### Focused verification

- Electron Jest passed 318 tests across 10 suites, including the ESM gate.
- Workspace-intelligence Jest passed 158 tests across five suites. Node emitted the Jest configuration ESM warning.
- Both project type checks passed.
- ESLint returned zero errors and two max-lines warnings in ipc-bridge.ts and language-aware-diagnostics-provider.ts.
- Ptah diagnostics were clean for workspace-intelligence. Electron exceeded the 1024 MB limit, leaving 12 files unchecked by Ptah.

```bash
npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/config/esm-bundle-gate.spec.ts apps/ptah-electron/src/di/ts-diagnostics-worker-composition.spec.ts apps/ptah-electron/src/ipc/ipc-bridge.cpu-profile.spec.ts apps/ptah-electron/src/ipc/ipc-bridge.display-window.spec.ts apps/ptah-electron/src/ipc/ipc-bridge.git-window.spec.ts apps/ptah-electron/src/activation/shutdown.spec.ts apps/ptah-electron/src/activation/wire-runtime.spec.ts apps/ptah-electron/src/di/phase-2-diagnostics-override.spec.ts apps/ptah-electron/src/activation/boot-coordinator.spec.ts apps/ptah-electron/src/main.quit-path.spec.ts
npx jest --config libs/backend/workspace-intelligence/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker-entry.spec.ts libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker.spec.ts libs/backend/workspace-intelligence/src/diagnostics/language-aware-diagnostics-provider.spec.ts libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker-containment.spec.ts libs/backend/workspace-intelligence/src/diagnostics/type-script-diagnostics-provider.spec.ts
npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
npx tsc --noEmit --project libs/backend/workspace-intelligence/tsconfig.lib.json
npx eslint apps/ptah-electron/src/config/esm-bundle-gate.spec.ts apps/ptah-electron/src/di/ts-diagnostics-worker-composition.ts apps/ptah-electron/src/di/ts-diagnostics-worker-composition.spec.ts apps/ptah-electron/src/ipc/ipc-bridge.ts apps/ptah-electron/src/ipc/ipc-bridge.cpu-profile.spec.ts apps/ptah-electron/src/ipc/ipc-bridge.display-window.spec.ts apps/ptah-electron/src/ipc/ipc-bridge.git-window.spec.ts apps/ptah-electron/src/activation/boot-coordinator.ts apps/ptah-electron/src/activation/shutdown.ts apps/ptah-electron/src/activation/shutdown.spec.ts apps/ptah-electron/src/activation/wire-runtime.ts apps/ptah-electron/src/activation/wire-runtime.spec.ts libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker-entry.ts libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker-entry.spec.ts libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker.spec.ts libs/backend/workspace-intelligence/src/diagnostics/language-aware-diagnostics-provider.ts libs/backend/workspace-intelligence/src/diagnostics/language-aware-diagnostics-provider.spec.ts
```

No builds or live Electron runs were performed. Fresh artifact verification, OS-level signals and before/after memory measurements remain unverified.

