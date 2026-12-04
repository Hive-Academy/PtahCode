## Changes

Extended the SQLite store's shared column map with calibrationTaskType, calibrationDepth, proposalTaskType, and proposalDepth. The same map drives insertion, updates, and row decoding. Updated the migration-backed and hand-created store fixtures.

## Migration

Registered 0079 immediately after 0078. Its four static ALTER TABLE statements append nullable TEXT columns with no defaults. The existing migration runner controls versioning. Existing rows retain their data and read NULL in the new columns.

## Tests

The migration spec checks registration, the complete before-and-after column list, nullability, defaults, and preservation of an existing row. The store spec checks distinct values through the store and directly by SQL column name. It checks omitted fields and reads the four fields as null on a row inserted before the upgrade.

## Verification

Both targeted Jest suites passed (1 migration test and 29 store tests). The migration suite emitted a ts-jest warning about allowJs for its existing setup file.

Both requested library tsc --noEmit commands and ESLint on all five changed TypeScript files exited 0 with no output.

Encoding check output

```text
libs/backend/persistence-sqlite/src/lib/migrations/0079_lane_outcome_calibration.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/persistence-sqlite/src/lib/migrations/0079_lane_outcome_calibration.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/persistence-sqlite/src/lib/migrations/index.ts head non-ascii lines 4 missing now 0 new non-ascii lines 0
libs/backend/lane-outcomes/src/lib/store/sqlite-lane-outcome.store.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-outcomes/src/lib/store/sqlite-lane-outcome.store.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
.ptah/specs/TASK_2026_2354_d7a8/batch-AB4b2a-report.md head non-ascii lines 0 missing now 0 new non-ascii lines 0
```

## Other tests that pin the migration list

No count or last-version assertion requiring an update was found. The runner and connection tests derive the current version from MIGRATIONS. The 0078 runner spec explicitly limits its upgrade to version 78.

## Not done

No outstanding implementation work. Verification was scoped to the requested checks. Ptah tools and skill discovery were unavailable, so file discovery and reads used native commands.

## Fix round

- The write pipeline's two exact insert expectations omitted the four nullable calibration and proposal fields. Added them to the shared expected object at `write/outcome-write-pipeline.spec.ts:87`. The reopen case at line 366 also used the stale SQLite fixture.
- The early-review integration suite opens the same fixture at `write/outcome-early-review.integration.spec.ts:53`. Its hand-written table lacked the columns referenced by the store. Added all four as nullable TEXT at `write/pipeline.test-support.ts:154`, fixing both suites.
- The DI suite had a separate path mismatch at `di/register.spec.ts:70` before the fix. On Windows the filesystem mock received `D:\workspace` while the assertion expected `/workspace`. The test now supplies a native absolute workspace path and checks both filesystem calls exactly at lines 72-73.

Verification tails for the requested four-suite Jest run

```text
Test Suites: 4 passed, 4 total
Tests:       69 passed, 69 total
Snapshots:   0 total
Time:        31.117 s
```

The lane-outcomes spec TypeScript check and ESLint on the three changed TypeScript files both exited 0 with no output.

Encoding check output

```text
libs/backend/lane-outcomes/src/lib/write/outcome-write-pipeline.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-outcomes/src/lib/write/pipeline.test-support.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-outcomes/src/lib/di/register.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
.ptah/specs/TASK_2026_2354_d7a8/batch-AB4b2a-report.md head non-ascii lines 0 missing now 0 new non-ascii lines 0
```
