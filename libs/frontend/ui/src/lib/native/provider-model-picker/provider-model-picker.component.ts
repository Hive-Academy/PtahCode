/**
 * ProviderModelPickerComponent — a domain-free provider + model selector.
 *
 * Two `<select>`s: one over the merged provider registry
 * (`getAllAnthropicProviders()` — built-ins PLUS user-defined), one over
 * whatever the injected {@link PROVIDER_MODELS_LOADER} returns for the chosen
 * provider. Both carry an explicit "inherit" sentinel (`''`) so a consumer can
 * express "whatever the host's active provider is" without inventing a magic
 * id.
 *
 * WHY IT LIVES IN `libs/frontend/ui`. It was extracted from the Electron-only
 * Memory tab because the Skills tab needs four instances of it and ships to
 * the VS Code webview as well. Forking would have stranded VS Code users on a
 * divergent copy. The price of living here is the boundary rule described on
 * {@link PROVIDER_MODELS_LOADER}: no `type:core` import, hence the injected
 * loader.
 *
 * PROVIDER-AGNOSTIC BY CONSTRUCTION. There is no provider id anywhere in this
 * file. The provider list comes from the registry, the default-model label
 * names the tier alias used at runtime, and the tool-use warning
 * comes from `ProviderModelInfo.supportsToolUse`. Adding a provider to the
 * registry is the whole integration.
 *
 * EXTENSION SURFACE (TASK_2026_523 batch C). Everything a host composition
 * needs arrives as INPUTS or a PUBLIC METHOD — never a service, which would
 * break the `type:ui` boundary the loader port already obeys:
 * - {@link fixedProvider} pins the provider (rendered as text, no select);
 * - {@link extraProviders} appends externally supplied identities (CLI
 *   agents, draft connections) after the registry, deduped by id;
 * - {@link refreshProviders} re-reads the registry + extras;
 * - {@link refreshCatalog} re-runs the model load (the error row offers a
 *   Retry wired to it);
 * - {@link disabled} disables the whole control;
 * - the trailing content slot takes a host-rendered scope row;
 * - {@link searchable} (TASK_2026_555, D12) swaps the model `<select>` for an
 *   internal type-to-filter field; off by default.
 * Tool-use is surfaced in both modes: a per-option marker and a
 * "`N` models · `M` support tool use" summary line.
 * A model id absent from the loaded catalogue stays selectable and renders
 * "`<id>` · not in current catalog".
 *
 * @example
 * ```html
 * <ptah-provider-model-picker
 *   label="Archaeologist lane"
 *   [provider]="lane().provider"
 *   [model]="lane().model"
 *   [defaultTier]="lane().defaultTier"
 *   [requiresToolUse]="lane().toolUse === 'required'"
 *   (selectionChange)="patchLane($event)"
 * />
 * ```
 */
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  type OnDestroy,
} from '@angular/core';
import {
  getAllAnthropicProviders,
  getAnthropicProvider,
  type ProviderModelInfo,
  type ProviderModelTier,
} from '@ptah-extension/shared';

import { ProviderMarkComponent } from '../provider-mark/provider-mark.component';
import { PtahRichSelectComponent } from '../../form-controls/rich-select/rich-select.component';
import type { PtahSelectOption } from '../../form-controls/rich-select/rich-select.types';
import { PROVIDER_MODELS_LOADER } from './provider-models-loader.port';
import { ProviderModelsNoticeComponent } from './provider-models-notice.component';
import { isProcessDump, savedModelListNotice } from './saved-model-list-notice';
import {
  ProviderModelSearchFieldComponent,
  type ProviderModelSearchOption,
} from './provider-model-search-field.component';

/** Emitted by {@link ProviderModelPickerComponent.selectionChange}. */
export interface ProviderModelSelection {
  /** Registry provider id, or `''` meaning "inherit the active provider". */
  readonly provider: string;
  /** Model id, or `''` meaning "use the provider's default tier". */
  readonly model: string;
}

/**
 * An externally supplied provider identity (plan Decision 4): a connection or
 * CLI agent the host knows about that is not in the merged registry.
 */
export interface ProviderIdentityOption {
  readonly id: string;
  readonly name: string;
}

interface ProviderOption {
  readonly id: string;
  readonly name: string;
  readonly notice?: string;
  /** Shown but not selectable: a provider this consumer cannot run on. */
  readonly disabled?: boolean;
}

const INHERIT_PROVIDER_LABEL = 'Active provider (default)';

/** Suffix on a pinned provider the consumer excludes (`excludedProviders`). */
const EXCLUDED_PROVIDER_SUFFIX = ' (not supported here)';

/**
 * Per-option tool-use marker in the native `<select>`. An `<option>` renders
 * text only, so the marker is a text suffix; the searchable field renders a
 * badge instead. Only models the catalogue reports as tool-capable get it.
 */
const TOOL_USE_OPTION_SUFFIX = ' · tool use';

/**
 * Characters of prompt budget suggested per token of context window.
 *
 * Half the window is left for the model's own reply and the surrounding
 * harness, and English/code averages roughly four characters per token —
 * so `contextLength / 2 * 4`. Deliberately a suggestion rendered as a hint,
 * never an enforced cap: the picker does not own the consumer's limit.
 */
const SUGGESTED_CHARS_PER_CONTEXT_TOKEN = 2;

const MODEL_LOAD_FAILED = 'Could not load models for this provider.';

/** One short sentence for the page. A probe dump becomes the fixed status. */
function visibleLoadError(raw: string): string {
  const line = raw.split(/\r?\n/, 1)[0]?.trim() ?? '';
  if (!line || isProcessDump(raw)) return MODEL_LOAD_FAILED;
  return line;
}

function buildDefaultModelLabel(
  providerId: string,
  tier: ProviderModelTier,
): string {
  if (!providerId) return `Default (active provider's ${tier} tier)`;
  const provider = getAnthropicProvider(providerId);
  return `Default (${provider?.name ?? providerId} ${tier} tier)`;
}

@Component({
  selector: 'ptah-provider-model-picker',
  standalone: true,
  imports: [
    ProviderMarkComponent,
    PtahRichSelectComponent,
    ProviderModelSearchFieldComponent,
    ProviderModelsNoticeComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="min-w-0 break-words rounded-md border border-base-300 bg-base-100"
      [attr.aria-disabled]="disabled() || null"
    >
      <header
        class="border-b border-base-300 px-3 py-2 text-sm font-semibold text-base-content"
        [class.pr-12]="richSelect()"
        data-testid="provider-model-picker-label"
      >
        {{ label() }}
      </header>

      <div
        class="grid grid-cols-1 gap-2 p-3"
        [class.sm:grid-cols-2]="!richSelect()"
      >
        @if (fixedProvider(); as fixedId) {
          <div class="flex flex-col gap-1">
            <span class="text-xs font-medium text-base-content-muted"
              >Provider</span
            >
            <span
              class="flex h-8 min-h-8 items-center gap-2 rounded-lg border border-surface-border bg-surface-0 px-2 text-sm text-base-content"
              data-testid="provider-model-picker-fixed-provider"
            >
              <ptah-provider-mark [providerId]="fixedId" fallback="Bot" />
              <span class="min-w-0 truncate">{{ fixedProviderName() }}</span>
            </span>
            <span class="sr-only"
              >{{ providerAriaLabel() }}: {{ fixedProviderName() }}</span
            >
          </div>
        } @else if (richSelect()) {
          <div class="flex min-w-0 flex-col gap-1">
            <span class="text-xs font-medium text-base-content-muted">Provider</span>
            <div class="flex min-w-0 items-center gap-2">
              <ptah-provider-mark [providerId]="displayProviderId()" fallback="Bot" />
              <ptah-select
                class="min-w-0 flex-1"
                data-testid="provider-model-picker-provider"
                [label]="providerAriaLabel()"
                [options]="richProviderOptions()"
                [value]="selectedProvider()"
                [disabled]="disabled()"
                (valueChange)="selectProvider($event ?? '')"
              />
            </div>
          </div>
        } @else {
          <label class="flex flex-col gap-1">
            <span class="text-xs font-medium text-base-content-muted"
              >Provider</span
            >
            <span class="flex min-w-0 items-center gap-2">
              <ptah-provider-mark
                [providerId]="displayProviderId()"
                fallback="Bot"
              />
              <select
                class="select select-sm h-8 min-h-8 min-w-0 flex-1 rounded-lg border border-surface-border bg-surface-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[oklch(var(--s))] aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                data-testid="provider-model-picker-provider"
                [value]="selectedProvider()"
                [attr.aria-disabled]="disabled() ? 'true' : null"
                [attr.aria-label]="providerAriaLabel()"
                (mousedown)="blockWhileDisabled($event)"
                (keydown)="blockWhileDisabled($event)"
                (change)="onProviderChange($event)"
              >
                <option value="" [selected]="selectedProvider() === ''">
                  {{ inheritProviderLabel() }}
                </option>
                @for (opt of providerOptions(); track opt.id) {
                  <option
                    [value]="opt.id"
                    [selected]="opt.id === selectedProvider()"
                    [disabled]="opt.disabled === true"
                  >
                    {{ opt.name }}{{ opt.notice ? ' · ' + opt.notice : '' }}
                  </option>
                }
              </select>
            </span>
          </label>
        }

        @if (richSelect()) {
          <div class="flex min-w-0 flex-col gap-1">
            <span class="text-xs font-medium text-base-content-muted">Model</span>
            <ptah-select
              class="w-full min-w-0"
              data-testid="provider-model-picker-model"
              [label]="modelAriaLabel()"
              [options]="richModelOptions()"
              [value]="selectedModelId()"
              [disabled]="modelsLoading() || modelEditsDisabled()"
              [searchable]="true"
              searchPlaceholder="Search models…"
              (valueChange)="selectModel($event ?? '')"
            />
          </div>
        } @else if (searchable()) {
          <div class="flex flex-col gap-1">
            <span class="text-xs font-medium text-base-content-muted"
              >Model</span
            >
            <ptah-provider-model-search-field
              [options]="modelOptions()"
              [selectedId]="selectedModelId()"
              [defaultLabel]="defaultModelLabel()"
              [disabled]="modelsLoading() || modelEditsDisabled()"
              [ariaLabel]="modelAriaLabel()"
              (modelSelected)="selectModel($event)"
            />
          </div>
        } @else {
          <label class="flex flex-col gap-1">
            <span class="text-xs font-medium text-base-content-muted"
              >Model</span
            >
            <select
              class="select select-sm h-8 min-h-8 rounded-lg border border-surface-border bg-surface-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[oklch(var(--s))] aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
              data-testid="provider-model-picker-model"
              [value]="selectedModelId()"
              [disabled]="modelsLoading() || !!fallbackProviderId()"
              [attr.aria-disabled]="disabled() ? 'true' : null"
              [attr.aria-label]="modelAriaLabel()"
              (mousedown)="blockWhileDisabled($event)"
              (keydown)="blockWhileDisabled($event)"
              (change)="onModelChange($event)"
            >
              <option value="" [selected]="selectedModelId() === ''">
                {{ defaultModelLabel() }}
              </option>
              @for (m of modelOptions(); track m.id) {
                <option [value]="m.id" [selected]="m.id === selectedModelId()">
                  {{ m.name }}{{ m.supportsToolUse ? toolUseOptionSuffix : '' }}
                </option>
              }
            </select>
          </label>
        }
      </div>

      @if (richSelect() && modelsLoading()) {
        <p class="px-3 pb-2 text-xs text-base-content-muted" role="status">
          Loading models…
        </p>
      } @else if (toolUseSummary(); as summary) {
        <p class="px-3 pb-2">
          <span
            class="inline-flex items-center gap-1 rounded-full border border-info/40 bg-info/10 px-2 py-0.5 text-xs text-base-content"
            data-testid="provider-model-picker-tooluse-summary"
          >
            <!-- Colour on the icon and border only; the label stays base-content (deviation 6, AA). -->
            <svg
              class="h-3 w-3 text-info"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              aria-hidden="true"
            >
              <path
                d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"
              />
            </svg>
            {{ summary }}
          </span>
        </p>
      } @else if (emptyCatalogue()) {
        <p
          class="px-3 pb-2 text-xs text-base-content-muted"
          data-testid="provider-model-picker-empty"
        >
          No models available from this provider.
        </p>
      }

      @if (toolUseWarning()) {
        <p
          class="px-3 pb-2 text-xs text-warning"
          role="alert"
          data-testid="provider-model-picker-tooluse-warning"
        >
          {{ toolUseWarning() }}
        </p>
      }

      @if (contextHint(); as hint) {
        <p
          class="px-3 pb-2 text-xs text-base-content-muted"
          data-testid="provider-model-picker-context-hint"
        >
          {{ hint }}
        </p>
      }

      @if (modelsError(); as err) {
        <div class="flex flex-wrap items-center gap-2 px-3 pb-2">
          <p
            class="min-w-0 text-xs text-error [overflow-wrap:anywhere]"
            role="alert"
            data-testid="provider-model-picker-error"
          >
            {{ err }}
          </p>
          <button
            type="button"
            class="btn btn-ghost btn-sm min-h-9 text-base-content"
            data-testid="provider-model-picker-retry"
            [disabled]="disabled()"
            (click)="refreshCatalog()"
          >
            Retry
          </button>
        </div>
      } @else if (modelsNotice(); as notice) {
        <ptah-provider-models-notice
          class="px-3 pb-2"
          testId="provider-model-picker-notice"
          [notice]="notice"
          [disabled]="disabled()"
          (retry)="refreshCatalog()"
        />
      }

      @if (!modelEditsDisabled()) {
        <details
          class="px-3 pb-2"
          data-testid="provider-model-picker-manual-entry"
        >
          <summary class="cursor-pointer text-xs text-base-content-muted">
            Not listed? Enter a model ID
          </summary>
          <div class="mt-2 flex flex-wrap items-center gap-2">
            <input
              type="text"
              class="input input-sm h-8 min-h-8 w-full min-w-0 flex-1 rounded-lg border border-surface-border bg-surface-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[oklch(var(--s))]"
              data-testid="provider-model-picker-manual-input"
              [value]="manualDraft()"
              [disabled]="!displayProviderId()"
              [attr.aria-label]="manualModelAriaLabel()"
              placeholder="Model ID, e.g. vendor/model-name"
              (input)="onManualDraftInput($event)"
            />
            <button
              type="button"
              class="btn btn-outline btn-sm min-h-9"
              data-testid="provider-model-picker-manual-apply"
              [disabled]="manualApplyDisabled()"
              (click)="applyManualModel()"
            >
              Use model ID
            </button>
          </div>
          @if (!displayProviderId()) {
            <p class="mt-1 text-xs text-base-content-muted">
              Choose a provider first — the model ID belongs to it.
            </p>
          }
        </details>
      }

      <!-- Content slot: the host projects its scope/provenance row here. -->
      <ng-content />
    </section>
  `,
  styles: [
    `
      :host {
        display: block;
      }
    `,
  ],
})
export class ProviderModelPickerComponent implements OnDestroy {
  private readonly loader = inject(PROVIDER_MODELS_LOADER);

  /** Registry provider id, or `''` to inherit the host's active provider. */
  readonly provider = input<string>('');

  /** Model id, or `''` to use the provider's default tier. */
  readonly model = input<string>('');

  /**
   * The host's effective route for a blank provider draft. Undefined preserves the
   * loader's legacy fallback. Null means there is no eligible inherited route.
   */
  readonly inheritedProvider = input<ProviderIdentityOption | null | undefined>(
    undefined,
  );

  /** Use the shared CDK-backed provider select and searchable model select. */
  readonly richSelect = input(false);

  /** Section heading. Also seeds the two `aria-label`s. */
  readonly label = input<string>('Model');

  /**
   * Tier the backend falls back to when no model is pinned. Only affects the
   * sentinel option's label — the component never sends a tier anywhere.
   */
  readonly defaultTier = input<ProviderModelTier>('haiku');

  /**
   * Set when the consumer's workload cannot run without tool use (a lane
   * declaring `toolUse: 'required'`). Turns the tool-use mismatch into a
   * visible warning instead of a run that loops to timeout (risk R6).
   */
  readonly requiresToolUse = input<boolean>(false);

  /**
   * Fixed-provider mode (plan Decision 4): when non-empty, the provider
   * select is replaced by static text naming this provider and every
   * selection is emitted against it. Wins over {@link provider} when both
   * are set.
   */
  readonly fixedProvider = input<string>('');

  /** Catalog provider while the host's saved selection is unavailable. */
  readonly savedProviderFallback = input<string>('');

  /**
   * Externally supplied identities (connections, CLI agents) appended after
   * the registry options, deduped by id with the registry winning. Rendered
   * only when the control is not in fixed-provider mode.
   */
  readonly extraProviders = input<readonly ProviderIdentityOption[]>([]);

  /** When supplied, only these connections can be selected. */
  readonly connectedProviders = input<readonly ProviderIdentityOption[]>();

  private readonly unavailableProvider = computed(() => {
    const connected = this.connectedProviders();
    const pinned = this.fixedProvider() || this.provider();
    return connected !== undefined && !!pinned && !connected.some(({ id }) => id === pinned);
  });

  /**
   * Provider ids this consumer cannot run on. They stay listed with a reason
   * and are disabled, so a connected
   * provider the role cannot use is explained instead of silently missing.
   * The provider currently pinned by the inputs stays shown as the selected
   * value, also disabled, so the control reports its own configuration but
   * the value cannot be chosen again. A selection of an excluded id is
   * refused. The host is responsible for blocking a save of a pinned value.
   * Default `[]` excludes nothing.
   */
  readonly excludedProviders = input<readonly string[]>([]);

  /** Option label text for excluded providers, keyed by provider id. */
  readonly excludedProviderReasons = input<Readonly<Record<string, string>>>({});

  /** Option hints for eligible providers, in display order, keyed by provider id. */
  readonly providerNotices = input<Readonly<Record<string, readonly string[]>>>({});

  /**
   * Whole-control disabled state: both selects, the manual-entry disclosure
   * (hidden entirely) and the Retry action.
   */
  readonly disabled = input<boolean>(false);

  /**
   * Opt-in type-to-filter model control (D12). When `true`, the model
   * `<select>` is replaced by an internal search field that filters the
   * catalogue by name or id (capped at 50 rows). Default `false` keeps the
   * native `<select>` exactly as before — Settings opts in; the Memory and
   * Thoth Skills consumers do not.
   */
  readonly searchable = input<boolean>(false);

  /** Fires on every user edit of either select, with both current values. */
  readonly selectionChange = output<ProviderModelSelection>();

  protected readonly inheritProviderLabel = computed(() => {
    const inherited = this.inheritedProvider();
    return inherited ? `${inherited.name} (inherited)` : INHERIT_PROVIDER_LABEL;
  });
  protected readonly toolUseOptionSuffix = TOOL_USE_OPTION_SUFFIX;

  /**
   * Registry + externally supplied options. The registry accessor itself is
   * module-global mutable state (user-defined providers merge into it), so
   * this computed ALSO reads {@link _registryVersion}: without a dependency
   * on that signal, a host that changed the registry would never re-render
   * the list until some other input moved.
   */
  protected readonly providerOptions = computed<readonly ProviderOption[]>(
    () => {
      void this._registryVersion();
      const connected = this.connectedProviders();
      const registry = (connected ?? getAllAnthropicProviders()).map((p) => ({
        id: p.id,
        name: p.name,
      }));
      const known = new Set(registry.map((r) => r.id));
      const supplied: ProviderOption[] = [];
      for (const extra of connected === undefined ? this.extraProviders() : []) {
        if (extra.id === '' || known.has(extra.id)) continue;
        known.add(extra.id);
        supplied.push({ id: extra.id, name: extra.name });
      }
      const all = [...registry, ...supplied];
      const excluded = this.excludedProviders();
      const reasons = this.excludedProviderReasons();
      const notices = this.providerNotices();
      const unavailable = this.unavailableProvider();
      const pinned = this.fixedProvider() || this.provider();
      if ((excluded.length > 0 || unavailable) && pinned && !known.has(pinned)) {
        all.push({
          id: pinned,
          name: unavailable ? (getAnthropicProvider(pinned)?.name ?? pinned) : pinned,
        });
      }

      return all.map((opt): ProviderOption => {
        const missingConnection = unavailable && opt.id === pinned;
        const defaultSuffix = missingConnection ? ' (unavailable)' : EXCLUDED_PROVIDER_SUFFIX;
        if (excluded.includes(opt.id)) {
          const reason = Object.hasOwn(reasons, opt.id) ? reasons[opt.id] : '';
          return {
            id: opt.id,
            name: opt.name + (reason ? ` (${reason})` : defaultSuffix),
            disabled: true,
          };
        }
        if (missingConnection) return { ...opt, name: opt.name + defaultSuffix };
        const notice = Object.hasOwn(notices, opt.id) ? notices[opt.id]?.join(' · ') : '';
        return notice ? { ...opt, notice } : opt;
      });
    },
  );

  /** Display name of the fixed provider, or the raw id when unknown. */
  protected readonly fixedProviderName = computed<string>(() => {
    const id = this.fixedProvider();
    if (!id) return '';
    return this.providerOptions().find((o) => o.id === id)?.name ?? id;
  });

  private readonly _provider = signal<string>('');
  private readonly _model = signal<string>('');
  private readonly _models = signal<readonly ProviderModelInfo[]>([]);
  private readonly _modelsLoading = signal<boolean>(false);
  private readonly _modelsError = signal<string | null>(null);
  /** Set when the host answered with the saved list instead of a live one. */
  private readonly _modelsNotice = signal<string | null>(null);
  /** A load for the current provider has finished (before the first one, nothing is known). */
  private readonly _modelsLoaded = signal<boolean>(false);
  private readonly _manualDraft = signal<string>('');
  private readonly _registryVersion = signal(0);

  protected readonly models = this._models.asReadonly();
  /** Hosts can defer focus until the enabled model combobox can receive it. */
  readonly modelsLoading = this._modelsLoading.asReadonly();
  protected readonly modelsError = this._modelsError.asReadonly();
  protected readonly modelsNotice = this._modelsNotice.asReadonly();

  /**
   * What the two `<select>`s render as selected — deliberately the INTERNAL
   * state, not the raw inputs.
   *
   * Both are also mirrored onto each `<option>`'s `selected` property. A lone
   * `[value]` on the `<select>` is applied in the same update pass that
   * materialises the `@for` options, and a browser silently drops a `<select>`
   * value matching no existing option; since the bound expression never
   * changes afterwards, Angular never re-applies it. The result was a lane
   * pinned to a real provider rendering as "Active provider (default)" — the
   * control misreporting its own configuration. `[selected]` on the options
   * has no such ordering hazard: an option carries its selectedness with it
   * when it is inserted into the select. This is the same pairing the settings
   * selects already use (`voice-config`, `elevenlabs-panel`).
   *
   * Reading internal state rather than the inputs also keeps the rendered
   * control in agreement with what {@link selectionChange} would emit for a
   * host that does not write the selection back.
   */
  protected readonly selectedProvider = this._provider.asReadonly();
  protected readonly selectedModelId = this._model.asReadonly();

  protected readonly fallbackProviderId = computed(() =>
    !this.fixedProvider() && this._provider() === this.provider()
      ? this.savedProviderFallback()
      : '',
  );

  protected readonly displayProviderId = computed(
    () => this.fallbackProviderId() || this._provider() || this.inheritedProvider()?.id || '',
  );

  protected readonly modelEditsDisabled = computed(
    () => this.disabled() || !!this.fallbackProviderId() ||
      (this.unavailableProvider() && this._provider() === this.provider()),
  );

  protected readonly richProviderOptions = computed<readonly PtahSelectOption<string>[]>(
    () => [
      { value: '', label: this.inheritProviderLabel() },
      ...this.providerOptions().map(({ id, name, disabled, notice }) => ({
        value: id,
        label: name,
        disabled: disabled === true,
        ...(notice ? { description: notice } : {}),
      })),
    ],
  );

  protected readonly richModelOptions = computed<readonly PtahSelectOption<string>[]>(
    () => [
      { value: '', label: this.defaultModelLabel() },
      ...this.modelOptions().map(({ id, name, supportsToolUse }) => ({
        value: id,
        label: supportsToolUse ? `${name}${TOOL_USE_OPTION_SUFFIX}` : name,
        keywords: [id],
      })),
    ],
  );

  /**
   * Catalogue options for the model select, with one extra entry prepended
   * when the pinned model id is absent from the loaded catalogue. The extra
   * keeps a host-pinned or manually entered id visible and re-selectable —
   * without it, the browser drops the select's value and the control silently
   * misreports the pin. The label preserves the existing
   * "`<id>` · not in current catalog" display.
   */
  protected readonly modelOptions = computed<
    readonly ProviderModelSearchOption[]
  >(() => {
    const options = this._models().map((m) => ({
      id: m.id,
      name: m.name,
      supportsToolUse: m.supportsToolUse,
    }));
    const pinned = this._model();
    if (pinned && !options.some((o) => o.id === pinned)) {
      return [
        {
          id: pinned,
          name: `${pinned} · not in current catalog`,
          supportsToolUse: null,
        },
        ...options,
      ];
    }
    return options;
  });

  /**
   * Always-on catalogue summary (#38): "`N` models · `M` support tool use",
   * counted over the loaded catalogue only (a pinned out-of-catalogue id is
   * not evidence either way). Null while the catalogue is empty, and while a
   * load is in flight.
   */
  protected readonly toolUseSummary = computed<string | null>(() => {
    if (this._modelsLoading()) return null;
    const models = this._models();
    if (models.length === 0) return null;
    const capable = models.filter((m) => m.supportsToolUse).length;
    const unknown = models.filter(
      (m) => !m.supportsToolUse && m.toolUseUnknown === true,
    ).length;
    const noun = models.length === 1 ? 'model' : 'models';
    const count = `${models.length} ${noun}`;
    if (unknown === models.length) return `${count} · tool use unknown`;
    const verb = capable === 1 ? 'supports' : 'support';
    const summary = `${count} · ${capable} ${verb} tool use`;
    return unknown ? `${summary} · ${unknown} unknown` : summary;
  });

  /** A completed, successful provider catalogue may genuinely contain no models. */
  protected readonly emptyCatalogue = computed(
    () =>
      this._modelsLoaded() &&
      !this._modelsLoading() &&
      this._modelsError() === null &&
      this._models().length === 0,
  );

  protected readonly defaultModelLabel = computed(() =>
    buildDefaultModelLabel(this.displayProviderId(), this.defaultTier()),
  );

  protected readonly providerAriaLabel = computed(
    () => `${this.label()} provider`,
  );
  protected readonly modelAriaLabel = computed(() => `${this.label()} model`);
  protected readonly manualModelAriaLabel = computed(
    () => `${this.label()} model ID`,
  );

  /** Current text of the manual-entry input. */
  protected readonly manualDraft = this._manualDraft.asReadonly();

  protected readonly manualApplyDisabled = computed(
    () =>
      this.modelEditsDisabled() || this._manualDraft().trim() === '' || !this.displayProviderId(),
  );

  /** The loaded entry for the pinned model, when the catalogue knows it. */
  private readonly selectedModel = computed<ProviderModelInfo | null>(() => {
    const id = this._model();
    if (!id) return null;
    return this._models().find((m) => m.id === id) ?? null;
  });

  /**
   * Non-null when a tool-use-requiring consumer has pinned a model the
   * provider reports as tool-use incapable. Silent otherwise — including when
   * the catalogue has not loaded the model, since absence is not evidence.
   */
  protected readonly toolUseWarning = computed<string | null>(() => {
    if (!this.requiresToolUse()) return null;
    const selected = this.selectedModel();
    if (!selected || selected.supportsToolUse) return null;
    return `${selected.name} does not report tool-use support. This selection needs a tool-capable model.`;
  });

  /** Suggested prompt budget derived from the pinned model's context window. */
  protected readonly contextHint = computed<string | null>(() => {
    const selected = this.selectedModel();
    const contextLength = selected?.contextLength ?? 0;
    if (contextLength <= 0) return null;
    const suggested = contextLength * SUGGESTED_CHARS_PER_CONTEXT_TOKEN;
    return `Context window ${contextLength.toLocaleString('en-US')} tokens — suggested max input ~${suggested.toLocaleString('en-US')} characters.`;
  });

  /**
   * Monotonic counter that makes model loads last-write-wins. Switching
   * provider twice quickly must not let the first (slower) response overwrite
   * the second one's catalogue.
   */
  private loadGeneration = 0;

  /**
   * The provider whose catalogue is loaded or in flight. A model-only input
   * change, and the parent echoing a provider this control just selected,
   * must not start another `listModels` round trip.
   */
  private catalogueProvider: string | null | undefined;

  constructor() {
    effect(() => {
      this._provider.set(this.fixedProvider() || this.provider());
      this._model.set(this.model());
    });
    effect(() => {
      const providerId = this.catalogueId();
      if (this.catalogueProvider === providerId) return;
      untracked(() => void this.loadModels(providerId));
    });
  }

  ngOnDestroy(): void {
    ++this.loadGeneration;
  }

  /**
   * A disabled picker (a save runs) keeps its selects focusable, `aria-disabled` rather than native `disabled`, so the
   * select the user just changed keeps focus and Esc still reaches the popover or drawer (TASK_2026_555 Batch 54.1).
   * Opening it and changing it with keys are refused; Tab and Esc still work.
   */
  protected blockWhileDisabled(event: Event): void {
    if (!this.disabled()) return;
    if (
      event instanceof KeyboardEvent &&
      (event.key === 'Tab' || event.key === 'Escape')
    )
      return;
    event.preventDefault();
  }

  protected onProviderChange(event: Event): void {
    const select = event.target as HTMLSelectElement;
    if (this.disabled()) {
      select.value = this.selectedProvider();
      return;
    }
    this.selectProvider(select.value);
    // A refused selection (an excluded provider) leaves the native control on the kept value.
    if (select.value !== this.selectedProvider()) select.value = this.selectedProvider();
  }

  protected selectProvider(value: string): void {
    if (this.disabled() || value === this._provider()) return;
    // An excluded provider is display-only: a synthetic change must not emit it.
    if (value !== '' && this.excludedProviders().includes(value)) return;
    this._provider.set(value);
    // A model id from the previous provider is meaningless here.
    this._model.set('');
    this._manualDraft.set('');
    const providerId = this.catalogueId();
    if (providerId !== this.catalogueProvider) void this.loadModels(providerId);
    this.emit();
  }

  protected onModelChange(event: Event): void {
    const select = event.target as HTMLSelectElement;
    if (this.modelsLoading() || this.modelEditsDisabled()) {
      select.value = this.selectedModelId();
      return;
    }
    this.selectModel(select.value);
  }

  /** Shared by the `<select>` and the searchable field. */
  protected selectModel(modelId: string): void {
    if (this.modelsLoading() || this.modelEditsDisabled()) return;
    this._model.set(modelId);
    this.emit();
  }

  protected onManualDraftInput(event: Event): void {
    this._manualDraft.set((event.target as HTMLInputElement).value);
  }

  /**
   * Applies the manually entered model id. It lands as the pinned selection
   * (rendered as "`<id>` · not in current catalog" until a catalogue load
   * knows it) and emits like any other selection.
   */
  protected applyManualModel(): void {
    if (this.manualApplyDisabled()) return;
    const id = this._manualDraft().trim();
    if (!id) return;
    this._model.set(id);
    this._manualDraft.set('');
    this.emit();
  }

  /**
   * Re-reads the provider registry and the supplied {@link extraProviders}.
   * Call this after the host merged user-defined providers into the registry —
   * the registry accessor is not signal-tracked, so the list does not refresh
   * on its own.
   */
  refreshProviders(): void {
    this._registryVersion.update((v) => v + 1);
  }

  /**
   * Re-runs the model catalogue load for the current provider. The error row
   * and the saved-list notice row each render a Retry wired to this.
   */
  refreshCatalog(): void {
    void this.loadModels(this.catalogueId());
  }

  private catalogueId(): string | null {
    const provider = this.displayProviderId();
    if (this.unavailableProvider() && this._provider() === this.provider() && !this.fallbackProviderId())
      return null;
    const hasRouteContext = this.inheritedProvider() !== undefined;
    if (!hasRouteContext) return provider;
    return provider && !this.excludedProviders().includes(provider) ? provider : null;
  }

  private emit(): void {
    this.selectionChange.emit({
      provider: this._provider(),
      model: this._model(),
    });
  }

  private async loadModels(providerId: string | null): Promise<void> {
    const generation = ++this.loadGeneration;
    if (this.catalogueProvider !== providerId) this._models.set([]);
    this.catalogueProvider = providerId;
    this._modelsLoading.set(providerId !== null);
    this._modelsLoaded.set(false);
    this._modelsError.set(null);
    this._modelsNotice.set(null);
    if (providerId === null) return;
    try {
      // `''` is this component's "inherit" sentinel, not a provider id; the
      // loader's own contract spells that case `undefined`.
      const result = await this.loader.listModels(providerId || undefined);
      if (generation !== this.loadGeneration) return;
      const models = result.models.filter(
        (model) => !isProcessDump(model.id) && !isProcessDump(model.name),
      );
      const dumped = models.length !== result.models.length;
      this._models.set(dumped ? [] : models);
      if (dumped) {
        this._modelsError.set(MODEL_LOAD_FAILED);
      } else if (result.error) {
        this._modelsError.set(visibleLoadError(result.error));
      } else {
        this._modelsNotice.set(savedModelListNotice(result));
      }
    } catch (error: unknown) {
      // degradation-audit: reported - shown to the user through _modelsError;
      // the model list is emptied. A stale load is dropped.
      if (generation !== this.loadGeneration) return;
      this._models.set([]);
      this._modelsError.set(
        error instanceof Error
          ? visibleLoadError(error.message)
          : 'Failed to load models',
      );
    } finally {
      if (generation === this.loadGeneration) {
        this._modelsLoading.set(false);
        this._modelsLoaded.set(true);
      }
    }
  }
}
