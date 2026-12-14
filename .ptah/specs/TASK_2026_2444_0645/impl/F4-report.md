# F4 usage readers — TASK_2026_2444_0645

## Changes

File references below are relative to `libs/backend/usage-analytics/src/lib/`.

- `sources/codex.source.ts:26,39–65,83–103` preserves an optional absolute homePath and keeps the legacy string normalization. The shared reader check resolves the home, the actual sessions entry and any distinct descriptor target. It rejects equality, sibling prefixes, escaped paths and retargeted canonical descriptors. A dropped root makes coverage partial even when no root survives.
- `sources/codex.source.ts:105–168,194–250,347–353` checks the boundary before cached model lookup, directory traversal and file reads. Account lookup reports unavailable model evidence while keeping healthy results. The default lookup prefers the canonical host home, then exact ambient. An explicit descriptor wins.
- `usage-reconciliation.service.ts:339–344,387–415,536–610,804–823` checks cached roots during listing, pending resume, fresh enumeration, before each collector read and before each commit. The fingerprint uses a fresh bigint stat and the shared providerRouteFingerprint. A failure drops the descriptor for this pass. No homePath preserves legacy behavior. An empty fingerprint bypasses identity validation while retaining containment.
- `usage-reconciliation.service.ts:468–502,513–516,565–566,748–799` merges omissions into the existing cycleIncomplete set, independently for Claude (0) and Codex (1). A missing Claude coverage method means complete. Saved incomplete indexes survive a restart. A partial cycle writes only the importing state and preserves earlier complete timestamps. A later fully covered cycle can advance its provider watermark.

## Tests

- `sources/codex.source.spec.ts:30–36,84–165` covers normalization, relative path rejection, outside/self/prefix symlinks, legacy escape compatibility, real sessions, retargeting after a cached read, model omission, the canonical host override, explicit selection and exact ambient fallback.
- `usage-reconciliation.spec.ts:89–211` exercises legacy strings and records, real inode replacement between fresh and pending scans, replacement during cursor loading in both branches, replacement before commit, and containment with an empty fingerprint.
- `usage-reconciliation.spec.ts:807–858` verifies independent coverage, default Claude behavior, prior timestamps, a saved pending key, restart and recovery after a complete cycle.
- Fixtures use temporary directories. The worker runtime spec was run unchanged. All six realServiceFixture cases passed within its 22 tests.

## Final focused checks

Exit 0

```text
npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts libs/backend/usage-analytics/src/lib/usage-reconciliation.spec.ts
Test Suites: 2 passed, 2 total
Tests:       93 passed, 93 total
Snapshots:   0 total
Time:        2.149 s, estimated 3 s
Ran all test suites within paths "libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts", "libs/backend/usage-analytics/src/lib/usage-reconciliation.spec.ts".
```

Exit 0

```text
npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-runtime.spec.ts
Test Suites: 1 passed, 1 total
Tests:       22 passed, 22 total
Snapshots:   0 total
Time:        1.775 s, estimated 2 s
Ran all test suites within paths "libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-runtime.spec.ts".
```

Exit 0

```text
npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json
(no output)
```

Exit 0

```text
npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.spec.json
(no output)
```

Exit 0

```text
npx eslint libs/backend/usage-analytics/src/lib/sources/codex.source.ts libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts libs/backend/usage-analytics/src/lib/usage-reconciliation.spec.ts
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries
```

ESLint skipped @nx/enforce-module-boundaries for all four files because the project graph was unavailable. No file findings remained. Ptah diagnostics for the four changed files reported zero errors and zero warnings.

## Transition errors and open items

The initial spec typecheck found TS2322 at `usage-summary.service.spec.ts:1268:104` in the other lane's old array fixture. The final typecheck passed without F4 edits to that file. No transition errors remain in the focused checks.

**Thread 7 follow-up.** `usage-reconciliation.service.ts:748` defines `finishPartialRootCycle(index)`, called at line 774 for either provider. Add the dedicated durable incomplete flag with value true to its importing patch when the persistence contract supports it. Continue omitting lastPassAtMs and caughtUpAtMs. Clear the flag on fully covered missing and caught-up writes. The current strict status schema and getUsageImportStatuses projection expose no such field. The follow-up owns the persistence change and summary reporting. F4 adds no persistent flag, error sentinel or in-memory accessor.

The design document on disk has a revision 3 title and includes R4 amendments. The requested sections and the parent's final watermark instructions guided this batch. No commit, push or workspace-wide checks were run.
