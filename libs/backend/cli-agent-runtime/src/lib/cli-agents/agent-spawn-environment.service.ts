import { injectable, inject } from 'tsyringe';
import {
  HARNESS_PREFLIGHT_TOKEN,
  type IHarnessPreflight,
} from '@ptah-extension/agent-sdk';
import { promises as fsPromises } from 'fs';
import { freemem } from 'os';
import { TOKENS, Logger } from '@ptah-extension/vscode-core';
import type { SentryService } from '@ptah-extension/vscode-core';
import {
  PLATFORM_TOKENS,
  isPathWithinRoots,
} from '@ptah-extension/platform-core';
import type {
  ICallerWorkspaceResolver,
  IMcpServerStatus,
  IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import { SETTINGS_TOKENS } from '@ptah-extension/settings-core';
import type { ReasoningSettings } from '@ptah-extension/settings-core';
import {
  CliType,
  SYSTEM_CLI_TYPES,
  normalizeWorkspaceRoot,
} from '@ptah-extension/shared';
import { CliDetectionService } from './cli-detection.service';
import type { CliLaneBudgets } from './cli-adapters/cli-adapter.interface';
import type { CliAdapter } from './cli-adapters/cli-adapter.interface';
import type {
  CliAdapterManifest,
  PtahCliConfig,
  SpawnAgentRequest,
} from '@ptah-extension/shared';
import {
  parseAgentBudgetSetting,
  DEFAULT_AGENT_BUDGET_SETTINGS,
  type AgentBudgetSettings,
} from '@ptah-extension/shared';
import { translateLaneSpawnPolicy } from './lane-spawn-policy';
import { piCalls } from './pi-call-context';
import type { SpawnAdmission } from './agent-spawn-admission';
import { realpathSync, statSync } from 'node:fs';
import {
  piInstruction,
  resolveCliLanePolicy,
  type PiInstruction,
  type PiLaneOptions,
  type PiLaneCall,
} from './cli-lane-policy-resolver';
import { isDeepStrictEqual } from 'node:util';
import {
  CODEX_DEFAULT_LANE_BUDGETS,
  resolveCodexLaneBudgets,
} from './cli-adapters/codex/codex-lane-budgets';
import {
  LaneSpawnPolicyError,
  resolveLaneEffort,
  resolveLaneModel,
  type LaneEffortResolution,
  type LaneEffortInput,
  type LaneModelResolution,
  type TrustedSpawnRouteFacts,
} from './lane-spawn-policy';
import {
  SDK_IDLE_RELEASE_MS,
  MIN_SDK_IDLE_RELEASE_MS,
} from './agent-process-manager-helpers';

import { CLI_AGENT_RUNTIME_TOKENS } from '../di/tokens';

export interface IAgentSpawnTrustedRoots {
  roots(): readonly string[];
}

export const MIN_CONCURRENT_AGENTS = 1;
export const MAX_CONCURRENT_AGENTS = 100;
export const DEFAULT_CONCURRENT_AGENTS = 5;

export class PiLaneFolderError extends Error {
  constructor() {
    super('Pi lane folder does not exist or is unavailable');
    this.name = 'PiLaneFolderError';
  }
}

@injectable()
export class AgentSpawnEnvironment {
  private static readonly usedInstructions = new WeakSet<PiLaneCall>();

  /** Main-process dispatch only. A missing card permits owned reads only. */
  static withPiCall<T>(context: PiLaneCall, dispatch: () => T): T {
    context.check();
    if (!context.ownerId) throw new Error('Pi caller identity missing');
    const { card, check, lease } = context;
    let returned = false;
    const call = Object.freeze({
      ...context,
      card:
        card &&
        Object.freeze({
          ...card,
          ...(card.configuredAgent && {
            configuredAgent: Object.freeze({ ...card.configuredAgent }),
          }),
          ...(card.options && { options: this.piOptions(card.options) }),
        }),
      check: () => (returned && lease ? lease() : check()),
    });
    // Work already admitted by a successful dispatch may outlive its turn.
    const finish = () => {
      returned = true;
    };
    const result = piCalls.run(call, dispatch);
    if (result instanceof Promise) void result.then(finish, () => undefined);
    else finish();
    return result;
  }

  private static readonly queuedCalls = new WeakMap<
    SpawnAdmission,
    PiLaneCall
  >();

  static captureSpawnAdmission(ticket: SpawnAdmission): void {
    const call = this.piCall;
    if (call) this.queuedCalls.set(ticket, call);
  }

  static withSpawnAdmission<T>(ticket: SpawnAdmission, run: () => T): T {
    const call = this.queuedCalls.get(ticket);
    if (!call) return run();
    if (this.piCall && this.piCall !== call)
      throw new Error('Pi admission owner changed');
    call.check();
    return piCalls.run(call, run);
  }

  static checkPiConfiguredOptions(
    options: Pick<PiLaneOptions, 'effort' | 'files'>,
  ): void {
    if (options.effort !== undefined) {
      throw new Error(
        'Configured agents (ptahCliId) do not accept "effort"; effort comes from the saved agent.',
      );
    }
    if (options.files !== undefined) {
      throw new Error(
        'Configured agents (ptahCliId) do not accept "files"; put file paths in the task text.',
      );
    }
  }

  static piConfiguredAgent(
    configs: readonly PtahCliConfig[],
    id: string,
    options?: Pick<PiLaneOptions, 'model' | 'modelTier' | 'effort' | 'files'>,
    models?: Pick<
      import('@ptah-extension/auth-providers').ProviderModelsService,
      'getModelTiers' | 'resolveEffectiveTiers'
    >,
  ): NonNullable<PiInstruction['configuredAgent']> {
    if (options) this.checkPiConfiguredOptions(options);
    const matches = configs.filter((config) => config.id === id);
    const config = matches[0];
    if (
      matches.length !== 1 ||
      !config?.enabled ||
      !config.name ||
      !config.providerId ||
      !Number.isFinite(config.updatedAt)
    )
      throw new Error('Configured Pi lane is unavailable');
    const modelTier = options?.modelTier ?? 'sonnet';
    const mapped =
      config.tierMappings?.[modelTier] ||
      models?.getModelTiers(config.providerId, 'cliAgent')[modelTier];
    const model =
      options?.model?.trim() ||
      config.selectedModel?.trim() ||
      mapped ||
      models?.resolveEffectiveTiers(config.providerId, {})[modelTier] ||
      'agent default';
    return {
      model,
      modelTier,
      name: config.name,
      providerId: config.providerId,
      credentialSource: config.credentialSource ?? 'instance',
      updatedAt: config.updatedAt,
    };
  }

  static checkPiRegistryTarget(
    cli?: string,
    ptahCliId?: string,
    freshSpawn = false,
  ): void {
    if (freshSpawn && ptahCliId?.trim() && (!cli || cli === 'ptah-cli')) return;
    if (cli === 'ptah-cli' || ptahCliId !== undefined) {
      throw new Error(
        'Configured agents require a fresh spawn with one ptahCliId. Use a cli lane from ptah_agent_list for other operations.',
      );
    }
  }

  static outsidePiCall<T>(operation: () => T): T {
    return this.piCall ? piCalls.exit(operation) : operation();
  }

  static get piCall() {
    return piCalls.getStore();
  }

  static consumePiInstruction(call: PiLaneCall) {
    call.check();
    if (this.usedInstructions.has(call))
      throw new Error('Pi instruction already used');
    this.usedInstructions.add(call);
  }

  static piFolder(path: string): string {
    try {
      const folder = realpathSync(path);
      if (statSync(folder).isDirectory()) return folder;
    } catch {
      // Filesystem errors include private paths.
      throw new PiLaneFolderError();
    }
    throw new PiLaneFolderError();
  }

  static piOptions(input: PiLaneOptions): PiLaneOptions {
    const {
      model,
      modelTier,
      effort,
      role,
      files,
      deliverables,
      taskFolder,
      timeout,
    } = input;
    return Object.freeze({
      ...(model !== undefined && { model }),
      ...(modelTier !== undefined && { modelTier }),
      ...(effort !== undefined && { effort }),
      ...(role !== undefined && { role }),
      ...(files !== undefined && { files: Object.freeze([...files]) }),
      ...(deliverables !== undefined && {
        deliverables: Object.freeze([...deliverables]),
      }),
      ...(taskFolder !== undefined && { taskFolder }),
      ...(timeout !== undefined && { timeout }),
    });
  }

  static checkPiOptions(card: PiInstruction, actual: PiLaneOptions) {
    if (!isDeepStrictEqual(card.options ?? {}, this.piOptions(actual)))
      throw new Error('Pi lane options changed after approval');
  }

  static rejectPiHostChoices(request: object, enriched = false) {
    const keys = [
      'configuredAgent',
      'accountSelection',
      'nativeConnectionId',
      'force',
      'attachMcp',
      'phase',
      'skills',
      'route',
      'routeFacts',
      'routingContext',
      'pinReason',
      'routingSource',
      'resumePolicy',
      'resumedFromAgentId',
      'turnImages',
      'usageWorkspaceRoot',
      'systemPrompt',
      'options',
      ...(!enriched
        ? [
            'roleDefinition',
            'projectGuidance',
            'pluginPaths',
            'externalOwner',
            'parentLevel',
          ]
        : []),
    ];
    for (const key of keys) {
      if (Reflect.get(request, key) !== undefined)
        throw new Error('Pi cannot set ' + key + ' on a lane');
    }
  }

  static checkPiTarget(
    call: PiLaneCall,
    actual: {
      action: PiInstruction['action'];
      owner?: string;
      target?: string;
      targetId?: string;
      folder?: string;
      instruction: string;
      permission?: string;
      network?: string;
    },
  ) {
    const card = piInstruction(call, actual.action);
    if (
      actual.owner !== call.ownerId ||
      actual.target !== card.target ||
      actual.targetId !== card.targetId ||
      !actual.folder ||
      this.piFolder(actual.folder) !== card.folder ||
      actual.instruction !== card.instruction ||
      actual.permission !== card.effectiveMode ||
      actual.network !== (card.network ? 'allow' : 'deny')
    ) {
      throw new Error('Live target differs from Pi instruction approval');
    }
  }

  static rejectPiAuthorityFields(request: object, force?: boolean) {
    if (!this.piCall) return;
    this.rejectPiHostChoices(request);
    if (force !== undefined) throw new Error('Pi cannot set force on a lane');
    if (
      [
        'lease',
        'check',
        'piCall',
        'piLaneCall',
        'piDelegation',
        'card',
        'approvedPolicy',
        'approvedInstruction',
        'chatMode',
      ].some((key) => Object.hasOwn(request, key))
    ) {
      throw new Error('Pi approval fields belong to the host');
    }
  }

  /** Invalid lane-budget and agent-budget setting values already warned about. */
  private readonly warnedSettings = new Set<string>();

  private static readonly MODEL_CONFIG_KEYS: Partial<Record<CliType, string>> =
    {
      codex: 'codexModel',
      'codex-api': 'codexModel',
      copilot: 'copilotModel',
      cursor: 'cursorModel',
      antigravity: 'antigravityModel',
      opencode: 'opencodeModel',
      pi: 'piModel',
      grok: 'grokModel',
      claude: 'claudeModel',
    };

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.CLI_DETECTION_SERVICE)
    private readonly cliDetection: CliDetectionService,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspace: IWorkspaceProvider,
    @inject(SETTINGS_TOKENS.REASONING_SETTINGS)
    private readonly reasoningSettings: ReasoningSettings,
    @inject(TOKENS.SENTRY_SERVICE)
    private readonly sentryService: SentryService,
    /**
     * A rival CLI reads the harness off DISK and has no other channel — no
     * system-prompt injection, no MCP fallback. If `{ws}/.agents/skills` is not
     * there when the process starts, the skills do not exist for that run.
     * Optional so a host without `harness-sync` spawns exactly as before.
     */
    @inject(HARNESS_PREFLIGHT_TOKEN, { isOptional: true })
    private readonly harnessPreflight: IHarnessPreflight | null = null,
    /**
     * Optional because CLI-only hosts do not start Ptah's in-process MCP server.
     * The port is the source of truth after deterministic fallback selection.
     */
    @inject(PLATFORM_TOKENS.MCP_SERVER_STATUS, { isOptional: true })
    private readonly mcpServerStatus: IMcpServerStatus | null = null,
    /**
     * The calling MCP request's workspace root (TASK_2026_364). Optional:
     * only hosts that run the in-process HTTP MCP server (VS Code, Electron)
     * register an implementation. Unregistered — the CLI host and unit
     * tests — every resolution falls to the platform provider exactly as
     * before the port existed. Never import `vscode-lm-tools` here instead:
     * the dependency runs `vscode-lm-tools` → this lib, and inverting it is a
     * module-boundary error.
     */
    @inject(PLATFORM_TOKENS.CALLER_WORKSPACE_RESOLVER, { isOptional: true })
    private readonly callerWorkspaceResolver: ICallerWorkspaceResolver | null = null,
    @inject(CLI_AGENT_RUNTIME_TOKENS.AGENT_SPAWN_TRUSTED_ROOTS, {
      isOptional: true,
    })
    private readonly trustedRoots: IAgentSpawnTrustedRoots | null = null,
  ) {}

  /**
   * Per-CLI effort setting keys.
   */
  private static readonly EFFORT_CONFIG_KEYS: Partial<Record<CliType, string>> =
    {
      codex: 'codexReasoningEffort',
      'codex-api': 'codexReasoningEffort',
      copilot: 'copilotReasoningEffort',
      grok: 'grokReasoningEffort',
      antigravity: 'antigravityReasoningEffort',
      pi: 'piReasoningEffort',
      claude: 'claudeReasoningEffort',
    };

  /**
   * The lane's effort, in R2.3 order (see `resolveLaneEffort`). This reads
   * the per-CLI setting and the in-chat effort; the policy decides. A saved
   * `inherit` resolves to the in-chat effort and never reaches a CLI raw.
   */
  resolveReasoningEffort(
    cli: CliType,
    spawn: {
      readonly effort?: string;
      readonly routedEffort?: string;
      readonly roleName?: string;
      readonly phaseKind?: LaneEffortInput['phaseKind'];
      readonly nativeEfforts?: LaneEffortInput['nativeEfforts'];
    } = {},
  ): LaneEffortResolution {
    const settingKey = AgentSpawnEnvironment.EFFORT_CONFIG_KEYS[cli];
    const setting = settingKey
      ? (this.workspace.getConfiguration<string>(
          'ptah',
          `agentOrchestration.${settingKey}`,
          '',
        ) ?? '')
      : undefined;
    return resolveLaneEffort({
      cli,
      spawnEffort: spawn.effort,
      routedEffort: spawn.routedEffort,
      setting,
      chatEffort: this.reasoningSettings.effort.get(),
      roleName: spawn.roleName,
      phaseKind: spawn.phaseKind,
      nativeEfforts: spawn.nativeEfforts,
    });
  }

  /** Validate explicit spawn controls before an adapter creates a process. */
  resolveLanePolicy(
    adapter: CliAdapter,
    request: Pick<
      SpawnAgentRequest,
      'permission' | 'network' | 'parentLevel' | 'resumePolicy'
    >,
  ) {
    if (AgentSpawnEnvironment.piCall) {
      return AgentSpawnEnvironment.resolveLanePolicy(
        adapter,
        request,
        this.logger,
      );
    }
    const saved = this.workspace.getConfiguration<unknown>(
      'ptah',
      'agentOrchestration.cliLaneDefaults',
      {},
    );
    const absent = Symbol('codex sandbox mode absent');
    const storedLegacy =
      adapter.name === 'codex' || adapter.name === 'codex-api'
        ? this.workspace.getConfiguration<string | typeof absent>(
            'ptah',
            'agentOrchestration.codexSandboxMode',
            absent,
          )
        : absent;
    const legacy = storedLegacy === absent ? undefined : storedLegacy;
    return AgentSpawnEnvironment.resolveLanePolicy(
      adapter,
      request,
      this.logger,
      saved,
      legacy,
    );
  }

  static resolveLanePolicy(
    adapter: { readonly name: CliType; capabilities(): CliAdapterManifest },
    request: Pick<
      SpawnAgentRequest,
      'permission' | 'network' | 'parentLevel' | 'resumePolicy'
    >,
    logger: Pick<Logger, 'info'>,
    saved: unknown = {},
    legacyCodexMode?: string,
  ) {
    const resolved = resolveCliLanePolicy({
      cli: adapter.name,
      manifest: adapter.capabilities(),
      piCall: AgentSpawnEnvironment.piCall,
      request,
      saved,
      legacyCodexMode,
      parentLevel: request.parentLevel,
      resumePolicy: request.resumePolicy,
      logInfo: (message) => logger.info(`[AgentSpawnEnvironment] ${message}`),
    });
    return translateLaneSpawnPolicy(
      adapter.name,
      adapter.capabilities(),
      resolved,
    );
  }

  /** The lane's model and where it came from (see `resolveLaneModel`). */
  resolveModel(
    cli: CliType,
    requestModel: string | undefined,
    modelTier?: SpawnAgentRequest['modelTier'],
    routeFacts?: TrustedSpawnRouteFacts,
  ): LaneModelResolution {
    // A whitespace-only value means "unset", never a model id to send.
    const request =
      requestModel?.trim() || (cli === 'claude' ? modelTier : undefined);
    const routedModel =
      routeFacts?.spawnRoutingPolicy === 'off' ? undefined : routeFacts?.model;
    const offered = resolveLaneModel(cli, request, undefined, routedModel);
    const resolved =
      offered.model === undefined
        ? resolveLaneModel(
            cli,
            undefined,
            AgentSpawnEnvironment.configuredModel(this.workspace, cli),
          )
        : offered;
    const excluded = routeFacts?.belowFloorModel;
    if (
      excluded &&
      resolved.model === excluded &&
      this.floorExclusionEnabled()
    ) {
      throw new LaneSpawnPolicyError({
        code: 'MODEL_BELOW_EFFORT_FLOOR',
        field: 'model',
        cli,
        requested: {},
        reason:
          `${cli} model ${excluded} is below the effort floor for ${routeFacts.phaseId}. ` +
          'Reroute with a supported model or explicitly pin a model with pinReason.',
      });
    }
    return resolved;
  }

  // Message resumes can carry a policy snapshot from before a settings change.
  private floorExclusionEnabled(): boolean {
    try {
      return (
        this.workspace.getConfiguration<unknown>(
          'ptah',
          'agentOrchestration.spawnRoutingPolicy',
        ) !== 'off'
      );
    } catch {
      // degradation-audit: optional-capability - an unreadable policy fails safe to enforcement
      this.logger.debug('Spawn routing policy read failed. Using enforce.');
      return true;
    }
  }

  /** The live fallback shared by routing and spawn, before the CLI's own default. */
  static configuredModel(
    workspace: Pick<IWorkspaceProvider, 'getConfiguration'>,
    cli: CliType,
  ): string | undefined {
    const key = AgentSpawnEnvironment.MODEL_CONFIG_KEYS[cli];
    if (!key) return undefined;
    const value = workspace.getConfiguration<string>(
      'ptah',
      `agentOrchestration.${key}`,
      '',
    );
    return typeof value === 'string' ? value.trim() || undefined : undefined;
  }

  /**
   * Resolve the global budgets at spawn, before passing them to Codex.
   */
  resolveLaneBudgets(): CliLaneBudgets {
    const defaults = CODEX_DEFAULT_LANE_BUDGETS;
    const resolved = resolveCodexLaneBudgets({
      warnRatio: this.workspace.getConfiguration(
        'ptah',
        'agentBudget.warnRatio',
        DEFAULT_AGENT_BUDGET_SETTINGS.warnRatio,
      ),
      // No fallback: an unset value must reach resolveCodexLaneBudgets as
      // undefined, not as the live agentBudget.handoffContextTokens default,
      // so a ratio-only override still scales from Codex's own historical
      // baseline (see CODEX_AUTO_COMPACT_SAFE_CEILING in codex-lane-budgets.ts)
      // instead of the larger advisory default.
      handoffContextTokens: this.workspace.getConfiguration<number>(
        'ptah',
        'agentBudget.handoffContextTokens',
      ),
      toolOutputTokenLimit: this.workspace.getConfiguration(
        'ptah',
        'compaction.toolOutputBudgetTokens',
        defaults.toolOutputTokenLimit,
      ),
      webSearch: this.workspace.getConfiguration(
        'ptah',
        'agentOrchestration.codexWebSearch',
        defaults.webSearch,
      ),
    });
    for (const warning of resolved.warnings) {
      if (this.warnedSettings.has(warning)) continue;
      this.warnedSettings.add(warning);
      this.logger.warn(`[AgentSpawnEnvironment] ${warning}`);
    }
    return resolved.budgets;
  }

  /** Call `listener` when any `ptah.agentBudget.*` setting changes. */
  onAgentBudgetSettingsChanged(listener: () => void): { dispose(): void } {
    return (
      this.workspace.onDidChangeConfiguration?.((event) => {
        if (event.affectsConfiguration('ptah.agentBudget')) listener();
      }) ?? {
        dispose() {
          /* Test hosts without a configuration event. */
        },
      }
    );
  }

  /** Read the live budget settings through the same workspace configuration surface. */
  resolveAgentBudgetSettings(): AgentBudgetSettings {
    const defaults = DEFAULT_AGENT_BUDGET_SETTINGS;
    const values = {
      warnRatio: this.workspace.getConfiguration(
        'ptah',
        'agentBudget.warnRatio',
        defaults.warnRatio,
      ),
      stopWeightedTokens: this.workspace.getConfiguration(
        'ptah',
        'agentBudget.stopWeightedTokens',
        defaults.stopWeightedTokens,
      ),
      handoffContextTokens: this.workspace.getConfiguration(
        'ptah',
        'agentBudget.handoffContextTokens',
        defaults.handoffContextTokens,
      ),
      maxDurationMin: this.workspace.getConfiguration(
        'ptah',
        'agentBudget.maxDurationMin',
        defaults.maxDurationMin,
      ),
    };
    const resolved = { ...defaults };
    for (const key of Object.keys(defaults) as Array<
      keyof AgentBudgetSettings
    >) {
      const parsed = parseAgentBudgetSetting(key, values[key]);
      if (parsed !== undefined) {
        resolved[key] = parsed;
      } else {
        const signature = `agentBudget.${key}\u0000${typeof values[key]}:${String(values[key])}`;
        if (!this.warnedSettings.has(signature)) {
          this.warnedSettings.add(signature);
          this.logger.warn(
            `[AgentSpawnEnvironment] Invalid agent budget setting ${key}; using default`,
          );
        }
      }
    }
    return resolved;
  }

  /**
   * The idle window before a completed agent's subprocess is released.
   *
   * Read through the same settings surface as `maxConcurrentAgents`, so a user
   * who lives on long follow-up threads can widen it (or set it very large to
   * get the old hold-forever behaviour back) without a rebuild.
   *
   * Two guards, and they answer different questions. A value that is not a
   * usable number at all — a string from a hand-edited settings file, `NaN`,
   * zero or negative — is not a preference, so the DEFAULT is used. A value
   * that is a real preference but below {@link MIN_SDK_IDLE_RELEASE_MS} is
   * raised to the floor rather than discarded: the user asked for "as short as
   * possible" and gets the shortest window the setting is declared to allow,
   * not five minutes.
   */
  sdkIdleReleaseMs(): number {
    const configured = this.workspace.getConfiguration<number>(
      'ptah',
      'agentOrchestration.sdkIdleReleaseMs',
      SDK_IDLE_RELEASE_MS,
    );
    if (
      typeof configured !== 'number' ||
      !Number.isFinite(configured) ||
      configured <= 0
    ) {
      return SDK_IDLE_RELEASE_MS;
    }
    return Math.max(configured, MIN_SDK_IDLE_RELEASE_MS);
  }

  /**
   * The concurrent-agent cap.
   *
   * The extension manifest schema protects only the VS Code settings UI.
   * Electron, CLI, and hand-edited settings reach this runtime unchecked, so
   * the 1..100 bounds are enforced here and non-finite values fall back to 5.
   *
   * `ptah.agentOrchestration.maxConcurrentAgents` — DEFAULT 5, MAXIMUM 100, both
   * declared in the extension's `package.json`. Prompt text and docs that say
   * "max 3 concurrent" are stale and describe a limit that has not existed for
   * some time; the number here is the one the runtime enforces.
   */
  maxConcurrentAgents(): number {
    const configured =
      this.workspace.getConfiguration<number>(
        'ptah',
        'agentOrchestration.maxConcurrentAgents',
        DEFAULT_CONCURRENT_AGENTS,
      ) ?? DEFAULT_CONCURRENT_AGENTS;

    if (!Number.isFinite(configured)) {
      return DEFAULT_CONCURRENT_AGENTS;
    }

    return Math.max(
      MIN_CONCURRENT_AGENTS,
      Math.min(MAX_CONCURRENT_AGENTS, configured),
    );
  }

  minFreeMemoryGb(): number {
    const value = this.workspace.getConfiguration<number>(
      'ptah',
      'agentOrchestration.minFreeMemoryGb',
      3,
    );
    return typeof value === 'number' && Number.isFinite(value)
      ? Math.max(0, Math.min(100, value))
      : 3;
  }

  spawnQueueTimeoutMs(): number {
    const value = this.workspace.getConfiguration<number>(
      'ptah',
      'agentOrchestration.spawnQueueTimeoutMs',
      300_000,
    );
    return typeof value === 'number' && Number.isFinite(value)
      ? Math.max(60_000, Math.min(600_000, value))
      : 300_000;
  }

  freeMemory(): number {
    const fake = process.env['PTAH_VERIFY_FAKE_FREE_GB'];
    if (fake !== undefined) {
      const gb = Number(fake);
      if (Number.isFinite(gb) && gb >= 0) return gb * 1024 ** 3;
      this.logger.warn(
        '[AgentSpawnEnvironment] Invalid PTAH_VERIFY_FAKE_FREE_GB',
      );
    }
    return freemem();
  }

  async preferredCli(): Promise<CliType | null> {
    const systemCliTypes = new Set<string>(SYSTEM_CLI_TYPES);
    const disabledClis = new Set(
      this.workspace.getConfiguration<string[]>(
        'ptah',
        'agentOrchestration.disabledClis',
        [],
      ) ?? [],
    );
    const preferredOrder =
      this.workspace.getConfiguration<string[]>(
        'ptah',
        'agentOrchestration.preferredAgentOrder',
        [],
      ) ?? [];
    this.logger.debug(
      '[AgentProcessManager] getPreferredCli: preferred order',
      {
        order:
          preferredOrder.length > 0
            ? preferredOrder.join(', ')
            : 'none (auto-detect)',
        disabled: disabledClis.size > 0 ? [...disabledClis].join(', ') : 'none',
      },
    );
    for (const entry of preferredOrder) {
      if (!systemCliTypes.has(entry)) {
        continue;
      }
      if (disabledClis.has(entry)) {
        continue;
      }

      const adapter = this.cliDetection.getAdapter(entry as CliType);
      if (adapter) {
        const detection = await this.cliDetection.getDetection(
          entry as CliType,
        );
        if (detection?.installed) {
          this.logger.info(
            '[AgentProcessManager] getPreferredCli: using preferred CLI',
            { cli: entry },
          );
          return entry as CliType;
        }
        this.logger.warn(
          '[AgentProcessManager] getPreferredCli: preferred CLI not installed, trying next',
          { preferred: entry, installed: detection?.installed },
        );
      }
    }
    const installed = await this.cliDetection.getInstalledClis();
    const enabled = installed.filter((c) => !disabledClis.has(c.cli));
    this.logger.debug(
      '[AgentProcessManager] getPreferredCli: auto-detect installed CLIs',
      {
        count: enabled.length,
        clis: enabled.map((c) => `${c.cli}${c.installed ? ' ✓' : ' ✗'}`),
      },
    );

    if (enabled.length === 0) return null;

    return enabled[0].cli;
  }

  /**
   * The workspace root this call is scoped to: the calling MCP request's
   * workspace (declared in its URL, or inferred from its session) first, then
   * the platform provider's active folder. `undefined` when neither resolves.
   *
   * A throw from the resolver — a caller that declared a workspace this host
   * does not have open — propagates deliberately. Refusing by name is the
   * point; degrading to the provider root would answer for an unrelated
   * workspace, the exact defect TASK_2026_364 exists to close.
   */
  scopedWorkspaceRoot(): string | undefined {
    return (
      this.callerWorkspaceResolver?.resolveCallerWorkspaceRoot() ??
      this.workspace.getWorkspaceRoot() ??
      undefined
    );
  }

  workspaceRoot(): string {
    return this.scopedWorkspaceRoot() ?? require('os').homedir();
  }

  /**
   * Whether an agent's working directory falls under the caller's workspace
   * scope, compared with the shared normalized key (`normalizeWorkspaceRoot`),
   * so separator and case spellings of one directory land on one answer.
   *
   * An `undefined` scope (no caller context and no open folder) keeps the
   * pre-scoping behaviour: everything is visible. A record with no working
   * directory is also visible — it cannot be attributed to any workspace, and
   * hiding it recreates the invisible-live-agent hazard this scoping fixes.
   */
  isWithinScope(
    workingDirectory: string | undefined,
    scopeKey: string | undefined,
  ): boolean {
    if (scopeKey === undefined) return true;
    if (!workingDirectory) return true;
    const dirKey = normalizeWorkspaceRoot(workingDirectory);
    return dirKey === scopeKey || dirKey.startsWith(`${scopeKey}/`);
  }

  async validateWorkingDirectory(dir: string): Promise<void> {
    const workspaceRoot = this.workspaceRoot();
    if (!workspaceRoot || workspaceRoot.trim() === '') {
      throw new Error('Cannot spawn agent process: no workspace root is open.');
    }
    if (!dir || dir.trim() === '') {
      throw new Error('Working directory is required but was empty.');
    }
    let realDirectory: string;
    let realWorkspaceRoot: string;
    try {
      [realDirectory, realWorkspaceRoot] = await Promise.all([
        fsPromises.realpath(dir),
        fsPromises.realpath(workspaceRoot),
      ]);
    } catch (error: unknown) {
      if (AgentSpawnEnvironment.piCall) throw new PiLaneFolderError();
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Cannot resolve working directory scope: ${message}`);
    }
    const resolvedRoots = await Promise.allSettled(
      (this.trustedRoots?.roots() ?? []).map((root) =>
        fsPromises.realpath(root),
      ),
    );
    const realTrustedRoots = resolvedRoots.flatMap((result) => {
      if (result.status === 'fulfilled') return [result.value];
      this.logger.warn(
        '[AgentSpawnEnvironment] Skipping unresolved trusted root',
        {
          error:
            result.reason instanceof Error
              ? result.reason.message
              : String(result.reason),
        },
      );
      return [];
    });

    if (
      !isPathWithinRoots(realDirectory, [
        realWorkspaceRoot,
        ...realTrustedRoots,
      ])
    ) {
      throw new Error(
        `Working directory must be within workspace root. ` +
          `Got: ${dir}, Expected root: ${workspaceRoot}`,
      );
    }
  }

  /**
   * Resolve the actual MCP listener port.
   *
   * The status port is updated only after the server binds, so it reflects a
   * deterministic fallback port rather than the configured port that collided.
   */
  mcpPort(): number | undefined {
    try {
      const port = this.mcpServerStatus?.getPort() ?? null;
      if (port === null) {
        this.logger.info(
          '[AgentProcessManager] MCP server is not running, disabling for CLI agent',
        );
        return undefined;
      }

      this.logger.info('[AgentProcessManager] MCP enabled for CLI agent', {
        port,
      });
      return port;
      // degradation-audit: optional-capability - the in-process MCP server is
      // an optional enhancement for CLI agent spawns; a status lookup failure
      // means "treat MCP as unavailable for this run", which is the documented
      // undefined return, and the failure is still logged below.
    } catch (error: unknown) {
      this.sentryService.captureException(
        error instanceof Error ? error : new Error(String(error)),
        { errorSource: 'AgentProcessManager.resolveMcpPort' },
      );
      this.logger.info(
        '[AgentProcessManager] MCP port resolution failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      return undefined;
    }
  }

  /**
   * Bounded harness check for a rival CLI spawn.
   *
   * Swallows everything. `spawn` is wrapped in a lock and its caller surfaces
   * failures to the user as "the agent could not start"; a harness directory
   * that could not be written is not that, and must not be reported as that.
   */
  async runHarnessPreflight(cwd: string): Promise<void> {
    if (this.harnessPreflight === null) return;
    try {
      await this.harnessPreflight.ensure(cwd);
    } catch (error: unknown) {
      this.logger.warn(
        `[AgentProcessManager] Harness preflight failed (ignored): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
