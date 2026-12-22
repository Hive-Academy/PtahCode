import {
  selectedRoute,
  selectedIndex,
  readSelection,
} from './providers/workspace-embedding-settings';
/**
 * MemorySearchService — hybrid BM25 (FTS5) + vector (sqlite-vec) search
 * with Reciprocal Rank Fusion (RRF). Falls back to BM25-only when
 * sqlite-vec is unavailable. Results are cached in an LRU cache keyed by
 * query + scope + limit + write-counter so stale entries are auto-evicted
 * on any write to the memory store. Quarantined memories are excluded from
 * every read path.
 */
import { LRUCache } from 'lru-cache';
import { SearchFlight } from './search-flight';
import { inject, injectable } from 'tsyringe';
import { TOKENS, NoopTracer } from '@ptah-extension/vscode-core';
import type {
  CuratorLogger,
  SqliteDbProvider,
  VecAvailability,
} from './sqlite-reader-deps.types';
import { PLATFORM_TOKENS, type ITracer } from '@ptah-extension/platform-core';
import {
  RRF_SEARCH_K,
  MIN_SOURCE_WEIGHT,
  type IMemoryReader,
  type MemoryHitPage,
  type MemoryPartition,
} from '@ptah-extension/memory-contracts';
import {
  PERSISTENCE_TOKENS,
  type IEmbedder,
  type IReranker,
  type IndexKind,
  type Route,
  type VectorIndexHandle,
  isReranker,
  VectorIndexReader,
  VectorIndexRegistry,
} from '@ptah-extension/persistence-sqlite';
import { MEMORY_TOKENS } from './di/tokens';
import type { MemoryStore } from './memory.store';
import {
  chunkId,
  memoryId,
  type MemorySearchHit,
  type MemorySearchResponse,
  type MemoryType,
} from './memory.types';
import {
  BudgetExceededError,
  remainingMs,
  withinBudget,
} from './search-deadline';
import { rerankFused } from './memory-rerank';
import { ObservationQueueStore } from './observation-queue.store';
import { buildFtsQueryPlan, executeFtsQueryPlan } from './fts-query.util';
import { salienceRankOrderBy } from './salience-ranking';
import {
  localSpace,
  prefilteredVectorCandidates,
} from './scoped-vector-search';
import {
  eligibleChunkRowidsSql,
  ORDINARY_PRINCIPAL,
  ORDINARY_QUEUE_SCOPE,
  partitionCacheScope,
  partitionPredicate,
  type CacheKeyPrincipal,
  type QueueScope,
  type SqlFragment,
} from './memory-partition';
import type { ISqliteSearchWorker } from './search-worker.port';

export interface MemSearchIndexFilter {
  readonly query?: string;
  readonly topK?: number;
  readonly workspaceRoot?: string;
  readonly type?: readonly MemoryType[];
  readonly concepts?: readonly string[];
  readonly files?: readonly string[];
  readonly dateRange?: { readonly fromMs?: number; readonly toMs?: number };
}

export interface MemoryIndexRowOut {
  readonly id: string;
  readonly subject: string | null;
  readonly type: MemoryType;
  readonly concepts: readonly string[];
  readonly files: readonly string[];
  readonly capturedAt: number;
  readonly score: number;
  readonly workspaceRoot: string | null;
}

export interface MemSearchIndexResponse {
  readonly rows: readonly MemoryIndexRowOut[];
  readonly bm25Only: boolean;
}

export interface MemTimelineRequest {
  readonly anchorId: string;
  readonly before?: number;
  readonly after?: number;
  readonly workspaceRoot?: string;
}

export interface MemTimelineResponse {
  readonly rows: readonly MemoryIndexRowOut[];
  readonly anchorIndex: number;
}

export interface MemGetObservationsRequest {
  readonly ids: readonly string[];
  readonly includeQueueRows?: boolean;
}

export interface MemMemoryFullOut {
  readonly id: string;
  readonly subject: string | null;
  readonly content: string;
  readonly type: MemoryType;
  readonly request: string | null;
  readonly investigated: string | null;
  readonly learned: string | null;
  readonly completed: string | null;
  readonly nextSteps: string | null;
  readonly concepts: readonly string[];
  readonly files: readonly string[];
  readonly sessionId: string | null;
  readonly workspaceRoot: string | null;
  readonly capturedAt: number;
}

export interface MemObservationRowOut {
  readonly id: number;
  readonly kind: string;
  readonly toolName: string | null;
  readonly filePath: string | null;
  readonly capturedAt: number;
}

export interface MemGetObservationsResponse {
  readonly memories: readonly MemMemoryFullOut[];
  readonly observationsBySession: Readonly<
    Record<string, readonly MemObservationRowOut[]>
  >;
}

interface MemoryRowFull {
  id: string;
  session_id: string | null;
  workspace_root: string | null;
  subject: string | null;
  content: string;
  request: string | null;
  investigated: string | null;
  learned: string | null;
  completed: string | null;
  next_steps: string | null;
  type: MemoryType | null;
  concepts_json: string | null;
  files_json: string | null;
  created_at: number;
}

interface MemoryRowCompact {
  id: string;
  workspace_root: string | null;
  subject: string | null;
  type: MemoryType | null;
  concepts_json: string | null;
  files_json: string | null;
  created_at: number;
}

const MEMORY_TYPES: readonly MemoryType[] = [
  'bugfix',
  'feature',
  'decision',
  'discovery',
  'refactor',
  'change',
];

function parseStringArrayJson(raw: string | null): readonly string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed))
      return parsed.filter((x): x is string => typeof x === 'string');
  } catch {
    // degradation-audit: optional-capability - pure row parser; a malformed
    // JSON column reads as an empty list, the same as an absent one.
    return [];
  }
  return [];
}

/**
 * Default k for RRF — lowered from 60 to 25 for tighter ranking at memory
 * scales of 100-5000 chunks. Re-exported as `RRF_SEARCH_K` from
 * memory-contracts so prompt-injection consumers derive their score floor
 * from the same constant instead of duplicating it.
 */
const RRF_K_DEFAULT = RRF_SEARCH_K;

/**
 * Quarantined memories (migration 0048) are hidden from every read this
 * service serves. Queries alias `memories` as `m`, except the two that read
 * `memories` unaliased (`timeline`, `getObservations`).
 */
const ACTIVE_MEMORY = 'm.quarantined_at IS NULL';
const ACTIVE_MEMORY_UNALIASED = 'quarantined_at IS NULL';

/**
 * The lexical table of each partition kind, a closed map (round 3 F1): owned
 * chunk text lives only in `memory_chunks_owned_fts`, so an owned search never
 * scores against the unowned BM25 statistics and the reverse. A `workspace`
 * partition reads unowned rows, so it shares the unowned table.
 */
const FTS_TABLE_BY_PARTITION_KIND = {
  unowned: 'memory_chunks_fts',
  workspace: 'memory_chunks_fts',
  owned: 'memory_chunks_owned_fts',
} as const satisfies Record<MemoryPartition['kind'], string>;

/**
 * The ordinary (no bot) partition of a search root. Tri-state: a non-empty
 * string is that workspace, `null` is the rows stored with no workspace, and
 * `undefined` or `''` is every workspace. Owned rows are never included.
 */
function ordinaryPartition(
  workspaceRoot: string | null | undefined,
): MemoryPartition {
  return { kind: 'unowned', root: workspaceRoot };
}

// A partition controls row access. Conflicting root hints cannot authorize inference.
function inferenceScope(
  partition: MemoryPartition,
  root: string | null | undefined,
) {
  return root !== undefined && root !== partition.root
    ? ordinaryPartition(undefined)
    : partition;
}

/** The search-mode partition predicate on `memories m`, as an `AND` clause. */
function searchScopeClause(partition: MemoryPartition): SqlFragment {
  const predicate = partitionPredicate(partition, 'search', 'm');
  return { sql: `AND ${predicate.sql}`, params: predicate.params };
}

interface FtsRow {
  rowid: number;
  chunk_id: string;
  memory_id: string;
  ord: number;
  text: string;
  token_count: number;
  created_at: number;
}

export interface MemoryQueryResolver {
  query(
    scope: MemoryPartition,
    kind: 'memory',
    text: string,
    deadlineMs?: number,
  ): Promise<{ route: Route; vector: Float32Array; degraded: boolean }>;
  reranker(scope: MemoryPartition): IReranker | null;
}

export class LocalQueryResolver implements MemoryQueryResolver {
  constructor(
    private readonly connection: SqliteDbProvider,
    private readonly embedder: IEmbedder,
  ) {}

  async query(
    _scope: MemoryPartition | string | undefined,
    kind: IndexKind,
    text: string,
    deadlineMs?: number,
  ) {
    const reader = new VectorIndexReader(this.connection.db);
    const route = reader.lookup(localSpace(this.embedder), kind);
    if (!route || reader.resolve(route)?.kind !== kind)
      throw new Error('Local index pending');
    const [vector] = await this.embedder.embed([text], {
      inputType: 'query',
      deadlineMs,
    });
    return { route, vector, degraded: false };
  }

  reranker(_scope: MemoryPartition): IReranker | null {
    return isReranker(this.embedder) ? this.embedder : null;
  }
}
@injectable()
export class MemorySearchService implements IMemoryReader {
  private readonly searchFlight = new SearchFlight<MemorySearchResponse>();
  private readonly indexFlight = new SearchFlight<MemSearchIndexResponse>();
  /** LRU result cache — keyed by the JSON tuple `[query, scope, limit, writeCounter]`. */
  private readonly cache = new LRUCache<string, MemorySearchResponse>({
    max: 100,
    ttl: 60_000,
  });

  /** LRU result cache for `searchIndex` — keyed by the JSON tuple `[scope, writeCounter, filter]`. */
  private readonly indexCache = new LRUCache<string, MemSearchIndexResponse>({
    max: 100,
    ttl: 60_000,
  });

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: CuratorLogger,
    @inject(PERSISTENCE_TOKENS.SQLITE_CONNECTION)
    private readonly connection: SqliteDbProvider,
    @inject(PERSISTENCE_TOKENS.EMBEDDER) private readonly embedder: IEmbedder,
    @inject(MEMORY_TOKENS.MEMORY_STORE) private readonly store: MemoryStore,
    @inject(MEMORY_TOKENS.OBSERVATION_QUEUE_STORE)
    private readonly observationQueue: ObservationQueueStore,
    @inject(PERSISTENCE_TOKENS.VEC_STATUS)
    private readonly vecStatus: VecAvailability,
    @inject(PLATFORM_TOKENS.TRACER)
    private readonly tracer: ITracer = new NoopTracer(),
    @inject(MEMORY_TOKENS.SQLITE_SEARCH_WORKER, { isOptional: true })
    private readonly searchWorker: ISqliteSearchWorker | null = null,
    @inject('memory.queryResolver', { isOptional: true })
    resolver?: MemoryQueryResolver,
  ) {
    this.resolver = resolver ?? new LocalQueryResolver(connection, embedder);
  }
  private readonly resolver: MemoryQueryResolver;

  // A publication can change coverage without a source write, even at the same width.
  private indexVersion(
    available: boolean,
    root?: string | null,
  ): readonly unknown[] | null {
    if (!available) return ['lexical'];
    try {
      const db = this.connection.db;
      const reader = new VectorIndexReader(db);
      const selected = selectedIndex(db, root, 'memory');
      const route =
        selected?.route ?? reader.lookup(localSpace(this.embedder), 'memory');
      if (!route || !reader.resolve(route)) return null;
      const job =
        selected?.job ?? new VectorIndexRegistry(db).job(route.namespaceId);
      return [
        root ? readSelection(db, root).revision : 0,
        'query',
        route,
        job?.generation,
        job?.sequence,
        job?.selectionRevision,
        job?.stage,
      ];
    } catch {
      // degradation-audit: optional-capability - missing metadata leaves lexical search available.
      return null;
    }
  }

  /**
   * Build the LRU cache key. Embeds the partition revision so cached entries
   * from before a store write are never returned after it.
   *
   * The key is a JSON-serialised tuple, so no field value (a query or a
   * workspace path containing a separator) can shift into a neighbouring
   * field. It carries the caller principal and the data-revision scope as two
   * separate fields (round 3 F7): `null` (no-workspace rows only) never shares
   * an entry with `undefined`/`''` (every workspace), and two callers that read
   * the same rows (a workspace-memory bot and the ordinary path at one root)
   * still get distinct entries over one shared revision. The clamped limit is
   * part of the key so a `topK = 5` page is never served to a `topK = 10`
   * caller.
   */
  private makeCacheKey(
    principal: CacheKeyPrincipal,
    partition: MemoryPartition,
    normalizedQuery: string,
    limit: number,
  ): string {
    return JSON.stringify([
      principal,
      partitionCacheScope(partition, 'search'),
      this.store.getPartitionRevision(partition, 'search'),
      this.indexVersion(this.vecStatus.available, partition.root),
      normalizedQuery,
      limit,
    ]);
  }

  /**
   * Build the LRU cache key for `searchIndex`. The filter projection is
   * stable so two semantically-equal filter objects collide, and it keeps
   * every filter field, so two requests that differ only in type, concepts,
   * files or dates never share a page.
   */
  private makeIndexCacheKey(
    principal: CacheKeyPrincipal,
    partition: MemoryPartition,
    filter: MemSearchIndexFilter,
  ): string {
    return JSON.stringify([
      principal,
      partitionCacheScope(partition, 'search'),
      this.store.getPartitionRevision(partition, 'search'),
      this.indexVersion(
        !!filter.query?.trim() && this.connection.vecExtensionLoaded,
        partition.root,
      ),
      {
        q: (filter.query ?? '').trim().toLowerCase(),
        k: Math.max(1, Math.min(100, filter.topK ?? 20)),
        t: filter.type ? [...filter.type].sort() : [],
        c: filter.concepts ? [...filter.concepts].sort() : [],
        f: filter.files ? [...filter.files].sort() : [],
        d: {
          f: filter.dateRange?.fromMs ?? null,
          t: filter.dateRange?.toMs ?? null,
        },
      },
    ]);
  }

  /**
   * `partition` (bot access only) replaces the `workspaceRoot` scope; absent,
   * the search is the ordinary unowned one. `principal` keys the cache.
   */
  async search(
    query: string,
    topK = 10,
    workspaceRoot?: string,
    partition?: MemoryPartition,
    principal: CacheKeyPrincipal = ORDINARY_PRINCIPAL,
  ): Promise<MemoryHitPage> {
    return this.tracer.startSpan(
      'memory.search',
      { op: 'db.query', topK, queryLength: query.length },
      async () => {
        const rich = await this.searchRich(
          query,
          topK,
          workspaceRoot,
          undefined,
          partition,
          principal,
        );
        return {
          hits: rich.hits.map((h) => ({
            memoryId: h.memory.id as string,
            subject: h.memory.subject,
            content: h.memory.content,
            chunkText: h.chunk.text,
            score: h.score,
            tier: h.memory.tier,
          })),
          bm25Only: rich.bm25Only,
        };
      },
    );
  }

  /**
   * Hybrid search returning full hits. `workspaceRoot` is tri-state: a
   * non-empty string scopes to that workspace, `null` scopes to memories with
   * no workspace, and `undefined`/`''` searches every workspace. Quarantined
   * memories are never returned, and neither are bot-owned ones.
   *
   * `partition` (bot access only) is the only owner and root filter when
   * present, and `workspaceRoot` is then ignored. `principal` is the cache-key
   * caller identity; it is not forwarded to the search worker.
   */
  async searchRich(
    query: string,
    topK = 10,
    workspaceRoot?: string | null,
    deadlineMs?: number,
    partition?: MemoryPartition,
    principal: CacheKeyPrincipal = ORDINARY_PRINCIPAL,
  ): Promise<MemorySearchResponse> {
    if (this.searchWorker)
      return this.searchWorker.searchMemory(
        query,
        topK,
        workspaceRoot,
        deadlineMs,
        partition,
      );
    const scope = partition ?? ordinaryPartition(workspaceRoot);
    const inference = inferenceScope(scope, workspaceRoot);
    const key =
      (scope === inference ? '' : 'local:') +
      this.makeCacheKey(
        principal,
        scope,
        query.trim(),
        Math.max(1, Math.min(50, topK)),
      );
    const deadline = deadlineMs ?? performance.now() + 5000;
    const search = () =>
      this.searchRichTracked(query, topK, scope, key, inference, deadline);
    if (deadlineMs === undefined) return this.searchFlight.run(key, search);
    // A deadline-bound search (the search worker's) joins only work due in the
    // same second, and skips the process-wide serial queue: that wait would be
    // spent from its budget, and the worker has no UI thread to protect.
    return this.searchFlight.run(
      `${key}|${Math.floor(deadlineMs / 1_000)}`,
      search,
      { serialize: false },
    );
  }

  private async searchRichTracked(
    query: string,
    topK: number,
    partition: MemoryPartition,
    cacheKey: string,
    inference: MemoryPartition,
    deadlineMs?: number,
  ): Promise<MemorySearchResponse> {
    return this.tracer.startSpan(
      'memory.searchRich',
      { op: 'db.query', topK, queryLength: query.length },
      () =>
        this.searchRichInner(
          query,
          topK,
          partition,
          cacheKey,
          inference,
          deadlineMs,
        ),
    );
  }

  private async searchRichInner(
    query: string,
    topK: number,
    partition: MemoryPartition,
    cacheKey: string,
    inference: MemoryPartition,
    deadlineMs?: number,
  ): Promise<MemorySearchResponse> {
    const limit = Math.max(1, Math.min(50, topK));
    const trimmed = query.trim();
    if (!trimmed) return { hits: [], bm25Only: !this.vecStatus.available };
    const cached = this.cache.get(cacheKey);
    if (cached) {
      this.logger.debug('[memory-curator] cache hit');
      return cached;
    }

    const bm25Rows = this.bm25Search(trimmed, limit * 4, partition);
    let vecRows: Array<FtsRow & { distance: number }> = [];
    let bm25Only = !this.vecStatus.available;
    // A response degraded by a failed or timed-out embed or rerank is answered
    // but never cached: the next identical query retries the full ranking
    // instead of serving the fallback until the next write.
    let degraded = false;
    // Dirty coverage and skipped reranks keep the available vector hits
    // without caching the answer as full quality.
    let partial = false;
    let localFallback = false;
    if (!bm25Only) {
      try {
        const remaining = remainingMs(deadlineMs);
        if (remaining <= 250)
          throw new BudgetExceededError('vector search', remaining);
        const vector = this.vecSearch(
          trimmed,
          Math.min(100, limit * 2),
          partition,
          deadlineMs,
          inference,
        );
        const result = await withinBudget(
          vector,
          remaining - 200,
          'vector search',
        );
        vecRows = result.rows;
        localFallback = result.localFallback;
        degraded = result.degraded && !localFallback;
        partial = result.partial || localFallback;
      } catch (err) {
        this.logger.warn(
          '[memory-curator] vec search failed; falling back to BM25',
          {
            error: err instanceof Error ? err.message : String(err),
          },
        );
        bm25Only = true;
        degraded = true;
      }
    }
    const tokenCount = trimmed.split(/\s+/).filter((t) => t.length > 0).length;
    // MIN_SOURCE_WEIGHT (0.3) doubles as the long-query bm25 weight here — it
    // is the smallest weight either channel ever receives; see its doc comment.
    const bm25Weight = tokenCount < 4 ? 0.6 : MIN_SOURCE_WEIGHT;
    const weights = { bm25: bm25Weight, vec: 1 - bm25Weight };
    let fused = this.rrfFuse(bm25Rows, vecRows, limit * 4, {
      k: RRF_SEARCH_K,
      weights,
    });
    const reranker = localFallback
      ? isReranker(this.embedder)
        ? this.embedder
        : null
      : this.resolver.reranker(inference);
    if (!degraded && fused.length >= 5 && reranker !== null) {
      const reranked = await rerankFused(
        reranker,
        trimmed,
        fused,
        limit,
        deadlineMs,
        this.logger,
      );
      fused = reranked.fused;
      if (reranked.outcome === 'partial') partial = true;
      if (reranked.outcome === 'failed') degraded = true;
    }

    fused = fused.slice(0, limit);
    const hits: MemorySearchHit[] = [];
    for (const entry of fused) {
      const memory = this.lookupMemory(entry.row.memory_id, partition);
      if (!memory) continue;
      hits.push({
        memory,
        chunk: {
          id: chunkId(entry.row.chunk_id),
          memoryId: memoryId(entry.row.memory_id),
          ord: entry.row.ord,
          text: entry.row.text,
          tokenCount: entry.row.token_count,
          createdAt: entry.row.created_at,
        },
        score: entry.score,
        bm25Rank: entry.bm25Rank,
        vecRank: entry.vecRank,
      });
    }

    const response: MemorySearchResponse = { hits, bm25Only };
    if (!degraded && !partial) this.cache.set(cacheKey, response);
    return response;
  }

  private bm25Search(
    query: string,
    limit: number,
    partition: MemoryPartition,
  ): FtsRow[] {
    const scope = searchScopeClause(partition);
    const fts = FTS_TABLE_BY_PARTITION_KIND[partition.kind];
    // The join is unconditional: the quarantine predicate lives on `memories`,
    // and filtering here (before LIMIT) keeps quarantined chunks from taking
    // BM25 slots that active matches would otherwise fill.
    const sql = `
      SELECT mc.rowid AS rowid, mc.id AS chunk_id, mc.memory_id AS memory_id,
             mc.ord AS ord, mc.text AS text, mc.token_count AS token_count,
             mc.created_at AS created_at
      FROM ${fts} fts
      JOIN memory_chunks mc ON mc.rowid = fts.rowid
      JOIN memories m ON m.id = mc.memory_id
      WHERE ${fts} MATCH ?
      AND ${ACTIVE_MEMORY}
      ${scope.sql}
      ORDER BY bm25(${fts}) ASC
      LIMIT ?
    `;
    const plan = buildFtsQueryPlan(query);
    const run = (match: string): FtsRow[] => {
      const params: unknown[] = [match, ...scope.params, limit];
      const startedAt = performance.now();
      const rows = this.connection.db.prepare(sql).all(...params) as FtsRow[];
      const elapsedMs = Math.round(performance.now() - startedAt);
      if (elapsedMs > 200)
        this.logger.warn('[memory-curator] slow query', {
          statement: 'memory_chunks_fts.bm25',
          elapsedMs,
        });
      return rows;
    };
    try {
      return executeFtsQueryPlan(plan, limit, run, (row) => row.rowid);
    } catch (err) {
      // degradation-audit: reported - logged at warn here; the search gets no
      // BM25 hits and fuses the vector results alone.
      this.logger.warn('[memory-curator] BM25 search failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  }

  private async vecSearch(
    query: string,
    limit: number,
    partition: MemoryPartition,
    deadlineMs: number | undefined,
    inference: MemoryPartition = partition,
  ) {
    return this.tracer.startSpan(
      'memory.vecSearch',
      { op: 'db.query.vector', topK: limit },
      () => this.vecSearchInner(query, limit, partition, deadlineMs, inference),
    );
  }
  private async vecSearchInner(
    query: string,
    limit: number,
    partition: MemoryPartition,
    deadlineMs: number | undefined,
    inference: MemoryPartition = partition,
  ) {
    const {
      route,
      vector: vec,
      degraded,
    } = await this.resolver.query(inference, 'memory', query, deadlineMs);
    if (!vec || vec.length !== route.dim || !vec.every(Number.isFinite))
      throw new Error('Invalid query vector');
    if (remainingMs(deadlineMs) <= 200)
      throw new BudgetExceededError('vector search', 0);
    const db = this.connection.db;
    const reader = new VectorIndexReader(db);
    const current = route.selectionRevision
      ? selectedRoute(db, partition.root, 'memory')
      : reader.lookup(localSpace(this.embedder), 'memory');
    if (
      current?.namespaceId !== route.namespaceId ||
      current.generation !== route.generation ||
      current.selectionRevision !== route.selectionRevision
    )
      throw new Error('Stale memory route');
    const result = reader.withResolved(route, (handle) => {
      const selected = route.selectionRevision
        ? selectedIndex(db, partition.root, 'memory')
        : null;
      if (
        handle.kind !== 'memory' ||
        (route.selectionRevision &&
          selected?.route.namespaceId !== route.namespaceId)
      )
        return null;
      const job =
        selected?.job ?? new VectorIndexRegistry(db).job(route.namespaceId);
      // markDirty moves a published job from ready to dirty. Its scoped
      // candidates can still be reranked, but coverage can change between
      // writes without advancing the job sequence. Keep both LRUs cold.
      return {
        rows: this.vectorRows(vec, limit, partition, handle),
        localFallback: degraded && route.selectionRevision === 0,
        partial: job?.stage === 'dirty',
        degraded:
          degraded ||
          (job?.stage !== 'ready' && job?.stage !== 'dirty') ||
          job.generation !== route.generation ||
          job.selectionRevision !== route.selectionRevision,
      };
    });
    if (!result) throw new Error('Memory index pending');
    return result;
  }

  private vectorRows(
    vec: Float32Array,
    limit: number,
    partition: MemoryPartition,
    handle: VectorIndexHandle,
  ) {
    const buf = Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
    const startedAt = performance.now();
    const scope = searchScopeClause(partition);
    const distRows = prefilteredVectorCandidates(
      this.connection,
      buf,
      limit,
      eligibleChunkRowidsSql(partition, 'search'),
      handle,
    );
    const elapsedMs = Math.round(performance.now() - startedAt);
    if (elapsedMs > 200)
      this.logger.warn('[memory-curator] slow query', {
        statement: 'memory_chunks_vec.knn',
        elapsedMs,
      });
    if (distRows.length === 0) return [];
    const placeholders = distRows.map(() => '?').join(',');
    const sql = `
      SELECT mc.rowid AS rowid, mc.id AS chunk_id, mc.memory_id AS memory_id,
             mc.ord AS ord, mc.text AS text, mc.token_count AS token_count,
             mc.created_at AS created_at
      FROM memory_chunks mc
      JOIN memories m ON m.id = mc.memory_id
      WHERE mc.rowid IN (${placeholders})
      AND ${ACTIVE_MEMORY}
      ${scope.sql}
    `;
    const rowids = distRows.map((r) => r.rowid);
    const params: unknown[] = [...rowids, ...scope.params];
    const chunkRows = this.connection.db
      .prepare(sql)
      .all(...params) as FtsRow[];
    const byRowid = new Map(chunkRows.map((r) => [r.rowid, r]));
    const out: Array<FtsRow & { distance: number }> = [];
    for (const v of distRows) {
      const row = byRowid.get(v.rowid);
      if (row) out.push({ ...row, distance: v.distance });
    }
    return out;
  }

  /**
   * Reciprocal Rank Fusion over BM25 and vector result lists.
   * Pure function: no side-effects, no logger calls.
   *
   * @param opts.k - Ranking smoothing constant (default 25). Lower values
   *   preserve more differentiation between top and bottom ranks.
   * @param opts.weights - Per-source weights summing to 1.0 (default 0.5/0.5).
   *   `searchRich` computes these from query token count before calling.
   */
  private rrfFuse(
    bm25: readonly FtsRow[],
    vec: readonly (FtsRow & { distance: number })[],
    limit: number,
    opts: { k?: number; weights?: { bm25: number; vec: number } } = {},
  ): Array<{
    row: FtsRow;
    score: number;
    bm25Rank: number | null;
    vecRank: number | null;
  }> {
    const k = opts.k ?? RRF_K_DEFAULT;
    const w = opts.weights ?? { bm25: 0.5, vec: 0.5 };

    const acc = new Map<
      number,
      {
        row: FtsRow;
        score: number;
        bm25Rank: number | null;
        vecRank: number | null;
      }
    >();
    bm25.forEach((row, idx) => {
      const rank = idx + 1;
      acc.set(row.rowid, {
        row,
        score: w.bm25 / (k + rank),
        bm25Rank: rank,
        vecRank: null,
      });
    });
    vec.forEach((row, idx) => {
      const rank = idx + 1;
      const existing = acc.get(row.rowid);
      if (existing) {
        existing.score += w.vec / (k + rank);
        existing.vecRank = rank;
      } else {
        acc.set(row.rowid, {
          row,
          score: w.vec / (k + rank),
          bm25Rank: null,
          vecRank: rank,
        });
      }
    });
    return Array.from(acc.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  private lookupMemory(id: string, partition: MemoryPartition) {
    return this.store.getById(memoryId(id), partition);
  }

  /**
   * Progressive disclosure search: returns compact rows (NO `content`) so
   * caller can stage a follow-up `mem:getObservations` for the ids it wants
   * to materialize. When `filter.query` is empty, BM25/vec are skipped and
   * the result is a pure-filter listing ordered by salience.
   */
  async searchIndex(
    filter: MemSearchIndexFilter,
    partition?: MemoryPartition,
    principal: CacheKeyPrincipal = ORDINARY_PRINCIPAL,
  ): Promise<MemSearchIndexResponse> {
    // `partition` (bot access only) replaces `filter.workspaceRoot`; absent,
    // the listing is the ordinary unowned one (`''` and omitted = every root).
    const scope = partition ?? ordinaryPartition(filter.workspaceRoot);
    const cacheKey =
      (inferenceScope(scope, filter.workspaceRoot) === scope ? '' : 'local:') +
      this.makeIndexCacheKey(principal, scope, filter);
    const deadlineMs = performance.now() + 5000;
    return this.indexFlight.run(cacheKey, () =>
      this.searchIndexTracked(filter, scope, cacheKey, deadlineMs),
    );
  }

  private async searchIndexTracked(
    filter: MemSearchIndexFilter,
    partition: MemoryPartition,
    cacheKey: string,
    deadlineMs: number,
  ): Promise<MemSearchIndexResponse> {
    return this.tracer.startSpan(
      'memory.searchIndex',
      { op: 'db.query', topK: filter.topK ?? 20 },
      () => this.searchIndexInner(filter, partition, cacheKey, deadlineMs),
    );
  }

  private async searchIndexInner(
    filter: MemSearchIndexFilter,
    partition: MemoryPartition,
    cacheKey: string,
    deadlineMs: number,
  ): Promise<MemSearchIndexResponse> {
    const trimmedQuery = (filter.query ?? '').trim();
    const cached = this.indexCache.get(cacheKey);
    if (cached) return cached;

    const limit = Math.max(1, Math.min(100, filter.topK ?? 20));
    const vecLoaded = this.connection.vecExtensionLoaded;

    let response: MemSearchIndexResponse;
    // Not cached when the vector branch failed (partial rows are kept; see
    // searchRichInner).
    let degraded = false;

    if (trimmedQuery.length === 0) {
      const rows = this.listIndexRowsByFilter(filter, partition, limit);
      response = { rows, bm25Only: true };
    } else {
      const bm25Rows = this.bm25SearchByMemory(
        trimmedQuery,
        limit * 4,
        partition,
      );
      const vecRows: Array<{
        rowid: number;
        memory_id: string;
        distance: number;
      }> = [];
      let bm25Only = !vecLoaded;
      if (!bm25Only) {
        try {
          const remaining = remainingMs(deadlineMs);
          if (remaining <= 250)
            throw new BudgetExceededError('vector search', remaining);
          const result = await withinBudget(
            this.vecSearch(
              trimmedQuery,
              Math.min(100, limit * 2),
              partition,
              deadlineMs,
              inferenceScope(partition, filter.workspaceRoot),
            ),
            remaining - 200,
            'vector search',
          );
          degraded = result.degraded || result.partial;
          const seen = new Set<string>();
          for (const row of result.rows) {
            if (!seen.has(row.memory_id)) {
              seen.add(row.memory_id);
              vecRows.push(row);
            }
          }
        } catch (err) {
          this.logger.warn(
            '[memory-curator] mem:searchIndex vec search failed; bm25-only',
            { error: err instanceof Error ? err.message : String(err) },
          );
          bm25Only = true;
          degraded = true;
        }
      }
      const fused = this.rrfFuseByMemory(bm25Rows, vecRows, limit * 4);
      const ids = fused.map((e) => e.memoryId);
      const memoryRows = this.fetchCompactRowsByIds(ids, filter, partition);
      const byId = new Map(memoryRows.map((r) => [r.id, r]));
      const ranked: MemoryIndexRowOut[] = [];
      for (const entry of fused) {
        const row = byId.get(entry.memoryId);
        if (!row) continue;
        ranked.push({
          id: row.id,
          subject: row.subject,
          type: row.type ?? 'discovery',
          concepts: parseStringArrayJson(row.concepts_json),
          files: parseStringArrayJson(row.files_json),
          capturedAt: row.created_at,
          score: entry.score,
          workspaceRoot: row.workspace_root,
        });
        if (ranked.length >= limit) break;
      }
      response = { rows: ranked, bm25Only };
    }

    if (!degraded) this.indexCache.set(cacheKey, response);
    return response;
  }

  /**
   * Timeline: `[...before.reverse(), anchor, ...after]` with
   * `anchorIndex = before.length`. Workspace-top → empty before;
   * workspace-bottom → empty after; anchor missing or quarantined → empty
   * rows. Quarantined neighbours are skipped.
   */
  timeline(
    req: MemTimelineRequest,
    partition?: MemoryPartition,
  ): MemTimelineResponse {
    const beforeLimit = Math.max(0, Math.min(50, req.before ?? 5));
    const afterLimit = Math.max(0, Math.min(50, req.after ?? 5));
    const db = this.connection.db;

    // `partition` (bot access only) bounds both the anchor and its
    // neighbours; absent, the anchor is any unowned memory and the
    // neighbours share the request root (or the anchor's root).
    const anchorScope = partitionPredicate(
      partition ?? ordinaryPartition(undefined),
      'id',
      '',
    );
    const anchorRow = db
      .prepare(
        `SELECT id, workspace_root, subject, type, concepts_json, files_json, created_at
         FROM memories WHERE id = ? AND ${anchorScope.sql}
         AND ${ACTIVE_MEMORY_UNALIASED}`,
      )
      .get(req.anchorId, ...anchorScope.params) as MemoryRowCompact | undefined;
    if (!anchorRow) return { rows: [], anchorIndex: 0 };

    const neighbourScope = partitionPredicate(
      partition ??
        ordinaryPartition(req.workspaceRoot ?? anchorRow.workspace_root),
      'exact',
      '',
    );
    const wsFilter = `${neighbourScope.sql} AND ${ACTIVE_MEMORY_UNALIASED}`;

    const beforeRows = db
      .prepare(
        `SELECT id, workspace_root, subject, type, concepts_json, files_json, created_at
         FROM memories WHERE ${wsFilter} AND created_at < ?
         ORDER BY created_at DESC LIMIT ?`,
      )
      .all(
        ...neighbourScope.params,
        anchorRow.created_at,
        beforeLimit,
      ) as MemoryRowCompact[];

    const afterRows = db
      .prepare(
        `SELECT id, workspace_root, subject, type, concepts_json, files_json, created_at
         FROM memories WHERE ${wsFilter} AND created_at > ?
         ORDER BY created_at ASC LIMIT ?`,
      )
      .all(
        ...neighbourScope.params,
        anchorRow.created_at,
        afterLimit,
      ) as MemoryRowCompact[];

    const rows: MemoryIndexRowOut[] = [];
    for (const r of beforeRows.slice().reverse()) {
      rows.push(this.compactRowToOut(r, 0));
    }
    rows.push(this.compactRowToOut(anchorRow, 1));
    for (const r of afterRows) rows.push(this.compactRowToOut(r, 0));
    return { rows, anchorIndex: beforeRows.length };
  }

  /**
   * Fetch full 5-field summaries for the requested ids plus the read-only
   * observation queue rows grouped by session. Does NOT mark observation
   * rows processed. Quarantined ids are omitted.
   */
  getObservations(
    req: MemGetObservationsRequest,
    partition?: MemoryPartition,
    queueScope: QueueScope = ORDINARY_QUEUE_SCOPE,
  ): MemGetObservationsResponse {
    const ids = req.ids.slice(0, 200);
    if (ids.length === 0) return { memories: [], observationsBySession: {} };

    const placeholders = ids.map(() => '?').join(',');
    const scope = partitionPredicate(
      partition ?? ordinaryPartition(undefined),
      'id',
      '',
    );
    const db = this.connection.db;
    const rows = db
      .prepare(
        `SELECT id, session_id, workspace_root, subject, content, type,
                request, investigated, learned, completed, next_steps,
                concepts_json, files_json, created_at
         FROM memories WHERE id IN (${placeholders})
         AND ${scope.sql}
         AND ${ACTIVE_MEMORY_UNALIASED}`,
      )
      .all(...ids, ...scope.params) as MemoryRowFull[];

    const memories: MemMemoryFullOut[] = rows.map((r) => ({
      id: r.id,
      subject: r.subject,
      content: r.content,
      type: r.type ?? 'discovery',
      request: r.request,
      investigated: r.investigated,
      learned: r.learned,
      completed: r.completed,
      nextSteps: r.next_steps,
      concepts: parseStringArrayJson(r.concepts_json),
      files: parseStringArrayJson(r.files_json),
      sessionId: r.session_id,
      workspaceRoot: r.workspace_root,
      capturedAt: r.created_at,
    }));

    const observationsBySession: Record<
      string,
      readonly MemObservationRowOut[]
    > = {};
    if (req.includeQueueRows !== false) {
      const seenSessions = new Set<string>();
      for (const r of rows) {
        if (!r.session_id || seenSessions.has(r.session_id)) continue;
        seenSessions.add(r.session_id);
        const queueRows = this.observationQueue.peekForSession(
          r.session_id,
          50,
          queueScope,
        );
        observationsBySession[r.session_id] = queueRows.map((q) => ({
          id: q.id,
          kind: q.kind,
          toolName: q.toolName ?? null,
          filePath: q.filePath ?? null,
          capturedAt: q.capturedAt,
        }));
      }
    }

    return { memories, observationsBySession };
  }

  private compactRowToOut(
    row: MemoryRowCompact,
    score: number,
  ): MemoryIndexRowOut {
    return {
      id: row.id,
      subject: row.subject,
      type: row.type ?? 'discovery',
      concepts: parseStringArrayJson(row.concepts_json),
      files: parseStringArrayJson(row.files_json),
      capturedAt: row.created_at,
      score,
      workspaceRoot: row.workspace_root,
    };
  }

  private buildFilterClause(
    filter: MemSearchIndexFilter,
    partition: MemoryPartition,
  ): {
    clause: string;
    params: unknown[];
  } {
    // Always present, so both the pure-filter listing and the final fetch of
    // ranked ids exclude quarantined memories and other partitions. The
    // partition replaces `filter.workspaceRoot` (searchIndex derives it).
    const scope = partitionPredicate(partition, 'search', 'm');
    const where: string[] = [ACTIVE_MEMORY, scope.sql];
    const params: unknown[] = [...scope.params];

    if (filter.type && filter.type.length > 0) {
      const validTypes = filter.type.filter((t) => MEMORY_TYPES.includes(t));
      if (validTypes.length > 0) {
        const ph = validTypes.map(() => '?').join(',');
        where.push(`m.type IN (${ph})`);
        params.push(...validTypes);
      }
    }

    if (filter.concepts && filter.concepts.length > 0) {
      for (const concept of filter.concepts) {
        if (typeof concept !== 'string' || concept.length === 0) continue;
        where.push(
          `EXISTS (SELECT 1 FROM json_each(m.concepts_json) WHERE json_each.value = ?)`,
        );
        params.push(concept);
      }
    }

    if (filter.files && filter.files.length > 0) {
      for (const file of filter.files) {
        if (typeof file !== 'string' || file.length === 0) continue;
        where.push(
          `EXISTS (SELECT 1 FROM json_each(m.files_json) WHERE json_each.value = ?)`,
        );
        params.push(file);
      }
    }

    if (filter.dateRange?.fromMs !== undefined) {
      where.push('m.created_at >= ?');
      params.push(filter.dateRange.fromMs);
    }
    if (filter.dateRange?.toMs !== undefined) {
      where.push('m.created_at <= ?');
      params.push(filter.dateRange.toMs);
    }

    return { clause: `WHERE ${where.join(' AND ')}`, params };
  }

  private listIndexRowsByFilter(
    filter: MemSearchIndexFilter,
    partition: MemoryPartition,
    limit: number,
  ): readonly MemoryIndexRowOut[] {
    const { clause, params } = this.buildFilterClause(filter, partition);
    const sql = `SELECT m.id, m.workspace_root, m.subject, m.type,
                        m.concepts_json, m.files_json, m.created_at
                 FROM memories m
                 ${clause}
                 ${salienceRankOrderBy('?')}
                 LIMIT ?`;
    try {
      const rows = this.connection.db
        .prepare(sql)
        .all(...params, Date.now(), limit) as MemoryRowCompact[];
      return rows.map((r) => this.compactRowToOut(r, 0));
    } catch (err) {
      // degradation-audit: reported - logged at warn here; mem:searchIndex
      // returns an empty result list.
      this.logger.warn('[memory-curator] mem:searchIndex pure-filter failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  }

  private fetchCompactRowsByIds(
    ids: readonly string[],
    filter: MemSearchIndexFilter,
    partition: MemoryPartition,
  ): readonly MemoryRowCompact[] {
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => '?').join(',');
    const { clause, params } = this.buildFilterClause(filter, partition);
    const sql = `SELECT m.id, m.workspace_root, m.subject, m.type,
                        m.concepts_json, m.files_json, m.created_at
                 FROM memories m
                 ${clause}
                 AND m.id IN (${placeholders})`;
    try {
      return this.connection.db
        .prepare(sql)
        .all(...params, ...ids) as MemoryRowCompact[];
    } catch (err) {
      // degradation-audit: reported - logged at warn here; the ranked ids get
      // no rows, so mem:searchIndex returns no hits for them.
      this.logger.warn('[memory-curator] mem:searchIndex fetch failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  }

  private bm25SearchByMemory(
    query: string,
    limit: number,
    partition: MemoryPartition,
  ): Array<{ memory_id: string; rank: number }> {
    // Quarantined memories are filtered here, before LIMIT, so they cannot
    // take BM25 slots and starve active matches out of the final fetch.
    //
    // bm25() is an FTS5 auxiliary function: it is only valid while the FTS
    // cursor is positioned on the matched row. Wrapped directly in MIN() under
    // GROUP BY, SQLite evaluates it from the group-by sorter and raises
    // "unable to use function bm25 in the requested context" on any match.
    // The MATERIALIZED CTE scores each chunk during the FTS scan (it is never
    // flattened into the aggregate) and the outer query groups the scores.
    // The partition filter also runs here, before LIMIT, so rows of other
    // partitions never take a slot; the FTS table is the partition's own.
    const scope = searchScopeClause(partition);
    const fts = FTS_TABLE_BY_PARTITION_KIND[partition.kind];
    const sql = `
      WITH chunk_hits AS MATERIALIZED (
        SELECT mc.memory_id AS memory_id, bm25(${fts}) AS score
        FROM ${fts} fts
        JOIN memory_chunks mc ON mc.rowid = fts.rowid
        JOIN memories m ON m.id = mc.memory_id
        WHERE ${fts} MATCH ?
        AND ${ACTIVE_MEMORY}
        ${scope.sql}
      )
      SELECT memory_id, MIN(score) AS rank
      FROM chunk_hits
      GROUP BY memory_id
      ORDER BY rank ASC
      LIMIT ?
    `;
    const plan = buildFtsQueryPlan(query);
    const run = (match: string): Array<{ memory_id: string; rank: number }> => {
      const params: unknown[] = [match, ...scope.params, limit];
      const startedAt = performance.now();
      const rows = this.connection.db.prepare(sql).all(...params) as Array<{
        memory_id: string;
        rank: number;
      }>;
      const elapsedMs = Math.round(performance.now() - startedAt);
      if (elapsedMs > 200)
        this.logger.warn('[memory-curator] slow query', {
          statement: 'memory_chunks_fts.byMemory',
          elapsedMs,
        });
      return rows;
    };
    try {
      return executeFtsQueryPlan(plan, limit, run, (row) => row.memory_id);
    } catch (err) {
      // degradation-audit: reported - logged at warn here; mem:searchIndex
      // gets no BM25 hits and fuses the vector results alone.
      this.logger.warn('[memory-curator] mem:searchIndex bm25 failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  }

  private rrfFuseByMemory(
    bm25: ReadonlyArray<{ memory_id: string; rank: number }>,
    vec: ReadonlyArray<{ memory_id: string; distance: number }>,
    limit: number,
  ): Array<{ memoryId: string; score: number }> {
    const k = RRF_SEARCH_K;
    const acc = new Map<string, number>();
    bm25.forEach((row, idx) => {
      const rank = idx + 1;
      acc.set(row.memory_id, (acc.get(row.memory_id) ?? 0) + 0.5 / (k + rank));
    });
    vec.forEach((row, idx) => {
      const rank = idx + 1;
      acc.set(row.memory_id, (acc.get(row.memory_id) ?? 0) + 0.5 / (k + rank));
    });
    return Array.from(acc.entries())
      .map(([memoryId, score]) => ({ memoryId, score }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }
}
