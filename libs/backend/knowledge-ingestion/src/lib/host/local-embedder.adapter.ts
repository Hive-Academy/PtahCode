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
      : candidate;
  };
}
