# Batch P4.B1 report (schema + shared contracts)

Executor: opencode lane c72ec7ec (21 min, 90 tool calls). The lane left this file as a skeleton and sent
no ptah_agent_report; the coordinator filled it from the diff and the lane's final output line.

## Files changed
- CREATE `libs/backend/persistence-sqlite/src/lib/migrations/0093_task_specs_superseded_by.ts` (+ spec)
- CREATE `libs/backend/persistence-sqlite/src/lib/migrations/0094_task_end_retired_reason.ts` (+ spec)
- MODIFY `migrations/index.ts`, `libs/shared/src/lib/types/{task-end-hook.types.ts (+spec), task-spec.types.ts,
  task-filter.ts (+spec), task-filter.schemas.ts, rpc/rpc-tasks-hygiene.types.ts, rpc.types.ts}`

## Verification (lane-reported)
- jest persistence-sqlite 2 suites / 7 tests pass; jest shared 2 suites / 135 tests pass
- tsc shared + persistence-sqlite pass; eslint 0 errors (3 pre-existing warnings in rpc.types.ts)

## Coordinator review
- 0094 rebuild copies the 0072 `task_end_transitions` columns exactly (0072:23-36 is the only other writer of
  that table), recreates `idx_task_end_transitions_task_episode`, runs `foreign_key_check`, and writes the
  ledger row inside `BEGIN IMMEDIATE` (carry-in note 2).
- `showArchived` schema default false, so saved views parse; filter specs cover the fast path and the facets.
- `task-filter.schemas.spec.ts` was not touched; the schema default test lives in `task-filter.spec.ts`.

## Decisions
| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| Migration numbers 0093 / 0094 instead of 0090 / 0091 | plan numbers / next free | 0090 task_close_out_linked, 0091 task_specs_excluded exist; 0092 reserved (header of 0094) | yes |

## Open items
- none

## Coordinator fix (bounded correction, needs independent review)

The lane's specs passed in isolation, but the full chain failed: `migration-runner.spec.ts` and
`sqlite-connection.service.spec.ts` (33 tests) apply every migration on `FakeSqliteDatabase`, which
rejects `exec('PRAGMA foreign_keys = OFF')` and `INSERT OR IGNORE` through `prepare().run()`.

- 0094 now uses `db.pragma('foreign_keys = OFF' | 'ON')`, as 0009 does.
- The ledger insert is `INSERT OR REPLACE`, the runner's own statement. The version is checked as absent inside the
  same `BEGIN IMMEDIATE`, so the two forms behave the same (deviation from carry-in note 2 wording, same intent).
- Removed the in-migration `foreign_key_check`: open-time migrations must not run it (connection spec D3).
  The 0094 spec still asserts an empty `foreign_key_check` after the rebuild.
- The 0094 spec gets an `asSqlite()` adapter, because `node:sqlite` has no `pragma()`.
- Result: 0093, 0094, migration-runner and sqlite-connection specs pass (83 of 83); eslint is clean.
