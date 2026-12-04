# Batch B3b part 3 report: memory writer ownership

Write set: `MC/memory-writer.adapter.ts`, `MC/memory-writer.adapter.spec.ts` (MC =
`libs/backend/memory-curator/src/lib`). Nothing else touched.

## Changes

`memory-writer.adapter.ts`:

- `upsert(req)` has the same public signature. It now passes an explicit
  `{ kind: 'unowned', root: undefined }` partition to `findBySubjectAndTier`, so matching is
  unowned rows at any root. The contract's "regardless of root" move semantics stay. Deletion
  still uses `store.forget(id)` without access, which is the unowned caller: an owned id is a
  no-op. Owned rows are never matched or deleted.
- New `upsertOwned` over `MemoryStore.upsertInPartitionTx`. It uses the same hash, prefix and
  fingerprint identity rules as `upsert`.
- A shared module-private `prepareSeedWrite(req)` builds the insert, the single chunk,
  `isMatch` (same fingerprint) and `isUnchanged` (same fingerprint and same hash). Both paths use
  it, so the duplicate insert construction is gone. The debug log for "unchanged" is kept
  verbatim (`logUnchanged`).

### Exact signature

```ts
async upsertOwned(
  partition: MemoryPartition,          // from @ptah-extension/memory-contracts
  principalBotId: string,
  req: MemoryWriteRequest,             // from @ptah-extension/platform-core
): Promise<MemoryWriteResult>
```

`IBotMemoryAccess.upsertOwned(access, req)` should delegate as
`writer.upsertOwned(access.partition, access.principalBotId, req)`.

Behaviour:

- `partition.kind === 'unowned'` throws `MemoryOwnershipError('OWNER_CONTEXT_MISSING')` before
  any I/O. Ordinary writes go through `upsert`.
- The store enforces the rest. `req.workspaceRoot` must equal the partition root, otherwise
  `ROOT_RULE_VIOLATION` is thrown. Liveness is checked inside the transaction: `OWNER_NOT_LIVE`,
  or `MEMORY_UNAVAILABLE` when no liveness is bound.
- Identical content returns exactly `{ status: 'unchanged', id }` with the existing id. It
  writes nothing and does not bump the revision. Changed content returns
  `{ status: 'replaced', id }` with a new id. A first write returns `'inserted'`.

## Tests (`memory-writer.adapter.spec.ts`)

The six existing mock tests are kept. The `findBySubjectAndTier` call assertion now includes the
unowned partition argument.

There is a new describe on the real fixture DB: `createMemoryOwnershipFixture`, the ownership
corpus, and an extra live bot B (`...00b`). The store runs with the real `MemoryOwnerLiveness`.
"Byte-identical" means every column of every `memories` and `memory_chunks` row outside the
written partition is compared with `SELECT *` before and after each write:

1. **Collision A, B and ordinary (same subject, fingerprint and hash at W1).** A inserts, then B
   inserts (B does not see A's row), then the ordinary write inserts (it sees neither owned row).
   An identical A rewrite gives exactly `{unchanged, a1.id}`, the whole DB is unchanged, and the
   revision is unchanged. Changed A and B writes give `replaced` with new ids. The ordinary
   replace deletes only its own row. The ordinary identical write gives `unchanged`. 3 rows at
   the end.
2. **C (workspace W1) against A@W1, unowned W2 and NULL root, all with an identical fingerprint
   and hash.** C inserts an unowned W1 row. An identical rewrite gives `unchanged` with the same
   id and no write. A changed write gives `replaced` with a new id. All other rows stay
   identical, with 4 subject rows at the end.
3. A request root of W2 for C gives `ROOT_RULE_VIOLATION` and no write.
4. An unowned partition gives `OWNER_CONTEXT_MISSING` and no write.
5. **Second connection (d, upsert).** Bot A is tombstoned on the second connection (`keep`).
   `upsertOwned` with changed content, and with identical content, both throw `OWNER_NOT_LIVE`.
   The DB is byte-identical and the revision is unchanged. The ordinary `upsert` still works.

## Results (worktree root; logs `.ptah/tmp/b3b3-*.log`)

- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false
  --runTestsByPath .../memory-writer.adapter.spec.ts`: 11 passed, 11 total.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.spec.json`: exit 2 with 9
  errors. None are in my files. All are in `memory-search.service.ts` (`cacheScope`,
  `searchScopePredicate`, `scopedVectorCandidates`, implicit any) and `search-worker-runtime.ts:340`
  (arity). Those files are being edited in parallel by other agents.
- `npx eslint` on both files: exit 0, no output. Prettier is applied.

## Deviations and decisions

- Decision: `upsertOwned` refuses an unowned partition (`OWNER_CONTEXT_MISSING`). The other
  option was to pass it through to the store. Evidence: `createAdmittedBotAccess` never mints an
  unowned partition, and the ordinary path is `upsert`. This fails closed. Reversible: one guard.
- `upsert` keeps the non-transactional find, forget and insert sequence. It is not routed through
  `upsertInPartitionTx`, because that method requires a principal and a liveness check. The
  behaviour is unchanged apart from the unowned-only scope.
