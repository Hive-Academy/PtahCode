# Batch B3b, part 1: report (memory-search.service.ts partition ownership)

Status: code complete for `memory-search.service.ts`; the existing spec is updated and passes.
The new ownership-fixture tests (handoff step 5, last bullet) are NOT written; a later developer
owns them. No git operations were run.

## Final public signatures (memory-search.service.ts)

```ts
search(query: string, topK = 10, workspaceRoot?: string, partition?: MemoryPartition,
  principal: CacheKeyPrincipal = ORDINARY_PRINCIPAL): Promise<MemoryHitPage>
searchRich(query: string, topK = 10, workspaceRoot?: string | null, deadlineMs?: number,
  partition?: MemoryPartition, principal: CacheKeyPrincipal = ORDINARY_PRINCIPAL): Promise<MemorySearchResponse>
searchIndex(filter: MemSearchIndexFilter, partition?: MemoryPartition,
  principal: CacheKeyPrincipal = ORDINARY_PRINCIPAL): Promise<MemSearchIndexResponse>
timeline(req: MemTimelineRequest, partition?: MemoryPartition): MemTimelineResponse
getObservations(req: MemGetObservationsRequest, partition?: MemoryPartition,
  queueScope: QueueScope = ORDINARY_QUEUE_SCOPE): MemGetObservationsResponse
```

`MemoryPartition` comes from `@ptah-extension/memory-contracts`; `CacheKeyPrincipal`, `QueueScope`,
`ORDINARY_PRINCIPAL`, `ORDINARY_QUEUE_SCOPE` from `./memory-partition`. When `partition` is given it
replaces the `workspaceRoot` / `filter.workspaceRoot` scope. Absent, every method reads the ordinary
unowned partition (owned rows are never returned).

## Changes

- Cache keys: `[principal, partitionCacheScope(p,'search'), store.getPartitionRevision(p,'search'), ...]`
  for `searchRich` and `searchIndex`. `getWriteCounter` is no longer called.
- `searchRich`/`search`: the partition threads through BM25 (FTS table per partition kind:
  `memory_chunks_fts` for unowned/workspace, `memory_chunks_owned_fts` for owned), the vector search
  (`prefilteredVectorCandidates` + `eligibleChunkRowidsSql(p,'search')`; the old capped
  `scopedVectorCandidates` path and its `onCapped` callback are gone) and `store.getById(id, partition)`.
- `searchIndex`: scope = `partition ?? {unowned, root: filter.workspaceRoot}`. The flight key and the
  LRU key are the same `makeIndexCacheKey(principal, scope, filter)` (computed once). The `''`
  normalisation is gone: `''` and omitted both resolve to "every root" in search mode.
  `bm25SearchByMemory` uses the partition's FTS table and `AND <partitionPredicate(p,'search','m')>`
  inside the MATERIALIZED CTE (before LIMIT); `vecSearchByMemory` uses the prefiltered KNN and the
  same post-join predicate; `buildFilterClause(filter, partition)` puts the partition predicate
  right after the quarantine clause (so params keep the old order).
- `timeline`: the anchor adds `partitionPredicate(p ?? {unowned}, 'id', '')`; the neighbours use
  `partitionPredicate(p, 'exact', '')`, or for the ordinary path
  `{unowned, root: req.workspaceRoot ?? anchor.workspace_root}`. Prepare order (anchor, before,
  after) is unchanged.
- `getObservations`: the id fetch adds `partitionPredicate(p ?? {unowned}, 'id', '')`; queue rows
  come from `peekForSession(sessionId, 50, queueScope)`.
- Removed the unused `VecRow` interface. The `partial` flag stays (rerank still sets it).

## Spec changes (memory-search.service.spec.ts)

- Every `getWriteCounter` mock is now `getPartitionRevision`.
- The write-counter test (now "null, unscoped and named reads ask for the revision of their own
  partition") asserts `getPartitionRevision` calls: `[{unowned, root:null},'search']`,
  `[{unowned, root:undefined},'search']`, `[{unowned, root:'/ws/a'},'search']`.
- The describe "scoped vector candidate cap" (tested the removed cap path) is replaced by
  "prefiltered vector candidates": one KNN whose SQL contains `rowid IN (SELECT mc.rowid`, `k = 10`
  for `topK = 5`, the root `/tiny-workspace` bound as the prefilter parameter, and the repeat call
  served from the cache (no second KNN; the old test expected a re-scan because capped answers were
  partial and uncached). The hit-text assertion is now order-insensitive (`arrayContaining`)
  because the vector hit is fused in.

## Checks (worktree root; logs in .ptah/tmp/b3b1b-*.log)

- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/memory-search.service.spec.ts`
  -> Test Suites: 1 passed; Tests: 63 passed, 63 total.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.spec.json` -> exit 0, 0 errors.
- `npx eslint <both files>` -> 0 errors, 4 warnings, none from this change: the spec's
  pre-existing non-null assertion (:440), unused `rows` (:482), `nativeAvailable` (:1105), and
  the service's `max-lines` warning (the file was 1118 lines before this batch).

## Deviations

- Accepted: `searchIndex` with a `null` root (and every other memory branch) now filters by
  partition before LIMIT in BM25-by-memory and vector-by-memory. Previously the null-root branch
  filtered only after LIMIT, so an underfilled page can now return more (correct) rows; ordinary
  results there are not byte-identical to before.
- `timeline` ordinary path with a `null` root now binds no parameter (`workspace_root IS NULL`)
  where it used to bind `null` to `IS ?`; same rows.

## Out of scope

- The worker's `searchMemory` port has no principal parameter, so the worker-side cache keys every
  caller as ordinary: a workspace-memory bot at W1 and ordinary W1 share entries there (identical
  rows). Separate keys need a change to `search-worker.port.ts`.
- Ownership-fixture tests (>2048 foreign vectors, owned FTS table selection, per-principal cache
  keys, cross-bot `getObservations`) remain for the next developer.
