# Step 2 runbook: use knowledge in your live Ptah app

Status: written only. Nothing in this file was run against a live database.
Do this only after PR 1976 is merged to `main` and you made a new local build of `main`.
Step 1 (an isolated window) must pass first.

## Why this needs care

- This branch adds migration `0104_knowledge_store`. `main` ends at `0103`.
- The first start of a build that contains 0104 migrates your database to schema 104.
  There is no down-migration.
- A build at schema 103 cannot open a 104 database. Keep the backup until you accept
  schema 104.

## What 0104 changes

- The migration has CREATE statements only: new tables, indexes, one full-text table and
  triggers on the new tables. A test (`0104_knowledge_migration.populated.spec.ts`) checks
  the statement list.
- It does not alter, drop or fill any existing table. The same test seeds a 103 database
  with memories, code symbols, vector tables and registry rows, applies 0104, and checks
  that every existing row, every vector table, every vector count and the registry
  sequence are identical afterwards.
- Your existing memories stay as they are. The memory lifecycle never reads knowledge rows,
  so stored knowledge never expires and never changes a memory.
- Knowledge vector tables are created later, when you prepare the first source. They are new
  tables too.
- Ptah makes its own copy before a migration (a `pre-migration` file beside the database).
  Do not rely on it. Make your own backup.

## What a 103 build does with a 104 database

Proven on a COPY, never on your data. A 104 database was made by an isolated run of this
branch. Then the real 103 build (a build of `main`) opened a copy of it with a temporary
profile:

- The app starts. The window opens.
- The log shows a banner: `PERSISTENCE OFFLINE` and
  `features will report PERSISTENCE_UNAVAILABLE`. The cause is
  `SqliteMigrationRunner: database reports schema_migrations version 104, but this build
  only bundles up to 103. Refusing to downgrade.`
- Memory, Skills, Cron and Gateway do not work. The rest of the app boots.
- The database file is not changed: the SHA-256 digest was the same before and after.
- A unit test proves the same on the migration runner: the older runner rejects with
  `Refusing to downgrade`, and the rows and the file digest stay the same.
- The error text may tell you to remove `~/.ptah/state`. Do not do this. It deletes your data.
  Restore your backup or run a build with schema 104 or later.

## 1. Back up (the app must be closed)

1. Close Ptah completely (all windows and the tray icon). Check:
   `pgrep -af -i ptah` shows no Ptah process.
2. Find your database: it is `ptah.sqlite` (installed build) or `ptah-dev.sqlite`
   (local development build) in `~/.ptah/state/`, or the file in `PTAH_DB_PATH`.
3. Copy the database and its sidecar files together. Sidecar files are `-wal` and `-shm`.
   A WAL file can hold data that is not yet in the main file.

   ```
   B=~/ptah-backup-before-knowledge-$(date +%Y%m%d-%H%M%S)
   mkdir -p "$B"
   cp -a ~/.ptah/state/ptah-dev.sqlite* "$B"/      # use your file name
   ls -l "$B"
   sha256sum "$B"/ptah-dev.sqlite* > "$B"/SHA256SUMS
   ```

4. Verify the copy (read-only):

   ```
   python3 - "$B"/ptah-dev.sqlite <<'PY'
   import sqlite3, sys
   c = sqlite3.connect("file:%s?mode=ro" % sys.argv[1], uri=True)
   print("integrity:", c.execute("pragma integrity_check").fetchone()[0])
   print("schema version:", c.execute("select max(version) from schema_migrations").fetchone()[0])
   print("memories:", c.execute("select count(*) from memories").fetchone()[0])
   PY
   ```

   Expect `integrity: ok` and `schema version: 103`. Write down the memory count.

## 2. Verify a restore before you need it

Do this on a copy, not on the live files:

```
R=$(mktemp -d)
cp -a "$B"/ptah-dev.sqlite* "$R"/
sha256sum -c "$B"/SHA256SUMS            # the backup is still intact
python3 - "$R"/ptah-dev.sqlite <<'PY'
import sqlite3, sys
c = sqlite3.connect(sys.argv[1])
print(c.execute("pragma integrity_check").fetchone()[0],
      c.execute("select max(version) from schema_migrations").fetchone()[0])
PY
rm -rf "$R"
```

## 3. Start the new build

1. Make a new local build of `main` after the merge (not from this branch).
2. Start it. The first start migrates to 104 and makes a `pre-migration` copy.
3. Check: Memory tab still shows the same memory count as in the backup check. The
   Knowledge library chip exists in the Memory tab.
4. Then follow the guide of step 1 in your live profile: create a base, add a folder,
   prepare, review, commit, turn the base on for one project.

## 4. Switch knowledge off, and remove it

- Off for a project: Setup Hub, base selector, turn the base off. Host injection stops and
  `ptah_knowledge_search` reports no enabled base. Your documents stay stored.
- Remove the content: in the Knowledge library, delete each source. A source delete removes
  its documents, chunks, full-text rows and vectors. A test checks the counts.
  There is no delete action for the empty base itself yet.
- Remove the schema: the 104 tables stay. They are empty and small. There is no
  down-migration. To go back to schema 103 exactly, close Ptah, move the 104 files aside,
  and restore the backup files from step 1 (database, `-wal`, `-shm` together).
  You lose everything written after the backup.

## 5. Go back to a 103 build

1. Close Ptah.
2. Keep the 104 files: `mv ~/.ptah/state/ptah-dev.sqlite* ~/ptah-104-aside/`.
3. Restore the backup copy into `~/.ptah/state/`.
4. Start the 103 build. Check the memory count.
