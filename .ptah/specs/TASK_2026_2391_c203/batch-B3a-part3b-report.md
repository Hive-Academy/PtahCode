# Batch B3a, part 3b: report

MC = `libs/backend/memory-curator/src/lib`

Status: items 1, 2 and 4 are done and verified (sections below). Item 3 (S4, search worker) was
done in parallel by a sibling developer; see `batch-B3a-part3b-i-report.md`. Earlier continuation
notes are in
`C:/projects/PtahCode/.claude-worktrees/chore-bots-phase-1-v2-sync-53c95c22dc00/.ptah/subagent-handoffs/toolu_01QBHa2K6F2xSfZxtFmiBmBc.md`.

## Changes so far

- MODIFIED `MC/memory-graph.ts`
  - `BuildMemoryGraphOptions.partition?: MemoryPartition` (additive). When it is absent, the
    partition is `{ kind: 'unowned', root: params.workspaceRoot }`. When it is present, it is the
    only owner and root filter.
  - `selectNodes` puts `partitionPredicate(partition, 'exact', '')` in the shared WHERE of the
    COUNT and the LIMIT select. The old `workspace_root` branch is removed. For a string root it
    used `= ?`, and the predicate now uses `IS ?`, which gives the same result.
  - The ordinary path now excludes owned rows. Existing `memory-graph.spec.ts` creates its own
    `memories` table without `owner_bot_id`, so it needs that column (remaining step 1).
- MODIFIED `MC/scoped-vector-search.ts`
  - New `prefilteredVectorCandidates(connection, embedding, limit, eligible: SqlFragment): VectorCandidate[]`.
    It runs `SELECT rowid, distance FROM memory_chunks_vec WHERE embedding MATCH ? AND k = ? AND rowid IN (<eligible.sql>) ORDER BY distance`
    with `k = clamp(limit, 1, 100)`.
  - `parseCandidate` is now shared with `parseRow`. Behaviour is unchanged.

## Remaining

1. DONE: `memory-graph.spec.ts` (see Tests).
2. DONE: `scoped-vector-search.spec.ts` (see Tests).
3. S4 (search worker): reported in `batch-B3a-part3b-i-report.md`.
4. DONE: checks (see Checks). Call sites for the store developer: `memory.store.ts:179`
   (graphMemories), `:210` (listMemories) and `:216` (getChunks) must forward `partition` once S4
   lands. B3b owns `memory-search.service.ts:344` (searchMemory). Line numbers are from before
   the concurrent store edits; search by method name.

No source defects were found; `memory-graph.ts` and `scoped-vector-search.ts` were not changed
in this part.

## Tests

- MODIFIED `MC/memory-graph.spec.ts`
  - Both of its own `memories` tables gain `owner_bot_id TEXT`; both INSERTs name their columns.
    The existing cases pass unchanged under the default unowned partition.
  - New describe `memory graph partitions on the ownership fixture` (migrated fixture +
    `seedOwnershipCorpus()`):
    - node set and `totalMatching` per partition: aW1 -> [mem-aW1], aW2 -> [mem-aW2],
      cW1 (workspace W1) -> [mem-cW1], unowned undefined -> cW1, ordinaryW2, ordinaryNullRoot,
      ordinaryEmptyRoot, unowned W1 -> [mem-cW1], '' -> [mem-ordinaryEmptyRoot],
      null -> [mem-ordinaryNullRoot]. Quarantined rows never appear.
    - no partition: falls back to the unowned partition of `params.workspaceRoot`
      (undefined, W1, null).
    - a given partition ignores `params.workspaceRoot`.
    - COUNT and LIMIT both filtered: unowned with `maxNodes: 1` -> total 4, capped, one unowned
      node; aW1 with `maxNodes: 1` -> total 1, not capped.
    - chains: one owned and two unowned memories at W1 share subject and session; the owned
      partition has no edges, the ordinary W1 partition has the subject and session edge between
      the two unowned rows and none touching the owned row.
    - vector read: with sqlite-vec loaded, every corpus chunk gets a 384-float vector and the db
      is wrapped to record `iterate` arguments; for partition aW1 the recorded ids are exactly the
      node ids (mem-aW1, graph-owned). The case returns early when the fixture store has no vec;
      in this environment vec is loaded (the native prefilter suite below asserts it on the same
      fixture).
- MODIFIED `MC/scoped-vector-search.spec.ts`
  - `prefilteredVectorCandidates` fake connection: one statement; SQL contains
    `embedding MATCH ? AND k = ? AND rowid IN (<eligible.sql>)` and `ORDER BY distance`; params
    are `(embedding, k, ...eligible.params)`; bigint rowids become numbers, malformed rows are
    dropped; `k` is clamped to 1 and 100.
  - Native describe, gated by the existing `nativeAvailable` probe, on the ownership fixture:
    foreign and quarantined chunks sit closest to the query, bot A's seven W1 chunks further
    away. For partition aW1, `k = 5` returns exactly bot A's five nearest chunks in order, equal
    to a brute-force `vec_distance_l2` top-5 over the eligible set, with no quarantined row. For
    the ordinary unowned partition the result is the four unowned non-quarantined chunks, equal
    to brute force, with no owned chunk.

## Checks

Run from the worktree root; no nx, no `npm run verify`.

| Check | Result |
| --- | --- |
| `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath MC/memory-graph.spec.ts MC/scoped-vector-search.spec.ts` | 2 suites, 24 tests passed, none skipped (`.ptah/tmp/b3a3bii-jest.log`) |
| `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json` | exit 2: 5 errors, all in `memory.store.ts` (`lookupPartition`, `bumpWriteCounter`), which is being edited concurrently; none in the four files of this part |
| `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.spec.json` | same 5 `memory.store.ts` errors; none in the four files |
| `npx eslint` on the four files | exit 0, no output |
| `npx prettier --write` on the two specs | formatting only |
