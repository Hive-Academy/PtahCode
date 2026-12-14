# F6 — CLI Codex usage attribution

TASK_2026_2444_0645 • PR 1769 thread 4 • B12

## Changes

Paths below are relative to `libs/backend/cli-engine/src/lib/`. Both spec files already existed.

- `codex-lane-runtime-composition.ts:3,192–194` wires the selected canonical home to `CodexAccountRefService.refForHome`. Each invocation resolves the service from the container so composition cannot cache a registry before SQLite registration.
- `container.ts:121–124,332–348,767–769` removes the string-root selector and registers the extracted `createCliReconciliationSources` factory. Each listing resolves the service and awaits `usageRoots()`, passing through account references, root metadata and coverage. A resolution error or rejected listing returns `{ roots: [], coverage: 'partial' }`. There is no ambient fallback.
- The factory preserves both file listers, Claude discovery and realpath. `libs/backend/agent-sdk/src/lib/session-stats/usage-source-registry.ts:9–15` returns paths alone, so the optional Claude coverage hook stays absent and defaults to complete.

## Regression tests

- `codex-lane-runtime-composition.spec.ts:33–57` creates the adapter before service registration, checks the hook, verifies two distinct homes and returned references, and counts two service resolutions.
- `codex-lane-runtime-composition.spec.ts:59–96` exercises the composed adapter and real reference service with a signed-in probe and degraded registry. It checks the error name and code and verifies that the runtime never opens.
- `surface-composition.spec.ts:51–89` tests both complete and partial listings with two scoped roots, with and without optional home metadata. It checks per-call service resolution and empty partial results for both synchronous resolution failure and asynchronous listing failure. Line 110 updates the existing empty listing fixture to the current contract.

## Launch failure

**A host without a provider account store, or with a failed store read, refuses to launch the Codex lane.** The registry reports degraded ownership and the service throws `ProviderAccountStoreError('unavailable-storage')` (`codex-home-registry.ts:108–122,170` and `codex-account-ref.service.ts:21–24`). No guessed reference reaches the ledger.

This surfaces as a clean launch error. `codex-app-server-lane.adapter.ts:477–486` awaits the hook after account preflight and propagates rejection before runtime startup. The error has the safe default message “The local account operation could not be completed.” (`provider-account-route.ts:14–20`). Source inspection of `agent-process-manager.service.ts:1599,1687–1700,849–888` confirms cleanup and rethrow, with failure recorded and failed completion signaled for an already acknowledged spawn. The adapter was unchanged.

## Focused checks

The requested command exited 1 because the specified config file does not exist.

```text
npx jest --config libs/backend/cli-engine/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.spec.ts libs/backend/cli-engine/src/lib/surface-composition.spec.ts
Error: Can't find a root directory while resolving a config file path.
Provided path to resolve: libs/backend/cli-engine/jest.config.ts
```

The same specs passed with the project's checked-in config (exit 0).

```text
npx jest --config libs/backend/cli-engine/jest.config.cjs --runInBand --coverage=false --runTestsByPath libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.spec.ts libs/backend/cli-engine/src/lib/surface-composition.spec.ts
Test Suites: 2 passed, 2 total
Tests:       26 passed, 26 total
Snapshots:   0 total
Time:        39.207 s
Ran all test suites within paths "libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.spec.ts", "libs/backend/cli-engine/src/lib/surface-composition.spec.ts".
```

Both TypeScript commands exited 0 with no output.

```sh
npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.spec.json
```

ESLint exited 0. The project graph warning appeared four times. Repeated lines and absolute workspace prefixes are omitted.

```text
npx eslint libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.spec.ts libs/backend/cli-engine/src/lib/container.ts libs/backend/cli-engine/src/lib/surface-composition.spec.ts
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries

libs/backend/cli-engine/src/lib/container.ts
  981:1  warning  File has too many lines (876). Maximum allowed is 700  max-lines

✖ 1 problem (0 errors, 1 warning)
```

## Open items and verification limits

- No outstanding F6 code changes. The checks cover CLI composition and adapter refusal. They do not run an Electron-to-CLI ledger replay.
- The module-boundary rule needs a cached project graph. No Nx command was run. The separate Ptah diagnostics tool exceeded its 1024 MB memory limit and checked zero files. Both direct project type checks passed.
- No CLI-specific skill was available in the local inventory or workspace. The task lane rules and repository CLI verification instructions were followed.
