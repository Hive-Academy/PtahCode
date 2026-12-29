/**
 * Optional cross-encoder pass over RRF-fused memory rows.
 *
 * Bounded by the request deadline when there is one: with too little time
 * left it is skipped, and when the search worker's host sheds it (its single
 * rerank slot is busy) the RRF order stands. Both are `partial`: answered,
 * not cached as full quality. Only a real reranker failure is `failed`.
 */
import type { IReranker } from '@ptah-extension/persistence-sqlite';
import { HostCallSkippedError } from './search-worker-host-embedder';
import {
  BudgetExceededError,
  remainingMs,
  withinBudget,
} from './search-deadline';
import type { CuratorLogger } from './sqlite-reader-deps.types';

const MAX_CANDIDATE_CHARS = 512;
/** Least time left (ms) for which a deadline-bound search still reranks. */
const RERANK_MIN_BUDGET_MS = 1_000;

export type RerankOutcome = 'reranked' | 'partial' | 'failed';

interface RerankEntry {
  readonly row: { readonly rowid: number; readonly text: string };
}

export interface RerankResult<E> {
  readonly fused: E[];
  readonly outcome: RerankOutcome;
  /**
   * The cross-encoder's own score per `rowid`, which is an ABSOLUTE relevance
   * signal rather than a positional one — the reason it is surfaced at all
   * (TASK_2026_2577_b7a3, the refusal decision).
   *
   * **Present ONLY when `outcome` is `reranked`, and absent otherwise.** A
   * skipped, shed, timed-out, partial or failed pass omits the property, so
   * "a score exists" and "the model really scored the whole head" are the same
   * statement, and a caller that thresholds on it can never read a missing
   * score as a low one.
   *
   * Optional rather than an empty map on purpose: every return this function
   * already made keeps its exact shape, so the shipped `memory-rerank.spec.ts`
   * assertions on those paths pass with zero edits. Nothing on the memory path
   * reads it either way, which is what keeps the surfacing behavior-neutral
   * under D16-EXTRACTION.
   */
  readonly scores?: ReadonlyMap<number, number>;
}

export async function rerankFused<E extends RerankEntry>(
  reranker: IReranker,
  query: string,
  fused: E[],
  limit: number,
  deadlineMs: number | undefined,
  logger: CuratorLogger,
): Promise<RerankResult<E>> {
  const remaining = remainingMs(deadlineMs);
  if (remaining <= RERANK_MIN_BUDGET_MS) {
    logger.debug(
      '[memory-curator] too little time left to rerank; using RRF order',
      { remainingMs: remaining },
    );
    return { fused, outcome: 'partial' };
  }
  try {
    const head = fused.slice(0, Math.min(limit * 2, 24));
    const rerankInput = head.map(({ row }) => ({
      id: String(row.rowid),
      text: row.text.slice(0, MAX_CANDIDATE_CHARS),
    }));
    const topK = Math.min(limit, head.length);
    const ranked = await withinBudget(
      reranker.rerank(query, rerankInput, topK, deadlineMs),
      remaining - 200,
      'rerank',
    );
    if (remainingMs(deadlineMs) <= 200)
      throw new BudgetExceededError('rerank', 0);
    const byId = new Map(head.map((e) => [String(e.row.rowid), e]));
    const reranked: E[] = [];
    const scores = new Map<number, number>();
    for (const { id, score } of ranked) {
      const entry = byId.get(id);
      if (!entry || !Number.isFinite(score))
        throw new Error('Invalid rerank result');
      byId.delete(id);
      reranked.push(entry);
      scores.set(entry.row.rowid, score);
    }
    if (reranked.length !== topK)
      return { fused, outcome: 'partial' };
    // A degraded reranker answered, but its answer is not full quality, so it
    // yields no scores either: a caller thresholding on them must fail closed.
    const degraded = 'degraded' in reranker && reranker.degraded;
    const ordered = reranked.concat(fused.slice(head.length)).slice(0, limit);
    if (degraded) return { fused: ordered, outcome: 'partial' };
    return { fused: ordered, outcome: 'reranked', scores };
  } catch (err: unknown) {
    if (err instanceof BudgetExceededError) {
      logger.debug('[memory-curator] rerank missed deadline; using RRF order');
      return { fused, outcome: 'partial' };
    }
    if (err instanceof HostCallSkippedError) {
      // Load shedding of an optional pass, not a failure: the host runs one
      // rerank at a time, and this answer is not cached.
      logger.debug('[memory-curator] host reranker busy; using RRF order');
      return { fused, outcome: 'partial' };
    }
    logger.warn('[memory-curator] reranker failed; using RRF order', {
      error: err instanceof Error ? err.message : String(err),
    });
    return { fused, outcome: 'failed' };
  }
}
