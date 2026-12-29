/**
 * The knowledge vector index over sqlite-vec: the pipeline's sink and the
 * search service's KNN.
 *
 * The two directions fail differently on purpose. `write` throws, so a source
 * is never reported as stored without its vectors. `candidates` answers
 * `available: false`, so retrieval stays lexical and host injection withholds.
 */
import {
  VectorIndexReader,
  VectorIndexSchemaService,
  type VectorIndexHandle,
} from '@ptah-extension/persistence-sqlite';
import type { KnowledgeVectorSink } from '../pipeline/knowledge-pipeline';
import type {
  KnowledgeVectorCandidate,
  KnowledgeVectorSearch,
  SearchLogger,
} from '../retrieval/knowledge-search.service';
import type { KnowledgeDbProvider } from '../store/knowledge.store';
import {
  KnowledgeEmbedderUnavailableError,
  type LocalKnowledgeEmbedderAdapter,
} from './local-embedder.adapter';

/** The vector index cannot be written on this host or database. */
export class KnowledgeVectorIndexUnavailableError extends Error {
  constructor() {
    super('The knowledge vector index is not available');
    this.name = 'KnowledgeVectorIndexUnavailableError';
  }
}

type CandidateResult = Awaited<ReturnType<KnowledgeVectorSearch['candidates']>>;

const UNAVAILABLE: CandidateResult = {
  candidates: [],
  degraded: false,
  localFallback: false,
  available: false,
};

/** Out of time, which is not the same fact as "no index". */
const EXPIRED: CandidateResult = {
  candidates: [],
  degraded: true,
  localFallback: false,
  available: true,
};

const MAX_NEIGHBOURS = 100;

export class KnowledgeVectorStoreAdapter
  implements KnowledgeVectorSink, KnowledgeVectorSearch
{
  private readonly warned = new Set<string>();

  constructor(
    private readonly connection: KnowledgeDbProvider,
    private readonly embedder: LocalKnowledgeEmbedderAdapter,
    private readonly logger: SearchLogger,
  ) {}

  async write(
    rows: readonly { readonly rowid: number; readonly vector: Float32Array }[],
  ): Promise<void> {
    if (rows.length === 0) return;
    const space = this.embedder.space;
    const index = new VectorIndexSchemaService(this.connection.db, 'knowledge');
    // `ensure` takes a write lock with a short busy timeout, so it runs only
    // while the table does not exist yet, not once per batch.
    const existing = index.lookup(space, 'knowledge');
    const route =
      (existing && index.resolve(existing)) ?? index.ensure(space, 'knowledge');
    if (!route) throw new KnowledgeVectorIndexUnavailableError();

    const written = index.withResolved(route, (handle) => {
      const remove = this.connection.db.prepare(
        `DELETE FROM ${handle.table} WHERE rowid = ?`,
      );
      const insert = this.connection.db.prepare(
        `INSERT INTO ${handle.table}(rowid, embedding) VALUES (?, ?)`,
      );
      const exists = this.connection.db.prepare(
        'SELECT 1 FROM knowledge_chunk WHERE rowid = ?',
      );
      for (const { rowid, vector } of rows) {
        // The chunk can be deleted while its embedding is in flight. Its
        // delete trigger has already run, so a vector written now would be an
        // orphan that a later chunk reusing the rowid would inherit.
        if (!exists.get(rowid)) continue;
        // vec0 has no upsert, and it accepts an integer key only as a BigInt.
        remove.run(BigInt(rowid));
        insert.run(BigInt(rowid), toBlob(vector));
      }
      return true;
    });
    if (!written) throw new KnowledgeVectorIndexUnavailableError();
  }

  async candidates(
    input: Parameters<KnowledgeVectorSearch['candidates']>[0],
  ): Promise<CandidateResult> {
    try {
      const index = new VectorIndexReader(this.connection.db, 'knowledge');
      const route = index.lookup(this.embedder.space, 'knowledge');
      // Nothing was embedded yet: the first commit creates the index.
      if (!route) return this.unavailable('index-not-built');
      if (!index.resolve(route)) return this.unavailable('index-unavailable');

      const vector = await this.embedder.embedQuery(
        input.query,
        input.deadlineMs,
      );
      // The caller stopped waiting, and the KNN below blocks the thread.
      if (expired(input.deadlineMs)) return EXPIRED;

      const candidates = index.withResolved(route, (handle) =>
        this.nearest(handle, vector, input),
      );
      return candidates
        ? { candidates, degraded: false, localFallback: false, available: true }
        : this.unavailable('index-unavailable');
    } catch (error: unknown) {
      // degradation-audit: reported - logged once per cause; the search service
      // answers lexically and host injection withholds un-reranked results.
      if (expired(input.deadlineMs)) {
        // A cold worker (spawn plus model load) misses a 1.5 s injection
        // budget. That is a timeout, not a fault, but it must be visible, or a
        // real embedder failure after the deadline reads as slowness forever.
        this.warnOnce('deadline-exceeded', error);
        return EXPIRED;
      }
      return this.unavailable(
        error instanceof KnowledgeEmbedderUnavailableError
          ? 'embedder-unavailable'
          : 'index-failed',
        error,
      );
    }
  }

  /**
   * The base and the caller's release predicate are INSIDE the KNN. Filtering
   * afterwards would let a neighbouring base, or a passage the decision state
   * withholds, use up the slots.
   */
  private nearest(
    handle: VectorIndexHandle,
    vector: Float32Array,
    input: Parameters<KnowledgeVectorSearch['candidates']>[0],
  ): readonly KnowledgeVectorCandidate[] {
    const rows = this.connection.db
      .prepare(
        `SELECT rowid, distance FROM ${handle.table}
         WHERE embedding MATCH ? AND k = ? AND rowid IN (
           SELECT kc.rowid FROM knowledge_chunk kc
           WHERE kc.base_id = ? AND kc.is_searchable = 1
           ${input.eligible ? `AND ${input.eligible.sql}` : ''})
         ORDER BY distance`,
      )
      .all(
        toBlob(vector),
        Math.max(1, Math.min(input.limit, MAX_NEIGHBOURS)),
        input.baseId,
        ...(input.eligible?.params ?? []),
      ) as KnowledgeVectorCandidate[];
    return rows.map(({ rowid, distance }) => ({
      rowid,
      distance: cosineDistance(distance),
    }));
  }

  /** Warns once per cause: this runs on every search. No query text is logged. */
  private unavailable(cause: string, error?: unknown): CandidateResult {
    this.warnOnce(cause, error);
    return UNAVAILABLE;
  }

  private warnOnce(cause: string, error?: unknown): void {
    if (this.warned.has(cause)) return;
    this.warned.add(cause);
    this.logger.warn('[knowledge] Vector search unavailable', {
      cause,
      ...(error instanceof Error ? { error: error.name } : {}),
    });
  }
}

/**
 * vec0 tables here use the default metric, which is L2 (not squared). For unit
 * vectors `|a - b|^2 = 2 - 2cos`, so cosine distance is half the square.
 */
function cosineDistance(l2: number): number {
  return (l2 * l2) / 2;
}

function toBlob(vector: Float32Array): Buffer {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
}

/** `deadlineMs` is an absolute `performance.now()` time, as in the ranker. */
function expired(deadlineMs: number | undefined): boolean {
  return deadlineMs !== undefined && performance.now() >= deadlineMs;
}
