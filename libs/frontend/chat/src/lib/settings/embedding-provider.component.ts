import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  linkedSignal,
} from '@angular/core';
import type {
  EmbedderSettingsResult,
  EmbeddingConfigWire,
} from '@ptah-extension/shared';
import {
  PtahButtonDirective,
  PtahCheckboxDirective,
  PtahInputDirective,
  PtahRichSelectComponent,
} from '@ptah-extension/ui';
import { VSCodeService } from '@ptah-extension/core';
import {
  EmbeddingSettingsService,
  providerNames,
} from './embedding-settings.service';
import { EmbeddingKeyComponent } from './embedding-key.component';
import { MemoryIndexProgressComponent } from './memory-index-progress.component';

type Provider = EmbeddingConfigWire['providerId'];
const defaults: Record<Provider, EmbeddingConfigWire> = {
  local: { providerId: 'local' },
  'openai-compat': {
    providerId: 'openai-compat',
    endpoint: 'http://localhost:11434/v1/embeddings',
    model: '',
    dimension: 768,
  },
  voyage: {
    providerId: 'voyage',
    endpoint: 'https://api.voyageai.com',
    model: 'voyage-4',
    dimension: 1024,
  },
  cohere: {
    providerId: 'cohere',
    endpoint: 'https://api.cohere.com',
    model: 'embed-v4.0',
    dimension: 1024,
  },
  jina: {
    providerId: 'jina',
    endpoint: 'https://api.jina.ai',
    model: 'jina-embeddings-v3',
    dimension: 1024,
  },
};

function reasons(keyAvailable: boolean) {
  return {
    'missing-key': keyAvailable
      ? 'Add an API key below.'
      : 'This device cannot change the API key.',
    'consent-required':
      'Review the destination and allow sharing to use this provider.',
    'rate-limited': 'The provider reached its request limit.',
    'invalid-response': 'The provider returned an invalid response.',
    timeout: 'The provider took too long to respond.',
    offline: 'The provider is offline.',
    unavailable: 'The provider is unavailable.',
    failed: 'The provider request failed.',
    busy: 'The provider is busy.',
    'low-disk': 'Free disk space to resume indexing.',
    'checkpoint-pressure': 'Waiting for the database to finish writing.',
    'revision-conflict': 'The settings changed. Review the current provider.',
  } satisfies Record<NonNullable<EmbedderSettingsResult['reasonCode']>, string>;
}

// Preview the exact compatible URL. Only main can authorize an endpoint or verify DNS.
function destination(config: EmbeddingConfigWire) {
  if (config.providerId === 'local') return null;
  if (config.providerId !== 'openai-compat')
    return { endpoint: config.endpoint, hosted: true };
  const value = config.endpoint.trim();
  if (
    value.length > 2048 ||
    !/^https?:\/\/[^/]/i.test(value) ||
    /[\s\\?#@]/.test(value) ||
    !URL.canParse(value)
  )
    return null;
  const url = new URL(value);
  const local =
    url.hostname === 'localhost' ||
    url.hostname === '[::1]' ||
    /^127\.\d+\.\d+\.\d+$/.test(url.hostname);
  if (
    local &&
    value
      .split('/')[2]
      .toLowerCase()
      .replace(/:[0-9]*$/, '') !== url.hostname
  )
    return null;
  if (url.port === '0' || (!local && url.protocol !== 'https:')) return null;
  let path = url.pathname.replace(/\/+$/, '');
  while (path.endsWith('/v1') || path.endsWith('/v1/embeddings')) {
    path = path.replace(/\/v1(?:\/embeddings)?$/, '').replace(/\/+$/, '');
  }
  const endpoint = url.origin + path + '/v1/embeddings';
  return endpoint.length <= 2048 ? { endpoint, hosted: !local } : null;
}

@Component({
  selector: 'ptah-embedding-provider',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [EmbeddingSettingsService],
  imports: [
    EmbeddingKeyComponent,
    MemoryIndexProgressComponent,
    PtahButtonDirective,
    PtahCheckboxDirective,
    PtahInputDirective,
    PtahRichSelectComponent,
  ],
  template: `
    <section
      aria-label="Embedding model"
      class="mb-[var(--ptah-gap-controls)] flex min-w-0 flex-col gap-[var(--ptah-gap-controls)] text-sm text-base-content [overflow-wrap:anywhere]"
    >
      <div
        class="flex flex-wrap items-baseline justify-between gap-[var(--ptah-gap-group)]"
      >
        <h4 class="font-medium">Embedding model</h4>
        @if (inUse(); as model) {
          <span role="status" data-testid="embedding-model-in-use"
            >In use · {{ model }}</span
          >
        }
      </div>
      <p class="text-base-content-muted">Used for memory and code search.</p>
      @if (!state.workspace()) {
        <p>Open a workspace to choose a provider.</p>
      } @else if (state.readFailed()) {
        <p role="alert">Could not load the workspace provider.</p>
        <button
          type="button"
          ptahButton
          variant="secondary"
          class="self-start"
          (click)="state.refresh()"
        >
          Retry
        </button>
      } @else if (state.settings(); as saved) {
        @let form = draft();
        @let target = destination();
        @if (
          saved.config.providerId !== 'local' &&
          saved.config.endpoint !== target?.endpoint
        ) {
          <p class="text-base-content-muted">
            Saved destination · {{ names[saved.config.providerId] }} ·
            <bdi>{{ saved.config.endpoint }}</bdi>
          </p>
        }
        @if (saved.reasonCode; as reason) {
          <p role="status">{{ reasons()[reason] }}</p>
        } @else if (
          saved.config.providerId !== 'local' &&
          saved.consentRequired &&
          !saved.hasKey
        ) {
          <p role="status">{{ reasons()['missing-key'] }}</p>
        }
        <fieldset
          [disabled]="state.saving()"
          class="flex min-w-0 flex-col gap-[var(--ptah-gap-controls)]"
        >
          <div class="flex flex-col gap-[var(--ptah-gap-label)]">
            <span id="embedding-provider-label">Embedding provider</span>
            <ptah-select
              label="Embedding provider"
              labelledBy="embedding-provider-label"
              size="sm"
              [options]="options"
              [value]="form.providerId"
              (valueChange)="choose($event)"
              [disabled]="state.saving()"
            />
          </div>
          @if (form.providerId !== 'local') {
            @if (form.providerId === 'openai-compat') {
              <label
                >Server URL
                <input
                  ptahInput
                  #url
                  type="url"
                  class="w-full"
                  [value]="form.endpoint"
                  (input)="edit({ endpoint: url.value })"
                />
              </label>
              @if (!target) {
                <p role="alert" class="text-error">
                  Use an HTTPS URL or a loopback server. Omit credentials,
                  queries and fragments.
                </p>
              }
            }
            <div class="flex flex-wrap gap-[var(--ptah-gap-controls)]">
              <label class="min-w-0 grow basis-40"
                >Model name
                <input
                  ptahInput
                  #model
                  class="w-full"
                  [value]="form.model"
                  (input)="edit({ model: model.value })"
                />
              </label>
              <label class="min-w-0 grow basis-24"
                >Dimensions
                <input
                  ptahInput
                  #width
                  type="number"
                  class="w-full"
                  min="32"
                  max="4096"
                  step="1"
                  [value]="form.dimension || ''"
                  (input)="edit({ dimension: width.valueAsNumber })"
                />
              </label>
              @if (form.providerId !== 'openai-compat') {
                <label class="min-w-0 grow basis-40"
                  >Rerank model (optional)
                  <input
                    ptahInput
                    #rerank
                    class="w-full"
                    [value]="form.rerankModel ?? ''"
                    (input)="edit({ rerankModel: rerank.value })"
                  />
                </label>
              }
            </div>
            @if (!validDimension()) {
              <p role="alert" class="text-error">
                Enter a whole number from 32 to 4096 for dimensions.
              </p>
            }
            @if (form.providerId === 'openai-compat') {
              <p class="text-base-content-muted">
                Reranking stays on this machine.
              </p>
            }
            @if (target) {
              <div
                class="flex flex-col gap-[var(--ptah-gap-group)] border-s-2 ps-[var(--ptah-gap-controls)]"
                [class.border-warning]="target.hosted"
              >
                @if (!target.hosted) {
                  <p>
                    Destination · <bdi>{{ target.endpoint }}</bdi>
                  </p>
                } @else {
                  <p id="embedding-warning">
                    Workspace · <bdi>{{ state.workspace() }}</bdi
                    ><br />
                    Destination · {{ names[form.providerId] }} ·
                    <bdi>{{ target.endpoint }}</bdi
                    ><br />
                    Memory, code, search queries and rerank excerpts leave this
                    machine. Ptah sends all memory and code already stored for
                    this folder path, including items saved from earlier
                    contents of this folder.
                  </p>
                  @if (needsSave()) {
                    <label class="flex items-start gap-[var(--ptah-gap-group)]">
                      <input
                        ptahCheckbox
                        type="checkbox"
                        #permission
                        [checked]="allow()"
                        aria-describedby="embedding-warning"
                        (change)="allow.set(permission.checked)"
                      />
                      Allow sharing with this destination for this workspace.
                    </label>
                  }
                }
              </div>
            }
          }
          <div class="flex flex-wrap gap-[var(--ptah-gap-group)]">
            @if (needsSave()) {
              <button
                ptahButton
                type="button"
                [disabled]="!canSave()"
                (click)="save()"
              >
                Save provider
              </button>
              <button
                ptahButton
                type="button"
                variant="ghost"
                (click)="cancel()"
              >
                Cancel
              </button>
            }
            @if (
              saved.config.providerId !== 'local' && form.providerId !== 'local'
            ) {
              <button
                ptahButton
                type="button"
                variant="secondary"
                (click)="revoke()"
              >
                Use built-in model and revoke access
              </button>
            }
          </div>
        </fieldset>
        @if (keyAvailable()) {
          <ptah-embedding-key />
        }
        @if (state.message()) {
          <p role="alert" class="text-error">{{ state.message() }}</p>
        }
      } @else {
        <p role="status">Loading the provider…</p>
      }
    </section>
    <ptah-memory-index-progress />
  `,
})
export class EmbeddingProviderComponent {
  protected readonly state = inject(EmbeddingSettingsService);
  private readonly vscode = inject(VSCodeService);
  /** The host decides whether a paired device may store an embedding key. */
  protected readonly keyAvailable = computed(() =>
    this.vscode.isAvailableRemotely('embedder:key'),
  );
  protected readonly names = providerNames;
  protected readonly reasons = computed(() => reasons(this.keyAvailable()));
  protected readonly options = (Object.keys(providerNames) as Provider[]).map(
    (value) => ({ value, label: providerNames[value] }),
  );
  /** The model memory and code search use now: the built-in model, or the saved provider and its model once active. */
  protected readonly inUse = computed(() => {
    const saved = this.state.settings();
    if (!saved) return null;
    const provider = saved.effectiveProvider;
    const name = providerNames[provider];
    return provider !== 'local' && saved.config.providerId === provider
      ? `${name} · ${saved.config.model}`
      : name;
  });
  protected readonly draft = linkedSignal(
    () => this.state.selection()?.config ?? defaults.local,
  );
  protected readonly destination = computed(() => destination(this.draft()));
  protected readonly allow = linkedSignal({
    source: this.draft,
    computation: () => false,
  });
  protected readonly needsSave = computed(() => {
    const saved = this.state.settings();
    return (
      this.draft() !== this.state.selection()?.config ||
      (!!saved?.consentRequired && !saved.optedIn)
    );
  });
  protected readonly validDimension = computed(() => {
    const form = this.draft();
    return (
      form.providerId === 'local' ||
      (Number.isSafeInteger(form.dimension) &&
        form.dimension >= 32 &&
        form.dimension <= 4096)
    );
  });
  protected readonly canSave = computed(() => {
    const form = this.draft();
    const target = this.destination();
    return (
      this.needsSave() &&
      !this.state.saving() &&
      (form.providerId === 'local' ||
        (!!target &&
          (!target.hosted || this.allow()) &&
          !!form.model.trim() &&
          this.validDimension()))
    );
  });

  choose(provider: Provider | null): void {
    if (provider && provider !== this.draft().providerId)
      this.draft.set(defaults[provider]);
  }

  protected edit(fields: {
    model?: string;
    dimension?: number;
    endpoint?: string;
    rerankModel?: string;
  }): void {
    const form = this.draft();
    if (form.providerId === 'local') return;
    if (form.providerId === 'openai-compat') {
      const { endpoint, model, dimension } = { ...form, ...fields };
      this.draft.set({
        providerId: form.providerId,
        endpoint,
        model,
        dimension,
      });
    } else this.draft.set({ ...form, ...fields });
  }

  protected cancel(): void {
    this.draft.set(this.state.selection()?.config ?? defaults.local);
    this.allow.set(false);
    this.state.message.set('');
  }

  protected revoke(): void {
    this.allow.set(false);
    void this.state.configure(defaults.local, false);
  }

  protected save(): void {
    if (!this.canSave()) return;
    const form = this.draft();
    const target = this.destination();
    if (form.providerId === 'local') return this.revoke();
    if (!target) return;
    const base = {
      endpoint: target.endpoint,
      model: form.model.trim(),
      dimension: form.dimension,
    };
    const rerankModel = form.rerankModel?.trim();
    this.allow.set(false);
    void this.state.configure(
      form.providerId === 'openai-compat'
        ? { ...base, providerId: form.providerId }
        : {
            ...base,
            providerId: form.providerId,
            ...(rerankModel ? { rerankModel } : {}),
          },
      target.hosted,
    );
  }
}
