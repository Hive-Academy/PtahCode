import {
  computed,
  DestroyRef,
  effect,
  inject,
  Injectable,
  signal,
  untracked,
} from '@angular/core';
import { ClaudeRpcService, WorkspaceScopeService } from '@ptah-extension/core';
import { VecEmbedderRecoveryService } from '@ptah-extension/memory-curator-ui/services';
import type {
  EmbedderSettingsResult,
  EmbeddingConfigWire,
} from '@ptah-extension/shared';

export const providerNames = {
  local: 'Built-in local model',
  'openai-compat': 'OpenAI compatible',
  voyage: 'Voyage AI',
  cohere: 'Cohere',
  jina: 'Jina AI',
} satisfies Record<EmbeddingConfigWire['providerId'], string>;

/** One instance per open settings surface. Public pushes only invalidate scoped reads. */
@Injectable()
export class EmbeddingSettingsService {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly scope = inject(WorkspaceScopeService);
  private readonly destroy = inject(DestroyRef);
  private readonly pushed = inject(VecEmbedderRecoveryService).embedderStatus;
  readonly workspace = this.scope.activeWorkspacePath;
  private readonly current = signal<EmbedderSettingsResult | null>(null);
  readonly settings = this.current.asReadonly();
  readonly saving = signal(false);
  readonly readFailed = signal(false);
  readonly message = signal('');
  readonly selection = computed(
    () => {
      const s = this.settings();
      return (
        s && {
          workspaceRevision: s.workspaceRevision,
          revision: s.revision,
          config: s.config,
        }
      );
    },
    {
      equal: (a, b) =>
        a?.workspaceRevision === b?.workspaceRevision &&
        a?.revision === b?.revision,
    },
  );

  private generation = -1;
  private request = 0;
  private reading = false;
  private pending = false;

  constructor() {
    // Provider cooldowns can expire without a local progress notification.
    effect((cleanup) => {
      if (this.settings()?.reembed?.stage !== 'waiting') return;
      const timer = setInterval(() => void this.refresh(), 5000);
      cleanup(() => clearInterval(timer));
    });
    effect(() => {
      const generation = this.scope.generation();
      this.pushed();
      untracked(() => {
        if (this.generation !== generation) {
          this.generation = generation;
          this.request++;
          this.reading = this.pending = false;
          this.current.set(null);
          this.message.set('');
          this.readFailed.set(false);
          this.saving.set(false);
        }
        if (this.workspace()) void this.refresh();
      });
    });
  }

  private active(id: number): boolean {
    return (
      !this.destroy.destroyed &&
      this.generation === this.scope.generation() &&
      id === this.request
    );
  }

  async refresh(): Promise<void> {
    if (this.reading || this.saving()) {
      this.pending = true;
      return;
    }
    const id = ++this.request;
    this.reading = true;
    this.pending = false;
    try {
      const result = await this.rpc.call(
        'embedder:settings',
        {},
        { timeout: 15000 },
      );
      if (!this.active(id)) return;
      if (!result.isSuccess() || !result.data) {
        this.readFailed.set(true);
        return;
      }
      this.readFailed.set(false);
      const previous = this.current();
      const next = result.data;
      if (previous && previous.workspaceRevision === next.workspaceRevision) {
        if (next.revision < previous.revision) return;
        const old = previous.reembed;
        const job = next.reembed;
        if (
          next.revision === previous.revision &&
          old &&
          job &&
          (job.generation < old.generation ||
            (job.generation === old.generation && job.sequence < old.sequence))
        )
          return;
      }
      this.current.set(next);
    } catch {
      // degradation-audit: reported - both views offer a retry without exposing the host response.
      if (this.active(id)) this.readFailed.set(true);
    } finally {
      if (this.active(id)) {
        this.reading = false;
        if (this.pending) void this.refresh();
      }
    }
  }

  async configure(
    config: EmbeddingConfigWire,
    allowHosted: boolean,
  ): Promise<void> {
    const s = this.settings();
    if (!s) return;
    await this.mutate(async () => {
      const result = await this.rpc.call(
        'embedder:configure',
        {
          workspaceRevision: s.workspaceRevision,
          expectedRevision: s.revision,
          config,
          allowHosted,
        },
        { timeout: 15000 },
      );
      return result.isSuccess() ? result.data : null;
    }, 'Could not save the provider. Check the destination and model settings.');
  }

  async changeKey(
    change: { action: 'set'; value: string } | { action: 'delete' },
  ): Promise<void> {
    const s = this.settings();
    if (!s || s.config.providerId === 'local') return;
    const { providerId, endpoint } = s.config;
    await this.mutate(
      async () => {
        const result = await this.rpc.call(
          'embedder:key',
          {
            workspaceRevision: s.workspaceRevision,
            providerId,
            endpoint,
            ...change,
          },
          { timeout: 15000 },
        );
        if (!result.isSuccess() || !result.data) return null;
        return { ...s, hasKey: result.data.hasKey };
      },
      change.action === 'set'
        ? 'Could not save the key. Enable and unlock your operating system keychain, then try again.'
        : 'Could not delete the key. Check secure storage and try again.',
      true,
    );
  }

  private async mutate(
    send: () => Promise<EmbedderSettingsResult | null | undefined>,
    failure: string,
    refreshAfter = false,
  ): Promise<void> {
    if (this.saving() || !this.active(this.request)) return;
    const id = ++this.request;
    this.reading = false;
    this.saving.set(true);
    this.message.set('');
    try {
      const updated = await send();
      if (!this.active(id)) return;
      if (updated) {
        this.current.set(updated);
        if (updated.reasonCode === 'revision-conflict')
          this.message.set(
            'The settings changed. Review the current provider and try again.',
          );
      } else {
        this.message.set(failure);
      }
    } catch {
      // degradation-audit: reported - never echo host errors or key material.
      if (this.active(id)) this.message.set(failure);
    } finally {
      if (this.active(id)) {
        this.saving.set(false);
        if (refreshAfter || this.pending || this.message()) void this.refresh();
      }
    }
  }
}
