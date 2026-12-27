/**
 * EmbedderWorkerClient — main-process proxy that implements `IEmbedder` by
 * delegating to an Electron `utilityProcess` embedder worker (spawned via a
 * host-implemented `IEmbedderWorkerProcessFactory`). Keeps the heavy ONNX
 * runtime off the Electron main thread and, being its own OS process, means a
 * native ONNX `abort()` kills only the child.
 *
 * Lifecycle (mirrors `VoiceWorkerClient`):
 *   - Lazy spawn on first request; stays warm between requests.
 *   - Idle-teardown timer (default 30 min, constructor-configurable) armed when
 *     the in-flight count reaches 0, cancelled by the next request.
 *   - On `exit`: reject all pending and clear the ref — **no permanent failed
 *     flag**, so the next request respawns a fresh worker.
 *   - Crash-loop guard: ≥3 exits within 60 s → refuse spawn for 30 s.
 *
 * When no factory is registered (VS Code / CLI) the client is unavailable:
 * `embed` / `rerank` / `warmup` throw, and `MemorySearchService` falls back to
 * BM25-only search.
 */
import { inject, injectable } from 'tsyringe';
import { TOKENS, NoopTracer, type Logger } from '@ptah-extension/vscode-core';
import { PLATFORM_TOKENS, type ITracer } from '@ptah-extension/platform-core';
import type {
  Call,
  IEmbeddingProvider,
  IReranker,
} from '@ptah-extension/persistence-sqlite';
import { MEMORY_TOKENS } from '../di/tokens';
import { remainingMs } from '../search-deadline';
import type {
  IEmbedderWorkerProcess,
  IEmbedderWorkerProcessFactory,
} from './worker-process.port';
import {
  LOCAL_INFERENCE,
  isPipelineProgressMessage,
  type EmbedderWorkerRequest,
  type EmbedderWorkerResponse,
  type PipelineProgressInfo,
} from './embedder-worker-protocol';

// Re-exported so the barrel (`src/index.ts`) keeps its historical export site.
export type { PipelineProgressInfo } from './embedder-worker-protocol';

/** Distributes `Omit` over the request union so each variant keeps its shape. */
type EmbedderWorkerRequestBody = EmbedderWorkerRequest extends infer T
  ? T extends { id: number }
    ? Omit<T, 'id'>
    : never
  : never;

export interface PipelineProgressListener {
  (info: PipelineProgressInfo): void;
}

export interface Disposable {
  dispose(): void;
}

/** Default idle-teardown window (ms). Exported so DI can register the token. */
export const DEFAULT_EMBEDDER_IDLE_MS = 30 * 60 * 1000;
const CRASH_LOOP_MAX_EXITS = 3;
const CRASH_LOOP_WINDOW_MS = 60_000;
const CRASH_LOOP_BACKOFF_MS = 30_000;

interface PendingSlot {
  readonly resolve: (v: EmbedderWorkerResponse) => void;
  readonly reject: (e: Error) => void;
}

@injectable()
export class EmbedderWorkerClient implements IEmbeddingProvider, IReranker {
  readonly dim = LOCAL_INFERENCE.embedder.dim;
  readonly modelId = LOCAL_INFERENCE.embedder.modelId;
  readonly space = {
    providerId: 'local',
    endpointId: 'local',
    modelId: this.modelId,
    dim: this.dim,
    formatRevision: 'q8-cls-normalized-v1',
  } as const;

  private worker: IEmbedderWorkerProcess | null = null;
  private nextId = 1;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pending = new Map<number, PendingSlot>();
  private readonly progressListeners = new Set<PipelineProgressListener>();
  /** Exit timestamps within the crash-loop window. */
  private recentExits: number[] = [];
  /** When set (> Date.now()) spawns are refused (crash-loop backoff). */
  private refuseSpawnUntil = 0;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(MEMORY_TOKENS.EMBEDDER_WORKER_PROCESS_FACTORY, { isOptional: true })
    private readonly factory: IEmbedderWorkerProcessFactory | null = null,
    @inject(MEMORY_TOKENS.EMBEDDER_WORKER_IDLE_MS, { isOptional: true })
    private readonly idleMs: number = DEFAULT_EMBEDDER_IDLE_MS,
    @inject(PLATFORM_TOKENS.TRACER)
    private readonly tracer: ITracer = new NoopTracer(),
  ) {}

  /** True when a worker factory is registered (Electron host). */
  get available(): boolean {
    return this.factory !== null;
  }

  async embed(
    texts: readonly string[],
    call?: Call | number,
  ): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    return this.tracer.startSpan(
      'memory.embed',
      { op: 'ai.embeddings', batchSize: texts.length, dims: this.dim },
      async () => {
        // ModernBERT uses identical, unprefixed input for both roles.
        const reply = await this.request(
          {
            type: 'embed',
            texts,
            interactive: typeof call === 'object' && call.inputType === 'query',
          },
          typeof call === 'number' ? call : call?.deadlineMs,
          typeof call === 'number' ? undefined : call?.signal,
        );
        if (reply.ok === false) {
          throw new Error(`Embedder worker error: ${reply.error}`);
        }
        if (!('vectors' in reply)) {
          throw new Error('Embedder worker returned unexpected response shape');
        }
        return reply.vectors.map((v) => Float32Array.from(v));
      },
    );
  }

  async rerank(
    query: string,
    candidates: ReadonlyArray<{ id: string; text: string }>,
    topK: number,
    deadlineMs?: number,
  ): Promise<ReadonlyArray<{ id: string; score: number }>> {
    const reply = await this.request(
      { type: 'rerank', query, candidates, topK },
      deadlineMs,
    );
    if (reply.ok === false) {
      throw new Error(`Reranker worker error: ${reply.error}`);
    }
    if (!('ranked' in reply)) {
      throw new Error('Reranker worker returned unexpected response shape');
    }
    return reply.ranked;
  }

  async warmup(): Promise<void> {
    const reply = await this.request({ type: 'warmup' });
    if (reply.ok === false) {
      throw new Error(`Warmup worker error: ${reply.error}`);
    }
  }

  /** Terminate the worker (will-quit disposal). Idempotent. */
  async dispose(): Promise<void> {
    this.cancelIdleTimer();
    this.progressListeners.clear();
    this.teardownWorker();
    for (const slot of this.pending.values()) {
      slot.reject(new Error('Embedder worker disposed.'));
    }
    this.pending.clear();
  }

  onPipelineProgress(listener: PipelineProgressListener): Disposable {
    this.progressListeners.add(listener);
    return {
      dispose: () => {
        this.progressListeners.delete(listener);
      },
    };
  }

  private async request(
    req: EmbedderWorkerRequestBody,
    deadlineMs?: number,
    signal?: AbortSignal,
  ): Promise<EmbedderWorkerResponse> {
    const expired = () => new Error('Embedder request deadline exceeded.');
    const aborted = () => new Error('Embedder request aborted.');
    if (signal?.aborted) throw aborted();
    if (remainingMs(deadlineMs) <= 0) throw expired();

    const worker = this.ensureWorker();
    const id = this.nextId++;
    this.cancelIdleTimer();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancel = (error: Error) => {
      const slot = this.pending.get(id);
      if (!slot) return;
      slot.reject(error);
      try {
        worker.postMessage({ type: 'cancel', id });
      } catch {
        // degradation-audit: reported - the caller already got `error`; only an
        // exited worker refuses the cancel message.
      }
    };
    const onAbort = () => cancel(aborted());
    try {
      return await new Promise<EmbedderWorkerResponse>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        signal?.addEventListener('abort', onAbort, { once: true });
        const budget = remainingMs(deadlineMs);
        if (budget <= 0) return reject(expired());
        if (Number.isFinite(budget)) {
          timer = setTimeout(() => cancel(expired()), budget);
        }
        // performance.now() has a different origin in the utility process.
        const expiry = Number.isFinite(budget)
          ? { expiresAtMs: Date.now() + budget }
          : {};
        worker.postMessage({ ...req, id, ...expiry });
      });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      this.pending.delete(id);
      if (this.pending.size === 0 && this.worker === worker)
        this.armIdleTimer();
    }
  }

  private ensureWorker(): IEmbedderWorkerProcess {
    const now = Date.now();
    if (this.refuseSpawnUntil > now && !this.worker) {
      throw new Error(
        'Embedder worker temporarily unavailable (crash-loop backoff).',
      );
    }
    if (this.worker) return this.worker;
    if (!this.factory) {
      throw new Error(
        'Embedder worker unavailable: no worker process factory registered on this runtime.',
      );
    }

    const worker = this.factory.spawn();
    // An idle worker can exit after a new process has already started.
    worker.on('message', (msg: unknown) => {
      if (worker === this.worker) this.handleMessage(msg);
    });
    worker.on('exit', (code: number | null) => {
      if (worker === this.worker) this.handleExit(code);
    });
    this.worker = worker;
    return worker;
  }

  private handleMessage(msg: unknown): void {
    if (isPipelineProgressMessage(msg)) {
      this.emitProgress(msg.info);
      return;
    }
    const response = msg as EmbedderWorkerResponse;
    if (typeof response?.id !== 'number') return;
    const slot = this.pending.get(response.id);
    if (!slot) return;
    slot.resolve(response);
  }

  private handleExit(code: number | null): void {
    if (code !== 0 && code !== null) {
      this.logger.warn('[memory-curator] embedder worker exited', { code });
    }
    this.worker = null;

    const now = Date.now();
    this.recentExits = this.recentExits.filter(
      (t) => now - t < CRASH_LOOP_WINDOW_MS,
    );
    this.recentExits.push(now);
    if (this.recentExits.length >= CRASH_LOOP_MAX_EXITS) {
      this.refuseSpawnUntil = now + CRASH_LOOP_BACKOFF_MS;
      this.logger.warn(
        '[memory-curator] embedder worker crash-loop; backing off',
        {
          exits: this.recentExits.length,
          backoffMs: CRASH_LOOP_BACKOFF_MS,
        },
      );
    }

    // Reject all in-flight requests; the next request respawns a fresh worker
    // (deliberately no permanent failed flag).
    for (const slot of this.pending.values()) {
      slot.reject(
        new Error('Embedder worker stopped unexpectedly. Please retry.'),
      );
    }
    this.pending.clear();
    this.cancelIdleTimer();
  }

  private emitProgress(info: PipelineProgressInfo): void {
    for (const listener of this.progressListeners) {
      try {
        listener(info);
      } catch (error: unknown) {
        this.logger.warn('[memory-curator] embedder progress listener threw', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  private armIdleTimer(): void {
    this.cancelIdleTimer();
    if (!this.worker) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.pending.size === 0) this.teardownWorker();
    }, this.idleMs);
    // Do not keep the event loop alive purely for the idle timer.
    (this.idleTimer as { unref?: () => void }).unref?.();
  }

  private cancelIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private teardownWorker(): void {
    const worker = this.worker;
    if (!worker) return;
    this.worker = null;
    try {
      worker.postMessage({ id: this.nextId++, type: 'dispose' });
    } catch {
      // degradation-audit: optional-capability - kill below also releases the worker.
    }
    try {
      worker.kill();
    } catch (error: unknown) {
      this.logger.warn('[memory-curator] embedder worker kill failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
