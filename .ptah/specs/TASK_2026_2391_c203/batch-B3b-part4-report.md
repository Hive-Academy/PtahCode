# Backend implementation: `TASK_2026_2391_c203`, batch B3b, part 4

**Tasks completed**: diagnostics and indexing-control are owner-aware (plan 2.1 / inventory table
rows for `diagnostics.service.ts` and `control/indexing-control.service.ts`, B3b acceptance
"Diagnostics").

MC = `libs/backend/memory-curator/src/lib`

## Files

- MODIFIED `MC/diagnostics.service.ts`:
  - The public counts `memories`, `memory_chunks` and `memory_chunks_vec` now cover unowned rows
    only, through the parent join (`owner_bot_id IS NULL`). The vec count joins
    `memory_chunks_vec`, or its `_rowids` shadow as the fallback, to `memory_chunks.rowid`.
  - `memory_chunks_fts` is still a plain `memory_chunks_fts_docsize` count. After 0088 it holds
    unowned chunks only.
  - The FTS coherence check compares unowned chunks with `memory_chunks_fts_docsize` and owned
    chunks with `memory_chunks_owned_fts_docsize`. Both checks report under the existing name
    `memory_chunks/memory_chunks_fts`.
  - The vec coherence check compares the raw total of chunks (unowned plus owned) with the raw
    total of vec rows.
  - The internal totals for owned rows never leave the method. The output shape and type are
    unchanged.
  - `safeCount` and `safeVecCount` are merged into one `safeCount(label, statements[])` that tries
    the statements in order. Its catch has a `degradation-audit: reported` marker.
- MODIFIED `MC/control/indexing-control.service.ts`: `memoryChunkCount` comes from
  `UNOWNED_MEMORY_CHUNK_COUNT_SQL`, which counts unowned chunks through the parent join. This
  service has no FTS rebuild, reindex or FTS count path (confirmed by grep: no `rebuild` and no
  `_fts` in `MC/control/`). The memory phase delegates to `deps.runMemory`, so nothing else needed
  to change.
- MODIFIED `MC/diagnostics.service.spec.ts`:
  - The fake DB now answers the owned-chunk and owned-FTS queries.
  - New real-DB suite on `createMemoryOwnershipFixture`, which runs the 0088 migration. It checks:
    - the whole `dbHealth` is identical before and after owned rows are added (`coherent`
      included);
    - the snapshot JSON contains no owned content, subject, owner id or row id;
    - a missing `memory_chunks_owned_fts` row gives `coherent: false` with mismatches
      `['memory_chunks/memory_chunks_fts']`, and the `memory_chunks_fts` count stays the same;
    - a missing unowned FTS row is still detected when owned rows exist.
  - A fake-DB case shows that vec coherence uses the raw totals while `memory_chunks_vec` stays
    unowned-only.
- MODIFIED `MC/control/indexing-control.service.spec.ts`: new real-DB suite. It checks that
  `memoryChunkCount` stays 2 after 2 owned chunks are added, and that `getStatus` prepares and
  executes no statement that touches `_fts` or `rebuild`.

## Stack observed

tsyringe `@injectable` with `@inject` (unchanged constructors). The DB is `SqliteConnectionService.db`
from `@ptah-extension/persistence-sqlite`. Real-DB tests use the B3a fixture
`MC/testing/memory-ownership.fixture.ts`.

## Verification (run from the worktree root)

- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath MC/diagnostics.service.spec.ts MC/control/indexing-control.service.spec.ts`:
  2 suites passed, 76 tests passed (`.ptah/tmp/b3b4-jest2.log`).
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.spec.json`: no errors in my
  files. The 4 errors it reports are all in `MC/memory-search.service.ts` (lines 686, 707, 1091
  and 1113), which another agent is editing in parallel (`.ptah/tmp/b3b4-tsc.log`).
- `npx eslint <4 files>`: 0 errors. 1 warning, `max-lines`, on `indexing-control.service.ts`. The
  file was already over the limit before this change; this part added 4 lines.
- `npx prettier --check <4 files>`: clean.

## Decisions

- Vec coherence keeps the raw totals (all chunks against all vec rows), as plan line 316 says: the
  internal totals stay internal. Comparing unowned with unowned would have been the alternative.
  It is reversible.
- Counts that split chunks by owner use the parent join that the plan names, not
  `memory_chunks.owned`. `memory_chunks_owned_consistent` makes the two equal.

## Plan deviations

None.

## Out-of-scope observations

- `MC/memory-search.service.ts` currently fails tsc (it is being edited in parallel).
- `indexing-control.service.ts` is over the `max-lines` limit (1234 counted lines, the limit is
  700). It already was before this change.
