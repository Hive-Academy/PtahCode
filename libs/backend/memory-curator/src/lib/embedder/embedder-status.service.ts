import { inject, injectable } from 'tsyringe';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  PERSISTENCE_TOKENS,
  type IEmbedder,
} from '@ptah-extension/persistence-sqlite';
import { type EmbedderDownloadPhase } from '@ptah-extension/memory-contracts';
import {
  projectEmbedderStatus,
  type EmbedderStatusWire,
  type ReembedProgressWire,
} from '@ptah-extension/shared';
import { MEMORY_TOKENS } from '../di/tokens';
import { MemoryCuratorService } from '../memory-curator.service';
import {
  type PipelineProgressListener,
  type Disposable,
  type PipelineProgressInfo,
} from './embedder-worker-client';

export interface EmbedderStatusError {
  readonly message: string;
  readonly code?: string;
}

export type EmbedderStatusSnapshot = EmbedderStatusWire;

export interface ReembedProgressSource {
  snapshot(): ReembedProgressWire | undefined;
  on(
    event: 'change',
    listener: (snapshot: ReembedProgressWire) => void,
  ): Disposable;
  retry(): Promise<void>;
}

interface PipelineSource {
  onPipelineProgress(listener: PipelineProgressListener): Disposable;
}

export interface EmbedderStatusChangeListener {
  (snapshot: EmbedderStatusSnapshot): void;
}

const PROGRESS_EMIT_THROTTLE_MS = 500;

@injectable()
export class EmbedderStatusService {
  private ready = false;
  private downloading = false;
  private progress: number | undefined;
  private lastError: EmbedderStatusError | undefined;
  private inFlight: Promise<void> | null = null;
  private lastRingEmitAt = 0;
  private downloadTarget?: PipelineProgressInfo['target'];
  private readonly completed = new Set<
    NonNullable<PipelineProgressInfo['target']>
  >();
  private reembed?: ReembedProgressWire;
  private readonly jobSubscription?: Disposable;
  private lastChangeAt = 0;
  private pending?: ReturnType<typeof setTimeout>;
  private progressSubscription: Disposable | null = null;
  private readonly listeners = new Set<EmbedderStatusChangeListener>();

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(PERSISTENCE_TOKENS.EMBEDDER) private readonly embedder: IEmbedder,
    @inject(MEMORY_TOKENS.MEMORY_CURATOR)
    private readonly curator: MemoryCuratorService,
    @inject(MEMORY_TOKENS.REEMBED_COORDINATOR, { isOptional: true })
    private readonly coordinator?: ReembedProgressSource,
  ) {
    this.attachProgressSource();
    if (coordinator) {
      this.jobSubscription = coordinator.on('change', (job) =>
        this.updateJob(job),
      );
      const current = coordinator.snapshot();
      if (current) this.updateJob(current);
    }
  }

  dispose(): void {
    this.progressSubscription?.dispose();
    this.jobSubscription?.dispose();
    clearTimeout(this.pending);
    this.listeners.clear();
  }

  async retry(): Promise<void> {
    if (this.coordinator && this.reembed?.stage === 'failed') {
      return this.coordinator.retry();
    }
    return this.ensureReady();
  }

  private updateJob(job: ReembedProgressWire): void {
    const previous = this.reembed;
    if (
      previous &&
      (job.generation < previous.generation ||
        (job.generation === previous.generation &&
          (previous.stage === 'ready' || job.sequence <= previous.sequence)))
    )
      return;
    const safe = projectEmbedderStatus({
      ready: this.ready,
      downloading: this.downloading,
      reembed: job,
    }).reembed;
    if (!safe) return;
    this.reembed = safe;
    this.notifyChange(
      previous?.stage === job.stage && previous.generation === job.generation,
    );
  }

  getStatus(): EmbedderStatusSnapshot {
    return projectEmbedderStatus({
      ready: this.ready,
      downloading: this.downloading,
      downloadTarget: this.downloadTarget,
      progress: this.progress,
      error: this.lastError,
      reembed: this.reembed,
    });
  }

  on(event: 'change', listener: EmbedderStatusChangeListener): Disposable {
    if (event !== 'change') {
      throw new Error(
        `[memory-curator] EmbedderStatusService: unsupported event '${event}'`,
      );
    }
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  }

  async ensureReady(): Promise<void> {
    if (this.ready && !this.lastError) return;
    if (this.inFlight) return this.inFlight;

    this.inFlight = this.runWarmup();
    try {
      await this.inFlight;
    } finally {
      this.inFlight = null;
    }
  }

  recordError(error: EmbedderStatusError): void {
    this.lastError = projectEmbedderStatus({
      ready: this.ready,
      downloading: false,
      error,
    }).error;
    this.downloadTarget = undefined;
    this.downloading = false;
    this.progress = undefined;
    this.emitRing('failed', undefined, this.lastError?.message);
    this.notifyChange();
  }

  private async runWarmup(): Promise<void> {
    this.completed.clear();
    this.downloading = true;
    this.progress = 0;
    this.lastError = undefined;
    this.lastRingEmitAt = 0;
    this.emitRing('starting', 0);
    this.notifyChange();

    try {
      if (typeof this.embedder.warmup === 'function') {
        await this.embedder.warmup();
      }
      this.downloadTarget = undefined;
      this.completed.add('embedder');
      this.ready = true;
      this.downloading = false;
      this.progress = 1;
      this.emitRing('ready', 1);
      this.notifyChange();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      const code =
        error instanceof Error && 'code' in error ? error.code : undefined;
      this.recordError(
        typeof code === 'string' ? { message, code } : { message },
      );
      throw error instanceof Error ? error : new Error(message);
    }
  }

  private attachProgressSource(): void {
    const source: IEmbedder & Partial<PipelineSource> = this.embedder;
    this.progressSubscription =
      source.onPipelineProgress?.((info) => {
        this.handlePipelineProgress(info);
      }) ?? null;
  }

  private handlePipelineProgress(info: PipelineProgressInfo): void {
    const target = info.target ?? 'embedder';
    if (info.status === 'done') return;
    if (info.status === 'failed') {
      this.completed.add(target);
      if (target === 'embedder') {
        this.ready = false;
        this.lastError = { message: 'The model could not load.' };
      }
      if (this.downloadTarget === target) {
        this.downloadTarget = undefined;
        this.downloading = false;
        this.progress = undefined;
      }
      this.emitRing('failed');
      this.notifyChange();
      return;
    }
    if (info.status === 'ready') {
      this.completed.add(target);
      if (target === 'embedder') {
        this.ready = true;
        this.lastError = undefined;
      }
      if (!this.downloadTarget || this.downloadTarget === target) {
        this.downloadTarget = undefined;
        this.downloading = false;
        this.progress = 1;
      }
      this.lastRingEmitAt = 0;
      this.emitRing('ready', 1);
      this.notifyChange();
      return;
    }

    if (info.status === 'progress' && this.completed.has(target)) return;
    const starting = !this.downloading || this.downloadTarget !== target;
    if (starting) {
      this.completed.delete(target);
      this.downloadTarget = target;
      this.downloading = true;
      this.progress = 0;
      this.emitRing('starting', 0);
    }
    if (info.status === 'progress') {
      this.progress = this.deriveProgressRatio(info);
      this.maybeEmitRingProgress(this.progress);
    }
    if (starting || info.status === 'progress') this.notifyChange(!starting);
  }

  private deriveProgressRatio(info: PipelineProgressInfo): number {
    if (typeof info.progress === 'number' && Number.isFinite(info.progress)) {
      const clamped = Math.max(0, Math.min(100, info.progress));
      return clamped / 100;
    }
    if (
      typeof info.loaded === 'number' &&
      typeof info.total === 'number' &&
      info.total > 0
    ) {
      return Math.max(0, Math.min(1, info.loaded / info.total));
    }
    return this.progress ?? 0;
  }

  private maybeEmitRingProgress(progress: number): void {
    const now = Date.now();
    if (now - this.lastRingEmitAt < PROGRESS_EMIT_THROTTLE_MS) return;
    this.lastRingEmitAt = now;
    this.emitRing('downloading', progress);
  }

  private emitRing(
    phase: EmbedderDownloadPhase,
    progress?: number,
    error?: string,
  ): void {
    try {
      this.curator.pushEvent({
        kind: 'embedder-download',
        timestamp: Date.now(),
        phase,
        ...(progress !== undefined ? { progress } : {}),
        ...(error !== undefined ? { error } : {}),
      });
    } catch (err: unknown) {
      this.logger.warn(
        '[memory-curator] EmbedderStatusService event push failed',
        {
          error: err instanceof Error ? err.message : String(err),
        },
      );
    }
  }

  private notifyChange(intermediate = false): void {
    const remaining = 250 - (Date.now() - this.lastChangeAt);
    if (intermediate && remaining > 0) {
      this.pending ??= setTimeout(() => this.notifyChange(), remaining);
      return;
    }
    clearTimeout(this.pending);
    this.pending = undefined;
    this.lastChangeAt = Date.now();
    const snapshot = this.getStatus();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch (error: unknown) {
        this.logger.warn(
          '[memory-curator] EmbedderStatusService change listener threw',
          {
            error: error instanceof Error ? error.message : String(error),
          },
        );
      }
    }
  }
}
