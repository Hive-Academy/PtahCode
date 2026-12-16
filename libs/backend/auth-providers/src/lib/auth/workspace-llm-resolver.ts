/**
 * WorkspaceLlmResolver — the `IWorkspaceLlmResolver` implementation.
 *
 * Resolves provider AND model for one workspace path from ONE place:
 *  - the provider: `ActiveProviderResolver.resolveActiveAuthForPath` (the
 *    workspace's override, else the app-, then global-scoped value; `''` for
 *    rootless callers reads app/global directly);
 *  - the model: `provider.<authKey>.selectedModel` read for that same path;
 *  - the credentials: `WorkspaceProviderProfileResolver.buildProfileForPath`,
 *    the snapshot builder the chat path uses, so the model's tier aliases are
 *    resolved against the provider they will be sent to.
 *
 * Never the process-wide `AuthEnv` and never the active workspace: a
 * workspace-scoped save re-configures that env for whichever workspace is
 * active, which is not necessarily the one this work belongs to.
 */

import { inject, injectable } from 'tsyringe';
import { Logger, TOKENS } from '@ptah-extension/vscode-core';
import { resolveAuthProviderKey } from '@ptah-extension/platform-core';
import {
  SETTINGS_TOKENS,
  type WorkspaceScopeResolver,
} from '@ptah-extension/settings-core';
import {
  AuthRequiredError,
  BackgroundRunError,
  type BackgroundRunTarget,
  type IWorkspaceLlmResolver,
  type OneShotAuthOverride,
  type ResolvedSetupSnapshot,
  type SetupResolution,
  type WorkspaceLlmResolveOptions,
  type WorkspaceLlmSnapshot,
} from '@ptah-extension/agent-sdk';
import {
  ANTHROPIC_DIRECT_PROVIDER_ID,
  CLAUDE_CLI_PROVIDER_ID,
  claudeConnectionProviderId,
  isClaudeConnectionProviderId,
  isCodexConnectionId,
  isNativeApiProviderId,
  toCatalogueProviderId,
  BACKGROUND_ROLE_CELLS,
  getAnthropicProvider,
  getBackgroundRoleCell,
  isProviderSessionProviderId,
  providerRuntimeFor,
  type BackgroundRole,
  type ModelPair,
  type ProviderProfile,
  type ProviderTierScope,
} from '@ptah-extension/shared';
import { AUTH_PROVIDERS_TOKENS } from '../di/tokens';
import type { ProviderModelsService } from '../provider-models.service';
import type {
  ActiveAuth,
  ActiveProviderResolver,
} from './active-provider-resolver';
import {
  isConcreteModelId,
  isSetupModelIdForAuth,
  isTierAliasModelId,
  type WorkspaceProviderProfileResolver,
} from './workspace-provider-profile-resolver';
import type { ProviderQuotaStore } from './provider-quota.store';
import { isClaudeModel, isStoredModelOffered } from './stored-model-offer';
import { ProviderQuotaError } from './provider-quota.error';
import {
  ProviderAuthError,
  unavailableProviderMessage,
} from './provider-auth.error';

const TIER_ALIASES: ReadonlySet<string> = new Set([
  'default',
  'opus',
  'sonnet',
  'haiku',
]);

type ResolvedSetup = Extract<SetupResolution, { kind: 'set' | 'unset' }>;
type UnsetSetupResolution =
  | Exclude<SetupResolution, ResolvedSetup>
  | (ResolvedSetup & { kind: 'unset' });
type WorkspaceSetupResolution =
  | UnsetSetupResolution
  | (ResolvedSetup & { kind: 'set'; storedPair: ModelPair });

type BackgroundModel = Pick<BackgroundRunTarget, 'model' | 'modelSource'> & {
  readonly rejectedModel?: string;
};
type BackgroundWorkspaceSnapshot = BackgroundModel & (
  | { kind: 'sdk'; snapshot: WorkspaceLlmSnapshot }
  | { kind: 'native'; providerId: string }
);

/** Explicit stored pins only. Bare anthropic needs workspace credential evidence. */
function directPinMethod(pin: string): 'apiKey' | 'claudeCli' | undefined {
  if (pin === 'apiKey') return 'apiKey';
  if (pin === 'claudeCli' || pin === CLAUDE_CLI_PROVIDER_ID) return 'claudeCli';
  return undefined;
}

/**
 * The settings keys `readInheritedRoleModel` falls back to per role, or `null`
 * for a role with no inherited-model resolution. `Record<BackgroundRole, …>`
 * makes a role added without its keys a compile error rather than a role that
 * silently reads another role's keys.
 */
const INHERITED_ROLE_MODEL_KEYS: Readonly<
  Record<BackgroundRole, { readonly providerKey: string; readonly modelKey: string } | null>
> = {
  setup: null,
  enhancement: { providerKey: 'skills.enhancement.provider', modelKey: 'skills.enhancement.model' },
  'memory-curator': { providerKey: 'memory.curatorProvider', modelKey: 'memory.curatorModel' },
  intern: { providerKey: 'training.intern.provider', modelKey: 'training.intern.model' },
  'voice-refiner': { providerKey: 'voice.refiner.provider', modelKey: 'voice.refiner.model' },
};

export function checkBackgroundSignal(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new BackgroundRunError('cancelled', { providerId: '' });
  }
}

/** Stop waiting on cancellation and discard any late result or rejection. */
export async function awaitBackgroundResolution<T>(
  start: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  checkBackgroundSignal(signal);
  if (!signal) return start();

  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new BackgroundRunError('cancelled', { providerId: '' }));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const work = Promise.resolve().then(() => {
      checkBackgroundSignal(signal);
      return start();
    });
    const result = await Promise.race([aborted, work]);
    checkBackgroundSignal(signal);
    return result;
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

@injectable()
export class WorkspaceLlmResolver implements IWorkspaceLlmResolver {
  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(SETTINGS_TOKENS.WORKSPACE_SCOPE_RESOLVER)
    private readonly scope: WorkspaceScopeResolver,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_ACTIVE_PROVIDER_RESOLVER)
    private readonly activeProviderResolver: ActiveProviderResolver,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_WORKSPACE_PROVIDER_PROFILE_RESOLVER)
    private readonly profileResolver: WorkspaceProviderProfileResolver,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS)
    private readonly providerModels: ProviderModelsService,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_QUOTA_STORE)
    private readonly quota: ProviderQuotaStore,
  ) {}

  /** Internal workspace selection shared by background launches and previews. */
  async resolveBackgroundWorkspaceAuth(path: string, signal?: AbortSignal): Promise<ActiveAuth> {
    try {
      const active = await awaitBackgroundResolution(() => {
        const probe = this.profileResolver.getSetupCredentialProbe();
        return this.activeProviderResolver.resolveActiveAuthWithDefault({
          hasAnthropicApiKey: () => awaitBackgroundResolution(() => probe.hasAnthropicApiKey(), signal),
          isClaudeCliConnected: () => awaitBackgroundResolution(() => probe.isClaudeCliConnected(), signal),
        }, path);
      }, signal);
      checkBackgroundSignal(signal);
      return active;
    } catch {
      checkBackgroundSignal(signal);
      throw new BackgroundRunError('auth', { providerId: '' });
    }
  }

  async selectBackgroundWorkspace(
    path: string,
    scope: ProviderTierScope,
    requestedModel: string,
    signal?: AbortSignal,
  ): Promise<ActiveAuth & BackgroundModel> {
    const active = await this.resolveBackgroundWorkspaceAuth(path, signal);
    checkBackgroundSignal(signal);
    const { providerId, authMethod } = active;
    return { ...active, ...this.selectBackgroundModel(providerId, scope, path, requestedModel, authMethod) };
  }

  /** Internal variant: native providers never enter the SDK profile builder. */
  async resolveBackgroundForPath(
    role: BackgroundRole,
    workspaceRoot: string | undefined,
    scope: ProviderTierScope,
    requestedModel: string,
    signal?: AbortSignal,
  ): Promise<BackgroundWorkspaceSnapshot> {
    const path = workspaceRoot?.trim() ?? '';
    const { authMethod, providerId, ...selection } = await this.selectBackgroundWorkspace(path, scope, requestedModel, signal);
    checkBackgroundSignal(signal);
    this.assertBackgroundQuota(providerId);
    if (BACKGROUND_ROLE_CELLS[role].some(cell => getBackgroundRoleCell(cell, providerId)?.status === 'deferred')) {
      throw new BackgroundRunError('deferred-provider', { providerId });
    }
    if (providerRuntimeFor(providerId) !== 'claude-sdk') {
      return { kind: 'native', providerId, ...selection };
    }
    if (authMethod === 'thirdParty' && !getAnthropicProvider(providerId)) {
      throw new ProviderAuthError(providerId, unavailableProviderMessage(providerId));
    }

    let profile: ProviderProfile | undefined;
    try {
      profile = await awaitBackgroundResolution(
        () => authMethod === 'thirdParty'
          ? this.profileResolver.buildProfileForProvider(providerId, path, selection.model)
          : this.profileResolver.buildProfileForPath(path, selection.model),
        signal,
      );
    } catch {
      checkBackgroundSignal(signal);
      throw new BackgroundRunError('auth', { providerId });
    }
    checkBackgroundSignal(signal);
    if (!profile || profile.providerId !== providerId) {
      throw new BackgroundRunError('auth', { providerId });
    }
    if (!this.isBackgroundModelOffered(providerId, profile.model)) {
      throw new BackgroundRunError('model-unavailable', { providerId, code: 'model-not-in-catalogue' });
    }
    const snapshot = {
      providerId,
      model: profile.model,
      auth: Object.freeze({
        env: Object.freeze({ ...profile.authEnv }),
        ...(profile.baseUrl ? { baseUrl: profile.baseUrl } : {}),
      }),
      ...this.cooldownFor(providerId),
    };
    return { kind: 'sdk', ...selection, model: snapshot.model, snapshot };
  }

  selectBackgroundModel(
    providerId: string,
    scope: ProviderTierScope,
    path: string,
    requestedModel: string,
    authMethod = directPinMethod(providerId) ??
      (providerId === ANTHROPIC_DIRECT_PROVIDER_ID ? 'apiKey' : 'thirdParty'),
    preferredTier?: 'haiku',
  ): BackgroundModel {
    const sdk = providerRuntimeFor(providerId) === 'claude-sdk';
    const connectionId = authMethod === 'apiKey' || authMethod === 'claudeCli'
      ? claudeConnectionProviderId(authMethod) : providerId;
    // CLI-agent registry defaults would replace the SDK's native tier aliases.
    const tierProviderId = toCatalogueProviderId(connectionId);
    const tiers = this.providerModels.resolveEffectiveTiers(
      tierProviderId,
      this.providerModels.getModelTiers(tierProviderId, scope),
    );
    const resolveAlias = (model: string): string => {
      if (!sdk || !isTierAliasModelId(model)) return model;
      const alias = model.toLowerCase();
      if (isClaudeConnectionProviderId(connectionId)) return alias;
      const tier = alias === 'default' ? 'opus' : alias as 'opus' | 'sonnet' | 'haiku';
      const mapped = tiers[tier]?.trim();
      return mapped && isConcreteModelId(mapped) ? mapped : model;
    };
    const pinned = requestedModel.trim();
    const preferred = resolveAlias(pinned || preferredTier || '');
    if (preferred && this.isBackgroundModelOffered(providerId, preferred)) {
      return { model: preferred, modelSource: pinned ? 'pinned' : 'tier' };
    }
    let rejectedModel = pinned;
    const select = (candidate: string, modelSource: 'tier' | 'workspace'): BackgroundModel | undefined => {
      if (!candidate) return undefined;
      const model = resolveAlias(candidate);
      if (this.isBackgroundModelOffered(providerId, model)) {
        return { model, modelSource, ...(rejectedModel && { rejectedModel }) };
      }
      rejectedModel ||= candidate;
      return undefined;
    };
    for (const tier of [tiers.opus, tiers.sonnet, tiers.haiku]) {
      const selection = select(tier?.trim() ?? '', 'tier');
      if (selection) return selection;
    }
    const workspace = select(this.readBackgroundWorkspaceModel(providerId, authMethod, path), 'workspace');
    if (workspace) return workspace;
    const catalogueDefault = sdk && authMethod === 'thirdParty'
      ? this.providerModels.getCachedModelIds(providerId)?.[0]
      : undefined;
    return {
      model: catalogueDefault ?? (sdk ? 'default' : ''),
      modelSource: 'runtime-default',
      ...(rejectedModel && { rejectedModel }),
    };
  }

  isBackgroundModelOffered(providerId: string, model: string): boolean {
    if (providerId === 'apiKey' || providerId === 'claudeCli' || isClaudeConnectionProviderId(providerId)) {
      return isClaudeModel(model);
    }
    const cached = (id: string) => this.providerModels.getCachedModelIds(id);
    return cached(providerId)?.includes(model) ?? isStoredModelOffered(model, providerId, cached);
  }

  readInheritedRoleModel(role: BackgroundRole, path: string): string {
    const keys = INHERITED_ROLE_MODEL_KEYS[role];
    if (!keys) return '';
    const { providerKey, modelKey } = keys;
    if (this.scope.readForPath<string>(providerKey, path, true)?.trim()) return '';
    const model = this.scope.readForPath<string>(modelKey, path, true)?.trim();
    return model === 'inherit' ? '' : model ?? '';
  }

  readBackgroundWorkspaceModel(providerId: string, authMethod: string, path: string): string {
    const key = resolveAuthProviderKey(authMethod, providerId);
    return this.scope.readForPath<string>(`provider.${key}.selectedModel`, path, true)?.trim() || '';
  }

  assertBackgroundQuota(providerId: string): void {
    // Direct Claude connections share quota. Native API spend is independent
    // of the CLI that supplies its models.
    const method = directPinMethod(providerId);
    const connection = method ? claudeConnectionProviderId(method) : providerId;
    const quotaId = isNativeApiProviderId(connection) ? connection : toCatalogueProviderId(connection);
    const retryAfterMs = this.quota.retryAfterMs(quotaId);
    if (retryAfterMs > 0) {
      const minutes = Math.max(1, Math.ceil(retryAfterMs / 60_000));
      throw new ProviderQuotaError(
        connection,
        retryAfterMs,
        `Provider quota exhausted; retrying in about ${minutes} min.`,
      );
    }
  }

  /** Reuse strict SDK Setup rules with the supplied pin and selected workspace auth. */
  resolveBackgroundSetupSdk(
    path: string,
    provider: string | null,
    model: string | null,
    activeAuth: ActiveAuth | undefined,
    signal?: AbortSignal,
  ): Promise<SetupResolution> {
    return awaitBackgroundResolution<SetupResolution>(() => {
      if (provider !== null) return this.resolveSetSetup(path, provider, model, signal);
      return model === null
        ? this.resolveUnsetSetup(path, activeAuth, signal)
        : this.resolveSetupFollowWithModel(path, model, activeAuth, signal);
    }, signal);
  }

  async resolveForPath(
    workspaceRoot: string | undefined,
    options: WorkspaceLlmResolveOptions = {},
  ): Promise<WorkspaceLlmSnapshot> {
    const path = workspaceRoot?.trim() ?? '';
    const { authMethod, providerId } =
      this.activeProviderResolver.resolveActiveAuthForPath(path);
    const thirdParty = authMethod === 'thirdParty';
    const catalog = thirdParty
      ? this.providerModels.getCachedModelIds(providerId)
      : null;

    const savedModel =
      this.scope
        .readForPath<string>(
          `provider.${resolveAuthProviderKey(authMethod, providerId)}.selectedModel`,
          path,
          true,
        )
        ?.trim() || 'default';
    const requestedModel = this.acceptRequestedModel(
      options.requestedModel,
      thirdParty,
      catalog,
      providerId,
    );

    let profile: ProviderProfile | undefined;
    try {
      profile = await this.profileResolver.buildProfileForPath(
        path,
        requestedModel ?? savedModel,
      );
    } catch (error: unknown) {
      // Codex and provider sessions have no Claude-SDK route: fail explicitly
      // instead of letting the one-shot ride another provider's process-wide
      // auth.
      if (
        error instanceof AuthRequiredError &&
        error.providerId !== null &&
        (isCodexConnectionId(error.providerId) ||
          isProviderSessionProviderId(error.providerId))
      ) {
        throw error;
      }
      // The builder already returns `undefined` on its own failures; a throw
      // degrades the same way and is logged at warn here.
      this.logger.warn(
        '[WorkspaceLlmResolver] Could not build the provider snapshot',
        { error: error instanceof Error ? error.message : String(error) },
      );
    }

    if (!profile) {
      this.logger.warn(
        '[WorkspaceLlmResolver] No isolated provider snapshot for this workspace — the query rides the process-wide auth',
        { providerId, workspaceRoot: path || '(none)' },
      );
      return {
        providerId,
        model: requestedModel ?? savedModel,
        ...this.cooldownFor(providerId),
      };
    }

    const auth: OneShotAuthOverride = {
      env: { ...profile.authEnv },
      ...(profile.baseUrl ? { baseUrl: profile.baseUrl } : {}),
    };
    return {
      providerId: profile.providerId,
      model: this.ensureAvailable(profile, catalog),
      auth,
      // The cooldown belongs to the provider the snapshot targets.
      ...this.cooldownFor(profile.providerId),
    };
  }

  /**
   * {@inheritDoc IWorkspaceLlmResolver.resolveForProvider}
   *
   * Mirrors {@link resolveForPath}'s tail (model lookup, isolated-snapshot
   * build, degrade-or-rethrow, cooldown) but skips
   * `ActiveProviderResolver.resolveActiveAuthForPath`: `providerId` is the
   * caller's, not the workspace's active one.
   */
  async resolveForProvider(
    providerId: string,
    workspaceRoot: string | undefined,
    requestedModel?: string,
  ): Promise<WorkspaceLlmSnapshot> {
    const path = workspaceRoot?.trim() ?? '';
    const catalog = this.providerModels.getCachedModelIds(providerId);

    const savedModel =
      this.scope
        .readForPath<string>(
          `provider.${resolveAuthProviderKey('thirdParty', providerId)}.selectedModel`,
          path,
          true,
        )
        ?.trim() || 'default';
    const trimmedRequested = requestedModel?.trim();
    let modelForProfile: string;
    if (!trimmedRequested) {
      modelForProfile = savedModel;
    } else {
      // A pinned tier alias is honored for any provider: every
      // `buildProfile*` path resolves it against that provider's own tier
      // mapping. Kept local to job pins so `resolveForPath` callers keep
      // their existing soft-preference behavior.
      const accepted = TIER_ALIASES.has(trimmedRequested.toLowerCase())
        ? trimmedRequested
        : this.acceptRequestedModel(
            trimmedRequested,
            true,
            catalog,
            providerId,
          );
      if (!accepted) {
        // Unlike `resolveForPath`'s `requestedModel` (a soft preference),
        // `requestedModel` here is the job's own pinned model: silently
        // substituting `savedModel` would run the job on a DIFFERENT model
        // than the one it pins, with no record of the substitution.
        throw new ProviderAuthError(
          providerId,
          `The model "${trimmedRequested}" pinned for provider '${providerId}' is not available. Choose a different model for this job.`,
        );
      }
      modelForProfile = accepted;
    }

    let profile: ProviderProfile | undefined;
    try {
      profile = await this.profileResolver.buildProfileForProvider(
        providerId,
        path,
        modelForProfile,
      );
    } catch (error: unknown) {
      if (
        error instanceof AuthRequiredError &&
        error.providerId !== null &&
        (isCodexConnectionId(error.providerId) ||
          isProviderSessionProviderId(error.providerId))
      ) {
        throw error;
      }
      this.logger.warn(
        '[WorkspaceLlmResolver] Could not build the pinned provider snapshot',
        { error: error instanceof Error ? error.message : String(error) },
      );
    }

    if (!profile) {
      // Unlike `resolveForPath`, `providerId` here is the job's own pinned
      // choice, not the workspace's active provider — it can go stale if the
      // provider is renamed or uninstalled after the job was created. Riding
      // the process-wide auth would run the job under a DIFFERENT provider
      // than the one it pins, paired with a model id that belongs to the
      // stale provider: the same class of silent misbehavior #1530 fixed by
      // failing explicitly instead of running with a wrong configuration.
      this.logger.warn(
        '[WorkspaceLlmResolver] No isolated snapshot for the pinned provider — refusing to run under a different provider',
        { providerId, workspaceRoot: path || '(none)' },
      );
      throw new ProviderAuthError(providerId, unavailableProviderMessage(providerId));
    }

    const auth: OneShotAuthOverride = {
      env: { ...profile.authEnv },
      ...(profile.baseUrl ? { baseUrl: profile.baseUrl } : {}),
    };
    return {
      providerId: profile.providerId,
      model: this.ensureAvailable(profile, catalog),
      auth,
      ...this.cooldownFor(profile.providerId),
    };
  }

  async resolveSetup(
    workspaceRoot: string | undefined,
  ): Promise<WorkspaceSetupResolution> {
    const path = workspaceRoot?.trim() ?? '';
    const stored = this.scope.readSetupPair();
    if (stored.provider === null) {
      // No pinned provider: either nothing is stored at all (follow the
      // workspace's own model too), or only a model preference is stored
      // (follow the workspace provider, but with this model — #1559).
      return stored.model === null
        ? this.resolveUnsetSetup(path)
        : this.resolveSetupFollowWithModel(path, stored.model);
    }
    return this.resolveSetSetup(path, stored.provider, stored.model);
  }

  /**
   * Validate a candidate Setup pair using the same strict admission rules as
   * {@link resolveSetup} without mutating stored settings. Used before
   * committing a user-selected pair so invalid inputs never touch disk.
   */
  async validateSetupPair(
    workspaceRoot: string | undefined,
    pair: { provider: string; model: string },
  ): Promise<WorkspaceSetupResolution> {
    const path = workspaceRoot?.trim() ?? '';
    const provider =
      typeof pair.provider === 'string' && pair.provider.trim().length > 0
        ? pair.provider.trim()
        : null;
    const model =
      typeof pair.model === 'string' && pair.model.trim().length > 0
        ? pair.model.trim()
        : null;
    if (provider === null) {
      return model === null
        ? this.resolveUnsetSetup(path)
        : this.resolveSetupFollowWithModel(path, model);
    }
    return this.resolveSetSetup(path, provider, model);
  }

  private async resolveUnsetSetup(
    workspacePath: string,
    selectedAuth?: ActiveAuth,
    signal?: AbortSignal,
  ): Promise<UnsetSetupResolution> {
    const activeAuth =
      selectedAuth ?? await this.profileResolver.resolveSetupWorkspaceAuth(workspacePath);
    checkBackgroundSignal(signal);
    const authKey = resolveAuthProviderKey(
      activeAuth.authMethod,
      activeAuth.providerId,
    );
    const rawSaved = this.scope
      .readForPath<string>(
        `provider.${authKey}.selectedModel`,
        workspacePath,
        true,
      )
      ?.trim();
    const savedModel = rawSaved && rawSaved.length > 0 ? rawSaved : null;

    if (
      isCodexConnectionId(activeAuth.providerId) ||
      isProviderSessionProviderId(activeAuth.providerId)
    ) {
      return {
        kind: 'invalid',
        source: 'workspace',
        provider: activeAuth.providerId,
        model: savedModel,
        cause: 'provider-unsupported',
      };
    }

    if (
      activeAuth.authMethod === 'thirdParty' &&
      !getAnthropicProvider(activeAuth.providerId)
    ) {
      return {
        kind: 'invalid',
        source: 'workspace',
        provider: activeAuth.providerId,
        model: savedModel,
        cause: 'provider-unknown',
      };
    }

    const tierProviderId = toCatalogueProviderId(activeAuth.providerId);

    let concreteModel: string | undefined;
    if (savedModel && isConcreteModelId(savedModel)) {
      concreteModel = savedModel;
    } else {
      const persistedTiers = this.providerModels.getModelTiers(
        tierProviderId,
        'mainAgent',
      );
      const tiers = this.providerModels.resolveEffectiveTiers(
        tierProviderId,
        persistedTiers,
      );
      const lowerAlias = savedModel?.toLowerCase();
      const candidates: Array<string | undefined> =
        lowerAlias === 'opus' ||
        lowerAlias === 'sonnet' ||
        lowerAlias === 'haiku'
          ? [tiers[lowerAlias], tiers.sonnet, tiers.opus, tiers.haiku]
          : [tiers.opus, tiers.sonnet, tiers.haiku];
      concreteModel = candidates.find(
        (candidate): candidate is string =>
          typeof candidate === 'string' && isConcreteModelId(candidate),
      );
    }

    // Both direct connections can let Claude resolve a tier alias.
    if (
      !concreteModel &&
      isClaudeConnectionProviderId(activeAuth.providerId) &&
      isSetupModelIdForAuth(savedModel ?? 'sonnet', activeAuth.authMethod)
    ) {
      concreteModel = (savedModel ?? 'sonnet').toLowerCase();
    }

    if (!concreteModel) {
      return {
        kind: 'invalid',
        source: 'workspace',
        provider: activeAuth.providerId,
        model: savedModel,
        cause: 'model-missing',
      };
    }

    if (!this.isBackgroundModelOffered(activeAuth.providerId, concreteModel)) {
      return {
        kind: 'invalid',
        source: 'workspace',
        provider: activeAuth.providerId,
        model: concreteModel,
        cause: 'model-stale',
      };
    }

    const built = await this.profileResolver.buildSetupProfile(
      activeAuth,
      workspacePath,
      concreteModel,
    );
    if (!built.ok) {
      return built.kind === 'unavailable'
        ? {
            kind: 'unavailable',
            source: 'workspace',
            provider: activeAuth.providerId,
            model: concreteModel,
            cause: 'provider-unavailable',
          }
        : {
            kind: 'invalid',
            source: 'workspace',
            provider: activeAuth.providerId,
            model: concreteModel,
            cause: built.cause,
          };
    }

    return {
      kind: 'unset',
      snapshot: this.toSetupSnapshot(built.profile),
    };
  }

  /**
   * Resolve Setup when no provider is pinned but a model preference IS
   * stored (#1559): "Active provider (default)" plus a chosen model. The
   * provider always follows the workspace's active one, so a later change of
   * the main connection is picked up on the next resolve, same as
   * {@link resolveUnsetSetup}. Unlike that fully-unset case, the model comes
   * from Setup's own stored choice, not the workspace's per-provider setting,
   * so a model failure attributes to `source: 'setup'`.
   *
   * A concrete id saved under one provider can go stale once the active
   * provider changes — that is the point of following instead of pinning.
   * Rather than failing, it falls back to the new provider's tier mapping,
   * the same fallback an unset model already gets, so Setup keeps working
   * under the new provider instead of surfacing a stale-model error.
   */
  private async resolveSetupFollowWithModel(
    workspacePath: string,
    requestedModel: string,
    selectedAuth?: ActiveAuth,
    signal?: AbortSignal,
  ): Promise<UnsetSetupResolution> {
    const activeAuth =
      selectedAuth ?? await this.profileResolver.resolveSetupWorkspaceAuth(workspacePath);
    checkBackgroundSignal(signal);

    const storedPair = { provider: '', model: requestedModel };

    if (
      isCodexConnectionId(activeAuth.providerId) ||
      isProviderSessionProviderId(activeAuth.providerId)
    ) {
      return {
        kind: 'invalid',
        source: 'workspace',
        provider: activeAuth.providerId,
        model: requestedModel,
        cause: 'provider-unsupported',
        storedPair,
      };
    }
    if (
      activeAuth.authMethod === 'thirdParty' &&
      !getAnthropicProvider(activeAuth.providerId)
    ) {
      return {
        kind: 'invalid',
        source: 'workspace',
        provider: activeAuth.providerId,
        model: requestedModel,
        cause: 'provider-unknown',
        storedPair,
      };
    }

    const tierProviderId = toCatalogueProviderId(activeAuth.providerId);
    const catalog = this.providerModels.getCachedModelIds(activeAuth.providerId);
    const isDirectAnthropic = isClaudeConnectionProviderId(activeAuth.providerId);

    // Use the same provider check for the saved model and its tier fallback.
    const verifiedForCurrentProvider = (id: string): boolean =>
      this.isBackgroundModelOffered(activeAuth.providerId, id);

    const tierFallback = (): string | undefined => {
      const persistedTiers = this.providerModels.getModelTiers(
        tierProviderId,
        'mainAgent',
      );
      const tiers = this.providerModels.resolveEffectiveTiers(
        tierProviderId,
        persistedTiers,
      );
      const lowerAlias = requestedModel.toLowerCase();
      const candidates: Array<string | undefined> =
        lowerAlias === 'opus' || lowerAlias === 'sonnet' || lowerAlias === 'haiku'
          ? [tiers[lowerAlias], tiers.sonnet, tiers.opus, tiers.haiku]
          : [tiers.opus, tiers.sonnet, tiers.haiku];
      // A persisted tier override (`resolveEffectiveTiers`) is used verbatim,
      // with no catalog check of its own, so a stale override must not stop
      // the search here: skip it in favor of the next candidate rather than
      // returning it and letting the caller's own catalog check fail the
      // whole resolution when a later tier would have worked.
      return candidates.find(
        (candidate): candidate is string =>
          typeof candidate === 'string' &&
          isConcreteModelId(candidate) &&
          verifiedForCurrentProvider(candidate),
      );
    };

    let concreteModel: string | undefined =
      isConcreteModelId(requestedModel) &&
      verifiedForCurrentProvider(requestedModel)
        ? requestedModel
        : tierFallback();

    // Claude resolves aliases itself. Use the unset default for a stale preference.
    if (!concreteModel && isDirectAnthropic) {
      concreteModel = isTierAliasModelId(requestedModel)
        ? requestedModel.toLowerCase()
        : 'sonnet';
    }

    if (!concreteModel) {
      return {
        kind: 'invalid',
        source: 'setup',
        provider: activeAuth.providerId,
        model: requestedModel,
        cause: 'model-missing',
        storedPair,
      };
    }

    if (
      catalog !== null &&
      !isTierAliasModelId(concreteModel) &&
      !catalog.includes(concreteModel)
    ) {
      return {
        kind: 'invalid',
        source: 'setup',
        provider: activeAuth.providerId,
        model: concreteModel,
        cause: 'model-stale',
        storedPair,
      };
    }

    const built = await this.profileResolver.buildSetupProfile(
      activeAuth,
      workspacePath,
      concreteModel,
    );
    if (!built.ok) {
      return built.kind === 'unavailable'
        ? {
            kind: 'unavailable',
            source: 'setup',
            provider: activeAuth.providerId,
            model: concreteModel,
            cause: 'provider-unavailable',
            storedPair,
          }
        : {
            kind: 'invalid',
            source: 'setup',
            provider: activeAuth.providerId,
            model: concreteModel,
            cause: built.cause,
            storedPair,
          };
    }

    return {
      kind: 'unset',
      snapshot: this.toSetupSnapshot(built.profile),
      storedPair,
    };
  }

  private async resolveSetSetup(
    workspacePath: string,
    provider: string | null,
    model: string | null,
    signal?: AbortSignal,
  ): Promise<Exclude<WorkspaceSetupResolution, { kind: 'unset' }>> {
    if (provider === null) {
      return {
        kind: 'invalid',
        source: 'setup',
        provider: null,
        model,
        cause: 'provider-missing',
      };
    }
    if (model === null) {
      return {
        kind: 'invalid',
        source: 'setup',
        provider,
        model: null,
        cause: 'model-missing',
      };
    }

    if (isCodexConnectionId(provider) || isProviderSessionProviderId(provider)) {
      return {
        kind: 'invalid',
        source: 'setup',
        provider,
        model,
        cause: 'provider-unsupported',
      };
    }

    // A bare anthropic pin predates the split. Resolve the connection before checking its model list.
    let activeAuth: ActiveAuth;
    const authMethod = directPinMethod(provider);
    if (authMethod) {
      activeAuth = { authMethod, providerId: claudeConnectionProviderId(authMethod) };
    } else if (provider === ANTHROPIC_DIRECT_PROVIDER_ID) {
      const resolvedDirect = await this.disambiguateDirectAnthropic(
        workspacePath,
        signal,
      );
      checkBackgroundSignal(signal);
      if (!resolvedDirect) {
        return {
          kind: 'invalid',
          source: 'setup',
          provider,
          model,
          cause: 'not-signed-in',
        };
      }
      activeAuth = resolvedDirect;
    } else if (getAnthropicProvider(provider)) {
      activeAuth = { authMethod: 'thirdParty', providerId: provider };
    } else {
      return {
        kind: 'invalid',
        source: 'setup',
        provider,
        model,
        cause: 'provider-unknown',
      };
    }

    // Keep live lists connection-specific even when tier settings are shared.
    const directAnthropic = isClaudeConnectionProviderId(activeAuth.providerId);
    const tierAlias = directAnthropic && isTierAliasModelId(model);
    if (!isConcreteModelId(model) && !tierAlias) {
      return {
        kind: 'invalid',
        source: 'setup',
        provider,
        model,
        cause: 'model-stale',
      };
    }

    const catalog = tierAlias ? null : this.providerModels.getCachedModelIds(activeAuth.providerId);
    if ((directAnthropic && !isClaudeModel(model)) ||
        (catalog !== null && !catalog.includes(model))) {
      return {
        kind: 'invalid',
        source: 'setup',
        provider,
        model,
        cause: 'model-stale',
      };
    }

    const built = await this.profileResolver.buildSetupProfile(
      activeAuth,
      workspacePath,
      model,
    );
    if (!built.ok) {
      return built.kind === 'unavailable'
        ? {
            kind: 'unavailable',
            source: 'setup',
            provider,
            model,
            cause: 'provider-unavailable',
          }
        : {
            kind: 'invalid',
            source: 'setup',
            provider,
            model,
            cause: built.cause,
          };
    }

    return {
      kind: 'set',
      storedPair: { provider, model },
      snapshot: this.toSetupSnapshot(built.profile),
    };
  }

  /** Resolve direct pins read from curator and enhancement settings. */
  async resolveBackgroundPin(provider: string, path: string, signal?: AbortSignal): Promise<string> {
    if (provider === ANTHROPIC_DIRECT_PROVIDER_ID) {
      const active = await this.disambiguateDirectAnthropic(path, signal);
      if (!active) throw new BackgroundRunError('auth', { providerId: provider });
      return active.providerId;
    }
    const method = directPinMethod(provider);
    if (!method) return provider;
    const providerId = claudeConnectionProviderId(method);
    const probe = this.profileResolver.getSetupCredentialProbe();
    const ready = await awaitBackgroundResolution(
      () => method === 'apiKey' ? probe.hasAnthropicApiKey() : probe.isClaudeCliConnected(),
      signal,
    );
    if (!ready) throw new BackgroundRunError('auth', { providerId });
    return providerId;
  }

  /**
   * Legacy read for bare `anthropic` pins written before the connection split.
   * Prefer the workspace's active direct method (`'apiKey'` or `'claudeCli'`)
   * when its credential is valid; otherwise accept whichever of `'apiKey'` or
   * `'claudeCli'` has valid credentials; if neither, return `null`.
   */
  private async disambiguateDirectAnthropic(
    workspacePath: string,
    signal?: AbortSignal,
  ): Promise<ActiveAuth | null> {
    const workspaceActive =
      this.activeProviderResolver.resolveActiveAuthForPath(workspacePath);
    const preferredOrder: readonly ('apiKey' | 'claudeCli')[] =
      workspaceActive.authMethod === 'apiKey'
        ? ['apiKey', 'claudeCli']
        : ['claudeCli', 'apiKey'];
    const probe = this.profileResolver.getSetupCredentialProbe();
    for (const method of preferredOrder) {
      checkBackgroundSignal(signal);
      const ready = await awaitBackgroundResolution(
        () => method === 'apiKey' ? probe.hasAnthropicApiKey() : probe.isClaudeCliConnected(),
        signal,
      );
      checkBackgroundSignal(signal);
      if (ready) {
        return {
          authMethod: method,
          providerId: claudeConnectionProviderId(method),
        };
      }
    }
    return null;
  }

  private toSetupSnapshot(profile: ProviderProfile): ResolvedSetupSnapshot {
    const auth: OneShotAuthOverride = {
      env: { ...profile.authEnv },
      ...(profile.baseUrl ? { baseUrl: profile.baseUrl } : {}),
    };
    return {
      providerId: profile.providerId,
      model: profile.model,
      auth,
      ...this.cooldownFor(profile.providerId),
    };
  }

  private cooldownFor(providerId: string): { cooldownMs?: number } {
    const cooldownMs = this.quota.retryAfterMs(providerId);
    return cooldownMs > 0 ? { cooldownMs } : {};
  }

  /**
   * A caller-supplied model is kept only when the snapshot's provider offers
   * it: in its cached catalogue for a third-party provider, or a Claude id
   * for direct Anthropic. Anything else (typically a model the frontend
   * still holds for the previous provider) is ignored. Job pins accept tier
   * aliases before calling this (see `resolveForProvider`).
   */
  private acceptRequestedModel(
    requested: string | undefined,
    thirdParty: boolean,
    catalog: readonly string[] | null,
    providerId: string,
  ): string | undefined {
    const model = requested?.trim();
    if (!model) return undefined;
    const accepted = thirdParty
      ? catalog !== null && catalog.includes(model)
      : model.startsWith('claude-') || TIER_ALIASES.has(model.toLowerCase());
    if (!accepted) {
      this.logger.warn(
        '[WorkspaceLlmResolver] Ignoring a requested model the workspace provider does not offer',
        { requested: model, providerId },
      );
      return undefined;
    }
    return model;
  }

  /**
   * Stale-model pre-flight: a model absent from the provider's cached list is
   * replaced by the provider's tier mapping (opus → sonnet → haiku, the order
   * `resolveModel` uses for `default`), the first tier the list contains.
   * No cached list, or no tier in it → the model is kept (swapping one
   * unlisted id for another fixes nothing); this never blocks a run.
   */
  private ensureAvailable(
    profile: ProviderProfile,
    catalog: readonly string[] | null,
  ): string {
    if (!catalog || catalog.includes(profile.model)) return profile.model;
    const fallback = [
      profile.authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL,
      profile.authEnv.ANTHROPIC_DEFAULT_SONNET_MODEL,
      profile.authEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL,
    ].find(
      (m): m is string =>
        typeof m === 'string' && m.length > 0 && catalog.includes(m),
    );
    if (!fallback) return profile.model;
    this.logger.warn(
      '[WorkspaceLlmResolver] Saved model is not offered by the workspace provider — using its default tier',
      { model: profile.model, fallback, providerId: profile.providerId },
    );
    return fallback;
  }
}
