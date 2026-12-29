/**
 * IEmbedder — shared contract for text-to-vector embedding providers.
 *
 * Implemented by the memory curator's transformers.js worker proxy for
 * memory_chunks_vec. The shared persistence contract keeps its embedding
 * storage interface close to the SQLite schema.
 *
 * The interface is intentionally minimal: implementations may pre-load models,
 * batch internally, or run in worker threads — all callers see is "given N
 * strings, give me N Float32Arrays of length `dim`".
 */
export interface IEmbedder {
  /** Embedding dimension — MUST equal the FLOAT[N] in vec0 tables (e.g. 384). */
  readonly dim: number;
  /** Stable model identifier (e.g. 'Xenova/bge-small-en-v1.5'). */
  readonly modelId: string;
  /**
   * Embed N strings into N Float32Array vectors of length `dim`.
   * Order of the returned array matches input order. Empty input is allowed
   * and returns an empty array. Numeric deadlines remain supported by the host bridge.
   */
  embed(
    texts: readonly string[],
    call?: Call | number,
  ): Promise<Float32Array[]>;
  /** Release any underlying resources (worker threads, native handles). */
  dispose(): Promise<void>;
  /**
   * Optional pre-warm hook. Implementations that download / JIT-compile a
   * model on first use can expose this so callers (e.g. EmbedderStatusService)
   * can trigger and observe the load explicitly. Implementations without
   * a meaningful warmup may omit this method.
   */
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

export function isReranker(value: unknown): value is IReranker {
  return (
    typeof value === 'object' &&
    value !== null &&
    'rerank' in value &&
    typeof value.rerank === 'function' &&
    (!('canRerank' in value) || value.canRerank !== false)
  );
}
