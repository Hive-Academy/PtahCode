import { connectionDisplayName } from '@ptah-extension/shared';
import {
  ANTHROPIC_DIRECT_PROVIDER_ID,
  CLAUDE_CLI_PROVIDER_ID,
  decideBackgroundAdmission,
  decideRoleAdmission,
  getAnthropicProvider,
  isGeminiConnectionId,
  providerRuntimeFor,
  retiredProviderSuccessor,
  claudeConnectionProviderId,
  type BackgroundAdmissionCause,
  type BackgroundDisclosureKey,
  type BackgroundEligibilityResult,
  type BackgroundRoleAdmissionDecision,
  type ProviderModelTier,
  type SetupPairState,
} from '@ptah-extension/shared';
import { credentialLabels } from '@ptah-extension/core';
import type {
  BackgroundSaveRejection,
  ProvidersBackgroundEligibilitySection,
  ProvidersConnection,
  ProvidersSettingsPatch,
  ProvidersSettingsSection,
  ProvidersSetupRowState,
} from '@ptah-extension/core';
import type { SettingScopeDisplay } from './setting-scope-row.component';

/**
 * Background-role rows (Batch 35, plan :765-774): the row derivation moved out of
 * `ProviderConsumerAssignmentsComponent` so the component only renders. Every function here is pure: the caller
 * passes in the state it read.
 */

/** Background model roles, including the separate decision model. */
export type BackgroundConsumerId =
  | 'setup'
  | 'memory-curator'
  | 'enhancement'
  | 'intern'
  | 'voice-refiner'
  | 'decision';

/** Roles that take a provider and model from the providers settings. */
export type ProviderConsumerId = Exclude<BackgroundConsumerId, 'decision'>;

export type SettingsPatchConsumerId = Exclude<ProviderConsumerId, 'setup'>;

/** Provider-assigned roles in display order. */
export const PROVIDER_CONSUMER_IDS: readonly ProviderConsumerId[] = [
  'setup',
  'memory-curator',
  'enhancement',
  'intern',
  'voice-refiner',
];

/** Every Background Model Roles row in display order. */
export const BACKGROUND_ROLE_IDS: readonly BackgroundConsumerId[] = [
  ...PROVIDER_CONSUMER_IDS,
  'decision',
];

/**
 * Translates stored model value to the picker sentinel.
 * model-resolver.ts:171 recognizes 'inherit' as the workspace default.
 * ProviderModelPickerComponent emits '' for that same sentinel.
 */
export function toPickerModel(model: string | undefined | null): string {
  return !model || model === 'inherit' ? '' : model;
}

/**
 * Translates picker selection to the backend stored model value.
 * ProviderModelPickerComponent emits '' for inherit.
 * The settings store persists the literal 'inherit'.
 */
export function toBackendEnhancementModel(model: string | undefined | null): string {
  return !model || model.trim() === '' ? 'inherit' : model.trim();
}

/** Human-readable provider name, falling back gracefully for custom/unregistered IDs. */
export function formatProviderDisplayName(id: string, connectionName?: string): string {
  const label = connectionDisplayName(id) ?? connectionName;
  if (label) return label;
  const meta = getAnthropicProvider(id);
  if (meta?.name) return meta.name;
  if (id.toLowerCase() === 'openai') return 'OpenAI';
  return id;
}

const ADMISSION_REASONS: Readonly<Record<BackgroundAdmissionCause, string>> = {
  'phase-not-shipped': 'background roles are not available yet',
  'deferred-provider': 'planned for a later phase',
  'approved-exception': 'this provider is unavailable for this role',
  'unsupported-on-host': 'the background runtime is unavailable on this host',
  'not-installed': 'the provider CLI is not installed',
  disconnected: 'the provider is disconnected',
  'signed-out': 'the provider is signed out',
  'stale-credentials': 'the provider credentials have expired',
};

const DISCLOSURE_COPY: Readonly<Record<BackgroundDisclosureKey, string>> = {
  'tools-off-reads-workspace':
    'In tools-off runs, the CLI can read workspace files with its built-in tools. Ptah refuses every edit, command and mode change it asks for.',
  'vendor-retains-history':
    'This CLI keeps its own local history of the prompt. Ptah cannot remove it.',
  'not-verified': 'Not verified on a real install.',
  'native-automatic-mode':
    'Runs unattended in the provider’s automatic mode with no permission gating. Steps with tools can read and write workspace files.',
  'checked-on-open': 'Sign-in is checked when the job starts.',
};

const AVAILABILITY_UNCHECKED: BackgroundRoleAdmissionDecision = {
  selectable: false,
  saveable: false,
  dispatchable: false,
  disclosures: [],
};

const SAVE_WITHOUT_ELIGIBILITY: BackgroundRoleAdmissionDecision = {
  ...AVAILABILITY_UNCHECKED,
  selectable: true,
  saveable: true,
};

function connectionId(id: string): string {
  return id === 'apiKey' || id === 'claudeCli' ? claudeConnectionProviderId(id) : id;
}

export function decideConsumerAdmission(
  role: ProviderConsumerId,
  providerId: string,
  eligibility: BackgroundEligibilityResult | null,
  isSavedPin = false,
  activeProvider = eligibility?.inherited[role]?.providerId ?? '',
): BackgroundRoleAdmissionDecision {
  if (isSavedPin && providerId === ANTHROPIC_DIRECT_PROVIDER_ID && eligibility) {
    // Legacy bare pins follow WorkspaceLlmResolver.disambiguateDirectAnthropic.
    // Probe as picker choices because disconnected saved pins remain selectable for display.
    const apiFirst = connectionId(activeProvider) === ANTHROPIC_DIRECT_PROVIDER_ID;
    const first = apiFirst ? ANTHROPIC_DIRECT_PROVIDER_ID : CLAUDE_CLI_PROVIDER_ID;
    const other = apiFirst ? CLAUDE_CLI_PROVIDER_ID : ANTHROPIC_DIRECT_PROVIDER_ID;
    const preferred = connectionAdmission(role, first, eligibility, false);
    if (preferred.selectable) return preferred;
    const fallback = connectionAdmission(role, other, eligibility, false);
    return fallback.selectable ? fallback : connectionAdmission(role, first, eligibility, true);
  }
  return connectionAdmission(role, connectionId(providerId), eligibility, isSavedPin);
}

function connectionAdmission(
  role: ProviderConsumerId,
  id: string,
  eligibility: BackgroundEligibilityResult | null,
  isSavedPin: boolean,
): BackgroundRoleAdmissionDecision {
  if (!eligibility) {
    return !id || (!credentialLabels(id) && providerRuntimeFor(id) === 'claude-sdk')
      ? SAVE_WITHOUT_ELIGIBILITY
      : AVAILABILITY_UNCHECKED;
  }
  const facts = Object.hasOwn(eligibility.facts, id)
    ? eligibility.facts[id]
    : undefined;
  const normalizedFacts = facts ?? {
    connection: 'disconnected',
    auth: 'signed-out',
    stale: false,
  };
  // A host that predates a role (Intern, Voice refiner) sends no cell for it: no entry, not a crash.
  const entries = (eligibility.roleCells[role] ?? []).map((cell) => {
    const byProvider = eligibility.cells[cell];
    return [
      cell,
      byProvider && Object.hasOwn(byProvider, id) ? byProvider[id] : undefined,
    ] as const;
  });
  if (role === 'setup') {
    return decideRoleAdmission(
      role,
      id,
      Object.fromEntries(entries.map(([cell, entry]) => [cell, entry?.cell])),
      normalizedFacts,
      Object.fromEntries(entries.map(([cell, entry]) => [cell, entry?.host])),
      isSavedPin,
    );
  }
  const entry = entries[0]?.[1];
  return decideBackgroundAdmission({
    role,
    providerId: id,
    cell: entry?.cell,
    host: entry?.host,
    facts: normalizedFacts,
    isSavedPin,
  });
}

function retiredProviderMessage(
  role: ProviderConsumerId,
  provider: string,
  eligibility: BackgroundEligibilityResult | null,
): string | null {
  const successor = retiredProviderSuccessor(provider);
  if (!successor) return null;
  const retired = `${provider} is a retired provider ID.`;
  return decideConsumerAdmission(role, successor.id, eligibility).selectable
    ? `${retired} Choose ${successor.name} or another provider.`
    : `${retired} Choose another provider.`;
}

function admissionReason(
  role: ProviderConsumerId,
  provider: string,
  eligibility: BackgroundEligibilityResult | null,
  decision: BackgroundRoleAdmissionDecision,
): string {
  if (!eligibility) return 'could not check availability';
  if (provider === 'gemini-api' && decision.reasonKey === 'signed-out')
    return 'the Gemini API key is unavailable';
  return retiredProviderMessage(role, provider, eligibility) ??
    (decision.reasonKey ? ADMISSION_REASONS[decision.reasonKey] : 'the provider is unavailable');
}

export function backgroundSaveRejectionMessage(rejection: BackgroundSaveRejection): string {
  const reason = rejection.cause
    ? ADMISSION_REASONS[rejection.cause]
    : rejection.code === 'AUTH_REQUIRED'
      ? 'the provider needs to be signed in'
      : rejection.code === 'MODEL_NOT_AVAILABLE'
        ? 'the provider or model is unavailable'
        : 'the provider or model was refused';
  const step = rejection.blockingCell === 'setup-tools'
    ? ' for Setup steps with tools'
    : rejection.blockingCell === 'setup-tools-off' ? ' for Setup tools-off steps' : '';
  return `Could not save${step}: ${reason}.`;
}

/** One background-consumer row descriptor for view rendering. */
export interface BackgroundConsumerRow {
  readonly id: ProviderConsumerId;
  readonly name: string;
  readonly helperCopy: string | null;
  readonly defaultTier: ProviderModelTier;
  readonly requiresToolUse: boolean;
  readonly provider: string;
  readonly model: string;
  readonly fallbackProvider: ReturnType<typeof inheritedConsumerProvider>;
  /** The full route in words, e.g. "Follows main agent → Claude · cli → Default (haiku tier)". */
  readonly resolvedSummary: string;
  /** The reassignment cell shows the effective provider and role model. */
  readonly cellLabel: string;
  /** True when the role has no provider of its own and runs on the main agent's route. */
  readonly followsMain: boolean;
  /** The Tier column: "{tier} tier" while the tier picks the model, else "direct model". */
  readonly tierLabel: string;
  readonly providerFieldName: string;
  readonly modelFieldName: string;
  readonly providerScope: SettingScopeDisplay;
  readonly modelScope: SettingScopeDisplay;
  /** True when a narrower layer than the default holds this key's value (the scope badge renders, D16). */
  readonly providerOverride: boolean;
  readonly modelOverride: boolean;
  /**
   * True when either key is not inherited (an override, or Mixed sources when the source is not known). Only then does
   * the row show its scope badges, inline after the Provider & model cell (D16; Gate V 36, V36-6: no Scope column).
   */
  readonly scopeShown: boolean;
  /** Status of the section this row reads from, as the state service reports it. */
  readonly sectionStatus: 'unloaded' | 'loading' | 'ready' | 'error';
  /**
   * True only when the backend returned data. `null` data means the section
   * has not loaded — an empty collection is a successful empty read. The row
   * renders a not-loaded state with its own retry until this is true.
   */
  readonly loaded: boolean;
  /** Which state-service section a retry re-reads. */
  readonly retryKey: 'setup' | 'memory' | 'enhancement' | 'intern' | 'voiceRefiner';
  /** Provider ids this role cannot run on: listed disabled in its picker and blocked by `providerReadiness`. */
  readonly unsupportedProviders: readonly string[];
  readonly excludedProviderReasons: Readonly<Record<string, string>>;
  readonly providerNotices: Readonly<Record<string, readonly string[]>>;
  readonly omittedProviders: readonly string[];
  readonly effectiveNotices: readonly string[];
  readonly inheritedId: string;
  readonly inheritedProvider: ReturnType<typeof inheritedConsumerProvider>;
  readonly readiness: ProviderReadiness | null;
}

export const ENHANCEMENT_HELPER_COPY =
  'Used for Enhance now on skills, agents, and commands.';

export const INTERN_HELPER_COPY =
  'Runs the local training-data intern as a CLI lane. Configured with a local or custom model.';

export const VOICE_REFINER_HELPER_COPY =
  'Cleans up voice-dictated prompts before they are submitted.';

/** The main agent's route as the summaries need it (`ProvidersSettingsStateService.route().data`). */
export interface ConsumerRouteInfo {
  readonly driverProviderId?: string | null;
  readonly resolvedAuthModality?: string | null;
}

const AUTH_MODALITY_LABELS: Readonly<Record<string, string>> = {
  'api-key': 'API key',
  oauth: 'OAuth',
  cli: 'CLI',
  local: 'Local',
};

type ConsumerConnections = readonly Pick<ProvidersConnection, 'id'>[];

export function inheritedConsumerProvider(route: ConsumerRouteInfo | null, _connections?: ConsumerConnections) {
  const id = route?.driverProviderId;
  if (!id) return null;
  const native = credentialLabels(id)?.usedBy ?? connectionDisplayName(id);
  if (native) return { id, name: native };
  const provider = formatProviderDisplayName(id);
  const modality = AUTH_MODALITY_LABELS[route.resolvedAuthModality ?? ''];
  return {
    id,
    name: modality && id !== 'claude-cli' ? `${provider} · ${modality}` : provider,
  };
}

/**
 * The provider Setup's "Active provider (default)" option stands for: the workspace provider that Setup's own
 * resolution reports (`wizard:get-setup-model`), not the main agent's route. While Setup follows the workspace the
 * RPC names that provider; once Setup is pinned it no longer reports the workspace provider, so the main route
 * identity stands in. `null` only when neither is known.
 */
export function setupInheritedProvider(
  state: SetupPairState | undefined,
  route: ConsumerRouteInfo | null,
  connections?: ConsumerConnections,
): { readonly id: string; readonly name: string } | null {
  const id =
    state?.kind === 'unset'
      ? state.effective.provider
      : (state?.kind === 'invalid' || state?.kind === 'unavailable') && state.source === 'workspace'
        ? state.provider
        : null;
  if (id) return { id, name: formatProviderDisplayName(id) };
  return inheritedConsumerProvider(route, connections);
}

/** A setting key's source as `ProvidersSettingsStateService.scopeEntry` reports it. */
export interface ScopeSource {
  readonly scope: SettingScopeDisplay;
  readonly hasOverride: boolean;
}

/** The scope source of a setting key, or `null` when unknown (`ProvidersSettingsStateService.scopeEntry`). */
export type ScopeLookup = (key: string) => ScopeSource | null | undefined;

/** One row's identity and where its values live. */
export interface ConsumerRowSpec {
  readonly id: ProviderConsumerId;
  readonly name: string;
  readonly helperCopy: string | null;
  readonly tier: ProviderModelTier;
  readonly toolUse: boolean;
  readonly provider: string;
  readonly model: string;
  readonly providerKey: string;
  readonly modelKey: string;
  readonly section: ProvidersSettingsSection<unknown>;
  readonly retryKey: BackgroundConsumerRow['retryKey'];
}

export function formatResolvedSummary(
  route: ConsumerRouteInfo | null,
  provider: string,
  model: string,
  defaultTier: ProviderModelTier,
  connections?: ConsumerConnections,
): string {
  const modelStr = model || `Default (${defaultTier} tier)`;
  if (!provider)
    return `Follows main agent → ${inheritedConsumerProvider(route, connections)?.name ?? 'Active provider'} → ${modelStr}`;
  return `${formatProviderDisplayName(provider)} · ${modelStr}`;
}

function makeRow(
  spec: ConsumerRowSpec,
  route: ConsumerRouteInfo | null,
  scopeOf: ScopeLookup,
  eligibility: BackgroundEligibilityResult | null,
  providerIds: readonly string[],
  workspaceProvider: ReturnType<typeof inheritedConsumerProvider>,
): BackgroundConsumerRow {
  const { id, name, provider, model, tier } = spec;
  // Provenance not known renders as Mixed sources (Decision 6); never a guessed 'global' source badge.
  const providerSource = scopeOf(spec.providerKey),
    modelSource = scopeOf(spec.modelKey);
  const providerScope = providerSource?.scope ?? 'mixed',
    modelScope = modelSource?.scope ?? 'mixed';
  const providerOverride = providerSource?.hasOverride === true,
    modelOverride = modelSource?.hasOverride === true;
  const inherited = eligibility?.inherited[id];
  const activeProvider = inherited &&
    inherited.providerId !== workspaceProvider?.id
    ? { id: inherited.providerId, name: formatProviderDisplayName(inherited.providerId) }
    : workspaceProvider;
  const inheritedId = activeProvider?.id ?? '';
  const inheritedDecision = decideConsumerAdmission(id, inheritedId, eligibility);
  const readiness = providerReadiness(id, provider, eligibility, !!provider, inheritedId);
  // A curator auth failure cannot switch to the other credential for the same runtime.
  const sibling = (isGeminiConnectionId(provider) && isGeminiConnectionId(inheritedId)) ||
    (provider === 'openai-codex' && inheritedId === 'codex-api') ||
    (provider === 'codex-api' && inheritedId === 'openai-codex');
  const fallbackProvider = id === 'memory-curator' && provider && provider !== inheritedId && !sibling &&
    readiness?.cause === 'signed-out' && inheritedDecision.dispatchable
      ? activeProvider
      : null;
  const rejectedModel = (!provider || fallbackProvider) ? inherited?.rejectedModel : undefined;
  const inheritedModel = (rejectedModel ? inherited?.model : model || inherited?.model) ||
    (inherited?.modelSource === 'runtime-default' ? 'Runtime default' : `Default (${tier} tier)`);
  const inheritedSummary = `Follows main agent → ${activeProvider?.name ?? 'Active provider'} → ${inheritedModel}`;
  const resolvedSummary = fallbackProvider
    ? `${inheritedSummary} (saved ${formatProviderDisplayName(provider)} unavailable)`
    : provider ? formatResolvedSummary(route, provider, model, tier) : inheritedSummary;

  const unsupportedProviders: string[] = [];
  const omittedProviders: string[] = [];
  const reasons: [string, string][] = [];
  const notices = new Map<string, readonly string[]>();
  for (const candidate of new Set([...providerIds, provider, inheritedId].filter(Boolean))) {
    const decision = decideConsumerAdmission(id, candidate, eligibility, candidate === provider, inheritedId);
    if (decision.cause === 'stale-credentials' && candidate !== provider) {
      omittedProviders.push(candidate);
    }
    if (!decision.selectable) {
      unsupportedProviders.push(candidate);
      reasons.push([candidate, admissionReason(id, candidate, eligibility, decision)]);
    } else {
      const copy = decision.disclosures.map((key) =>
        candidate === 'gemini-api' && key === 'checked-on-open'
          ? 'The Gemini API key is checked when the job starts.'
          : DISCLOSURE_COPY[key],
      );
      const toolsOffCell = id === 'setup' &&
        eligibility?.cells['setup-tools-off'][connectionId(candidate)]?.cell;
      if (toolsOffCell && toolsOffCell.status === 'supported' &&
          decision.disclosures.includes('native-automatic-mode')) {
        copy.push('Setup’s tools-off steps run with no tools.');
      }
      if (decision.reasonKey) copy.unshift(ADMISSION_REASONS[decision.reasonKey]);
      if (copy.length) notices.set(candidate, copy);
    }
  }
  return {
    id,
    name,
    helperCopy: spec.helperCopy,
    defaultTier: tier,
    requiresToolUse: spec.toolUse,
    provider,
    model,
    fallbackProvider,
    resolvedSummary,
    cellLabel: rejectedModel ? `${resolvedSummary} (${rejectedModel} unavailable)` : resolvedSummary,
    followsMain: !provider,
    tierLabel: model ? 'direct model' : `${tier} tier`,
    providerFieldName: `${name} provider`,
    modelFieldName: `${name} model`,
    providerScope,
    modelScope,
    providerOverride,
    modelOverride,
    scopeShown:
      providerOverride ||
      modelOverride ||
      providerScope === 'mixed' ||
      modelScope === 'mixed',
    sectionStatus: spec.section.status,
    loaded: spec.section.data !== null,
    retryKey: spec.retryKey,
    unsupportedProviders,
    omittedProviders,
    excludedProviderReasons: Object.fromEntries(reasons),
    providerNotices: Object.fromEntries(notices),
    effectiveNotices: notices.get(provider || inheritedId) ?? [],
    inheritedId,
    inheritedProvider: inheritedDecision.dispatchable || (!eligibility && inheritedDecision.selectable)
      ? activeProvider
      : null,
    readiness,
  };
}

/** Sections read by the provider-assigned rows. */
export interface ConsumerSources {
  readonly setup: ProvidersSettingsSection<ProvidersSetupRowState>;
  readonly memory: ProvidersSettingsSection<{
    readonly curatorProvider?: string;
    readonly curatorModel?: string;
  }>;
  readonly enhancement: ProvidersSettingsSection<{
    readonly provider: string;
    readonly model: string;
    readonly timeoutMs: number;
  }>;
  readonly intern: ProvidersSettingsSection<{
    readonly provider?: string;
    readonly model?: string;
  }>;
  readonly voiceRefiner: ProvidersSettingsSection<{
    readonly provider?: string;
    readonly model?: string;
  }>;
}

/** Setup, Memory curator, Enhancement, Intern and Voice refiner in display order. */
export function buildConsumerRows(
  sources: ConsumerSources,
  route: ConsumerRouteInfo | null,
  scopeOf: ScopeLookup,
  availability: ProvidersBackgroundEligibilitySection,
  providerIds: readonly string[] = Object.keys(availability.data?.facts ?? {}),
  connections?: ConsumerConnections,
): readonly BackgroundConsumerRow[] {
  const mainProvider = inheritedConsumerProvider(route, connections);
  const { setup, memory, enhancement, intern, voiceRefiner } = sources;
  const eligibility = availability.data;
  const committed = setup.data?.committed;
  const state = setup.data?.state;
  const followsWorkspace =
    state?.kind === 'unset' ||
    ((state?.kind === 'invalid' || state?.kind === 'unavailable') &&
      state.source === 'workspace');
  const pair =
    state?.kind === 'unset'
      ? state.effective
      : state?.kind === 'set'
        ? state.pair
        : state;
  const providerName = pair?.provider
    ? formatProviderDisplayName(pair.provider)
    : '(no provider)';
  // Setup's own resolution decides the label; a resolved pair without a model runs the runtime default.
  const modelName = pair?.model ||
    (state?.kind === 'unset' || state?.kind === 'set' ? 'Runtime default' : '(no model chosen)');
  const summary = `${followsWorkspace ? 'Workspace model: ' : ''}${providerName} / ${modelName}`;
  const setupRow: BackgroundConsumerRow = {
    ...makeRow(
      {
        id: 'setup',
        name: 'Setup',
        helperCopy:
          'Runs project analysis, skill review, agent generation and guidance during setup.',
        tier: 'sonnet',
        toolUse: false,
        provider: committed?.provider ?? '',
        model: committed?.model ?? '',
        providerKey: 'setup.provider',
        modelKey: 'setup.model',
        section: setup,
        retryKey: 'setup',
      },
      route,
      () => ({ scope: 'global', hasOverride: false }),
      eligibility,
      providerIds,
      setupInheritedProvider(state, route, connections),
    ),
    resolvedSummary: summary,
    cellLabel: state?.kind === 'invalid' && state.cause === 'model-stale'
      ? `${summary} (model unavailable)`
      : summary,
    followsMain: followsWorkspace,
    tierLabel: followsWorkspace ? 'Following workspace' : 'direct model',
  };
  const memoryRow = makeRow(
    {
      id: 'memory-curator',
      name: 'Memory curator',
      helperCopy: null,
      tier: 'haiku',
      toolUse: false,
      provider: memory.data?.curatorProvider ?? '',
      model: memory.data?.curatorModel ?? '',
      providerKey: 'memory.curatorProvider',
      modelKey: 'memory.curatorModel',
      section: memory,
      retryKey: 'memory',
    },
    route,
    scopeOf,
    eligibility,
    providerIds,
    mainProvider,
  );
  const enhancementRow = makeRow(
    {
      id: 'enhancement',
      name: 'Enhancement',
      helperCopy: ENHANCEMENT_HELPER_COPY,
      tier: 'haiku',
      toolUse: false,
      provider: enhancement.data?.provider ?? '',
      model: toPickerModel(enhancement.data?.model),
      providerKey: 'skills.enhancement.provider',
      modelKey: 'skills.enhancement.model',
      section: enhancement,
      retryKey: 'enhancement',
    },
    route,
    scopeOf,
    eligibility,
    providerIds,
    mainProvider,
  );
  const internRow = makeRow(
    {
      id: 'intern',
      name: 'Intern',
      helperCopy: INTERN_HELPER_COPY,
      tier: 'haiku',
      toolUse: false,
      provider: intern.data?.provider ?? '',
      model: intern.data?.model ?? '',
      providerKey: 'training.intern.provider',
      modelKey: 'training.intern.model',
      section: intern,
      retryKey: 'intern',
    },
    route,
    scopeOf,
    eligibility,
    providerIds,
    mainProvider,
  );
  const voiceRefinerRow = makeRow(
    {
      id: 'voice-refiner',
      name: 'Voice refiner',
      helperCopy: VOICE_REFINER_HELPER_COPY,
      tier: 'haiku',
      toolUse: false,
      provider: voiceRefiner.data?.provider ?? '',
      model: voiceRefiner.data?.model ?? '',
      providerKey: 'voice.refiner.provider',
      modelKey: 'voice.refiner.model',
      section: voiceRefiner,
      retryKey: 'voiceRefiner',
    },
    route,
    scopeOf,
    eligibility,
    providerIds,
    mainProvider,
  );
  return [setupRow, memoryRow, enhancementRow, internRow, voiceRefinerRow];
}

export function setupModelIssue(
  state: SetupPairState | undefined,
  eligibility: BackgroundEligibilityResult | null,
  activeProvider?: string,
): {
  readonly message: string;
  readonly action: 'provider' | 'model' | 'sign-in' | 'retry';
  readonly provider: string | null;
  readonly canUseWorkspace: boolean;
} | null {
  if (!state || state.kind === 'set' || state.kind === 'unset') return null;
  const { provider, cause, source } = state;
  const name = provider ? formatProviderDisplayName(provider) : '';
  const subject = source === 'setup' ? 'Setup' : 'The workspace model';
  const canUseWorkspace = source === 'setup';
  const decision = provider && decideConsumerAdmission(
    'setup', provider, eligibility, source === 'setup', activeProvider,
  );
  const reasonKey = decision ? decision.reasonKey : undefined;
  if (cause === 'not-signed-in') {
    return {
      message: provider === 'gemini-api'
        ? `${name} is not ready. Check the Gemini API key.`
        : reasonKey === 'stale-credentials'
          ? `${name} is not ready: ${ADMISSION_REASONS[reasonKey]}.`
          : `${name} is not signed in for ${source === 'setup' ? 'Setup' : 'the workspace model'}.`,
      action: 'sign-in',
      provider,
      canUseWorkspace,
    };
  }
  if (cause === 'provider-unavailable')
    return {
      message: `${subject} could not reach ${name}.`,
      action: 'retry',
      provider,
      canUseWorkspace,
    };
  if (cause === 'model-missing' || cause === 'model-stale') {
    const problem =
      cause === 'model-missing'
        ? `has no model selected for ${name}`
        : `uses ${state.model}, which ${name} no longer offers`;
    return {
      message: `${subject} ${problem}.`,
      action: 'model',
      provider,
      canUseWorkspace,
    };
  }
  if (cause === 'cooling-down') {
    return {
      message: `${subject} is temporarily unavailable. Retry in ${Math.ceil(state.retryAfterMs / 1000)} s.`,
      action: 'retry',
      provider,
      canUseWorkspace,
    };
  }
  const retired = cause === 'provider-unknown' && retiredProviderMessage('setup', provider ?? '', eligibility);
  const problem = cause === 'provider-missing'
    ? 'has no provider selected'
    : cause === 'provider-unknown'
      ? `uses ${name}, a provider that is no longer offered`
      : `is not ready: ${cause === 'runtime-unavailable'
        ? ADMISSION_REASONS[reasonKey ?? 'unsupported-on-host']
        : cause === 'role-exception'
          ? ADMISSION_REASONS['approved-exception']
          : cause === 'provider-unsupported'
            ? (reasonKey ? ADMISSION_REASONS[reasonKey] : 'the provider cannot run Setup')
            : ADMISSION_REASONS[cause]}`;
  return {
    message: retired || `${subject} ${problem}.`,
    action: 'provider',
    provider,
    canUseWorkspace,
  };
}

/** The settings patch that assigns `provider`/`model` to one role (the picker's `''` model is "inherit"). */
export function consumerPatch(
  id: SettingsPatchConsumerId,
  provider: string,
  model: string,
): ProvidersSettingsPatch {
  if (id === 'memory-curator')
    return { memory: { curatorProvider: provider, curatorModel: model } };
  if (id === 'intern') return { intern: { provider, model } };
  if (id === 'voice-refiner') return { voiceRefiner: { provider, model } };
  return { enhancement: { provider, model: toBackendEnhancementModel(model) } };
}

/** The settings key whose background-save rejection belongs to this role's provider. */
export const CONSUMER_PROVIDER_KEYS: Readonly<Record<SettingsPatchConsumerId, string>> = {
  'memory-curator': 'memory.curatorProvider',
  enhancement: 'skills.enhancement.provider',
  intern: 'training.intern.provider',
  'voice-refiner': 'voice.refiner.provider',
};

/** A draft or stored provider that needs attention. */
export interface ProviderReadiness {
  readonly message: string;
  readonly setupProviderId: string | null;
  readonly providerDisplayName: string;
  readonly cause?: BackgroundAdmissionCause;
}

export function providerReadiness(
  role: ProviderConsumerId,
  provider: string,
  eligibility: BackgroundEligibilityResult | null,
  isSavedPin = false,
  inheritedProvider = '',
): ProviderReadiness | null {
  // A blank assignment can be saved without facts. Resolve its target when the host has supplied them.
  const target = provider || (eligibility ? inheritedProvider : '');
  if (!target && eligibility) {
    return {
      message: 'Choose a provider to start the main agent.',
      setupProviderId: '',
      providerDisplayName: 'main provider',
    };
  }

  const decision = decideConsumerAdmission(role, target, eligibility, isSavedPin, inheritedProvider || undefined);
  if (decision.saveable) return null;
  const name = formatProviderDisplayName(target);
  const retired = eligibility && retiredProviderMessage(role, target, eligibility);
  const reason = admissionReason(role, target, eligibility, decision);
  return {
    message: retired || `${name} is not ready: ${reason}.`,
    setupProviderId: decision.cause === 'not-installed' || decision.cause === 'disconnected' ||
      decision.cause === 'signed-out' || decision.cause === 'stale-credentials' ? target : null,
    providerDisplayName: name,
    cause: decision.cause,
  };
}
