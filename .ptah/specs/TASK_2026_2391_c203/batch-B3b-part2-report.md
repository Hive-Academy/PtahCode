# Batch B3b, part 2: search worker runtime consumes the partition (S4)

MC = `libs/backend/memory-curator/src/lib`

## Files

- MODIFIED `MC/search-worker-runtime.ts`
  - New module-level `toMemoryPartition(wire)`. An absent partition stays `undefined`, so each
    read keeps its ordinary default. An unowned partition is rebuilt as
    `{ kind: 'unowned', root: partition.root }`, because zod leaves the key missing when `root`
    was not sent. Owned and workspace partitions pass through unchanged.
  - `memory`: `searchRich(query, topK, workspaceRoot, deadlineMs, partition)`. The coordinator
    confirmed this shape, and the service already declares it at `memory-search.service.ts:375-381`.
  - `list`: `listAll(workspaceRoot, undefined, limit, 0, partition)`.
  - `graph`: `buildMemoryGraph(db, { ..., partition })`.
  - `chunks`: `getChunks(memoryId, partition)`.
  - When the partition is `undefined`, each callee falls back to its own default parameter, so
    behaviour without a partition is unchanged.
- MODIFIED `MC/search-worker-runtime.spec.ts`
  - `memory partition forwarding` (fake DB, prototype spies):
    - An `it.each` over 4 partitions (unowned with a root, unowned null, owned, workspace). Each
      case checks that search, list and chunks receive the partition.
    - Unowned without a root is rebuilt with the `root` key present.
    - Without a partition, each callee receives `undefined`.
  - `bot partition isolation (real database)` uses the ownership fixture and a read-only
    better-sqlite3 connection, in lexical mode.
    - With aW1 and aW2, search, list, graph and chunks return only that partition's memory.
    - Chunks of another partition's id come back empty.
    - Without a partition, W1 search, list and graph return only `cW1`. The all-roots search
      returns the 4 unowned non-quarantined rows and no owned row.
  - `vector page fill (sqlite-vec)` is gated on a native better-sqlite3 + sqlite-vec probe. It
    seeds 2,100 ordinary W1 chunks closer to the query than bot A's 10 W1 chunks. An owned A@W1
    `memory` query with topK 10 must return all 10 A memories in distance order, with
    `bm25Only === false`. The worker vector path lives in `MemorySearchService`, so this case
    depends on the service using `prefilteredVectorCandidates`.

## Verification (worktree root)

| Check | Result |
| --- | --- |
| `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath MC/search-worker-runtime.spec.ts` | BLOCKED: the suite fails to compile from 4 TS errors in `memory-search.service.ts`, which is being edited in parallel (686, 707: `makeIndexCacheKey` arity; 1091: `scopedVectorCandidates` not found; 1113: implicit any). 0 tests ran. Re-run when the service compiles (`.ptah/tmp/b3b2-jest.log`). |
| `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.spec.json` | exit 2. The same 4 errors appear, all in `memory-search.service.ts`; none are in `search-worker-runtime*` (`.ptah/tmp/b3b2-tsc.log`). |
| `npx eslint` on the two files | exit 0, no output. Both files were formatted with Prettier. |

The new tests have not been run, so this part is not verified complete.

## Remaining

1. After the service compiles, re-run the jest command above. Then fix any failures in the two
   files of this part.
2. Likely spots if a case fails:
   - the expected all-roots set in the "ordinary behaviour" case: `ordinaryEmptyRoot` and
     `ordinaryNullRoot` are included under search root mode `undefined`;
   - the graph node `id` field;
   - the vector case, which depends on the service's `prefilteredVectorCandidates` and on
     embedding dim 384 with a zero query vector.

## Decisions

- The vector fill is tested through the real `MemorySearchService`, not a store helper, because
  the worker's memory search runs through `searchRich`. The worker has no direct vector code to
  change.

## Out of scope

- None.
