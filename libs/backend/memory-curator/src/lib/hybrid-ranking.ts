/**
 * The hybrid ranking pipeline, extracted so one implementation serves session
 * memory and knowledge (TASK_2026_2577_b7a3, decision D15, batch B2).
 *
 * D15 keeps knowledge in its own tables, and its only real cost was the risk of
 * duplicating this pipeline. Nothing here is duplicated: the table names are
 * parameterized through a closed spec, exactly as
 * `FTS_TABLE_BY_PARTITION_KIND` already parameterizes the full-text table.
 *
 * D16-EXTRACTION binds this module: the extraction must be BEHAVIOR-NEUTRAL for
 * session memory. Every function keeps the memory defaults it was extracted
 * with, so a memory caller passing today's values produces byte-identical SQL,
 * identical ranking order and identical scores. Two gates prove it rather than
 * assert it: the shipped memory search specs pass with zero edits, and
 * `hybrid-ranking.order.spec.ts` compares ordered results and SQL text.
 */
import type { CuratorLogger } from './sqlite-reader-deps.types';
import { buildFtsQueryPlan, executeFtsQueryPlan } from './fts-query.util';
import { rerankFused } from './memory-rerank';
import type { IReranker } from '@ptah-extension/persistence-sqlite';
import { MIN_SOURCE_WEIGHT, RRF_SEARCH_K } from '@ptah-extension/memory-contracts';
import {
  BudgetExceededError,
  remainingMs,
  withinBudget,
} from './search-deadline';
import type { VectorCandidate } from './scoped-vector-search';

/**
 * Smoothing constant of the RRF score. Lower keeps more rank separation.
 * Taken from memory-contracts, which prompt-injection consumers also read to
 * derive their score floor, so the two cannot drift apart.
 */
export const RRF_K_DEFAULT = RRF_SEARCH_K;

/** Shared empty map, so a skipped rerank allocates nothing. */
const EMPTY_SCORES: ReadonlyMap<number, number> = new Map();

/**
  * Any row this pipeline can rank. `rowid` is the fusion key, and `text` is what
  * the cross-encoder reranks, so both stores must supply them.
  */
export interface RankableRow {
  readonly rowid: number;
  readonly text: string;
}

/** The two table names one hybrid search reads. */
export interface HybridTableSpec {
  /** The table holding the chunk rows, joined to the full-text index by rowid. */
  readonly chunkTable: string;
  /** The FTS5 table that owns this store's BM25 corpus statistics. */
  readonly ftsTable: string;
}

/**
 * Hybrid tables per memory partition kind, a closed map.
 *
 * Owned chunk text lives only in `memory_chunks_owned_fts`, so an owned search
 * never scores against the unowned BM25 statistics, or the reverse. A
 * `workspace` partition reads unowned rows and shares the unowned table.
 * Knowledge has its own entry for the same reason: a shared corpus would shift
 * memory ranking the moment a base is populated, which U5 forbids.
 */
export const HYBRID_TABLES = Object.freeze({
  unowned: Object.freeze({
    chunkTable: 'memory_chunks',
    ftsTable: 'memory_chunks_fts',
  }),
  workspace: Object.freeze({
    chunkTable: 'memory_chunks',
    ftsTable: 'memory_chunks_fts',
  }),
  owned: Object.freeze({
    chunkTable: 'memory_chunks',
    ftsTable: 'memory_chunks_owned_fts',
  }),
  knowledge: Object.freeze({
    chunkTable: 'knowledge_chunk',
    ftsTable: 'knowledge_chunk_fts',
  }),
}) satisfies Readonly<Record<string, HybridTableSpec>>;

/**
 * Per-source weights from the query's token count.
 *
 * A short query carries little lexical signal to dilute, so BM25 leads; a
 * longer one is better served by the embedding. The thresholds are the shipped
 * ones and must not drift: they decide live memory ranking.
 */
export function computeHybridWeights(tokenCount: number): {
  bm25: number;
  vec: number;
} {
  // MIN_SOURCE_WEIGHT doubles as the long-query bm25 weight: it is the smallest
  // weight either channel ever receives; see its doc comment.
  const bm25 = tokenCount < 4 ? 0.6 : MIN_SOURCE_WEIGHT;
  return { bm25, vec: 1 - bm25 };
}

/** Counts the whitespace-separated tokens of an already trimmed query. */
export function countQueryTokens(trimmedQuery: string): number {
  return trimmedQuery.split(/\s+/).filter((t) => t.length > 0).length;
}

export interface FusedEntry<TRow extends RankableRow> {
  row: TRow;
  score: number;
  bm25Rank: number | null;
  vecRank: number | null;
}

/**
 * Reciprocal Rank Fusion over a BM25 list and a vector list.
 * Pure: no side effects and no logging.
 *
 * @param opts.k Ranking smoothing constant, default {@link RRF_K_DEFAULT}.
 * @param opts.weights Per-source weights summing to 1, default 0.5/0.5. A
 *   caller computes them from the query token count first.
 */
export function rrfFuseRows<TRow extends RankableRow>(
  bm25: readonly TRow[],
  vec: readonly TRow[],
  limit: number,
  opts: { k?: number; weights?: { bm25: number; vec: number } } = {},
): FusedEntry<TRow>[] {
  const k = opts.k ?? RRF_K_DEFAULT;
  const w = opts.weights ?? { bm25: 0.5, vec: 0.5 };

  const acc = new Map<number, FusedEntry<TRow>>();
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

/**
 * Runs one BM25 query through the shared FTS plan, with the slow-query warning
 * and the warn-and-continue fallback both searches rely on.
 *
 * A BM25 failure is not a search failure: the caller fuses the vector hits
 * alone. The fallback therefore logs and returns an empty list.
 */
export function runFtsQueryPlan<TRow extends RankableRow>(
  query: string,
  limit: number,
  logger: Pick<CuratorLogger, 'warn'>,
  statementLabel: string,
  run: (match: string) => TRow[],
): TRow[] {
  const plan = buildFtsQueryPlan(query);
  const timed = (match: string): TRow[] => {
    const startedAt = performance.now();
    const rows = run(match);
    const elapsedMs = Math.round(performance.now() - startedAt);
    if (elapsedMs > 200)
      logger.warn('[memory-curator] slow query', {
        statement: statementLabel,
        elapsedMs,
      });
    return rows;
  };
  try {
    return executeFtsQueryPlan(plan, limit, timed, (row) => row.rowid);
  } catch (err) {
    // degradation-audit: reported - logged at warn here; the search gets no
    // BM25 hits and fuses the vector results alone.
    logger.warn('[memory-curator] BM25 search failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

/**
 * Joins KNN candidates to their hydrated rows, keeping the distance order.
 *
 * The candidate order is the ranking, so it must survive hydration: a hydrated
 * row that the scope predicate filtered out is dropped, never reordered.
 */
export function hydrateVectorRows<TRow extends RankableRow>(
  candidates: readonly VectorCandidate[],
  hydrated: readonly TRow[],
): Array<TRow & { distance: number }> {
  const byRowid = new Map(hydrated.map((row) => [row.rowid, row]));
  const out: Array<TRow & { distance: number }> = [];
  for (const candidate of candidates) {
    const row = byRowid.get(candidate.rowid);
    if (row) out.push({ ...row, distance: candidate.distance });
  }
  return out;
}

/** What a store's vector search returns, with its quality flags. */
export interface VectorSearchOutcome<TRow extends RankableRow> {
  readonly rows: Array<TRow & { distance: number }>;
  readonly localFallback: boolean;
  readonly partial: boolean;
  readonly degraded: boolean;
}

export interface HybridRankingInput<TRow extends RankableRow> {
  /** The trimmed query. */
  readonly query: string;
  /** The caller's final hit budget. */
  readonly limit: number;
  /** BM25 hits, already fetched. */
  readonly bm25Rows: readonly TRow[];
  /** `false` when sqlite-vec is unavailable, which forces a BM25-only answer. */
  readonly vectorAvailable: boolean;
  /** Runs the store's own KNN. Only called when a vector answer is possible. */
  readonly vectorSearch: () => Promise<VectorSearchOutcome<TRow>>;
  /**
   * Resolves the reranker for this request. `localFallback` is true when the
   * vector answer came from the local embedder after a remote degradation, so
   * the caller may prefer the in-process reranker.
   */
  readonly reranker: (localFallback: boolean) => IReranker | null;
  readonly logger: CuratorLogger;
  readonly deadlineMs: number | undefined;
}

/**
 * What the optional cross-encoder pass actually did.
 *
 * `skipped` covers every reason the pass was never attempted: no reranker, a
 * head shorter than the `fused.length >= 5` gate, or an already degraded
 * answer. It is deliberately not merged with `partial`, so a caller can tell
 * "there was nothing to rerank" from "the model was asked and under-delivered".
 */
export type RerankStatus = 'reranked' | 'skipped' | 'partial' | 'failed';

export interface HybridRankingResult<TRow extends RankableRow> {
  readonly fused: FusedEntry<TRow>[];
  /** The answer used BM25 alone. */
  readonly bm25Only: boolean;
  /** A failed or timed-out embed or rerank. Answer, but never cache. */
  readonly degraded: boolean;
  /** Dirty coverage or a skipped rerank. Answer, but never cache as full. */
  readonly partial: boolean;
  /** Whether the cross-encoder really scored the head. */
  readonly rerankStatus: RerankStatus;
  /**
   * The cross-encoder's score per `rowid`, non-empty only when
   * `rerankStatus` is `reranked`. See {@link RerankResult.scores}.
   *
   * Session memory ignores both of these fields: they are added for a caller
   * that needs an ABSOLUTE relevance signal, which RRF cannot give because it
   * scores rank position. Nothing on the memory path reads them, so memory
   * ranking, order and scores are unchanged (D16-EXTRACTION).
   */
  readonly rerankScores: ReadonlyMap<number, number>;
}

/**
 * The shared ranking flow: BM25, deadline-bounded vector search, RRF fusion and
 * an optional rerank.
 *
 * The caller keeps everything that is store-specific: its cache, its scope
 * predicates, its candidate budgets and its row hydration. The quality flags
 * come back so the caller can apply its own cache-skip rules.
 *
 * The `remaining <= 250` pre-check, the `remaining - 200` budget, the
 * `fused.length >= 5` rerank gate and the exact flag arithmetic are the shipped
 * values. Changing any of them changes live memory search.
 */
export async function runHybridRanking<TRow extends RankableRow>(
  input: HybridRankingInput<TRow>,
): Promise<HybridRankingResult<TRow>> {
  const { query, limit, bm25Rows, logger, deadlineMs } = input;
  let vecRows: Array<TRow & { distance: number }> = [];
  let bm25Only = !input.vectorAvailable;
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
      const result = await withinBudget(
        input.vectorSearch(),
        remaining - 200,
        'vector search',
      );
      vecRows = result.rows;
      localFallback = result.localFallback;
      degraded = result.degraded && !localFallback;
      partial = result.partial || localFallback;
    } catch (err) {
      logger.warn('[memory-curator] vec search failed; falling back to BM25', {
        error: err instanceof Error ? err.message : String(err),
      });
      bm25Only = true;
      degraded = true;
    }
  }
  const weights = computeHybridWeights(countQueryTokens(query));
  let fused = rrfFuseRows(bm25Rows, vecRows, limit * 4, {
    k: RRF_K_DEFAULT,
    weights,
  });
  const reranker = input.reranker(localFallback);
  let rerankStatus: RerankStatus = 'skipped';
  let rerankScores: ReadonlyMap<number, number> = EMPTY_SCORES;
  if (!degraded && fused.length >= 5 && reranker !== null) {
    const reranked = await rerankFused(
      reranker,
      query,
      fused,
      limit,
      deadlineMs,
      logger,
    );
    fused = reranked.fused;
    rerankStatus = reranked.outcome;
    rerankScores = reranked.scores ?? EMPTY_SCORES;
    if (reranked.outcome === 'partial') partial = true;
    if (reranked.outcome === 'failed') degraded = true;
  }
  return {
    fused: fused.slice(0, limit),
    bm25Only,
    degraded,
    partial,
    rerankStatus,
    rerankScores,
  };
}
