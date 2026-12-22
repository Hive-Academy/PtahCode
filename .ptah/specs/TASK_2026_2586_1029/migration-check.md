# Migration check: electron-v2.1.4 -> main

## Comparison

- Tag `electron-v2.1.4`: migrations 0001 to 0102 (97 files with `index.ts`).
- Main `0302c87b5d`: adds `0103_lane_outcome_run_facts` and `0104_knowledge_store`. No older migration file changed.
  The runner (`migration-runner.ts`), the connection service and the backup service are unchanged since the tag.
- 0103: 23 `ALTER TABLE lane_outcome_records ADD COLUMN`, all nullable, no default. Old rows read NULL.
- 0104: `CREATE` only (a spec asserts it): 12 knowledge tables and indexes, no `ALTER`, `DROP`, rebuild or data copy.
  `embedding_index_meta` is not rebuilt, so the namespace ids of existing memory and code vectors stay valid.
- Open PRs 1974, 1979, 1980, 1981, 1982 and `fix/knowledge-boot-guard` (PR 1983) add no migration file. No version
  collision. The next free number is 0105.

## Upgrade test (2.1.4 schema -> 104)

New spec `libs/backend/persistence-sqlite/src/lib/migrations/release-2.1.5-upgrade.spec.ts`, real better-sqlite3
with sqlite-vec, a file database that is closed and opened again between the two builds:

1. Apply `MIGRATIONS` up to version 102 (identical to the 2.1.4 tag). Insert rows in `memories`, `memory_chunks`,
   `code_symbols`, `lane_outcome_records`.
2. Open with the full list: applied `[103, 104]`, final version 104, every pre-existing row equal column by column,
   the 23 new columns NULL, knowledge tables present and empty.
3. Open again: nothing applied.
4. Open the upgraded file with the 2.1.4 list: `Refusing to downgrade` error, version still 104, rows unchanged.

Result: 3 of 3 pass. Existing specs 0102, 0103 and 0104 (populated gate with vector tables) also pass (7 tests).
The "app starts" step is covered at the runner level; the full Electron boot was not run here (no packaged build).

## A user who goes back to 2.1.4

- The 2.1.4 runner throws `Refusing to downgrade` (database version 104 is above its bundled 102).
- The connection service closes the database and marks persistence unavailable (`PERSISTENCE_UNAVAILABLE`,
  reason `migration_failed`) with the text "The database schema is newer than this build of Ptah. Update Ptah, or remove
  ~/.ptah/state to start fresh." (2.1.4 text. Main now says: update Ptah or restore a pre-migration backup, never delete
  the folder; see `findings.md` f.)
- The database file is not changed, so no data is lost. The features that need the database (memory, skills, cron,
  gateway, lane outcomes) do not work in 2.1.4 until the user installs 2.1.5 or newer again.
- The "remove ~/.ptah/state" advice in that 2.1.4 message deletes all data, and 2.1.4 cannot be changed. A user should
  restore the pre-migration backup instead: the runner makes `ptah.pre-migration-<time>.sqlite` in the same folder as the
  database before it applies pending migrations, and keeps the latest two. Changes made after the update are not in it.
  Or the user installs 2.1.5 again. The release notes say this.
- No automatic downgrade path exists. Treat 2.1.5 as a one-way step and say this in the release notes.
