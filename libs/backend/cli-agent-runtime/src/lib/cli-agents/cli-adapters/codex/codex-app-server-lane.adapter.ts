import { existsSync } from 'node:fs';
import {
  assertCodexApiExecutableSupported,
  buildCodexExecutionProfile,
  codexQuotaExhausted,
  isCodexSpawnRefusal,
  resolveCodexHome,
  CodexPreTurnConfigRejectedError,
  CodexUnsupportedMethodError,
  type ApprovalSink,
  type CodexAccountProbeResult,
  type CodexApiLaunchCredentialPort,
  type CodexAttachment,
  type CodexContext,
  type CodexExecutionProfile,
  type CodexExecutionProfileInput,
  type CodexMcpSecrets,
  type CodexModelInfo,
  type CodexOpenOptions,
  type CodexRuntimeEvent,
  type CodexSelection,
  type CodexThreadIdentity,
  type CodexTurnInput,
  type CodexTurnReceipt,
} from '@ptah-extension/codex-runtime';
import {
  CLI_REASONING_EFFORT_VALUES,
  type CliAdapterManifest,
  type CliDetectionResult,
  type CliOutputSegment,
  type CodexSandboxMode,
  type LaneReportedSession,
  type LaneTurnContent,
  type LaneTurnSettings,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  LaneTurnInputRefusal,
  LaneTurnSettingRefusal,
  type CliAdapter,
  type CliCommandOptions,
  type CliModelInfo,
  type ContinuationOutcome,
  type LaneTurnOptionsCatalog,
  type LaneTurnSettingsResult,
  type SdkHandle,
  type StoppedLaneCatalog,
} from '../cli-adapter.interface';
import { bestMessagingCapability } from '../cli-adapter.interface';
import { translateLaneSpawnPolicy } from '../../lane-spawn-policy';
import { MCP_ATTACHMENT_TIMEOUT_MS } from '../../mcp-attachment-probe.port';
import {
  buildTaskPrompt,
  createBufferedEmitter,
  fullPromptPreambles,
  PTAH_LANE_POLICY,
  renderRoleBlock,
  stripAnsiCodes,
} from '../cli-adapter.utils';
import { leadingLaneCommand } from '../lane-command-filter';
import {
  buildCodexLaneProfileSettings,
  CODEX_LANE_PTAH_AUTH_REFERENCE,
  type CodexLaneProfileInput,
} from './codex-lane-profile';
import { CODEX_RESUME_RESENDS_ROLE } from './codex-lane-config.builder';
import { CodexLaneEvents } from './codex-lane-events';
import { readCodexUserMcpServerNames } from './codex-user-mcp-servers';
import { withCodexLaneStartupTimeout } from './codex-app-server-lane-startup';
import {
  listCodexLaneSkills,
  readCodexLaneCatalog,
} from './codex-app-server-lane-catalog';
import {
  apiProviderSchema,
  handledRequirements,
  identitySchema,
} from './codex-app-server-lane-profile';
import {
  configRejectedNotice,
  essentialLaneSession,
  terminalModelAdvice,
  validatedEffort,
} from './codex-app-server-lane-rejection';
import {
  NativeCodexLaneBinaryProbe,
  type CodexLaneBinary,
  type CodexLaneBinaryProbe,
} from './codex-app-server-lane-binary';
import type { CodexLaneCredentialProbe } from './codex-app-server-lane-auth';
import {
  codexAdvertisedEfforts,
  codexLaneModels,
  codexUnsendableEfforts,
} from './codex-app-server-lane-models';
import { CodexLaneWriteDacPreflight } from './codex-lane-write-dac-preflight';

/** Safety bound for app-server builds that omit a trailing usage notification. */
export const CODEX_LANE_USAGE_DRAIN_MS = 2_000;
/** Fixed refusal of `applyTurnSettings` (M7); the runtime's detail goes to the log. */
export const CODEX_TURN_SETTINGS_REFUSED_TEXT =
  'Codex did not accept the turn settings.';

export class CodexLaneResumeIdentityError extends Error {
  constructor() {
    super(
      'This thread was created under a different Codex provider or legacy login. Start a new thread to continue.',
    );
    this.name = 'CodexLaneResumeIdentityError';
  }
}

export interface CodexApiCredentialSource {
  status(): Promise<'saved' | 'missing' | 'unreadable' | 'disabled'>;
  revision(): number | undefined;
  launch(
    expectedRevision: number,
  ): Promise<CodexApiLaunchCredentialPort | undefined>;
  isCurrent(cred: CodexApiLaunchCredentialPort): Promise<boolean>;
}

function apiFailure(error: unknown): Error {
  // Reconstruct even known errors so a cause, stack or custom field cannot leak.
  if (
    error instanceof CodexPreTurnConfigRejectedError ||
    (error instanceof Error && error.message === 'codexApiConfigRejected')
  )
    return new Error('codexApiConfigRejected');
  if (error instanceof Error && error.message === 'codexApiKeyUnavailable')
    return new Error('codexApiKeyUnavailable');
  return new Error('codexApiProviderUnsupported');
}

type LaneExecutionProfile = CodexExecutionProfile & {
  readonly admitChatDispatch?: (
    home: string,
    providerId: string,
  ) => Promise<boolean>;
};

/** Host composition owns the approval scope and selected App Server runtime. */
export interface CodexLaneRuntimeProvider {
  open(
    profile: LaneExecutionProfile,
    resume: CodexThreadIdentity | undefined,
    approvals: ApprovalSink,
    binaryPath: string,
    selection: CodexSelection | undefined,
    secrets: CodexMcpSecrets,
    options?: CodexOpenOptions,
  ): Promise<CodexContext>;
  /** A separate lane context for catalog reads; its owner closes it after listing. */
  openCatalog(
    binaryPath: string,
    home?: string,
    selection?: CodexSelection,
  ): Promise<CodexContext>;
  openFallback?(
    profile: LaneExecutionProfile,
    resume: CodexThreadIdentity | undefined,
    approvals: ApprovalSink,
    binaryPath: string,
    method: string,
    selection: CodexSelection | undefined,
    secrets: CodexMcpSecrets,
    options?: CodexOpenOptions,
  ): Promise<CodexContext>;
  /** Subscription lanes require a confirmed ChatGPT account. */
  probeAccount?(
    binaryPath: string,
    home: string,
    selection?: CodexSelection,
  ): Promise<CodexAccountProbeResult>;
}

/** Host resolves account, paths, budgets and trusted user MCP names. */
export interface CodexLaneProfileResolver {
  usageRefForHome?(home: string): Promise<string | undefined>;
  resolve(
    options: CliCommandOptions,
    variant: 'first-turn' | 'resume',
  ): Promise<{
    readonly lane: CodexLaneProfileInput;
    readonly paths: CodexExecutionProfileInput['paths'];
  }>;
}

/** Lookup is by CLI thread id; persistence precedes the named prompt. */
export interface CodexLaneIdentityStore {
  readByThreadId(threadId: string): Promise<CodexThreadIdentity | undefined>;
  persist(identity: CodexThreadIdentity): Promise<void>;
}

interface ActiveTurn {
  readonly receipt: CodexTurnReceipt;
  readonly mapper: CodexLaneEvents;
  readonly resolve: (exitCode: number) => void;
  readonly reject: (error: Error) => void;
}

interface LiveLaneWriter {
  isBusy(): boolean;
  close(): Promise<boolean>;
}

export class CodexLaneWriterConflictError extends Error {
  readonly code = 'CODEX_LANE_WRITER_ACTIVE';

  constructor() {
    super('Codex thread already has an active lane turn.');
    this.name = 'CodexLaneWriterConflictError';
  }
}

export class CodexLaneWriterCloseError extends Error {
  readonly code = 'CODEX_LANE_WRITER_CLOSE_FAILED';

  constructor(options?: ErrorOptions) {
    super('Codex thread writer could not be closed before resume.', options);
    this.name = 'CodexLaneWriterCloseError';
  }
}

const CODEX_SKILLS_UNAVAILABLE = 'Codex skills are unavailable.';
const CODEX_FIRST_TURN_SKILL_READINESS_MS = 5_000;
const CODEX_FIRST_TURN_SKILL_LOOKUP_TIMEOUT_MS = 1_500;
const CODEX_FIRST_TURN_SKILL_RETRY_DELAY_MS = 250;

const CODEX_LANE_COMMANDS: LaneTurnOptionsCatalog['commands'] = [
  {
    name: 'compact',
    group: 'command',
    description: 'Compact the conversation',
  },
];

function codexLaneCommands(
  skills: readonly string[],
): LaneTurnOptionsCatalog['commands'] {
  return [
    ...CODEX_LANE_COMMANDS,
    ...skills.map((name) => ({ name, group: 'skill' as const })),
  ];
}

/** Native lane consumer. The legacy SDK adapter remains a separate selectable adapter. */
export class CodexAppServerLaneAdapter implements CliAdapter {
  readonly name: 'codex' | 'codex-api';
  readonly displayName: string;
  readonly roleChannel = 'developer-instructions' as const;
  readonly supportsMcp = true;
  readonly builtinLaneCommands = CODEX_LANE_COMMANDS;

  static createWriterRegistry(): Map<string, LiveLaneWriter> {
    return new Map();
  }

  constructor(
    private readonly runtime: CodexLaneRuntimeProvider,
    private readonly profiles: CodexLaneProfileResolver,
    private readonly identities: CodexLaneIdentityStore,
    private readonly logger: Logger,
    private readonly binary: CodexLaneBinaryProbe = new NativeCodexLaneBinaryProbe(),
    private readonly credentials?: CodexLaneCredentialProbe,
    private readonly home: () => Promise<string | undefined> = async () =>
      undefined,
    private readonly writers: Map<
      string,
      LiveLaneWriter
    > = CodexAppServerLaneAdapter.createWriterRegistry(),
    private readonly writeDacPreflight: Pick<
      CodexLaneWriteDacPreflight,
      'check'
    > = new CodexLaneWriteDacPreflight(logger),
    private readonly providerId: 'openai-codex' | 'codex-api' = 'openai-codex',
    private readonly apiCredentials?: CodexApiCredentialSource,
  ) {
    this.name = providerId === 'codex-api' ? 'codex-api' : 'codex';
    this.displayName = providerId === 'codex-api' ? 'Codex (API)' : 'Codex CLI';
  }

  private async checkApiBinary(binary: CodexLaneBinary): Promise<void> {
    const { selected, bundledFallback } = binary.selection ?? {
      selected: binary,
    };
    if (selected.path !== binary.path)
      throw new Error('codexApiProviderUnsupported');
    await assertCodexApiExecutableSupported(selected, bundledFallback);
  }

  private async apiSaved(binary: CodexLaneBinary): Promise<boolean> {
    await this.checkApiBinary(binary);
    return (await this.apiCredentials?.status()) === 'saved';
  }

  private async apiLaunch(binary: CodexLaneBinary): Promise<{
    source: CodexApiCredentialSource;
    apiCredential: CodexApiLaunchCredentialPort;
  }> {
    await this.checkApiBinary(binary);
    const source = this.apiCredentials;
    try {
      const revision = source?.revision();
      if (source && revision !== undefined) {
        const apiCredential = await source.launch(revision);
        if (apiCredential?.revision === revision)
          return { source, apiCredential };
      }
    } catch {
      // Store failures can contain secrets. Report only the fixed refusal below.
    }
    throw new Error('codexApiKeyUnavailable');
  }

  capabilities(): CliAdapterManifest {
    return {
      messaging: {
        steer: { state: 'supported' },
        interrupt: { state: 'supported' },
        continuation: { state: 'supported' },
        resume: { state: 'supported' },
      },
      roleChannel: this.roleChannel,
      permissionModes: {
        plan: {
          state: 'supported',
          nativeMode: 'read-only',
          networkModes: ['deny'],
        },
        ask: {
          state: 'unsupported',
          reason:
            'Codex lanes force approvalPolicy never; no Ptah approval route exists.',
          networkModes: [],
        },
        'auto-edit': {
          state: 'supported',
          nativeMode: 'workspace-write',
          networkModes: ['allow', 'deny'],
        },
        yolo: {
          state: 'supported',
          nativeMode: 'danger-full-access',
          networkModes: ['allow'],
        },
      },
      networkModes: {
        allow: { state: 'supported' },
        deny: { state: 'supported' },
      },
      limitReader:
        this.providerId === 'codex-api'
          ? {
              state: 'no-reliable-source',
              reason: 'API key billing has no plan-limit windows.',
            }
          : { state: 'available', source: 'openai-codex' },
      mcp: { state: 'supported' },
      turnInput: {
        model: { state: 'supported', appliesAt: 'next-turn' },
        effort: { state: 'supported', appliesAt: 'next-turn' },
        // `turn/steer` carries the same input items as `turn/start` (A6).
        images: { state: 'supported', onSteer: true },
        files: { state: 'supported', delivery: 'reference' },
        commands: { state: 'supported' },
        skills: { state: 'supported' },
      },
      usage: { timing: 'live' },
      // D12: approvals stay with the manifest's `ask` reason; Codex lanes run approvalPolicy never.
      prompts: {
        approvals: {
          state: 'unsupported',
          reason:
            'Codex lanes force approvalPolicy never; no Ptah approval route exists.',
        },
        questions: {
          state: 'unsupported',
          reason: 'Codex lane questions do not reach Ptah.',
        },
      },
    };
  }

  async detect(): Promise<CliDetectionResult> {
    const messagingMode = bestMessagingCapability(this.capabilities());
    let stage: 'binary-resolution' | 'binary-gate' | 'key-status' =
      'binary-resolution';
    const apiFailure = (
      reason: typeof stage | 'needs-key' | 'key-unreadable' | 'key-disabled',
    ): CliDetectionResult => {
      this.logger.warn(
        '[CodexAppServerLaneAdapter] Codex API detection failed',
        { reason },
      );
      return {
        cli: this.name,
        installed: false,
        messagingMode,
        ...(reason === 'needs-key' ? { codexReason: reason } : {}),
      };
    };
    try {
      const binary = await this.binary.resolve();
      if (!binary) {
        if (this.providerId === 'codex-api') return apiFailure(stage);
        return { cli: this.name, installed: false, messagingMode };
      }
      if (this.providerId === 'codex-api') {
        stage = 'binary-gate';
        await this.checkApiBinary(binary);
        stage = 'key-status';
        const status = await this.apiCredentials?.status();
        if (status === 'missing') return apiFailure('needs-key');
        if (status === 'unreadable') return apiFailure('key-unreadable');
        if (status !== 'saved') return apiFailure('key-disabled');
      } else await this.checkCredentials(await this.home(), binary);
      return {
        cli: this.name,
        installed: true,
        path: binary.path,
        version: binary.version,
        codexSource: binary.source,
        codexReason: binary.reason,
        messagingMode,
      };
    } catch (error: unknown) {
      if (this.providerId === 'codex-api') return apiFailure(stage);
      if (error instanceof Error && error.message === 'Codex home is empty') {
        this.logger.warn('[CodexAppServerLaneAdapter] Codex home is empty');
        return { cli: this.name, installed: false, messagingMode };
      }
      this.logger.warn('[CodexAppServerLaneAdapter] Codex detection failed', {
        errorClass:
          error instanceof Error ? error.constructor.name : typeof error,
      });
      return { cli: this.name, installed: false, messagingMode };
    }
  }

  async ensureTokensFresh(): Promise<boolean> {
    if (this.providerId === 'codex-api') {
      try {
        const binary = await this.binary.resolve();
        return !!binary && (await this.apiSaved(binary));
      } catch {
        // degradation-audit: reported - a failed binary or key check is reported as unavailable, which fails closed.
        return false;
      }
    }
    return this.checkCredentials(await this.home());
  }

  private async checkCredentials(
    home: string | undefined,
    binary?: CodexLaneBinary,
  ): Promise<boolean> {
    let status: Awaited<ReturnType<CodexLaneCredentialProbe['check']>>;
    let refused = false;
    try {
      status = this.credentials
        ? await this.credentials.check(home)
        : await this.readAccountStatus(home, binary);
    } catch (error: unknown) {
      // degradation-audit: reported - the unreadable status is logged below.
      refused = isCodexSpawnRefusal(error);
      status = 'unreadable';
    }
    // A host gate refusal is no verdict on the credentials: say so, and do
    // not log them as unusable.
    if (refused) {
      this.logger.debug(
        '[CodexAppServerLaneAdapter] Credential check refused by the host spawn gate',
      );
      return false;
    }
    if (status === 'stale' || status === 'unreadable')
      this.logger.warn(
        '[CodexAppServerLaneAdapter] Codex credentials are not usable',
        { status },
      );
    return status === 'fresh';
  }

  private async readAccountStatus(
    home: string | undefined,
    selected?: CodexLaneBinary,
  ): Promise<'fresh' | 'missing' | 'unreadable'> {
    const accountHome = home ?? resolveCodexHome();
    if (!accountHome || !this.runtime.probeAccount) return 'unreadable';
    const binary = selected ?? (await this.binary.resolve());
    if (!binary) return 'unreadable';
    const result = await this.runtime.probeAccount(
      binary.path,
      accountHome,
      binary.selection,
    );
    if (result.status === 'signed-in')
      return result.account?.type === 'apiKey' ||
        result.account?.type === 'chatgpt'
        ? 'fresh'
        : 'unreadable';
    if (result.status === 'signed-out') return 'missing';
    // The host gate refused the probe: a grant, not an unreadable account.
    if (result.status === 'unavailable' && result.refusal) throw result.refusal;
    return 'unreadable';
  }

  async listModels(): Promise<CliModelInfo[]> {
    try {
      return (await this.stoppedLaneCatalog()).models;
    } catch {
      // degradation-audit: optional-capability - stoppedLaneCatalog already
      // logged the failure, and an empty list lets the caller use its default model.
      return [];
    }
  }

  /**
   * Models and effort levels from one live catalog read (no lane needed),
   * for the composer of a stopped lane. Efforts are only what the catalog
   * advertises; nothing static is added. A failed read is logged and
   * rethrown, so the coordinator reports an error instead of a false
   * empty list.
   */
  async stoppedLaneCatalog(
    workingDirectory?: string,
  ): Promise<StoppedLaneCatalog> {
    try {
      const binary = await this.binary.resolve();
      if (!binary) throw new Error('Codex executable is unavailable');
      if (this.providerId === 'codex-api' && !(await this.apiSaved(binary)))
        throw new Error('codexApiKeyUnavailable');
      const home = await this.home();
      const { models, skills } = await readCodexLaneCatalog(
        () => this.runtime.openCatalog(binary.path, home, binary.selection),
        this.logger,
        workingDirectory,
      );
      const efforts = codexAdvertisedEfforts(models);
      const unsendableEfforts = codexUnsendableEfforts(efforts);
      return {
        models: codexLaneModels(models),
        efforts,
        commands: codexLaneCommands(skills ?? []),
        ...(skills === undefined
          ? {
              commandsUnavailable: true,
              unavailableReason: CODEX_SKILLS_UNAVAILABLE,
            }
          : {}),
        ...(unsendableEfforts.length > 0 ? { unsendableEfforts } : {}),
      };
    } catch (error: unknown) {
      // degradation-audit: reported - logged here and rethrown to the caller.
      if (isCodexSpawnRefusal(error)) throw error;
      if (this.providerId === 'codex-api') throw apiFailure(error);
      this.logger.warn(
        '[CodexAppServerLaneAdapter] Codex model catalog failed',
        {
          errorClass:
            error instanceof Error ? error.constructor.name : typeof error,
        },
      );
      throw error;
    }
  }

  parseOutput(raw: string): string {
    return stripAnsiCodes(raw).replace(/\r(?!\n)/g, '');
  }

  private async assertAccountUsable(
    binaryPath: string,
    home: string,
    selection: CodexSelection | undefined,
  ): Promise<void> {
    if (!this.runtime.probeAccount)
      throw new Error('Codex lane account unavailable.');
    let result: CodexAccountProbeResult;
    try {
      result = await this.runtime.probeAccount(binaryPath, home, selection);
    } catch (error: unknown) {
      // degradation-audit: reported - never expose native probe errors to the lane.
      if (isCodexSpawnRefusal(error)) throw error;
      throw new Error('Codex lane account unavailable.');
    }
    // The host gate refused the probe process: a grant, not an account problem.
    if (result.status === 'unavailable' && result.refusal) throw result.refusal;
    if (result.status === 'signed-out')
      throw new Error(
        'Codex is not signed in. Sign in to Codex before starting a lane.',
      );
    if (result.status === 'signed-in' && result.account?.type === 'apiKey')
      throw new Error(
        'Codex lane account unavailable. Sign in to Codex with ChatGPT before starting a lane.',
      );
    if (result.status !== 'signed-in' || result.account?.type !== 'chatgpt')
      throw new Error('Codex lane account unavailable.');
    if (codexQuotaExhausted(result.quota))
      throw new Error(
        'Codex usage limit reached. Wait for the limit to reset before starting a lane.',
      );
  }

  async runSdk(options: CliCommandOptions): Promise<SdkHandle> {
    const lanePolicy = translateLaneSpawnPolicy(
      this.name,
      this.capabilities(),
      options,
    );
    const resolved = await this.profiles.resolve(
      options,
      options.resumeSessionId ? 'resume' : 'first-turn',
    );
    const { providerId, normalizedHome } = resolved.lane.identity;
    const isApi = this.providerId === 'codex-api';
    if (providerId !== this.providerId) {
      if (options.resumeSessionId) throw new CodexLaneResumeIdentityError();
      throw new Error(
        isApi
          ? 'codexApiProviderUnsupported'
          : 'Codex lane account unavailable. Sign in to Codex with ChatGPT before starting a lane.',
      );
    }
    const cwd = resolved.lane.config.workingDirectory;
    const userServers = isApi
      ? await readCodexUserMcpServerNames(cwd, {
          codexHome: normalizedHome,
          includePtah: true,
        })
      : await readCodexUserMcpServerNames(cwd, { codexHome: normalizedHome });
    const requestedEffort =
      options.reasoningEffort ?? resolved.lane.config.reasoningEffort;
    const reasoningEffort = validatedEffort(requestedEffort);
    const selectedModel =
      options.model || resolved.lane.identity.model || undefined;
    const policySandboxMode =
      lanePolicy.cli === 'codex' || lanePolicy.cli === 'codex-api'
        ? lanePolicy.sandboxMode
        : undefined;
    const codexSandboxMode: CodexSandboxMode | undefined =
      policySandboxMode === 'workspace-write'
        ? (lanePolicy.cli === 'codex' || lanePolicy.cli === 'codex-api') &&
          lanePolicy.networkAccess === false
          ? 'workspace-write-no-network'
          : options.network === 'allow' ||
              resolved.lane.codexSandboxMode === 'workspace-write-network' ||
              resolved.lane.codexSandboxMode === 'danger-full-access'
            ? 'workspace-write-network'
            : 'workspace-write-no-network'
        : policySandboxMode;
    if (
      options.network === 'allow' &&
      (codexSandboxMode === 'read-only' ||
        codexSandboxMode === 'workspace-write-no-network' ||
        (!codexSandboxMode &&
          (resolved.lane.codexSandboxMode === 'read-only' ||
            resolved.lane.codexSandboxMode === 'workspace-write-no-network')))
    ) {
      throw new Error(
        'The configured Codex sandbox cannot provide network access.',
      );
    }
    const userMcpServerNames = [
      ...resolved.lane.config.userMcpServerNames,
      ...userServers.names,
    ];
    const projected = buildCodexLaneProfileSettings({
      ...resolved.lane,
      ...(codexSandboxMode ? { codexSandboxMode } : {}),
      permissionLevel: options.permission ?? resolved.lane.permissionLevel,
      mcpToken: options.mcpToken,
      identity: {
        ...resolved.lane.identity,
        ...(selectedModel === undefined ? {} : { model: selectedModel }),
      },
      config: {
        ...resolved.lane.config,
        userMcpServerNames,
        reasoningEffort,
        workingDirectory: resolved.lane.config.workingDirectory,
        mcpWorkspaceRoot: options.workingDirectory,
        mcpPort: options.mcpPort,
        agentId: options.agentId,
        developerInstructions: [
          options.role ? renderRoleBlock(options.role, this.name) : undefined,
          PTAH_LANE_POLICY,
        ]
          .filter((part): part is string => part !== undefined)
          .join('\n\n'),
      },
    });
    projected.assertAllRequirementsHandled(handledRequirements);
    const mcpSecrets: CodexMcpSecrets = options.mcpToken
      ? new Map([[CODEX_LANE_PTAH_AUTH_REFERENCE, options.mcpToken]])
      : new Map();
    let profile = buildCodexExecutionProfile({
      session: projected.settings,
      paths: resolved.paths,
    });
    if (profile.consumer !== 'lane')
      throw new Error('Codex lane profile selected another consumer');
    const resume = await this.resumeIdentity(options.resumeSessionId, profile);
    // An HTTP override cannot prove that inherited stdio env_vars were removed.
    if (
      isApi &&
      (userServers.warnings.length || userMcpServerNames.includes('ptah'))
    )
      throw new Error('codexApiConfigRejected');
    // `options.binaryPath` comes from a cached detection, so a Codex update can
    // make it old. The selection below is made and checked for this launch.
    const binary = await this.binary.resolve();
    if (!binary) throw new Error('Codex executable is unavailable');
    if (options.binaryPath && options.binaryPath !== binary.path)
      this.logger.info(
        '[CodexAppServerLaneAdapter] Codex changed after its detection',
        { detectedVersion: options.cliVersion, version: binary.version },
      );
    if (!isApi)
      await this.assertAccountUsable(
        binary.path,
        normalizedHome,
        binary.selection,
      );
    const codexUsageRef = isApi
      ? undefined
      : await this.profiles.usageRefForHome?.(normalizedHome);
    if (userServers.warnings.length > 0)
      this.logger.warn(
        '[CodexAppServerLaneAdapter] Some user MCP servers could not be classified',
        { warningCount: userServers.warnings.length },
      );
    const launch = isApi ? await this.apiLaunch(binary) : undefined;
    // `beforeSpawn` runs the launch check right before the App Server process
    // spawns, after the runtime's own awaits (executable selection, admission).
    // It is not limited to the first turn: a later open of a lane that already
    // launched (a fallback open) spawns a process too, and a grant refuses it.
    const openOptions: [CodexOpenOptions] = [
      {
        ...(launch ? { apiCredential: launch.apiCredential } : {}),
        beforeSpawn: () => checkSpawn(),
      },
    ];
    // The WRITE_DAC probe runs in parallel with the runtime startup. openContext
    // waits for its outcome before it persists an identity or starts a turn.
    // The rejection is captured as a value, so an early startup failure cannot
    // leave it unhandled.
    const writeDacDenial = this.writeDacPreflight
      .check(resolved.lane.config.workingDirectory, profile.sandboxPolicy.mode)
      .then(
        (): Error | undefined => undefined,
        (error: unknown) =>
          error instanceof Error
            ? error
            : new Error('Codex WRITE_DAC check failed'),
      );
    const output = createBufferedEmitter<string>();
    const segments = createBufferedEmitter<CliOutputSegment>();
    const sessionResolved = createBufferedEmitter<string>();
    const abort = new AbortController();
    let eventAbort = new AbortController();
    let context: CodexContext | undefined;
    const closePromises = new WeakMap<CodexContext, Promise<void>>();
    let active: ActiveTurn | undefined;
    // A raw skill lookup or turn start reserves the idle lane.
    let starting = false;
    let compacting = false;
    let initialTurnPending = false;
    let closed = false;
    let closePromise: Promise<boolean> | undefined;
    let registeredThreadId: string | undefined;
    let reservation: LiveLaneWriter | undefined;
    let sessionId = resume?.threadId;
    let hasTurnHistory = resume !== undefined;
    // The turn the host asked Codex to interrupt; its `interrupted` terminal resolves 0.
    let interruptedTurnId: string | undefined;
    let roleDelivery: 'developer-instructions' | 'task-prompt' =
      'developer-instructions';
    const pending: CodexRuntimeEvent[] = [];
    const emit = (segment: CliOutputSegment): void => {
      segments.emit(segment);
      if (segment.content) output.emit(this.parseOutput(segment.content));
    };
    const approvals: ApprovalSink = {
      request: async (request) => {
        const name =
          request.toolName &&
          /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(request.toolName)
            ? ` ${request.toolName}`
            : '';
        emit({
          type: 'info',
          content: `Codex approval declined: ${request.kind}${name}\n`,
        });
        return 'decline';
      },
    };
    for (const warning of projected.warnings) {
      this.logger.warn('[CodexAppServerLaneAdapter] Lane config warning', {
        warning,
      });
      emit({ type: 'info', content: warning });
    }
    if (requestedEffort !== undefined && reasoningEffort === undefined) {
      const warning =
        'Ignored invalid Codex reasoning effort; expected low, medium, high or xhigh.';
      this.logger.warn('[CodexAppServerLaneAdapter] Lane config warning', {
        warning,
      });
      emit({ type: 'info', content: warning });
    }
    const configRejection = createBufferedEmitter<void>();
    const closeContext = (opened: CodexContext): Promise<void> => {
      let closing = closePromises.get(opened);
      if (!closing) {
        closing = Promise.resolve()
          .then(() => opened.close())
          .catch((error: unknown) => {
            closePromises.delete(opened);
            throw error;
          });
        closePromises.set(opened, closing);
      }
      return closing;
    };
    let usageDrainTimer: ReturnType<typeof setTimeout> | undefined;
    const close = (): Promise<boolean> => {
      if (closePromise) return closePromise;
      closed = true;
      clearTimeout(usageDrainTimer);
      abort.abort();
      eventAbort.abort();
      active?.resolve(1);
      active = undefined;
      const attempt = (async (): Promise<boolean> => {
        try {
          if (context) await closeContext(context);
          if (
            registeredThreadId &&
            this.writers.get(registeredThreadId) === writer
          )
            this.writers.delete(registeredThreadId);
          return true;
        } catch (error: unknown) {
          this.logger.error(
            '[CodexAppServerLaneAdapter] Context close failed',
            isApi
              ? apiFailure(error)
              : error instanceof Error
                ? error
                : new Error(String(error)),
          );
          emit({ type: 'error', content: 'Codex lane context close failed.' });
          return false;
        }
      })();
      closePromise = attempt.then((released) => {
        if (!released) closePromise = undefined;
        return released;
      });
      return closePromise;
    };
    const writer: LiveLaneWriter = {
      isBusy: () =>
        initialTurnPending || starting || compacting || active !== undefined,
      close,
    };
    abort.signal.addEventListener(
      'abort',
      () => {
        if (!closed) void close();
      },
      { once: true },
    );
    // A manager stop before the handle exists can only reach the lane here.
    const startupSignal = options.startupSignal;
    if (startupSignal?.aborted) abort.abort();
    else
      startupSignal?.addEventListener('abort', () => abort.abort(), {
        once: true,
      });
    const releaseReservation = () => {
      if (resume && this.writers.get(resume.threadId) === reservation)
        this.writers.delete(resume.threadId);
    };
    let generation: number;
    const requireLiveAccount = async <T>(
      source: CodexContext,
      dispatch: (identity: CodexThreadIdentity) => T,
    ): Promise<T> => {
      const expected = providerId === 'codex-api' ? 'api-key' : 'subscription';
      let mode: 'api-key' | 'subscription' | 'unknown' | undefined;
      try {
        mode = await source.readBillingMode?.();
      } catch {
        // degradation-audit: reported - reject with a fixed message below.
        mode = 'unknown';
      }
      const current = source.identity;
      if (
        mode !== expected ||
        source !== context ||
        closed ||
        abort.signal.aborted ||
        current.apiTransport !== (isApi ? 'env-key' : undefined) ||
        current.providerId !== providerId ||
        current.normalizedHome !== profile.normalizedHome ||
        current.processGeneration !== generation
      ) {
        await close();
        throw new Error(
          isApi ? 'codexApiKeyUnavailable' : 'Codex lane account unavailable.',
        );
      }
      if (!isApi) return dispatch(current);
      try {
        return await dispatch(current);
      } catch (error) {
        // A launch refusal keeps its own error for every provider.
        if (isLaunchRefusal(error)) throw error;
        if (
          error instanceof CodexUnsupportedMethodError &&
          error.method === 'turn/start'
        )
          throw error;
        throw apiFailure(error);
      }
    };
    /** The launch refusal, kept as it is through the failure paths below. */
    let launchRefusal: unknown;
    /** Set once the first turn started; later turns are not a launch. */
    let launched = false;
    /**
     * The spawn check: the host launch check, run right before each App Server
     * process of this lane spawns, also after the first turn (a respawn).
     * `checkLaunch` below is the same check, but only up to the first turn.
     */
    const checkSpawn = (): void => {
      try {
        options.checkLaunch?.();
      } catch (error: unknown) {
        launchRefusal = error;
        throw error;
      }
    };
    /**
     * The launch check. It runs before each runtime open up to the first turn,
     * including the fallback open of that turn, and right before the first
     * turn is dispatched. A later turn is not a launch.
     */
    const checkLaunch = (): void => {
      if (launched) return;
      checkSpawn();
    };
    // The host gate runs before the spawner that calls `beforeSpawn`, so its
    // refusal never passes through `checkSpawn`; it is a refusal all the same.
    const isLaunchRefusal = (error: unknown): boolean =>
      (launchRefusal !== undefined && error === launchRefusal) ||
      isCodexSpawnRefusal(error);
    const openContext = async (
      identity: CodexThreadIdentity | undefined,
      fallbackMethod?: string,
    ): Promise<CodexContext> => {
      if (launch) {
        if (!apiProviderSchema.safeParse(profile.apiProvider).success)
          throw new Error('codexApiConfigRejected');
        const home = profile.normalizedHome;
        profile = Object.freeze({
          ...profile,
          admitChatDispatch: async (
            requestedHome: string,
            provider: string,
          ) => {
            if (requestedHome !== home || provider !== 'codex-api')
              return false;
            try {
              return await launch.source.isCurrent(launch.apiCredential);
            } catch {
              // degradation-audit: reported - a failed currency check is reported as revoked, which fails closed.
              return false;
            }
          },
        });
      }
      // No await between this check and the runtime open below. A refusal
      // takes the failure path of the first open. The runtime open awaits
      // (executable selection, admission) after this check, so it calls
      // `beforeSpawn` right before the process spawns, and the check before
      // the first dispatch covers the rest.
      // A refusal of an earlier open is not the cause of this open's error.
      launchRefusal = undefined;
      checkLaunch();
      const opening =
        fallbackMethod && this.runtime.openFallback
          ? this.runtime.openFallback(
              profile,
              identity,
              approvals,
              binary.path,
              fallbackMethod,
              binary.selection,
              mcpSecrets,
              ...openOptions,
            )
          : this.runtime.open(
              profile,
              identity,
              approvals,
              binary.path,
              binary.selection,
              mcpSecrets,
              ...openOptions,
            );
      void opening.then(
        (late): void => {
          if (abort.signal.aborted) {
            void closeContext(late).catch(() => {
              this.logger.error(
                '[CodexAppServerLaneAdapter] Late context close failed',
                new Error('Codex lane late context close failed'),
              );
            });
          }
        },
        () => undefined,
      );
      try {
        context = await withCodexLaneStartupTimeout(opening, abort);
      } catch (error: unknown) {
        // The runtime reports a refusal at the spawn as its own open error.
        // The lane keeps the refusal, with its own message, for every provider.
        throw launchRefusal !== undefined ? launchRefusal : error;
      }
      if (abort.signal.aborted) {
        await closeContext(context);
        throw new Error('Codex lane aborted during startup');
      }
      const denial = await writeDacDenial;
      if (denial !== undefined) {
        const denied = context;
        context = undefined;
        await closeContext(denied);
        throw denial;
      }
      const openedIdentity = identitySchema.safeParse(context.identity);
      if (
        !openedIdentity.success ||
        openedIdentity.data.contextId !== profile.contextId ||
        openedIdentity.data.normalizedHome !== profile.normalizedHome ||
        openedIdentity.data.workspaceId !== profile.workspaceId ||
        openedIdentity.data.providerId !== profile.providerId ||
        openedIdentity.data.profileFingerprint !== profile.profileFingerprint ||
        (identity && openedIdentity.data.threadId !== identity.threadId)
      )
        throw new CodexLaneResumeIdentityError();
      generation = openedIdentity.data.processGeneration;
      await requireLiveAccount(context, (current) =>
        this.identities.persist(current),
      );
      sessionId = context.identity.threadId;
      const prior = this.writers.get(sessionId);
      if (prior && prior !== reservation && prior !== writer)
        throw new CodexLaneWriterConflictError();
      if (
        registeredThreadId &&
        registeredThreadId !== sessionId &&
        this.writers.get(registeredThreadId) === writer
      )
        this.writers.delete(registeredThreadId);
      registeredThreadId = sessionId;
      initialTurnPending = true;
      this.writers.set(sessionId, writer);
      if (closed || abort.signal.aborted) {
        if (this.writers.get(sessionId) === writer)
          this.writers.delete(sessionId);
        throw new Error('Codex lane aborted during startup');
      }
      if (
        options.accountBinding !== undefined ||
        options.accountBindingId !== undefined
      ) {
        if (
          !options.accountBinding ||
          !options.accountBindingId ||
          !options.onAccountBinding
        )
          throw new Error('Codex lane account binding is incomplete');
        await options.onAccountBinding(
          {
            accountBinding: options.accountBinding,
            accountBindingId: options.accountBindingId,
          },
          sessionId,
        );
      }
      sessionResolved.emit(sessionId);
      return context;
    };
    const retryConfig = async (
      error: CodexPreTurnConfigRejectedError,
    ): Promise<CodexContext> => {
      const session = essentialLaneSession(
        projected.settings,
        error.rejectedKey,
      );
      const notice = configRejectedNotice(
        projected.settings,
        error.rejectedKey,
      );
      emit({ type: 'info', content: notice });
      configRejection.emit(undefined);
      this.logger.warn(
        '[CodexAppServerLaneAdapter] Codex rejected lane config; retrying essential settings',
        {
          method: isApi ? 'codexApiConfigRejected' : error.method,
        },
      );
      const previous = context;
      context = undefined;
      eventAbort.abort();
      if (previous) await closeContext(previous);
      eventAbort = new AbortController();
      pending.length = 0;
      profile = buildCodexExecutionProfile({
        session,
        paths: resolved.paths,
      });
      return openContext(previous?.identity ?? resume);
    };
    if (resume) {
      const previous = this.writers.get(resume.threadId);
      if (previous?.isBusy()) {
        emit({
          type: 'error',
          content: 'Codex thread already has an active lane turn.',
        });
        throw new CodexLaneWriterConflictError();
      }
      reservation = { isBusy: () => true, close: async () => false };
      this.writers.set(resume.threadId, reservation);
      if (previous) {
        const released = await previous.close();
        if (!released) {
          this.writers.set(resume.threadId, previous);
          const error = new CodexLaneWriterCloseError();
          emit({ type: 'error', content: error.message });
          throw error;
        }
      }
    }
    try {
      await openContext(resume);
    } catch (error: unknown) {
      if (error instanceof CodexPreTurnConfigRejectedError) {
        try {
          await retryConfig(error);
        } catch (retryError: unknown) {
          const refused = isLaunchRefusal(retryError);
          if (!refused)
            emit({
              type: 'error',
              content: 'Codex rejected the essential lane configuration.',
            });
          await close();
          if (resume && this.writers.get(resume.threadId) === reservation)
            this.writers.delete(resume.threadId);
          if (refused) throw retryError;
          // Drop the rejected key and any nested diagnostics from the retry.
          if (isApi) throw apiFailure(error);
          throw new Error('Codex rejected the essential lane configuration.', {
            cause: retryError,
          });
        }
      } else {
        await close();
        if (resume && this.writers.get(resume.threadId) === reservation)
          this.writers.delete(resume.threadId);
        if (
          isApi &&
          !isLaunchRefusal(error) &&
          !(error instanceof CodexLaneResumeIdentityError)
        )
          throw apiFailure(error);
        throw error;
      }
    }
    if (!context) throw new Error('Codex lane context did not open');
    // Codex opens the thread before its MCP catalog is necessarily available.
    // Starting the task at that point makes a compliant lane see no Ptah tools
    // and use native search for the entire first turn. A successful tools/list
    // response is the earliest point at which the catalog can be used.
    try {
      if (
        profile.mcpServers.some(({ name }) => name === 'ptah') &&
        options.agentId &&
        options.mcpPort &&
        options.attachmentProbe?.waitForCatalog
      ) {
        const catalog = await options.attachmentProbe.waitForCatalog(
          options.agentId,
          options.mcpPort,
          MCP_ATTACHMENT_TIMEOUT_MS,
          abort.signal,
        );
        if (!catalog && !abort.signal.aborted) {
          emit({
            type: 'info',
            content:
              'Ptah MCP tool catalog was not ready before the first Codex turn.',
          });
        }
      }
      if (abort.signal.aborted || closed)
        throw new Error('Codex lane aborted before its first turn');
    } catch (error) {
      await close();
      releaseReservation();
      throw error;
    }
    let opened: CodexContext = context;
    let catalogSnapshot:
      { context: CodexContext; models: CliModelInfo[] } | undefined;
    const readModelCatalog = async (
      source: CodexContext,
    ): Promise<{
      catalog: readonly CodexModelInfo[];
      models: CliModelInfo[];
    }> => {
      const catalog = await source.listModels();
      const models = codexLaneModels(catalog);
      if (context === source) catalogSnapshot = { context: source, models };
      return { catalog, models };
    };
    const reportedSession = (): LaneReportedSession => {
      const { model, effort } = context?.reportedSettings?.() ?? {
        model: null,
        effort: null,
      };
      const efforts =
        catalogSnapshot && catalogSnapshot.context === context
          ? catalogSnapshot.models.find((entry) => entry.id === model)?.efforts
          : undefined;
      return { model, effort, efforts: efforts ?? { provenance: 'unknown' } };
    };
    let fallbackUsed = false;
    /** Set when a grant refused the reopen after a failed turn start; the next turn reopens. */
    let pendingReopen:
      { identity: CodexThreadIdentity | undefined; method: string } | undefined;
    const processEvent = (event: CodexRuntimeEvent): void => {
      if (
        event.type === 'approvalRequested' ||
        event.type === 'approvalSettled'
      )
        return;
      if (!active) {
        if (!compacting) pending.push(event);
        return;
      }
      const modelMessage =
        event.type === 'terminal' && event.status === 'failed' && event.error
          ? terminalModelAdvice(
              `${event.error.code}: ${event.error.message}`,
              {
                ...options,
                model: selectedModel,
                modelSource: options.modelSource,
              },
              providerId,
            )
          : undefined;
      const modelError = modelMessage ? new Error(modelMessage) : undefined;
      if (modelError) {
        emit({ type: 'error', content: modelError.message });
        const turn = active;
        active = undefined;
        turn.reject(modelError);
        void close();
        return;
      }
      const mapped = active.mapper.map(event);
      for (const segment of mapped.segments) emit(segment);
      if (mapped.awaitingUsage) {
        const turn = active;
        clearTimeout(usageDrainTimer);
        // The app server has no separate per-turn usage-flush event. Give its
        // trailing notification a bounded transport drain before failing closed.
        usageDrainTimer = setTimeout(() => {
          if (active !== turn) return;
          const telemetry = turn.mapper.finishPendingUsage();
          if (telemetry) emit(telemetry);
          active = undefined;
          turn.resolve(0);
        }, CODEX_LANE_USAGE_DRAIN_MS);
        usageDrainTimer.unref();
        return;
      }
      if (mapped.terminal) {
        clearTimeout(usageDrainTimer);
        const turn = active;
        active = undefined;
        const interrupted =
          mapped.terminal === 'interrupted' &&
          interruptedTurnId === turn.receipt.turnId;
        interruptedTurnId = undefined;
        // A host interrupt keeps the thread: the next message continues it.
        turn.resolve(mapped.terminal === 'completed' || interrupted ? 0 : 1);
        if (mapped.terminal !== 'completed' && !interrupted) void close();
      }
    };
    const pump = async (
      source: CodexContext,
      signal: AbortSignal,
    ): Promise<void> => {
      try {
        for await (const event of source.events(signal)) {
          if (closed || source !== context) return;
          processEvent(event);
        }
        if (!closed && source === context)
          throw new Error('Codex lane event stream ended');
      } catch (error: unknown) {
        // degradation-audit: optional-capability - a closed or replaced context's stream error is moot; the live context reports its own
        if (closed || source !== context) return;
        emit({ type: 'error', content: 'Codex lane event stream failed.' });
        active?.reject(
          isApi
            ? apiFailure(error)
            : error instanceof Error
              ? error
              : new Error('Codex event stream failed'),
        );
        active = undefined;
        await close();
      }
    };
    void pump(opened, eventAbort.signal);
    const nextTurnWarnings: string[] = [];
    /**
     * Opens the thread again when a grant refused the reopen of an earlier
     * turn. Every operation that needs the live context calls it first, with
     * the same check as any open; a refusal keeps the pending reopen. Callers
     * await it only while a reopen is pending, so the normal path adds no
     * async hop before `turn/start`.
     */
    let reopening: Promise<void> | undefined;
    const ensureOpen = (): Promise<void> => {
      if (!pendingReopen) return Promise.resolve();
      const again = pendingReopen;
      return (reopening ??= (async () => {
        opened = await openContext(again.identity, again.method);
        pendingReopen = undefined;
        void pump(opened, eventAbort.signal);
      })().finally(() => {
        reopening = undefined;
      }));
    };
    const runTurn = (
      text: string,
      onStarted?: () => void,
      attachments?: readonly CodexAttachment[],
      skill?: CodexTurnInput['skill'],
    ): Promise<number> => {
      if (closed) return Promise.reject(new Error('Codex lane is closed'));
      if (active || starting)
        return Promise.reject(new Error('Codex lane turn is already active'));
      starting = true;
      // The warnings leave the queue only once the turn has started: a turn
      // that a grant refuses keeps them for the next try.
      const injected = nextTurnWarnings.length;
      if (injected > 0) text = `${nextTurnWarnings.join('\n\n')}\n\n${text}`;
      return new Promise<number>((resolve, reject) => {
        const start = async (): Promise<void> => {
          try {
            // The account read awaits, so the check runs in the dispatch
            // itself and again after queued runtime admission. It covers a later
            // turn on a live context: a grant that began during the read
            // refuses the turn.
            const startTurn = () =>
              requireLiveAccount(opened, () => {
                checkSpawn();
                return opened.startTurn({
                  text,
                  signal: abort.signal,
                  beforeSubmit: checkSpawn,
                  ...(attachments && { attachments }),
                  ...(skill && { skill }),
                });
              });
            let receipt: CodexTurnReceipt;
            if (pendingReopen) await ensureOpen();
            try {
              receipt = await withCodexLaneStartupTimeout(startTurn(), abort);
            } catch (error: unknown) {
              if (
                !(error instanceof CodexUnsupportedMethodError) ||
                fallbackUsed ||
                !this.runtime.openFallback ||
                error.source !== 'installed' ||
                binary.source !== 'installed'
              )
                throw error;
              // Check before the live context is closed: a refusal then leaves
              // the lane on its live context, ready for a later turn.
              checkSpawn();
              fallbackUsed = true;
              const previous = opened;
              context = undefined;
              eventAbort.abort();
              await closeContext(previous);
              eventAbort = new AbortController();
              pending.length = 0;
              const reopenIdentity = hasTurnHistory
                ? previous.identity
                : undefined;
              try {
                opened = await openContext(reopenIdentity, error.method);
              } catch (reopenError: unknown) {
                // The live context is gone. A grant refusal keeps the lane:
                // the next turn opens the thread again.
                if (launched && isLaunchRefusal(reopenError))
                  pendingReopen = {
                    identity: reopenIdentity,
                    method: error.method,
                  };
                throw reopenError;
              }
              void pump(opened, eventAbort.signal);
              receipt = await withCodexLaneStartupTimeout(startTurn(), abort);
            }
            hasTurnHistory = true;
            launched = true;
            if (injected > 0) {
              nextTurnWarnings.splice(0, injected);
              this.logger.debug(
                '[CodexAppServerLaneAdapter] Budget warning injected',
                { warningId: 'agent-budget-warning' },
              );
            }
            // Cleared in the same synchronous step that registers the turn.
            starting = false;
            if (closed) {
              resolve(1);
              return;
            }
            active = {
              receipt,
              mapper: new CodexLaneEvents({
                contextId: opened.identity.contextId,
                processGeneration: opened.identity.processGeneration,
                threadId: receipt.threadId,
                turnId: receipt.turnId,
              }),
              resolve,
              reject,
            };
            onStarted?.();
            for (const event of pending.splice(0)) processEvent(event);
          } catch (error: unknown) {
            starting = false;
            // A launch refusal keeps its own message and error.
            const refused = isLaunchRefusal(error);
            // A later turn that a grant refused is held, not failed: the lane
            // stays live and the caller keeps the message for after the grant.
            if (!(refused && launched)) {
              emit({
                type: 'error',
                content:
                  refused && error instanceof Error
                    ? error.message
                    : 'Codex lane turn failed to start.',
              });
              await close();
            }
            reject(
              refused
                ? error
                : isApi
                  ? apiFailure(error)
                  : error instanceof Error
                    ? error
                    : new Error('Codex lane turn failed'),
            );
          }
        };
        void start();
      });
    };
    const isCompactCommand = (message: string): boolean =>
      leadingLaneCommand(message)?.toLowerCase() === 'compact';
    const resolveRawSkill = async (
      message: string,
      retryMissing = false,
    ): Promise<CodexTurnInput['skill']> => {
      // A leading absolute path such as /tmp has the same token shape as a
      // slash skill. Give a real skill precedence, then send a path as text.
      const leadingToken = leadingLaneCommand(message);
      const existingAbsolutePath =
        leadingToken !== undefined && existsSync(`/${leadingToken}`);
      const deadline = retryMissing
        ? Date.now() + CODEX_FIRST_TURN_SKILL_READINESS_MS
        : undefined;
      const lookup = async (): Promise<CodexTurnInput['skill']> => {
        // Before the try: a grant refusal keeps its own text.
        if (pendingReopen) await ensureOpen();
        try {
          return await opened.resolveSkillCommand?.(message, {
            forceReload: true,
            ...(deadline !== undefined
              ? {
                  timeoutMs: Math.max(
                    1,
                    Math.min(
                      CODEX_FIRST_TURN_SKILL_LOOKUP_TIMEOUT_MS,
                      deadline - Date.now(),
                    ),
                  ),
                }
              : {}),
          });
        } catch (error) {
          throw new LaneTurnInputRefusal(CODEX_SKILLS_UNAVAILABLE, {
            cause: isApi ? apiFailure(error) : error,
          });
        }
      };
      let skill: CodexTurnInput['skill'];
      let lastLookupError: LaneTurnInputRefusal | undefined;
      do {
        try {
          skill = await lookup();
          lastLookupError = undefined;
        } catch (error) {
          if (!retryMissing) {
            if (existingAbsolutePath) return undefined;
            throw error;
          }
          lastLookupError =
            error instanceof LaneTurnInputRefusal
              ? error
              : new LaneTurnInputRefusal(CODEX_SKILLS_UNAVAILABLE, {
                  cause: error,
                });
        }
        // A fresh lane gives a skill the readiness window even when the token
        // also names an existing path; the path is sent as text only after it.
        if (skill || deadline === undefined) break;
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        await new Promise<void>((resolve) =>
          setTimeout(
            resolve,
            Math.min(CODEX_FIRST_TURN_SKILL_RETRY_DELAY_MS, remaining),
          ),
        );
      } while (deadline !== undefined && Date.now() < deadline);
      if (skill) return skill;
      if (existingAbsolutePath) return undefined;
      if (lastLookupError) throw lastLookupError;
      throw new LaneTurnInputRefusal(
        'This Codex skill is no longer available or enabled.',
      );
    };
    const runCompact = async (): Promise<number> => {
      compacting = true;
      try {
        if (pendingReopen) await ensureOpen();
        // Every compact runs the check after the account read, the first one
        // and each later one.
        await requireLiveAccount(opened, () => {
          checkSpawn();
          return opened.compact();
        });
        launched = true;
        return 0;
      } catch (error: unknown) {
        // A refused first compact closes the context like a refused turn.
        // A refused reopen has no live context to close; the lane keeps it.
        // A refused later compact leaves the live lane open.
        if (isLaunchRefusal(error) && !pendingReopen && !launched) {
          if (error instanceof Error)
            emit({ type: 'error', content: error.message });
          await close();
        }
        throw error;
      } finally {
        compacting = false;
      }
    };
    const prompt = buildTaskPrompt(
      {
        ...options,
        role: undefined,
        lanePolicyDelivery: 'developer-instructions',
        resumeRestoresContext: true,
      },
      this.name,
    );
    const promptPreambles = fullPromptPreambles({
      ...options,
      lanePolicyDelivery: 'developer-instructions',
    });
    let delivered: typeof promptPreambles | undefined;
    const markPromptDelivered = () => {
      delivered = promptPreambles;
    };
    const resumeCompact = resume && isCompactCommand(options.task);
    let initialSkill: CodexTurnInput['skill'];
    try {
      // An explicit slash command must resolve to a native skill before the turn starts.
      if (!resumeCompact && leadingLaneCommand(options.task)) {
        initialSkill = await resolveRawSkill(options.task, !resume);
      }
      // The last point before the first dispatch: a stopped lane starts no turn.
      if (abort.signal.aborted || closed)
        throw new Error('Codex lane aborted before its first turn');
      // The runtime open, the catalog wait and the skill lookup awaited after
      // the check before the open.
      checkLaunch();
    } catch (error) {
      await close();
      releaseReservation();
      throw error;
    }
    initialTurnPending = false;
    const initial = resumeCompact
      ? runCompact()
      : runTurn(prompt, markPromptDelivered, undefined, initialSkill);
    const done = initial.then(async (code) => {
      // Model listing shares the live context's command queue. Read after the
      // first turn so catalog discovery cannot delay an in-flight steer or interrupt.
      const source = context;
      if (
        code === 0 &&
        !closed &&
        source?.reportedSettings?.().model &&
        catalogSnapshot?.context !== source
      ) {
        try {
          await readModelCatalog(source);
        } catch (error: unknown) {
          // degradation-audit: optional-capability - session settings still report without a catalog.
          this.logger.warn(
            '[CodexAppServerLaneAdapter] Lane model catalog failed',
            {
              errorClass: isApi
                ? 'codexApiProviderUnsupported'
                : error instanceof Error
                  ? error.constructor.name
                  : typeof error,
            },
          );
        }
      }
      return code;
    });
    let currentModel = selectedModel;
    let currentEffort = reasoningEffort;
    const applyTurnSettings = async (
      settings: LaneTurnSettings,
    ): Promise<LaneTurnSettingsResult> => {
      const field = settings.model !== undefined ? 'model' : 'reasoningEffort';
      const { model, reasoningEffort: effort } = settings;
      if (closed)
        throw new LaneTurnSettingRefusal(field, 'The Codex lane has ended.');
      // A grant refusal of the reopen keeps its identity: the host can hold
      // the message that carries the setting instead of failing it.
      if (pendingReopen) await ensureOpen();
      if (!context)
        throw new LaneTurnSettingRefusal(field, 'The Codex lane has ended.');
      if (effort !== undefined && validatedEffort(effort) === undefined)
        throw new LaneTurnSettingRefusal(
          'reasoningEffort',
          `Codex has no effort level "${effort}".`,
        );
      try {
        await context.updateNextTurn({
          ...(model !== undefined ? { model } : {}),
          ...(effort !== undefined ? { effort } : {}),
        });
      } catch (error: unknown) {
        // Fixed text only (M7): the runtime message can name paths, so it
        // goes to the redacting log, never into the refusal.
        this.logger.warn(
          '[CodexAppServerLaneAdapter] Codex refused the turn settings',
          {
            field,
            detail: isApi
              ? 'codexApiProviderUnsupported'
              : error instanceof Error
                ? error.message.slice(0, 200)
                : String(error),
          },
        );
        throw new LaneTurnSettingRefusal(
          field,
          CODEX_TURN_SETTINGS_REFUSED_TEXT,
        );
      }
      if (model !== undefined) currentModel = model;
      if (effort !== undefined) currentEffort = effort;
      return {
        ...(model !== undefined ? { model } : {}),
        ...(effort !== undefined ? { reasoningEffort: effort } : {}),
        appliesAt: 'next-turn',
      };
    };
    const listTurnOptions = async (): Promise<LaneTurnOptionsCatalog> => {
      if (closed) throw new Error('Codex lane is closed');
      if (pendingReopen) await ensureOpen();
      if (!context) throw new Error('Codex lane is closed');
      const [modelResult, skills] = await Promise.allSettled([
        readModelCatalog(context),
        listCodexLaneSkills(context),
      ]);
      if (modelResult.status === 'rejected')
        throw isApi ? apiFailure(modelResult.reason) : modelResult.reason;
      const { catalog, models } = modelResult.value;
      const advertised = codexAdvertisedEfforts(catalog);
      const unsendableEfforts = codexUnsendableEfforts(advertised);
      return {
        models,
        efforts:
          advertised.length > 0
            ? advertised
            : CLI_REASONING_EFFORT_VALUES.filter(
                (effort) => validatedEffort(effort) !== undefined,
              ),
        ...(unsendableEfforts.length > 0 ? { unsendableEfforts } : {}),
        ...(currentModel ? { currentModel } : {}),
        ...(currentEffort ? { currentEffort } : {}),
        commands: codexLaneCommands(
          skills.status === 'fulfilled' ? skills.value : [],
        ),
        ...(skills.status === 'rejected'
          ? {
              commandsUnavailable: true,
              unavailableReason: CODEX_SKILLS_UNAVAILABLE,
            }
          : {}),
      };
    };
    const assertIdle = (): void => {
      if (closed) throw new Error('Codex lane is closed');
      if (active || starting || compacting)
        throw new Error('Codex lane turn is already active');
    };
    const prepareContinuation = async (
      message: string,
      content?: LaneTurnContent,
    ): Promise<() => ContinuationOutcome> => {
      assertIdle();
      if (isCompactCommand(message))
        return () => {
          assertIdle();
          return { done: runCompact() };
        };
      let skill: CodexTurnInput['skill'];
      if (leadingLaneCommand(message)) {
        starting = true;
        try {
          skill = await resolveRawSkill(message);
        } finally {
          starting = false;
        }
        if (closed) throw new Error('Codex lane is closed');
      }
      const role =
        CODEX_RESUME_RESENDS_ROLE && options.role
          ? `${renderRoleBlock(options.role, this.name)}\n\n`
          : '';
      const nextPrompt = buildTaskPrompt(
        {
          ...options,
          task: message,
          files: undefined,
          role: undefined,
          resumeSessionId: sessionId,
          lanePolicyDelivery: 'developer-instructions',
          resumeRestoresContext: true,
          resumeDeliveredPreambles: delivered,
        },
        this.name,
      );
      return () => {
        assertIdle();
        return {
          done: runTurn(
            role + nextPrompt,
            () => {
              markPromptDelivered();
              if (role) roleDelivery = 'task-prompt';
            },
            codexAttachments(content),
            skill,
          ),
        };
      };
    };
    return {
      abort,
      done,
      providerId: profile.providerId,
      ...(codexUsageRef === undefined ? {} : { codexUsageRef }),
      ...(options.accountBinding
        ? { accountBinding: options.accountBinding }
        : {}),
      ...(options.accountBindingId
        ? { accountBindingId: options.accountBindingId }
        : {}),
      getSessionId: () => sessionId,
      reportedSession,
      onSessionResolved: sessionResolved.subscribe,
      getLanePolicyDelivery: () => 'developer-instructions',
      getRoleDelivery: () => roleDelivery,
      onOutput: output.subscribe,
      onSegment: segments.subscribe,
      outcomeUsageIsTurnTotal: true,
      usageScope: 'turn',
      getObservedNativeThreadId: () => registeredThreadId,
      onLaneConfigRejected: configRejection.subscribe,
      supportsContinuation: () => !closed,
      supportsInterrupt: () => !closed && !starting && active !== undefined,
      interrupt: async (): Promise<void> => {
        const turnId = active?.receipt.turnId;
        if (closed || !turnId || !context) return;
        interruptedTurnId = turnId;
        let accepted: boolean;
        try {
          accepted = await context.interrupt(turnId);
        } catch (error: unknown) {
          if (interruptedTurnId === turnId) interruptedTurnId = undefined;
          throw isApi ? apiFailure(error) : error;
        }
        // `false` with the turn gone: it ended on its own, nothing to stop.
        if (!accepted && active?.receipt.turnId === turnId) {
          interruptedTurnId = undefined;
          throw new Error('Codex did not accept the interrupt');
        }
      },
      applyTurnSettings,
      // Codex accepts image and file input items on every turn and steer.
      turnInputSupport: () => ({
        images: { state: 'supported', onSteer: true },
      }),
      listTurnOptions,
      steer: async (
        message: string,
        content?: LaneTurnContent,
      ): Promise<void> => {
        const expectedTurnId = active?.receipt.turnId;
        if (closed || !expectedTurnId || !context || starting)
          throw new Error('Codex active turn unavailable');
        const attachments = codexAttachments(content);
        const skill = leadingLaneCommand(message)
          ? await resolveRawSkill(message)
          : undefined;
        const source = context;
        const receipt = await requireLiveAccount(source, () => {
          if (active?.receipt.turnId !== expectedTurnId)
            throw new Error('Codex active turn changed');
          // As for a turn: a grant that began during the awaits above
          // refuses the steer. The callback also covers runtime admission.
          checkSpawn();
          return source.steer(
            {
              text: message,
              beforeSubmit: checkSpawn,
              ...(attachments && { attachments }),
              ...(skill && { skill }),
            },
            expectedTurnId,
          );
        });
        if (
          receipt.turnId !== expectedTurnId ||
          active?.receipt.turnId !== expectedTurnId
        )
          throw new Error('Codex active turn changed');
      },
      queueForNextTurn: (message: string): void => {
        if (closed) throw new Error('Codex lane is closed');
        if (nextTurnWarnings.length < 1) nextTurnWarnings.push(message);
      },
      prepareContinuation,
      continue: async (message, content) =>
        (await prepareContinuation(message, content))(),
    };
  }

  readCodexResumeIdentity(
    threadId: string,
  ): Promise<CodexThreadIdentity | undefined> {
    return this.identities.readByThreadId(threadId);
  }

  private async resumeIdentity(
    threadId: string | undefined,
    profile: CodexExecutionProfile,
  ): Promise<CodexThreadIdentity | undefined> {
    if (!threadId) return undefined;
    const parsed = identitySchema.safeParse(
      await this.readCodexResumeIdentity(threadId),
    );
    if (!parsed.success) throw new CodexLaneResumeIdentityError();
    const identity = parsed.data;
    if (
      identity.threadId !== threadId ||
      identity.contextId !== profile.contextId ||
      identity.normalizedHome !== profile.normalizedHome ||
      identity.workspaceId !== profile.workspaceId ||
      identity.providerId !== profile.providerId ||
      identity.profileFingerprint !== profile.profileFingerprint
    )
      throw new CodexLaneResumeIdentityError();
    return identity;
  }
}

/**
 * Turn content as Codex input items (B7): images inline, files as native
 * references. `undefined` keeps a text-only turn free of an empty list.
 */
export function codexAttachments(
  content?: LaneTurnContent,
): readonly CodexAttachment[] | undefined {
  const items: CodexAttachment[] = [
    ...(content?.images ?? []).map((image): CodexAttachment => ({
      type: 'image',
      data: image.data,
      mediaType: image.mediaType,
    })),
    ...(content?.files ?? []).map((path): CodexAttachment => ({
      type: 'file',
      path,
    })),
  ];
  return items.length > 0 ? items : undefined;
}
