import {
  computed,
  DestroyRef,
  Injectable,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { ClaudeRpcService } from '@ptah-extension/core';
import { VecEmbedderRecoveryService } from '@ptah-extension/memory-curator-ui/services';
import {
  projectEmbedderStatus,
  type EmbedderStatusWire,
} from '@ptah-extension/shared';

import { EmbeddingSettingsService } from './embedding-settings.service';

@Injectable()
export class MemoryIndexStatusService {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly destroyRef = inject(DestroyRef);
  // The eager message handler receives pushes even while Fine-tuning is closed.
  private readonly pushed = inject(VecEmbedderRecoveryService).embedderStatus;
  private readonly current = signal<EmbedderStatusWire | null>(null);
  private readonly scoped = inject(EmbeddingSettingsService, {
    optional: true,
  });
  readonly status = computed(() => {
    const local = this.current();
    const settings = this.scoped?.settings();
    if (
      !settings ||
      settings.config.providerId === 'local' ||
      !settings.reembed
    )
      return local;
    return {
      ...(local ?? { ready: false, downloading: false }),
      reembed: settings.reembed,
    };
  });
  readonly retrying = signal(false);
  readonly retryFailed = signal(false);

  constructor() {
    let initial = true;
    effect(() => {
      const snapshot = this.pushed();
      untracked(() => {
        if (snapshot) this.accept(snapshot);
        if (initial) {
          initial = false;
          void this.hydrate(snapshot);
        }
      });
    });
  }

  private accept(snapshot: EmbedderStatusWire): void {
    if (this.destroyRef.destroyed) return;
    const next = projectEmbedderStatus(snapshot);
    const previous = this.current()?.reembed;
    const job = next.reembed;
    if (
      previous &&
      (!job ||
        job.generation < previous.generation ||
        (job.generation === previous.generation &&
          (job.sequence < previous.sequence ||
            (job.sequence === previous.sequence &&
              job.stage !== previous.stage) ||
            (previous.stage === 'ready' && job.stage !== 'ready'))))
    )
      return;
    this.current.set(next);
    if (!next.error && job?.stage !== 'failed') this.retryFailed.set(false);
  }

  private async hydrate(before: EmbedderStatusWire | null): Promise<void> {
    const initial = this.current();
    try {
      const result = await this.rpc.call(
        'embedder:status',
        {},
        { timeout: 15000 },
      );
      if (result.isSuccess() && result.data?.status) {
        // A retry can complete before the initial, unversioned pull.
        if (!result.data.status.reembed && this.current() !== initial) return;
        this.reconcile(before, result.data.status);
      }
    } catch {
      // degradation-audit: optional-capability - keep the last push if the host is unavailable.
    }
  }

  private reconcile(
    before: EmbedderStatusWire | null,
    snapshot: EmbedderStatusWire,
  ): void {
    const latest = this.pushed();
    if (latest !== before && latest) {
      this.accept(latest);
      // An unversioned download response cannot supersede an intervening push.
      const job = snapshot.reembed;
      const known = this.current()?.reembed;
      if (
        !job ||
        (known &&
          job.generation === known.generation &&
          job.sequence === known.sequence)
      )
        return;
    }
    this.accept(snapshot);
  }

  async retry(): Promise<void> {
    if (this.retrying()) return;
    this.retrying.set(true);
    this.retryFailed.set(false);
    const before = this.pushed();
    const settings = this.scoped?.settings();
    // A displayed local model error is retried first. The empty request does that.
    const localError = this.current()?.error !== undefined;
    const target =
      settings &&
      !localError &&
      settings.config.providerId !== 'local' &&
      settings.reembed?.stage === 'failed'
        ? {
            workspaceRevision: settings.workspaceRevision,
            jobId: settings.reembed.jobId,
          }
        : undefined;
    const current = () =>
      !this.destroyRef.destroyed &&
      (!target ||
        (this.scoped?.settings()?.workspaceRevision ===
          target.workspaceRevision &&
          this.scoped.settings()?.reembed?.jobId === target.jobId));
    try {
      const result = await this.rpc.call('embedder:retry', target ?? {}, {
        timeout: 60000,
      });
      if (!current()) return;
      if (result.isSuccess() && result.data?.status)
        this.reconcile(before, result.data.status);
      const accepted = target
        ? result.data?.queuedJobId === target.jobId
        : result.data?.ok;
      this.retryFailed.set(!result.isSuccess() || !accepted);
      void this.scoped?.refresh();
    } catch {
      // degradation-audit: reported - the panel shows a fixed retry error.
      if (current()) this.retryFailed.set(true);
    } finally {
      if (!this.destroyRef.destroyed) this.retrying.set(false);
    }
  }
}
