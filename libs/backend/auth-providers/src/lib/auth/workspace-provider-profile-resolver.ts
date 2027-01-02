import {
  CONNECTION_DISPLAY_NAMES,
  connectionDisplayName,
} from '@ptah-extension/shared';
/**
 * Workspace Provider Profile Resolver
 *
 * Resolves a per-workspace {@link ProviderProfile} for the INTERACTIVE chat path
 * so concurrent workspaces can run against different AI providers without the
 * process-global auth env (which reflects only the last-configured provider)
 * cross-contaminating sessions.
 *
 * Auth is already PERSISTED per-workspace (path-hashed settings); the defect this
 * fixes is that the RUNTIME application of that auth is global. Rather than
 * rewrite the AuthEnv singleton into a keyed map (Phase 3), this builds an
 * ISOLATED `authEnv` snapshot for the workspace's provider and hands it to
 * `SdkAgentAdapter.startChatSession({ providerProfile })` — mirroring how
 * `PtahCliRegistry.getProfile()` isolates per-agent auth for the CLI path.
 *
 * Correctness scope:
 * - Non-proxy providers (direct Anthropic, Ollama / Ollama Cloud, Z.AI, and
 *   other api-key passthroughs) get a fully isolated snapshot — these
 *   work concurrently across workspaces after this change.
 * - Proxy-based providers (OpenRouter/Sakana/LM
 *   Studio translation proxies) require a running local proxy. Phase 3: this
 *   resolver acquires a pooled proxy from {@link ProviderProxyPool} (one
 *   instance per provider configuration, shared by the workspaces on it,
 *   independent of the auth strategies' proxies), so concurrent workspaces run
 *   different proxy providers with zero cross-workspace interference.
 * - Every chat session gets a snapshot, with or without a workspace override.
 *   Without one (missing credentials, unknown provider, proxy start failure)
 *   the session may use the shared AuthEnv only when that env is configured
 *   for the same provider; otherwise the session is refused
 *   ({@link WorkspaceProviderProfileResolver.resolveProviderProfileForWorkspace}).
 */

import { injectable, inject } from 'tsyringe';
import {
  Logger,
  TOKENS,
  ConfigManager,
  type IAuthSecretsService,
} from '@ptah-extension/vscode-core';
import {
  resolveCodexModel,
  type AuthEnv,
  type ProviderProfile,
  type SessionRuntimeIdentity,
  type RuntimeHostCapabilities,
  type RuntimeConsumer,
  type CodexProfileSeed,
  type CodexConnectionId,
  isCodexConnectionId,
  type ProviderSessionSeed,
  sessionRuntimeIdentityMismatch,
  type AnthropicProvider,
  createEmptyAuthEnv,
  getAnthropicProvider,
  isProviderSessionProviderId,
  getProviderAuthEnvVar,
  OLLAMA_CLOUD_DIRECT_BASE_URL,
  ANTHROPIC_DIRECT_PROVIDER_ID,
  CLAUDE_CLI_PROVIDER_ID,
  sameStoredProvider,
} from '@ptah-extension/shared';
import {
  ALL_TIER_ENV_KEYS,
  AuthRequiredError,
  buildTierCapabilityEnv,
  sharedAmbientEnvSeed,
} from '@ptah-extension/agent-sdk';
import { AUTH_PROVIDERS_TOKENS } from '../di/tokens';
import {
  normalizeCodexHomeKey,
  normalizeCodexWorkspaceKey,
} from '@ptah-extension/codex-runtime';
import type { CodexHomeResolver } from '../providers/codex/codex-home-resolver';
import type { ProviderModelsService } from '../provider-models.service';
import {
  ActiveProviderResolver,
  type ActiveAuth,
  type AuthCredentialProbe,
} from './active-provider-resolver';
import type { AuthManager } from './auth-manager';
import type { ModelResolver } from './model-resolver';
import { NativeApiKeyAccess } from './native-api-key-access';
import type { ProviderProxyPool } from './provider-proxy-pool';
import { isClaudeModel, isStoredModelOffered } from './stored-model-offer';
import {
  providerSessionTargetOf,
  resolveProviderSessionExecution,
} from './provider-session-execution';
import { API_KEY_RECOVERY_HINT } from './auth-method.utils';
import { ClaudeAmbientLoginStatusReader } from '../accounts/claude-ambient-login-status';
import { OLLAMA_AUTH_TOKEN_PLACEHOLDER } from '../providers/local';
import type { IOpenRouterAuthService } from '../providers/openrouter';
import { codexNativeRuntimeRequired } from './codex-native-runtime-refusal';
import { providerSessionNativeRuntimeRequired } from './provider-session-runtime-refusal';

/**
 * Single direct Anthropic API key lookup shared by both the credential probe
 * and the isolated Setup profile builder, so env-only `ANTHROPIC_API_KEY`
 * behaves identically across probe and dispatch.
 */
export async function resolveDirectApiKey(
  authSecrets: Pick<IAuthSecretsService, 'getCredential'>,
): Promise<string | null> {
  const stored = (await authSecrets.getCredential('apiKey'))?.trim();
  if (stored) return stored;
  // The startup seed, not live `process.env`: the auth names are scrubbed
  // from it at startup (D-1), and the seed honours a credential removal.
  const envKey = sharedAmbientEnvSeed().value('ANTHROPIC_API_KEY')?.trim();
  return envKey || null;
}

/**
 * True when `id` is a concrete model identifier rather than empty/whitespace
 * or an SDK tier alias (`default`, `opus`, `sonnet`, `haiku`).
 */
export function isConcreteModelId(id: string | null | undefined): boolean {
  if (typeof id !== 'string') return false;
  const trimmed = id.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  return (
    lower !== 'default' &&
    lower !== 'opus' &&
    lower !== 'sonnet' &&
    lower !== 'haiku'
  );
}

/**
 * True when `id` is a bare SDK tier alias (`default`, `opus`, `sonnet`,
 * `haiku`), case-insensitively.
 */
export function isTierAliasModelId(id: string | null | undefined): boolean {
  if (typeof id !== 'string') return false;
  const trimmed = id.trim();
  return trimmed.length > 0 && !isConcreteModelId(trimmed);
}

/**
 * Setup model admission for one auth method. Every provider accepts a
 * concrete model id. Direct Anthropic (`claudeCli` / `apiKey`) also accepts a
 * bare tier alias: it has no registry `defaultTiers` and no live catalogue to
 * turn the alias into a dated id, and the Claude Agent SDK/CLI resolves the
 * alias itself, the same way the chat path sends it (`ModelResolver.resolve`
 * keeps the alias for `isDirectAnthropic`). Third-party providers still need a
 * concrete id: a bare alias there is sent verbatim and the endpoint rejects it.
 */
export function isSetupModelIdForAuth(
  id: string | null | undefined,
  authMethod: ActiveAuth['authMethod'],
): boolean {
  if (isConcreteModelId(id)) return true;
  return (
    (authMethod === 'claudeCli' || authMethod === 'apiKey') &&
    isTierAliasModelId(id)
  );
}

export type SetupProfileBuildResult =
  | { readonly ok: true; readonly profile: ProviderProfile }
  | {
      readonly ok: false;
      readonly kind: 'invalid';
      readonly cause:
        | 'provider-unknown'
        | 'provider-unsupported'
        | 'model-stale'
        | 'not-signed-in';
    }
  | {
      readonly ok: false;
      readonly kind: 'unavailable';
      readonly cause: 'provider-unavailable';
    };

/**
 * Start a workspace snapshot with every tier-scoped key PRESENT and
 * `undefined`.
 *
 * The session env is `{ ...process.env, ...snapshot }`, and the globally
 * active provider writes its tier vars (`_MODEL`, `_NAME`, `_DESCRIPTION`,
 * `_SUPPORTED_CAPABILITIES`) into `process.env`. A key the snapshot leaves
 * absent therefore inherits the global provider's value — e.g. one provider's
 * capability allowlist applied to another provider's opus model. A present
 * `undefined` wins the spread and is then dropped before spawn
 * (`stripUndefinedEnv` / `child_process`), so the subprocess sees the key as
 * unset.
 *
 * `''` would NOT do: the runtime only skips a capability override when the
 * var is `undefined`; an empty string is parsed as an empty allowlist and
 * disables every capability of the matching tier model.
 */
function createIsolatedSnapshot(): AuthEnv {
  const snapshot = createEmptyAuthEnv();
  for (const key of ALL_TIER_ENV_KEYS) {
    snapshot[key] = undefined;
  }
  return snapshot;
}

export interface ExecutionProfileRequest {
  workspacePath: string;
  requestedModel: string;
  /**
   * `requestedModel` is the stored model setting, not the caller's choice.
   * Only the Claude branch checks it with {@link
   * WorkspaceProviderProfileResolver.resolveStoredModel}; the native branch
   * maps every model to the Codex catalog.
   */
  requestedModelIsStored?: boolean;
  existingIdentity?: SessionRuntimeIdentity;
  hostCapabilities: RuntimeHostCapabilities;
  consumer: RuntimeConsumer;
}

export type ResolvedExecutionProfile =
  | {
      runtime: 'claude-sdk';
      /** The model the Claude session runs on. */
      model: string;
      providerProfile: ProviderProfile | undefined;
    }
  | {
      runtime: 'codex-app-server';
      seed: CodexProfileSeed;
      modelSubstitution?: {
        readonly requested: string;
        readonly used: string;
        readonly reason: 'not-in-catalog' | 'case-mismatch';
      };
    }
  | {
      runtime: 'provider-session';
      seed: ProviderSessionSeed;
    };

@injectable()
export class WorkspaceProviderProfileResolver {
  private readonly credentialProbe: AuthCredentialProbe;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.CONFIG_MANAGER) private readonly config: ConfigManager,
    @inject(TOKENS.AUTH_SECRETS_SERVICE)
    private readonly authSecrets: IAuthSecretsService,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS)
    private readonly providerModels: ProviderModelsService,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_MODEL_RESOLVER)
    private readonly modelResolver: ModelResolver,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_ACTIVE_PROVIDER_RESOLVER)
    private readonly activeProviderResolver: ActiveProviderResolver,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_AUTH_MANAGER)
    private readonly authManager: AuthManager,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_PROXY_POOL)
    private readonly proxyPool: ProviderProxyPool,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_RESOLVER)
    private readonly codexHome: CodexHomeResolver,
    @inject(ClaudeAmbientLoginStatusReader)
    ambientLogin: Pick<ClaudeAmbientLoginStatusReader, 'read'>,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_OPENROUTER_AUTH, { isOptional: true })
    private readonly openRouterAuth?: IOpenRouterAuthService,
    @inject(NativeApiKeyAccess)
    private readonly nativeKeys: Pick<
      NativeApiKeyAccess,
      'status'
    > = new NativeApiKeyAccess(authSecrets),
  ) {
    this.credentialProbe = {
      hasAnthropicApiKey: async () =>
        (await resolveDirectApiKey(authSecrets)) !== null,
      isClaudeCliConnected: async () =>
        (await ambientLogin.read()).state === 'connected',
    };
  }

  /**
   * Unified credential probe used by Setup resolution so direct API key
   * (stored or env) and Claude CLI readiness agree between probe and builder.
   */
  getSetupCredentialProbe(): AuthCredentialProbe {
    return this.credentialProbe;
  }

  /**
   * Resolve the workspace's active auth for Unset Setup resolution using the
   * unified credential probe.
   */
  resolveSetupWorkspaceAuth(workspacePath: string): Promise<ActiveAuth> {
    return this.resolveAuthForPath(workspacePath);
  }

  /**
   * The auth that `workspacePath` resolves to, with the credential-aware
   * default ({@link ActiveProviderResolver.resolveActiveAuthWithDefault}) —
   * the same rule global initialization applies.
   */
  private resolveAuthForPath(workspacePath: string): Promise<ActiveAuth> {
    return this.activeProviderResolver.resolveActiveAuthWithDefault(
      this.credentialProbe,
      workspacePath,
    );
  }

  /** Select a runtime before materializing credentials or starting a proxy. */
  async resolveExecutionProfile(
    input: ExecutionProfileRequest,
  ): Promise<ResolvedExecutionProfile> {
    const { workspacePath, requestedModel, existingIdentity } = input;
    const resumeNative = existingIdentity?.runtime === 'codex-app-server';
    if (resumeNative && !this.hasNativeCodexCapability(input)) {
      throw new AuthRequiredError(
        'This session requires a host with native Codex support.',
      );
    }
    // Resume uses the persisted connection even if the workspace has changed.
    const servingProviderId = existingIdentity
      ? existingIdentity.providerId
      : this.activeProviderResolver.resolveActiveAuthForPath(workspacePath)
          .providerId;
    if (resumeNative && !isCodexConnectionId(servingProviderId)) {
      throw new AuthRequiredError(
        'Cannot resume native Codex session: providerId changed.',
      );
    }
    if (isCodexConnectionId(servingProviderId)) {
      if (
        !resumeNative &&
        (existingIdentity || !this.hasNativeCodexCapability(input))
      ) {
        this.rejectLegacyCodexProfile(servingProviderId);
      }
      const home = this.codexHome.path;
      let normalizedHome: string;
      let storedHome: string | undefined;
      try {
        normalizedHome = normalizeCodexHomeKey(home, process.platform);
        if (resumeNative) {
          storedHome = normalizeCodexHomeKey(
            existingIdentity.codex.normalizedHome,
            process.platform,
          );
        }
      } catch {
        throw new AuthRequiredError(
          'Cannot use native Codex session: normalizedHome is invalid.',
        );
      }
      let workspaceId: string;
      let storedWorkspaceId: string | undefined;
      try {
        workspaceId = normalizeCodexWorkspaceKey(
          workspacePath,
          process.platform,
        );
        if (resumeNative) {
          storedWorkspaceId = normalizeCodexWorkspaceKey(
            existingIdentity.workspaceId,
            process.platform,
          );
        }
      } catch {
        throw new AuthRequiredError(
          'Cannot use native Codex session: workspaceId is invalid.',
        );
      }
      if (resumeNative) {
        const mismatch = sessionRuntimeIdentityMismatch(
          {
            ...existingIdentity,
            workspaceId: storedWorkspaceId ?? workspaceId,
            codex: { normalizedHome: storedHome ?? normalizedHome },
          },
          {
            ...existingIdentity,
            providerId: servingProviderId,
            workspaceId,
            codex: { normalizedHome },
          },
        );
        if (mismatch) {
          throw new AuthRequiredError(
            `Cannot resume native Codex session: ${mismatch} changed.`,
          );
        }
      }
      const { model, modelSubstitution } =
        this.resolveNativeCodexModel(requestedModel);
      return {
        runtime: 'codex-app-server',
        ...(modelSubstitution ? { modelSubstitution } : {}),
        seed: {
          providerId: servingProviderId,
          consumer: input.consumer,
          workspacePath,
          home,
          normalizedHome,
          model,
          existingIdentity,
        },
      };
    }
    const providerSession = providerSessionTargetOf(
      input,
      () => servingProviderId,
    );
    if (providerSession) {
      const execution = resolveProviderSessionExecution(
        input,
        providerSession,
        (id) => this.providerModels.getCachedModelIds(id),
        () =>
          this.activeProviderResolver.resolveActiveAuthForPath(workspacePath)
            .providerId,
      );
      const { providerId } = execution.seed;
      if (
        providerId === 'gemini-api' &&
        (await this.nativeKeys.status(providerId)).status !== 'saved'
      ) {
        throw new AuthRequiredError(
          `${CONNECTION_DISPLAY_NAMES['gemini-api']} requires a saved API key.`,
          {
            providerId,
            recoveryHint: 'Save a Gemini API key in Settings and retry.',
          },
        );
      }
      return execution;
    }
    // A stored Claude SDK session can resume with either direct Claude
    // connection. Other stored providers must still match exactly.
    if (existingIdentity) {
      const active = await this.resolveAuthForPath(workspacePath);
      if (!sameStoredProvider(existingIdentity.providerId, active.providerId)) {
        this.rejectStoredProviderMismatch(
          existingIdentity.providerId,
          active.providerId,
          input,
        );
      }
    }
    const model = input.requestedModelIsStored
      ? this.resolveStoredModel(workspacePath, requestedModel)
      : requestedModel;
    const providerProfile = existingIdentity
      ? await this.resolveProviderProfileForWorkspace(
          workspacePath,
          model,
          existingIdentity.providerId,
        )
      : await this.resolveProviderProfileForWorkspace(workspacePath, model);
    return {
      runtime: 'claude-sdk',
      model,
      providerProfile,
    };
  }

  private hasNativeCodexCapability(input: ExecutionProfileRequest): boolean {
    switch (input.consumer) {
      case 'chat':
        return input.hostCapabilities.nativeCodex;
      case 'gateway':
        return input.hostCapabilities.nativeCodexGateway === true;
      case 'lane':
        return false;
      default: {
        const consumer: never = input.consumer;
        return consumer;
      }
    }
  }

  private resolveNativeCodexModel(requestedModel: string): {
    model: string;
    modelSubstitution?: Extract<
      ResolvedExecutionProfile,
      { runtime: 'codex-app-server' }
    >['modelSubstitution'];
  } {
    const requested = requestedModel.trim();
    const tier = requested.toLowerCase();
    const model = resolveCodexModel(requested);
    if (!requested || tier === 'default') {
      return {
        model,
        modelSubstitution: {
          requested: requestedModel,
          used: model,
          reason: 'not-in-catalog',
        },
      };
    }
    // Dynamic catalogs can contain IDs unknown to this Ptah release. Codex is
    // the authority on a requested ID; never substitute from a static list.
    return { model };
  }

  /**
   * Resolve the provider profile for one chat session (start, resume, slash
   * relaunch) in `workspacePath`.
   *
   * Every session gets an isolated snapshot of the provider its workspace
   * resolves to — its own override, else the app- then global-scoped provider
   * — so a later auth change in another workspace (which rewrites the shared
   * AuthEnv) cannot move this session's next query to another provider.
   *
   * When no snapshot can be built (unknown provider, missing credentials,
   * proxy start failure):
   * - returns `undefined` — the session uses the shared AuthEnv — only when the
   *   shared AuthEnv is configured for this same provider;
   * - otherwise throws {@link AuthRequiredError} rather than run the session on
   *   another workspace's provider and credentials.
   */
  async resolveProviderProfileForWorkspace(
    workspacePath: string,
    requestedModel: string,
    expectedProviderId?: string,
  ): Promise<ProviderProfile | undefined> {
    const active = await this.resolveAuthForPath(workspacePath);
    if (
      expectedProviderId &&
      !sameStoredProvider(expectedProviderId, active.providerId)
    ) {
      this.rejectStoredProviderMismatch(expectedProviderId, active.providerId);
    }
    const profile = await this.buildProfile(
      active,
      workspacePath,
      requestedModel,
    );
    if (profile) {
      return profile;
    }

    const shared = this.authManager.getConfiguredAuth();
    if (
      shared &&
      shared.authMethod === active.authMethod &&
      sameStoredProvider(shared.providerId, active.providerId)
    ) {
      this.logger.info(
        '[WorkspaceProviderProfileResolver] No isolated snapshot — the shared auth env serves the same provider, using it',
        { ...active, workspacePath },
      );
      return undefined;
    }

    this.logger.warn(
      '[WorkspaceProviderProfileResolver] No isolated snapshot and the shared auth env serves a different provider — refusing the session',
      {
        ...active,
        workspacePath,
        sharedProviderId: shared?.providerId ?? null,
      },
    );
    if (active.authMethod === 'apiKey') {
      throw new AuthRequiredError(
        `Cannot start this session: the Anthropic API key is not ready. ${API_KEY_RECOVERY_HINT}`,
        {
          providerId: active.providerId,
          recoveryHint: API_KEY_RECOVERY_HINT,
        },
      );
    }
    const providerName = this.providerDisplayName(active);
    throw new AuthRequiredError(
      `Cannot start this session: ${providerName} is not ready for this workspace, and the active connection uses a different provider. Check ${providerName} in Settings and retry.`,
      {
        providerId: active.providerId,
        recoveryHint: `Check ${providerName} in Settings and retry.`,
      },
    );
  }

  /**
   * Build the isolated profile for the provider that `workspacePath` resolves
   * to — its own override when it has one, else the app- then global-scoped
   * provider. Used by callers that must never ride the process-wide auth env
   * (one-shot workflows, `WorkspaceLlmResolver`) and decide on their own what
   * to do without a snapshot. `''` resolves the app/global provider (rootless
   * callers).
   *
   * Returns `undefined` when no isolated snapshot can be built (unknown
   * provider, missing credentials, proxy start failure); logged here.
   */
  async buildProfileForPath(
    workspacePath: string,
    requestedModel: string,
  ): Promise<ProviderProfile | undefined> {
    return this.buildProfile(
      await this.resolveAuthForPath(workspacePath),
      workspacePath,
      requestedModel,
    );
  }

  /**
   * Build the isolated profile for an EXPLICIT third-party provider id,
   * instead of whichever provider `workspacePath` resolves to. Used by a
   * caller that pins its own provider rather than following the workspace's
   * active one (#1531 Phase A: a scheduled job's `providerId`).
   *
   * Scheduled jobs pin registry ids, including the native Claude CLI login.
   * The direct API key is excluded by assertProviderId. Codex and provider
   * sessions still reject inside buildProfile.
   */
  async buildProfileForProvider(
    providerId: string,
    workspacePath: string,
    requestedModel: string,
  ): Promise<ProviderProfile | undefined> {
    return this.buildProfile(
      { authMethod: 'thirdParty', providerId },
      workspacePath,
      requestedModel,
    );
  }

  /**
   * Build an isolated {@link ProviderProfile} for Setup execution with a
   * discriminated error classification (`undefined` never classifies auth).
   *
   * Guarantees:
   * - `concreteModel` must be a concrete model ID and is assigned directly
   *   without `resolveModel` rewriting. The one exception is direct Anthropic
   *   (`claudeCli` / `apiKey`), which also accepts a bare tier alias
   *   (`default`/`opus`/`sonnet`/`haiku`) that the Claude CLI resolves itself
   *   ({@link isSetupModelIdForAuth}).
   * - Direct `apiKey` uses {@link resolveDirectApiKey} (stored or env
   *   `ANTHROPIC_API_KEY`).
   * - `claudeCli` requires `credentialProbe.isClaudeCliConnected()`.
   * - Proxy providers verify credentials/OAuth BEFORE calling
   *   `proxyPool.acquire`, separating `not-signed-in` from
   *   `provider-unavailable`.
   * - Asserts `modelResolver.resolve(concreteModel, profile.authEnv) === concreteModel`
   *   (the exact rewrite check `SdkQueryRunnerService` runs via
   *   `SdkModelService.resolveModelId`) so no silent dispatch-time rewrite can
   *   occur.
   */
  async buildSetupProfile(
    { authMethod, providerId }: ActiveAuth,
    workspacePath: string,
    concreteModel: string,
  ): Promise<SetupProfileBuildResult> {
    if (
      isCodexConnectionId(providerId) ||
      isProviderSessionProviderId(providerId)
    ) {
      return { ok: false, kind: 'invalid', cause: 'provider-unsupported' };
    }

    const trimmedModel =
      typeof concreteModel === 'string' ? concreteModel.trim() : '';
    if (!isSetupModelIdForAuth(trimmedModel, authMethod)) {
      return { ok: false, kind: 'invalid', cause: 'model-stale' };
    }
    // A direct-Anthropic tier alias is sent lowercase, the form the SDK and
    // `modelResolver.resolve` use, so the dispatch check below cannot fail on
    // case alone (`Sonnet` → `sonnet`).
    const model = isTierAliasModelId(trimmedModel)
      ? trimmedModel.toLowerCase()
      : trimmedModel;

    let profile: ProviderProfile;
    if (authMethod === 'claudeCli') {
      const connected = await this.credentialProbe.isClaudeCliConnected();
      if (!connected) {
        return { ok: false, kind: 'invalid', cause: 'not-signed-in' };
      }
      const snapshot = createIsolatedSnapshot();
      snapshot.ANTHROPIC_API_KEY = '';
      snapshot.ANTHROPIC_AUTH_TOKEN = '';
      snapshot.ANTHROPIC_BASE_URL = '';
      profile = {
        providerId: CLAUDE_CLI_PROVIDER_ID,
        authEnv: snapshot,
        model,
      };
    } else if (authMethod === 'apiKey') {
      const apiKey = await resolveDirectApiKey(this.authSecrets);
      if (!apiKey) {
        return { ok: false, kind: 'invalid', cause: 'not-signed-in' };
      }
      const snapshot = createIsolatedSnapshot();
      snapshot.ANTHROPIC_API_KEY = apiKey;
      snapshot.ANTHROPIC_AUTH_TOKEN = '';
      snapshot.ANTHROPIC_BASE_URL = '';
      profile = {
        providerId: ANTHROPIC_DIRECT_PROVIDER_ID,
        authEnv: snapshot,
        model,
      };
    } else {
      const provider = getAnthropicProvider(providerId);
      if (!provider) {
        return { ok: false, kind: 'invalid', cause: 'provider-unknown' };
      }

      if (provider.nativeAuth === true) {
        const connected = await this.credentialProbe.isClaudeCliConnected();
        if (!connected) {
          return { ok: false, kind: 'invalid', cause: 'not-signed-in' };
        }
        const snapshot = createIsolatedSnapshot();
        snapshot.ANTHROPIC_API_KEY = '';
        snapshot.ANTHROPIC_AUTH_TOKEN = '';
        snapshot.ANTHROPIC_BASE_URL = '';
        profile = {
          providerId: CLAUDE_CLI_PROVIDER_ID,
          authEnv: snapshot,
          model,
        };
      } else if (provider.requiresProxy === true) {
        const hasCreds = await this.hasProxyCredentials(providerId, provider);
        if (!hasCreds) {
          return { ok: false, kind: 'invalid', cause: 'not-signed-in' };
        }
        let acquired: { baseUrl: string; authToken: string } | undefined;
        try {
          acquired = await this.proxyPool.acquire(
            workspacePath,
            providerId,
            provider,
          );
        } catch (error: unknown) {
          this.logger.warn(
            '[WorkspaceProviderProfileResolver] Failed to acquire isolated proxy for Setup',
            {
              providerId,
              workspacePath,
              error: error instanceof Error ? error.name : 'unknown',
            },
          );
          return {
            ok: false,
            kind: 'unavailable',
            cause: 'provider-unavailable',
          };
        }
        if (!acquired) {
          this.logger.warn(
            '[WorkspaceProviderProfileResolver] No isolated proxy acquired for Setup',
            { providerId, workspacePath },
          );
          return {
            ok: false,
            kind: 'unavailable',
            cause: 'provider-unavailable',
          };
        }
        const snapshot = createIsolatedSnapshot();
        snapshot.ANTHROPIC_BASE_URL = acquired.baseUrl;
        snapshot.ANTHROPIC_AUTH_TOKEN = acquired.authToken;
        snapshot.ANTHROPIC_API_KEY = '';
        this.applyProviderTiers(snapshot, providerId);
        profile = {
          providerId,
          authEnv: snapshot,
          model,
          baseUrl: acquired.baseUrl,
        };
      } else {
        const snapshot = createIsolatedSnapshot();
        const customUrl = this.config
          .get<string>(`provider.${providerId}.baseUrl`)
          ?.trim();
        if (provider.authType === 'none') {
          if (providerId === 'ollama-cloud' && !customUrl) {
            const cloudKey = (
              await this.authSecrets.getProviderKey('ollama-cloud')
            )?.trim();
            if (cloudKey) {
              snapshot.ANTHROPIC_BASE_URL = OLLAMA_CLOUD_DIRECT_BASE_URL;
              snapshot.ANTHROPIC_AUTH_TOKEN = cloudKey;
            } else {
              snapshot.ANTHROPIC_BASE_URL = provider.baseUrl;
              snapshot.ANTHROPIC_AUTH_TOKEN = OLLAMA_AUTH_TOKEN_PLACEHOLDER;
            }
          } else {
            snapshot.ANTHROPIC_BASE_URL = customUrl || provider.baseUrl;
            snapshot.ANTHROPIC_AUTH_TOKEN = OLLAMA_AUTH_TOKEN_PLACEHOLDER;
          }
          snapshot.ANTHROPIC_API_KEY = '';
          this.applyProviderTiers(snapshot, providerId);
          profile = {
            providerId,
            authEnv: snapshot,
            model,
            baseUrl: snapshot.ANTHROPIC_BASE_URL,
          };
        } else {
          const providerKey = (
            await this.authSecrets.getProviderKey(providerId)
          )?.trim();
          if (!providerKey) {
            return { ok: false, kind: 'invalid', cause: 'not-signed-in' };
          }
          const baseUrl = this.directBaseUrl(providerId, provider);
          const authEnvVar = getProviderAuthEnvVar(providerId);
          snapshot.ANTHROPIC_API_KEY = '';
          snapshot.ANTHROPIC_AUTH_TOKEN = '';
          snapshot.ANTHROPIC_BASE_URL = baseUrl;
          snapshot[authEnvVar as keyof AuthEnv] = providerKey;
          this.applyProviderTiers(snapshot, providerId);
          profile = {
            providerId,
            authEnv: snapshot,
            model,
            baseUrl,
          };
        }
      }
    }

    // Assert no silent dispatch-time rewrite (`SdkQueryRunnerService` resolves
    // via `SdkModelService.resolveModelId`, which delegates to `modelResolver`).
    const resolvedAtDispatch = this.modelResolver.resolve(
      model,
      profile.authEnv,
    );
    if (resolvedAtDispatch !== model) {
      this.logger.warn(
        '[WorkspaceProviderProfileResolver] Setup model would be rewritten at dispatch — rejecting as model-stale',
        { providerId: profile.providerId, model, resolvedAtDispatch },
      );
      return { ok: false, kind: 'invalid', cause: 'model-stale' };
    }

    return { ok: true, profile };
  }

  /**
   * Verify credential/OAuth presence for a proxy-requiring provider BEFORE
   * acquiring a proxy instance, so missing/expired credentials surface as
   * `not-signed-in` rather than `provider-unavailable`.
   */
  private async hasProxyCredentials(
    providerId: string,
    provider: AnthropicProvider,
  ): Promise<boolean> {
    if (provider.authType === 'none') {
      return true;
    }
    if (providerId === 'openrouter') {
      if (this.openRouterAuth) {
        try {
          return await this.openRouterAuth.isAuthenticated();
        } catch (error: unknown) {
          // degradation-audit: reported - logged here; Setup resolution then reports not signed in.
          this.logger.warn(
            '[WorkspaceProviderProfileResolver] Sign-in check failed; Setup treats the provider as not signed in',
            {
              providerId: providerId,
              error: error instanceof Error ? error.name : 'unknown',
            },
          );
          return false;
        }
      }
      return Boolean(
        (await this.authSecrets.getProviderKey(providerId))?.trim(),
      );
    }
    if (provider.authType === 'apiKey' || provider.authType === undefined) {
      return Boolean(
        (await this.authSecrets.getProviderKey(providerId))?.trim(),
      );
    }
    return false;
  }

  /**
   * The model a send without its own `model` runs on: the stored model,
   * unless it belongs to another provider than the one `workspacePath`
   * resolves to — then `'default'` (the provider's default, as for an empty
   * stored value). Reads cached model
   * lists only — no network. Stored settings are not changed, so switching
   * back to the previous provider keeps its choice.
   */
  resolveStoredModel(workspacePath: string, storedModel: string): string {
    const model = storedModel || 'default';
    const { providerId } =
      this.activeProviderResolver.resolveActiveAuthForPath(workspacePath);
    if (
      isStoredModelOffered(model, providerId, (id) =>
        this.providerModels.getCachedModelIds(id),
      )
    ) {
      return model;
    }
    this.logger.info(
      '[WorkspaceProviderProfileResolver] Stored model belongs to another provider — using the workspace provider default',
      { storedModel: model, providerId, workspacePath },
    );
    return 'default';
  }

  /**
   * Whether `model` can run on `providerId`, a provider with a native runtime
   * (Codex or a provider session), which has no Claude SDK profile to list.
   * Reads the cached catalogue only; with one, only a listed id is admitted
   * (a Claude id too: Antigravity offers some).
   *
   * With no catalogue on hand the native runtime checks a non-Claude id. A
   * Claude id or alias is refused: Codex never offers one, and a provider
   * session would silently start on its own default instead of the unchecked
   * id, so that refusal says the catalogue is unavailable.
   */
  admitNativeRuntimeModel(
    providerId: string,
    model: string,
  ): {
    readonly model: string;
    readonly catalog: readonly string[] | null;
  } & (
    | { readonly admitted: true }
    | {
        readonly admitted: false;
        readonly reason: 'not-offered' | 'catalog-unavailable';
      }
  ) {
    const isCodex = isCodexConnectionId(providerId);
    const resolved = isCodex ? resolveCodexModel(model) : model.trim();
    const catalog = this.providerModels.getCachedModelIds(providerId);
    const result = { model: resolved, catalog };
    if (
      resolved &&
      (catalog ? catalog.includes(resolved) : !isClaudeModel(resolved))
    ) {
      return { ...result, admitted: true };
    }
    return {
      ...result,
      admitted: false,
      reason:
        resolved && !catalog && !isCodex
          ? 'catalog-unavailable'
          : 'not-offered',
    };
  }

  /** User-facing name of a resolved non-API-key provider for error messages. */
  private providerDisplayName({ authMethod, providerId }: ActiveAuth): string {
    if (authMethod === 'claudeCli') {
      return 'the Claude CLI login';
    }
    return getAnthropicProvider(providerId)?.name ?? providerId;
  }

  private async buildProfile(
    { authMethod, providerId }: ActiveAuth,
    workspacePath: string,
    requestedModel: string,
  ): Promise<ProviderProfile | undefined> {
    // This also protects callers that bypass resolveExecutionProfile, including
    // hosts whose AGENT_ADAPTER alias points directly at SdkAgentAdapter.
    if (isCodexConnectionId(providerId))
      this.rejectLegacyCodexProfile(providerId);
    if (isProviderSessionProviderId(providerId)) {
      throw providerSessionNativeRuntimeRequired(providerId);
    }
    try {
      if (authMethod === 'claudeCli') {
        return this.buildNativeAnthropicProfile(requestedModel);
      }
      if (authMethod === 'apiKey') {
        return await this.buildDirectApiKeyProfile(requestedModel);
      }

      const provider = getAnthropicProvider(providerId);
      if (!provider) {
        this.logger.warn(
          '[WorkspaceProviderProfileResolver] Unknown per-workspace provider — no isolated snapshot',
          { providerId, workspacePath },
        );
        return undefined;
      }

      if (provider.nativeAuth === true) {
        return this.buildNativeAnthropicProfile(requestedModel);
      }

      if (provider.requiresProxy === true) {
        return await this.buildProxyProviderProfile(
          providerId,
          provider,
          requestedModel,
          workspacePath,
        );
      }

      return await this.buildDirectThirdPartyProfile(
        providerId,
        provider,
        requestedModel,
      );
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn here; the caller gets
      // undefined (no isolated snapshot) and uses the global provider.
      this.logger.warn(
        '[WorkspaceProviderProfileResolver] Failed to resolve per-workspace provider profile — no isolated snapshot',
        {
          providerId,
          workspacePath,
          error: error instanceof Error ? error.message : String(error),
        },
      );
      return undefined;
    }
  }

  private rejectLegacyCodexProfile(providerId: CodexConnectionId): never {
    throw codexNativeRuntimeRequired(
      'Use the Ptah desktop app (Electron) with native Codex enabled.',
      providerId,
    );
  }

  private rejectStoredProviderMismatch(
    storedProviderId: string,
    activeProviderId: string,
    request?: ExecutionProfileRequest,
  ): never {
    const storedName =
      connectionDisplayName(storedProviderId) ?? storedProviderId;
    const activeName =
      connectionDisplayName(activeProviderId) ?? activeProviderId;
    // A fresh session on activeProviderId goes through the same checks a
    // resumed one does: a provider-session id (e.g. antigravity-cli,
    // gemini-api) only runs in Ptah's main chat, and a Codex connection id
    // needs this request's native Codex capability. Offering "start a new
    // session on X" when either would refuse it points the user at an
    // action that cannot succeed. Without a request to check against (the
    // other call site has none), default to offering it, as before.
    const freshSessionBlocked =
      !!request &&
      ((request.consumer !== 'chat' &&
        isProviderSessionProviderId(activeProviderId)) ||
        (isCodexConnectionId(activeProviderId) &&
          !this.hasNativeCodexCapability(request)));
    const freshSessionOffer = freshSessionBlocked
      ? ''
      : `, or start a new session on ${activeName}`;
    throw new AuthRequiredError(
      `This session runs on ${storedName}; this workspace now uses ${activeName}.`,
      {
        kind: 'provider-mismatch',
        providerId: storedProviderId,
        recoveryHint: `Restore ${storedName} for this workspace in Settings${freshSessionOffer}.`,
      },
    );
  }

  /**
   * Direct Anthropic via the local Claude CLI login (`~/.claude`). The snapshot
   * explicitly EMPTIES base URL + tokens so it overrides any global proxy env
   * when merged over `process.env`, letting the SDK resolve the native login.
   */
  private buildNativeAnthropicProfile(requestedModel: string): ProviderProfile {
    const snapshot = createIsolatedSnapshot();
    snapshot.ANTHROPIC_API_KEY = '';
    snapshot.ANTHROPIC_AUTH_TOKEN = '';
    snapshot.ANTHROPIC_BASE_URL = '';
    const model = this.resolveModel(requestedModel, snapshot);
    return {
      providerId: CLAUDE_CLI_PROVIDER_ID,
      authEnv: snapshot,
      model,
    };
  }

  /** Direct Anthropic via a stored API key (pay-per-token). */
  private async buildDirectApiKeyProfile(
    requestedModel: string,
  ): Promise<ProviderProfile | undefined> {
    const apiKey = (await this.authSecrets.getCredential('apiKey'))?.trim();
    if (!apiKey) {
      this.logger.warn(
        '[WorkspaceProviderProfileResolver] Workspace requests direct Anthropic API key but none is stored — no isolated snapshot',
      );
      return undefined;
    }
    const snapshot = createIsolatedSnapshot();
    snapshot.ANTHROPIC_API_KEY = apiKey;
    snapshot.ANTHROPIC_AUTH_TOKEN = '';
    snapshot.ANTHROPIC_BASE_URL = '';
    const model = this.resolveModel(requestedModel, snapshot);
    return {
      providerId: ANTHROPIC_DIRECT_PROVIDER_ID,
      authEnv: snapshot,
      model,
    };
  }

  /** The address of a keyed provider. Call it directly after the key read. */
  private directBaseUrl(
    providerId: string,
    provider: AnthropicProvider,
  ): string {
    const saved = this.config
      .get<string>(`provider.${providerId}.baseUrl`)
      ?.trim();
    return saved || provider.baseUrl;
  }

  /**
   * Anthropic-native and api-key-passthrough third-party providers that speak
   * the Anthropic protocol directly (no local translation proxy): Ollama, Ollama
   * Cloud, Z.AI, and user-defined `lane: 'anthropic'` entries. Fully
   * isolatable — these need no proxy at all, which is why they never reach
   * {@link ProviderProxyPool}.
   *
   * The registry default comes off the ALREADY-RESOLVED `provider` rather than
   * from `getProviderBaseUrl(providerId)`. For built-ins the two are the same
   * value, but `getProviderBaseUrl` falls back to the DEFAULT provider's URL
   * (OpenRouter's) for an id it cannot resolve — for a user-defined entry that
   * would forward the user's API key to a vendor they never chose. Reading
   * `provider.baseUrl` cannot mis-resolve.
   */
  private async buildDirectThirdPartyProfile(
    providerId: string,
    provider: AnthropicProvider,
    requestedModel: string,
  ): Promise<ProviderProfile | undefined> {
    const snapshot = createIsolatedSnapshot();
    const customUrl = this.config
      .get<string>(`provider.${providerId}.baseUrl`)
      ?.trim();

    if (provider.authType === 'none') {
      // Ollama / Ollama Cloud (local-native). Cloud with a stored key goes
      // direct to ollama.com; otherwise the local daemon (placeholder token).
      if (providerId === 'ollama-cloud' && !customUrl) {
        const cloudKey = (
          await this.authSecrets.getProviderKey('ollama-cloud')
        )?.trim();
        if (cloudKey) {
          snapshot.ANTHROPIC_BASE_URL = OLLAMA_CLOUD_DIRECT_BASE_URL;
          snapshot.ANTHROPIC_AUTH_TOKEN = cloudKey;
        } else {
          snapshot.ANTHROPIC_BASE_URL = provider.baseUrl;
          snapshot.ANTHROPIC_AUTH_TOKEN = OLLAMA_AUTH_TOKEN_PLACEHOLDER;
        }
      } else {
        snapshot.ANTHROPIC_BASE_URL = customUrl || provider.baseUrl;
        snapshot.ANTHROPIC_AUTH_TOKEN = OLLAMA_AUTH_TOKEN_PLACEHOLDER;
      }
      snapshot.ANTHROPIC_API_KEY = '';
      this.applyProviderTiers(snapshot, providerId);
      const model = this.resolveModel(requestedModel, snapshot);
      return {
        providerId,
        authEnv: snapshot,
        model,
        baseUrl: snapshot.ANTHROPIC_BASE_URL,
      };
    }

    // api-key passthrough (Z.AI): direct base URL + per-provider key.
    const providerKey = (
      await this.authSecrets.getProviderKey(providerId)
    )?.trim();
    if (!providerKey) {
      this.logger.warn(
        '[WorkspaceProviderProfileResolver] No API key stored for per-workspace provider — no isolated snapshot',
        { providerId },
      );
      return undefined;
    }
    const baseUrl = this.directBaseUrl(providerId, provider);
    const authEnvVar = getProviderAuthEnvVar(providerId);
    // Blank BOTH auth vars before setting the provider's own one. The session
    // env spreads `process.env` first, so an unset key would carry the global
    // provider's credential (e.g. OpenRouter's ANTHROPIC_AUTH_TOKEN) to this
    // provider's host alongside its own key.
    snapshot.ANTHROPIC_API_KEY = '';
    snapshot.ANTHROPIC_AUTH_TOKEN = '';
    snapshot.ANTHROPIC_BASE_URL = baseUrl;
    snapshot[authEnvVar as keyof AuthEnv] = providerKey;
    this.applyProviderTiers(snapshot, providerId);
    const model = this.resolveModel(requestedModel, snapshot);
    return { providerId, authEnv: snapshot, model, baseUrl };
  }

  /**
   * Proxy-based providers (OpenRouter/Sakana/LM
   * Studio translation proxies). Phase 3: acquire a pooled proxy from
   * {@link ProviderProxyPool} — one instance per provider configuration on its
   * own ephemeral port, shared by the workspaces on that configuration — so
   * workspace A and workspace B can run different proxy providers concurrently
   * without interference.
   *
   * The pool shares the OAuth/OpenRouter auth-service singletons (isolating the
   * PORT, not the machine-global credential state) and key-binds Sakana to the
   * stored key. On `undefined` (non-proxy, unknown proxy provider, missing
   * credentials, or start failure) return `undefined` — no broken proxy env;
   * the caller decides whether the shared env may serve the session.
   */
  private async buildProxyProviderProfile(
    providerId: string,
    provider: AnthropicProvider,
    requestedModel: string,
    workspacePath: string,
  ): Promise<ProviderProfile | undefined> {
    const acquired = await this.proxyPool.acquire(
      workspacePath,
      providerId,
      provider,
    );
    if (!acquired) {
      this.logger.warn(
        '[WorkspaceProviderProfileResolver] No isolated proxy acquired for proxy provider — no isolated snapshot for this workspace.',
        { providerId, workspacePath },
      );
      return undefined;
    }

    // Build an ISOLATED auth env snapshot pinned to this workspace's proxy —
    // never touching the global AuthEnv or process.env.
    const snapshot: AuthEnv = createIsolatedSnapshot();
    snapshot.ANTHROPIC_BASE_URL = acquired.baseUrl;
    snapshot.ANTHROPIC_AUTH_TOKEN = acquired.authToken;
    snapshot.ANTHROPIC_API_KEY = '';
    this.applyProviderTiers(snapshot, providerId);
    const model = this.resolveModel(requestedModel, snapshot);

    this.logger.info(
      '[WorkspaceProviderProfileResolver] Pinned workspace session to isolated proxy',
      { providerId, workspacePath, baseUrl: acquired.baseUrl },
    );
    return {
      providerId,
      authEnv: snapshot,
      model,
      baseUrl: acquired.baseUrl,
    };
  }

  /**
   * Apply the provider's tier mapping to the snapshot's
   * `ANTHROPIC_DEFAULT_*_MODEL` vars — without touching the global AuthEnv or
   * `process.env`.
   *
   * ## Tier selection: user tier, then available static default, then live tier
   *
   * Uses `ProviderModelsService.resolveEffectiveTiers`, the same rule as the
   * global env and background lanes. A missing static id yields to a live tier
   * when the known catalogue contains a replacement.
   *
   * The third link is TASK_2026_262. This method had its own copy of the first
   * two links, so the fix that closed the foreground chat path did not reach
   * here: a workspace pinned to `openrouter`, `lm-studio` or `requesty` wrote
   * nothing into its snapshot, `resolveModel` then found nothing to resolve
   * `'default'` through, and the bare word `'opus'` went to an endpoint that
   * cannot serve it. The derivation is REUSED rather than re-implemented
   * ({@link ProviderModelsService.getLiveDerivedTiers}); a second copy of the
   * rule would be a second thing to get wrong, and the three sites that write
   * these three env var names must agree on what a tier means.
   *
   * ## No out-of-band refresh here, on purpose
   *
   * `applyPersistedTiers` ends by firing an async catalogue fetch when a tier
   * is still unresolved. This method deliberately does not, for three reasons
   * that compound:
   *
   *  1. **That refresh re-applies tiers into the GLOBAL env.** Calling it from
   *     here would let a per-workspace profile repoint the process-global
   *     `authEnv` — for a provider that is very likely NOT the globally active
   *     one — which is the exact cross-workspace contamination this class was
   *     written to prevent.
   *  2. **It could not help this session anyway.** The snapshot is built
   *     synchronously and handed straight to `startChatSession`; a catalogue
   *     that lands a round trip later cannot retro-fill an object already
   *     passed on.
   *  3. **The warm is inherited.** Reaching any of the three call sites
   *     requires stored credentials for that provider, and storing them ran a
   *     strategy `configure` → `switchActiveProvider` → `applyPersistedTiers`,
   *     which already fired the refresh and persisted the catalogue to
   *     `provider.<id>.modelCatalog`. So by the time a workspace can pin a
   *     provider, the synchronous read below normally finds a catalogue.
   *
   * The residual is the same one Batch 1 measured, not a new one: if that
   * earlier fetch failed (offline at configure time), this snapshot derives
   * nothing and `resolveModel`'s backstop takes over. Retried on the next
   * activation, never on a timer.
   *
   * ---
   *
   * IF YOU ARE HERE BECAUSE OF `[claude-code:unrecognized_model]` WITH
   * `"query_source":"generate_session_title"` — that is not a Ptah defect and
   * the haiku value below is not the thing to change. Investigated in full and
   * closed with no code change (TASK_2026_315 C1); do not re-open it without
   * new evidence, because the obvious "fix" actively breaks a working path.
   *
   * What was measured, against `tmp/logs/log.log` (2026-08-23, provider
   * `ollama-cloud`):
   *
   *  - The complaint comes from the Claude Code CLI subprocess's own stderr,
   *    for an internal query Ptah neither issues nor consumes. There is no
   *    `generate_session_title` producer anywhere in this repo.
   *  - It is advisory. At `log.log:922` the subprocess emits it and proceeds to
   *    an MCP `tools/list` on the very next line; nothing aborts, and no code
   *    here reads the string.
   *  - Ptah never displays a CLI-generated title on a live path. The session
   *    name is `SessionMetadata.name`, set at SDK `init` from the user's name
   *    or `Session <date>`. Imported sessions read `customTitle`/`summary` from
   *    the CLI's `sessions-index.json`, which contributed zero entries in that
   *    run, and Ptah actively PRUNES metadata backed by the CLI's `ai-title`
   *    sidecars. So there is no user-visible symptom to fix.
   *  - The same id served Ptah's OWN haiku-tier queries in the same session
   *    without complaint (`log.log:614-624`, `:907-916`).
   *
   * Which is exactly why substituting a "recognised" Anthropic id here would be
   * the wrong trade: the user has no Anthropic credentials, so a recognised id
   * is one the configured endpoint cannot serve. We would silence a harmless
   * line about a feature Ptah does not use by breaking the memory-curator and
   * skill-synthesis queries that work today — and we would be shipping an
   * invented id, which the derivation rule in this lib's CLAUDE.md forbids by
   * construction. `ANTHROPIC_DEFAULT_HAIKU_MODEL` must keep naming a model the
   * ACTIVE provider can actually serve.
   *
   * (Note for anyone reading the finding as originally written: Ptah sets no
   * `ANTHROPIC_SMALL_FAST_MODEL` anywhere. The three writes below are the whole
   * of the tier env surface.)
   */
  private applyProviderTiers(snapshot: AuthEnv, providerId: string): void {
    const persisted = this.providerModels.getModelTiers(
      providerId,
      'mainAgent',
    );
    const { sonnet, opus, haiku } = this.providerModels.resolveEffectiveTiers(
      providerId,
      persisted,
    );
    if (sonnet) snapshot.ANTHROPIC_DEFAULT_SONNET_MODEL = sonnet;
    if (opus) snapshot.ANTHROPIC_DEFAULT_OPUS_MODEL = opus;
    if (haiku) snapshot.ANTHROPIC_DEFAULT_HAIKU_MODEL = haiku;
    Object.assign(
      snapshot,
      buildTierCapabilityEnv(providerId, { opus, sonnet, haiku }),
    );
  }

  /**
   * Resolve the requested model against the SNAPSHOT env (not the global one) so
   * a tier alias / 'default' maps to the workspace provider's model, then fall
   * back to a snapshot tier id if the alias survives (direct-Anthropic keeps
   * 'default', which is a valid SDK sentinel).
   *
   * Ladder: snapshot opus -> sonnet -> haiku -> the requested alias.
   *
   *  - No `provider.defaultTiers` rung: every caller with a provider runs
   *    {@link applyProviderTiers} first, which writes
   *    `persisted ?? defaults ?? derived` into the snapshot, so such a rung
   *    could never decide. The subsumption is pinned by a spec.
   *  - No repository model-list rung: model lists are live only. A provider
   *    with no tiers and no catalogue on hand reaches the terminal.
   *  - `model` stays as the terminal. Sending the tier word verbatim is the
   *    residual TASK_2026_262 Q2 decided NOT to convert into a failure channel:
   *    this method has no error route, and a profile that refused to build
   *    would take the workspace's chat down rather than let the endpoint say
   *    what is wrong.
   */
  private resolveModel(requestedModel: string, snapshot: AuthEnv): string {
    const requested = requestedModel?.trim() || 'default';
    let model = this.modelResolver.resolve(requested, snapshot);
    if (this.isTierAliasOrDefault(model)) {
      model =
        snapshot.ANTHROPIC_DEFAULT_OPUS_MODEL ||
        snapshot.ANTHROPIC_DEFAULT_SONNET_MODEL ||
        snapshot.ANTHROPIC_DEFAULT_HAIKU_MODEL ||
        model;
    }
    return model;
  }

  private isTierAliasOrDefault(model: string): boolean {
    const lower = model.toLowerCase();
    return (
      lower === 'default' ||
      lower === 'opus' ||
      lower === 'sonnet' ||
      lower === 'haiku'
    );
  }
}
