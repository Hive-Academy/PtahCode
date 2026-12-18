# PR 4 store handoff

Implemented Candidate selection, Shared code storage, Memory publication, and Graph and health in that order. Used the worktree typescript-advanced-types skill. D10 sharing keys the exact UTF-8 document by SHA-256 in each namespace.

## Files changed

- `libs/backend/memory-curator/src/lib/scoped-vector-search.ts`
- `libs/backend/memory-curator/src/lib/scoped-vector-search.spec.ts`
- `libs/backend/memory-curator/src/lib/vector-storage-comparison.spec.ts`
- `libs/backend/memory-curator/src/lib/code-vector-keys.ts`
- `libs/backend/memory-curator/src/lib/code-vector-backfill.ts`
- `libs/backend/memory-curator/src/lib/code-symbol.store.ts`
- `libs/backend/memory-curator/src/lib/code-symbol.store.spec.ts`
- `libs/backend/memory-curator/src/lib/code-vector-keys.spec.ts`
- `libs/backend/memory-curator/src/lib/code-vector-backfill.spec.ts`
- `libs/backend/memory-curator/src/lib/memory-vector-backfill.ts`
- `libs/backend/memory-curator/src/lib/memory.store.ts`
- `libs/backend/memory-curator/src/lib/memory.store.spec.ts`
- `libs/backend/memory-curator/src/lib/memory.store.ownership.spec.ts`
- `libs/backend/memory-curator/src/lib/memory-vector-backfill.spec.ts`
- `libs/backend/memory-curator/src/lib/memory-graph.ts`
- `libs/backend/memory-curator/src/lib/memory-graph.spec.ts`
- `libs/backend/memory-curator/src/lib/diagnostics.types.ts`
- `libs/backend/memory-curator/src/lib/diagnostics.service.ts`
- `libs/backend/memory-curator/src/lib/diagnostics.service.spec.ts`

## Exported signatures for integration

Import directly from the corresponding modules under `libs/backend/memory-curator/src/lib`. Registry types come from `@ptah-extension/persistence-sqlite`. Default arguments are shown.

```ts
// scoped-vector-search.ts
export interface VectorCandidate { readonly rowid: number; readonly distance: number }
export function localSpace(model: Pick<IEmbedder, 'modelId' | 'dim'> = LOCAL_INFERENCE.embedder): Space
export function codeVectorCandidates(connection: Pick<SqliteDbProvider, 'db'>, handle: VectorIndexHandle, embedding: Buffer, limit: number, root?: string): VectorCandidate[]
export function prefilteredVectorCandidates(connection: Pick<SqliteDbProvider, 'db'>, embedding: Buffer, limit: number, eligible: SqlFragment, handle?: VectorIndexHandle): VectorCandidate[]

// code-symbol.store.ts
export interface CodeQueryResolver {
  query(scope: string | undefined, kind: 'code', text: string, deadlineMs?: number): Promise<{ route: Route; vector: Float32Array; degraded: boolean }>
}

// code-vector-keys.ts
export interface CodeSource { id: string; workspace_root: string; text: string; text_hash: string }
export function textHash(text: string): string
export function resolveMisses(db: SqliteDatabase, handle: VectorIndexHandle, hashes: Iterable<string>): CodeSource[]
export function publish(db: SqliteDatabase, handle: VectorIndexHandle, sources: readonly CodeSource[], vectors: readonly Float32Array[]): boolean
export function releaseUnreferenced(db: SqliteDatabase, handle: VectorIndexHandle, hashes: Iterable<string>): void

// code-vector-backfill.ts
export interface CodePage { hashes: readonly string[]; sources: readonly CodeSource[]; dirty: readonly DirtyKey[] }
export function normalizeCodeHashes(db: SqliteDatabase, lease: IndexLease, progress: IndexProgress): IndexLease | null
export function countCodeHashes(db: SqliteDatabase): number
export function readCodePage(db: SqliteDatabase, lease: IndexLease, cursor: string | null, dirty: readonly DirtyKey[] = []): CodePage | null
export function publishCodePage(db: SqliteDatabase, lease: IndexLease, progress: IndexProgress, page: CodePage, vectors: readonly Float32Array[]): IndexLease | null

// memory.store.ts
export interface MemoryRebuildCoordinator { ensure(kind: 'memory', reason: 'manual'): Promise<void> }

// memory-vector-backfill.ts
export interface MemorySource {
  rowid: number; id: string; memory_id: string; text: string; owned: number;
  owner_bot_id: string | null; workspace_root: string | null
}
export interface MemoryPage { rows: readonly MemorySource[]; dirty: readonly DirtyKey[] }
export function countMemoryChunks(db: SqliteDatabase): number
export function readMemoryPage(db: SqliteDatabase, lease: IndexLease, cursor: string | null, dirty: readonly DirtyKey[] = []): MemoryPage | null
export function publishMemoryPage(db: SqliteDatabase, lease: IndexLease, progress: IndexProgress, page: MemoryPage, vectors: readonly Float32Array[]): IndexLease | null
```

- Register the optional string token `memory.reembedCoordinator` for MemoryStore argument 7 after liveness. Manual ensure must resolve after committed publication and reject on failure. FTS rebuild remains synchronous and split by ownership. Offline vec returns rebuiltVec false. An available vec extension with no coordinator throws on manual rebuild.
- Register `memory.codeQueryResolver` for CodeSymbolStore argument 6 after searchWorker. Pass the same interface directly in worker construction. The current bridge retains numeric deadlines until the worker lane switches over. Readers should call the candidate helpers inside withResolved using the query route. Omitting the last memory argument resolves only the default local space.
- Before code DDL call normalizeCodeHashes repeatedly with the current persisted job progress. It checkpoints up to 256 rows and advances the rowid cursor. Unchanged lease sequence means exhausted. Reset the cursor before the distinct-hash scan. Null indicates a stale page or lease. Always replace the lease after a successful checkpoint or publish.
- Call readCodePage or readMemoryPage with the leased local namespace. Infer the ordered texts of page.sources or page.rows with inputType document outside transactions. Advance progress by hashes.length including reuse or rows.length with the last hash or decimal rowid as cursor. Both page sizes are at most 32. Pass the next progress and original page to publish. Retry a stale page from committed progress.
- Drain registry.dirty as the fourth read argument, keeping the scan cursor unchanged. Publish even empty source batches to acknowledge deleted or reused keys. Code dirty keys are hashes. Memory uses chunk IDs and a coalesced deleted marker for trigger-driven removal. Reconcile counts and coverage before ready. The coordinator owns lease renewal, scheduling, stage transitions, recovery and invalidation.

## Decisions and deviations

- Source transactions preserve FTS, parse fingerprints and dirty work during inference or vec failure. Code publication uses a separate fenced transaction. A busy namespace leaves misses for its writer to drain. Foreground inference leaves dirty reconciliation to the coordinator. Old model-suffixed parse records miss once. No foreground DDL.
- The plan specifies the coordinator contract without DI token values. The two optional string tokens above allow the subsequent registration lane to supply it without a store dependency cycle. No coordinator, worker, registration or barrel edits here.
- Graph and diagnostics resolve the default local space. Health adds optional codeDistinctHashes, codeCoveredHashes and rebuilding fields. Logical occurrences and physical rows remain separate. Incomplete jobs are reported as rebuilding. The previous global candidate cap and donor-copy paths were removed.

## Disposable comparison

Native sqlite-vec supported float[768] and int8[768] with default L2 KNN and rowid filtering. Separate in-memory databases each held the same 2,048 seeded unit vectors across 32 topics. Rowids 1–1,536 were eligible. Documents and queries used the same int8 scaling by 1,024, rounding and clamping to −128…127. Each query had one warmup and 50 timed searches. The 48th sorted duration is p95. Labels are synthetic topics. Query names describe the simulated geometry. This measures quantization on fixtures and cannot establish real model recall.

| Query | Overlap@10 | Float hit@10 | Int8 hit@10 | Float p95 ms | Int8 p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Identifier | 1.00 | 1 | 1 | 1.015 | 0.671 |
| Natural language | 0.80 | 1 | 1 | 0.890 | 0.665 |
| Near tie | 0.60 | 1 | 1 | 0.922 | 0.666 |

Mean overlap was 0.80 against the float top ten. Both hit rates were 3/3. Allocated pages at 4,096 bytes each were 1,557 float and 403 int8 (6.08 and 1.57 MiB). The 0.98 gate failed. Keep production float32.

## Checks run

All ten suites passed, 213 tests total. Ran the following focused checks serially. ESLint exited 0 with two max-lines warnings on code-symbol.store.ts and memory.store.ts. TypeScript exited 0. Ptah diagnostics on the 19 files returned zero errors and warnings.

```sh
# 6 passed
npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/scoped-vector-search.spec.ts libs/backend/memory-curator/src/lib/vector-storage-comparison.spec.ts
# 68 passed
npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/code-symbol.store.spec.ts libs/backend/memory-curator/src/lib/code-vector-keys.spec.ts libs/backend/memory-curator/src/lib/code-vector-backfill.spec.ts
# 111 passed
npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/memory.store.spec.ts libs/backend/memory-curator/src/lib/memory.store.ownership.spec.ts libs/backend/memory-curator/src/lib/memory-vector-backfill.spec.ts
# 28 passed
npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/memory-graph.spec.ts libs/backend/memory-curator/src/lib/diagnostics.service.spec.ts
npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json
npx eslint libs/backend/memory-curator/src/lib/scoped-vector-search.ts libs/backend/memory-curator/src/lib/scoped-vector-search.spec.ts libs/backend/memory-curator/src/lib/vector-storage-comparison.spec.ts libs/backend/memory-curator/src/lib/code-vector-keys.ts libs/backend/memory-curator/src/lib/code-vector-backfill.ts libs/backend/memory-curator/src/lib/code-symbol.store.ts libs/backend/memory-curator/src/lib/code-symbol.store.spec.ts libs/backend/memory-curator/src/lib/code-vector-keys.spec.ts libs/backend/memory-curator/src/lib/code-vector-backfill.spec.ts libs/backend/memory-curator/src/lib/memory-vector-backfill.ts libs/backend/memory-curator/src/lib/memory.store.ts libs/backend/memory-curator/src/lib/memory.store.spec.ts libs/backend/memory-curator/src/lib/memory.store.ownership.spec.ts libs/backend/memory-curator/src/lib/memory-vector-backfill.spec.ts libs/backend/memory-curator/src/lib/memory-graph.ts libs/backend/memory-curator/src/lib/memory-graph.spec.ts libs/backend/memory-curator/src/lib/diagnostics.types.ts libs/backend/memory-curator/src/lib/diagnostics.service.ts libs/backend/memory-curator/src/lib/diagnostics.service.spec.ts
```

No full workspace checks, live database benchmark, packaged host run or end-to-end coordinator verification. The integration units remain separate.

