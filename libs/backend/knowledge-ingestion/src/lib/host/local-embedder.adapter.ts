/**
 * The host's local embedding model behind the knowledge ports.
 *
 * U8 forbids sending source text or queries to a hosted provider. The host
 * names the source it means, and this adapter refuses any source whose space
 * is not `local`, so a wrong binding fails instead of leaking text.
 */
import {
  isReranker,
  type Call,
  type IReranker,
  type Space,
} from '@ptah-extension/persistence-sqlite';
import type { LocalKnowledgeEmbedder } from '../pipeline/knowledge-pipeline';
import type { KnowledgeSearchDeps } from '../retrieval/knowledge-search.service';

/** What knowledge needs from the host's local model. */
export interface LocalEmbeddingSource {
  readonly space: Space;
  /** `false` when this host cannot run the model at all. */
  readonly available?: boolean;
  embed(
    texts: readonly string[],
    call?: Call,
  ): Promise<readonly Float32Array[]>;
}

/**
 * The local model cannot embed. There is no fallback: a hosted provider is
 * never an alternative. The message is fixed, so it cannot carry source text.
 */
export class KnowledgeEmbedderUnavailableError extends Error {
  constructor(message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = 'KnowledgeEmbedderUnavailableError';
  }
}

/** Allowed drift of a squared norm from 1. */
const UNIT_NORM_TOLERANCE = 0.01;

export class LocalKnowledgeEmbedderAdapter implements LocalKnowledgeEmbedder {
  /** @param source Called per use, so building the adapter starts no worker. */
  constructor(private readonly source: () => LocalEmbeddingSource) {}

  get space(): Space {
    return this.localSource().space;
  }

  embed(texts: readonly string[]): Promise<readonly Float32Array[]> {
    return this.run(texts, { inputType: 'document' });
  }

  async embedQuery(
    query: string,
    deadlineMs: number | undefined,
  ): Promise<Float32Array> {
    const [vector] = await this.run([query], {
      inputType: 'query',
      ...(deadlineMs === undefined ? {} : { deadlineMs }),
    });
    return vector;
  }

  private async run(
    texts: readonly string[],
    call: Call,
  ): Promise<readonly Float32Array[]> {
    const source = this.localSource();
    if (source.available === false) {
      throw new KnowledgeEmbedderUnavailableError(
        'The local knowledge embedder is not available on this host',
      );
    }
    let vectors: readonly Float32Array[];
    try {
      vectors = await source.embed(texts, call);
    } catch (error: unknown) {
      throw new KnowledgeEmbedderUnavailableError(
        'The local knowledge embedder failed',
        { cause: error },
      );
    }
    if (
      vectors.length !== texts.length ||
      !vectors.every((vector) => isUnitVector(vector, source.space.dim))
    ) {
      throw new KnowledgeEmbedderUnavailableError(
        'The local knowledge embedder returned invalid vectors',
      );
    }
    return vectors;
  }

  private localSource(): LocalEmbeddingSource {
    let source: LocalEmbeddingSource;
    try {
      source = this.source();
    } catch (error: unknown) {
      throw new KnowledgeEmbedderUnavailableError(
        'The local knowledge embedder could not be resolved',
        { cause: error },
      );
    }
    if (source.space.providerId !== 'local') {
      throw new KnowledgeEmbedderUnavailableError(
        'Knowledge refuses an embedder that is not local',
      );
    }
    return source;
  }
}

/**
 * The norm is checked because the vector index stores L2 distances, and their
 * conversion to cosine distance is only correct for unit vectors.
 */
function isUnitVector(vector: Float32Array, dim: number): boolean {
  if (vector.length !== dim) return false;
  let squared = 0;
  for (const value of vector) squared += value * value;
  // Also false for NaN, which every comparison rejects.
  return Math.abs(squared - 1) <= UNIT_NORM_TOLERANCE;
}

/**
 * The reranker lookup for the search service. `null` means retrieval reports
 * `not-reranked`, and host injection then withholds.
 */
export function localRerankerLookup(
  source: () => unknown,
): NonNullable<KnowledgeSearchDeps['reranker']> {
  return (): IReranker | null => {
    let candidate: unknown;
    try {
      candidate = source();
    } catch {
      // degradation-audit: optional-capability - no local model is bound; null
      // is the port's "no reranker" answer, which withholds injection.
      return null;
    }
    if (!isReranker(candidate)) return null;
    return 'available' in candidate && candidate.available === false
      ? null
      : onLogitScale(candidate);
  };
}

/**
 * The refusal threshold, `KNOWLEDGE_MIN_RERANK_SCORE`, is a raw cross-encoder
 * logit: it was calibrated on logits (`eval/rerank-score.mjs`). The local
 * worker answers `sigmoid(logit)`, a value between 0 and 1 that can never
 * reach the threshold, so with the raw worker score every question was refused.
 * The inverse sigmoid restores the logit exactly and keeps the order. The
 * threshold itself is not changed.
 */
function onLogitScale(reranker: IReranker): IReranker {
  const wrapped: IReranker = {
    rerank: async (query, candidates, topK, deadlineMs) =>
      (await reranker.rerank(query, candidates, topK, deadlineMs)).map(
        ({ id, score }) => ({ id, score: logitOf(score) }),
      ),
  };
  // Forwarded as it is read: the ranker turns a degraded reranker into a
  // partial pass with no scores, and a wrapper must not hide that.
  Object.defineProperty(wrapped, 'degraded', {
    enumerable: true,
    get: () => (reranker as { degraded?: unknown }).degraded,
  });
  return wrapped;
}

/** Inverse of the sigmoid. The clamp keeps a saturated 0 or 1 finite. */
export function logitOf(probability: number): number {
  const p = Math.min(Math.max(probability, 1e-12), 1 - 1e-12);
  return Math.log(p / (1 - p));
}
