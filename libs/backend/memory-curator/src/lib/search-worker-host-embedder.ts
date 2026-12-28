/**
 * Worker-side `IEmbedder` that forwards embed and rerank calls to the host
 * process, which owns the real embedder utility process.
 *
 * Every call is bounded by `callTimeoutMs`, a backstop at least as long as
 * the host's whole request budget: a host that never answers leaves no entry
 * behind, and the call rejects. The real per-request bound is the request
 * deadline, which the searches race these calls against (`withinBudget`), so
 * a query embed may wait behind another query's embed or rerank for as long
 * as its request allows. The searches degrade visibly: a failed embed marks
 * the response `bm25Only` (the hybrid search still returns its BM25 rows), a
 * failed rerank keeps the RRF order, and neither is cached as final.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type {
  Call,
  IEmbedder,
  IndexKind,
  Route,
} from '@ptah-extension/persistence-sqlite';
import type { MemoryPartition } from '@ptah-extension/memory-contracts';

import { remainingMs, wireBudgetMs } from './search-deadline';
import {
  queryScope,
  type QueryBinding,
  type SearchWorkerQuery,
  MAX_EMBED_TEXTS,
  MAX_RERANK_CANDIDATES,
  type SearchWorkerHostReply,
  type SearchWorkerOutbound,
} from './search-worker.protocol';

/** The host shed an optional call (its reranker is busy); the caller skips it. */
export class HostCallSkippedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HostCallSkippedError';
  }
}

type PendingCall = { binding?: QueryBinding; expires: number } & (
  | {
      readonly kind: 'embed';
      readonly count: number;
      readonly resolve: (vectors: Float32Array[]) => void;
      readonly reject: (error: Error) => void;
      readonly timer: ReturnType<typeof setTimeout>;
    }
  | {
      readonly kind: 'rerank';
      readonly resolve: (
        ranked: ReadonlyArray<{ id: string; score: number }>,
      ) => void;
      readonly reject: (error: Error) => void;
      readonly timer: ReturnType<typeof setTimeout>;
    }
);

export interface HostBridgeEmbedderOptions {
  readonly dim: number;
  readonly modelId: string;
  readonly canRerank: boolean;
  readonly post: (message: SearchWorkerOutbound) => void;
  readonly lookup?: (kind: IndexKind, root?: string | null) => Route | null;
  /** Backstop on a host call. Default 5 000 ms. */
  readonly callTimeoutMs?: number;
}

export class HostBridgeEmbedder implements IEmbedder {
  readonly dim: number;
  readonly modelId: string;
  /** Whether the host embedder can rerank; `MemorySearchService` skips reranking otherwise. */
  readonly canRerank: boolean;
  private readonly post: (message: SearchWorkerOutbound) => void;
  private readonly callTimeoutMs: number;
  private readonly calls = new Map<number, PendingCall>();
  private readonly context = new AsyncLocalStorage<QueryBinding>();
  private readonly lookup?: (
    kind: IndexKind,
    root?: string | null,
  ) => Route | null;
  private readonly partial = new WeakSet<QueryBinding>();
  get degraded() {
    const binding = this.context.getStore();
    return !!binding && this.partial.has(binding);
  }
  private nextId = 1;

  constructor(options: HostBridgeEmbedderOptions) {
    this.lookup = options.lookup;
    this.dim = options.dim;
    this.modelId = options.modelId;
    this.canRerank = options.canRerank;
    this.post = options.post;
    this.callTimeoutMs = options.callTimeoutMs ?? 5_000;
  }

  /** Number of host calls awaiting an answer. Diagnostic and test accessor. */
  get pendingCalls(): number {
    return this.calls.size;
  }

  withRequest<T>(request: SearchWorkerQuery, work: () => T): T {
    const scope = queryScope(request);
    if (!scope) return work();
    return this.context.run(
      { requestId: request.id, scope, inputType: 'query', route: null },
      work,
    );
  }

  async query(
    _scope: MemoryPartition | string | undefined,
    kind: IndexKind,
    text: string,
    deadlineMs?: number,
  ) {
    const binding = this.context.getStore();
    const route = this.lookup?.(
      kind,
      typeof _scope === 'string' ? _scope : _scope?.root,
    );
    if (!binding || !route) throw new Error('Missing local query route');
    binding.route = route;
    const [vector] = await this.embed([text], {
      inputType: 'query',
      deadlineMs: deadlineMs ?? performance.now() + 5000,
    });
    return { route: binding.route, vector, degraded: this.degraded };
  }

  private readonly rerankable = new WeakSet<QueryBinding>();
  private hasReranker() {
    const binding = this.context.getStore();
    return this.canRerank || (!!binding && this.rerankable.has(binding));
  }
  reranker(_scope: MemoryPartition) {
    return this.hasReranker() ? this : null;
  }

  embed(
    texts: readonly string[],
    call?: Call | number,
  ): Promise<Float32Array[]> {
    const deadlineMs = typeof call === 'number' ? call : call?.deadlineMs;
    const signal = typeof call === 'object' ? call.signal : undefined;
    if (signal?.aborted) return Promise.reject(new Error('Host embed aborted'));
    const binding = this.context.getStore();
    if (binding && typeof call === 'object' && call.inputType !== 'query')
      return Promise.reject(new Error('Search only accepts queries'));
    if (texts.length === 0) return Promise.resolve([]);
    if (texts.length > MAX_EMBED_TEXTS) {
      return Promise.reject(
        new Error(`embed batch of ${texts.length} exceeds ${MAX_EMBED_TEXTS}`),
      );
    }
    const id = this.nextId++;
    const waitMs = Math.min(this.callTimeoutMs, remainingMs(deadlineMs));
    if (waitMs <= 0)
      return Promise.reject(new Error('host embed deadline expired'));
    const abort = () =>
      this.settle({
        kind: 'host-call-failed',
        id,
        message: 'Host embed aborted',
      });
    const work = new Promise<Float32Array[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.calls.delete(id);
        reject(
          new Error(`host embed timed out after ${this.callTimeoutMs} ms`),
        );
      }, waitMs);
      this.calls.set(id, {
        kind: 'embed',
        binding,
        count: texts.length,
        expires: performance.now() + waitMs,
        resolve,
        reject,
        timer,
      });
      signal?.addEventListener('abort', abort, { once: true });
      this.send({
        kind: 'embed',
        id,
        texts: [...texts],
        ...(binding ? { binding } : {}),
        ...(deadlineMs === undefined
          ? {}
          : { budgetMs: wireBudgetMs(deadlineMs), sentAtMs: Date.now() }),
      });
    });
    return signal
      ? work.finally(() => signal.removeEventListener('abort', abort))
      : work;
  }

  rerank(
    query: string,
    candidates: ReadonlyArray<{ id: string; text: string }>,
    topK: number,
    deadlineMs?: number,
  ): Promise<ReadonlyArray<{ id: string; score: number }>> {
    if (!this.hasReranker())
      return Promise.reject(new Error('host reranker unavailable'));
    const binding = this.context.getStore();
    const bounded = candidates
      .slice(0, MAX_RERANK_CANDIDATES)
      .map((c) => ({ id: c.id, text: c.text.slice(0, 512) }));
    const id = this.nextId++;
    const waitMs = Math.min(this.callTimeoutMs, remainingMs(deadlineMs));
    if (waitMs <= 0)
      return Promise.reject(
        new HostCallSkippedError('host rerank deadline expired'),
      );
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.calls.delete(id);
        reject(
          new Error(`host rerank timed out after ${this.callTimeoutMs} ms`),
        );
      }, waitMs);
      this.calls.set(id, {
        kind: 'rerank',
        binding,
        expires: performance.now() + waitMs,
        resolve,
        reject,
        timer,
      });
      this.send({
        kind: 'rerank',
        id,
        query,
        candidates: bounded,
        topK: Math.max(1, Math.min(topK, bounded.length)),
        ...(binding ? { binding } : {}),
        ...(deadlineMs === undefined
          ? {}
          : { budgetMs: wireBudgetMs(deadlineMs), sentAtMs: Date.now() }),
      });
    });
  }

  private send(
    message: Extract<SearchWorkerOutbound, { kind: 'embed' | 'rerank' }>,
  ) {
    try {
      this.post(message);
    } catch {
      // degradation-audit: reported - release the pending call and surface the transport failure.
      this.settle({
        id: message.id,
        kind: 'host-call-failed',
        message: 'Host request failed',
      });
    }
  }
  /** Settle the call a host reply answers. Replies for unknown or expired ids are ignored. */
  settle(reply: SearchWorkerHostReply): void {
    const call = this.calls.get(reply.id);
    if (!call) return;
    this.calls.delete(reply.id);
    clearTimeout(call.timer);
    if (performance.now() >= call.expires) {
      call.reject(new Error('Late host response'));
    } else if (
      reply.kind !== 'host-call-failed' &&
      JSON.stringify(reply.binding) !== JSON.stringify(call.binding)
    ) {
      call.reject(new Error('Unexpected query route'));
    } else if (call.kind === 'embed' && reply.kind === 'embed-result') {
      if (reply.fallbackRoute && call.binding) {
        if (
          reply.fallbackRoute.selectionRevision !== 0 ||
          reply.fallbackRoute.dim !== this.dim
        ) {
          call.reject(new Error('Invalid local fallback'));
          return;
        }
        call.binding.route = reply.fallbackRoute;
        this.partial.add(call.binding);
      }
      if (call.binding) {
        if (reply.canRerank && call.binding.route?.selectionRevision)
          this.rerankable.add(call.binding);
        else this.rerankable.delete(call.binding);
      }
      const vectors = reply.vectors.map((v) => Float32Array.from(v));
      if (
        vectors.length !== call.count ||
        vectors.some(
          (v) =>
            v.length !== (call.binding?.route?.dim ?? this.dim) ||
            !v.every(Number.isFinite),
        )
      )
        call.reject(new Error('Invalid embedding response'));
      else call.resolve(vectors);
    } else if (call.kind === 'rerank' && reply.kind === 'rerank-result') {
      if (reply.degraded && call.binding) this.partial.add(call.binding);
      call.resolve(reply.ranked);
    } else if (reply.kind === 'host-call-failed') {
      call.reject(
        reply.busy
          ? new HostCallSkippedError(reply.message)
          : new Error(reply.message),
      );
    } else {
      call.reject(new Error('unexpected host reply'));
    }
  }

  async dispose(): Promise<void> {
    this.context.disable();
    for (const call of this.calls.values()) {
      clearTimeout(call.timer);
      call.reject(new Error('search worker shutting down'));
    }
    this.calls.clear();
  }
}
