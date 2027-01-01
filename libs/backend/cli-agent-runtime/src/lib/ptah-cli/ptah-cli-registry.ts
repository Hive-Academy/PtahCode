import { isDeepStrictEqual } from 'node:util';
import { renderLaneCompletionContract } from '../cli-agents/lane-reporting-contract';
import { buildClaudeSdkLaneOptions } from '../claude/claude-sdk-lane-options';
import {
  CLAUDE_SDK_LANE_IMAGES_UNKNOWN_TEXT,
  claudeSdkLaneTurnInput,
  ClaudeSdkLaneRunner,
  claudeSdkLanePrompts,
} from '../claude/claude-sdk-lane-runner';
import { injectable, inject, type DependencyContainer } from 'tsyringe';
import {
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  type AgentRoleDefinition,
  type AuthEnv,
  type PtahCliConfig,
  type PtahCliSummary,
  type CliAdapterManifest,
  type EffectiveLanePolicy,
  type EffortLevel,
  type PtahCliState,
  type CliOutputSegment,
  type EffectiveCapabilitySet,
  type FlatStreamEventUnion,
  type ICapabilityResolver,
  type ProviderProfile,
  createEmptyAuthEnv,
  isOpenCodeProviderId,
  CODEX_PROXY_TOKEN_PLACEHOLDER,
  OPENROUTER_PROXY_TOKEN_PLACEHOLDER,
  OLLAMA_CLOUD_DIRECT_BASE_URL,
  PTAH_CLI_PERMISSION_CAPABILITIES,
  getPtahCliLaneProvider,
  isGeminiConnectionId,
  isProviderSessionProviderId,
  laneDeliverablesPlanRefusal,
} from '@ptah-extension/shared';
import {
  Logger,
  TOKENS,
  ConfigManager,
  type IAuthSecretsService,
} from '@ptah-extension/vscode-core';
import type { SdkHandle } from '../cli-agents/cli-adapters';
import type { LaneToolGate } from '../cli-agents/cli-adapters/cli-adapter.interface';
import {
  SDK_TOKENS,
  AuthRequiredError,
  HARNESS_PREFLIGHT_TOKEN,
  SdkError,
  SdkModuleLoader,
  SdkMessageTransformer,
  SdkPermissionHandler,
  SubagentHookHandler,
  CompactionHookHandler,
  CompactionConfigProvider,
  getAllAnthropicProviders,
  getAnthropicProvider,
  getProviderAuthEnvVar,
  buildSafeEnv,
  buildTierCapabilityEnv,
  resolveSessionCapabilityPolicy,
  type AnthropicProvider,
  type HarnessPolicySync,
  type IHarnessPreflight,
  type ModelTier,
  type Options,
} from '@ptah-extension/agent-sdk';
import {
  AUTH_PROVIDERS_TOKENS,
  ProviderModelsService,
  ModelResolver,
  OLLAMA_AUTH_TOKEN_PLACEHOLDER,
  SAKANA_PROXY_TOKEN_PLACEHOLDER,
  LOCAL_PROXY_TOKEN_PLACEHOLDER,
  createSakanaProxyForKey,
  createOpenCodeProxyForKey,
  OPENCODE_PROXY_TOKEN_PLACEHOLDER,
  LmStudioTranslationProxy,
  type ITranslationProxy,
} from '@ptah-extension/auth-providers';
import type { PtahCliConfigPersistence } from './helpers/ptah-cli-config-persistence.service';
import type { PtahCliSpawnOptions } from './helpers/ptah-cli-spawn-options.service';
import type { ISdkProcessSpawner } from '../spawn/sdk-process-spawner.port';
import {
  PtahCliLanePlanLimits,
  type LaneOwnerReader,
  type LanePlanLimitWriter,
} from './helpers/ptah-cli-lane-plan-limits';
import type { AgentProcessManager } from '../cli-agents/agent-process-manager.service';
import { createPromptMailbox } from './helpers/ptah-cli-prompt-mailbox';
import { parsePtahCliCredentialSource } from './helpers/ptah-cli-credential-source';
import { readPtahCliLaneKey } from './helpers/ptah-cli-lane-key';

import { AgentSpawnEnvironment } from '../cli-agents/agent-spawn-environment.service';
import { withLanePlanModeInstruction } from '../cli-agents/lane-reporting-contract';
import { CLI_AGENT_RUNTIME_TOKENS } from '../di/tokens';
import {
  PTAH_CLI_KEY_PREFIX,
  generateAgentId,
  sanitizeErrorMessage,
} from './helpers/ptah-cli-registry.utils';

function rejectNativeOverrides(input: object): void {
  if (
    'nativeConnectionId' in input ||
    'apiKey' in input ||
    'env' in input ||
    'apiKeyEnv' in input ||
    'credentialKind' in input ||
    'GEMINI_API_KEY' in input ||
    'OPENAI_API_KEY' in input
  ) {
    throw new SdkError('Unsupported native connection or credential override.');
  }
}

function nativeRuntimeRefusal(id: string): string | undefined {
  if (id === 'openai-codex' || id === 'codex-api')
    return CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE;
  if (isGeminiConnectionId(id) || isProviderSessionProviderId(id)) {
    return 'This connection requires its native runtime and cannot run as a Ptah CLI agent.';
  }
  return undefined;
}

/**
 * Resolves the provider definition for a Ptah CLI lane. The direct Anthropic
 * lane is lane-only and lives outside the main-agent provider registry. A
 * provider-session entry (Antigravity) has no base URL, key or proxy for the
 * Claude SDK, so it never backs a Ptah CLI agent.
 */
function resolveLaneProvider(id: string): AnthropicProvider | undefined {
  if (nativeRuntimeRefusal(id)) return undefined;
  return id === 'anthropic-api'
    ? getPtahCliLaneProvider(id)
    : getAnthropicProvider(id);
}

/**
 * Discriminated union result for spawnAgent() failure cases.
 * Callers can inspect `status` to determine the specific failure reason
 * instead of receiving an opaque `undefined`.
 */
export type SpawnAgentFailure = {
  status: 'not_found' | 'disabled' | 'no_api_key' | 'unknown_provider';
  message: string;
};

/**
 * A running translation proxy shared by every chat session on one ptah-cli
 * agent.
 *
 * `fingerprint` is what the proxy was built FROM — provider id, resolved API
 * key and resolved tier mapping. Two sessions may share a proxy only while
 * their fingerprints agree; once the user edits any of those, the running
 * proxy is answering with the wrong credentials for a new session and must be
 * superseded (see `PtahCliRegistry.profileProxies`).
 */
interface ProfileProxyLease {
  readonly fingerprint: string;
  readonly authEnv: AuthEnv;
  readonly stop: () => Promise<void>;
  refCount: number;
}

@injectable()
export class PtahCliRegistry {
  hasMcpPort(): boolean {
    return this.spawnOptionsService.hasMcpPort();
  }
  getMcpPort(): number | undefined {
    return this.spawnOptionsService.getMcpPort();
  }

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.AUTH_SECRETS_SERVICE)
    private readonly authSecrets: IAuthSecretsService,
    @inject(SDK_TOKENS.SDK_MODULE_LOADER)
    private readonly moduleLoader: SdkModuleLoader,
    @inject(SDK_TOKENS.SDK_MESSAGE_TRANSFORMER)
    private readonly messageTransformer: SdkMessageTransformer,
    @inject(SDK_TOKENS.SDK_PERMISSION_HANDLER)
    private readonly permissionHandler: SdkPermissionHandler,
    @inject(SDK_TOKENS.SDK_SUBAGENT_HOOK_HANDLER)
    private readonly subagentHookHandler: SubagentHookHandler,
    @inject(SDK_TOKENS.SDK_COMPACTION_HOOK_HANDLER)
    private readonly compactionHookHandler: CompactionHookHandler,
    @inject(SDK_TOKENS.SDK_COMPACTION_CONFIG_PROVIDER)
    private readonly compactionConfigProvider: CompactionConfigProvider,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS)
    private readonly providerModels: ProviderModelsService,
    @inject(CLI_AGENT_RUNTIME_TOKENS.SDK_PTAH_CLI_CONFIG_PERSISTENCE)
    private readonly configPersistence: PtahCliConfigPersistence,
    @inject(CLI_AGENT_RUNTIME_TOKENS.SDK_PTAH_CLI_SPAWN_OPTIONS)
    private readonly spawnOptionsService: PtahCliSpawnOptions,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_MODEL_RESOLVER)
    private readonly modelResolver: ModelResolver,
    @inject(TOKENS.CONFIG_MANAGER)
    private readonly configManager: ConfigManager,
    @inject(SDK_TOKENS.SDK_PROCESS_SPAWNER)
    private readonly processSpawner: ISdkProcessSpawner,
    /**
     * A raw Ptah CLI reads its harness from disk at process startup. Keep this
     * optional so hosts that have not bound harness-sync keep their existing
     * spawn behavior.
     */
    @inject(HARNESS_PREFLIGHT_TOKEN, { isOptional: true })
    private readonly harnessPreflight: IHarnessPreflight | null = null,
    /**
     * The container the capability resolver and `HarnessPolicySync` are
     * looked up in at spawn time (TASK_2026_560), as
     * `McpDirectoryRpcHandlers.recordInstalledCapability` does. See
     * `lookupOptional` for why the lookup is lazy and the container optional.
     * Without it, every spawn fails closed to Ptah tools only and no skills
     * (R8).
     */
    @inject(PLATFORM_TOKENS.DI_CONTAINER, { isOptional: true })
    private readonly container: DependencyContainer | null = null,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER, { isOptional: true })
    private readonly laneWorkspace: IWorkspaceProvider | null = null,
  ) {
    this.logger.info('[PtahCliRegistry] Registry initialized');
  }

  /**
   * The CURRENT translation-proxy lease per agent id, owned by the interactive
   * chat sessions started via `getProfile()`. The ProviderProfile value type
   * carries no teardown hook, so the proxy must outlive the call.
   *
   * **Ref-counted, one proxy per agent, shared by every session on it.** The
   * previous rule was "at most ONE proxy per agent: a fresh `getProfile()` for
   * the same agent stops the prior instance first", and that was a bug, not a
   * simplification. `getProfile()` is called once per `chat:start`, so opening
   * a third session on the same ptah-cli agent stopped the proxy sessions 1
   * and 2 were already using: their `ANTHROPIC_BASE_URL` pointed at a closed
   * port and every request they made failed (TASK_2026_323).
   *
   * A lease is stopped only when its last holder releases it. A lease whose
   * fingerprint no longer matches the agent's configuration is RETIRED rather
   * than stopped — it leaves this map, and if anyone still holds it, it waits
   * in {@link retiringProxies} until they are done.
   */
  private readonly profileProxies = new Map<string, ProfileProxyLease>();

  /**
   * Superseded leases that are still held by live sessions.
   *
   * A lease lands here when the user changes the agent's key, provider or tier
   * mapping between sessions: new sessions get a fresh proxy, and the sessions
   * already streaming through the old one keep working until they release it.
   * Stopped on the last release, or on `disposeAll()`.
   */
  private readonly retiringProxies = new Set<ProfileProxyLease>();

  /**
   * Which lease a named caller currently holds, keyed by its `leaseKey`
   * (the chat tab id). This is what makes {@link releaseProfile} possible: the
   * caller does not have to remember which proxy instance it was given.
   */
  private readonly leaseHolders = new Map<string, ProfileProxyLease>();

  /**
   * Truly-local providers (local Ollama, LM Studio) never need a key.
   * `ollama-cloud` is authType:'none' but supports an OPTIONAL key, so it is
   * NOT truly-local — a saved key must be honored at runtime.
   */
  private isTrulyLocal(provider: AnthropicProvider | undefined): boolean {
    return (
      provider?.authType === 'none' && provider?.supportsOptionalApiKey !== true
    );
  }

  /**
   * Resolve the credential for a run: truly-local → placeholder key;
   * optional-key (ollama-cloud) → the lane's key, else the main Ollama Cloud
   * key unless a custom URL is set, else placeholder (daemon signin still
   * works); key-required → saved key. Undefined when nothing can serve the run.
   *
   * A launch approved on a Pi card uses neither the main key nor the custom
   * URL: the card cannot show them, so it stays with the lane's key or daemon.
   */
  private async resolveAgentCredential(
    provider: AnthropicProvider | undefined,
    config: PtahCliConfig,
  ): Promise<AgentCredential | undefined> {
    if (this.isTrulyLocal(provider)) {
      return { kind: 'instance-key', key: OLLAMA_AUTH_TOKEN_PLACEHOLDER };
    }
    const approvedOnCard = AgentSpawnEnvironment.piCall !== undefined;
    const customUrl =
      config.providerId === 'ollama-cloud' && !approvedOnCard
        ? this.ollamaCloudUrlOverride()
        : undefined;
    const key = await readPtahCliLaneKey(this.authSecrets, config, {
      ownKeyOnly: approvedOnCard || customUrl !== undefined,
    });
    if (key !== null) return { kind: 'instance-key', key };
    if (provider?.supportsOptionalApiKey === true) {
      return {
        kind: 'instance-key',
        key: OLLAMA_AUTH_TOKEN_PLACEHOLDER,
        ...(customUrl !== undefined && { baseUrl: customUrl }),
      };
    }
    return undefined;
  }

  /** The user's custom Ollama Cloud endpoint, or undefined when none is set. */
  private ollamaCloudUrlOverride(): string | undefined {
    const url = this.configManager.get<unknown>(
      'provider.ollama-cloud.baseUrl',
    );
    return typeof url === 'string' && url.trim() ? url.trim() : undefined;
  }

  /**
   * List all configured Ptah CLI agents with their status
   */
  async listAgents(): Promise<
    (PtahCliSummary & { manifest: CliAdapterManifest })[]
  > {
    await this.configPersistence.ensureMigrated();
    const configs = this.configPersistence.loadConfigs();
    const summaries = await Promise.all(
      configs.map(
        async (
          agentConfig,
        ): Promise<PtahCliSummary & { manifest: CliAdapterManifest }> => {
          const refusal = nativeRuntimeRefusal(agentConfig.providerId);
          const provider = resolveLaneProvider(agentConfig.providerId);
          const trulyLocal = this.isTrulyLocal(provider);
          const hasStoredKey =
            !refusal &&
            (parsePtahCliCredentialSource(
              agentConfig.providerId,
              agentConfig.credentialSource,
            ) === 'shared-connection'
              ? !!(await this.authSecrets.getCredential('apiKey'))?.trim()
              : await this.authSecrets.hasProviderKey(
                  `${PTAH_CLI_KEY_PREFIX}.${agentConfig.id}`,
                ));
          // Runnable: truly-local, key stored, or signin-capable (authType none).
          const hasKey =
            trulyLocal || hasStoredKey || provider?.authType === 'none';

          const modelCount =
            this.providerModels.getCachedModelIds(agentConfig.providerId)
              ?.length ?? 0;

          let status: PtahCliState['status'] = 'unconfigured';
          if (hasKey) {
            status = 'available';
          }

          return {
            id: agentConfig.id,
            name: agentConfig.name,
            providerName: refusal ?? provider?.name ?? 'Unknown',
            providerId: agentConfig.providerId,
            credentialSource: agentConfig.credentialSource ?? 'instance',
            hasApiKey: hasKey,
            hasStoredKey,
            status,
            enabled: agentConfig.enabled,
            modelCount,
            reasoningEffort: agentConfig.reasoningEffort,
            manifest: this.capabilities(agentConfig.providerId),
          };
        },
      ),
    );

    this.logger.info(`[PtahCliRegistry] Listed ${summaries.length} agents`);
    return summaries;
  }

  /**
   * SDK capabilities for one configured provider lane. `permission` is the
   * spawn's effective mode when known; it decides whether approval prompts
   * can reach the host.
   */
  capabilities(
    providerId: string,
    permission?: import('@ptah-extension/shared').LanePermissionMode,
  ): CliAdapterManifest {
    return {
      messaging: {
        steer: { state: 'supported' },
        interrupt: { state: 'supported' },
        continuation: { state: 'supported' },
        resume: { state: 'supported' },
      },
      roleChannel: 'system-prompt',
      ...PTAH_CLI_PERMISSION_CAPABILITIES,
      limitReader:
        providerId === 'claude-cli' || providerId === 'ollama-cloud'
          ? { state: 'available', source: 'PtahCliLanePlanLimits' }
          : {
              state: 'no-reliable-source',
              reason: 'No provider-specific owner limit reader is registered.',
            },
      mcp: { state: 'supported' },
      // Images only where every model of the provider reads them (S1): no
      // live catalog reports vision per model for the other providers.
      turnInput: claudeSdkLaneTurnInput(
        resolveLaneProvider(providerId)?.imageInputOnEveryModel === true
          ? { state: 'supported', onSteer: false }
          : {
              state: 'unsupported',
              reason: CLAUDE_SDK_LANE_IMAGES_UNKNOWN_TEXT,
            },
      ),
      usage: { timing: 'live' },
      prompts: claudeSdkLanePrompts(permission),
    };
  }

  /**
   * `true` when every model of the agent's provider reads images (the same
   * rule as a lane's `turnInput.images`). Any other provider, and an unknown
   * agent, report `false`: no live catalog says which models read images.
   */
  async acceptsImageInput(id: string): Promise<boolean> {
    await this.configPersistence.ensureMigrated();
    const agentConfig = this.configPersistence
      .loadConfigs()
      .find((config) => config.id === id);
    return (
      agentConfig !== undefined &&
      resolveLaneProvider(agentConfig.providerId)?.imageInputOnEveryModel ===
        true
    );
  }

  /**
   * Create a new Ptah CLI configuration
   */
  async createAgent(
    name: string,
    providerId: string,
    apiKey?: string,
    credentialSource?: PtahCliConfig['credentialSource'],
  ): Promise<PtahCliSummary> {
    await this.configPersistence.ensureMigrated();
    const refusal = nativeRuntimeRefusal(providerId);
    if (refusal) throw new SdkError(refusal);
    const provider = resolveLaneProvider(providerId);
    if (!provider) {
      throw new SdkError(`Unknown provider: ${providerId}`);
    }

    const source = parsePtahCliCredentialSource(providerId, credentialSource);
    if (source === 'shared-connection' && apiKey !== undefined) {
      throw new SdkError(
        'A shared connection cannot store an instance API key',
      );
    }
    if (
      source === 'instance' &&
      !apiKey?.trim() &&
      provider.authType === 'apiKey'
    ) {
      throw new SdkError('An API key is required for an instance credential');
    }
    if (apiKey) assertNotReservedKey(apiKey);
    const id = generateAgentId();
    const tierMappings = this.buildDefaultTierMappings(provider);

    const newConfig: PtahCliConfig = {
      id,
      name,
      providerId,
      credentialSource: source,
      enabled: true,
      tierMappings,
      updatedAt: Date.now(),
    };

    if (source === 'instance' && apiKey !== undefined) {
      await this.authSecrets.setProviderKey(
        `${PTAH_CLI_KEY_PREFIX}.${id}`,
        apiKey,
      );
    }

    try {
      const configs = this.configPersistence.loadConfigs();
      configs.push(newConfig);
      await this.configPersistence.saveConfigs(configs);
    } catch (err) {
      if (source === 'instance' && apiKey !== undefined) {
        await this.authSecrets
          .deleteProviderKey(`${PTAH_CLI_KEY_PREFIX}.${id}`)
          .catch(() => {
            this.logger.error(
              '[PtahCliRegistry] Could not remove instance credential after configuration save failed',
              new Error('Credential cleanup failed'),
            );
          });
      }
      throw err;
    }

    this.logger.info(
      `[PtahCliRegistry] Created agent "${name}" (${id}) for provider "${provider.name}"`,
    );

    const modelCount =
      this.providerModels.getCachedModelIds(providerId)?.length ?? 0;

    const hasKey =
      source === 'shared-connection'
        ? !!(await this.authSecrets.getCredential('apiKey'))?.trim()
        : !!apiKey?.trim() || provider.authType === 'none';
    return {
      id,
      name,
      providerName: provider.name,
      providerId,
      credentialSource: source,
      hasApiKey: hasKey,
      hasStoredKey: hasKey && !this.isTrulyLocal(provider),
      status: hasKey ? 'available' : 'unconfigured',
      enabled: true,
      modelCount,
    };
  }

  /**
   * Update an existing Ptah CLI configuration
   */
  async updateAgent(
    id: string,
    updates: Partial<
      Pick<
        PtahCliConfig,
        | 'name'
        | 'enabled'
        | 'tierMappings'
        | 'selectedModel'
        | 'reasoningEffort'
        | 'credentialSource'
      >
    >,
    apiKey?: string,
  ): Promise<void> {
    if (apiKey !== undefined) {
      assertNotReservedKey(apiKey);
    }
    const configs = this.configPersistence.loadConfigs();
    const index = configs.findIndex((c) => c.id === id);
    if (index === -1) {
      throw new SdkError(`Agent not found: ${id}`);
    }

    const existing = configs[index];
    const refusal = nativeRuntimeRefusal(existing.providerId);
    if (refusal) throw new SdkError(refusal);
    rejectNativeOverrides(updates);
    if ('providerId' in updates && updates.providerId !== existing.providerId) {
      throw new SdkError('Cannot change the provider of a Ptah CLI agent.');
    }
    const source = parsePtahCliCredentialSource(
      existing.providerId,
      updates.credentialSource ?? existing.credentialSource,
    );
    if (
      source === 'instance' &&
      existing.credentialSource === 'shared-connection' &&
      !apiKey?.trim()
    ) {
      throw new SdkError('An API key is required for an instance credential');
    }
    if (source === 'shared-connection' && apiKey !== undefined) {
      throw new SdkError(
        'A shared connection cannot store an instance API key',
      );
    }
    const updated: PtahCliConfig = {
      ...existing,
      ...updates,
      credentialSource: source,
      updatedAt: Date.now(),
    };
    if (apiKey !== undefined && source === 'instance') {
      await this.authSecrets.setProviderKey(
        `${PTAH_CLI_KEY_PREFIX}.${id}`,
        apiKey,
      );
    }
    configs[index] = updated;

    await this.configPersistence.saveConfigs(configs);

    if (
      source === 'shared-connection' &&
      existing.credentialSource !== 'shared-connection'
    ) {
      try {
        await this.authSecrets.deleteProviderKey(
          `${PTAH_CLI_KEY_PREFIX}.${id}`,
        );
      } catch {
        configs[index] = existing;
        try {
          await this.configPersistence.saveConfigs(configs);
        } catch {
          this.logger.error(
            '[PtahCliRegistry] Could not restore agent configuration after credential cleanup failed',
            new Error('Configuration restore failed'),
          );
        }
        this.logger.error(
          '[PtahCliRegistry] Could not remove the instance credential',
          new Error('Credential deletion failed'),
        );
        throw new SdkError('Could not switch agent credential source');
      }
    }
    this.logger.info(
      `[PtahCliRegistry] Updated agent "${updated.name}" (${id})`,
    );
  }

  /**
   * Delete a Ptah CLI configuration
   */
  async deleteAgent(id: string): Promise<void> {
    const configs = this.configPersistence.loadConfigs();
    const filtered = configs.filter((c) => c.id !== id);
    if (filtered.length === configs.length) {
      this.logger.warn(`[PtahCliRegistry] Agent not found for deletion: ${id}`);
      return;
    }
    await this.configPersistence.saveConfigs(filtered);

    await this.authSecrets.deleteProviderKey(`${PTAH_CLI_KEY_PREFIX}.${id}`);

    this.logger.info(`[PtahCliRegistry] Deleted agent: ${id}`);
  }

  /**
   * Resolve a ProviderProfile for a Ptah CLI agent.
   *
   * Returns the value-type description of the agent's auth env, model, base
   * URL, and cli.js path — consumed by `SdkAgentAdapter.startChatSession()`
   * via the `providerProfile` parameter so third-party providers reuse the
   * unified interactive-chat code path instead of a parallel adapter.
   *
   * For a provider that needs a translation proxy this ACQUIRES a reference to
   * the agent's shared proxy — see {@link profileProxies}.
   *
   * @param leaseKey Identifies the caller holding the reference, so it can give
   *   it back later via {@link releaseProfile}. Callers should pass their chat
   *   tab id. It is optional only so existing call sites keep compiling: WITHOUT
   *   a key the reference is still counted (so a later session cannot kill the
   *   proxy out from under this one) but nothing can ever free it short of
   *   `disposeAll()`, and the proxy stays up for the life of the process.
   */
  async getProfile(
    id: string,
    leaseKey?: string,
  ): Promise<ProviderProfile | undefined> {
    await this.configPersistence.ensureMigrated();
    const configs = this.configPersistence.loadConfigs();
    const agentConfig = configs.find((c) => c.id === id);
    if (!agentConfig) {
      this.logger.warn(`[PtahCliRegistry] getProfile: config not found: ${id}`);
      return undefined;
    }

    const refusal = nativeRuntimeRefusal(agentConfig.providerId);
    if (refusal) {
      this.logger.warn(`[PtahCliRegistry] getProfile: ${refusal}`);
      return undefined;
    }
    const provider = resolveLaneProvider(agentConfig.providerId);
    if (!provider) {
      this.logger.warn(
        `[PtahCliRegistry] getProfile: unknown provider: ${agentConfig.providerId}`,
      );
      return undefined;
    }

    const credential = await this.resolveAgentCredential(provider, agentConfig);
    if (!credential) {
      this.logger.warn(`[PtahCliRegistry] getProfile: no API key for: ${id}`);
      return undefined;
    }

    const tier: ModelTier = 'sonnet';
    const effectiveTiers = this.resolveEffectiveTiers(agentConfig, credential);
    const authEnv = await this.acquireProfileAuthEnv(
      id,
      agentConfig,
      provider,
      credential,
      effectiveTiers,
      leaseKey,
    );
    const resolvedFromTiers = effectiveTiers?.[tier];
    const resolvedModel =
      agentConfig.selectedModel?.trim() || resolvedFromTiers || '';
    if (!resolvedModel) {
      this.logger.warn(
        `[PtahCliRegistry] getProfile: no model resolved for provider '${provider.id}' (tier '${tier}') — provider has no defaultTiers and no selectedModel configured`,
      );
    }
    const cliJsPath = (await this.moduleLoader.getCliJsPath()) ?? undefined;

    return {
      providerId: agentConfig.providerId,
      authEnv,
      model: resolvedModel,
      baseUrl: provider.baseUrl,
      cliJsPath,
      reasoningEffort: agentConfig.reasoningEffort,
    };
  }

  /**
   * Test connection to a Ptah CLI agent's provider
   */
  async testConnection(
    id: string,
  ): Promise<{ success: boolean; latencyMs?: number; error?: string }> {
    const startTime = Date.now();

    try {
      const configs = this.configPersistence.loadConfigs();
      const agentConfig = configs.find((c) => c.id === id);
      if (!agentConfig) {
        return { success: false, error: 'Agent configuration not found' };
      }

      const refusal = nativeRuntimeRefusal(agentConfig.providerId);
      if (refusal) return { success: false, error: refusal };
      const testProvider = resolveLaneProvider(agentConfig.providerId);
      if (!testProvider) {
        return {
          success: false,
          error: `Unknown provider: ${agentConfig.providerId}`,
        };
      }
      const credential = await this.resolveAgentCredential(
        testProvider,
        agentConfig,
      );
      if (!credential) {
        return {
          success: false,
          error: 'API key not configured',
        };
      }

      const { authEnv: testAuthEnv, stopProxy } = await this.buildProxyAuthEnv(
        agentConfig,
        testProvider,
        credential,
      );

      const abortController = new AbortController();
      const timeout = setTimeout(() => abortController.abort(), 30000);

      try {
        if (
          testAuthEnv.ANTHROPIC_AUTH_TOKEN === CODEX_PROXY_TOKEN_PLACEHOLDER
        ) {
          return {
            success: false,
            error: CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE,
          };
        }
        const queryFn = await this.moduleLoader.getQueryFunction();
        const testQuery = queryFn({
          prompt: 'Say "ok" and nothing else.',
          options: {
            abortController,
            model: 'claude-sonnet-4-20250514',
            maxTurns: 1,
            systemPrompt: {
              type: 'preset' as const,
              preset: 'claude_code' as const,
            },
            tools: [],
            permissionMode: 'bypassPermissions' as const,
            allowDangerouslySkipPermissions: true,
            includePartialMessages: false,
            env: buildSafeEnv(testAuthEnv),
            pathToClaudeCodeExecutable:
              (await this.moduleLoader.getCliJsPath()) ?? undefined,
          } as Options,
        });

        let receivedResponse = false;
        for await (const _msg of testQuery) {
          receivedResponse = true;
          break;
        }

        const latencyMs = Date.now() - startTime;

        if (receivedResponse) {
          this.logger.info(
            `[PtahCliRegistry] Connection test PASSED for agent ${id} (${latencyMs}ms)`,
          );
          return { success: true, latencyMs };
        } else {
          return {
            success: false,
            error: 'No response received from provider',
          };
        }
      } finally {
        clearTimeout(timeout);
        await stopProxy();
      }
    } catch (error: unknown) {
      const latencyMs = Date.now() - startTime;
      const errorMsg = error instanceof Error ? error.message : String(error);

      this.logger.error(
        `[PtahCliRegistry] Connection test FAILED for agent ${id} (${latencyMs}ms): ${errorMsg}`,
      );

      return {
        success: false,
        latencyMs,
        error: sanitizeErrorMessage(errorMsg),
      };
    }
  }

  /**
   * Get list of available Anthropic-compatible providers from the merged
   * registry — built-ins plus user-defined entries, so a custom provider can
   * back a spawned Ptah CLI agent.
   */
  getAvailableProviders(): AnthropicProvider[] {
    return getAllAnthropicProviders().filter(
      (provider) => !nativeRuntimeRefusal(provider.id),
    );
  }

  /**
   * Spawn a headless Ptah CLI agent as a background worker.
   * Returns an SdkHandle compatible with AgentProcessManager.spawnFromSdkHandle().
   */
  async spawnAgent(
    id: string,
    task: string,
    options?: {
      workingDirectory?: string;
      attachMcp?: boolean;
      resumeSessionId?: string;
      /** Rejects a newly paused resume owner before starting the SDK. */
      checkResumeOwner?: () => void;
      /** Throws when the spawn was stopped during setup. Called directly before the SDK query. */
      checkSpawnActive?: () => void;
      /** Parent session ID for permission routing. Permissions from this agent
       *  will be scoped to this session for cleanup purposes. */
      parentSessionId?: string;
      /** Model capability tier: 'opus' (most capable), 'sonnet' (balanced, default), 'haiku' (fastest).
       *  Resolves to the SDK model ID used for the query. When omitted, defaults to 'sonnet'. */
      modelTier?: 'opus' | 'sonnet' | 'haiku';
      /** Raw provider model id override (spawn-scoped). Wins over selectedModel and tier.
       *  Does NOT mutate the persisted agent config. */
      model?: string;
      /** Effort override (spawn-scoped), e.g. a cold resume's turn effort. Wins over
       *  the agent's saved effort and does NOT mutate the persisted agent config. */
      reasoningEffort?: EffortLevel;
      /**
       * The agent id `AgentProcessManager` reserved for this spawn
       * (TASK_2026_402). Threaded into the MCP URL as `/agent/{id}` so the MCP
       * server can attribute this child's `ptah_agent_report` calls, and used
       * as the uniqueness suffix of the session `--name`. Absent leaves both
       * exactly as they were.
       */
      agentId?: string;
      role?: AgentRoleDefinition;
      permission?: import('@ptah-extension/shared').LanePermissionMode;
      network?: import('@ptah-extension/shared').LaneNetworkMode;
      parentLevel?: import('@ptah-extension/shared').LanePermissionMode;
      resumePolicy?: EffectiveLanePolicy;
      /** Declared deliverables, checked against the EFFECTIVE resolved
       *  permission right below: a lane resolved to `plan` can never write
       *  them (`laneDeliverablesPlanRefusal`). */
      deliverables?: readonly string[];
      phase?: import('@ptah-extension/shared').PhaseDispatchV1;
      /**
       * Manager pause probe. Every provider route here launches through the
       * Claude Code SDK, so the shared lane options gate its tool calls and
       * the handle reports `honorsLaneToolGate`. Absent: no gate, flag unset.
       */
      laneToolGate?: LaneToolGate;
    },
  ): Promise<
    | {
        handle: SdkHandle;
        agentName: string;
        setAgentId: (id: string) => void;
        potentialCapabilities: CliAdapterManifest;
        effectivePolicy: EffectiveLanePolicy;
        toolProfileApplied?: boolean;
      }
    | SpawnAgentFailure
  > {
    const pi = AgentSpawnEnvironment.piCall;
    const checkInstruction = (folder = options?.workingDirectory) => {
      if (!pi) return;
      AgentSpawnEnvironment.checkPiTarget(pi, {
        action: 'spawn',
        owner: options?.parentSessionId,
        target: 'ptah-cli',
        targetId: id,
        folder,
        instruction: task,
        permission: options?.permission,
        network: options?.network ?? (pi.card?.network ? 'allow' : 'deny'),
      });
      const configured = AgentSpawnEnvironment.piConfiguredAgent(
        this.configPersistence.loadConfigs(),
        id,
        options,
        this.providerModels,
      );
      if (!isDeepStrictEqual(configured, pi.card?.configuredAgent)) {
        throw new Error('Configured agent changed after Pi approval');
      }
      const approved = pi.card?.options;
      if (
        options?.resumeSessionId !== undefined ||
        options?.resumePolicy !== undefined ||
        options?.attachMcp !== undefined ||
        options?.phase !== undefined ||
        options?.model !== approved?.model ||
        options?.modelTier !== approved?.modelTier ||
        options?.role?.name !== approved?.role ||
        !isDeepStrictEqual(options?.deliverables, approved?.deliverables) ||
        options?.reasoningEffort !== undefined
      ) {
        throw new Error(
          'Configured lane options differ from Pi instruction approval',
        );
      }
    };
    checkInstruction();
    const configs = this.configPersistence.loadConfigs();
    const agentConfig = configs.find((c) => c.id === id);
    if (!agentConfig) {
      this.logger.warn(`[PtahCliRegistry] spawnAgent: config not found: ${id}`);
      return {
        status: 'not_found',
        message: `Ptah CLI agent "${id}" not found in configuration`,
      };
    }

    const refusal = nativeRuntimeRefusal(agentConfig.providerId);
    if (refusal)
      throw new AuthRequiredError(refusal, {
        providerId: agentConfig.providerId,
      });
    if (options) rejectNativeOverrides(options);
    const lanePolicy = AgentSpawnEnvironment.resolveLanePolicy(
      {
        name: 'ptah-cli',
        capabilities: () => this.capabilities(agentConfig.providerId),
      },
      {
        permission: options?.permission,
        network: options?.network,
        parentLevel: options?.parentLevel,
        resumePolicy: options?.resumePolicy,
      },
      this.logger,
      this.laneWorkspace?.getConfiguration<unknown>(
        'ptah',
        'agentOrchestration.cliLaneDefaults',
        {},
      ) ?? {},
    );

    // The resolved EFFECTIVE permission, not just the raw request: a parent
    // ceiling or a saved `cliLaneDefaults` entry can resolve to 'plan' even
    // when the request itself never said so. This is the authoritative
    // check for the ptahCliId pipeline, mirroring `AgentProcessManager
    // .doSpawn`'s check for the system-CLI pipeline, before any SDK handle
    // starts.
    const deliverablesRefusal = laneDeliverablesPlanRefusal({
      permission: lanePolicy.requested?.permission,
      deliverables: options?.deliverables,
    });
    if (deliverablesRefusal !== undefined) {
      throw new Error(deliverablesRefusal);
    }

    if (!agentConfig.enabled) {
      this.logger.warn(`[PtahCliRegistry] spawnAgent: agent disabled: ${id}`);
      return {
        status: 'disabled',
        message: `Ptah CLI agent "${id}" is disabled`,
      };
    }
    const provider = resolveLaneProvider(agentConfig.providerId);
    if (pi) AgentSpawnEnvironment.consumePiInstruction(pi);
    const credential = await this.resolveAgentCredential(provider, agentConfig);
    if (!credential) {
      this.logger.warn(
        `[PtahCliRegistry] spawnAgent: no API key for agent: ${id}`,
      );
      return {
        status: 'no_api_key',
        message:
          agentConfig.credentialSource === 'shared-connection'
            ? 'Connect Claude API in provider settings to run this lane'
            : `No API key configured for Ptah CLI agent "${id}"`,
      };
    }
    if (!provider) {
      this.logger.error(
        `[PtahCliRegistry] spawnAgent: unknown provider: ${agentConfig.providerId}`,
      );
      return {
        status: 'unknown_provider',
        message: `Unknown provider "${agentConfig.providerId}" for Ptah CLI agent "${id}"`,
      };
    }
    // A supplied lane id is authoritative before the SDK query can request permission.
    // Generated ids attach through setAgentId; the SDK handler waits for that attachment.
    const agentIdHolder: { value?: string } = { value: options?.agentId };
    checkInstruction();
    const spawnTiers = this.resolveEffectiveTiers(agentConfig, credential);
    const { authEnv, stopProxy } = await this.buildProxyAuthEnv(
      agentConfig,
      provider,
      credential,
      spawnTiers,
    );
    try {
      const tier: ModelTier = options?.modelTier ?? 'sonnet';
      const spawnFromTiers = spawnTiers?.[tier];
      const modelOverride = options?.model?.trim();
      const model =
        modelOverride ||
        agentConfig.selectedModel?.trim() ||
        spawnFromTiers ||
        '';
      if (modelOverride) {
        this.logger.info(
          `[PtahCliRegistry] spawn: using raw model override '${modelOverride}' for agent '${id}' (selectedModel='${agentConfig.selectedModel ?? ''}', tier='${tier}')`,
        );
      }
      if (!model) {
        this.logger.warn(
          `[PtahCliRegistry] spawn: no model resolved for provider '${provider.id}' (tier '${tier}') — provider has no defaultTiers and no selectedModel configured`,
        );
      }
      const cwd = options?.workingDirectory || require('os').homedir();
      // Policy first: both the harness pass and the spawn flags are decided
      // by it, and a missing or failing resolver yields an unverified policy.
      const capabilityPolicy = await resolveSessionCapabilityPolicy(
        this.lookupOptional<ICapabilityResolver>(
          SDK_TOKENS.SDK_CAPABILITY_RESOLVER,
        ),
        cwd,
        this.logger,
      );
      checkInstruction(cwd);
      await this.syncHarnessToPolicy(capabilityPolicy, cwd);
      checkInstruction(cwd);
      const assembly = await this.spawnOptionsService.assembleSpawnOptions(
        authEnv,
        cwd,
        // The tier is already resolved above — hand the identity clarification
        // the same model the spawn runs on rather than letting it guess a tier.
        model || undefined,
        {
          parentSessionId: options?.parentSessionId,
          // The agent's OWN session id, which only exists when resuming. NOT the
          // parent's — see `PtahSpawnSessionContext.ownSessionId`.
          ownSessionId: options?.resumeSessionId,
          attachMcp: options?.attachMcp,
        },
        options?.agentId,
        options?.role,
        capabilityPolicy,
        undefined,
        options?.phase,
      );
      const {
        outputCallbacks,
        segmentBuffer: _segmentBuffer,
        segmentCallbacks: _segmentCallbacks,
        streamEventBuffer: _streamEventBuffer,
        streamEventCallbacks: _streamEventCallbacks,
        onSegment,
        emitSegment,
        emitOutput,
        onStreamEvent,
        emitStreamEvent,
        dispose: disposeCallbacks,
      } = this.createCallbackInfrastructure();

      this.logger.info(
        `[PtahCliRegistry] Building spawn options for "${agentConfig.name}"`,
        {
          cwd,
          modelTier: tier,
          sdkModel: model,
          resumeSessionId: options?.resumeSessionId ?? null,
          mcpEnabled: Object.keys(assembly.mcpServers).length > 0,
          hasSystemPrompt: !!assembly.systemPromptContent,
        },
      );
      if (authEnv.ANTHROPIC_AUTH_TOKEN === CODEX_PROXY_TOKEN_PLACEHOLDER) {
        throw new AuthRequiredError(CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE, {
          providerId: 'openai-codex',
        });
      }
      const queryFn = await this.moduleLoader.getQueryFunction();
      const abortController = new AbortController();
      // The resolved policy decides, so a saved Plan lane default also gets
      // the "BLOCKED: plan mode" instruction (final review finding 2).
      const instruction = pi
        ? task +
          '\n\n' +
          renderLaneCompletionContract({
            effectivePermission: lanePolicy.requested.permission,
            taskFolder: pi.card?.options?.taskFolder,
            deliverables: options?.deliverables,
            canUsePtahMcp: Boolean(assembly.mcpServers['ptah']),
            includeMessaging: true,
          })
        : task;
      const mailbox = createPromptMailbox(
        withLanePlanModeInstruction(
          instruction,
          lanePolicy.requested.permission,
        ),
      );
      const executable = (await this.moduleLoader.getCliJsPath()) ?? undefined;
      const effectiveOptions = buildClaudeSdkLaneOptions({
        assembly,
        ...(options?.phase ? { phase: options.phase } : {}),
        authEnv,
        abortController,
        model,
        cwd,
        effort:
          options?.reasoningEffort || agentConfig.reasoningEffort || undefined,
        agentName: agentConfig.name,
        agentId: options?.agentId,
        routingId: `ptah-cli:${id}`,
        resumeSessionId: options?.resumeSessionId,
        parentSessionId: options?.parentSessionId,
        cliAgentResolver: () => agentIdHolder.value,
        permissionHandler: this.permissionHandler,
        lanePermissionLevel: lanePolicy.requested.permission,
        logger: this.logger,
        processSpawner: this.processSpawner,
        executable,
        executableVersion: executable
          ? this.moduleLoader.cachedCliVersionFor(executable)
          : undefined,
        laneToolGate: options?.laneToolGate,
      });
      options?.checkResumeOwner?.();
      const potentialCapabilities = this.capabilities(
        agentConfig.providerId,
        lanePolicy.requested.permission,
      );
      const { handle, setAgentId: attachAgentId } =
        AgentSpawnEnvironment.outsidePiCall(() =>
          new ClaudeSdkLaneRunner(this.logger, this.messageTransformer).run({
            queryFn: (input) => {
              if (pi) {
                checkInstruction(input.options?.cwd);
                const approvedModel = pi.card?.configuredAgent?.model;
                if (
                  approvedModel !== 'agent default' &&
                  input.options?.model !== approvedModel
                )
                  throw new Error('Configured model differs from Pi approval');
                if (
                  lanePolicy.cli !== 'ptah-cli' ||
                  !lanePolicy.permissionMode ||
                  input.options?.permissionMode !== lanePolicy.permissionMode ||
                  !input.options.cwd
                )
                  throw new Error(
                    'Configured lane launch differs from Pi approval',
                  );
              }
              options?.checkSpawnActive?.();
              return queryFn(input);
            },
            options: {
              ...effectiveOptions,
              abortController,
              ...(lanePolicy.cli === 'ptah-cli' && lanePolicy.permissionMode
                ? {
                    permissionMode: lanePolicy.permissionMode,
                    allowDangerouslySkipPermissions:
                      lanePolicy.allowDangerouslySkipPermissions ?? false,
                  }
                : {}),
            },
            mailbox,
            providerId: agentConfig.providerId,
            agentName: agentConfig.name,
            agentIdHolder,
            lanePlanLimits: this.createLanePlanLimits(
              id,
              agentConfig.providerId,
            ),
            outputCallbacks,
            onSegment,
            onStreamEvent,
            emitOutput,
            emitSegment,
            emitStreamEvent,
            disposeCallbacks,
            stopProxy,
            imageInput: potentialCapabilities.turnInput?.images,
            // The runner exposes steer only when the manifest supports it.
            manifestSteer: potentialCapabilities.messaging.steer,
          }),
        );

      this.logger.info(
        `[PtahCliRegistry] Spawned headless agent "${agentConfig.name}" (${id}) ` +
          `with model ${model || '(unresolved)'} (tier: ${tier})`,
      );

      return {
        handle: options?.laneToolGate
          ? { ...handle, honorsLaneToolGate: true }
          : handle,
        agentName: agentConfig.name,
        potentialCapabilities,
        effectivePolicy: lanePolicy.requested,
        toolProfileApplied: Boolean(
          options?.phase?.toolProfile.disallowedTools.length &&
          assembly.mcpServers['ptah'] &&
          options.phase.toolProfile.disallowedTools.every((name) =>
            effectiveOptions.disallowedTools?.includes(name),
          ),
        ),
        /** Call this AFTER spawnFromSdkHandle() returns with the agentId.
         *  Populates the lazy resolver used by SdkPermissionHandler to route
         *  CLI agent permissions to the agent monitor panel. */
        setAgentId: attachAgentId,
      };
    } catch (error: unknown) {
      await stopProxy();
      throw error;
    }
  }

  /**
   * The plan-limit side of one lane (TASK_2026_596, Component 10): its owner
   * read and the ledger its stream signals go to. Looked up at spawn like the
   * capability resolver, for the same reason — the ledger and the manager are
   * whole graphs the registry's construction must not depend on. A host
   * missing any of them gets a lane with no owner and no ledger writes.
   */
  private createLanePlanLimits(
    ptahCliId: string,
    providerId: string,
  ): PtahCliLanePlanLimits {
    const manager = this.lookupOptional<
      Pick<AgentProcessManager, 'recordQuotaOwner'>
    >(TOKENS.AGENT_PROCESS_MANAGER);
    return new PtahCliLanePlanLimits({
      logger: this.logger,
      ledger: this.lookupOptional<LanePlanLimitWriter>(
        AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER,
      ),
      owners: this.lookupOptional<LaneOwnerReader>(
        CLI_AGENT_RUNTIME_TOKENS.LANE_OWNER_RESOLVER,
      ),
      recordOwner: manager
        ? (agentId, owner) => manager.recordQuotaOwner(agentId, owner)
        : null,
      ptahCliId,
      providerId,
    });
  }

  /**
   * Look `token` up in the container at call time; `null` when there is no
   * container, the token is not registered, or building it throws. Every
   * caller treats `null` as the narrower path (unverified policy, bare
   * preflight), so a failed lookup can never widen a spawn.
   *
   * Lazy on purpose, unlike `SessionLifecycleManager`'s plain optional
   * `@inject` of the same resolver: injecting it would construct the resolver
   * (and its backoff/store graph) whenever the registry is constructed, which
   * couples registry boot — and every smoke spec that resolves the registry —
   * to that whole graph. A spawn-time lookup builds it only when a Ptah CLI
   * agent actually starts, and a construction failure there fails closed.
   * The container itself is optional, unlike the other `DI_CONTAINER`
   * injections, because a required one would make each of the ~13 specs that
   * construct this registry register one; all three hosts register it
   * unconditionally (apps/ptah-extension-vscode/src/di/container.ts:40,
   * apps/ptah-electron/src/di/container.ts:40,
   * libs/backend/cli-engine/src/lib/container.ts:357).
   */
  private lookupOptional<T>(token: symbol): T | null {
    if (this.container === null || !this.container.isRegistered(token, true)) {
      return null;
    }
    try {
      return this.container.resolve<T>(token);
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn below; the caller treats
      // `null` as "not available" and the spawn fails closed.
      this.logger.warn(
        `[PtahCliRegistry] Could not resolve ${String(token)} (ignored): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  /**
   * Bring the on-disk harness in line with `policy` before the raw CLI reads
   * it (TASK_2026_560, C5).
   *
   * - Unverified: no harness pass at all. The reconciler freezes on an unknown
   *   policy, and the spawn already runs with `skills: []`.
   * - Verified: `HarnessPolicySync.apply` with the set's fingerprint. An
   *   unacknowledged pass is logged and the spawn continues, because the flag
   *   tier's `skillOverrides` already denies every disabled skill. Without a
   *   registered sync the bare preflight runs, as before this task.
   *
   * The catch mirrors `runHarnessPreflight`: the sync is built on a port that
   * never throws, but a broken implementation must not cost a valid spawn.
   */
  private async syncHarnessToPolicy(
    policy: EffectiveCapabilitySet,
    cwd: string,
  ): Promise<void> {
    if (policy.status !== 'verified') {
      this.logger.warn(
        '[PtahCliRegistry] Capability policy is unverified — harness sync skipped; the agent runs with Ptah tools only and no skills',
        { cwd, reasons: policy.reasons },
      );
      return;
    }
    const harnessPolicySync = this.lookupOptional<
      Pick<HarnessPolicySync, 'apply'>
    >(SDK_TOKENS.SDK_HARNESS_POLICY_SYNC);
    if (harnessPolicySync === null) {
      await this.runHarnessPreflight(cwd);
      return;
    }
    try {
      const { acknowledged } = await harnessPolicySync.apply(
        policy.physicalRoot,
        policy.harnessFingerprint,
      );
      if (!acknowledged) {
        this.logger.warn(
          '[PtahCliRegistry] Harness did not acknowledge the capability policy (spawn continues; skillOverrides still denies disabled skills)',
          {
            physicalRoot: policy.physicalRoot,
            fingerprint: policy.harnessFingerprint,
          },
        );
      }
    } catch (error: unknown) {
      this.logger.warn(
        `[PtahCliRegistry] Harness policy sync failed (ignored): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * Verifies the on-disk harness before a raw Ptah CLI query begins.
   *
   * The preflight port promises a bounded, non-throwing operation, but a
   * defensive boundary is necessary because a rejected implementation must not
   * prevent an otherwise valid agent spawn.
   */
  private async runHarnessPreflight(cwd: string): Promise<void> {
    if (this.harnessPreflight === null) return;
    try {
      await this.harnessPreflight.ensure(cwd);
    } catch (error: unknown) {
      this.logger.warn(
        `[PtahCliRegistry] Harness preflight failed (ignored): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * Dispose all active adapters. Chat sessions are owned by SdkAgentAdapter,
   * but any long-lived per-agent translation proxies started by `getProfile()`
   * are owned here and must be torn down.
   *
   * Stops the CURRENT lease of every agent AND every superseded lease still
   * waiting on a holder — the retiring set is the one that would otherwise be
   * missed, and its proxies hold real listening sockets.
   */
  disposeAll(): void {
    this.logger.info('[PtahCliRegistry] disposeAll()');
    const leases = [...this.profileProxies.values(), ...this.retiringProxies];
    this.profileProxies.clear();
    this.retiringProxies.clear();
    this.leaseHolders.clear();
    for (const lease of leases) {
      lease.refCount = 0;
      void lease.stop();
    }
  }

  /**
   * Give back the translation-proxy reference taken by
   * `getProfile(id, leaseKey)`.
   *
   * Stops the proxy only when the LAST holder lets go. An unknown key is a
   * silent no-op: callers release on abort, on session delete and on dispose,
   * and those paths overlap — a double release must not be an error, and a
   * release for a non-proxy provider (which never took a lease) must not be
   * either.
   */
  async releaseProfile(leaseKey: string): Promise<void> {
    const lease = this.leaseHolders.get(leaseKey);
    if (!lease) {
      return;
    }
    this.leaseHolders.delete(leaseKey);
    lease.refCount--;
    if (lease.refCount > 0) {
      return;
    }
    this.retiringProxies.delete(lease);
    for (const [agentId, current] of this.profileProxies) {
      if (current === lease) {
        this.profileProxies.delete(agentId);
        break;
      }
    }
    await lease.stop();
  }

  /**
   * Resolve the auth env for an interactive chat session, sharing ONE
   * translation proxy across every session running on the same agent.
   *
   * The three cases, in the order they are decided:
   *
   * 1. **Not a pooled provider** — `requiresProxy !== true` or
   *    `authType === 'none'`. The auth env is a plain value aimed at the
   *    provider's own base URL, there is nothing to keep alive, so no lease is
   *    taken and no bookkeeping happens. Same predicate the old code used to
   *    decide whether to remember a `stopProxy`.
   * 2. **A matching lease exists** — reuse it and count one more holder. This
   *    is the case the old code got wrong: it stopped the running proxy first,
   *    breaking every session already streaming through it.
   * 3. **A lease exists with a different fingerprint** — the user changed the
   *    key, provider or tier mapping since it started, so it is answering with
   *    the wrong credentials for this session. It is RETIRED (removed as the
   *    agent's current lease) and, if anyone still holds it, parked in
   *    `retiringProxies` until they release. A held lease is never stopped.
   */
  private async acquireProfileAuthEnv(
    id: string,
    agentConfig: PtahCliConfig,
    provider: AnthropicProvider,
    credential: AgentCredential,
    effectiveTiers: PtahCliConfig['tierMappings'],
    leaseKey: string | undefined,
  ): Promise<AuthEnv> {
    const isPooled =
      provider.requiresProxy === true &&
      provider.authType !== 'none' &&
      !usesDirectAgentKey(provider, credential);
    if (!isPooled) {
      const { authEnv } = await this.buildProxyAuthEnv(
        agentConfig,
        provider,
        credential,
        effectiveTiers,
      );
      // The tab moved to an un-pooled profile: give back the lease it held, AFTER the
      // replacement env is built so a failure keeps the old profile intact.
      // Other holders of that lease keep their reference.
      if (leaseKey !== undefined) {
        await this.releaseProfile(leaseKey);
      }
      return authEnv;
    }

    const fingerprint = this.proxyFingerprint(
      agentConfig,
      credential,
      effectiveTiers,
    );
    const held =
      leaseKey === undefined ? undefined : this.leaseHolders.get(leaseKey);

    // A tab restarting on the same agent with unchanged credentials already
    // holds exactly the lease it is asking for. Re-counting it would strand a
    // reference the tab can never give back; releasing and re-taking it would
    // bounce a proxy that is already correct.
    if (
      held &&
      held === this.profileProxies.get(id) &&
      held.fingerprint === fingerprint
    ) {
      return held.authEnv;
    }

    // Any other restart on this key: the tab's previous lease is finished with.
    if (leaseKey !== undefined && held) {
      await this.releaseProfile(leaseKey);
    }

    const current = this.profileProxies.get(id);
    if (current && current.fingerprint === fingerprint) {
      current.refCount++;
      if (leaseKey !== undefined) {
        this.leaseHolders.set(leaseKey, current);
      }
      this.logger.info(
        `[PtahCliRegistry] Reusing translation proxy for agent "${agentConfig.name}" (${current.refCount} holders)`,
      );
      return current.authEnv;
    }

    if (current) {
      this.profileProxies.delete(id);
      if (current.refCount > 0) {
        this.retiringProxies.add(current);
        this.logger.info(
          `[PtahCliRegistry] Retired a superseded translation proxy for agent "${agentConfig.name}"; ${current.refCount} session(s) still using it`,
        );
      } else {
        await current.stop();
      }
    }

    // The tiers written to the env are the ones in the fingerprint: a catalog
    // that warms while the proxy starts must not make the two disagree.
    const { authEnv, stopProxy } = await this.buildProxyAuthEnv(
      agentConfig,
      provider,
      credential,
      effectiveTiers,
    );
    const lease: ProfileProxyLease = {
      fingerprint,
      authEnv,
      stop: stopProxy,
      refCount: 1,
    };
    this.profileProxies.set(id, lease);
    if (leaseKey !== undefined) {
      this.leaseHolders.set(leaseKey, lease);
    }
    return authEnv;
  }

  /**
   * Everything a running translation proxy was built FROM.
   *
   * Two sessions may share a proxy only while these agree. `\u0000` separates
   * the parts so no combination of values can collide by concatenation.
   */
  private proxyFingerprint(
    agentConfig: PtahCliConfig,
    credential: AgentCredential,
    effectiveTiers: PtahCliConfig['tierMappings'],
  ): string {
    return [
      agentConfig.providerId,
      credential.kind,
      credential.kind === 'instance-key' ? credential.key : '',
      effectiveTiers?.sonnet ?? '',
      effectiveTiers?.opus ?? '',
      effectiveTiers?.haiku ?? '',
    ].join('\u0000');
  }

  /**
   * Resolve the agent's AuthEnv plus a teardown handle.
   *
   * For providers that require a local translation proxy (Sakana, LM Studio), a
   * FRESH per-agent proxy is started here and the auth env points at the proxy
   * URL with the placeholder token. Remote apiKey providers (Sakana) bind the
   * proxy to THIS agent's stored Bearer key; local providers (LM Studio,
   * authType 'none') need no key. Per-agent (not singleton) because concurrent
   * ptah-cli agents carry distinct keys/endpoints. Callers MUST invoke the
   * returned `stopProxy()` when the work that uses this auth env completes
   * (stream loop resolves / test finally).
   *
   * For every other provider this falls back to the direct-baseUrl
   * `buildAuthEnv` path (unchanged) and returns a no-op `stopProxy`.
   */
  private async buildProxyAuthEnv(
    agentConfig: PtahCliConfig,
    provider: AnthropicProvider,
    credential: AgentCredential,
    tiers: PtahCliConfig['tierMappings'] = this.resolveEffectiveTiers(
      agentConfig,
      credential,
    ),
  ): Promise<{ authEnv: AuthEnv; stopProxy: () => Promise<void> }> {
    const noopStop = async (): Promise<void> => {
      /* nothing to tear down for the direct-baseUrl path */
    };
    const apiKey = credential.key;

    // Every provider that speaks OpenAI and needs a translation proxy takes the
    // proxy path — remote apiKey (Sakana) AND local (LM Studio). Anthropic-native
    // providers (Ollama, requiresProxy:false) keep the direct base-URL path.
    // So does an OAuth provider with a key fallback when the agent carries its
    // own key, which the provider accepts directly.
    if (
      provider.requiresProxy !== true ||
      usesDirectAgentKey(provider, credential)
    ) {
      return {
        authEnv: this.buildAuthEnv(agentConfig, provider, credential, tiers),
        stopProxy: noopStop,
      };
    }

    const created = this.createProxyForProvider(provider, apiKey);
    if (!created) {
      this.logger.warn(
        `[PtahCliRegistry] No proxy factory for proxy-requiring provider '${provider.id}'; falling back to direct base URL`,
      );
      return {
        authEnv: this.buildAuthEnv(agentConfig, provider, credential, tiers),
        stopProxy: noopStop,
      };
    }

    return this.startProxyAuthEnv(agentConfig, provider, created, tiers);
  }

  /**
   * Start a per-agent proxy and aim an AuthEnv at it with its placeholder
   * token and the agent's tier env. The returned `stopProxy` is idempotent.
   */
  private async startProxyAuthEnv(
    agentConfig: PtahCliConfig,
    provider: AnthropicProvider,
    created: { proxy: ITranslationProxy; placeholder: string },
    tiers: PtahCliConfig['tierMappings'],
  ): Promise<{ authEnv: AuthEnv; stopProxy: () => Promise<void> }> {
    const { proxy, placeholder } = created;
    const { url: proxyUrl } = await proxy.start();
    this.logger.info(
      `[PtahCliRegistry] Started ${provider.name} translation proxy at ${proxyUrl} for agent "${agentConfig.name}"`,
    );

    const authEnv = createEmptyAuthEnv();
    authEnv.ANTHROPIC_BASE_URL = proxyUrl;
    authEnv.ANTHROPIC_AUTH_TOKEN = placeholder;
    this.applyTierEnv(authEnv, provider, tiers);

    const stopProxy = async (): Promise<void> => {
      if (!proxy.isRunning()) {
        return;
      }
      try {
        await proxy.stop();
        this.logger.info(
          `[PtahCliRegistry] Stopped ${provider.name} translation proxy for agent "${agentConfig.name}"`,
        );
      } catch (error: unknown) {
        this.logger.warn(
          `[PtahCliRegistry] Failed to stop ${provider.name} proxy: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    };

    return { authEnv, stopProxy };
  }

  /**
   * Create a fresh, per-agent translation proxy (plus its SDK-facing placeholder
   * token) for a proxy-requiring provider. Sakana binds the proxy to the agent's
   * Bearer key; LM Studio is keyless and resolves its endpoint from config /
   * registry default. Returns undefined for providers without a known proxy.
   */
  private createProxyForProvider(
    provider: AnthropicProvider,
    apiKey: string,
  ): { proxy: ITranslationProxy; placeholder: string } | undefined {
    if (isOpenCodeProviderId(provider.id)) {
      return {
        proxy: createOpenCodeProxyForKey(provider.id, apiKey, this.logger),
        placeholder: OPENCODE_PROXY_TOKEN_PLACEHOLDER,
      };
    }
    if (provider.id === 'sakana') {
      return {
        proxy: createSakanaProxyForKey(apiKey, this.logger),
        placeholder: SAKANA_PROXY_TOKEN_PLACEHOLDER,
      };
    }
    if (provider.id === 'lm-studio') {
      return {
        proxy: new LmStudioTranslationProxy(this.logger, this.configManager),
        placeholder: LOCAL_PROXY_TOKEN_PLACEHOLDER,
      };
    }
    return undefined;
  }

  /**
   * Apply per-agent tier env vars to an AuthEnv (shared by the direct and proxy
   * auth-env paths). `effectiveTiers` is the caller's one resolution, so the
   * env and whatever else the caller derives from it agree.
   */
  private applyTierEnv(
    authEnv: AuthEnv,
    provider: AnthropicProvider,
    effectiveTiers: PtahCliConfig['tierMappings'],
  ): void {
    if (effectiveTiers) {
      if (effectiveTiers.sonnet) {
        authEnv.ANTHROPIC_DEFAULT_SONNET_MODEL = effectiveTiers.sonnet;
      }
      if (effectiveTiers.opus) {
        authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL = effectiveTiers.opus;
      }
      if (effectiveTiers.haiku) {
        authEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL = effectiveTiers.haiku;
      }
      // Providers whose live ids the runtime does not recognise
      // declare effort and thinking for every live model.
      Object.assign(
        authEnv,
        buildTierCapabilityEnv(provider.id, effectiveTiers),
      );
    }
  }

  /**
   * Build isolated AuthEnv for a Ptah CLI agent with tier mappings applied.
   */
  private buildAuthEnv(
    agentConfig: PtahCliConfig,
    provider: AnthropicProvider,
    credential: AgentCredential,
    tiers: PtahCliConfig['tierMappings'],
  ): AuthEnv {
    const apiKey = credential.key;
    const authEnv = createEmptyAuthEnv();

    // Native Claude provider: inherit the host's local Claude CLI login /
    // subscription. Return an EMPTY auth env — no base url, no auth token, no
    // tier overrides — so the SDK resolves the ambient `~/.claude` credentials
    // (buildSafeEnv forwards HOME/USERPROFILE/XDG_CONFIG_HOME). Setting
    // ANTHROPIC_BASE_URL or an auth token here would override that login and
    // break authentication.
    if (provider.nativeAuth) {
      return authEnv;
    }

    // Ollama Cloud with a real stored key goes straight to ollama.com's
    // Anthropic-compatible endpoint — no dependency on a local daemon owning
    // port 11434. The placeholder goes to the user's custom URL, else to the
    // daemon (signin-only setup), as `ProviderEnvResolver` does for the chat.
    authEnv.ANTHROPIC_BASE_URL =
      provider.id !== 'ollama-cloud'
        ? provider.baseUrl
        : apiKey !== OLLAMA_AUTH_TOKEN_PLACEHOLDER
          ? OLLAMA_CLOUD_DIRECT_BASE_URL
          : (credential.baseUrl ?? provider.baseUrl);
    const authEnvVar =
      provider.id === 'anthropic-api'
        ? 'ANTHROPIC_API_KEY'
        : getProviderAuthEnvVar(agentConfig.providerId);
    authEnv[authEnvVar] = apiKey;

    this.applyTierEnv(authEnv, provider, tiers);

    return authEnv;
  }

  /**
   * Create the buffer-and-replay callback infrastructure for output, segments,
   * and stream events.
   */
  private createCallbackInfrastructure() {
    const MAX_STREAM_EVENT_BUFFER = 5000;
    const outputCallbacks: ((data: string) => void)[] = [];
    const segmentBuffer: CliOutputSegment[] = [];
    const segmentCallbacks: Array<(segment: CliOutputSegment) => void> = [];

    const onSegment = (callback: (segment: CliOutputSegment) => void): void => {
      segmentCallbacks.push(callback);
      if (segmentBuffer.length > 0) {
        for (const buffered of segmentBuffer) {
          callback(buffered);
        }
        segmentBuffer.length = 0;
      }
    };

    const emitSegment = (segment: CliOutputSegment): void => {
      if (segmentCallbacks.length === 0) {
        segmentBuffer.push(segment);
      } else {
        for (const cb of segmentCallbacks) {
          cb(segment);
        }
      }
    };

    const emitOutput = (data: string): void => {
      for (const cb of outputCallbacks) {
        cb(data);
      }
    };
    const streamEventBuffer: FlatStreamEventUnion[] = [];
    const streamEventCallbacks: Array<(event: FlatStreamEventUnion) => void> =
      [];

    const onStreamEvent = (
      callback: (event: FlatStreamEventUnion) => void,
    ): void => {
      streamEventCallbacks.push(callback);
      if (streamEventBuffer.length > 0) {
        for (const buffered of streamEventBuffer) {
          callback(buffered);
        }
        streamEventBuffer.length = 0;
      }
    };

    const emitStreamEvent = (event: FlatStreamEventUnion): void => {
      if (streamEventCallbacks.length === 0) {
        if (streamEventBuffer.length >= MAX_STREAM_EVENT_BUFFER) {
          streamEventBuffer.shift();
        }
        streamEventBuffer.push(event);
      } else {
        for (const cb of streamEventCallbacks) {
          cb(event);
        }
      }
    };

    /**
     * Dispose all callback arrays and buffers.
     * Idempotent — safe to call multiple times.
     * Called after the stream loop exits to release references held by closures.
     */
    const dispose = (): void => {
      outputCallbacks.length = 0;
      segmentBuffer.length = 0;
      segmentCallbacks.length = 0;
      streamEventBuffer.length = 0;
      streamEventCallbacks.length = 0;
    };

    return {
      outputCallbacks,
      segmentBuffer,
      segmentCallbacks,
      streamEventBuffer,
      streamEventCallbacks,
      onSegment,
      emitSegment,
      emitOutput,
      onStreamEvent,
      emitStreamEvent,
      dispose,
    };
  }

  /**
   * Resolve effective tier mappings for a Ptah CLI agent.
   *
   * Per tier, the per-agent `tierMappings` win, then the `cliAgent` scope of
   * the main settings. What is still empty resolves through
   * `ProviderModelsService.resolveEffectiveTiers`: the registry preference
   * when it is live (or no catalogue is on hand), else the closest live id,
   * else the tier derived from the live catalogue.
   *
   * With the run's `credential`, the catalogue must be one listed under that
   * credential: two agents of one provider with different keys never take
   * tiers from each other's list. No matching catalogue leaves those tiers
   * unresolved.
   */
  private resolveEffectiveTiers(
    agentConfig: PtahCliConfig,
    credential?: AgentCredential,
  ): PtahCliConfig['tierMappings'] {
    const mainTiers = this.providerModels.getModelTiers(
      agentConfig.providerId,
      'cliAgent',
    );
    const agentTiers = agentConfig.tierMappings;
    const userTiers = {
      sonnet: agentTiers?.sonnet || mainTiers.sonnet,
      opus: agentTiers?.opus || mainTiers.opus,
      haiku: agentTiers?.haiku || mainTiers.haiku,
    };
    const resolved = credential
      ? this.providerModels.resolveEffectiveTiers(
          agentConfig.providerId,
          userTiers,
          // The model listing sends no key for a key-less local agent, so the
          // placeholder token maps to no key here too.
          {
            apiKey:
              credential.kind === 'instance-key' &&
              credential.key !== OLLAMA_AUTH_TOKEN_PLACEHOLDER
                ? credential.key
                : null,
          },
        )
      : this.providerModels.resolveEffectiveTiers(
          agentConfig.providerId,
          userTiers,
        );
    const { sonnet, opus, haiku } = resolved;

    if (!sonnet && !opus && !haiku) {
      return undefined;
    }

    this.logger.debug(
      `[PtahCliRegistry] Resolved effective tiers for "${agentConfig.name}"`,
      {
        agentTiers,
        mainTiers,
        resolved: { sonnet, opus, haiku },
      },
    );

    return {
      ...(sonnet ? { sonnet } : {}),
      ...(opus ? { opus } : {}),
      ...(haiku ? { haiku } : {}),
    };
  }

  /**
   * Build default tier mappings for a new agent.
   *
   * Returns undefined so the runtime cascade in resolveEffectiveTiers can
   * resolve tiers in the right order: agentTiers → cliAgent tiers → the
   * provider's live-checked preference → the live-derived tier. Pre-filling a
   * mapping here would freeze today's answer and shadow the user's
   * globally-configured tier choices made later in the model mapping modal.
   */
  private buildDefaultTierMappings(
    _provider: AnthropicProvider,
  ): PtahCliConfig['tierMappings'] {
    return undefined;
  }
}

/**
 * How one run of a Ptah CLI agent authenticates: its own key (or a local
 * provider's fixed placeholder).
 */
type AgentCredential = {
  readonly kind: 'instance-key';
  readonly key: string;
  /** The custom Ollama Cloud URL that goes with the placeholder key. */
  readonly baseUrl?: string;
};

/**
 * The refusal for Codex in a Ptah CLI agent: only the native Codex runtime
 * serves Codex chat. Matches the shared refusal text in auth-providers.
 */
const CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE =
  'Codex chat requires a host with the native Codex runtime.';

/**
 * Tokens the registry and the host proxies use internally for SDK-facing
 * auth. Saving one as an instance key would only ever mislead the route, so
 * it is rejected at input.
 */
const RESERVED_PROXY_PLACEHOLDERS: ReadonlySet<string> = new Set([
  CODEX_PROXY_TOKEN_PLACEHOLDER,
  OPENROUTER_PROXY_TOKEN_PLACEHOLDER,
  SAKANA_PROXY_TOKEN_PLACEHOLDER,
  LOCAL_PROXY_TOKEN_PLACEHOLDER,
  OPENCODE_PROXY_TOKEN_PLACEHOLDER,
]);

function assertNotReservedKey(apiKey: string): void {
  if (RESERVED_PROXY_PLACEHOLDERS.has(apiKey.trim())) {
    throw new SdkError(
      'This value is reserved by Ptah and cannot be used as an API key',
    );
  }
}

/**
 * An OAuth provider that also accepts an API key (`apiKeyFallback`) is
 * reached by a Ptah CLI agent that HAS its own key with that key against the
 * provider's direct base URL.
 */
function usesDirectAgentKey(
  provider: AnthropicProvider,
  credential: AgentCredential,
): boolean {
  return provider.apiKeyFallback === true && credential.kind === 'instance-key';
}
