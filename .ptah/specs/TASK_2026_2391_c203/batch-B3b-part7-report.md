# Batch B3b part 7: ownership fixtures in memory-search.service.spec.ts

Only file edited: libs/backend/memory-curator/src/lib/memory-search.service.spec.ts
(new describe "MemorySearchService — ownership fixtures (real SQLite)" appended; local `seedOwned`
helper because `seedMemories` cannot set `owner_bot_id` / `memory_chunks.owned`, which are immutable
after insert and checked by 0088 triggers).

## Tests added (16)
- Cache keys: C@W1 / D@W1 / ordinary W1 over one mocked shared revision never cross-hit (real SQL,
  own repeat is a cache hit); workspace-memory bot vs ordinary at one root get distinct entries;
  `makeCacheKey` yields 3 distinct keys; `makeIndexCacheKey` keeps `{q,k,t,c,f,d}` (type, concepts,
  files, dateRange from/to each differ; list order does not; principal/owned partition differ);
  searchIndex C/D/ordinary at W1 never serve each other a page.
- Owned FTS map: searchRich and searchIndex bm25-by-memory (it.each owned/workspace/unowned) assert
  the issued SQL uses `memory_chunks_owned_fts` only for owned, `memory_chunks_fts` otherwise; plus
  the no-partition ordinary path.
- Page fill: 2,100 foreign (bot B) chunks at distance 0 plus 5 owned (C) chunks at distance 1;
  `searchRich('zzqq', 5, ..., ownedC)` returns exactly the 5 owned memories.
- getObservations: memory of session `sess-A` owned by A; B@W1 (with bot queue scope) and the
  ordinary path return no memories, no sessions, and never peek the queue; control: A@W1 reads it.

## Results
- jest (single spec): 79 passed, 79 total (63 before).
- eslint: 0 errors, 3 pre-existing warnings (:440, :482, :1105).
- tsc --noEmit tsconfig.spec.json: 0 errors.
- Logs: .ptah/tmp/b3b7-*.log

## Production defects found
None.

## Notes
The two key-shape tests call the private `makeCacheKey` / `makeIndexCacheKey` through a cast, since
the projection is only observable there; the behavioural no-cross-hit tests cover the same property
through the public API.
