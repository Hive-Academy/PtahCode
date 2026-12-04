# Batch B2 part 2 — 0088 spec and downgrade refusal

## Files

- CREATED `libs/backend/persistence-sqlite/src/lib/migrations/0088_memory_owner.spec.ts` (8 tests)
- MODIFIED `libs/backend/persistence-sqlite/src/lib/migration-runner.spec.ts` (1 test added to
  `SqliteMigrationRunner — vec-optional split`)

`0088_memory_owner.ts` is unchanged: no defect found.

## Cases covered

0088 spec (real `node:sqlite` `DatabaseSync` behind `SqliteMigrationRunner`, temp archiveRoot,
no-vec run, same adapter as the 0086 spec):

1. Registry: entry `{ version: 88, name: '0088_memory_owner', sql }`, previous entry 87, and it is
   `MIGRATIONS[MIGRATIONS.length - 1]`.
2. File DB ledger at 87 with seeded `memories`, `memory_chunks`, `observation_queue` rows:
   `applyAll(MIGRATIONS)` gives `appliedVersions [88]`, `finalVersion 88`; every row equals its
   pre-migration row plus `owner_bot_id: null` / `owned: 0` / `owner_bot_id, acting_bot_id: null`;
   `memory_chunks_fts_docsize` and `memory_chunks_fts_data` byte-identical; legacy text still
   matches in `memory_chunks_fts`; owned index empty. Reopened file with registry `< 88` rejects
   `Refusing to downgrade`.
3. Schema: owner columns (types, nullability, `owned` NOT NULL DEFAULT 0), the
   `bot_session_provenance` column list, partial `idx_obs_queue_actor (acting_bot_id, session_id)`,
   `idx_obs_queue_owner`, `idx_memories_owner_root`, `idx_bot_session_provenance_bot`.
4. Provenance CHECK: root/NULL parent, child/active/parent and child/refused/NULL parent accepted;
   child/active and child/aliased with NULL parent rejected; invalid role and state rejected.
5. Insert routing: owned chunk only in `memory_chunks_owned_fts`, unowned only in
   `memory_chunks_fts`; `memory_chunks_owned_consistent` aborts both mismatches and leaves no
   index entry.
6. `UPDATE memory_chunks SET text` stays in its partition (old term gone, new term found, not in
   the other index); both `_docsize` tables equal their chunk rowid sets.
7. Immutability: `memories_owner_immutable` aborts set, clear and change of owner, allows a
   same-value rewrite; `memory_chunks_owned_stable` aborts `owned` flips and cross-partition
   `memory_id` moves; rows unchanged.
8. Cascade delete (FKs on) of one owned and one unowned parent: remaining chunks correct, both
   `_docsize` tables equal their chunk rowid sets, terms of deleted chunks gone (routing by
   `old.owned`).

Runner spec: fake DB, real registry, no-vec: 88 recorded, `bot_session_provenance` and
`memory_chunks_owned_fts` exist; a runner over `version < 88` rejects
`/version 88, but this build only bundles up to 87\. Refusing to downgrade/` (the branch at
`migration-runner.ts:93-98`) and the ledger still holds 88.

## Verification (focused, from the worktree root)

- `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false
  --runTestsByPath <0088 spec> <migration-runner.spec> <sqlite-bot-repository.spec>`:
  3 suites passed, 77 tests passed (0088 spec alone: 8 passed).
- `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.spec.json`: exit 0, 0 errors.
- `npx eslint <both changed specs>`: exit 0, 0 errors, 1 warning that predates this change
  (`migration-runner.spec.ts:760` `no-useless-assignment`, not in the added case).

## 0088 deviations

None introduced here. The earlier-reported deviation stands: the extra
`memory_chunks_owned_stable` trigger (now covered by case 7).

## Out-of-scope observation

`memory_chunks_fts` is an external-content table over `memory_chunks`. After 0088 the content
table also holds owned rows that the index deliberately omits, so a future
`INSERT INTO memory_chunks_fts(memory_chunks_fts) VALUES('rebuild')` would index owned text into
the shared table, and `'integrity-check'` would report a mismatch. No such call exists today;
`memory-curator/src/lib/memory.store.ts:1069` uses `'delete-all'` only. Worth a guard or note for
B3a.
