import { hostRouter } from './providers/embedding-provider-router';
import type { MemoryPartition } from '@ptah-extension/memory-contracts';
/**
 * Host side of the search worker's embed and rerank calls.
 *
 * - A concurrency slot is held until the embedder's own promise settles, not
 *   until the caller stops waiting, so the limits bound the real work queued
 *   in the single embedder utility process.
 * - Embeds: at most two run at once and sixteen wait (FIFO, bounded wait).
 *   Identical texts share one call, and a successful embedding is cached for
 *   a minute even when it arrives after every caller stopped waiting.
 * - Reranks: at most one runs at once. A rerank is one synchronous batched
 *   cross-encoder pass in the embedder process, and every query embed posted
 *   after it waits for it; a distinct rerank that arrives while one runs is
 *   shed (`busy`), and the worker keeps the RRF order without caching it.
 *   Results are cached by a hash of query, topK and candidates.
 * - A call outstanding for 30 s means the embedder is wedged: that is logged
 *   once per episode, and searches degrade (bm25Only, RRF order) until it
 *   answers. Nothing is restarted here (the embedder client owns its process).
 *
 * Embedder process note: `onnxruntime-node` runs each inference synchronously
 * from a `setImmediate`, and the embedder worker embeds a batch one text per
 * run, so a query embed interleaves with a large ingestion batch text by text;
 * only reranks are long single runs, hence the rerank limit.
 */
import { createHash } from 'node:crypto';
import { type IEmbedder, isReranker } from '@ptah-extension/persistence-sqlite';
import { remainingMs, withinBudget } from './search-deadline';
import { localDeadlineMs, wireTransitMs } from './search-deadline';
import {
  queryScope,
  type SearchWorkerQuery,
  type SearchWorkerHostReply,
  type SearchWorkerOutbound,
} from './search-worker.protocol';
import type { CuratorLogger } from './sqlite-reader-deps.types';

type Ranked = ReadonlyArray<{ id: string; score: number }>;
type HostCallMessage = Extract<
  SearchWorkerOutbound,
  { kind: 'embed' | 'rerank' }
>;

const LOG_PREFIX = '[sqlite-search-worker]';
const MAX_RUNNING_EMBEDS = 2;
const MAX_QUEUED_EMBEDS = 16;
const QUEUE_WAIT_MS = 3_500;
/** Caller wait; above the worker's request budget, so the worker's deadline decides first. */
const CALL_WAIT_MS = 5_000;
const HUNG_CALL_MS = 30_000;
const CACHE_TTL_MS = 60_000;
const MAX_CACHED = 100;

/** A distinct rerank arrived while another one runs. */
export class HostRerankBusyError extends Error {
  constructor() {
    super('host reranker busy');
    this.name = 'HostRerankBusyError';
  }
}

class TtlCache<T> {
  private readonly entries = new Map<
    string,
    { readonly value: T; readonly expires: number }
  >();

  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expires > performance.now()) return entry.value;
    this.entries.delete(key);
    return undefined;
  }

  set(key: string, value: T): void {
    this.entries.delete(key);
    const oldest = this.entries.keys().next();
    if (this.entries.size >= MAX_CACHED && !oldest.done)
      this.entries.delete(oldest.value);
    this.entries.set(key, { value, expires: performance.now() + CACHE_TTL_MS });
  }
}

export class SearchWorkerHostCalls {
  private runningEmbeds = 0;
  private readonly embedQueue: Array<() => void> = [];
  private rerankRunning = false;
  private hungReported = false;
  private readonly overdueCalls = new Set<symbol>();
  private readonly embeds = new Map<string, Promise<Float32Array[]>>();
  private readonly queuedEmbeds = new Map<
    string,
    { extend: (deadlineMs: number | undefined) => void }
  >();
  private readonly reranks = new Map<string, Promise<Ranked>>();
  private readonly embeddings = new TtlCache<Float32Array[]>();
  private readonly ranked = new TtlCache<Ranked>();

  constructor(
    private readonly embedder: IEmbedder,
    private readonly logger: CuratorLogger,
  ) {}

  /** Answer one worker call. Never rejects: a failure becomes `host-call-failed`. */
  async answer(
    message: HostCallMessage,
    parent?: SearchWorkerQuery,
    parentDeadline?: number,
    embeddedRoute?: string,
  ): Promise<SearchWorkerHostReply> {
    const { binding } = message;
    if (binding) {
      const validParent =
        parent &&
        (parent.kind === 'memory' || parent.kind === 'symbols') &&
        parent.id === binding.requestId &&
        queryScope(parent) === binding.scope;
      const matches =
        validParent &&
        (message.kind === 'embed'
          ? message.texts.length === 1 &&
            message.texts[0] === parent.query.trim() &&
            (binding.route?.dim === this.embedder.dim ||
              !!binding.route?.selectionRevision)
          : parent.kind === 'memory' &&
            message.query === parent.query.trim() &&
            message.topK <= message.candidates.length &&
            (binding.route === null
              ? embeddedRoute === undefined
              : JSON.stringify(binding.route) === embeddedRoute));
      if (
        !matches ||
        message.budgetMs === undefined ||
        message.sentAtMs === undefined
      )
        return {
          kind: 'host-call-failed',
          id: message.id,
          message: 'Invalid search binding',
        };
    }
    if (!binding && parent) {
      const matches =
        message.kind === 'embed'
          ? (parent.kind === 'memory' || parent.kind === 'symbols') &&
            message.texts.length === 1 &&
            message.texts[0] === parent.query.trim()
          : parent.kind === 'memory' && message.query === parent.query.trim();
      if (!matches)
        return {
          kind: 'host-call-failed',
          id: message.id,
          message: 'Invalid local query',
        };
    }
    const provenance = binding ? { binding } : {};
    const scope = binding
      ? JSON.stringify([binding.scope, binding.inputType, binding.route])
      : parent
        ? queryScope(parent)
        : undefined;
    const transitMs = wireTransitMs(message.budgetMs, message.sentAtMs);
    const remainingBudgetMs = Math.min(
      remainingMs(parentDeadline),
      (message.budgetMs ?? CALL_WAIT_MS) - transitMs,
    );
    if (remainingBudgetMs <= 0) {
      this.logger.debug(
        `${LOG_PREFIX} host ${message.kind} expired in transit`,
        { transitMs },
      );
      return {
        kind: 'host-call-failed',
        id: message.id,
        message: `host ${message.kind} deadline expired`,
      };
    }
    if (
      message.kind === 'rerank' &&
      !binding?.route?.selectionRevision &&
      !isReranker(this.embedder)
    ) {
      return {
        kind: 'host-call-failed',
        id: message.id,
        message: 'reranker unavailable',
      };
    }
    try {
      const router = hostRouter(this.embedder);
      if (binding?.route?.selectionRevision) {
        if (
          !router ||
          !parent ||
          (parent.kind !== 'memory' && parent.kind !== 'symbols')
        )
          throw new Error('No provider host');
        const kind = parent.kind === 'memory' ? 'memory' : 'code';
        const partition: MemoryPartition | undefined =
          parent.kind === 'memory'
            ? parent.partition?.kind === 'owned' ||
              parent.partition?.kind === 'workspace'
              ? parent.partition
              : {
                  kind: 'unowned',
                  root: parent.partition
                    ? parent.partition.root
                    : parent.workspaceRoot,
                }
            : undefined;
        if (
          partition &&
          parent.workspaceRoot !== undefined &&
          parent.workspaceRoot !== partition.root
        )
          throw new Error('Ambiguous root');
        const target =
          partition ??
          (parent.kind === 'symbols' ? parent.workspaceRoot : undefined);
        const verify = () => {
          const route = router.route(target, kind);
          if (
            !route ||
            route.namespaceId !== binding.route?.namespaceId ||
            route.generation !== binding.route.generation ||
            route.dim !== binding.route.dim ||
            route.selectionRevision !== binding.route.selectionRevision
          )
            throw new Error('Stale provider route');
        };
        const deadline = performance.now() + remainingBudgetMs;
        verify();
        if (message.kind === 'embed') {
          const work = this.runEmbed('scoped-' + message.id, deadline, () => {
            verify();
            return router.query(
              target,
              kind,
              message.texts[0],
              deadline,
              'host',
            );
          });
          const result = await withinBudget(
            work,
            remainingMs(deadline) - 200,
            'host embed',
          );
          return {
            kind: 'embed-result',
            id: message.id,
            binding,
            vectors: [Array.from(result.vector)],
            ...(result.degraded
              ? { fallbackRoute: result.route }
              : { canRerank: !!partition && !!router.reranker(partition) }),
          };
        }
        if (!partition || this.rerankRunning) throw new HostRerankBusyError();
        const ranker = router.reranker(partition, 'host');
        if (!ranker) throw new Error('No reranker');
        const work = this.runExclusive(() => {
          verify();
          return ranker.rerank(
            message.query,
            message.candidates,
            message.topK,
            ranker === this.embedder ? undefined : deadline,
          );
        }, 'rerank');
        const ranked = await withinBudget(
          work,
          remainingMs(deadline) - 200,
          'host rerank',
        );
        return {
          kind: 'rerank-result',
          id: message.id,
          binding,
          ranked: [...ranked],
          degraded: 'degraded' in ranker && ranker.degraded === true,
        };
      }
      if (message.kind === 'embed') {
        const vectors = await this.embed(
          message.texts,
          localDeadlineMs(remainingBudgetMs),
          scope,
        );
        return {
          kind: 'embed-result',
          id: message.id,
          ...provenance,
          vectors: vectors.map((v) => Array.from(v)),
        };
      }
      const ranked = await this.rerank(
        message.query,
        message.candidates,
        message.topK,
        localDeadlineMs(remainingBudgetMs),
        scope,
      );
      return {
        kind: 'rerank-result',
        id: message.id,
        ...provenance,
        ranked: ranked.map((r) => ({ id: r.id, score: r.score })),
      };
    } catch (error: unknown) {
      const text = error instanceof Error ? error.message : String(error);
      if (error instanceof HostRerankBusyError) {
        this.logger.debug(
          `${LOG_PREFIX} host rerank shed; another rerank is running`,
        );
        return {
          kind: 'host-call-failed',
          id: message.id,
          message: text,
          busy: true,
        };
      }
      this.logger.warn(`${LOG_PREFIX} host ${message.kind} failed`, {
        error: text,
      });
      return { kind: 'host-call-failed', id: message.id, message: text };
    }
  }

  embed(
    texts: readonly string[],
    deadlineMs?: number,
    scope?: string,
  ): Promise<Float32Array[]> {
    if (remainingMs(deadlineMs) <= 0)
      return Promise.reject(new Error('host embed deadline expired'));
    const key = JSON.stringify([
      scope,
      this.embedder.modelId,
      this.embedder.dim,
      texts,
    ]);
    const cached = this.embeddings.get(key);
    if (cached) return Promise.resolve(cached);
    let work = this.embeds.get(key);
    if (work) this.queuedEmbeds.get(key)?.extend(deadlineMs);
    if (!work) {
      // Only waiters expire. Keep the admission slot until the worker replies or exits.
      const started = this.runEmbed(key, deadlineMs, () =>
        this.embedder.embed(texts, { inputType: 'query' }),
      ).then((vectors) => {
        if (
          vectors.length !== texts.length ||
          vectors.some(
            (v) => v.length !== this.embedder.dim || !v.every(Number.isFinite),
          )
        )
          throw new Error('Invalid embedding response');
        return vectors;
      });
      work = started;
      this.embeds.set(key, started);
      void started
        .then(
          (vectors) => {
            if (!scope || remainingMs(deadlineMs) > 0)
              this.embeddings.set(key, vectors);
          },
          // Not swallowed: every caller waiting on this call receives the
          // rejection and answers it as host-call-failed (warn).
          () => undefined,
        )
        .finally(() => this.embeds.delete(key));
    }
    return withinBudget(
      work,
      Math.min(CALL_WAIT_MS, remainingMs(deadlineMs)),
      'host embed',
    );
  }

  rerank(
    query: string,
    candidates: ReadonlyArray<{ id: string; text: string }>,
    topK: number,
    deadlineMs?: number,
    scope?: string,
  ): Promise<Ranked> {
    if (remainingMs(deadlineMs) <= 0)
      return Promise.reject(new HostRerankBusyError());
    const reranker = this.embedder;
    if (!isReranker(reranker))
      return Promise.reject(new Error('reranker unavailable'));
    const key = createHash('sha256')
      .update(
        JSON.stringify([scope, this.embedder.modelId, query, topK, candidates]),
      )
      .digest('hex');
    const cached = this.ranked.get(key);
    if (cached) return Promise.resolve(cached);
    let work = this.reranks.get(key);
    if (!work) {
      if (this.rerankRunning) return Promise.reject(new HostRerankBusyError());
      const started = this.runExclusive(
        () => reranker.rerank(query, candidates, topK),
        'rerank',
      ).then((ranked) => {
        const ids = new Set(candidates.map((c) => c.id));
        if (
          ranked.length > topK ||
          ranked.some((r) => !ids.delete(r.id) || !Number.isFinite(r.score))
        )
          throw new Error('Invalid rerank response');
        return ranked;
      });
      work = started;
      this.reranks.set(key, started);
      void started
        .then(
          (ranked) => {
            if (
              !scope ||
              (ranked.length === topK && remainingMs(deadlineMs) > 0)
            )
              this.ranked.set(key, ranked);
          },
          // Not swallowed: every caller waiting on this call receives the
          // rejection and answers it as host-call-failed (warn).
          () => undefined,
        )
        .finally(() => this.reranks.delete(key));
    }
    return withinBudget(
      work,
      Math.min(CALL_WAIT_MS, remainingMs(deadlineMs)),
      'host rerank',
    );
  }

  /**
   * Load the embedder's models in the background. With a reranker this holds
   * the rerank slot, so search reranks are shed instead of waiting behind
   * the cross-encoder load.
   */
  warmup(): Promise<void> {
    const embedder = this.embedder;
    if (this.rerankRunning) return Promise.resolve();
    if (!embedder.warmup)
      return embedder.embed(['warmup']).then(() => undefined);
    return this.runExclusive(embedder.warmup.bind(embedder), 'warmup');
  }

  private runEmbed<T>(
    key: string,
    deadlineMs: number | undefined,
    work: () => Promise<T>,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let queueDeadlineMs = deadlineMs ?? Infinity;
      const queueLimitMs = performance.now() + QUEUE_WAIT_MS;
      let waitTimer: ReturnType<typeof setTimeout> | undefined;
      const start = (waitTimer?: ReturnType<typeof setTimeout>): void => {
        clearTimeout(waitTimer);
        this.queuedEmbeds.delete(key);
        if (remainingMs(queueDeadlineMs) <= 0) {
          reject(new Error('host embed deadline expired in queue'));
          return;
        }
        this.runningEmbeds++;
        void this.track(Promise.resolve().then(work), 'embed')
          .then(resolve, reject)
          .finally(() => {
            this.runningEmbeds--;
            this.embedQueue.shift()?.();
          });
      };
      if (this.runningEmbeds < MAX_RUNNING_EMBEDS) {
        start();
        return;
      }
      if (this.embedQueue.length >= MAX_QUEUED_EMBEDS) {
        reject(new Error('host embed queue full'));
        return;
      }
      const queuedStart = (): void => start(waitTimer);
      this.embedQueue.push(queuedStart);
      const arm = (): void => {
        clearTimeout(waitTimer);
        waitTimer = setTimeout(
          () => {
            const index = this.embedQueue.indexOf(queuedStart);
            if (index >= 0) this.embedQueue.splice(index, 1);
            this.queuedEmbeds.delete(key);
            reject(new Error('host embed queue wait timed out'));
          },
          Math.max(
            1,
            Math.min(remainingMs(queueLimitMs), remainingMs(queueDeadlineMs)),
          ),
        );
      };
      this.queuedEmbeds.set(key, {
        extend: (next) => {
          queueDeadlineMs = Math.max(queueDeadlineMs, next ?? Infinity);
          arm();
        },
      });
      arm();
    });
  }

  private runExclusive<T>(start: () => Promise<T>, kind: string): Promise<T> {
    this.rerankRunning = true;
    return this.track(Promise.resolve().then(start), kind).finally(() => {
      this.rerankRunning = false;
    });
  }

  /** Report, once per episode, an embedder call that has not settled for `HUNG_CALL_MS`. */
  private track<T>(work: Promise<T>, kind: string): Promise<T> {
    const call = Symbol(kind);
    const timer = setTimeout(() => {
      this.overdueCalls.add(call);
      if (this.hungReported) return;
      this.hungReported = true;
      this.logger.warn(
        `${LOG_PREFIX} host embedder has not answered a ${kind} call; searches degrade until it does`,
        {
          outstandingMs: HUNG_CALL_MS,
        },
      );
    }, HUNG_CALL_MS);
    timer.unref?.();
    return work.finally(() => {
      clearTimeout(timer);
      this.overdueCalls.delete(call);
      if (this.overdueCalls.size === 0) this.hungReported = false;
    });
  }
}
