# PR 4 storage handoff for TASK_2026_2487_01f9

Both assigned units are implemented. Phase 1 migration ordering and archive behavior remain in place. The persistence barrel exports the contracts and services. No host registration or coordinator edits are included.

## Files

- Modified `libs/backend/persistence-sqlite/src/lib/embedder/embedder.interface.ts` — provider and rerank contracts
- Modified `libs/backend/persistence-sqlite/src/index.ts` — public exports
- Created `libs/backend/persistence-sqlite/src/lib/migrations/0098_embedding_index_meta.ts` — static tables, constraints and lookup indexes
- Modified `libs/backend/persistence-sqlite/src/lib/migrations/index.ts` — registered 0098 after 0097
- Modified `libs/backend/persistence-sqlite/src/lib/migration-runner.spec.ts` — fresh and upgraded databases with and without vec
- Created `libs/backend/persistence-sqlite/src/lib/embedding-index.types.ts` — registry and progress types
- Created `libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.ts` — read-only resolution and writer-only vec0 maintenance
- Created `libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.spec.ts` — native schema, recovery and contention tests
- Created `libs/backend/persistence-sqlite/src/lib/vector-index-registry.ts` — lease, checkpoint, dirty and publication operations
- Created `libs/backend/persistence-sqlite/src/lib/vector-index-registry.spec.ts` — native transaction, fencing and capability tests

## Public signatures

Import from `@ptah-extension/persistence-sqlite`. The database argument uses the existing synchronous `SqliteDatabase` surface from `sqlite-connection.service.ts`. Default parameters are shown with their values.

```ts
export interface IEmbedder {
  readonly dim: number;
  readonly modelId: string;
  embed(
    texts: readonly string[],
    call?: Call | number,
  ): Promise<Float32Array[]>;
  dispose(): Promise<void>;
  warmup?(): Promise<void>;
}

export type Input = 'query' | 'document';
export type Call = Readonly<{
  inputType: Input;
  deadlineMs?: number;
  signal?: AbortSignal;
}>;

export type Space = Readonly<{
  providerId: string;
  modelId: string;
  dim: number;
  endpointId: string;
  formatRevision: string;
}>;

export interface IEmbeddingProvider extends IEmbedder {
  readonly space: Space;
  embed(texts: readonly string[], call?: Call): Promise<Float32Array[]>;
}

export interface IReranker {
  rerank(
    query: string,
    candidates: readonly { id: string; text: string }[],
    topK: number,
    deadlineMs?: number,
  ): Promise<readonly { id: string; score: number }[]>;
}

export function isReranker(value: unknown): value is IReranker;

export const LOCAL_INDEX_SCOPE = '*';
export type IndexKind = 'memory' | 'code';
export type Route = Readonly<{
  namespaceId: number;
  generation: number;
  dim: number;
  selectionRevision: number;
}>;

export interface VectorIndexHandle extends Route {
  readonly kind: IndexKind;
  readonly space: Space;
  readonly table: string;
}

export interface IndexProgress {
  readonly stage: string;
  readonly cursor: string | null;
  readonly completed: number;
  readonly total: number;
  readonly errorCode?: string | null;
}

export interface IndexJob extends IndexProgress {
  readonly generation: number;
  readonly selectionRevision: number;
  readonly sequence: number;
  readonly leaseOwner: string | null;
  readonly leaseExpiry: number | null;
  readonly updatedAt: number;
}

export interface IndexLease extends Route {
  readonly scope: string;
  readonly owner: string;
  readonly sequence: number;
}

export interface DirtyKey {
  readonly sourceKey: string;
  readonly sourceRevision: string;
}

export class VectorIndexReader {
  constructor(db: SqliteDatabase);
  lookup(space: Space, kind: IndexKind, selectionRevision = 0): Route | null;
  resolve(route: Route): VectorIndexHandle | null;
  withResolved<T>(route: Route, read: (handle: VectorIndexHandle) => T): T | null;
}

export class VectorIndexSchemaService extends VectorIndexReader {
  constructor(db: SqliteDatabase);
  register(space: Space, kind: IndexKind, selectionRevision = 0): Route;
  ensure(space: Space, kind: IndexKind, lease?: IndexLease): VectorIndexHandle | null;
}

export class VectorIndexRegistry {
  constructor(db: SqliteDatabase);
  job(namespaceId: number, scope = LOCAL_INDEX_SCOPE): IndexJob | null;
  claim(route: Route, owner: string, ttlMs: number, scope = LOCAL_INDEX_SCOPE): IndexLease | null;
  renew(lease: IndexLease, ttlMs: number): boolean;
  release(lease: IndexLease): boolean;
  markDirty(namespaceId: number, key: DirtyKey, scope = LOCAL_INDEX_SCOPE): void;
  dirty(namespaceId: number, scope = LOCAL_INDEX_SCOPE): readonly DirtyKey[];
  checkpoint(lease: IndexLease, progress: IndexProgress, write: () => boolean): IndexLease | null;
  publish(lease: IndexLease, progress: IndexProgress, write: (handle: VectorIndexHandle) => boolean, acknowledged: readonly DirtyKey[] = []): IndexLease | null;
}
```

## Integration

- After migration, register a namespace even when vec is offline. The local descriptor uses `providerId` and `endpointId` both equal to `local`. Additional providers supply a lowercase 64-character SHA-256 endpoint digest. All widths must be safe integers from 32 to 4096.
- Claim one lease per namespace. Read progress with `job`. Use `checkpoint` for hash pages before DDL. Each successful checkpoint or publish returns the **next lease**. Replace the previous token for subsequent operations, renewal and release. Expiry is in epoch milliseconds. A higher selection revision resets progress when claimed.
- After preflight and warmup call `ensure(space, kind, lease)` for one index per maintenance window outside any transaction. It returns null for missing vec, pending migrations or conflicting ownership. Busy or failed DDL throws after rollback and timeout restoration. On physical repair a changed generation requires a fresh claim. Old local owners lose their generation and coverage on replacement.
- Use `lookup` to find registered identities, including pending ones. Use `withResolved` around synchronous reads to pin the snapshot and validate every use. Check the expected kind. Never reuse prepared statements across generations. Physical readiness is separate from job coverage. Scope and current authorization checks belong to the caller.
- Call `markDirty` inside source transactions. Drain up to 32 items per `dirty` call. Use fresh source revision strings for changed work. Infer outside transactions. In the synchronous publication callback recheck source ID, owner, root, text hash, selection and consent on the same connection. Return true after conditional key and vector writes. A false result, stale lease, failed dirty acknowledgement or outstanding dirty work at ready rolls the page back and returns null. Other exceptions propagate. Reconcile sources before publishing `ready` with equal completed and total counts. Stage and error code accept a letter followed by up to 63 letters, digits, underscores or hyphens.
- Bind vec0 rowids with `BigInt(id)`. The real extension rejected a bound JavaScript number as a non-integer. Memory uses the chunk rowid. Code uses `code_vector_keys.vector_id` unique per namespace and text hash. Validate Float32 length in writers and readers.

## Decisions

- Kept numeric deadlines on IEmbedder alongside Call for the existing host bridge. Fixed providers use Call. Once bridge callers migrate, the union can narrow.
- Used the local descriptor's reserved identity, `*` for all roots and a 100 ms temporary DDL busy timeout. The settings are centralized in storage code and can be revised with coordinated scope migration if needed.
- Used a synchronous callback for store-specific checks and writes so persistence owns atomic rollback without importing either store. Sequence advances on claim and page commit to fence delayed replies even when the owner string is reused.

## Verification

Jest ran with a disposable HOME to isolate historical archive writes. All commands ran serially from the worktree root.

- Passed 50 tests in one suite with `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/migration-runner.spec.ts`.
- Passed 12 tests in two suites with `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.spec.ts libs/backend/persistence-sqlite/src/lib/vector-index-registry.spec.ts`. The initial rowid binding failure was fixed and rerun. Coverage includes 384 to 768, 32 and 4096 boundaries, equal-width switches, absent vec, trigger cleanup, source and FTS preservation, read-only restart, busy and injected DDL failures, competing leases, mid-page expiry and dirty rollback.
- Passed `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json`.
- Clean `npx eslint libs/backend/persistence-sqlite/src/lib/embedder/embedder.interface.ts libs/backend/persistence-sqlite/src/index.ts libs/backend/persistence-sqlite/src/lib/migrations/0098_embedding_index_meta.ts libs/backend/persistence-sqlite/src/lib/migrations/index.ts libs/backend/persistence-sqlite/src/lib/migration-runner.spec.ts libs/backend/persistence-sqlite/src/lib/embedding-index.types.ts`.
- Clean `npx eslint libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.ts libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.spec.ts libs/backend/persistence-sqlite/src/lib/vector-index-registry.ts libs/backend/persistence-sqlite/src/lib/vector-index-registry.spec.ts`.
- Ptah diagnostics on all ten files returned zero errors and warnings.

## Deviations and boundaries

No write-set or verification deviations. No live database, packaged host, large-copy performance, compression experiment or cross-project CI checks were run. The coordinator and store units own scheduling, application-level source and consent predicates, inference and reconciliation.

