# Batch B3b part 6 report - BotMemoryAccess (part 1 of 2: implementation + mock specs)

## Files

- CREATED `libs/backend/memory-curator/src/lib/bot-memory-access.ts`
- CREATED `libs/backend/memory-curator/src/lib/bot-memory-access.spec.ts` (mock-based; a
  placeholder comment for `describe('second-connection', ...)` sits at the end of the outer
  describe)

Not touched: `bot-memory-admission.*`, `memory-search.service.spec.ts`, the lib barrel
`src/index.ts` (the export of `BotMemoryAccess` is left to B8 wiring).

## Exported signatures

```ts
export interface BotMemoryAccessPayloads { // binds BotMemoryAccessTypes
  searchIndexFilter: MemSearchIndexFilter; searchIndexResponse: MemSearchIndexResponse;
  timelineRequest: MemTimelineRequest; timelineResponse: MemTimelineResponse;
  getObservationsRequest: MemGetObservationsRequest;
  getObservationsResponse: MemGetObservationsResponse;
  memory: Memory; chunk: MemoryChunk; chunkInsert: Omit<ChunkInsert, 'memoryId'>;
}
export type BotMemorySearch = Pick<MemorySearchService,
  'search' | 'searchIndex' | 'timeline' | 'getObservations'>;
export type BotMemoryStore = Pick<MemoryStore, 'listSnapshot' | 'listAll' |
  'getPartitionRevision' | 'getById' | 'getChunksAsync' | 'setPinned' | 'forget' |
  'restoreQuarantined' | 'appendChunks' | 'recordUse'>;
export type BotMemoryWriter = Pick<MemoryWriterAdapter, 'upsertOwned'>;
export type BotMemoryLiveness = Pick<MemoryOwnerLiveness, 'isLive' | 'assertAvailable'>;
@injectable()
export class BotMemoryAccess implements IBotMemoryAccess<BotMemoryAccessPayloads>
```

## Constructor deps and tokens (for B8)

| # | Parameter | Token |
| - | --- | --- |
| 1 | `searchService: BotMemorySearch` | `MEMORY_TOKENS.MEMORY_SEARCH` |
| 2 | `store: BotMemoryStore` | `MEMORY_TOKENS.MEMORY_STORE` |
| 3 | `writer: BotMemoryWriter` | `PLATFORM_TOKENS.MEMORY_WRITER` (bound to `MemoryWriterAdapter`, `di/register.ts:90-94`) |
| 4 | `liveness: BotMemoryLiveness` | `MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS` |

B8 should register `MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ACCESS` -> `useClass: BotMemoryAccess`
(singleton, like its siblings) and add it to `expected-resolvable.ts`.

## Behaviour

- Entry check of every method (`enter`): `assertAdmitted` (no I/O) -> `liveness.assertAvailable()`
  -> `assertLive` (principal, plus the owner when the partition is owned by a different bot;
  `OWNER_NOT_LIVE`). Mirrors `MemoryStore.assertPrincipalLive`.
- Async reads (`search`, `searchIndex`, `listSnapshot`, `getChunks`) run `assertLive` again after
  their await.
- `search` passes `(query, topK, partition.root, partition, ['bot', principalBotId])`.
- `searchIndex` / `timeline` override `workspaceRoot` with `partition.root`.
- `getObservations` passes `(req, partition, queueScopeFromAccess(access))`.
- Store mutations receive the access itself as the `PartitionPrincipal` (structural fit).
  `restoreQuarantined` and `appendChunks` use `partition.root` as the workspace root.
- `getRevision` = `store.getPartitionRevision(partition, 'exact')`.

## Decisions / deviations

- Writes (`appendChunks`, `upsertOwned`) are NOT re-checked after their await (accepted
  deviation from the plan's "re-check after the last await"). Options: re-check (could report a
  committed write as refused) vs rely on the store's in-transaction `assertPrincipalLive`.
  Evidence: `memory.store.ts` `inPrincipalTx` / `assertPrincipalLive`. Documented in a code
  comment. Reversible.
- A throwing `isLive` (closed connection / malformed id) propagates unchanged, as in the store's
  own check; the gate's `assertAvailable` already refuses a closed connection first.
- `recordUse` does not pre-filter ids; the store's `'id'` partition predicate makes foreign ids a
  no-op. The spec proves the access partition is what reaches the store.

## Verification (worktree root)

- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/bot-memory-access.spec.ts`
  -> 1 suite, 93 tests passed (`.ptah/tmp/b3b-p6-jest.log`, re-run after prettier).
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json` -> exit 0.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.spec.json` -> exit 0 (at the
  time of the run).
- `npx eslint <the two files>` -> exit 0, no output. `npx prettier --write` applied to both.
- Not run (per brief): nx, `npm run verify`, di-lint.

## Spec coverage (part 1)

- it.each over all 15 methods x [undefined, {}, unbranded copy] -> `OWNER_CONTEXT_MISSING`,
  zero calls on search/store/writer mocks and on `assertAvailable` / `isLive`.
- Incomplete gate -> `MEMORY_UNAVAILABLE` for every method, no delegate or `isLive` call.
- Tombstoned principal -> `OWNER_NOT_LIVE` for every method, no delegate call; non-live owner
  with a live principal refused; workspace partition checks only the principal.
- Mock-level post-await refusal for the four async reads; writes resolve after a tombstone.
- Delegation args for every method; recordUse via `recordUse(access, ids)` with a partitioned
  fake proving only in-partition ids count; foreign-session `getObservations` (mock keyed on the
  queue scope); B4 call sequence (`search(access, q, 5)`, `recordUse`, `getRevision`,
  `listSnapshot`).

## For part 2 (real-SQLite second-connection specs (a), (b), (d))

Append inside the outer `describe('BotMemoryAccess')`, replacing the placeholder comment.

- Fixture: `./testing/memory-ownership.fixture` -> `createMemoryOwnershipFixture({ logger, prefix })`;
  use `seedBot`, `seedMemory`, `seedChunk`, `seedOwnershipCorpus()`, `liveness` (real),
  `tombstoneOnSecondConnection(botId, 'keep' | 'purge')`, constants `FIXTURE_BOT_A`,
  `FIXTURE_ROOT_W1`. Mint access with `createAdmittedBotAccess` from memory-contracts.
- Store: `new MemoryStore(logger, fixture.connection, embedder, vecStatus, null, fixture.liveness)`
  as in `memory-writer.adapter.spec.ts:310-445`; writer `new MemoryWriterAdapter(...)` per that spec.
- Port: `new BotMemoryAccess(searchService, store, writer, fixture.liveness)`. The fixture's
  `liveness` must satisfy `assertAvailable` (gate complete, connection open).
- (a) Give the search service a search-worker mock whose `searchMemory` reply you resolve after
  `tombstoneOnSecondConnection`; expect `OWNER_NOT_LIVE`, then a second call refused with the
  worker mock not called again.
- (b) `HostBridgeEmbedder({ dim, modelId, canRerank: true, post })` for a non-null reranker and
  `jest.mock('./memory-rerank')` to hold `rerankFused`; seed >= 5 A@W1 rows with chunks containing
  the term; tombstone while the rerank is pending; expect `OWNER_NOT_LIVE`.
- (d) `vecStatus.available = true` and an embedder whose `embed` promise resolves after the
  tombstone; `appendChunks` and `upsertOwned` must throw `OWNER_NOT_LIVE` and leave no row.
- Note: `jest.mock('./memory-rerank')` is file-wide; part 2 must make the mock pass through
  (e.g. `jest.requireActual` by default) so it does not affect the part 1 cases (they never reach
  the real search service, so a module mock is harmless to them).

## Part 2 - real-SQLite second-connection specs

File: `libs/backend/memory-curator/src/lib/bot-memory-access.spec.ts` only (no source edited).
`describe('second-connection')` uses `createMemoryOwnershipFixture` (migrated temp DB), a real
`MemoryStore`, `MemoryWriterAdapter`, `MemorySearchService` and the fixture's real
`MemoryOwnerLiveness`; the bot is tombstoned with `fixture.tombstoneOnSecondConnection(bot, 'keep')`
while the call on the first connection is held at its await. No module mock of `memory-rerank` was
needed: the rerank hold is `jest.spyOn(HostBridgeEmbedder#rerank)`.

- (a) search worker mock whose `searchMemory` reply is held; tombstone; resolve -> `OWNER_NOT_LIVE`;
  second `search` -> `OWNER_NOT_LIVE` with `searchMemory` still called once.
- (b) `HostBridgeEmbedder({canRerank:true})`, 6 owned A@W1 chunks, rerank held, tombstone, release
  -> `OWNER_NOT_LIVE`.
- (d) `appendChunks` and `upsertOwned` with `vecStatus.available = true` and an `embed` promise held
  past the tombstone -> `OWNER_NOT_LIVE`; row counts of memories and memory_chunks unchanged and
  no match for the new token in `memory_chunks_fts` / `memory_chunks_owned_fts`.

Results: jest 1 suite, 97/97 passed (`.ptah/tmp/b3b-p6b-jest.log`); eslint exit 0 on the spec;
prettier applied. `tsc --noEmit -p tsconfig.spec.json` exits 2 with 11 errors, all in
`memory-ownership.isolation.spec.ts` (string vs `MemoryId`, missing `tokenCount`), none in
`bot-memory-access.spec.ts`. That file belongs to another batch; not touched.
Not covered (not requested): that the worker/rerank result is not cached (the service has no
liveness re-check before `cache.set`; only the port refuses the call).
No production defect found by these cases.
