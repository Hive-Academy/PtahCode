# F8 · TASK_2026_2444_0645 · Review thread 7

The worker now persists incomplete cycles per collector. The main host reads that evidence even after a restart or a successful live listing. A healthy re-scan with a previous catch-up time stays complete. The prior complete watermark survives incomplete cycles.

## Final write set and tests

The parent expanded the write set to include the cursor repository and its spec, the session store spec, the hand-made table fixture and two typed fixture factories. This report is the only additional file.

### `libs/backend/persistence-sqlite/src/lib/session-store/`

- `session-store-migrations.ts:303,322` registers S0015 with a single ALTER TABLE. Existing rows default to zero without a backfill.
- `usage-import-status.ts:18,41` parses SQLite 0 and 1 as booleans and accepts an optional boolean patch. Both objects stay strict.
- `usage-cursor-repository.ts:50–69,181,194–197` writes the integer and uses a separate presence parameter on conflict. The single-row reader returns the same field as the listing.
- `session-stats-repository.ts:249,710` removes the replay limit and high-water wrapper and projects coverage for all collectors.
- `provider-turn-queries.ts:252–268` removes the unused high-water query and row ID restriction from both replay count functions.
- `session-store.spec.ts:178,193–223` updates the column list and tests an on-disk version 14 upgrade, retained timestamps, close and reopen, and agreement between both readers.
- `usage-cursor-repository.spec.ts:103,121,130–150` extends the migration pin to 15 and tests true on insert, omitted coverage on error and progress, explicit false and the initial default.
- `session-stats-repository.spec.ts:1690` checks independent flags in one listing.
- `provider-turn-queries.spec.ts:6,31–40` keeps event multiplicity and scope checks after removing the obsolete limit assertion.

### `libs/backend/usage-analytics/src/lib/`

- `usage-reconciliation.service.ts:746–749,772–775,788,796` sets the flag without timestamps and clears it on covered caught-up and missing writes. A new flag also signals a transition when state already reads importing. In-pass tracking is unchanged.
- `usage-summary.service.ts:28–44,527` maps claude-jsonl and codex-rollout to the summary IDs from ROOT_LISTED_PROVIDER_SOURCE_IDS. It merges actionable import results into the existing entries, preserving live failures and time limits, existing informational caveats when healthy, and legacy behavior without a row. The other collector path is unchanged.
- `usage-reconciliation.spec.ts:739,808–877` checks independent changes, retained timestamps, recovery, confirmed absence and bounded restart.
- `usage-summary.service.spec.ts:555,733–766,1235` tests both providers with previous catch-up, zero malformed records, a concurrent healthy re-scan, single entries, recovery, a missing live store and live timeout precedence.
- `repository-usage.spec.ts:25–29,89–91` updates the hand-made table and expected row.
- `usage-source-gating.spec.ts:28` and `usage-summary-status.spec.ts:13` add only the false default in typed fixtures.

## Repository search

After the SQL edits, repository-wide `ptah_grep` with pattern `usage_import_status` and maxMatches 200 returned 29 matches in 11 files. The only CREATE TABLE statements were the production migration at `session-store-migrations.ts:235` and the other project's `repository-usage.spec.ts:25`. The spec-only search with glob `*.spec.*` also identified `session-store.spec.ts` and `usage-cursor-repository.spec.ts`, both using migrations. The cross-project spec ran explicitly. Repository-wide `ptah_grep` for `usageTurnHighWater|maxRowId` in `*.ts` returned zero matches after removal.

## Focused verification

The first additional analytics run had 38 passes and one failure at `repository-usage.spec.ts:89` because its exact expected object lacked the new false field. The assertion was corrected. The initial two-suite analytics run passed 152 tests before the missing-live-store case was added. Both analytics type checks and lint exited 0 on the first run. Final commands and results follow.

```
npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/provider-turn-queries.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/session-store.spec.ts
```

Exit 0

```text
Test Suites: 4 passed, 4 total
Tests:       191 passed, 191 total
Snapshots:   0 total
Time:        4.626 s
Ran all test suites within paths "libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts", "libs/backend/persistence-sqlite/src/lib/session-store/provider-turn-queries.spec.ts", "libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts", "libs/backend/persistence-sqlite/src/lib/session-store/session-store.spec.ts".
```

```
npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/usage-reconciliation.spec.ts libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts
```

Exit 0

```text
Test Suites: 2 passed, 2 total
Tests:       153 passed, 153 total
Snapshots:   0 total
Time:        9.323 s, estimated 11 s
Ran all test suites within paths "libs/backend/usage-analytics/src/lib/usage-reconciliation.spec.ts", "libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts".
```

```
npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/repository-usage.spec.ts libs/backend/usage-analytics/src/lib/usage-source-gating.spec.ts libs/backend/usage-analytics/src/lib/usage-summary-status.spec.ts
```

Exit 0

```text
Test Suites: 3 passed, 3 total
Tests:       39 passed, 39 total
Snapshots:   0 total
Time:        1.705 s, estimated 3 s
Ran all test suites within paths "libs/backend/usage-analytics/src/lib/repository-usage.spec.ts", "libs/backend/usage-analytics/src/lib/usage-source-gating.spec.ts", "libs/backend/usage-analytics/src/lib/usage-summary-status.spec.ts".
```

```
npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json
```

Exit 0 with no output.

```
npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.spec.json
```

Exit 0 with no output.

```
npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json
```

Exit 0 with no output.

```
npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.spec.json
```

Exit 0 with no output.

```
npx eslint libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/provider-turn-queries.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/session-store.spec.ts libs/backend/usage-analytics/src/lib/usage-reconciliation.spec.ts libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts libs/backend/usage-analytics/src/lib/repository-usage.spec.ts libs/backend/usage-analytics/src/lib/usage-source-gating.spec.ts libs/backend/usage-analytics/src/lib/usage-summary-status.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/session-store-migrations.ts libs/backend/persistence-sqlite/src/lib/session-store/usage-import-status.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts libs/backend/persistence-sqlite/src/lib/session-store/provider-turn-queries.ts libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.ts libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts libs/backend/usage-analytics/src/lib/usage-summary.service.ts
```

Exit 0 with the following warning repeated 16 times.

```text
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries
```

All 383 tests in nine suites passed. `ptah_get_diagnostics` scoped to the 16 TypeScript files above returned clean coverage, 0 errors and 0 warnings.

## Open items

ESLint skipped `@nx/enforce-module-boundaries` because the project graph was unavailable. That rule remains for CI. No implementation blockers remain. No commit, push or broad verification ran.
