# Batch B3a part 2 report: memory.store.ts (implementation only)

## State

The design items 1-7 from the handoff notes are implemented in
`libs/backend/memory-curator/src/lib/memory.store.ts`. The search-worker forwarding is done too.
The lib and spec `tsc` runs pass, and eslint reports 0 errors. The existing spec is NOT green
yet: 24 of 78 tests fail. All of them come from old test fixtures (hand-built schemas without
the new columns, and SQL-shape assertions). See "Remaining".

## New and changed public API (MemoryStore)

```ts
export interface PartitionPrincipal { readonly partition: MemoryPartition; readonly principalBotId: string }
export interface PreparedPartitionUpsert {
  readonly insert: MemoryInsert;
  readonly chunks: readonly Omit<ChunkInsert, 'memoryId'>[];
  isMatch(existing: Memory): boolean;
  isUnchanged(existing: Memory): boolean;
}
export interface PartitionUpsertResult { readonly status: 'unchanged' | 'replaced' | 'inserted'; readonly id: MemoryId }

constructor(logger, connection, embedder, vecStatus, searchWorker?,
  @inject(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS, { isOptional: true }) liveness: IMemoryOwnerLiveness | null = null)

graphSnapshot(params, deadlineMs?, partition?: MemoryPartition)       // forwarded to worker + fallback
listSnapshot(workspaceRoot, limit, partition?)                        // forwarded
getChunksAsync(id, partition?)                                        // forwarded
getWriteCounter(root: string): number        // '' -> unowned aggregate '\0all'; else unowned root key
getPartitionRevision(p: MemoryPartition, mode: RootMode): number
markPartitionsChanged(changes: Iterable<PartitionChange>): void   // aggregate once if any unowned change
markWorkspacesChanged(roots: Iterable<string | null>): void       // delegates, ownerBotId null
getRevision(): number                                              // unowned aggregate

insertMemoryWithChunks(insert, chunks, access?: PartitionPrincipal): Promise<MemoryId>
upsertInPartitionTx(partition, principalBotId, prepared: PreparedPartitionUpsert): Promise<PartitionUpsertResult>
getById(id, partition = unowned any root)            // mode 'id'
getActiveById(id, partition = unowned any root)      // mode 'id'
getMergeTarget(id, workspaceRoot, partition = unowned any root)   // keeps `workspace_root IS ?`
findBySubjectAndTier(subject, tier, partition = unowned any root) // mode 'exact'
findMergeCandidates(subjects, root, perSubjectLimit = 5, totalLimit = 50, partition = unowned any root)
list(filter = {}, partition = unowned(filter.workspaceRoot))       // 'exact'; now positional params
listAll(root?, tier?, limit = 50, offset = 0, partition = unowned(root || undefined))
getChunks(id, partition = unowned any root)          // JOIN memories m, 'id'
setPinned(id, pinned, access?): boolean
forget(id, access?): void
recordUse(memoryIds, access?): void                  // rethrows MemoryOwnershipError
appendChunks(id, chunks, opts, access?): Promise<'appended' | 'ineligible'>
stats(root?, partition = unowned(root))              // 'exact'
listQuarantined(filter, partition = unowned(filter.workspaceRoot))  // 'exact'; positional
restoreQuarantined(selector, root, access?)          // partition root must equal `root`, else ROOT_RULE_VIOLATION
```

Unchanged: `all()` still sweeps every row, owned rows included, for the decay job.
`deleteBySubjectPrefix` and `purgeBySubjectPattern` keep their signatures and now add
`owner_bot_id IS NULL`.

## Behaviour notes for the spec writer

- Without `access` or `partition`, every read and mutation means the unowned rows. An owned id
  reads as missing and is a no-op to mutate.
- Liveness: `assertPrincipalLive` runs as the first statement inside the write transaction. A
  missing liveness binding together with a principal gives `MEMORY_UNAVAILABLE`. A principal
  that is not live gives `OWNER_NOT_LIVE`. **Decision (beyond the notes):** for an `owned`
  partition whose `ownerBotId` differs from `principalBotId`, the owner must be live as well.
  This fails closed. Options: principal only (notes) or principal plus owner. Evidence: a
  tombstoned owner's partition must not take new writes. Reversible: one line.
- setPinned and forget: ordinary callers run without a transaction, as before. Bot callers run
  lookup and write in one transaction behind the liveness check. Counters advance only when the
  row was found in the partition. `forget` of an unknown id no longer bumps the null-root key.
- insert and upsert with `access`: owner and root come from the partition. A defined
  `insert.workspaceRoot` that differs from the partition root throws `ROOT_RULE_VIOLATION`
  (`undefined` takes the partition root). Chunk inserts set `owned` from the parent.
- upsert: the embeddings run first. The transaction then checks liveness, runs
  `findBySubjectAndTier` in the partition, and filters with `isMatch`. One match that passes
  `isUnchanged` gives `'unchanged'` with no write and no bump. Otherwise every match is deleted
  (`DELETE ... WHERE id = ? AND (pred 'id')`) and the new row is inserted: `'replaced'` if any
  match existed, else `'inserted'`. A null or blank subject never matches anything.
- `rebuildIndex`: one transaction. `'delete-all'` and a reinsert of `owned = 0` into
  `memory_chunks_fts`, then `DELETE` and a reinsert of `owned = 1` into
  `memory_chunks_owned_fts`. The vec step is unchanged.
- Counter maps: `unownedCounts` and `ownedCounts` replace `writeCounts`. The coordinator's
  report of "writeCounts does not exist" at lines 303 and 329 is resolved: spec `tsc` passes.

## Checks (worktree root)

- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json`: exit 0, no
  errors (`.ptah/tmp/b3a2-tsc.log`). The `tsconfig.spec.json` run: exit 0.
- `npx eslint .../memory.store.ts`: 0 errors and 1 warning, `max-lines` (1197 > 700; the file
  was already 1112 before this work). Prettier is applied.
- `npx jest ... memory.store.spec.ts`: **24 failed, 54 passed** (`.ptah/tmp/b3a2-jest.log`).
  Before the spec schema fix it was 43 failed.

## Spec edits made (minimal, caused by the intended schema change)

`memory.store.spec.ts`: both hand-built `CREATE TABLE memories` (about :1314 and :1595) got
`owner_bot_id TEXT`. The hand-built `memory_chunks` (about :1318) got
`owned INTEGER NOT NULL DEFAULT 0`.

## Remaining (for the next agent)

1. Fix the remaining 24 failing existing tests. Each one is a fixture problem, not a code
   defect:
   - Most fail with `no such column: owner_bot_id`. Other describes (quarantine TASK_2026_563,
     write generations, appendChunks atomic eligibility, and others) build their own schema.
     Run `grep -n "quarantine_reason" memory.store.spec.ts` to find each CREATE and add
     `owner_bot_id TEXT` (and `owned INTEGER NOT NULL DEFAULT 0` to its chunks table).
   - 3 `stats` tri-state tests assert the SQL shape `'WHERE workspace_root IS ?'` and, for
     undefined, `not.toContain('workspace_root')` with `[[],[]]` bound args. The new SQL is
     `WHERE owner_bot_id IS NULL [AND workspace_root IS ?|IS NULL] AND quarantined_at IS NULL`.
     For `null` it now emits `workspace_root IS NULL` with no bound arg. Update the expectations.
   - 2 tests fail with `handleFatalWriteError is not a function`. Their connection stubs lack it,
     and they only reach the catch because of the missing column. They should pass after the
     schema fix; check.
2. Rerun the three focused checks.
3. Write the ownership spec cases (separate developer, as briefed).

## DI note

The 6th constructor parameter is optional: `MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS`
(`Symbol.for('PtahMemoryOwnerLiveness')`). The registration batch must bind it to
`MemoryOwnerLiveness`. Until then, every bot call fails closed with `MEMORY_UNAVAILABLE`.

## Out of scope (reported)

`memory-search.service.ts` still owns `searchScopePredicate` and `cacheScope` (B3b). It can
switch to `getPartitionRevision`.

## Part 2b — existing store spec green

Write set: `libs/backend/memory-curator/src/lib/memory.store.spec.ts` only. `memory.store.ts`
unchanged: no store defect found. `memory.store.ownership.spec.ts` not touched.

Changes:

- Root cause of the `no such column: owner_bot_id` failures: the real-SQLite groups (quarantine,
  write generations, appendChunks eligibility) use `openRetentionTestDb({ memorySchema: true })`,
  whose migration list stops at 0053 and lacks 0088. The two hand-built tables already had the
  columns. Added a spec-local `openMemoryOwnerTestDb()` that opens that schema and applies
  `migrationSql(88)` (owner column, `owned` chunk column, owner-routed FTS triggers); the three
  `beforeEach` blocks use it.
- `stats` tri-state: the assertions now check the full new predicate
  (`owner_bot_id IS NULL AND workspace_root IS ? AND quarantined_at IS NULL` for a string;
  `... workspace_root IS NULL ...` with no bound args for `null`; `owner_bot_id IS NULL AND
  quarantined_at IS NULL` and no `workspace_root` for `undefined`). The three states stay distinct.
- `graphSnapshot`: the worker call now takes a third `partition` argument; the assertion expects
  `undefined` for an ordinary snapshot.
- The 2 `handleFatalWriteError is not a function` failures disappeared with the schema fix (they
  were the missing-column error reaching a stub connection without that method).

Checks (logs `.ptah/tmp/b3a2b-*.log`):

- jest `memory.store.spec.ts`: 78 passed, 78 total (was 24 failed / 54 passed).
- `tsc --noEmit -p libs/backend/memory-curator/tsconfig.spec.json`: exit 0.
- `eslint memory.store.spec.ts`: 0 errors, 3 pre-existing warnings.

Follow-up (outside this write set): `retention-sqlite.test-support.ts` `memorySchema` version list
lacks 0088. Other specs that run the store against that schema (memory-search, curator, lifecycle,
quarantine round-trip) may hit the same `owner_bot_id` error; adding 88 to that list would fix
them centrally and make the spec-local helper redundant.
