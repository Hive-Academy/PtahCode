import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  signal,
  type OnInit,
} from '@angular/core';
import { ClaudeRpcService } from '@ptah-extension/core';
import {
  getAnthropicProvider,
  type LocalHealthProviderId,
  type LocalProviderHealthState,
  type ProviderLocalHealthResult,
} from '@ptah-extension/shared';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  type PtahBadgeTone,
} from '@ptah-extension/ui';

/** Badge text and tone per health state. */
const BADGE: Readonly<
  Record<LocalProviderHealthState, { label: string; tone: PtahBadgeTone }>
> = {
  ready: { label: 'Ready', tone: 'ok' },
  'no-model': { label: 'No model loaded', tone: 'warn' },
  'missing-key': { label: 'No key saved', tone: 'warn' },
  'bad-key': { label: 'Key refused', tone: 'err' },
  unreachable: { label: 'Not running', tone: 'err' },
  unavailable: { label: 'Not available', tone: 'err' },
};

/** Most loaded model names shown under a ready badge. */
const SHOWN_MODELS = 5;

/** One sentence and one action per state (TASK_2027_049_93ca). */
export function localHealthMessage(
  result: ProviderLocalHealthResult,
  name: string,
): string {
  const at = result.address;
  switch (result.state) {
    case 'ready': {
      const loaded = (result.models ?? []).filter((m) => m.loaded !== false);
      return loaded.length === 1
        ? `${name} is running at ${at} with 1 model loaded.`
        : `${name} is running at ${at} with ${loaded.length} models loaded.`;
    }
    case 'no-model':
      return `${name} is running and accepts the key, but no model is loaded. Load a model in ${name}, then check again.`;
    case 'missing-key':
      return `${name} answered at ${at}, but no API key is saved for this address. Copy the key from ${name}, save it in Ptah, then check again.`;
    case 'bad-key':
      return `${name} refused the saved key. Copy a current key from ${name}, replace the saved key, then check again.`;
    case 'unreachable':
      return `Nothing answered at ${at}. Start ${name} on this computer, or check the address and port, then check again.`;
    case 'unavailable':
      return result.notLocal
        ? `The saved address ${at} is not on this computer. Ptah checks only 127.0.0.1 or [::1]; set one of them as the address.`
        : `Something answered at ${at}, but not with a model list. Check that this address belongs to ${name}, then check again.`;
  }
}

/**
 * Health of a built-in local model server (Unsloth Studio): one check when it
 * opens and one per "Check again" press. No timer; the host times a check out
 * after 8 s. With `showSetup`, the setup steps come first.
 */
@Component({
  selector: 'ptah-local-provider-health',
  standalone: true,
  imports: [PtahBadgeDirective, PtahButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0' },
  template: `
    <section
      class="flex flex-col gap-2 rounded-md border border-base-300 p-3"
      [attr.aria-labelledby]="headingId()"
      data-testid="local-health"
    >
      <h3 [id]="headingId()" class="text-sm font-semibold text-base-content">
        {{ name() }} server
      </h3>
      @if (showSetup()) {
        <ol
          class="list-decimal space-y-1 ps-5 text-xs text-base-content"
          data-testid="local-health-setup"
        >
          <li>Start {{ name() }} on this computer.</li>
          <li>
            In {{ name() }}, create or copy an API key, then paste it here.
          </li>
          <li>
            Ptah connects to
            <code class="break-all">{{ address() }}</code
            >. If {{ name() }}
            uses another port, change the address after you save.
          </li>
          <li>Load a model in {{ name() }}, then check again.</li>
        </ol>
      }
      <div
        class="flex flex-wrap items-center gap-2"
        role="status"
        aria-live="polite"
        data-testid="local-health-status"
      >
        @if (checking()) {
          <span ptahBadge tone="neutral" data-testid="local-health-badge"
            >Checking…</span
          >
          <span class="text-xs text-base-content-muted"
            >Checking {{ address() }}…</span
          >
        } @else if (result(); as current) {
          <span
            ptahBadge
            [tone]="badge().tone"
            [attr.data-state]="current.state"
            data-testid="local-health-badge"
            >{{ badge().label }}</span
          >
          <span
            class="text-xs text-base-content"
            data-testid="local-health-message"
            >{{ message() }}</span
          >
        } @else if (error()) {
          <span ptahBadge tone="err" data-testid="local-health-badge"
            >Check failed</span
          >
          <span
            class="text-xs text-base-content"
            data-testid="local-health-message"
            >Ptah could not run the check. Try again.</span
          >
        }
      </div>
      @if (!checking() && loadedModels().length) {
        <ul
          class="flex flex-wrap gap-1 text-xs text-base-content-muted"
          aria-label="Loaded models"
          data-testid="local-health-models"
        >
          @for (model of loadedModels(); track model) {
            <li>
              <code class="break-all">{{ model }}</code>
            </li>
          }
          @if (moreModels() > 0) {
            <li>and {{ moreModels() }} more</li>
          }
        </ul>
      }
      <div>
        <button
          type="button"
          ptahButton
          size="xs"
          [disabled]="checking()"
          [attr.aria-label]="'Check ' + name() + ' again'"
          (click)="check()"
          data-testid="local-health-check"
        >
          Check again
        </button>
      </div>
    </section>
  `,
})
export class LocalProviderHealthComponent implements OnInit {
  private readonly rpc = inject(ClaudeRpcService);

  readonly providerId = input.required<LocalHealthProviderId>();
  /** Show the numbered setup steps above the status. */
  readonly showSetup = input(false);

  protected readonly result = signal<ProviderLocalHealthResult | null>(null);
  protected readonly checking = signal(false);
  protected readonly error = signal(false);
  /** Only the newest check writes its answer. */
  private sequence = 0;

  protected readonly entry = computed(() =>
    getAnthropicProvider(this.providerId()),
  );
  protected readonly name = computed(
    () => this.entry()?.name ?? this.providerId(),
  );
  protected readonly headingId = computed(
    () => `local-health-${this.providerId()}`,
  );
  protected readonly address = computed(
    () => this.result()?.address ?? this.entry()?.baseUrl ?? '',
  );
  protected readonly badge = computed(() => {
    const current = this.result();
    return current ? BADGE[current.state] : BADGE.unavailable;
  });
  protected readonly message = computed(() => {
    const current = this.result();
    return current ? localHealthMessage(current, this.name()) : '';
  });
  private readonly loaded = computed(() => {
    const current = this.result();
    if (current?.state !== 'ready') return [];
    return (current.models ?? [])
      .filter((model) => model.loaded !== false)
      .map((model) => model.id);
  });
  protected readonly loadedModels = computed(() =>
    this.loaded().slice(0, SHOWN_MODELS),
  );
  protected readonly moreModels = computed(
    () => this.loaded().length - this.loadedModels().length,
  );

  ngOnInit(): void {
    void this.check();
  }

  async check(): Promise<void> {
    const sequence = ++this.sequence;
    this.checking.set(true);
    this.error.set(false);
    try {
      const reply = await this.rpc.call('provider:localHealth', {
        providerId: this.providerId(),
      });
      if (sequence !== this.sequence) return;
      if (reply.isSuccess()) {
        this.result.set(reply.data);
      } else {
        this.result.set(null);
        this.error.set(true);
      }
    } catch {
      // degradation-audit: reported — the panel shows "Check failed" and offers Check again.
      if (sequence === this.sequence) {
        this.result.set(null);
        this.error.set(true);
      }
    } finally {
      if (sequence === this.sequence) this.checking.set(false);
    }
  }
}
