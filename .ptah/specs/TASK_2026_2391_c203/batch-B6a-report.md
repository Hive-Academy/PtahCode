# Batch B6 part a - unowned-only retention and lifecycle

## Changes

- MODIFIED `libs/backend/memory-curator/src/lib/retention/memory-lifecycle.store.ts`: all 10 memory
  statements (`DELETE_ARCHIVED_SELECT`, `ARCHIVE_SELECT`, `ARCHIVE_UPDATE`, `OVER_CAP`,
  `EVICT_ARCHIVAL_SELECT`, `EVICT_RECALL_SELECT`, `DELETE_CHUNKS`, `DELETE_MEMORIES`,
  `ARCHIVE_COUNT`, `DELETE_COUNT`) gain a fixed `owner_bot_id IS NULL` filter. The filter is
  appended to the existing `quarantined_at IS NULL` line of each statement, so the file's line
  numbers do not move and `canDelete()` is still byte-identical at `:151-162`. No statement sets
  owner or root.
- MODIFIED `retention/memory-lifecycle.service.ts`: the `finally` bump now calls
  `memoryStore.markPartitionsChanged` with one `{ ownerBotId: null, root }` per touched root
  (the set the batches return), replacing `markWorkspacesChanged`.
- MODIFIED `retention/observation-retention.store.ts`: `PROCESSED_IDS_FOR_SESSION_SQL` and
  `DELETE_IDS_SQL` gain `AND owner_bot_id IS NULL`. The id select needs the filter (not only the
  DELETE), otherwise owned eligible rows would fill `remaining` and pin the cursor on a session
  forever. Ledger pruning (`observation_quarantine` has no owner column), the session cursor and
  the diagnostic counts are unchanged.
- Specs:
  - `memory-lifecycle.store.spec.ts` (existed): owned-row seed helper (owned chunk, owned FTS,
    vec row) and a full byte snapshot (memories, chunks, owned FTS, vec presence). New cases:
    every statement carries the filter and sets no owner/root; a full pass (preview, over-cap,
    delete, archive, both evictions, preview) with owned rows beside unowned ones in the same
    root plus an owned-only root acts only on unowned rows and leaves owned rows identical;
    `ARCHIVE_UPDATE`/`DELETE_CHUNKS`/`DELETE_MEMORIES` handed owned ids change nothing.
  - `memory-lifecycle.service.spec.ts`: harness mock now records `markPartitionsChanged`
    changes; existing root assertions kept. New: every change is `{ ownerBotId: null }`, one
    per root; no bump when nothing was touched.
  - `observation-retention.store.spec.ts`: `DELETE_IDS_SQL` leaves an owned processed row when
    handed its id; purge with owned rows seeded alongside unowned removes only unowned rows,
    advances the cursor past owned-heavy sessions, and leaves owned rows byte-identical. The
    query-plan assertion for `PROCESSED_IDS_FOR_SESSION_SQL` changes from `USING COVERING INDEX`
    to `USING INDEX` on the same seek (the owner filter reads the row).

## Deviations

- Plan 2.3 row for `memory-lifecycle.store.ts` said decay/expiry "operate on all rows" and the
  Cache-keys section has lifecycle collect `{owner, root}` pairs. The batch brief (and plan B6
  Accept: "Lifecycle-store bulk purges ... use a fixed `owner_bot_id IS NULL` filter") restricts
  lifecycle to unowned rows, so every touched pair is `{ null, root }`. Followed the brief.
- Prettier reflowed one pre-existing unformatted line in `observation-retention.store.spec.ts`
  (`([name, sql]) => ...`); its pre-existing `no-unused-vars` warning remains.

## Verification (from the worktree root)

- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false
  --runTestsByPath` the 3 owned specs: 3 suites, 70 tests passed (`.ptah/tmp/b6a-jest.log`).
- Same command on adjacent unchanged specs (`memory-retention.integration.spec.ts`,
  `memory-lifecycle.quarantine.spec.ts`, `memory-retention.service.spec.ts`): 3 suites, 80
  tests passed (`.ptah/tmp/b6a-jest-adjacent.log`).
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json`: 0 errors in my
  files; 1 error elsewhere, `memory-curator.service.ts(915,13) TS2554` (file under concurrent
  edit by another agent, not touched here).
- `npx eslint` on the 6 files: 0 errors, 1 pre-existing warning (above).
