# Batch B3b part 10 report - ownership isolation spec

File created: `libs/backend/memory-curator/src/lib/memory-ownership.isolation.spec.ts` (22 tests).
No production file and no other spec touched.

Setup: real migrated SQLite (`createMemoryOwnershipFixture`), real `BotMemoryAdmission` (bots saved via
`SqliteBotRepository`), `BotMemoryAccess`, `MemorySearchService`, `MemoryStore`, `MemoryWriterAdapter`,
`MemoryOwnerLiveness`. Bots: A (user, private; accessed at W1 and W2), B (workspace W1, private),
C and D (workspace memory W1). Rows are written through the real seams (`upsertOwned`, `appendChunks`,
`writer.upsert`); a NULL-root row is seeded with the fixture.

Coverage:
- Recall: A@W1, A@W2, B@W1, C/D@W1 see exactly their rows (search, searchIndex); a request `workspaceRoot`
  cannot widen the partition; ordinary W1 / unowned W2 / any-root never return an owned id; A->B->A
  alternation (search and searchIndex) gives no cross-owner page; an A write changes only A's page; a B
  write is invisible to A, A@W2, ordinary W1/W2/any-root.
- Id reads: timeline (foreign anchors return empty; ordinary owned anchor equals missing anchor),
  getObservations (per-actor id sets; session registered to A is invisible to B, C and ordinary),
  getById/getChunks via the port and the ordinary store (owned ids behave as missing; C on W2, NULL-root
  and owned ids gets null/[]).
- Mutations: setPinned/forget/appendChunks on foreign ids change nothing (row + chunk snapshots);
  ordinary forget/setPinned on owned ids change nothing; restoreQuarantined of A restores only A's row.
- 2a.3 collision set: identical content by A, B and ordinary gives three distinct ids with correct
  owners, others byte-identical after each upsert, re-upsert `unchanged` per partition, replace touches
  only the writer's row; A@W1/A@W2/C/ordinary separate.
- recordUse: foreign ids (B, A@W2, ordinary, W2, NULL, missing) no-op; own id records; ordinary
  recordUse on owned ids no-op; C cannot touch W2/NULL/owned ids.
- Liveness: warm caches of A, then tombstone on the second connection: all 14 port methods and a fresh
  `admit` give `OWNER_NOT_LIVE`; B, ordinary unaffected.

Not covered (deliberately): the search-worker path (the worker is null here; worker/local parity is the
job of `search-worker*.spec.ts` and the plan's worker rows), the real sqlite-vec page-fill case
(`scoped-vector-search.spec.ts`), session-start snapshot and injector (B4), purge-mode tombstone.

Results:
- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/memory-ownership.isolation.spec.ts`
  -> 1 suite, 22 passed, 0 failed (`.ptah/tmp/b3b-p10-jest.log`). ts-jest type-checked the file.
- `npx eslint <spec>` -> exit 0, no output. Prettier applied.

Production defects found: none. Two first-run failures were test defects (a search returns one hit per
matching chunk, so ids repeat; a replaced row's old id is deleted). Both fixed in the spec.
