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
  'models-unrecognised': { label: 'Models not recognised', tone: 'warn' },
  'missing-key': { label: 'No key saved', tone: 'warn' },
  'bad-key': { label: 'Key refused', tone: 'err' },
  unreachable: { label: 'Not running', tone: 'err' },
  unavailable: { label: 'Not available', tone: 'err' },
  'check-failed': { label: 'Check failed', tone: 'err' },
};

/** Most model names shown under a ready badge. */
const SHOWN_MODELS = 5;

/** Where the panel is shown; the wizard checks only the saved key, not a typed one. */
export interface LocalHealthContext {
  /** In the setup wizard: the check uses only the saved key, so no "check again". */
  readonly wizard: boolean;
  /** The API key field is on screen (no saved key, or the user replaces it). */
  readonly keyField: boolean;
}

const DRAWER: LocalHealthContext = { wizard: false, keyField: false };

/**
 * The models to name under a ready badge: those the server reports as
 * loaded, or every listed model when the server does not report it.
 */
export function shownHealthModels(
  result: ProviderLocalHealthResult,
): readonly string[] {
  if (result.state !== 'ready') return [];
  const models = result.models ?? [];
  const reportsLoaded = models.some((model) => model.loaded !== undefined);
  return models
    .filter((model) => !reportsLoaded || model.loaded === true)
    .map((model) => model.id);
}

/** One sentence and one action per state (TASK_2027_049_93ca). */
export function localHealthMessage(
  result: ProviderLocalHealthResult,
  name: string,
  context: LocalHealthContext = DRAWER,
): string {
  const at = result.address;
  const again = context.wizard
    ? ' You can check the server after you finish setup.'
    : ' Then check again.';
  const newKey = context.keyField
    ? `Paste the key from ${name} in the API key field.`
    : context.wizard
      ? `Choose Replace key and paste the key from ${name}.`
      : `Copy the key from ${name} and save it in Ptah.`;
  switch (result.state) {
    case 'ready': {
      const models = result.models ?? [];
      if (!models.some((model) => model.loaded !== undefined)) {
        return models.length === 1
          ? `${name} is running at ${at} and lists 1 model.`
          : `${name} is running at ${at} and lists ${models.length} models.`;
      }
      const loaded = shownHealthModels(result).length;
      return loaded === 1
        ? `${name} is running at ${at} with 1 model loaded.`
        : `${name} is running at ${at} with ${loaded} models loaded.`;
    }
    case 'no-model':
      return `${name} is running, but no model is loaded. Load a model in ${name}.${again}`;
    case 'models-unrecognised':
      return `${name} is running at ${at}, but Ptah cannot read the names of its models, so it cannot tell whether one is loaded.`;
    case 'missing-key':
      return `${name} answered at ${at}, but no API key is saved for ${name}. ${newKey}${again}`;
    case 'bad-key':
      return `${name} refused the saved key. ${newKey}${again}`;
    case 'unreachable':
      return `Nothing answered at ${at}. Start ${name} on this computer, using that address and port.${again}`;
    case 'unavailable':
      return result.notLocal
        ? `The saved address ${at || 'of ' + name} is not on this computer, so Ptah did not check it. Ptah checks only localhost, 127.0.0.1 or [::1], with no user name or path.`
        : `Something answered at ${at}, but not with a model list. Check that ${name} runs on that address and port.${again}`;
    case 'check-failed':
      return `Ptah could not use the saved key or finish the check in time.${
        context.wizard
          ? ' You can check the server after you finish setup.'
          : ' Check again; if this repeats, save the key again.'
      }`;
  }
}

/**
 * Health of a built-in local model server (Unsloth Studio): one check when it
 * opens and one per "Check again" press. No timer; the host times a check out
 * after 8 s. In the wizard (`wizard`), the setup steps come first and there
 * is no "Check again", because the check uses only the saved key.
 */
@Component({
  selector: 'ptah-local-provider-health',
  standalone: true,
  imports: [PtahBadgeDirective, PtahButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0' },
  template: `
    <section
      class="flex flex-col gap-[var(--ptah-gap-controls)] rounded-md border border-base-300 p-[var(--ptah-space-3)]"
      [attr.aria-labelledby]="headingId()"
      data-testid="local-health"
    >
      <h3 [id]="headingId()" class="text-sm font-semibold text-base-content">
        {{ name() }} server
      </h3>
      @if (wizard()) {
        <ol
          class="list-decimal space-y-[var(--ptah-gap-label)] ps-[calc(var(--ptah-space-4)+var(--ptah-space-1))] text-xs text-base-content"
          data-testid="local-health-setup"
        >
          <li>Start {{ name() }} on this computer.</li>
          @if (keyField()) {
            <li>
              In {{ name() }}, create or copy an API key, then paste it in the
              API key field.
            </li>
          } @else {
            <li>
              Ptah uses the key saved for {{ name() }}. To use another key,
              choose Replace key.
            </li>
          }
          <li>
            Ptah connects to
            <code class="break-all">{{ address() }}</code
            >. Start {{ name() }} on that address and port.
          </li>
          <li>Load a model in {{ name() }}.</li>
        </ol>
        <p class="text-xs text-base-content-muted">
          The check below uses the saved key.
        </p>
      }
      <div
        class="flex flex-wrap items-center gap-[var(--ptah-gap-controls)]"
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
            [tone]="badges[current.state].tone"
            [attr.data-state]="current.state"
            data-testid="local-health-badge"
            >{{ badges[current.state].label }}</span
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
            >Ptah could not run the check.
            {{
              wizard()
                ? 'You can check the server after you finish setup.'
                : 'Try again.'
            }}</span
          >
        }
      </div>
      @if (!checking() && loadedModels().length) {
        <ul
          class="space-y-[var(--ptah-gap-label)] text-xs text-base-content-muted"
          [attr.aria-label]="modelsLabel()"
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
      @if (!wizard()) {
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
      }
    </section>
  `,
})
export class LocalProviderHealthComponent implements OnInit {
  private readonly rpc = inject(ClaudeRpcService);

  readonly providerId = input.required<LocalHealthProviderId>();
  /** In the setup wizard: setup steps first, wizard wording, no "Check again". */
  readonly wizard = input(false);
  /** The wizard shows the API key field (no saved key, or the user replaces it). */
  readonly keyField = input(true);

  protected readonly badges = BADGE;

  protected readonly result = signal<ProviderLocalHealthResult | null>(null);
  protected readonly checking = signal(false);
  protected readonly error = signal(false);
  /** Only the newest check writes its answer. */
  private sequence = 0;

  private readonly entry = computed(() =>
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
  protected readonly message = computed(() => {
    const current = this.result();
    return current
      ? localHealthMessage(current, this.name(), {
          wizard: this.wizard(),
          keyField: this.wizard() && this.keyField(),
        })
      : '';
  });
  private readonly loaded = computed(() => {
    const current = this.result();
    return current ? shownHealthModels(current) : [];
  });
  protected readonly modelsLabel = computed(() =>
    this.result()?.models?.some((model) => model.loaded !== undefined)
      ? 'Loaded models'
      : 'Listed models',
  );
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
