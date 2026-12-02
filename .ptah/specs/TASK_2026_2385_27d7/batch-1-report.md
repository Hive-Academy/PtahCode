# Batch 1 — 0083 close-out learning migration

## Tasks done

| Acceptance criterion | Evidence |
| --- | --- |
| 1. Register version 83 once, immediately after 82. | The registry test asserts the only matching entry has the required version, name, and SQL, then checks the preceding version. |
| 2. Add the three columns on a version-82 database without merge refs. | The fixture applies registry SQL through 82 and confirms that `merge_commit` and `head_oid` are absent. After applying 0083, schema queries verify nullable `TEXT` for `identity_conflict` and `detail` and `INTEGER NOT NULL DEFAULT 0` for `waits`. Snapshots verify the defaults on existing rows. |
| 3. Requeue only capped learning failures caused by a missing carrier. | The two qualifying learning rows at attempts 5 and 7 become `pending` / `requeued-no-carrier` with zero attempts. The complete step snapshot verifies that every other row retains its existing values. |
| 4. Record the original state, reason, and attempt count. | The fixture compares the stored JSON text exactly for both qualifying rows, including their original counts of 5 and 7. |
| 5. Preserve unaffected runs and steps. | Full-row snapshots compare every preexisting field of all runs and the uncapped, `task-not-completed`, running, successful, memory, worktree, and branch steps. Their added columns carry the schema defaults. |
| 6. Leave rows unchanged on requeue replay. | The fixture executes the migration’s actual `UPDATE` again and compares both ordered table snapshots with their state after the first application. |
| 7. Retain all runs and steps. | Full-table equality checks preserve all six runs and all nine steps, including their primary keys and timestamps. |

## Files changed

- CREATE `C:\projects\PtahCode\.claude-worktrees\harvest-learning-loop\libs\backend\persistence-sqlite\src\lib\migrations\0083_task_close_out_learning.ts`
- CREATE `C:\projects\PtahCode\.claude-worktrees\harvest-learning-loop\libs\backend\persistence-sqlite\src\lib\migrations\0083_task_close_out_learning.spec.ts`
- MODIFY `C:\projects\PtahCode\.claude-worktrees\harvest-learning-loop\libs\backend\persistence-sqlite\src\lib\migrations\index.ts`
- CREATE `C:\projects\PtahCode\.claude-worktrees\harvest-learning-loop\.ptah\specs\TASK_2026_2385_27d7\batch-1-report.md`

## Verification

All three focused checks exited 0. Logs are under `.ptah/tmp/`.

- **PASS** `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/migrations/0083_task_close_out_learning.spec.ts`
  `Test Suites: 1 passed, 1 total` and `Tests: 2 passed, 2 total`. The initial schema fixture and the completed fixture both passed. Log `batch-1-jest.log`.
- **PASS** `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json`
  Exited 0 with no output. Log `batch-1-tsc.log`.
- **PASS** `npx eslint libs/backend/persistence-sqlite/src/lib/migrations/0083_task_close_out_learning.ts libs/backend/persistence-sqlite/src/lib/migrations/0083_task_close_out_learning.spec.ts libs/backend/persistence-sqlite/src/lib/migrations/index.ts`
  Exited 0. `No cached ProjectGraph is available. The rule will be skipped.` ESLint reported this for `@nx/enforce-module-boundaries` on each input file. Log `batch-1-eslint.log`.

## Edge cases handled

- The fixture covers attempts 4, 5, and 7. The schema provides a non-null attempt count.
- Running and successful learning rows with the matching reason and attempt count remain unchanged. The fixture also isolates the step and reason filters.
- The fixture exercised SQLite’s `json_object` on the installed `node:sqlite` runtime and checked the original values in the resulting JSON.
- The test upgrades an in-memory database without merge-ref columns and checks the values supplied to existing rows by the additive schema changes.
- The migration uses static SQL and adds no dependency edge between projects.

## Extra reads

None beyond the assigned brief and its read set. Fixture column names were obtained from the in-memory version-82 schema during the initial focused Jest run.

## Risks and open items

- The focused ESLint run skipped the module-boundary rule because the project graph was unavailable. The only added production import is within the migration directory.
- The scoped `ptah_get_diagnostics` call returned unavailable after 45 seconds. The prescribed TypeScript command passed.

## Decisions

- Replay the `UPDATE` taken from the migration export. The options were replaying its data statement, replaying the whole SQL including `ALTER TABLE`, or simulating a registry skip. The plan makes schema changes one-time, and criterion 6 asks to exercise the predicate a second time. This test-only choice is reversible.
- Compare full ordered rows from the version-82 fixture. The options were selected-field assertions or full-row comparisons. Full rows demonstrate preservation of row identity, timestamps, and unaffected values alongside the new defaults. This test-only choice is reversible.

## Actual token usage

unavailable

