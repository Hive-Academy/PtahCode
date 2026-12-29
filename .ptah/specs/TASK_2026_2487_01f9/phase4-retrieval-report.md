# PR 4 memory retrieval, rerank and worker routing

Both units are implemented. All four previously failing suites passed. No store defect was found. No store, coordinator, DI, barrel, retention support, runtime host or CLI files were changed.

## Files changed

All TypeScript paths below are relative to `libs/backend/memory-curator/src/lib/`.

- `memory-search.service.ts` uses a local query resolver by default, checks route identity after inference and reads eligible candidates and chunks in one resolved snapshot. Both result caches and flights include partition revision, namespace, generation, dimension, selection revision and the publication job's generation, sequence, selection revision and stage. Missing or incomplete coverage and degraded answers stay uncached.
- `memory-rerank.ts` uses IReranker, the strict greater-than-1,000 ms floor, 200 ms reserve, 512-character excerpts and a maximum of min(2 × limit, 24) pairs. A valid ranked head retains the untouched tail up to the requested limit. Incomplete rankings fall back to uncached fused order.
- `search-worker.protocol.ts`, `search-worker.client.ts`, `search-worker-runtime.ts`, `search-worker-host-embedder.ts`, `search-worker-host-calls.ts` implement request binding, read-only route lookup, host-side parent validation, deadline and transit accounting, scoped caches and flights, capability checks and reply validation. The two-embed gate, bounded queue and single rerank slot remain.
- `memory-search.service.spec.ts`, `memory-search.budget.spec.ts`, `memory-rerank.spec.ts`, `quarantine.round-trip.spec.ts`, `search-worker-runtime.spec.ts`, `search-worker-host-calls.spec.ts` cover the new fixtures, equal-width switches, publication invalidation, degraded answers, rerank bounds, scoped worker calls, spoofing, aborts and late or invalid replies.

## Exported signatures

Import directly from the respective files. Existing public search method signatures are unchanged.

- `MemoryQueryResolver.query(scope: MemoryPartition, kind: 'memory', text: string, deadlineMs?: number): Promise<{ route: Route; vector: Float32Array; degraded: boolean }>` and `reranker(scope: MemoryPartition): IReranker | null`.
- `new LocalQueryResolver(connection: SqliteDbProvider, embedder: IEmbedder)` implements those methods. Its query accepts `MemoryPartition | string | undefined` and `IndexKind`. MemorySearchService argument 9 is an optional MemoryQueryResolver under `memory.queryResolver`. Without a registration it constructs the local resolver.
- `rerankFused<E extends RerankEntry>(reranker: IReranker, query: string, fused: E[], limit: number, deadlineMs: number | undefined, logger: CuratorLogger): Promise<{ readonly fused: E[]; readonly outcome: RerankOutcome }>`. The duplicated Reranker interface was removed.
- `QueryBinding` carries requestId, canonical scope, inputType 'query' and Route or null. `queryScope(query: SearchWorkerQuery): string | undefined` distinguishes index kind, owner, workspace and omitted versus null roots. Host requests and successful replies accept an optional binding. MAX_RERANK_CANDIDATES is 24.
- `HostBridgeEmbedderOptions.lookup?: (kind: IndexKind) => Route | null`. HostBridgeEmbedder adds `withRequest<T>(request: SearchWorkerQuery, work: () => T): T`, query and reranker as above, and accepts `embed(texts: readonly string[], call?: Call | number): Promise<Float32Array[]>`.
- `SearchWorkerHostCalls.answer(message: HostCallMessage, parent?: SearchWorkerQuery, parentDeadline?: number, embeddedRoute?: string): Promise<SearchWorkerHostReply>`. Its existing embed and rerank methods accept an optional final scope string after deadlineMs.

## Decisions

- Kept route lookup on the read-only worker connection for the fixed local model. The host checks the active request, scope, query, budget and model width, and binds rerank to the prior embedding route. AsyncLocalStorage keeps concurrent calls separate without changing singleton model properties. A later provider router can replace the local resolver.
- Kept old local messages working for a single unambiguous matching request. Scoped messages require a dispatched parent. No credentials, network configuration or schema maintenance cross into the worker.
- Used the existing 384-dimensional test vectors in retention-backed fixtures with a matching test namespace. The worker page-fill case uses 768 dimensions. The retention adapter always starts BEGIN, so the service spec joins nested dirty marks to the outer write transaction. This is fixture-only. Ownership, prefiltering and quarantine expectations remain enforced.

## Verification and deviations

Used a disposable HOME for each command. Ran one check at a time.

- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath` with the six changed specs above plus `search-worker-host-embedder.spec.ts` and `search-worker.client.spec.ts` passed all 201 tests in eight suites. Earlier focused runs exposed the fixture transaction issue, bridge dependency loading and warmup timing, all corrected before the final run.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json` passed. An earlier run saw TS7030 in the concurrently edited coordinator. It cleared without changes from this lane.
- `npx eslint` on the 13 changed TypeScript files exited 0 with zero errors and one max-lines warning in memory-search.service.ts (1,094 counted lines, limit 700).
- Ptah diagnostics on the same 13 files reported zero errors and warnings.
- No write-set deviations. Used the worktree typescript-advanced-types skill. No builds, workspace verification, live home database, packaged host or network inference checks were run.
