# Batch B3b part 9: report (memory-ownership.compat.spec.ts)

Created `libs/backend/memory-curator/src/lib/memory-ownership.compat.spec.ts` (only file touched, plus this report).
Real migrated SQLite via `createMemoryOwnershipFixture`; real `MemoryStore`, `ObservationQueueStore`, `MemorySearchService`
(vec off, so lexical path). `Date.now` is pinned. Each case seeds an unowned corpus (unequal-length chunks, W1/W2/NULL root,
single and multi-term queries), records output, seeds 36 owned chunks (bots A and C, W1/W2/user, all sharing the query terms,
plus an owned queue row in the same session), then compares against a fresh service (no cache).

## Tests (7)
1. Raw `bm25(memory_chunks_fts)` rows (rowid, score) for 3 queries exactly equal before/after owned rows; owned rows land in
   `memory_chunks_owned_fts` (36) and not in the unowned table.
2. search / searchRich / searchIndex (with and without root, `null`, `''`, explicit `undefined` partition) deep-equal and
   byte-identical (JSON) for topK 3, 4, 10 (candidate boundary, limit+1, wide).
3. Ordinary search never returns an owned id.
4. timeline (4 call shapes) and getObservations (ids incl. missing, includeQueueRows) byte-identical; an owned id is not found.
5. Owned timeline anchor gives the same result as a missing anchor.

(Case 2 expands to 3 tests.)

## Results
- jest (runInBand, no coverage): 1 suite passed, 7 tests passed, 0 failed. Log `.ptah/tmp/b3b9-jest.log`.
- eslint: exit 0, no output.
- A first run failed on my own wrong expected count (marmot appears in 4 unowned chunks, not 5); fixed in the test.

## Defects
None found in production code.
