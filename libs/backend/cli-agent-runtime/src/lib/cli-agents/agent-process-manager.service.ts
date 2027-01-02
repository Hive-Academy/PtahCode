/**
 * Agent Process Manager
 *
 * Responsibilities:
 * - Spawn CLI agent processes (codex, copilot)
 * - Track process state, output buffers, timeouts
 * - Enforce concurrent agent limits
 * - Graceful shutdown on extension deactivation
 * - Cross-platform process termination (SIGTERM/taskkill)
 */
import { antigravityModelPool } from './limits/antigravity-pool';
import { randomUUID } from 'node:crypto';
import type { ExternalCompletionRecorder } from './external-delivery';
import { SpawnStepTiming } from './spawn-step-timing';
import {
  laneMcpTokenCapability,
  limitedChildLaneRefusal,
  laneMcpUsesSdkAssembly,
} from './lane-mcp-token-rule';
import { worktreeMainRoot } from './git-main-checkout-root';
import { injectable, inject } from 'tsyringe';
import { EventEmitter } from 'eventemitter3';
import type {
  ClaudeAccountAdmissionRequest,
  ClaudeAccountSelectionReader,
} from '@ptah-extension/auth-providers-tokens';
import {
  TOKENS,
  Logger,
  SubagentRegistryService,
  desktopApprovalGuard,
} from '@ptah-extension/vscode-core';
import type { SentryService } from '@ptah-extension/vscode-core';
import {
  AgentId,
  AgentStatus,
  AgentProcessInfo,
  AgentResumeOutcome,
  SpawnAgentRequest,
  SpawnAgentResult,
  AgentOutput,
  CliType,
  OUTCOME_EFFORT_SOURCES,
  normalizeWorkspaceRoot,
  formatBudgetAskNotice,
  formatBudgetAskReadOnly,
  formatBudgetPauseNotice,
  formatAgentActionNotice,
  formatLaneToolGateUnavailable,
  isGeminiConnectionId,
  isLiveAgentStatus,
  laneDeliverablesPlanRefusal,
  modelPoolKeyForModel,
  modelPoolKeyForScope,
  normalizeModelPoolWindow,
  modelPoolKeys,
  type AgentActionNotice,
} from '@ptah-extension/shared';
import type {
  AgentMessageOutcome,
  AgentOutputDelta,
  CliAdapterManifest,
  EffectiveLanePolicy,
  AgentRoleChannel,
  AgentRoleDelivery,
  CliOutputSegment,
  CliSessionReference,
  FlatStreamEventUnion,
  QuotaOwnerRef,
  OutcomeTaskKind,
  OutcomeRoutingSource,
  ProviderAccountSelection,
  ExternalOwnerKey,
  LaneTurnContent,
  LaneTurnRequest,
  ToolCallSummary,
} from '@ptah-extension/shared';
import {
  killProcessTree,
  PLATFORM_TOKENS,
  type IMcpCallerCredentials,
} from '@ptah-extension/platform-core';
import {
  issueLaneMcpToken,
  laneToolProfileAdapterResult,
} from './cli-adapters/lane-mcp-credentials';
import { withLanePlanModeInstruction } from './lane-reporting-contract';
import {
  claudeModelFamily,
  describeAmbientRouting,
  shouldReportAmbientRouting,
  SDK_TOKENS,
  SESSION_USAGE_SINK,
  type HostAttentionCoordinator,
  type SessionUsageSink,
} from '@ptah-extension/agent-sdk';
import {
  AUTH_PROVIDERS_TOKENS,
  type PlanLimitBilling,
  type PlanLimitLedgerService,
  quotaOwnerRefFromKey,
  unknownOwnerKey,
} from '@ptah-extension/auth-providers';
import { CliDetectionService } from './cli-detection.service';
import { laneAmbientRoutingNotice } from './cli-adapters/cli-adapter.utils';
import {
  AgentMessageError,
  AgentLanePausedError,
  AgentMessageRouter,
  isDesktopGrantRefusal,
  turnContentOf,
  type MessageRoutableAgent,
  type RouteTurnInput,
} from './agent-message-router.service';
import { resolveEffectiveLaneCapabilities } from './messaging/agent-effective-capabilities';
import { TURN_INPUT_NOT_REPORTED } from './messaging/agent-delivery-planner';
import {
  blockedLaneCommand,
  blockedLaneCommandReason,
  isRawCommandDelivery,
} from './cli-adapters/lane-command-filter';
import {
  LaneTurnInputRefusal,
  LaneTurnSettingRefusal,
} from './cli-adapters/cli-adapter.interface';
import type {
  CliAdapter,
  CliCommandOptions,
  SdkHandle,
  LaneToolGate,
  LaneAccountBindingFields,
  LaneAccountReference,
  LaneAccountBindingPort,
} from './cli-adapters/cli-adapter.interface';
import {
  DEFAULT_INACTIVITY_TIMEOUT,
  COMPLETED_AGENT_TTL,
  SDK_ABORT_SETTLE_MS,
  DISPOSE_RELEASE_TIMEOUT_MS,
  GRACEFUL_EXIT_DELAY_MS,
  MAX_STDOUT_PERSISTENCE_SIZE,
  countNewlines,
  tailLines,
  capStreamEvents,
} from './agent-process-manager-helpers';
import { LaneInstructionFileStore } from './lane-instruction-file-store';
import {
  PTAH_CLI_PERMISSION_CAPABILITIES,
  resolveCliLaneDefaultPair,
} from '@ptah-extension/shared';
import { AgentSpawnEnvironment } from './agent-spawn-environment.service';
import type { PiInstruction, PiLaneOptions } from './cli-lane-policy-resolver';
import { LaneCompletionNotifier } from './lane-completion-notifier.service';
import { ParentDeliveryDrainerService } from './parent-delivery/parent-delivery-drainer.service';
import { recordLaneUsageOutcome } from './lane-completion-outcome';
import { LaneUsageNormalizer } from './lane-usage-normalizer';
import { AgentOutputBuffer } from './agent-output-buffer.service';
import { cloneToolCallSummary } from './tool-call-summary';
import {
  checkCodexResumeRecord,
  CodexProviderResumeError,
  isCodexLane,
  laneNativeConnection,
} from './messaging/agent-lane-resume.service';
import {
  buildLaneHandoffTask,
  collectHandoffCarryOver,
  type LaneResumeGate,
  LaneAccountResumeError,
  laneAccountErrorCode,
  laneAccountFields,
  snapshotLaneAccountReference,
  resolveLaneAccountResume,
} from './lane-resume-gate';
import { LaneToolCallCounter } from './lane-tool-call-counter';
import { createLaneBudget } from './lane-budget-deadline';
import {
  deliverLaneBudgetWarning,
  LaneBudgetTelemetry,
  seedResumedBudgetNotices,
  takeHeldBudgetWarning,
  type LaneBudgetWarningOutcome,
} from './lane-budget-telemetry';
import { bindLaneSessionId } from './lane-session-binding';
import type { AgentOutputJournal } from './agent-output-journal.service';
import {
  applyOutputCheckpoint,
  checkpointFreshness,
  laneLastActivityAt,
  RECOVERED_OUTPUT_WAIT_MS,
  restoreLaneIdentity,
  restoreLaneLifecycle,
  trackRecoveredWrite,
  waitForRecoveredWrites,
  type TrackedRecoveredWrite,
  stampWorkspaceKey,
  laneRecordsForSession,
  previousResumeRecord,
} from './lane-restore';
import {
  findBlockedLaneModel,
  type TrustedSpawnRouteFacts,
} from './lane-spawn-policy';
import {
  copilotPromptLimit,
  type CopilotPromptLimit,
} from '@ptah-extension/acp-runtime';
import { CLI_AGENT_RUNTIME_TOKENS } from '../di/tokens';
import { MCP_ATTACHMENT_TIMEOUT_MS } from './mcp-attachment-probe.port';
import {
  announceLaneNotice,
  clearLaneAdmission,
  currentLaneNotice,
  isLanePaused,
  type LaneAdmissionSource,
  type TrackedAgent,
} from './tracked-agent';
import {
  startingAgent,
  armSpawnAdmissionWatchdog,
  type SpawnAdmission,
} from './agent-spawn-admission';
import { AgentSpawnMemoryGate } from './agent-spawn-memory-gate';
import {
  observedModelFrom,
  requestedModelForLog,
  takeOutcomeLog,
  type LaneModelLogState,
} from './lane-model-log';
import {
  classifyLaneLimit,
  classifyAntigravityQuotaNotice,
  GROK_WEEKLY_LIMIT_ERROR,
  laneLimitEvidence,
  laneLimitWording,
  laneWindowDescriptor,
  type LaneLimitClassification,
} from './limits/lane-limit-classifier';
import { PROVIDER_CONNECTION_REFUSED_ERROR } from './limits/lane-failure-class';
import {
  upgradeQuotaOwner,
  type LaneOwnerResolver,
} from './limits/lane-owner.resolver';
import { matchesAuthFailure } from './limits/lane-auth-classifier';
import { matchesApiRateLimit } from './limits/lane-rate-limit-classifier';
import { laneRouteFingerprint } from './limits/lane-limit-lookup.service';
import { CodexLaneResumeIdentityError } from './cli-adapters/codex/codex-app-server-lane.adapter';

// Session references store the lane and provider. The adapter owns the durable
// thread identity and can check it even when the manager's records have expired.
type CodexResumeAdapter = CliAdapter & {
  readCodexResumeIdentity?(threadId: string): Promise<
    | {
        readonly threadId: string;
        readonly providerId: string;
        readonly apiTransport?: string;
      }
    | undefined
  >;
};

function isCodexApiRun(info: AgentProcessInfo): boolean {
  return (
    info.cli === 'codex-api' ||
    info.providerId === 'codex-api' ||
    (info.cli === 'codex' && info.quotaOwner?.providerId === 'codex-api')
  );
}

const DEFAULT_AGENT_READ_TAIL_LINES = 200;
/** How deep {@link isPreTurnRefusal} follows an error's `cause` chain. */
const PRE_TURN_REFUSAL_CAUSE_DEPTH = 8;
/**
 * True when a spawn failed on a refusal raised before the lane ran any turn,
 * itself or through its `cause` chain.
 */
function isPreTurnRefusal(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < PRE_TURN_REFUSAL_CAUSE_DEPTH; depth++) {
    if (
      current instanceof CodexLaneResumeIdentityError ||
      current instanceof CodexProviderResumeError
    )
      return true;
    if (!(current instanceof Error)) return false;
    current = current.cause;
  }
  return false;
}

/**
 * The queue-failure entry of a message dropped by a stop or a release. A
 * message held by a grant, including a router-held pre-flight refusal, ends
 * for good (`held_stopped`): nothing resends it to a new process; the user can
 * retry it. Other queued messages keep the teardown reason, which the
 * reconciler may recover.
 */
function stoppedQueueFailure(
  messageId: string,
  heldIds: ReadonlySet<string> | undefined,
  reason: string,
): { messageId: string; reason: string; lastError?: string } {
  return heldIds?.has(messageId)
    ? {
        messageId,
        reason: 'held_stopped',
        lastError:
          'The agent was stopped while a desktop grant held this message.',
      }
    : { messageId, reason };
}

/**
 * Refuses a lane launch while a desktop grant is active or pending. It asks
 * the same guard and class (`ptah_agent_spawn`) as the entry check of the
 * spawn tools, so a spawn accepted before the grant does not start during it.
 *
 * @throws RpcUserError with code `DESKTOP_GRANT_ACTIVE`
 */
function assertNoDesktopGrantAtLaunch(): void {
  // Nothing waits for an answer at a launch, so the banner is not told.
  desktopApprovalGuard.assertAtLaunch('ptah_agent_spawn');
}
/**
 * Refuses a message to a lane while a desktop grant is active or pending. It
 * asks the same guard and class (`ptah_agent_message`) as the entry check of
 * the message tool, so a message that was queued before the grant, or that
 * reached another path to this point, does not reach a lane during it. Nothing
 * waits for an answer, so the banner is not told.
 *
 * @throws RpcUserError with code `DESKTOP_GRANT_ACTIVE`
 */
function assertNoDesktopGrantAtMessage(): void {
  desktopApprovalGuard.assertAtLaunch('ptah_agent_message');
}
/** How much of a failed lane's output tail the limit classifier reads. */
const LIMIT_CLASSIFIER_TAIL_CHARS = 16 * 1024;
/** Error segments the classifier reads, newest first, and each one's cap. */
const LIMIT_CLASSIFIER_ERROR_SEGMENTS = 8;
const LIMIT_CLASSIFIER_SEGMENT_CHARS = 4 * 1024;
/** Exit-zero output is prose; accept only provider-shaped error lines. */
const STRUCTURED_EXIT_ZERO_LIMIT_ERROR =
  /^(?:API rate limit \(HTTP 429\)|API Error: Request rejected \((?:402|429)\)|\s*(?:"message":\s*")?API error \(status 402 Payment Required\):\s*Grok Build usage balance exhausted\b|\{"type":"error","message":"(?:Internal error: \{\\n\s*\\"message\\": \\")?API error \(status 402 Payment Required\):\s*Grok Build usage balance exhausted\b|(?:HTTP(?:\s+status)?|status(?:\s+code)?)\s*[:=]?\s*(?:402|429)\b[^\n]*(?:usage|quota|rate limit|RESOURCE_EXHAUSTED|balance exhausted|Too Many Requests))/im;
const STRUCTURED_EXIT_ZERO_AUTH_ERROR =
  /^(?:API Error: Request rejected \(401\)|(?:HTTP(?:\s+status)?|status(?:\s+code)?)\s*[:=]?\s*401\b|Authentication (?:failed|required)\b|Invalid API key\b|Not logged in\b)/im;
/**
 * How a completed system CLI lane was billed (Decision 4, S3). Only `plan`
 * clears unknown-reset exhaustion. Codex can bill credits after a limit and
 * OpenCode Go can fall back to Zen balance, so a success there proves
 * nothing about the plan. Claude and ptah-cli report measured billing through
 * their stream (S2); completion alone cannot prove plan billing.
 */
const LANE_SUCCESS_BILLING: Partial<Record<CliType, PlanLimitBilling>> = {
  antigravity: 'plan',
  codex: 'unknown',
  copilot: 'unknown',
  opencode: 'unknown',
};
/** The ledger writes a lane makes. */
type LanePlanLimitLedger = Pick<
  PlanLimitLedgerService,
  | 'recordWindowEvidence'
  | 'recordOwnerEvidence'
  | 'recordCooldown'
  | 'recordSuccess'
> &
  Partial<Pick<PlanLimitLedgerService, 'snapshotFor'>>;

export {
  MIN_CONCURRENT_AGENTS,
  MAX_CONCURRENT_AGENTS,
  DEFAULT_CONCURRENT_AGENTS,
} from './agent-spawn-environment.service';

/**
 * Shell metacharacters — kept for reference only.
 * spawn() is called WITHOUT shell:true, so args are passed directly
 * to the binary as a positional argument array. Shell injection is not
 * possible. Stripping these chars corrupts legitimate prompts containing
 * code characters ($, (), {}, backticks, etc.).
 */
export type AgentContinueErrorCode =
  | 'not_found'
  | 'invalid_params'
  | 'unsupported'
  | 'busy'
  /**
   * The record is still here and still readable, but its SDK subprocess was
   * released after {@link SDK_IDLE_RELEASE_MS} of idling. In-process
   * continuation is gone; the CONVERSATION is not. Callers fall back to the
   * session-resume path using the agent's `cliSessionId` — the same recovery
   * `not_found` already takes.
   */
  | 'released'
  /** A Claude lane's account route was refused; the lane did not run. */
  | 'account_refused'
  /**
   * The lane refused the model or effort sent with the continuation; nothing
   * was sent and the record is unchanged. Permanent: never retried.
   */
  | 'turn-options-refused'
  | 'unknown';

/** Why a subprocess was released — carried on the `agent:released` event. */
export type AgentReleaseReason = 'idle' | 'expired' | 'stopped' | 'disposed';

export interface AgentRoleStamp {
  readonly role: string;
  readonly roleDelivery: AgentRoleDelivery;
  readonly roleChannel: AgentRoleChannel;
}

interface SdkSpawnOptions {
  readonly requestedPolicy?: Pick<
    EffectiveLanePolicy,
    'permission' | 'network'
  >;
  readonly effectivePolicy?: ReturnType<
    AgentSpawnEnvironment['resolveLanePolicy']
  >;
  readonly accountReference?: LaneAccountReference;
  /** Claude lanes only: the named route to admit; absent means ambient. */
  readonly accountAdmission?: ClaudeAccountAdmissionRequest;
  readonly accountBindings?: LaneAccountBindingPort;
  readonly checkResumeOwner?: () => void;
  readonly expectsMcp?: boolean;
  readonly runSdk: (options: CliCommandOptions) => Promise<SdkHandle>;
  readonly request: SpawnAgentRequest;
  readonly task: string;
  readonly workingDirectory: string;
  readonly cli: CliType;
  readonly displayName: string;
  readonly roleChannel: AgentRoleChannel;
  readonly binaryPath?: string;
  readonly mcpPort?: number;
  /** Detected CLI version, used for diagnostics and transport capability probes. */
  readonly cliVersion?: string;
  /** The resume gate's outcome, for a spawn that asked to resume. */
  readonly resumeDecision?: AgentResumeOutcome;
  /** First task of the lane chain, kept on a fresh lane's record. */
  readonly originalTask?: string;
}

/**
 * What the resume gate made of a `resumeSessionId` spawn: the task to hand
 * the lane, the session to resume (absent when the gate chose a fresh lane)
 * and the decision to report to the caller.
 */
export interface GatedResume {
  /** Revalidate the original session immediately before a registry launch. */
  readonly checkResumeOwner?: () => void;
  readonly accountReference?: LaneAccountReference;
  readonly task: string;
  readonly resumeSessionId?: string;
  readonly resumeDecision: AgentResumeOutcome;
  /** First task of the lane chain, kept on a fresh lane's record. */
  readonly originalTask?: string;
}

/**
 * A spawn through {@link AgentProcessManager.spawnFromSdkHandle}, checked
 * before its handle is built. Without a resume id the task passes through
 * and no decision is reported.
 */
export type PreparedSdkHandleSpawn = Omit<GatedResume, 'resumeDecision'> & {
  readonly resumeDecision?: AgentResumeOutcome;
};

function roleStampOf(
  record: Partial<AgentRoleStamp>,
): AgentRoleStamp | undefined {
  const { role, roleDelivery, roleChannel } = record;
  return role !== undefined &&
    roleDelivery !== undefined &&
    roleChannel !== undefined
    ? { role, roleDelivery, roleChannel }
    : undefined;
}

/** `any`: return when one lane ends. `all`: return when every lane has ended. */
export type AgentWaitMode = 'any' | 'all';

/** Longest {@link AgentProcessManager.waitForAgents} wait: 15 minutes (TASK_2026_597, D13). */
export const MAX_AGENT_WAIT_MS = 900_000;

const MAX_RESOLVED_PARENT_SESSIONS = 256;

/**
 * One requested id in a {@link AgentWaitResult}.
 *
 * - `exited`: the lane is no longer running; `info` is its terminal record.
 * - `running`: the wait timed out before this lane ended; `info` is current.
 * - `not_found`: this host holds no record under the id.
 * - `other_workspace`: the record exists but belongs to another workspace, so
 *   this caller may not see it (the same scope rule as `getStatus`).
 */
export type AgentWaitEntry =
  | {
      readonly agentId: string;
      readonly state: 'exited';
      readonly info: AgentProcessInfo;
    }
  | {
      readonly agentId: string;
      readonly state: 'running';
      readonly info: AgentProcessInfo;
    }
  | { readonly agentId: string; readonly state: 'not_found' }
  | { readonly agentId: string; readonly state: 'other_workspace' };

export interface AgentWaitResult {
  readonly mode: AgentWaitMode;
  /** True when the wait ended on its timer rather than on the lanes. */
  readonly timedOut: boolean;
  /**
   * True when the caller's `AbortSignal` ended the wait before the lanes or
   * the timer did. Entries are then reported as on a timeout.
   */
  readonly cancelled: boolean;
  /** Wall-clock time the call waited, in ms. */
  readonly waitedMs: number;
  /** One entry per distinct requested id, in request order. */
  readonly entries: readonly AgentWaitEntry[];
}

const MAX_INACTIVITY_TIMER_MS = 2_147_483_647;
const LANE_NOTICE_RETRY_DELAYS_MS = [5_000, 30_000, 120_000] as const;

export class AgentContinueError extends Error {
  constructor(
    readonly code: AgentContinueErrorCode,
    message: string,
    /**
     * Set when an `unsupported` refusal is the turn input itself (a blocked
     * `/command`, images or files the lane cannot take): the envelope fails
     * with this receipt code and keeps the message as `lastError`.
     */
    readonly receiptReason?: 'turn-input-unsupported',
  ) {
    super(message);
    this.name = 'AgentContinueError';
  }
}

export class AgentCapacityError extends Error {}

/**
 * Thrown by a spawn whose resolved model is on the lane block list
 * (TASK_2026_597, R9.5). Raised before the adapter's `runSdk`, so nothing is
 * started. Extends `Error` directly, like every other error in this lib.
 */
export class LaneModelBlockedError extends Error {
  constructor(readonly model: string) {
    super(
      `Model \`${model}\` is blocked for lanes because it is known to loop. Choose another model.`,
    );
    this.name = 'LaneModelBlockedError';
  }
}
@injectable()
export class AgentProcessManager {
  private readonly memoryGate: AgentSpawnMemoryGate;
  private readonly spawnLaunchTimes = new WeakMap<TrackedAgent, string>();
  private readonly laneUsageNormalizer = new LaneUsageNormalizer();
  private readonly agents = new Map<string, TrackedAgent>();
  private readonly piMessageChecks = new WeakMap<
    LaneTurnRequest,
    (text: string) => void
  >();
  private readonly piSpawnCalls = new WeakMap<
    TrackedAgent,
    NonNullable<typeof AgentSpawnEnvironment.piCall>
  >();

  /** Resolve host facts for PiGate before it presents an instruction card. */
  async previewPiLane(
    owner: string,
    request: PiLaneOptions & {
      action: 'spawn' | 'resume' | 'message';
      targetId?: string;
      cli?: CliType;
      ptahCliId?: string;
      folder?: string;
      instruction: string;
      permission?: EffectiveLanePolicy['permission'];
      network?: EffectiveLanePolicy['network'];
    },
  ): Promise<PiInstruction> {
    AgentSpawnEnvironment.rejectPiHostChoices(request);
    if (!owner || !request.instruction)
      throw new Error('Missing Pi instruction or owner');
    AgentSpawnEnvironment.checkPiRegistryTarget(
      request.cli,
      request.ptahCliId,
      request.action === 'spawn',
    );
    if ((request.action !== 'spawn') !== Boolean(request.targetId))
      throw new Error('Invalid Pi lane target');
    const record =
      request.targetId &&
      (request.action === 'message'
        ? this.agents.get(request.targetId)
        : laneRecordsForSession(this.agents.values(), request.targetId).at(-1));
    if (request.targetId && (!record || record.info.parentSessionId !== owner))
      throw new Error('Unknown Pi lane target or policy');
    const info = record ? record.info : undefined;
    AgentSpawnEnvironment.checkPiRegistryTarget(info?.cli, info?.ptahCliId);
    if (
      info &&
      (!info.effectivePolicy?.permission || !info.effectivePolicy.network)
    )
      throw new Error('Unknown Pi lane target or policy');
    const cli = request.ptahCliId ? 'ptah-cli' : (info?.cli ?? request.cli);
    const manifest = request.ptahCliId
      ? PTAH_CLI_PERMISSION_CAPABILITIES
      : cli && this.cliDetection.getAdapter(cli)?.capabilities();
    const mode = info?.effectivePolicy?.permission ?? request.permission;
    if (!cli || !manifest)
      throw new Error('Pi lane requires an available adapter');
    const folder = AgentSpawnEnvironment.piFolder(
      info?.workingDirectory ??
        request.folder ??
        this.spawnEnvironment.workspaceRoot(),
    );
    if (
      (request.cli && cli !== request.cli) ||
      (request.folder &&
        AgentSpawnEnvironment.piFolder(request.folder) !== folder) ||
      (request.permission && mode !== request.permission) ||
      (info &&
        request.network &&
        request.network !== info.effectivePolicy?.network)
    )
      throw new Error('Requested Pi lane differs from the owned target');
    const network = info?.effectivePolicy?.network ?? request.network;
    const pair = resolveCliLaneDefaultPair(manifest, {
      permission: mode,
      network,
    });
    if (
      !mode ||
      'unsupported' in pair ||
      pair.permission !== mode ||
      !pair.network ||
      (network !== undefined && pair.network !== network)
    ) {
      const options = Object.entries(manifest.permissionModes)
        .filter(([, value]) => value?.state === 'supported')
        .map(
          ([name, value]) => name + ' (' + value?.networkModes.join(', ') + ')',
        );
      throw new Error(
        'Unsupported Pi lane policy. Supported options: ' + options.join(', '),
      );
    }
    if (request.action === 'resume' && request.targetId) {
      await this.gateResume(request.instruction, request.targetId, cli, true);
    }
    return {
      action: request.action,
      target: cli,
      targetId: request.ptahCliId ?? request.targetId,
      ...(request.ptahCliId && {
        configuredAgent: AgentSpawnEnvironment.piConfiguredAgent(
          this.configuredLanes?.loadConfigs() ?? [],
          request.ptahCliId,
          request,
          this.configuredModels,
        ),
      }),
      folder,
      options: AgentSpawnEnvironment.piOptions(request),
      instruction: request.instruction,
      effectiveMode: mode,
      network: pair.network === 'allow',
      ...(request.action === 'spawn' && { proposedMode: mode }),
      separateLaneSpending: true,
    };
  }

  private checkPiAdmission(request: SpawnAgentRequest, force?: boolean) {
    const pi = AgentSpawnEnvironment.piCall;
    if (!pi) return;
    AgentSpawnEnvironment.rejectPiHostChoices(request, true);
    if (force !== undefined) throw new Error('Pi cannot set force on a lane');
    if (pi.card) AgentSpawnEnvironment.checkPiOptions(pi.card, request);
    AgentSpawnEnvironment.checkPiRegistryTarget(
      request.cli,
      request.ptahCliId,
      !request.resumeSessionId,
    );
    if (request.resumedFromAgentId)
      throw new Error('Pi lane target is ambiguous');
    if (request.resumeSessionId) {
      const latest = laneRecordsForSession(
        this.agents.values(),
        request.resumeSessionId,
      ).at(-1)?.info;
      AgentSpawnEnvironment.checkPiTarget(pi, {
        action: 'resume',
        targetId: request.resumeSessionId,
        owner: latest?.parentSessionId,
        target: latest?.cli,
        folder: latest?.workingDirectory,
        instruction: request.task,
        permission: latest?.effectivePolicy?.permission,
        network: latest?.effectivePolicy?.network,
      });
    }
    AgentSpawnEnvironment.checkPiTarget(pi, {
      action: request.resumeSessionId ? 'resume' : 'spawn',
      owner: request.parentSessionId,
      target: request.ptahCliId ? 'ptah-cli' : request.cli,
      targetId: request.ptahCliId ?? request.resumeSessionId,
      folder:
        request.workingDirectory ??
        (request.resumeSessionId
          ? pi.card?.folder
          : this.spawnEnvironment.workspaceRoot()),
      instruction: request.task,
      permission:
        request.permission ??
        (request.resumeSessionId ? pi.card?.effectiveMode : undefined),
      network: request.network ?? (pi.card?.network ? 'allow' : 'deny'),
    });
  }
  /** Lanes a restore skipped because another live host run owns them. */
  private readonly foreignLiveAgentIds = new Set<string>();
  /** Recent tab resolutions cover lanes spawned after session open. */
  private readonly resolvedParentSessions = new Map<string, string>();
  private readonly turns = new WeakMap<TrackedAgent, symbol>();
  /** Lanes with an `applyTurnSettings` call in flight; a second caller is refused `busy`. */
  private readonly applyingTurnSettings = new WeakSet<TrackedAgent>();
  /** Lanes with a `continueConversation` between admission and `running`. */
  private readonly continuationsInFlight = new WeakSet<TrackedAgent>();
  /**
   * Lanes adopted by a handoff whose new session is still starting, keyed by
   * agent id: the parent to restore if the start fails, and whether the
   * lane's completion signal is being held meanwhile. Entries exist only
   * between {@link adoptLanes} and {@link settleLaneAdoption}, which the
   * handoff always calls (start success, refusal, fault or deadline).
   */
  private readonly pendingAdoptions = new Map<
    string,
    {
      readonly previousParent: string;
      completions: Array<(parentSessionId?: string) => void>;
    }
  >();
  /**
   * One tool-call counter per running lane (TASK_2026_597, component 16),
   * keyed by agent id. Added in {@link trackSdkHandle}, dropped by
   * {@link releaseLaneCounter} on whichever path ends the lane.
   */
  private readonly laneCounters = new Map<string, LaneToolCallCounter>();
  private readonly completionClaims = new Set<string>();
  private readonly budgetTelemetry: LaneBudgetTelemetry;
  private disposing = false;
  private readonly laneNoticeRetryTimers = new Set<NodeJS.Timeout>();
  private readonly budgetSettingsSubscription?: { dispose(): void };
  /** Unsubscribes from the end of a desktop grant. */
  private readonly grantEndSubscription?: () => void;
  /** Counts the grant ends; a held turn is redispatched once per epoch. */
  private grantEpoch = 0;
  /** Counter for in-flight spawn operations (not yet in agents map) */
  private spawning = 0;
  /** Promise-based mutex to serialize spawn operations and prevent TOCTOU race in concurrent limit check */
  private spawnMutex: Promise<void> = Promise.resolve();
  /** Pending recovered-output persists of restored lanes, keyed by agent id. */
  private readonly recoveredOutputWrites = new Map<
    string,
    TrackedRecoveredWrite
  >();
  /** EventEmitter for agent lifecycle events (spawned, output, exited) */
  readonly events = new EventEmitter();

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.CLI_DETECTION_SERVICE)
    private readonly cliDetection: CliDetectionService,
    @inject(TOKENS.SUBAGENT_REGISTRY_SERVICE)
    private readonly subagentRegistry: SubagentRegistryService,
    @inject(TOKENS.SENTRY_SERVICE)
    private readonly sentryService: SentryService,
    /**
     * Owns mode selection and the pending queue for {@link sendToAgent}
     * (TASK_2026_402 R-8). Stateless — every per-agent field it touches lives
     * on the tracked record.
     */
    @inject(AgentMessageRouter)
    private readonly messageRouter: AgentMessageRouter,
    @inject(AgentSpawnEnvironment)
    private readonly spawnEnvironment: AgentSpawnEnvironment,
    @inject(AgentOutputBuffer)
    private readonly outputBuffer: AgentOutputBuffer,
    /**
     * Pushes one completion signal per terminal transition into the session
     * that spawned the lane (TASK_2026_515). The manager owns the terminal
     * paths, so it is the only place that can see all of them; the notifier
     * owns everything about the signal itself, including its own duplicate
     * guard, so each terminal path calls it unconditionally.
     */
    @inject(LaneCompletionNotifier)
    private readonly laneCompletion: LaneCompletionNotifier,
    /**
     * Decides, on a `resumeSessionId` spawn, whether to resume the lane or
     * start a fresh one with a handoff (TASK_2026_597, R9.1).
     */
    @inject(CLI_AGENT_RUNTIME_TOKENS.LANE_RESUME_GATE)
    private readonly resumeGate: LaneResumeGate,
    /** Names the quota owner each run is recorded against (TASK_2026_596). */
    @inject(CLI_AGENT_RUNTIME_TOKENS.LANE_OWNER_RESOLVER)
    private readonly laneOwners: LaneOwnerResolver,
    /**
     * Receives a lane's quota failures and S3 successes. A write failure is
     * logged and never changes how the exit is handled.
     */
    @inject(AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER)
    private readonly planLimits: LanePlanLimitLedger,
    @inject(SDK_TOKENS.HOST_ATTENTION_COORDINATOR, { isOptional: true })
    private readonly hostAttention?: HostAttentionCoordinator,
    @inject(CLI_AGENT_RUNTIME_TOKENS.MCP_ATTACHMENT_PROBE, { isOptional: true })
    private readonly attachmentProbe?: import('./mcp-attachment-probe.port').IMcpAttachmentProbe,
    @inject(CLI_AGENT_RUNTIME_TOKENS.LANE_INSTRUCTION_FILE_STORE, {
      isOptional: true,
    })
    private readonly instructionFiles?: LaneInstructionFileStore,
    /**
     * Stored per-workspace Claude lane selection (TASK_2026_719 B14). Absent
     * on hosts without account storage: an omitted selection is then ambient.
     */
    @inject(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ACCOUNT_SELECTION_READER, {
      isOptional: true,
    })
    private readonly accountSelections?: ClaudeAccountSelectionReader,
    /**
     * Durable usage capture port (TASK_2026_870 Phase 1). Optional: without
     * the host binding, a lane's completion usage is not mirrored to the
     * usage ledger and the completion path is unchanged.
     */
    @inject(SESSION_USAGE_SINK, { isOptional: true })
    private readonly usageSink?: SessionUsageSink | null,
    @inject(PLATFORM_TOKENS.MCP_CALLER_CREDENTIALS, { isOptional: true })
    private readonly mcpCredentials?: IMcpCallerCredentials,
    @inject(ParentDeliveryDrainerService, { isOptional: true })
    private readonly parentDeliveryDrainer?: ParentDeliveryDrainerService,
    @inject(CLI_AGENT_RUNTIME_TOKENS.AGENT_OUTPUT_JOURNAL, { isOptional: true })
    private readonly outputJournal?: AgentOutputJournal,
    @inject(PLATFORM_TOKENS.USAGE_RECONCILIATION_TRIGGER, { isOptional: true })
    private readonly usageReconciliationTrigger?: import('@ptah-extension/platform-core').UsageReconciliationTrigger,
    @inject(CLI_AGENT_RUNTIME_TOKENS.EXTERNAL_COMPLETION_RECORDER, {
      isOptional: true,
    })
    private readonly externalCompletions?: ExternalCompletionRecorder,
    @inject(CLI_AGENT_RUNTIME_TOKENS.SDK_PTAH_CLI_CONFIG_PERSISTENCE, {
      isOptional: true,
    })
    private readonly configuredLanes?: Pick<
      import('../ptah-cli/helpers/ptah-cli-config-persistence.service').PtahCliConfigPersistence,
      'loadConfigs'
    >,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS, { isOptional: true })
    private readonly configuredModels?: import('@ptah-extension/auth-providers').ProviderModelsService,
    @inject(CLI_AGENT_RUNTIME_TOKENS.LANE_EXIT_GRACE_MS, { isOptional: true })
    private readonly exitGraceMs?: number,
  ) {
    // Lane state and failure callbacks are adapted to the shared admission queue.
    const hasOtherActiveLane = (waiting: TrackedAgent) =>
      Array.from(this.agents.values()).some(
        (agent) =>
          agent !== waiting &&
          !agent.info.waitingForMemory &&
          (agent.info.status === 'running' || agent.info.status === 'starting'),
      );
    this.memoryGate = new AgentSpawnMemoryGate(
      () => this.spawnEnvironment.freeMemory(),
      () => this.spawnEnvironment.minFreeMemoryGb(),
      () => this.spawnEnvironment.spawnQueueTimeoutMs(),
      hasOtherActiveLane,
      (waiting, error) =>
        this.failSpawn(
          { agentId: waiting.info.agentId, startedAt: waiting.info.startedAt },
          error,
        ),
    );
    this.events.on('agent:exited', () => this.memoryGate.wake());
    // A queue that the grant held starts to drain again when the grant ends.
    this.grantEndSubscription = desktopApprovalGuard.onGrantEnded(() => {
      this.grantEpoch += 1;
      this.drainQueuesAfterGrant();
    });
    this.budgetTelemetry = new LaneBudgetTelemetry(
      this.logger,
      (agentId, notice) => this.publishLaneNotice(agentId, 'budget', notice),
      (agentId, text) => this.deliverLaneAsk(agentId, text),
    );
    this.budgetSettingsSubscription =
      this.spawnEnvironment.onAgentBudgetSettingsChanged?.(() => {
        const settings = this.spawnEnvironment.resolveAgentBudgetSettings();
        for (const [agentId, tracked] of this.agents) {
          if (!tracked.budget) continue;
          tracked.budget.updateSettings(settings);
          tracked.info = {
            ...tracked.info,
            agentBudget: tracked.budget.record(),
          };
          if (tracked.info.status !== 'running') continue;
          this.budgetTelemetry.armDeadline(
            agentId,
            tracked,
            () => this.agents.get(agentId) === tracked,
          );
        }
      });
  }

  /**
   * Send a Ptah-labeled ask to the lane: steer a live turn, else attach it to
   * the next queued message, else report it held for the parent's next send.
   */
  private deliverLaneAsk(
    agentId: string,
    message: string,
    allowNextTurn = true,
  ): Promise<LaneBudgetWarningOutcome> {
    const tracked = this.agents.get(agentId);
    return deliverLaneBudgetWarning(
      agentId,
      tracked?.sdkHandle,
      tracked?.info.status === 'running' && !tracked.hasExited,
      message,
      tracked && allowNextTurn
        ? (warning) => {
            const pending = tracked.pendingMessages[0];
            if (!pending) return false;
            if (tracked.sdkHandle?.queueForNextTurn)
              tracked.sdkHandle.queueForNextTurn(warning);
            else
              tracked.pendingMessages[0] = {
                ...pending,
                text: `${warning}\n\n${pending.text}`,
              };
            return true;
          }
        : undefined,
    );
  }

  /**
   * Inactivity describes the active turn only. Keep a failed inactivity ask
   * in its notice, without attaching it to a future turn.
   */
  private askLaneForHandoff(
    agentId: string,
    tracked: TrackedAgent,
    notice: AgentActionNotice,
  ): void {
    const text = formatBudgetAskReadOnly(notice);
    const inactivityAsk = notice.reason === 'lane-inactive';
    void this.deliverLaneAsk(agentId, text, !inactivityAsk)
      .then((outcome) => {
        if (
          !inactivityAsk &&
          outcome.mode === 'held' &&
          this.agents.get(agentId) === tracked
        )
          tracked.heldBudgetWarning = text;
        this.logger.info('[AgentProcessManager] Lane handoff ask', {
          agentId,
          reason: notice.reason,
          mode: outcome.mode,
        });
      })
      .catch((error: unknown) => {
        this.logger.error(
          '[AgentProcessManager] Lane handoff ask failed',
          error instanceof Error ? error : new Error(String(error)),
        );
      });
  }

  /**
   * Record one monitor's notice on the lane, once per (source, phase,
   * reason), and announce it. Never stops the lane: a pause only holds new
   * work (dispatch hold, tool gate) until a person decides. Returns false
   * when the notice was already announced; this is the only deduplication.
   */
  private publishLaneNotice(
    agentId: string,
    source: LaneAdmissionSource,
    notice: AgentActionNotice,
  ): boolean {
    const tracked = this.agents.get(agentId);
    if (!tracked) return false;
    if (!announceLaneNotice(tracked, source, notice)) return false;
    this.logger.warn('[AgentProcessManager] Lane admission notice', {
      agentId,
      source,
      action: notice.action,
      reason: notice.reason,
      measured: notice.measured,
      limit: notice.limit,
    });
    const parentText = this.laneNoticeParentText(agentId, tracked, notice);
    this.events.emit('agent:action-notice', {
      info: tracked.info,
      notice,
      text: parentText,
    });
    void this.deliverLaneNoticeToParent(
      agentId,
      tracked,
      source,
      notice,
      parentText,
    );
    return true;
  }

  private async deliverLaneNoticeToParent(
    agentId: string,
    tracked: TrackedAgent,
    source: LaneAdmissionSource,
    notice: AgentActionNotice,
    text: string,
    attempt = 0,
  ): Promise<void> {
    const stillCurrent = () => {
      const current = tracked.laneAdmission?.[source];
      return (
        !this.disposing &&
        this.agents.get(agentId) === tracked &&
        tracked.info.status !== 'stopped' &&
        current?.action === notice.action &&
        current.reason === notice.reason
      );
    };
    if (!stillCurrent()) return;
    try {
      const result = await this.laneCompletion.notifyActionNotice(
        tracked.info,
        notice,
        text,
      );
      if (result !== 'failed') return;
    } catch (error: unknown) {
      this.logger.error(
        '[AgentProcessManager] Lane notice delivery failed',
        error instanceof Error ? error : new Error(String(error)),
      );
    }
    const delay = LANE_NOTICE_RETRY_DELAYS_MS[attempt];
    if (delay === undefined || !stillCurrent()) return;
    const timer = this.unrefTimer(
      setTimeout(() => {
        this.laneNoticeRetryTimers.delete(timer);
        void this.deliverLaneNoticeToParent(
          agentId,
          tracked,
          source,
          notice,
          text,
          attempt + 1,
        );
      }, delay),
    );
    this.laneNoticeRetryTimers.add(timer);
  }

  /**
   * The tool gate for one lane: the current Ptah notice while the lane is
   * paused, otherwise undefined. Shared by `runSdk` lanes and Ptah CLI lanes
   * that spawn through the registry with an already-reserved agent id.
   */
  laneToolGateFor(agentId: string): LaneToolGate {
    return () => {
      const current = this.agents.get(agentId);
      return current && isLanePaused(current)
        ? currentLaneNotice(current)
        : undefined;
    };
  }

  /**
   * Parent copy for a notice. A pause without a verified tool gate keeps the
   * monitor and its trigger and adds that the CLI may still run tools.
   */
  private laneNoticeParentText(
    agentId: string,
    tracked: TrackedAgent,
    notice: AgentActionNotice,
  ): string {
    if (notice.actor === 'ptah-budget' && notice.action === 'asked-handoff')
      return formatBudgetAskNotice(notice, agentId);
    if (notice.action !== 'paused')
      return formatAgentActionNotice(notice, { id: agentId });
    if (tracked.sdkHandle?.honorsLaneToolGate)
      return formatBudgetPauseNotice(notice, agentId);
    return formatLaneToolGateUnavailable(notice, agentId);
  }

  /**
   * Spawn a new CLI agent process.
   * Synchronous admission installs the starting record before detection,
   * validation, preflight, and the SDK launch yield to asynchronous work.
   */
  async spawn(
    request: SpawnAgentRequest,
    force?: boolean,
  ): Promise<SpawnAgentResult> {
    const ticket = this.beginSpawn(request);
    return this.executeSpawn(ticket, request, force);
  }

  beginSpawn(request: SpawnAgentRequest): SpawnAdmission {
    this.checkPiAdmission(request);
    laneNativeConnection(request);
    const maxConcurrent = this.spawnEnvironment.maxConcurrentAgents();
    if (this.getRunningCount() + this.spawning >= maxConcurrent) {
      throw new AgentCapacityError(
        `Maximum concurrent agent limit reached (${maxConcurrent}). ` +
          `Stop a running agent before spawning a new one. ` +
          `Running agents: ${this.getRunningAgentIds().join(', ')}`,
      );
    }
    const agentId = AgentId.create();
    const startedAt = new Date().toISOString();
    const tracked = startingAgent({
      agentId,
      // The selected CLI is not known until asynchronous detection completes.
      // This provisional value is replaced before the lane becomes running.
      cli: request.cli ?? 'codex',
      cliDetectionPending: !request.cli && !request.ptahCliId,
      task: request.task,
      workingDirectory:
        AgentSpawnEnvironment.piCall?.card?.folder ??
        request.workingDirectory ??
        this.spawnEnvironment.workspaceRoot(),
      taskFolder: request.taskFolder,
      deliverables: request.deliverables,
      parentSessionId: request.parentSessionId,
      status: 'starting',
      startedAt,
    });
    const pi = AgentSpawnEnvironment.piCall;
    if (pi) this.piSpawnCalls.set(tracked, pi);
    tracked.provisionalCli = !request.cli && !request.ptahCliId;
    tracked.externalOwner = request.externalOwner;
    this.agents.set(agentId, tracked);
    this.events.emit('agent:lane-run-started', {
      agentId,
      turnSeq: 1,
      workingDirectory: tracked.info.workingDirectory,
      phaseKind: request.phase?.kind,
      taskKind: request.taskKind,
    });
    AgentSpawnEnvironment.outsidePiCall(() =>
      armSpawnAdmissionWatchdog(tracked, () => {
        this.failSpawn(
          { agentId, startedAt },
          new Error('Lane did not start within 120 s'),
        );
      }),
    );
    const ticket: SpawnAdmission = { agentId, startedAt };
    AgentSpawnEnvironment.captureSpawnAdmission(ticket);
    return ticket;
  }

  markSpawnReplied(ticket: SpawnAdmission): boolean {
    const tracked = this.agents.get(ticket.agentId);
    if (
      tracked?.info.status === 'starting' &&
      tracked.info.startedAt === ticket.startedAt
    ) {
      tracked.spawnReplied = true;
      return true;
    }
    return false;
  }

  /**
   * Throws once `ticket` no longer awaits its launch, e.g. after stop(), and
   * revokes the lane token that setup can issue after that stop. Callers that
   * handle a failed setup use it, so the setup error stays the one reported.
   */
  assertSpawnNotStopped(ticket: SpawnAdmission): void {
    const tracked = this.agents.get(ticket.agentId);
    if (
      tracked?.info.status === 'starting' &&
      tracked.info.startedAt === ticket.startedAt
    )
      return;
    // Setup can issue a lane token after stop() revoked the subject.
    this.mcpCredentials?.revokeSubject(ticket.agentId);
    throw new Error(`Spawn stopped before launch: ${ticket.agentId}`);
  }

  /**
   * The launch check: {@link assertSpawnNotStopped}, then a refusal while a
   * desktop grant is active or pending. Handle builders (the Ptah CLI path)
   * call it right before the SDK query starts.
   */
  assertSpawnActive(ticket: SpawnAdmission): void {
    this.assertSpawnNotStopped(ticket);
    assertNoDesktopGrantAtLaunch();
  }

  async executeSpawn(
    ticket: SpawnAdmission,
    request: SpawnAgentRequest,
    force?: boolean,
  ): Promise<SpawnAgentResult> {
    const tracked = this.agents.get(ticket.agentId);
    if (!tracked || tracked.info.startedAt !== ticket.startedAt) {
      throw new Error(`Spawn admission not found: ${ticket.agentId}`);
    }
    try {
      return await AgentSpawnEnvironment.withSpawnAdmission(
        ticket,
        async () => {
          if (this.piSpawnCalls.get(tracked) !== AgentSpawnEnvironment.piCall)
            throw new Error('Pi lane admission context changed');
          this.checkPiAdmission(request, force);
          await AgentSpawnEnvironment.outsidePiCall(() =>
            this.memoryGate.wait(tracked, force),
          );
          this.checkPiAdmission(request, force);
          ticket.waitingForMemory =
            (tracked as TrackedAgent & { _enteredQueue?: boolean })
              ._enteredQueue ?? false;
          if (tracked.info.status !== 'starting') {
            throw new Error('Lane stopped before spawn');
          }
          // The entry check ran when the spawn was requested; the limit gate
          // and the memory queue can hold it until a grant has started.
          assertNoDesktopGrantAtLaunch();
          this.spawnLaunchTimes.set(tracked, new Date().toISOString());
          AgentSpawnEnvironment.outsidePiCall(() =>
            armSpawnAdmissionWatchdog(tracked, () => {
              this.failSpawn(
                ticket,
                new Error('Lane did not start within 120 s'),
              );
            }),
          );
          return this.doSpawn(request, ticket);
        },
      );
    } catch (error: unknown) {
      this.failSpawn(ticket, error);
      throw error;
    }
  }

  failSpawn(ticket: SpawnAdmission, error: unknown): void {
    if (AgentSpawnEnvironment.piCall)
      return AgentSpawnEnvironment.outsidePiCall(() =>
        this.failSpawn(ticket, error),
      );
    const tracked = this.agents.get(ticket.agentId);
    if (
      !tracked ||
      tracked.info.status !== 'starting' ||
      tracked.info.startedAt !== ticket.startedAt
    )
      return;
    clearTimeout(tracked.admissionTimer);
    tracked.info.waitingForMemory = false;
    this.mcpCredentials?.revokeSubject(ticket.agentId);
    this.outputBuffer.discard(ticket.agentId);
    if (!tracked.spawnReplied) {
      const completedAt = new Date().toISOString();
      tracked.info = {
        ...tracked.info,
        status: 'failed',
        completedAt,
        lastActivityAt: completedAt,
      };
      tracked.stderrBuffer =
        error instanceof Error ? error.message : String(error);
      tracked.hasExited = true;
      this.agents.delete(ticket.agentId);
      return;
    }
    const completedAt = new Date().toISOString();
    const failure =
      this.piSpawnCalls.has(tracked) &&
      error instanceof Error &&
      error.name === 'PiLaneLeaseError'
        ? { lastError: error.message }
        : {};
    tracked.info = {
      ...tracked.info,
      ...failure,
      status: 'failed',
      completedAt,
      lastActivityAt: completedAt,
    };
    tracked.stderrBuffer =
      error instanceof Error ? error.message : String(error);
    tracked.hasExited = true;
    // The spawn already replied with an acknowledgement (the caller's
    // ptah_agent_spawn result carries no error), so a push-only parent has
    // no other way to learn this lane never ran a turn. Signal the failed
    // terminal completion through the normal path.
    if (isPreTurnRefusal(error)) {
      this.logger.warn(
        '[AgentProcessManager] Spawn refused before its first turn; signaling a failed completion',
        { agentId: ticket.agentId, error: tracked.stderrBuffer },
      );
    }
    this.signalLaneCompletion(tracked);
    this.events.emit('agent:exited', tracked.info);
    this.scheduleCleanup(ticket.agentId);
  }

  /** The starting record reserves the slot for this unlocked pipeline.
   * Runs UNLOCKED and does NOT re-check the concurrent limit — the caller
   * already owns the reserved starting record from {@link beginSpawn}.
   */
  private async doSpawn(
    request: SpawnAgentRequest,
    ticket: SpawnAdmission,
  ): Promise<SpawnAgentResult> {
    const timing = new SpawnStepTiming();
    let timedCli: CliType | null = request.cli ?? null;
    let timedAgentId: string | null = null;
    let outcome: 'ok' | 'error' = 'error';
    try {
      this.logger.info('[AgentProcessManager] Spawn request received', {
        requestedCli: request.cli ?? 'auto-detect',
        task:
          request.task.substring(0, 120) +
          (request.task.length > 120 ? '...' : ''),
        model: request.model,
        timeout: request.timeout,
        files: request.files?.length ?? 0,
        taskFolder: request.taskFolder,
      });
      const cli = request.cli ?? (await this.spawnEnvironment.preferredCli());
      timedCli = cli;
      if (!cli) {
        throw new Error(
          'No CLI agent available. Install Codex CLI, Copilot, or Ptah CLI ' +
            'and authenticate before using agent orchestration.',
        );
      }

      laneNativeConnection(request);
      const nativeConnectionId = this.resolveLaneConnection({
        ...request,
        cli,
      });
      if (request.resumeSessionId && isCodexLane(cli)) {
        await this.assertCodexResume(cli, request.resumeSessionId);
      }
      this.logger.info('[AgentProcessManager] CLI resolved', {
        resolvedCli: cli,
        source: request.cli ? 'user-specified' : 'auto-detected',
      });
      const detection = await this.cliDetection.getDetection(cli);
      timing.mark('detectionMs');
      if (!detection || !detection.installed) {
        this.logger.error('[AgentProcessManager] CLI not installed', {
          cli,
          detection: detection
            ? {
                installed: detection.installed,
                path: detection.path,
                version: detection.version,
              }
            : 'no detection result',
        });
        throw new Error(
          `${cli} CLI is not installed. Install it and run authentication before using.`,
        );
      }
      const adapter = this.cliDetection.getAdapter(cli);
      if (!adapter) {
        throw new Error(`No adapter registered for CLI: ${cli}`);
      }
      const limitedLaneRefusal = limitedChildLaneRefusal(
        cli,
        request.limitedByChild === true ||
          previousResumeRecord(
            this.agents.values(),
            cli,
            request.resumeSessionId,
          )?.limitedByChild === true,
        request.permission,
      );
      if (limitedLaneRefusal) throw new Error(limitedLaneRefusal);
      // Images reach a resumed first turn only where the adapter declares it;
      // any other adapter would drop them silently.
      if (
        request.turnImages?.length &&
        adapter.capabilities().turnInput?.images.onResume !== true
      ) {
        throw new Error(
          `${adapter.displayName} cannot take images when it resumes.`,
        );
      }
      // Validate explicit policy before any adapter process or SDK run exists.
      const effectivePolicy = this.spawnEnvironment.resolveLanePolicy(
        adapter,
        request,
      );
      // The resolved EFFECTIVE permission, not just the raw request: a parent
      // ceiling, a saved lane default, or the legacy Codex sandbox setting can
      // resolve to 'plan' even when the request itself never said so. The MCP
      // schema and execute_code boundaries already refuse an explicit
      // `permission: 'plan'` request with deliverables; this is the
      // authoritative check that also catches a plan resolved indirectly,
      // before any adapter process or SDK handle starts.
      const effectiveDeliverablesRefusal = laneDeliverablesPlanRefusal({
        permission: effectivePolicy.requested?.permission,
        deliverables: request.deliverables,
      });
      if (effectiveDeliverablesRefusal !== undefined) {
        throw new Error(effectiveDeliverablesRefusal);
      }

      this.logger.info('[AgentProcessManager] Adapter resolved', {
        cli,
        detectedVersion: detection.version,
        detectedPath: detection.path,
      });
      // D-016's visible diagnostic: the user's own gateway reaches the lane
      // base. Reported, never removed.
      const ambientRouting = laneAmbientRoutingNotice();
      const routingScope = `${cli} lane base`;
      if (
        ambientRouting &&
        shouldReportAmbientRouting(ambientRouting, routingScope)
      ) {
        this.logger.warn(
          `[AgentProcessManager] ${describeAmbientRouting(ambientRouting, routingScope)}`,
          { cli, host: ambientRouting.host, source: ambientRouting.source },
        );
      }
      const workingDirectory =
        AgentSpawnEnvironment.piCall?.card?.folder ??
        request.workingDirectory ??
        this.spawnEnvironment.workspaceRoot();
      await this.spawnEnvironment.validateWorkingDirectory(workingDirectory);
      // Resolved before the preflight so a refused route leaves nothing behind.
      const accountAdmission = await this.laneAccountAdmission(
        request,
        cli,
        workingDirectory,
      );
      timing.mark('validationMs');
      // AFTER validation, BEFORE the process exists. `workingDirectory` may be a
      // sub-package of a monorepo (E14) — the preflight resolves it to the
      // workspace root, which is where every CLI-discoverable directory lives.
      await this.spawnEnvironment.runHarnessPreflight(workingDirectory);
      timing.mark('preflightMs');
      const mcpPort =
        request.attachMcp !== false && adapter.supportsMcp !== false
          ? await this.spawnEnvironment.mcpPort()
          : undefined;
      timing.mark('mcpPortMs');
      // A gate that turns the resume into a fresh handoff drops the session id, so
      // the mark of the previous lane is read first and travels with the request.
      const previousLimited = request.resumeSessionId
        ? previousResumeRecord(
            this.agents.values(),
            cli,
            request.resumeSessionId,
          )?.limitedByChild === true
        : false;
      const gated = request.resumeSessionId
        ? await this.gateResume(request.task, request.resumeSessionId, cli)
        : undefined;
      timing.mark('resumeGateMs');
      const pi = AgentSpawnEnvironment.piCall;
      const checkPiLaunch = () => {
        if (!pi) return;
        AgentSpawnEnvironment.rejectPiHostChoices(request, true);
        if (pi.card) AgentSpawnEnvironment.checkPiOptions(pi.card, request);
        const targetId = gated?.resumeSessionId;
        if (request.resumeSessionId !== targetId)
          throw new Error('Pi resume target changed');
        const actual = {
          action: targetId ? ('resume' as const) : ('spawn' as const),
          owner: request.parentSessionId,
          target: adapter.name,
          targetId,
          folder: workingDirectory,
          instruction: gated?.task ?? request.task,
          permission: effectivePolicy.requested?.permission,
          network: effectivePolicy.requested?.network,
        };
        AgentSpawnEnvironment.checkPiTarget(pi, actual);
        if (targetId) {
          const latest = laneRecordsForSession(
            this.agents.values(),
            targetId,
          ).at(-1)?.info;
          AgentSpawnEnvironment.checkPiTarget(pi, {
            ...actual,
            owner: latest?.parentSessionId,
            target: latest?.cli,
            folder: latest?.workingDirectory,
            permission: latest?.effectivePolicy?.permission,
            network: latest?.effectivePolicy?.network,
          });
        }
      };
      checkPiLaunch();
      const result = await this.doSpawnSdk(
        {
          // Only a real resume keeps the stored run and its reference. A fresh
          // handoff is a new run, so the old reference is not forwarded (the
          // binding checkpoint would refuse the new run as `invalid-bound`).
          accountReference: gated?.resumeSessionId
            ? gated.accountReference
            : undefined,
          accountAdmission:
            this.boundLaneAdmission(request, cli, gated, workingDirectory) ??
            accountAdmission,
          accountBindings: adapter.accountBindings,
          resumeDecision: gated?.resumeDecision,
          originalTask: gated?.originalTask,
          checkResumeOwner: gated?.checkResumeOwner,
          runSdk: (options) => {
            checkPiLaunch();
            // Detection, validation, preflight, the MCP port and the resume
            // gate await after the check in executeSpawn. doSpawnSdk calls
            // this inside its try, so a refusal removes the instruction
            // files and revokes the lane token.
            assertNoDesktopGrantAtLaunch();
            if (pi) {
              if (
                !pi.card ||
                options.permission !== pi.card.effectiveMode ||
                options.network !== (pi.card.network ? 'allow' : 'deny') ||
                options.task !==
                  withLanePlanModeInstruction(
                    pi.card.instruction,
                    pi.card.effectiveMode,
                  ) ||
                AgentSpawnEnvironment.piFolder(options.workingDirectory) !==
                  pi.card.folder ||
                options.resumeSessionId !== pi.card.targetId ||
                this.cliDetection.getAdapter(cli) !== adapter
              )
                throw new Error('Pi adapter launch parameters changed');
              AgentSpawnEnvironment.checkPiOptions(pi.card, {
                model: request.model === undefined ? undefined : options.model,
                modelTier: request.modelTier,
                effort:
                  request.effort === undefined
                    ? undefined
                    : options.reasoningEffort,
                role: options.role?.name,
                files: options.files,
                deliverables: options.deliverables,
                taskFolder: options.taskFolder,
                timeout: request.timeout,
              });
              this.spawnEnvironment.resolveLanePolicy(adapter, request);
              AgentSpawnEnvironment.consumePiInstruction(pi);
              return AgentSpawnEnvironment.outsidePiCall(() =>
                adapter.runSdk({
                  ...options,
                  checkLaunch: assertNoDesktopGrantAtLaunch,
                }),
              );
            }
            // The adapter awaits again before its process or SDK call starts
            // and calls `checkLaunch` right before that start.
            return adapter.runSdk({
              ...options,
              checkLaunch: assertNoDesktopGrantAtLaunch,
            });
          },
          request: {
            ...request,
            ...(nativeConnectionId && { nativeConnectionId }),
            ...(gated ? { resumeSessionId: gated.resumeSessionId } : {}),
            ...(previousLimited ? { limitedByChild: true as const } : {}),
            permission: effectivePolicy.requested?.permission,
            network: effectivePolicy.requested?.network,
          },
          task: gated?.task ?? request.task,
          workingDirectory,
          cli,
          displayName: adapter.displayName,
          roleChannel: adapter.roleChannel,
          binaryPath: detection.path,
          mcpPort,
          expectsMcp:
            request.attachMcp !== false && adapter.supportsMcp !== false,
          cliVersion: detection.version,
          effectivePolicy,
          requestedPolicy: {
            permission: request.permission,
            network: request.network,
          },
        },
        timing,
        (id) => {
          timedAgentId = id;
        },
        ticket,
      );
      outcome = 'ok';
      return result;
    } finally {
      this.logger.info('[AgentProcessManager] spawn step timing', {
        cli: timedCli,
        agentId: timedAgentId,
        outcome,
        ...timing.result(),
      });
    }
  }

  /**
   * Admission for a Claude lane whose session is bound to a named account
   * (D27), derived from the authoritative stored binding and the requested
   * working directory, never from the workspace default.
   *
   * - True resume: the stored run is reused, so no second run binding or
   *   lease is created. The caller's selection is forwarded unchanged
   *   (`omitted` when absent), so the adapter can refuse an explicit
   *   selection of another account or of ambient with `conflict`.
   * - Fresh handoff (context or idle limit): a NEW run on the bound profile.
   *   No session is resumed, so the adapter has no stored binding to compare
   *   against; an explicit selection of another account or of ambient is
   *   refused here with `conflict`.
   */
  private boundLaneAdmission(
    request: SpawnAgentRequest,
    cli: CliType,
    gated: GatedResume | undefined,
    workingDirectory: string,
  ): ClaudeAccountAdmissionRequest | undefined {
    const reference = gated?.accountReference;
    if (cli !== 'claude' || !reference) return undefined;
    if (gated.resumeSessionId) {
      return {
        provider: 'claude',
        scope: 'lane',
        selection: request.accountSelection ?? { kind: 'omitted' },
        operationId: randomUUID(),
        runId: reference.accountBinding.runId,
        workingDirectory,
      };
    }
    const profileId = reference.accountBinding.profileId;
    const selected = request.accountSelection;
    if (
      selected?.kind === 'ambient' ||
      (selected?.kind === 'named' && selected.profileId !== profileId)
    ) {
      throw new LaneAccountResumeError('conflict');
    }
    return {
      provider: 'claude',
      scope: 'lane',
      selection: { kind: 'named', profileId },
      operationId: randomUUID(),
      runId: randomUUID(),
      workingDirectory,
    };
  }

  /**
   * Account route for a Claude lane (TASK_2026_719 B14). Explicit named is
   * admitted; explicit ambient is today's route; omitted follows the
   * workspace's stored lane selection. A resume with no explicit selection
   * keeps the account stored with its session, so it does not read the stored
   * workspace selection. No reader means ambient. A reader failure refuses
   * with `unavailable-storage` and never falls back to ambient. Other CLIs get
   * no admission.
   */
  private async laneAccountAdmission(
    request: SpawnAgentRequest,
    cli: CliType,
    workingDirectory: string,
  ): Promise<ClaudeAccountAdmissionRequest | undefined> {
    if (cli !== 'claude') return undefined;
    const explicit = request.accountSelection;
    let selection: ProviderAccountSelection | undefined;
    if (explicit && explicit.kind !== 'omitted') {
      if (explicit.kind === 'named') selection = explicit;
    } else if (!request.resumeSessionId && this.accountSelections) {
      let stored: {
        readonly profileId: string | null;
        readonly revision?: number;
      };
      const workspaceRoot = this.spawnEnvironment.workspaceRoot();
      try {
        stored = await this.accountSelections.readStoredSelection(
          workspaceRoot,
          'lane',
        );
        if (stored.revision === -1) {
          const mainRoot = worktreeMainRoot(workspaceRoot);
          if (mainRoot !== null && mainRoot !== workspaceRoot) {
            stored = await this.accountSelections.readStoredSelection(
              mainRoot,
              'lane',
            );
          }
        }
      } catch (error: unknown) {
        // Not swallowed: the spawn is refused. Only the error class name is
        // logged; store messages can carry paths.
        this.logger.warn(
          '[AgentProcessManager] Stored lane account selection unreadable',
          { errorName: error instanceof Error ? error.name : typeof error },
        );
        throw new LaneAccountResumeError('unavailable-storage');
      }
      if (stored.profileId !== null) {
        selection = { kind: 'named', profileId: stored.profileId };
      }
    }
    if (!selection) return undefined;
    return {
      provider: 'claude',
      scope: 'lane',
      selection,
      operationId: randomUUID(),
      runId: randomUUID(),
      workingDirectory,
    };
  }

  private assertResumeOwnerNotPaused(
    cli: CliType,
    resumeSessionId: string,
  ): void {
    for (const tracked of this.agents.values()) {
      const { info } = tracked;
      if (info.cli !== cli || info.cliSessionId !== resumeSessionId) continue;
      if (info.status !== 'running' && info.status !== 'starting') continue;
      const notice = isLanePaused(tracked)
        ? currentLaneNotice(tracked)
        : undefined;
      if (notice)
        throw new AgentLanePausedError(
          `${formatBudgetPauseNotice(notice, info.agentId)} Resume is refused while that lane is paused.`,
        );
    }
  }

  /** Check before detection and before the resume gate can create a fresh handoff. */
  async assertCodexResume(
    cli: 'codex' | 'codex-api',
    threadId: string,
  ): Promise<void> {
    for (const { info } of laneRecordsForSession(
      this.agents.values(),
      threadId,
    )) {
      checkCodexResumeRecord(cli, info);
    }
    const adapter: CodexResumeAdapter | undefined =
      this.cliDetection.getAdapter(cli);
    if (!adapter?.readCodexResumeIdentity) {
      if (cli === 'codex-api') throw new CodexProviderResumeError();
      return;
    }
    // degradation-audit: reported - an unreadable identity is refused below with the fixed provider message.
    const identity = await adapter
      .readCodexResumeIdentity(threadId)
      .catch(() => undefined);
    if (
      !identity ||
      identity.threadId !== threadId ||
      (cli === 'codex-api'
        ? identity.providerId !== 'codex-api' ||
          identity.apiTransport !== 'env-key'
        : identity.providerId !== 'openai-codex' ||
          identity.apiTransport !== undefined)
    ) {
      throw new CodexProviderResumeError();
    }
  }

  /** Check the session even when a caller supplies a separate source agent or a model. */
  private resolveLaneConnection(
    input: Pick<
      SpawnAgentRequest,
      | 'nativeConnectionId'
      | 'resumeSessionId'
      | 'resumedFromAgentId'
      | 'ptahCliId'
    > & { cli: CliType },
  ): AgentProcessInfo['nativeConnectionId'] {
    const { cli, resumeSessionId, resumedFromAgentId } = input;
    const previous = previousResumeRecord(
      this.agents.values(),
      cli,
      resumeSessionId,
    );
    const source = resumedFromAgentId
      ? this.findAgentInfo(resumedFromAgentId)
      : undefined;
    if (resumeSessionId && source && isCodexLane(cli))
      checkCodexResumeRecord(cli, source);
    const id = laneNativeConnection(input, previous ?? source);
    if (previous && source)
      laneNativeConnection({ cli, nativeConnectionId: id }, source);
    if (resumeSessionId && !previous) {
      const other = laneRecordsForSession(
        this.agents.values(),
        resumeSessionId,
      ).at(-1)?.info;
      if (
        id === 'gemini-api' ||
        other?.cli === 'antigravity' ||
        (other && cli === 'antigravity')
      ) {
        throw new Error(
          'Cannot verify the native connection for this session.',
        );
      }
    }
    return id;
  }

  resumeRecord(resumeSessionId: string, cli?: CliType) {
    const records = laneRecordsForSession(
      this.agents.values(),
      resumeSessionId,
    );
    const latest = (
      cli ? records.filter((record) => record.info.cli === cli) : records
    ).at(-1)?.info;
    return latest
      ? {
          cli: latest.cli,
          ...(latest.nativeConnectionId && {
            nativeConnectionId: latest.nativeConnectionId,
          }),
          ...(latest.ptahCliId && { ptahCliId: latest.ptahCliId }),
          ...(latest.limitedByChild && { limitedByChild: true as const }),
          ...(latest.unrestrictedByChild && {
            unrestrictedByChild: true as const,
          }),
          ...(latest.model && { model: latest.model }),
          ...(latest.quotaOwner && { quotaOwner: latest.quotaOwner }),
          ...laneAccountFields(latest),
          routeFacts: latest.routeFacts ?? null,
        }
      : null;
  }

  private async gateResume(
    task: string,
    resumeSessionId: string,
    cli: CliType,
    piPreview = false,
  ): Promise<GatedResume> {
    const checkResumeOwner = () =>
      this.assertResumeOwnerNotPaused(cli, resumeSessionId);
    checkResumeOwner();
    const lane = laneRecordsForSession(this.agents.values(), resumeSessionId);
    const latest = lane[lane.length - 1];
    const lastActivityAt = latest
      ? laneLastActivityAt(latest.info)
      : Number.NaN;
    const interruptedByHostRestart =
      latest?.info.stopReason === 'host-restart' &&
      latest.info.status === 'stopped' &&
      latest.info.cliSessionId === resumeSessionId;
    const lastRequestContext = [...lane]
      .reverse()
      .find((tracked) => tracked.info.lastRequestContext !== undefined)
      ?.info.lastRequestContext;
    const gate = await this.resumeGate.evaluate({
      cli,
      cliSessionId: resumeSessionId,
      accountReference: latest ? laneAccountFields(latest.info) : undefined,
      accountBindings: this.cliDetection.getAdapter(cli)?.accountBindings,
      ...(Number.isFinite(lastActivityAt) ? { lastActivityAt } : {}),
      ...(interruptedByHostRestart
        ? {
            interruptedByHostRestart: true,
            hostRestartLaneStartedAt: Date.parse(latest.info.startedAt),
          }
        : {}),
      ...(lastRequestContext ? { lastRequestContext } : {}),
    });
    checkResumeOwner();
    this.logger.info('[AgentProcessManager] Resume gate', {
      cli,
      resumeSessionId,
      decision: gate.decision,
      reason: gate.reason,
      contextTokens: gate.contextTokens,
      source: gate.source,
      idleMs: gate.idleMs,
      recordsHeld: lane.length,
    });
    const sessionKnown = lane.length > 0;
    if (gate.decision === 'resume') {
      return {
        task,
        resumeSessionId,
        checkResumeOwner,
        ...(gate.accountReference
          ? { accountReference: gate.accountReference }
          : {}),
        resumeDecision: {
          decision: 'resumed',
          reason: gate.reason,
          sessionKnown,
        },
      };
    }

    if (piPreview || AgentSpawnEnvironment.piCall)
      throw new Error(
        'Pi cannot resume this lane. A new spawn is needed with fresh approval.',
      );
    // A checkpoint older than the output the lane holds is never carried. An
    // equal time is the checkpoint the lane was restored from, so it is kept.
    const checkpoint = latest
      ? this.outputJournal?.read(latest.info.agentId)
      : undefined;
    const carryOver = collectHandoffCarryOver(
      lane.flatMap((tracked) => tracked.accumulatedSegments),
      checkpoint &&
        checkpointFreshness(checkpoint, latest?.info.outputLostAfter) !==
          'older'
        ? checkpoint
        : undefined,
    );
    const finalText =
      carryOver.finalText || (latest?.stdoutBuffer.trim() ?? '');
    // The chain's first task: a lane that was itself started fresh records
    // it as `originalTask` (its own `task` is the follow-up message), so a
    // second fresh handoff still carries the task the chain began with.
    const first = lane[0]?.info;
    const originalTask = first ? (first.originalTask ?? first.task) : undefined;
    return {
      checkResumeOwner,
      task: buildLaneHandoffTask({
        message: task,
        reason: gate.reason,
        sessionKnown,
        originalTask,
        finalText,
        changedFiles: carryOver.changedFiles,
      }),
      ...(gate.accountReference
        ? { accountReference: gate.accountReference }
        : {}),
      resumeDecision: {
        decision: 'fresh',
        reason: gate.reason,
        sessionKnown,
      },
      ...(originalTask?.trim() ? { originalTask } : {}),
    };
  }

  /**
   * The checks a {@link spawnFromSdkHandle} spawn needs BEFORE its handle is
   * built (TASK_2026_614, E.4 and B-m2). The Ptah CLI path builds and starts
   * its SDK handle in the registry, so by the time `spawnFromSdkHandle` runs
   * the query is already under way; both checks must therefore run here,
   * ahead of `registry.spawnAgent`.
   *
   * - R9.5: a blocked model throws {@link LaneModelBlockedError}. The model is
   *   resolved first, as {@link doSpawnSdk} does: an explicit `model`, else
   *   the verified route model, then the configured model for this CLI. A model left to a
   *   Ptah CLI agent's own provider configuration or tier is resolved inside
   *   the registry and stays unchecked.
   * - R9.1: a `resumeSessionId` goes through the same resume gate as
   *   {@link spawn}. On `fresh` the returned task is the handoff and no resume
   *   id is returned; hand both to the registry, and pass `resumeDecision` and
   *   `originalTask` on to `spawnFromSdkHandle`.
   */
  async prepareSdkHandleSpawn(input: {
    readonly cli: CliType;
    readonly task: string;
    readonly model?: string;
    readonly modelTier?: 'opus' | 'sonnet' | 'haiku';
    readonly resumeSessionId?: string;
    readonly routeFacts?: TrustedSpawnRouteFacts;
  }): Promise<PreparedSdkHandleSpawn> {
    laneNativeConnection(input);
    const laneModel = this.spawnEnvironment.resolveModel(
      input.cli,
      input.model,
      input.modelTier,
      input.routeFacts,
    );
    this.assertLaneModelAllowed(input.cli, laneModel.model);
    if (!input.resumeSessionId) return { task: input.task };
    if (isCodexLane(input.cli))
      await this.assertCodexResume(input.cli, input.resumeSessionId);
    return this.gateResume(input.task, input.resumeSessionId, input.cli);
  }

  /** R9.5: throw {@link LaneModelBlockedError} for a model known to loop. */
  private assertLaneModelAllowed(
    cli: CliType,
    model: string | undefined,
  ): void {
    const blockedModel = findBlockedLaneModel(model);
    if (blockedModel === undefined) return;
    this.logger.warn('[AgentProcessManager] Lane model blocked', {
      cli,
      model,
      blockedModel,
    });
    throw new LaneModelBlockedError(model ?? blockedModel);
  }

  private resumedOwner(
    requested: string | undefined,
    previous: AgentProcessInfo | undefined,
    cli: CliType,
    agentId: AgentId,
  ): string | undefined {
    const parent =
      this.resolvedParentSessions.get(requested ?? '') ?? requested;
    if (previous) {
      this.logger.info(
        '[AgentProcessManager] Current caller sets resume owner',
        {
          agentId,
          cli,
          previousAgentId: previous.agentId,
          parentSessionId: parent,
        },
      );
    }
    if (
      parent &&
      previous?.parentSessionId &&
      parent !== previous.parentSessionId
    ) {
      this.logger.warn(
        '[AgentProcessManager] Explicit resume owner differs from prior owner',
        {
          cli,
          previousAgentId: previous.agentId,
          previousParentSessionId: previous.parentSessionId,
          requestedParentSessionId: parent,
        },
      );
    }
    // A resumed run belongs only to its current caller, never the old run.
    return parent;
  }

  /**
   * Spawn an SDK-based agent using adapter.runSdk() instead of child_process.spawn().
   * SDK agents have process: null and use AbortController for cancellation.
   */
  private async doSpawnSdk(
    options: SdkSpawnOptions,
    timing?: SpawnStepTiming,
    onAgentId?: (id: string) => void,
    ticket?: SpawnAdmission,
  ): Promise<SpawnAgentResult> {
    const {
      runSdk,
      request,
      task,
      workingDirectory,
      cli,
      displayName,
      roleChannel,
      binaryPath,
      mcpPort,
      expectsMcp,
      cliVersion,
      resumeDecision,
      originalTask,
    } = options;
    const agentId = ticket?.agentId ?? AgentId.create();
    onAgentId?.(agentId);
    const startedAt = ticket?.startedAt ?? new Date().toISOString();
    const previous = previousResumeRecord(
      this.agents.values(),
      cli,
      request.resumeSessionId,
    );
    const laneModel = this.spawnEnvironment.resolveModel(
      cli,
      request.model,
      request.modelTier,
      request.routeFacts,
    );
    const resolvedModel = laneModel.model;
    // R9.5: refuse a model known to loop before anything is started — no
    // record, no event, no adapter call.
    this.assertLaneModelAllowed(cli, resolvedModel);
    const roleDefinition = request.roleDefinition;
    const phaseKind = request.phase?.kind ?? previous?.phaseKind;
    const routeFacts: TrustedSpawnRouteFacts | undefined = request.routeFacts;
    const laneEffort = this.spawnEnvironment.resolveReasoningEffort(cli, {
      effort: request.effort,
      // A routed effort belongs to the routed model, not to a replacement.
      routedEffort:
        routeFacts?.spawnRoutingPolicy === 'off' ||
        (request.model !== undefined && request.model !== routeFacts?.model)
          ? undefined
          : routeFacts?.routedEffort,
      roleName: roleDefinition?.name,
      phaseKind,
      nativeEfforts: this.cliDetection.nativeEfforts(cli, resolvedModel),
    });
    const spawnSettings = {
      ...(request.nativeConnectionId === 'gemini-api' && {
        nativeConnectionId: request.nativeConnectionId,
      }),
      model: resolvedModel,
      modelSource: laneModel.source,
      spawnEffort: {
        requested: laneEffort.requested ?? null,
        sent: laneEffort.effort ?? null,
        source: laneEffort.fromRoute
          ? 'route'
          : (OUTCOME_EFFORT_SOURCES[laneEffort.step - 1] ?? 'none'),
        provenance: laneEffort.provenance,
        disposition: laneEffort.disposition,
      },
      ...(routeFacts && { routeFacts }),
    };
    // A resume keeps the limit of the lane record it continues.
    const limitedByChild =
      request.limitedByChild === true || previous?.limitedByChild === true;
    const laneBudgets = isCodexLane(cli)
      ? this.spawnEnvironment.resolveLaneBudgets()
      : undefined;
    const roleStamp: AgentRoleStamp | undefined = roleDefinition
      ? { role: roleDefinition.name, roleDelivery: 'preamble', roleChannel }
      : undefined;
    const info: AgentProcessInfo & LaneAccountBindingFields = {
      ...options.accountReference,
      agentId,
      cli,
      task: request.task,
      workingDirectory,
      taskFolder: request.taskFolder,
      deliverables: request.deliverables,
      status: 'running',
      startedAt,
      turnSeq: 1,
      parentSessionId: this.resumedOwner(
        request.parentSessionId,
        previous,
        cli,
        agentId,
      ),
      ...(limitedByChild ? { limitedByChild: true } : {}),
      ...(!limitedByChild &&
      (request.unrestrictedByChild === true ||
        previous?.unrestrictedByChild === true)
        ? { unrestrictedByChild: true }
        : {}),
      ...this.resumedFromField(request.resumedFromAgentId, cli, previous),
      displayName,
      ...spawnSettings,
      ...(request.resumeSessionId
        ? { cliSessionId: request.resumeSessionId }
        : {}),
      ...(originalTask !== undefined ? { originalTask } : {}),
      ...roleStamp,
      taskKind: request.taskKind,
      routingSource: request.routingSource,
      potentialCapabilities: this.cliDetection
        .getAdapter(cli)
        ?.capabilities(options.effectivePolicy?.requested?.permission),
      // Flat policy, not the `translateLaneSpawnPolicy` wrapper: the
      // formatter and `SystemCliLaneResumer` read `permission` directly.
      effectivePolicy: options.effectivePolicy?.requested,
      requestedPolicy: options.requestedPolicy,
      ...(phaseKind ? { phaseKind } : {}),
    };

    const scopedInfo = stampWorkspaceKey(info, this.spawnEnvironment, previous);
    this.logger.info('[AgentProcessManager] Spawning SDK agent', {
      agentId,
      cli,
      workingDirectory,
      model: resolvedModel,
      role: roleStamp?.role,
      roleChannel: roleStamp?.roleChannel,
    });

    // R2.5: one line per spawn naming the model and effort and what produced
    // each. Codex lanes add the binary version and the state of the lane's
    // config prefix; the line is re-emitted if Codex rejects that prefix.
    // Logged BEFORE `runSdk` on purpose, so a spawn that fails still leaves
    // its policy in the log: `prefixKeys: 'applied'` therefore means "the
    // prefix keys are passed to the adapter", not "Codex accepted them". A
    // rejection is reported afterwards by the `dropped (config rejected)` line.
    const lanePolicy = {
      agentId,
      cli,
      requestedModel: requestedModelForLog(request.model),
      requestedTier: request.modelTier ?? 'none',
      requestedEffort: request.effort ?? 'none',
      routingSource: request.routingSource ?? 'none',
      model: resolvedModel ?? 'cli-default',
      modelSource: laneModel.source,
      effort: laneEffort.effort ?? 'cli-default',
      effortStep: laneEffort.step,
      ...(laneEffort.ignored.length > 0
        ? {
            // Bounded: an ignored value is unvalidated setting or request text.
            ignoredEfforts: laneEffort.ignored.map(
              (entry) =>
                `step ${entry.step}: ${String(entry.value).slice(0, 32)}`,
            ),
          }
        : {}),
      ...(isCodexLane(cli)
        ? {
            detectedCliVersion: cliVersion ?? 'unknown',
            prefixKeys: 'applied',
          }
        : {}),
    };
    this.logger.info('[AgentProcessManager] Lane policy', lanePolicy);

    let admittedReference = options.accountReference;
    let admittedSdkSessionId: string | undefined;
    let sdkHandle: SdkHandle;
    let issuedMcpToken: string | undefined;
    const laneMcpCapability = laneMcpTokenCapability(
      cli,
      options.effectivePolicy?.requested?.permission,
      limitedByChild,
    );
    const startupAbort = new AbortController();
    try {
      if (ticket) {
        const admitted = this.agents.get(agentId);
        if (!admitted || admitted.info.status !== 'starting') {
          throw new Error(`Spawn stopped before launch: ${agentId}`);
        }
        admitted.startupAbort = startupAbort;
        // An acknowledged spawn can write an outcome even if runSdk throws.
        admitted.info = {
          ...admitted.info,
          ...spawnSettings,
          cli,
          taskKind: info.taskKind,
          routingSource: info.routingSource,
        };
      }
      const mcpToken =
        mcpPort && laneMcpCapability
          ? issueLaneMcpToken(
              this.mcpCredentials,
              this.logger,
              agentId,
              workingDirectory,
              laneMcpCapability,
              request.phase,
            )
          : undefined;
      issuedMcpToken = mcpToken || undefined;
      options.checkResumeOwner?.();
      sdkHandle = await runSdk({
        ...(request.nativeConnectionId && {
          nativeConnectionId: request.nativeConnectionId,
        }),
        laneToolGate: this.laneToolGateFor(agentId),
        ...options.accountReference,
        ...(info.parentSessionId
          ? { parentSessionId: info.parentSessionId }
          : {}),
        // Claude adapter field (`ClaudeCliCommandOptions`); set for Claude only.
        ...(options.accountAdmission
          ? { accountAdmission: options.accountAdmission }
          : {}),
        // Claude adapter field: a lane that a limited child starts follows its table.
        ...(limitedByChild ? { limitedByChild: true } : {}),
        // Claude adapter field: images of a cold resume's first turn.
        ...(request.turnImages?.length
          ? { turnImages: request.turnImages }
          : {}),
        onAccountBinding: async (reference, sdkSessionId) => {
          const snapshot = snapshotLaneAccountReference(reference);
          if (!snapshot || !options.accountBindings)
            throw new LaneAccountResumeError('unavailable-storage');
          if (
            admittedReference &&
            JSON.stringify(admittedReference) !== JSON.stringify(snapshot)
          ) {
            throw new LaneAccountResumeError('invalid-bound');
          }
          await options.accountBindings.persistReference(
            snapshot,
            sdkSessionId,
          );
          admittedReference = snapshot;
          admittedSdkSessionId = sdkSessionId;
        },
        task: withLanePlanModeInstruction(
          task,
          options.effectivePolicy?.requested?.permission,
        ),
        workingDirectory,
        files: request.files,
        taskFolder: request.taskFolder,
        deliverables: request.deliverables,
        model: resolvedModel,
        modelSource: laneModel.source,
        binaryPath,
        cliVersion,
        mcpPort,
        ...(request.attachMcp !== undefined
          ? { attachMcp: request.attachMcp }
          : {}),
        mcpToken,
        onMcpConfigRestored:
          cli === 'antigravity'
            ? () => this.mcpCredentials?.revokeSubject(agentId)
            : undefined,
        attachmentProbe: this.attachmentProbe,
        startupSignal: startupAbort.signal,
        resumeSessionId: request.resumeSessionId,
        projectGuidance: request.projectGuidance,
        reasoningEffort: laneEffort.effort,
        reasoningEffortResolved: true,
        phaseKind,
        permission: request.permission,
        network: request.network,
        permissionSource: options.effectivePolicy?.requested?.permissionSource,
        // Minted above, BEFORE the CLI is asked to build its MCP config, so the
        // `/agent/{id}` segment of the URL names this exact record
        // (TASK_2026_402). The rival-CLI path needs no extra plumbing for this —
        // the id already exists by the time `runSdk` is called.
        agentId,
        role: roleDefinition,
        laneBudgets,
        instructionFileStore: this.instructionFiles,
        ...(request.phase ? { phase: request.phase } : {}),
      });
      if (
        (sdkHandle.nativeConnectionId ??
          (cli === 'antigravity' ? 'antigravity-cli' : undefined)) !==
        request.nativeConnectionId
      ) {
        sdkHandle.abort.abort();
        throw new Error('Adapter did not confirm the native connection.');
      }
      try {
        // Backstop for an adapter that does not call `checkLaunch`: a grant
        // that started while runSdk awaited stops the handle it returned.
        assertNoDesktopGrantAtLaunch();
      } catch (refusal: unknown) {
        const refused = ticket ? this.agents.get(agentId) : undefined;
        if (refused) {
          refused.sdkHandle = sdkHandle;
          refused.sdkAbortController = sdkHandle.abort;
          await this.killProcess(refused);
          refused.subprocessReleased = true;
        } else {
          sdkHandle.abort.abort();
        }
        throw refusal;
      }
      if (ticket && this.agents.get(agentId)?.info.status !== 'starting') {
        const cancelled = this.agents.get(agentId);
        if (cancelled) {
          cancelled.sdkHandle = sdkHandle;
          cancelled.sdkAbortController = sdkHandle.abort;
          await this.killProcess(cancelled);
          cancelled.subprocessReleased = true;
        } else {
          sdkHandle.abort.abort();
        }
        throw new Error(`Spawn stopped before handle registration: ${agentId}`);
      }
      timing?.mark('runSdkMs');
    } catch (error: unknown) {
      // A Node `spawn EINVAL` error carries the code `EINVAL`, so the wording
      // is checked even when a code is present.
      if (
        error instanceof Error &&
        (('code' in error && error.code === 'ENOENT') ||
          /ENOENT|spawn EINVAL/i.test(error.message))
      ) {
        this.cliDetection.dropDetection(cli);
      }
      // The spawn failure is the error the caller needs; the cleanup behind
      // it must never replace it (4332578869).
      await this.removeInstructionFiles(agentId);
      this.mcpCredentials?.revokeSubject(agentId);
      throw error;
    }
    sdkHandle.onLaneConfigRejected?.(() => {
      this.logger.info('[AgentProcessManager] Lane policy', {
        ...lanePolicy,
        prefixKeys: 'dropped (config rejected)',
      });
    });
    // The ROLE channel, not the policy channel: when the Codex policy falls
    // back to the task prompt the role stays on developer instructions, and
    // Pi reports its shared channel here too (4332578858).
    const effectiveChannel = sdkHandle.getRoleDelivery?.() ?? roleChannel;
    const toolProfileAdapter = laneToolProfileAdapterResult(
      cli,
      request.phase,
      cli === 'claude'
        ? 'toolProfileApplied' in sdkHandle &&
            sdkHandle.toolProfileApplied === true
        : Boolean(issuedMcpToken),
    );
    const boundInfo = {
      ...scopedInfo,
      ...admittedReference,
      ...(toolProfileAdapter ? { toolProfileAdapter } : {}),
      ...(sdkHandle.effectivePolicy
        ? { effectivePolicy: sdkHandle.effectivePolicy }
        : {}),
    };
    const effectiveInfo = roleStamp
      ? { ...boundInfo, roleChannel: effectiveChannel }
      : boundInfo;
    const initialCliSessionId =
      sdkHandle.getSessionId?.() ?? admittedSdkSessionId;
    const infoWithSession = initialCliSessionId
      ? { ...effectiveInfo, cliSessionId: initialCliSessionId }
      : effectiveInfo;

    const spawned = AgentSpawnEnvironment.outsidePiCall(() =>
      this.trackSdkHandle(
        sdkHandle,
        infoWithSession,
        request.timeout,
        () => sdkHandle.getSessionId?.(),
        {
          mcpPort,
          expectsMcp,
          missingCredential: !laneMcpUsesSdkAssembly(cli) && !issuedMcpToken,
        },
        {
          requestedModel: requestedModelForLog(request.model),
          selectedModel: resolvedModel ?? 'cli-default',
          modelSource: laneModel.source,
          selectedEffort: laneEffort.effort ?? 'none',
        },
        ticket?.agentId,
        undefined,
        request.usageWorkspaceRoot,
      ),
    );
    timing?.mark('trackMs');
    return resumeDecision ? { ...spawned, resumeDecision } : spawned;
  }

  /**
   * Spawn an agent from a pre-built SdkHandle (e.g., custom agent).
   * Same lifecycle management as doSpawnSdk() but skips CLI detection.
   *
   * Like {@link spawn}, only the cap check and the slot reservation are
   * serialized; the working-directory validation and the tracking wire-up run
   * outside the mutex (TASK_2026_323 B10).
   */
  async spawnFromSdkHandle(
    sdkHandle: SdkHandle,
    meta: {
      task: string;
      cli: CliType;
      workingDirectory: string;
      usageWorkspaceRoot?: string;
      taskFolder?: string;
      /**
       * Files the lane must write. Carried onto the record so the completion
       * signal can check them (TASK_2026_515). The Ptah CLI path reaches this
       * method instead of `doSpawnSdk`, so it needs its own passage for them.
       */
      deliverables?: readonly string[];
      parentSessionId?: string;
      /** The caller is a child session at yolo; the record keeps that. */
      unrestrictedByChild?: boolean;
      externalOwner?: ExternalOwnerKey;
      ptahCliName?: string;
      ptahCliId?: string;
      taskKind?: OutcomeTaskKind;
      routingSource?: Exclude<OutcomeRoutingSource, 'not-routed'>;
      timeout?: number;
      mcpPort?: number;
      expectsMcp: boolean;
      resumedFromAgentId?: string;
      /** Resume session ID. Pre-sets cliSessionId on the agent:spawned event
       *  so the frontend can deduplicate agent cards by CLI session. */
      resumeSessionId?: string;
      /**
       * The id this record must take, reserved by the caller with
       * {@link reserveAgentId} (TASK_2026_402).
       *
       * Unlike `doSpawnSdk`, this method receives a handle that has ALREADY
       * been built — and with it the MCP URL the child will call back on. If
       * the id were minted here it would be minted after the URL, so the URL
       * could never carry it. The caller therefore reserves one id and hands
       * it to both the handle builder and this method, so the record and the
       * URL agree.
       */
      agentId?: AgentId;
      admission?: SpawnAdmission;
      roleStamp?: AgentRoleStamp;
      /** The gate's outcome from {@link prepareSdkHandleSpawn}, reported on the result. */
      resumeDecision?: AgentResumeOutcome;
      /** First task of the lane chain, from {@link prepareSdkHandleSpawn} on a fresh lane. */
      originalTask?: string;
      accountReference?: LaneAccountReference;
      potentialCapabilities?: CliAdapterManifest;
      effectivePolicy?: EffectiveLanePolicy;
      requestedPolicy?: Pick<EffectiveLanePolicy, 'permission' | 'network'>;
      toolProfileApplied?: boolean;
      /** Phase handoff. A non-empty denial list is recorded on the spawn result. */
      phase?: SpawnAgentRequest['phase'];
      /**
       * Model and effort the handle was started with, when the caller chose
       * them (a cold resume carries the lane's last settings). Recorded so a
       * later resume or per-turn compare reads them; absent leaves both unset.
       */
      model?: string;
      modelSource?: AgentProcessInfo['modelSource'];
      reasoningEffort?: string;
      spawnEffort?: AgentProcessInfo['spawnEffort'];
      routeFacts?: TrustedSpawnRouteFacts;
    },
  ): Promise<SpawnAgentResult> {
    let reserved = false;
    try {
      if (!meta.admission) {
        await this.reserveSpawnSlot();
        reserved = true;
      }
      await this.spawnEnvironment.validateWorkingDirectory(
        meta.workingDirectory,
      );

      const agentId =
        meta.admission?.agentId ?? meta.agentId ?? AgentId.create();
      const startedAt = meta.admission?.startedAt ?? new Date().toISOString();
      if (
        meta.admission &&
        this.agents.get(agentId)?.info.status !== 'starting'
      ) {
        sdkHandle.abort.abort();
        throw new Error(`Spawn stopped before handle registration: ${agentId}`);
      }
      const previous = previousResumeRecord(
        this.agents.values(),
        meta.cli,
        meta.resumeSessionId,
      );
      let nativeConnectionId: AgentProcessInfo['nativeConnectionId'];
      try {
        laneNativeConnection(meta);
        if (meta.resumeSessionId && isCodexLane(meta.cli)) {
          await this.assertCodexResume(meta.cli, meta.resumeSessionId);
        }
        const provider = sdkHandle.providerId;
        if (
          meta.cli === 'ptah-cli' &&
          (isGeminiConnectionId(provider) ||
            provider === 'openai-codex' ||
            provider === 'codex-api')
        ) {
          throw new Error('Native providers cannot run as Ptah CLI agents.');
        }
        nativeConnectionId = this.resolveLaneConnection({
          ...meta,
          nativeConnectionId: sdkHandle.nativeConnectionId,
        });
        if (
          nativeConnectionId === 'gemini-api' &&
          (!Object.hasOwn(sdkHandle, 'nativeConnectionId') ||
            sdkHandle.nativeConnectionId !== nativeConnectionId)
        ) {
          throw new Error('Adapter did not confirm the native connection.');
        }
      } catch (error) {
        sdkHandle.abort.abort();
        throw error;
      }
      const toolProfileAdapter = laneToolProfileAdapterResult(
        meta.cli,
        meta.phase,
        meta.toolProfileApplied === true,
      );

      const info: AgentProcessInfo = {
        ...meta.accountReference,
        agentId,
        cli: meta.cli,
        task: meta.task,
        workingDirectory: meta.workingDirectory,
        taskFolder: meta.taskFolder,
        deliverables: meta.deliverables,
        status: 'running',
        startedAt,
        lastActivityAt: startedAt,
        turnSeq: 1,
        parentSessionId: this.resumedOwner(
          meta.parentSessionId,
          previous,
          meta.cli,
          agentId,
        ),
        ...(meta.unrestrictedByChild ? { unrestrictedByChild: true } : {}),
        displayName: meta.ptahCliName,
        ptahCliName: meta.ptahCliName,
        ptahCliId: meta.ptahCliId,
        ...(meta.model ? { model: meta.model } : {}),
        ...(meta.modelSource ? { modelSource: meta.modelSource } : {}),
        ...(meta.reasoningEffort
          ? { reasoningEffort: meta.reasoningEffort }
          : {}),
        ...(meta.spawnEffort ? { spawnEffort: meta.spawnEffort } : {}),
        ...(meta.routeFacts && { routeFacts: meta.routeFacts }),
        providerId: sdkHandle.providerId,
        ...(nativeConnectionId === 'gemini-api' && { nativeConnectionId }),
        potentialCapabilities: meta.potentialCapabilities,
        effectivePolicy: meta.effectivePolicy,
        requestedPolicy: meta.requestedPolicy,
        taskKind: meta.taskKind,
        routingSource: meta.routingSource,
        resumedFromAgentId: meta.resumedFromAgentId ?? previous?.agentId,
        ...(meta.resumeSessionId ? { cliSessionId: meta.resumeSessionId } : {}),
        ...(meta.originalTask !== undefined
          ? { originalTask: meta.originalTask }
          : {}),
        ...meta.roleStamp,
        ...(toolProfileAdapter ? { toolProfileAdapter } : {}),
        ...(meta.phase
          ? { phaseKind: meta.phase.kind }
          : previous?.phaseKind
            ? { phaseKind: previous.phaseKind }
            : {}),
      };
      const scopedInfo = stampWorkspaceKey(
        info,
        this.spawnEnvironment,
        previous,
      );
      const effectiveChannel = sdkHandle.getRoleDelivery?.();
      const effectiveInfo =
        effectiveChannel && meta.roleStamp
          ? { ...scopedInfo, roleChannel: effectiveChannel }
          : scopedInfo;
      const initialCliSessionId = sdkHandle.getSessionId?.();
      const infoWithSession = initialCliSessionId
        ? { ...effectiveInfo, cliSessionId: initialCliSessionId }
        : effectiveInfo;

      this.logger.info('[AgentProcessManager] Spawned agent from SdkHandle', {
        agentId,
        cli: meta.cli,
        ptahCliName: meta.ptahCliName,
        ptahCliId: meta.ptahCliId,
      });

      // No model log: Ptah CLI lanes resolve the model in the provider tier mapping.
      const spawned = AgentSpawnEnvironment.outsidePiCall(() =>
        this.trackSdkHandle(
          sdkHandle,
          infoWithSession,
          meta.timeout,
          () => sdkHandle.getSessionId?.(),
          { mcpPort: meta.mcpPort, expectsMcp: meta.expectsMcp },
          undefined,
          meta.admission?.agentId,
          meta.externalOwner,
          meta.usageWorkspaceRoot,
        ),
      );
      return meta.resumeDecision
        ? { ...spawned, resumeDecision: meta.resumeDecision }
        : spawned;
    } catch (error) {
      // The handle already runs and nothing else can stop it.
      if (!sdkHandle.abort.signal.aborted) sdkHandle.abort.abort();
      throw error;
    } finally {
      if (reserved) this.spawning--;
    }
  }

  /**
   * Wire an SdkHandle for lifecycle tracking: timeout, output capture, exit handling.
   *
   * Shared by doSpawnSdk() and spawnFromSdkHandle() to eliminate duplicated
   * tracking logic (~80% of each method was identical).
   *
   * @param sdkHandle   - SDK handle to track
   * @param info        - Agent process info (agentId, cli, task, etc.)
   * @param requestedTimeout - Inactivity window in milliseconds, `0` to disable
   *   the watchdog, or undefined for {@link DEFAULT_INACTIVITY_TIMEOUT}
   * @param captureSessionId - Optional callback to capture CLI session ID
   *   from async init events (e.g., the init JSONL segment). Called on
   *   each structured segment until a session ID is captured.
   * @param usageWorkspaceRoot - Host-internal ledger key for this lane's usage
   *   rows, copied onto the tracked record only (not onto `AgentProcessInfo`).
   */
  private trackSdkHandle(
    sdkHandle: SdkHandle,
    info: AgentProcessInfo,
    requestedTimeout: number | undefined,
    captureSessionId?: () => string | undefined,
    mcp?: {
      readonly mcpPort?: number;
      readonly expectsMcp?: boolean;
      readonly missingCredential?: boolean;
    },
    modelLog?: LaneModelLogState,
    admittedAgentId?: AgentId,
    externalOwner?: ExternalOwnerKey,
    usageWorkspaceRoot?: string,
  ): SpawnAgentResult {
    const agentId = info.agentId;
    const resumedFromId = info.resumedFromAgentId;
    if (resumedFromId && resumedFromId !== agentId) {
      const previousTracked = this.agents.get(resumedFromId);
      if (!previousTracked || !isLiveAgentStatus(previousTracked.info.status)) {
        this.outputBuffer.discard(resumedFromId);
      }
    }
    const handleReference = snapshotLaneAccountReference(
      laneAccountFields(sdkHandle),
    );
    const requestedReference = snapshotLaneAccountReference(
      laneAccountFields(info),
    );
    if (
      handleReference &&
      requestedReference &&
      JSON.stringify(handleReference) !== JSON.stringify(requestedReference)
    ) {
      throw new LaneAccountResumeError('invalid-bound');
    }
    const reference = handleReference ?? requestedReference;
    info = { ...info, ...reference };
    if (info.spawnEffort && sdkHandle.effortDelivery) {
      info = {
        ...info,
        spawnEffort: { ...info.spawnEffort, ...sdkHandle.effortDelivery },
      };
    }
    const potential =
      info.potentialCapabilities ??
      this.cliDetection
        .getAdapter(info.cli)
        ?.capabilities(info.effectivePolicy?.permission);
    if (potential)
      info = {
        ...info,
        potentialCapabilities: potential,
        effectiveCapabilities: resolveEffectiveLaneCapabilities(
          info,
          potential,
          sdkHandle,
        ),
      };
    const inactivityTimeoutMs =
      AgentProcessManager.resolveInactivityTimeout(requestedTimeout);
    const supportsContinuation = sdkHandle.supportsContinuation?.() === true;
    // Recorded at spawn so the `agent:spawned` reference already carries it.
    if (info.cli === 'codex-api' && sdkHandle.providerId !== 'codex-api') {
      sdkHandle.abort.abort();
      throw new Error('Adapter did not confirm the Codex API provider.');
    }
    const codexApi =
      info.cli === 'codex-api' ||
      (info.cli === 'codex' && sdkHandle.providerId === 'codex-api');
    const quotaOwner = codexApi
      ? this.laneOwners.ownerForLane(info.cli, info.model, 'codex-api')
      : (upgradeQuotaOwner(
          info.quotaOwner,
          info.nativeConnectionId || info.cli === 'antigravity'
            ? this.laneOwners.ownerForLane(
                info.cli,
                info.model,
                info.nativeConnectionId,
                sdkHandle.launchOwner,
              )
            : this.laneOwners.ownerForLane(info.cli, info.model),
        ) ?? info.quotaOwner);
    const modelScope = resolveModelScope(info.cli, info.model);
    const trackedInfo: AgentProcessInfo = {
      ...info,
      ...(codexApi && { providerId: 'codex-api', quotaOwner }),
      ...(supportsContinuation ? { supportsContinuation: true } : {}),
      ...(quotaOwner ? { quotaOwner } : {}),
      modelScope,
    };
    this.rememberLaneOwner(trackedInfo);
    let tracked: TrackedAgent = {
      modelLog,
      info: trackedInfo,
      process: null,
      sdkHandle,
      sdkAbortController: sdkHandle.abort,
      stdoutBuffer: '',
      stderrBuffer: '',
      inactivityTimeoutMs,
      stdoutLineCount: 0,
      stderrLineCount: 0,
      truncated: false,
      hasExited: false,
      subprocessReleased: false,
      accumulatedSegments: [],
      accumulatedStreamEvents: [],
      streamCapLogged: false,
      pendingMessages: [],
      reportsDelivered: 0,
      turnSegmentStart: 0,
      turnStartedAt: info.startedAt,
      ...(usageWorkspaceRoot ? { usageWorkspaceRoot } : {}),
    };

    if (admittedAgentId) {
      const admitted = this.agents.get(admittedAgentId);
      if (!admitted || admitted.info.status !== 'starting') {
        sdkHandle.abort.abort();
        throw new Error(`Spawn stopped before handle registration: ${agentId}`);
      }
      clearTimeout(admitted.admissionTimer);
      Object.assign(admitted, tracked);
      admitted.provisionalCli = false;
      tracked = admitted;
    }
    if (externalOwner) tracked.externalOwner = externalOwner;

    const previousBudget = previousResumeRecord(
      this.agents.values(),
      info.cli,
      info.cliSessionId,
      agentId,
    )?.agentBudget;
    const budget = createLaneBudget(
      this.spawnEnvironment.resolveAgentBudgetSettings(),
      this.spawnLaunchTimes.get(tracked) ?? info.startedAt,
      previousBudget,
    );
    tracked.budget = budget;
    if (previousBudget) seedResumedBudgetNotices(tracked, previousBudget);
    tracked.info = { ...tracked.info, agentBudget: budget.record() };
    tracked.laneNoticeChanged = (current) => {
      if (this.disposing || this.agents.get(agentId) !== tracked) return;
      this.events.emit('agent:action-notice-cleared', {
        info: tracked.info,
        notice: current ?? null,
        text: current
          ? this.laneNoticeParentText(agentId, tracked, current)
          : '',
      });
    };
    this.agents.set(agentId, tracked);
    // Ask at W of silence, pause at 2W; armed once the lane is registered.
    this.armInactivityWatchdog(agentId, tracked);
    this.budgetTelemetry.armDeadline(
      agentId,
      tracked,
      () => this.agents.get(agentId) === tracked,
    );
    const turn = Symbol('lane-turn');
    this.turns.set(tracked, turn);
    sdkHandle.setAgentId?.(agentId);
    const onFlushDue = (): void => {
      if (this.agents.get(agentId) !== tracked) return;
      this.flushDelta(agentId);
    };
    const updateCliSessionId = (sessionId: string | undefined): void => {
      const decision = bindLaneSessionId(
        tracked,
        sessionId,
        this.agents.values(),
      );
      if (decision) {
        this.budgetTelemetry.armDeadline(
          agentId,
          tracked,
          () => this.agents.get(agentId) === tracked,
        );
      }
    };
    sdkHandle.onOutput((data: string) => {
      const current = this.agents.get(agentId);
      if (current !== tracked) return;
      if (data.length > 0) this.recordInactivityActivity(agentId, tracked);
      // Keep one extra character to identify a line split by the cap.
      tracked.turnAdapterStdoutTail = (
        (tracked.turnAdapterStdoutTail ?? '') + data
      ).slice(-(LIMIT_CLASSIFIER_TAIL_CHARS + 1));
      this.outputBuffer.appendOutput(
        agentId,
        current,
        'stdout',
        data,
        onFlushDue,
      );
    });
    const warnMcp = (
      cause:
        | 'no-port'
        | 'no-credential'
        | 'rejected'
        | 'handshake-timeout'
        | 'lane-exited-before-handshake'
        | 'config-write-failed',
      detail?: string,
    ): void => {
      if (this.agents.get(agentId) !== tracked) return;
      if (tracked.info.mcpAttachmentWarning) return;
      const warning = `Ptah MCP did not connect for this lane (${cause})${detail ? `; detail: ${detail}` : ''}; report in your final message.`;
      tracked.info = {
        ...tracked.info,
        mcpAttachment: 'not-attached',
        mcpAttachmentWarning: warning,
      };
      this.logger.warn('[AgentProcessManager] MCP attachment warning', {
        cause,
        detail,
        cli: tracked.info.cli,
        agentId,
        port: mcp?.mcpPort,
        configAttempted: cause !== 'no-port' && cause !== 'no-credential',
      });
      if (cause !== 'no-port') {
        this.outputBuffer.appendOutput(
          agentId,
          tracked,
          'stdout',
          `\n${warning}\n`,
          onFlushDue,
        );
        this.flushDelta(agentId);
      }
    };
    // Without a probe a configured lane's state is unknown: leave it unset.
    if (!mcp?.expectsMcp)
      tracked.info = { ...tracked.info, mcpAttachment: 'not-configured' };
    else if (!mcp.mcpPort) warnMcp('no-port');
    else if (mcp.missingCredential) warnMcp('no-credential');
    else if (sdkHandle.mcpConfigWriteFailed) warnMcp('config-write-failed');
    if (
      mcp?.expectsMcp &&
      mcp.mcpPort &&
      !mcp.missingCredential &&
      this.attachmentProbe
    ) {
      const port = mcp.mcpPort;
      const probe = this.attachmentProbe;
      const warnUnattached = (
        fallback: 'handshake-timeout' | 'lane-exited-before-handshake',
      ): void => {
        const attempt = probe.getAttempt?.(agentId, port);
        if (attempt && attempt.reason !== 'seen') {
          warnMcp('rejected', attempt.reason);
        } else if (fallback === 'handshake-timeout') {
          warnMcp(
            fallback,
            attempt ? 'seen-but-not-initialize' : 'no-request-seen',
          );
        } else {
          warnMcp(fallback);
        }
      };
      const clearWarning = (): void => {
        if (this.agents.get(agentId) !== tracked) return;
        if (!probe.get(agentId, port)) return;
        const { mcpAttachmentWarning: _warning, ...withoutWarning } =
          tracked.info;
        tracked.info = { ...withoutWarning, mcpAttachment: 'attached' };
      };
      const lateWait = new AbortController();
      void probe
        .waitFor(agentId, port, 60 * 60 * 1000, lateWait.signal)
        .then(clearWarning);
      if (sdkHandle.onMcpAttachmentTimeout) {
        sdkHandle.onMcpAttachmentTimeout(() => {
          if (!probe.get(agentId, port) && !tracked.hasExited)
            warnUnattached('handshake-timeout');
        });
      } else {
        void probe
          .waitFor(agentId, port, MCP_ATTACHMENT_TIMEOUT_MS, lateWait.signal)
          .then(() => {
            if (lateWait.signal.aborted) return;
            if (probe.get(agentId, port)) clearWarning();
            else if (!tracked.hasExited) warnUnattached('handshake-timeout');
          });
      }
      tracked.finalizeMcpAttachment = (): void => {
        // A confirmed handshake stays confirmed after the probe record expires.
        if (tracked.info.mcpAttachment === 'attached') return;
        if (probe.get(agentId, port)) clearWarning();
        else warnUnattached('lane-exited-before-handshake');
      };
      const onMcpLaneExit = (): void => {
        lateWait.abort();
        tracked.finalizeMcpAttachment?.();
      };
      void sdkHandle.done.then(onMcpLaneExit, onMcpLaneExit);
    }
    sdkHandle.onSessionUsage?.(({ sessionId, processGeneration, usage }) => {
      if (this.agents.get(agentId) !== tracked) return;
      tracked.info.sessionUsageEvidence = {
        sessionId,
        processGeneration,
        usage,
      };
    });
    if (sdkHandle.onSegment) {
      // Only a handle that streams segments can show its tool calls, so only
      // such a lane gets a counter.
      this.laneCounters.set(agentId, new LaneToolCallCounter());
      sdkHandle.onSegment((segment: CliOutputSegment) => {
        if (this.agents.get(agentId) !== tracked) return;
        this.recordInactivityActivity(agentId, tracked);
        if (captureSessionId) updateCliSessionId(captureSessionId());
        // The card adds up increments; the durable outcome keeps the turn total (B4).
        let shown = segment;
        if (segment.usage) {
          const step = this.laneUsageNormalizer.accept(
            String(agentId),
            segment.usageScope ?? sdkHandle.usageScope ?? 'turn',
            segment.usage,
          );
          if (sdkHandle.outcomeUsageIsTurnTotal)
            tracked.outcomeUsage = step.turnTotal;
          if (hasNegativeCounter(step.increment))
            this.logger.debug(
              '[AgentProcessManager] Lane usage correction below the running sum',
              { agentId },
            );
          shown = { ...segment, usage: step.increment };
        }
        if (segment.turnTelemetry) {
          const observed = observedModelFrom(info.cli, segment.turnTelemetry);
          if (observed && tracked.modelLog)
            tracked.modelLog.actualModel = observed;
          // The confirmed model the lane header shows (never the pending pick).
          if (observed) tracked.info.observedModel = observed;
          this.budgetTelemetry.accept(agentId, tracked, segment.turnTelemetry);
        }
        this.outputBuffer.appendSegment(
          agentId,
          this.agents.get(agentId),
          shown,
          onFlushDue,
        );
        // Request context reads the provider's own figure, not the increment.
        this.recordRequestContext(tracked, segment);
        this.countLaneToolCall(agentId, segment);
      });
    }
    if (sdkHandle.onStreamEvent) {
      sdkHandle.onStreamEvent((event: FlatStreamEventUnion) => {
        if (this.agents.get(agentId) !== tracked) return;
        this.recordInactivityActivity(agentId, tracked);
        this.outputBuffer.appendStreamEvent(
          agentId,
          this.agents.get(agentId),
          event,
          onFlushDue,
        );
      });
    }
    if (sdkHandle.onSessionResolved) {
      sdkHandle.onSessionResolved((sessionId: string) => {
        if (this.agents.get(agentId) !== tracked) return;
        updateCliSessionId(sessionId);
      });
    }
    sdkHandle.done.then(
      (exitCode) => {
        if (!this.isCurrentTurn(tracked, turn)) return;
        this.handleExit(agentId, exitCode, null);
      },
      (error: unknown) => {
        if (!this.isCurrentTurn(tracked, turn)) return;
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error('[AgentProcessManager] SDK agent error', {
          agentId,
          error: message,
        });
        this.handleExit(agentId, 1, null);
      },
    );

    // Registered AFTER the exit handler above, deliberately: both are
    // continuations of the same `done` promise and they run in registration
    // order, so anything awaiting `currentTurnDone` observes a record
    // handleExit has already moved out of `running`. Its rejection is folded
    // into a non-zero code here — the exit handler above owns the reporting,
    // and an unhandled rejection on a promise nobody may await is not a
    // failure mode worth having.
    tracked.currentTurnDone = sdkHandle.done.then(
      (exitCode) => exitCode,
      () => 1,
    );

    const spawnResult: SpawnAgentResult = {
      ...(info.routeFacts && {
        routing: { facts: info.routeFacts, alternative: null },
      }),
      agentId,
      cli: info.cli,
      status: 'running',
      startedAt: info.startedAt,
      effectivePolicy: info.effectivePolicy,
      requestedPolicy: info.requestedPolicy,
      cliSessionId: info.cliSessionId,
      ptahCliName: info.ptahCliName,
      ptahCliId: info.ptahCliId,
      ...roleStampOf(info),
      ...(info.toolProfileAdapter
        ? { toolProfileAdapter: info.toolProfileAdapter }
        : {}),
    };

    this.events.emit('agent:spawned', tracked.info);
    this.markParentSubagentsAsCliAgent(info.parentSessionId);

    return spawnResult;
  }

  /**
   * Offer a run its quota owner once it becomes known after spawn (a lane's
   * own `accountInfo()`, a stored key read). Applied only when it moves the
   * run from no owner or an unknown one to a known one, or from a cli-store
   * owner to the account of the same provider; any other known owner is
   * never replaced. A change is announced on `agent:quota-owner` so the
   * session reference is persisted at once rather than at exit (Gate 2
   * note).
   *
   * @returns whether the run's owner changed.
   */
  recordQuotaOwner(agentId: string, owner: QuotaOwnerRef): boolean {
    const tracked = this.agents.get(agentId);
    if (
      !tracked ||
      tracked.restored ||
      tracked.info.nativeConnectionId === 'gemini-api' ||
      isCodexApiRun(tracked.info)
    )
      return false;
    const upgraded = upgradeQuotaOwner(tracked.info.quotaOwner, owner);
    if (!upgraded) return false;
    tracked.info = { ...tracked.info, quotaOwner: upgraded };
    this.rememberLaneOwner(tracked.info);
    this.logger.debug('[AgentProcessManager] Lane quota owner recorded', {
      agentId,
      providerId: upgraded.providerId,
      identityKind: upgraded.identityKind,
    });
    this.events.emit('agent:quota-owner', tracked.info);
    return true;
  }

  /**
   * Count one segment's tool call for the completion signal. A lane that is
   * no longer running is left alone: its ending already happened on another path.
   */
  private countLaneToolCall(agentId: string, segment: CliOutputSegment): void {
    const counter = this.laneCounters.get(agentId);
    if (!counter || this.agents.get(agentId)?.info.status !== 'running') return;
    counter.observe(segment);
  }

  /**
   * Drop a lane's counter, keeping its call count for the completion signal.
   * Idempotent; every lane-ending path calls it.
   */
  private releaseLaneCounter(agentId: string): void {
    const counter = this.laneCounters.get(agentId);
    if (!counter) return;
    const tracked = this.agents.get(agentId);
    if (tracked) tracked.guardToolCalls = counter.toolCallCount;
    this.laneCounters.delete(agentId);
  }

  /**
   * Keep the latest input figure a segment reports as the lane's
   * `lastRequestContext`, for the resume gate.
   *
   * Labelled `estimate` for every CLI: what the adapters stream today is a
   * per-turn figure (Codex's `turn.completed` sum, OpenCode's final
   * `step_finish`), not the size of one request. The gate replaces it with the
   * rollout figure for Codex. An adapter that reports a true per-request
   * figure (Batch 13, OpenCode) is the point to record `stream` instead.
   */
  private recordRequestContext(
    tracked: TrackedAgent,
    segment: CliOutputSegment,
  ): void {
    const tokens = segment.usage?.inputTokens;
    if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) {
      return;
    }
    tracked.info = {
      ...tracked.info,
      lastRequestContext: { tokens, source: 'estimate' },
    };
  }

  /**
   * The message for an id this host holds no record of, live or restored.
   *
   * A bare `Agent not found: <id>` is read by a model as "the agent died", and
   * the recovery it invites is to retry — which can never succeed, because the
   * map is the only registry and nothing will put the id back into it. Say
   * that the record is absent rather than the agent, and name the one recovery
   * that works.
   *
   * The `Agent not found: <id>` PREFIX is load-bearing: callers and specs match
   * on it. Extend this message, never re-word its opening.
   */
  private noSuchAgentMessage(agentId: string): string {
    if (this.foreignLiveAgentIds.has(agentId)) {
      return (
        `Agent not found: ${agentId}. The lane is running under another live ` +
        `Ptah host that shares this session, so this host cannot read, ` +
        `message or stop it. Check it from that host; do not spawn or resume ` +
        `a duplicate.`
      );
    }
    return (
      `Agent not found: ${agentId}. This host holds no record under that id — ` +
      `neither a live agent nor one restored from persisted session state. ` +
      `The id is from a run that was never persisted, or from one older than ` +
      `the retention window. Retrying cannot recover it: spawn a new agent if ` +
      `the work still needs doing.`
    );
  }

  /**
   * The message for an operation a restored record cannot serve.
   *
   * Restored records are readable and nothing else. The old wording for each
   * refusal described a live agent in the wrong state ("is not running"), which
   * says neither why nor what to do next.
   */
  private static restoredRecordMessage(
    agentId: string,
    cliSessionId: string | undefined,
  ): string {
    return (
      `Agent ${agentId} was restored from a previous run of this host. Its ` +
      `output is readable, but nothing about it is live — the process ended ` +
      `when that run did. Resume the conversation instead: spawn with ` +
      `resume_session_id: ${cliSessionId ?? '<unknown>'}.`
    );
  }

  /**
   * Rebuild read-only records from persisted CLI session references.
   *
   * The agent map is in-memory, so it is empty after a host restart and
   * {@link COMPLETED_AGENT_TTL} empties it again thirty minutes after an agent
   * finishes. The OUTPUT survives both: `persistCliSessionReference` writes it
   * to the session metadata store on exit, and the restore paths
   * (`chat:resume`, `session:cli-sessions`) already read it back for the UI.
   * Nothing put it back HERE, so a resumed session replayed agent cards whose
   * ids `ptah_agent_read` answered `Agent not found` for — and the model read
   * that as "the agent died" rather than "ask the store".
   *
   * **A live agent is never clobbered by a stale persisted snapshot.** The
   * reference is a point-in-time copy taken at exit; an id already in the map
   * has a record that is at least as current, and may be a run in flight.
   *
   * `workingDirectory` comes from the caller because a `CliSessionReference`
   * carries none, and {@link getStatus} scopes on it — a restored agent filed
   * under the wrong root is either invisible or another workspace's.
   *
   * @returns how many records were added (ids already present are skipped).
   */
  restoreAgents(
    refs: readonly CliSessionReference[],
    workingDirectory: string,
    parentSessionId?: string,
  ): number {
    let restored = 0;
    const restoredAt = new Date().toISOString();

    for (const ref of refs) {
      const agentId = String(ref.agentId);
      if (!agentId || this.agents.has(agentId)) continue;
      if (ref.status === 'running' || ref.status === 'starting') {
        // The store returns `running` only for a live host run. This run's own
        // lanes are already in memory; a foreign live lane belongs to its host.
        this.foreignLiveAgentIds.add(agentId);
        this.logger.debug(
          '[AgentProcessManager] Skipped a live lane owned by another host run',
          { agentId, cliSessionId: ref.cliSessionId, workingDirectory },
        );
        continue;
      }
      this.foreignLiveAgentIds.delete(agentId);

      const output = applyOutputCheckpoint(
        ref,
        this.outputJournal?.read(agentId),
      );
      const stdout = output.stdout;
      const info: AgentProcessInfo = {
        // Keep corrupt fields present: the account gate must refuse them,
        // never restore them as ambient legacy.
        ...laneAccountFields(ref),
        // Status, completedAt, lastActivityAt and stopReason come from the
        // store-normalized reference. Live foreign lanes were excluded above.
        ...restoreLaneLifecycle(ref, restoredAt),
        ...restoreLaneIdentity(ref, parentSessionId),
        agentId: ref.agentId,
        cli: ref.cli,
        ...(isCodexLane(ref.cli) &&
          ref.providerId && { providerId: ref.providerId }),
        ...(isCodexLane(ref.cli) &&
          'apiTransport' in ref && {
            apiTransport: ref.apiTransport === 'env-key' ? 'env-key' : null,
          }),
        ...(ref.nativeConnectionId !== undefined && {
          nativeConnectionId: ref.nativeConnectionId,
        }),
        task: ref.task,
        workingDirectory,
        startedAt: ref.startedAt,
        ...(ref.effectivePolicy
          ? { effectivePolicy: ref.effectivePolicy }
          : {}),
        ...(ref.requestedPolicy
          ? { requestedPolicy: ref.requestedPolicy }
          : {}),
        ...(ref.turnSeq !== undefined ? { turnSeq: ref.turnSeq } : {}),
        ...(ref.cliSessionId ? { cliSessionId: ref.cliSessionId } : {}),
        ...(ref.agentBudget ? { agentBudget: ref.agentBudget } : {}),
        // The owner the run recorded (Gate 2 G3). `getCliSessionsForRestore`
        // already dropped a malformed or legacy value, so a run without one
        // stays "Unknown owner" and is never given the current owner.
        ...(ref.quotaOwner ? { quotaOwner: ref.quotaOwner } : {}),
        modelScope: ref.modelScope ?? null,
        ...(output.outputLostAfter
          ? { outputLostAfter: output.outputLostAfter }
          : {}),
      };
      // Seeds the lane's remembered owner, so a lane that only learns its
      // owner from a run still reads its evidence after a reload.
      this.rememberLaneOwner(info);

      this.agents.set(agentId, {
        info,
        process: null,
        stdoutBuffer: stdout,
        stderrBuffer: '',
        stdoutLineCount: countNewlines(stdout),
        stderrLineCount: 0,
        truncated: false,
        hasExited: true,
        // There is no subprocess to reclaim, which is what makes `disposeAll`
        // and the TTL backstop no-ops for these records rather than errors.
        subprocessReleased: true,
        // Restore refs are lean, so both are normally empty. That cannot
        // overwrite the stored output: `readOutputForPersistence` is read only
        // on `agent:spawned` / `agent:exited`, which a restored record never
        // emits (no process, and steer/stop/continue throw first); it is never
        // running, so lane adoption and the tab-id remap never re-persist it;
        // and `saveAgentOutput` skips a write when both arrays are empty.
        accumulatedSegments: [...output.segments],
        accumulatedStreamEvents: ref.streamEvents ? [...ref.streamEvents] : [],
        streamCapLogged: false,
        pendingMessages: [],
        reportsDelivered: 0,
        restored: true,
      });
      if (info.stopReason === 'host-restart') {
        this.logger.info(
          '[AgentProcessManager] Lane interrupted by host restart',
          {
            agentId,
            cli: ref.cli,
            startedAt: ref.startedAt,
            cliSessionIdPresent: Boolean(ref.cliSessionId),
          },
        );
      }

      // Same TTL as a completed agent. Without it, a long-lived Electron
      // process accumulates one record per restored agent per session switch.
      this.scheduleCleanup(agentId);
      if (output.recovered) {
        this.events.emit(
          'agent:output-recovered',
          { ...info },
          (settled: Promise<void>) =>
            this.trackRecoveredOutputWrite(agentId, settled),
        );
      }
      restored++;
    }

    // Durable completions survive any ref replacement: replay by outbox, never by ref.
    if (parentSessionId)
      this.laneCompletion
        .replayOutbox(parentSessionId)
        .catch((error: unknown) =>
          this.logger.error(
            '[AgentProcessManager] Completion outbox replay failed',
            error instanceof Error ? error : new Error(String(error)),
          ),
        );

    if (restored > 0) {
      this.logger.info(
        '[AgentProcessManager] Restored agents from persisted session state',
        { restored, offered: refs.length, workingDirectory },
      );
    }

    return restored;
  }

  /**
   * Wait, at most `timeoutMs`, for the recovered-output persists of these
   * agents (queued by `restoreAgents` through `agent:output-recovered`), so a
   * restore path does not hand the webview refs whose first output page still
   * reads the pre-checkpoint store. No recovered write pending: no wait. A
   * timeout is logged and the restore goes on; the write keeps its retries and
   * the checkpoint stays on disk until the write lands.
   */
  async awaitRecoveredOutput(
    agentIds: readonly string[],
    timeoutMs: number = RECOVERED_OUTPUT_WAIT_MS,
  ): Promise<void> {
    const writes = agentIds.flatMap((id) => {
      const tracked = this.recoveredOutputWrites.get(id);
      return tracked ? [tracked] : [];
    });
    if (writes.length === 0) return;
    if (await waitForRecoveredWrites(writes, timeoutMs)) return;
    this.logger.warn(
      '[AgentProcessManager] Recovered lane output not persisted in time; restore continues',
      { pending: writes.length, timeoutMs },
    );
  }

  /**
   * Track a recovered write with exactly one reaction on it. The entry stays
   * until the write settles, so every later restore still waits (bounded) on
   * a stuck write, and is dropped the moment it settles. A newer restore of
   * the same agent replaces the entry; the old write then cannot drop it.
   * Queue order and retries are untouched.
   */
  private trackRecoveredOutputWrite(
    agentId: string,
    write: Promise<void>,
  ): void {
    const tracked = trackRecoveredWrite(write, () => {
      if (this.recoveredOutputWrites.get(agentId) === tracked) {
        this.recoveredOutputWrites.delete(agentId);
      }
    });
    this.recoveredOutputWrites.set(agentId, tracked);
  }

  /**
   * Get the status of a specific agent, or of every agent in the caller's
   * workspace.
   *
   * The list is scoped (TASK_2026_364): agents whose `workingDirectory` lies
   * outside the caller's resolved workspace root are omitted, so a status
   * call from workspace A never mixes in workspace B's agents. Hosts with no
   * scope (no caller context AND no open folder) return everything, as
   * before.
   *
   * The single-id path must never conflate "yours is gone" with "exists
   * elsewhere": on 2026-08-31 two sessions read a bare `Agent not found` /
   * empty registry as "the agent died" and both began overwriting files a
   * live agent was still writing. An agent that EXISTS but belongs to another
   * workspace therefore gets an error saying exactly that.
   */
  getStatus(agentId?: string): AgentProcessInfo | AgentProcessInfo[] {
    const pi = AgentSpawnEnvironment.piCall;
    pi?.check();
    const scopeRoot = this.spawnEnvironment.scopedWorkspaceRoot();
    const scopeKey =
      scopeRoot === undefined ? undefined : normalizeWorkspaceRoot(scopeRoot);
    if (agentId) {
      const tracked = this.agents.get(agentId);
      if (pi && tracked?.info.parentSessionId !== pi.ownerId)
        throw new Error('Agent not found: ' + agentId);
      if (!tracked) {
        throw new Error(this.noSuchAgentMessage(agentId));
      }
      if (
        !this.spawnEnvironment.isWithinScope(
          tracked.info.workingDirectory,
          scopeKey,
        )
      ) {
        throw new Error(
          `Agent ${agentId} exists but belongs to another workspace: its working directory is ` +
            `${tracked.info.workingDirectory}, and this call is scoped to ${scopeRoot}. ` +
            `The agent is still tracked (status: ${tracked.info.status}) — it did not disappear. ` +
            `Ask again from its own workspace to read or manage it.`,
        );
      }
      return {
        ...tracked.info,
        status: tracked.info.status,
      };
    }

    return Array.from(this.agents.values())
      .filter(
        (t) =>
          (!pi || t.info.parentSessionId === pi.ownerId) &&
          this.spawnEnvironment.isWithinScope(
            t.info.workingDirectory,
            scopeKey,
          ),
      )
      .map((t) => ({
        ...t.info,
      }));
  }

  /**
   * Block until the given lanes end, or until `timeoutMs` passes
   * (TASK_2026_597, D13).
   *
   * Event-driven, never polled: it listens for `agent:exited` and settles in
   * the listener itself, so the caller resumes within one tick of the event.
   * A lane that is already terminal when the call starts counts as ended at
   * once. `any` returns when one known lane has ended; `all` when every known
   * lane has. Unknown ids and ids from another workspace are reported per id
   * and never waited on, so a wait with no known lane returns immediately.
   *
   * On timeout the result is partial, not an error: `timedOut` is set and each
   * lane is reported in its current state, so the call is safe to repeat.
   * The timeout is clamped to `0..`{@link MAX_AGENT_WAIT_MS}. The listener and
   * the timer are removed on every exit path.
   *
   * `signal` (TASK_2026_614, E.3) lets the caller end the wait early: an abort
   * settles it at once with the same partial result a timeout gives, marked
   * `cancelled` instead of `timedOut`. A signal already aborted on entry never
   * starts the wait. The abort listener is removed on every exit path too.
   */
  async waitForAgents(
    agentIds: readonly string[],
    mode: AgentWaitMode,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<AgentWaitResult> {
    const startedAt = Date.now();
    const limit = Number.isNaN(timeoutMs)
      ? 0
      : Math.min(Math.max(0, Math.floor(timeoutMs)), MAX_AGENT_WAIT_MS);
    const ids = [...new Set(agentIds)];
    const scopeRoot = this.spawnEnvironment.scopedWorkspaceRoot();
    const scopeKey =
      scopeRoot === undefined ? undefined : normalizeWorkspaceRoot(scopeRoot);

    const unseen = new Map<string, 'not_found' | 'other_workspace'>();
    const ended = new Map<string, AgentProcessInfo>();
    const pending = new Set<string>();
    for (const id of ids) {
      const tracked = this.agents.get(id);
      if (!tracked) {
        unseen.set(id, 'not_found');
      } else if (
        !this.spawnEnvironment.isWithinScope(
          tracked.info.workingDirectory,
          scopeKey,
        )
      ) {
        unseen.set(id, 'other_workspace');
      } else if (
        tracked.info.status === 'running' ||
        tracked.info.status === 'starting'
      ) {
        pending.add(id);
      } else {
        ended.set(id, { ...tracked.info });
      }
    }

    const satisfied = (): boolean =>
      pending.size === 0 || (mode === 'any' && ended.size > 0);

    let timedOut = false;
    let cancelled = false;
    if (!satisfied()) {
      if (signal?.aborted) {
        cancelled = true;
      } else if (limit === 0) {
        timedOut = true;
      } else {
        await new Promise<void>((resolve) => {
          // `finish` closes over `timer`; it can only run from the listeners
          // or the timer itself, all after the assignment below.
          const finish = (): void => {
            this.events.off('agent:exited', onExit);
            signal?.removeEventListener('abort', onAbort);
            clearTimeout(timer);
            resolve();
          };
          const onExit = (info: AgentProcessInfo): void => {
            const id = String(info.agentId);
            if (!pending.delete(id)) return;
            ended.set(id, { ...info });
            if (satisfied()) finish();
          };
          const onAbort = (): void => {
            cancelled = true;
            finish();
          };
          this.events.on('agent:exited', onExit);
          signal?.addEventListener('abort', onAbort, { once: true });
          const timer = this.unrefTimer(
            setTimeout(() => {
              timedOut = true;
              finish();
            }, limit),
          );
        });
      }
    }

    const entries = ids.map((agentId): AgentWaitEntry => {
      const missing = unseen.get(agentId);
      if (missing) return { agentId, state: missing };
      const done = ended.get(agentId);
      if (done) return { agentId, state: 'exited', info: done };
      // Still pending: report the record as it is now. A lane whose status
      // turned terminal without an `agent:exited` (a timed-out lane whose
      // adapter never settled its abort) is reported as ended all the same.
      const current = this.agents.get(agentId);
      if (!current) return { agentId, state: 'not_found' };
      const info = { ...current.info };
      return {
        agentId,
        state:
          info.status === 'running' || info.status === 'starting'
            ? 'running'
            : 'exited',
        info,
      };
    });

    return {
      mode,
      timedOut,
      cancelled,
      waitedMs: Date.now() - startedAt,
      entries,
    };
  }

  /**
   * Every tracked agent, in EVERY workspace — the unscoped bookkeeping view.
   *
   * `getStatus()` is the caller-facing list and is scoped to the calling MCP
   * request's workspace (TASK_2026_364). Internal bookkeeping must not use it.
   * `sdk-callbacks.ts` did, and it runs on the chat SDK stream — outside
   * `runWithMcpRequestContext` — so the resolver answered `undefined`, the scope
   * fell back to the process-global active folder, and every agent belonging to
   * the non-focused window was filtered out. Its parent-session remap then
   * re-persisted nothing, leaving those references keyed to the pre-resolution
   * tab id and unfindable by `chat:resume` (the TASK_2026_323 "agent went dark
   * on resume" failure). This accessor exists so a bookkeeping consumer states
   * "unscoped" explicitly instead of inheriting a caller scope it has no caller
   * for. It must never be reachable from the MCP tool surface.
   */
  listTrackedAgents(): AgentProcessInfo[] {
    return Array.from(this.agents.values()).map((t) => ({ ...t.info }));
  }

  /**
   * Reserve an agent id BEFORE anything that needs to embed it exists.
   *
   * `doSpawnSdk` mints its id before it calls `runSdk`, so the adapter can put
   * it in the MCP URL. `spawnFromSdkHandle` cannot: it is handed a finished
   * handle whose MCP URL was decided when the handle was built. Its caller
   * therefore reserves the id here and passes the SAME value to the handle
   * builder and to `spawnFromSdkHandle`'s `meta.agentId`, so exactly one id is
   * minted per spawn and the URL names the record that will exist
   * (TASK_2026_402).
   *
   * Reserving does not register anything: an id that is never spawned simply
   * goes unused.
   */
  reserveAgentId(): AgentId {
    return AgentId.create();
  }

  /**
   * Revokes a lane token that a handle builder issued for an id from
   * {@link reserveAgentId} when the spawn failed before any record existed.
   * A spawn with an admission uses {@link failSpawn} instead. An id that has
   * a record is left alone, so a tracked lane keeps its token.
   */
  revokeReservedAgentToken(agentId: string): void {
    if (this.agents.has(agentId)) return;
    this.mcpCredentials?.revokeSubject(agentId);
  }

  /**
   * Unscoped, non-throwing lookup of one tracked record.
   *
   * Used by {@link AgentReportRouter} to resolve the parent of the agent the
   * MCP URL named. It is deliberately NOT `getStatus`: that method is the
   * caller-facing view and is scoped to the calling MCP request's workspace,
   * and it throws. Here the "caller" IS the agent being looked up — it is
   * reporting about itself, from its own working directory — so a workspace
   * scope would only ever reject the agent's own record, and a throw would
   * turn a refusal that must carry a reason into an exception.
   */
  findAgentInfo(agentId: string): AgentProcessInfo | undefined {
    const tracked = this.agents.get(agentId);
    return tracked ? { ...tracked.info } : undefined;
  }

  /**
   * The usage total of this agent's latest turn, or `undefined` for an unknown
   * agent or one that reported no usage. Returns a copy, including the
   * `models` array, so a caller cannot change the record. Never throws.
   */
  findAgentUsage(agentId: string): CliOutputSegment['usage'] | undefined {
    const usage = this.agents.get(agentId)?.outcomeUsage;
    if (!usage) return undefined;
    return {
      ...usage,
      ...(usage.models ? { models: usage.models.map((m) => ({ ...m })) } : {}),
    };
  }

  /**
   * Write one synthetic segment onto this agent's own output stream, so a user
   * watching the tile rather than the chat sees what the agent did
   * (TASK_2026_402, Req 6.4).
   *
   * It rides the EXISTING `AgentOutputDelta` path — the same accumulate /
   * throttled-flush funnel every adapter segment takes, broadcast to the tile
   * at `wiring/agent-events.ts`. There is no new event, no new frontend
   * plumbing, and no second broadcast channel to keep in step.
   *
   * Unknown agent is a silent no-op ON PURPOSE: the only caller already
   * resolved the record and only writes the note after a delivery it made, so
   * the record disappearing in between is a lifecycle race, not a failure to
   * report.
   */
  recordAgentNote(agentId: string, segment: CliOutputSegment): void {
    const tracked = this.agents.get(agentId);
    if (!tracked) return;
    this.outputBuffer.appendSegment(agentId, tracked, segment, () => {
      this.flushDelta(agentId);
    });
  }

  /**
   * Count one DELIVERED `ptah_agent_report` against this agent
   * (TASK_2026_515). Called by {@link AgentReportRouter} after a delivery it
   * made, so the completion signal can tell a lane that accounted for itself
   * from one that exited without a word.
   *
   * Unknown agent is a silent no-op, for the same reason
   * {@link recordAgentNote} is: the caller already resolved the record, so it
   * disappearing in between is a lifecycle race, not a failure to report.
   */
  markReportDelivered(agentId: string, claimsCompletion = false): void {
    const tracked = this.agents.get(agentId);
    if (!tracked) return;
    tracked.reportsDelivered++;
    if (claimsCompletion) this.completionClaims.add(agentId);
  }

  markReportAttempt(agentId: string, failed: boolean): void {
    const tracked = this.agents.get(agentId);
    if (!tracked) return;
    tracked.reportAttempts = Math.min((tracked.reportAttempts ?? 0) + 1, 65535);
    if (failed)
      tracked.reportsFailed = Math.min((tracked.reportsFailed ?? 0) + 1, 65535);
  }

  /**
   * Read agent output (stdout + stderr).
   *
   * Defaults to the last 200 lines PER STREAM. An offset selects a forward
   * window instead, with the same default size when tail is omitted.
   * Finite tail/offset values are floored and clamped to zero; non-finite
   * values become zero. A zero tail returns no output.
   *
   * Counts describe parsed text: lineCount is the returned lines (as displayed
   * by agent-tool.dispatcher and the MCP formatter), totalLines is the lines
   * before windowing, and omittedLines is their difference. A final partial
   * line counts as one; a trailing newline does not create an extra line.
   * The buffer-capacity flag truncated is independent of windowing.
   */
  readOutput(agentId: string, tail?: number, offset?: number): AgentOutput {
    const tracked = this.agents.get(agentId);
    if (!tracked) {
      throw new Error(this.noSuchAgentMessage(agentId));
    }

    const adapter = this.cliDetection.getAdapter(tracked.info.cli);

    let stdout = tracked.stdoutBuffer;
    let stderr = tracked.stderrBuffer;
    if (adapter) {
      stdout = adapter.parseOutput(stdout);
      stderr = adapter.parseOutput(stderr);
    }
    const normalize = (value: number): number =>
      Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
    const limit = normalize(tail ?? DEFAULT_AGENT_READ_TAIL_LINES);
    const start = offset === undefined ? undefined : normalize(offset);
    const windowStream = (text: string) => {
      const trailingNewline = text.endsWith('\n');
      const totalLines =
        countNewlines(text) + Number(text.length > 0 && !trailingNewline);
      const lineCount = Math.min(limit, Math.max(0, totalLines - (start ?? 0)));
      if (lineCount === 0) return { text: '', lineCount, totalLines };
      if (start === undefined) {
        // tailLines uses split: exclude its trailing empty element from the budget.
        return {
          text: tailLines(text, lineCount + Number(trailingNewline)),
          lineCount,
          totalLines,
        };
      }
      const end = start + lineCount;
      const suffix = end < totalLines || trailingNewline ? '\n' : '';
      return {
        text: text.split('\n').slice(start, end).join('\n') + suffix,
        lineCount,
        totalLines,
      };
    };
    const stdoutWindow = windowStream(stdout);
    const stderrWindow = windowStream(stderr);
    const lineCount = stdoutWindow.lineCount + stderrWindow.lineCount;
    const totalLines = stdoutWindow.totalLines + stderrWindow.totalLines;

    return {
      agentId: AgentId.from(agentId),
      stdout: stdoutWindow.text,
      stderr: stderrWindow.text,
      lineCount,
      totalLines,
      omittedLines: totalLines - lineCount,
      stdoutTotalLines: stdoutWindow.totalLines,
      stderrTotalLines: stderrWindow.totalLines,
      truncated: tracked.truncated,
    };
  }

  /**
   * Update parentSessionId for all tracked agents that match the given tab ID.
   * Called when the real session UUID is resolved from the SDK, replacing the
   * temporary tab ID so that CLI session persistence uses the correct parent.
   *
   * A blank id is not an id. Without this guard, one call with `tabId === ''`
   * matched every agent whose parent was also `''` — agents belonging to
   * different sessions, or to none — and re-parented all of them onto whichever
   * session happened to resolve first. `SubagentRegistryService.pruneSession`
   * guards the same way.
   */
  resolveParentSessionId(tabId: string, realSessionId: string): void {
    if (!tabId || !realSessionId) {
      this.logger.warn(
        '[AgentProcessManager] resolveParentSessionId ignored — blank id',
        {
          hasTabId: Boolean(tabId),
          hasRealSessionId: Boolean(realSessionId),
        },
      );
      return;
    }
    this.resolvedParentSessions.delete(tabId);
    this.resolvedParentSessions.set(tabId, realSessionId);
    if (this.resolvedParentSessions.size > MAX_RESOLVED_PARENT_SESSIONS) {
      const oldest = this.resolvedParentSessions.keys().next().value;
      if (oldest !== undefined) this.resolvedParentSessions.delete(oldest);
    }
    for (const tracked of this.agents.values()) {
      if (tracked.info.parentSessionId === tabId) {
        tracked.info.parentSessionId = realSessionId;
      }
    }
    void this.parentDeliveryDrainer
      ?.resolveParentSessionId(tabId, realSessionId)
      .catch((error: unknown) =>
        this.logger.error(
          '[AgentProcessManager] Parent delivery drain after session resolution failed',
          error instanceof Error ? error : new Error(String(error)),
        ),
      );
  }

  /**
   * Hand every RUNNING lane whose parent is one of `fromIds` to the session
   * `toSessionId` that `ptah_session_handoff` is starting: its completion
   * signal and its `ptah_agent_report` calls then reach that session,
   * because both read the live record's `parentSessionId`. While `toSessionId`
   * is a tab id, {@link resolveParentSessionId} moves the lane to that
   * session's SDK id like any lane the session spawned itself. Finished lanes
   * keep their parent: their signal already went out.
   *
   * The adoption is provisional until {@link settleLaneAdoption}: the new
   * session is not live yet, so a lane that finishes meanwhile has its
   * completion signal held rather than refused as `parent-session-not-active`.
   * Returns the adopted agent ids.
   */
  adoptLanes(fromIds: readonly string[], toSessionId: string): string[] {
    const from = new Set(
      fromIds.map((id) => id.trim()).filter((id) => id.length > 0),
    );
    const to = toSessionId.trim();
    if (from.size === 0 || !to) return [];
    const adopted: string[] = [];
    for (const tracked of this.agents.values()) {
      const parent = tracked.info.parentSessionId;
      if (
        (tracked.info.status !== 'running' &&
          tracked.info.status !== 'starting') ||
        !parent ||
        !from.has(parent)
      ) {
        continue;
      }
      this.pendingAdoptions.set(tracked.info.agentId, {
        previousParent: parent,
        completions: [],
      });
      tracked.info.parentSessionId = to;
      adopted.push(tracked.info.agentId);
    }
    if (adopted.length > 0) {
      this.logger.info('[AgentProcessManager] Lanes adopted by a new session', {
        agentIds: adopted,
        toSessionId: to,
      });
    }
    return adopted;
  }

  /**
   * End a provisional {@link adoptLanes}. `kept`: the new session started,
   * the lanes stay with it. `reverted`: it did not (or not in time), so each
   * lane gets its previous parent back. Either way a completion signal held
   * meanwhile is sent now, to the parent the lane ends up with. Ids that are
   * not pending are ignored, so a second settle is a no-op.
   */
  settleLaneAdoption(
    agentIds: readonly string[],
    outcome: 'kept' | 'reverted',
  ): void {
    const kept = new Map<string, string[]>();
    for (const agentId of agentIds) {
      const pending = this.pendingAdoptions.get(agentId);
      if (!pending) continue;
      this.pendingAdoptions.delete(agentId);
      const tracked = this.agents.get(agentId);
      if (!tracked) continue;
      if (outcome === 'reverted') {
        tracked.info.parentSessionId = pending.previousParent;
      } else {
        const parentSessionId = tracked.info.parentSessionId?.trim();
        if (parentSessionId) {
          const ids = kept.get(parentSessionId) ?? [];
          ids.push(agentId);
          kept.set(parentSessionId, ids);
        }
      }
      for (const deliver of pending.completions)
        deliver(tracked.info.parentSessionId);
    }
    if (outcome !== 'kept') return;
    for (const [parentSessionId, keptIds] of kept) {
      this.events.emit('agent:reparented', {
        agentIds: keptIds,
        parentSessionId,
      });
    }
  }

  /**
   * Stream events copied out for persistence.
   *
   * The LIVE cap is `MAX_ACCUMULATED_STREAM_EVENTS` (50 000) — the right size
   * for an agent card watching a run in progress, and far too large to copy
   * into storage on every lifecycle event. `capStreamEvents` keeps the tail
   * plus the landmark events before it, so the restored execution tree still
   * has its structure (TASK_2026_323 blocker B5).
   */
  private static readonly MAX_PERSISTED_STREAM_EVENTS = 2000;

  /**
   * Read accumulated output for session persistence.
   * Returns stdout (capped at 100KB), structured segments, and a bounded tail
   * of rich stream events. Every returned array is a bounded copy — this runs
   * on the main thread on each agent exit. Returns undefined if the agent is
   * not found (e.g., already cleaned up after TTL).
   */
  readOutputForPersistence(agentId: string):
    | {
        stdout: string;
        segments: CliOutputSegment[];
        streamEvents: FlatStreamEventUnion[];
        cli: CliType;
        model?: string;
        startedAt: string;
        segmentsTruncated: boolean;
        toolCallSummary?: ToolCallSummary;
      }
    | undefined {
    const tracked = this.agents.get(agentId);
    if (!tracked) return undefined;

    let stdout = tracked.stdoutBuffer;
    if (stdout.length > MAX_STDOUT_PERSISTENCE_SIZE) {
      stdout = stdout.slice(-MAX_STDOUT_PERSISTENCE_SIZE);
    }

    const model = tracked.info.observedModel ?? tracked.info.model;
    return {
      stdout,
      segments: [...tracked.accumulatedSegments],
      streamEvents: [
        ...capStreamEvents(
          tracked.accumulatedStreamEvents,
          AgentProcessManager.MAX_PERSISTED_STREAM_EVENTS,
        ),
      ],
      cli: tracked.info.cli,
      ...(model ? { model } : {}),
      startedAt: tracked.info.startedAt,
      segmentsTruncated: tracked.segmentsTruncated === true,
      ...(tracked.toolCallSummary
        ? { toolCallSummary: cloneToolCallSummary(tracked.toolCallSummary) }
        : {}),
    };
  }

  /**
   * Deliver one message to a spawned agent by the best mechanism it supports,
   * and report which mechanism actually fired.
   *
   * Mode selection and the pending queue live in {@link AgentMessageRouter}; this method owns the three record
   * states no mechanism can serve, because they belong to the agent record.
   *
   * A completed-but-alive continuation-capable agent is deliberately NOT one of
   * them: the honest answer there is "this message starts a new turn", which is
   * what the router returns.
   *
   * @throws {AgentMessageError} `not_found`, `restored` or `not_running`.
   */
  async sendToAgent(
    agentId: string,
    message: string,
    delivery: 'queue' | 'now' | 'steer' = 'queue',
    messageId?: string,
    allowPartialTurnLoss = false,
    input: RouteTurnInput = {},
  ): Promise<AgentMessageOutcome> {
    // First, before the lane or its turn is touched: an interrupt that a
    // refused message asked for must not happen.
    assertNoDesktopGrantAtMessage();
    const pi = AgentSpawnEnvironment.piCall;
    pi?.check();
    const tracked = this.agents.get(agentId);
    if (
      pi &&
      (!pi.card ||
        pi.card.action !== 'message' ||
        pi.card.targetId !== agentId ||
        tracked?.info.parentSessionId !== pi.ownerId)
    ) {
      throw new AgentMessageError('not_found', 'No approved Pi message target');
    }
    if (!tracked) {
      throw new AgentMessageError(
        'not_found',
        this.noSuchAgentMessage(agentId),
      );
    }

    if (tracked.restored) {
      throw new AgentMessageError(
        'restored',
        AgentProcessManager.restoredRecordMessage(
          agentId,
          tracked.info.cliSessionId,
        ),
      );
    }

    if (tracked.info.status === 'starting') {
      throw new AgentMessageError(
        'not_running',
        `Agent ${agentId} is still starting. Wait for it to become running before sending a message.`,
      );
    }
    if (
      tracked.info.status !== 'running' &&
      !AgentProcessManager.canStartNewTurn(tracked)
    ) {
      throw new AgentMessageError(
        'not_running',
        `Agent ${agentId} is not running (status: ${tracked.info.status}) and ` +
          `its handle cannot start a new turn — the run is over and its ` +
          `process is gone. Resume the conversation instead: spawn with ` +
          `resume_session_id: ${tracked.info.cliSessionId ?? '<unknown>'}.`,
      );
    }

    // A raw provider `/command` (`noSteer`, set only for one) must reach the
    // CLI as typed: text before it would turn it into plain prose (D6). A held
    // warning waits for the next ordinary message instead.
    if (pi) {
      AgentSpawnEnvironment.checkPiRegistryTarget(
        tracked.info.cli,
        tracked.info.ptahCliId,
      );
      const sessionId = tracked.info.cliSessionId;
      const handle = tracked.sdkHandle;
      const check = (text: string) => {
        const current = this.agents.get(agentId);
        if (
          current !== tracked ||
          current.sdkHandle !== handle ||
          current.info.cliSessionId !== sessionId
        )
          throw new Error('Pi message target changed');
        AgentSpawnEnvironment.checkPiTarget(pi, {
          action: 'message',
          owner: current.info.parentSessionId,
          target: current.info.cli,
          targetId: agentId,
          folder: current.info.workingDirectory,
          instruction: text,
          permission: current.info.effectivePolicy?.permission,
          network: current.info.effectivePolicy?.network,
        });
      };
      check(message);
      AgentSpawnEnvironment.consumePiInstruction(pi);
      const turn = { ...input.turn };
      this.piMessageChecks.set(turn, (text) => {
        try {
          check(text);
        } catch (error) {
          if (error instanceof Error && error.name === 'PiLaneLeaseError') {
            throw new AgentContinueError(
              'unsupported',
              error.message,
              'turn-input-unsupported',
            );
          }
          throw error;
        }
      });
      input = { ...input, turn };
    }
    const warning = input.noSteer || pi ? undefined : tracked.heldBudgetWarning;
    const routedMessage =
      input.noSteer || pi ? message : takeHeldBudgetWarning(tracked, message);
    try {
      const outcome = await AgentSpawnEnvironment.outsidePiCall(() =>
        this.messageRouter.route(
          agentId,
          tracked,
          routedMessage,
          this,
          delivery,
          messageId,
          pi ? false : allowPartialTurnLoss,
          input,
        ),
      );
      if (warning && outcome.mode === 'unsupported')
        tracked.heldBudgetWarning = warning;
      else if (warning)
        this.logger.info(
          '[LaneBudgetTelemetry] Held budget warning delivered with parent message',
          {
            agentId,
            mode: outcome.mode,
          },
        );
      return outcome;
    } catch (error: unknown) {
      if (warning) tracked.heldBudgetWarning = warning;
      throw error;
    }
  }

  /**
   * Checks and applies the turn input of one continuation (B3):
   * - a blocked `/command` in `rawBody ?? message` and content the lane
   *   cannot take are refused `unsupported` (this repeats the coordinator
   *   check for queued messages whose capability changed);
   * - a model / effort that differs from the record is applied through
   *   `applyTurnSettings`; a provider refusal is `turn-options-refused`,
   *   except a desktop-grant refusal, which is rethrown unchanged.
   * On success the record carries the applied settings (the next
   * `agent:spawned` publishes them). Returns the content for `continue`.
   * `beforeInterrupt`: called while the turn still runs, ahead of an
   * interrupt-and-send, so a refusal leaves that turn running.
   */
  private async applyContinuationTurnInput(
    agentId: string,
    tracked: TrackedAgent,
    sdkHandle: SdkHandle,
    message: string,
    turnRequest: LaneTurnRequest | undefined,
    rawBody: string | undefined,
    beforeInterrupt = false,
  ): Promise<LaneTurnContent | undefined> {
    const manifest =
      tracked.info.potentialCapabilities ??
      this.cliDetection
        .getAdapter(tracked.info.cli)
        ?.capabilities(tracked.info.effectivePolicy?.permission);
    const input = manifest
      ? resolveEffectiveLaneCapabilities(tracked.info, manifest, sdkHandle)
          .turnInput
      : undefined;
    const blocked = blockedLaneCommand(
      rawBody ?? message,
      input?.commands.blocked ?? manifest?.turnInput?.commands.blocked ?? [],
    );
    if (blocked)
      throw new AgentContinueError(
        'unsupported',
        blockedLaneCommandReason(blocked),
        'turn-input-unsupported',
      );
    const content = turnContentOf(turnRequest);
    const model =
      turnRequest?.model !== undefined &&
      turnRequest.model !== tracked.info.model
        ? turnRequest.model
        : undefined;
    const effort =
      turnRequest?.reasoningEffort !== undefined &&
      turnRequest.reasoningEffort !== tracked.info.reasoningEffort
        ? turnRequest.reasoningEffort
        : undefined;
    if (!content && model === undefined && effort === undefined)
      return undefined;
    const refuse = (reason: string | undefined, fallback: string): never => {
      throw new AgentContinueError(
        'unsupported',
        reason ?? fallback,
        'turn-input-unsupported',
      );
    };
    if (!input) refuse(TURN_INPUT_NOT_REPORTED, TURN_INPUT_NOT_REPORTED);
    if (content?.images && input?.images.state !== 'supported')
      refuse(input?.images.reason, 'This lane cannot take images.');
    if (content?.files && input?.files.state !== 'supported')
      refuse(input?.files.reason, 'This lane cannot take attached files.');
    if (model !== undefined && input?.model.state !== 'supported')
      refuse(
        input?.model.reason,
        'This lane cannot change its model per turn.',
      );
    if (effort !== undefined && input?.effort.state !== 'supported')
      refuse(
        input?.effort.reason,
        'This lane cannot change its reasoning effort per turn.',
      );
    if (
      (model !== undefined || effort !== undefined) &&
      sdkHandle.applyTurnSettings
    ) {
      // Two continuations racing on one idle lane: only one applies settings.
      if (this.applyingTurnSettings.has(tracked))
        throw new AgentContinueError(
          'busy',
          `Agent ${agentId} is applying turn settings for another message.`,
        );
      this.applyingTurnSettings.add(tracked);
      let applied: Awaited<
        ReturnType<NonNullable<SdkHandle['applyTurnSettings']>>
      >;
      try {
        applied = await sdkHandle.applyTurnSettings({
          ...(model !== undefined ? { model } : {}),
          ...(effort !== undefined ? { reasoningEffort: effort } : {}),
        });
      } catch (error: unknown) {
        // A grant refusal keeps its code, so the router puts a queued message
        // back (a direct send is queued with the refusal text).
        if (isDesktopGrantRefusal(error)) throw error;
        const reason =
          error instanceof LaneTurnSettingRefusal
            ? error.reason
            : `${tracked.info.displayName ?? tracked.info.cli} could not apply the requested model or effort.`;
        this.logger.warn('[AgentProcessManager] Lane refused turn settings', {
          agentId,
          field:
            error instanceof LaneTurnSettingRefusal ? error.field : 'unknown',
        });
        throw new AgentContinueError('turn-options-refused', reason);
      } finally {
        this.applyingTurnSettings.delete(tracked);
      }
      // The await let other work run: the record must still be this idle lane.
      if (this.agents.get(agentId) !== tracked)
        throw new AgentContinueError(
          'released',
          'Lane was replaced while applying turn settings.',
        );
      if (
        !beforeInterrupt &&
        (tracked.info.status === 'running' ||
          tracked.info.status === 'starting')
      )
        throw new AgentContinueError(
          'busy',
          `Agent ${agentId} is busy (status: ${tracked.info.status})`,
        );
      tracked.info = {
        ...tracked.info,
        ...(model !== undefined ? { model: applied.model ?? model } : {}),
        ...(effort !== undefined
          ? { reasoningEffort: applied.reasoningEffort ?? effort }
          : {}),
      };
    }
    return content;
  }

  getAgentMessageStatus(agentId: string, messageId: string) {
    return this.messageRouter.messageStatus(
      agentId,
      this.agents.get(agentId),
      messageId,
    );
  }

  /** Cancel a queued message that a Pi chat sent; false when it is not queued. */
  cancelPendingAgentMessage(agentId: string, messageId: string): boolean {
    const tracked = this.agents.get(agentId);
    if (
      tracked === undefined ||
      !this.messageRouter.cancelPending(agentId, tracked, messageId)
    )
      return false;
    tracked.heldMessageIds?.delete(messageId);
    return true;
  }

  /** Read-only messaging view for the coordinator; the manager retains ownership. */
  getMessageRoutableAgent(agentId: string): MessageRoutableAgent | undefined {
    return this.agents.get(agentId);
  }

  /**
   * Whether a record that is no longer running can still be handed a new turn.
   *
   * Read from the handle's own declarations, never from the CLI name: a handle
   * that kept its subprocess alive after finishing is exactly the case the
   * prompt mailbox exists for.
   */
  private static canStartNewTurn(tracked: TrackedAgent): boolean {
    const handle = tracked.sdkHandle;
    return (
      !tracked.subprocessReleased &&
      handle?.supportsContinuation?.() === true &&
      typeof handle.continue === 'function'
    );
  }

  /**
   * Hand a new turn to a lane whose subprocess is still alive.
   *
   * Deliberately NOT passed through the resume gate (TASK_2026_614, E.4,
   * Decision 4): a live continuation keeps its context in the running
   * process, so nothing is re-sent the way a resume re-sends the thread. The
   * idle rule cannot apply either: the subprocess is released after
   * `SDK_IDLE_RELEASE_MS` (5 min), below the gate's 10 min idle limit, so a
   * lane idle long enough to be cold is no longer continuable and comes back
   * through `spawn` with a resume id, where the gate runs. Only the context-size rule
   * could apply here, and swapping a live lane for a fresh handoff mid
   * conversation would cost the caller its context for a token saving.
   */
  /**
   * Interrupt-and-send pre-flight (`ContinuationDispatcher`): check the turn
   * input and apply a model / effort change while the current turn still
   * runs, so a refusal leaves that turn running and nothing is lost. The
   * continuation after the interrupt then finds the settings already applied.
   */
  async prepareInterruptTurn(
    agentId: string,
    message: string,
    turnRequest: LaneTurnRequest | undefined,
    rawBody: string | undefined,
  ): Promise<void> {
    const tracked = this.agents.get(agentId);
    if (!tracked)
      throw new AgentContinueError('not_found', `Agent not found: ${agentId}`);
    const sdkHandle = tracked.sdkHandle;
    if (!sdkHandle || tracked.subprocessReleased)
      throw new AgentContinueError(
        'released',
        `Agent ${agentId} has no live handle to interrupt.`,
      );
    await this.applyContinuationTurnInput(
      agentId,
      tracked,
      sdkHandle,
      message,
      turnRequest,
      rawBody,
      true,
    );
  }

  /**
   * The synchronous admission checks of `continueConversation`. Run once
   * before the turn pre-flight and once after it, because the pre-flight
   * awaits and the lane can be released, paused or started meanwhile.
   */
  private assertLaneAdmitsTurn(agentId: string, tracked: TrackedAgent): void {
    if (tracked.subprocessReleased) {
      // The record is intact and still readable — only the OS process is gone.
      // Name the recovery in the message: `persistSession: true` is set on every
      // ptah-cli spawn, so `tracked.info.cliSessionId` is a real, resumable
      // conversation and the caller should hand it back as `resume_session_id`.
      throw new AgentContinueError(
        'released',
        `Agent ${agentId} released its process after idling. ` +
          `Resume the conversation instead: spawn with ` +
          `resume_session_id: ${tracked.info.cliSessionId ?? '<unknown>'}.`,
      );
    }
    // `stop()` stamps `stopped` (or `timeout` for a deadline stop) before it
    // awaits the kill and sets `subprocessReleased` only after it: the handle
    // is going away, so a turn must not set the record back to `running`.
    if (tracked.info.status === 'stopped' || tracked.stopInProgress)
      throw new AgentContinueError('released', `Agent ${agentId} was stopped.`);

    const currentPause = currentLaneNotice(tracked);
    if (currentPause?.action === 'paused')
      throw new AgentLanePausedError(
        formatBudgetPauseNotice(currentPause, agentId),
      );

    if (
      tracked.info.status === 'running' ||
      tracked.info.status === 'starting'
    ) {
      throw new AgentContinueError(
        'busy',
        `Agent ${agentId} is busy (status: ${tracked.info.status})`,
      );
    }
  }

  async continueConversation(
    agentId: string,
    message: string,
    messageId?: string,
    turnRequest?: LaneTurnRequest,
    rawBody?: string,
  ): Promise<void> {
    // A queued message or a new turn reaches the lane only when no grant
    // holds the desktop. A refused queued message stays pending with its body.
    assertNoDesktopGrantAtMessage();
    const tracked = this.agents.get(agentId);
    if (!tracked) {
      throw new AgentContinueError('not_found', `Agent not found: ${agentId}`);
    }
    const checkPiMessage = turnRequest && this.piMessageChecks.get(turnRequest);
    checkPiMessage?.(message);
    const accountReference = laneAccountFields(tracked.info);
    const accountScoped =
      String(tracked.info.cli) === 'claude' ||
      accountReference.accountBinding !== undefined ||
      accountReference.accountBindingId !== undefined;
    if (accountScoped) {
      await resolveLaneAccountResume({
        cli: tracked.info.cli,
        cliSessionId: tracked.info.cliSessionId ?? '',
        accountReference,
        accountBindings: this.cliDetection.getAdapter(tracked.info.cli)
          ?.accountBindings,
      });
      if (this.agents.get(agentId) !== tracked) {
        throw new AgentContinueError(
          'released',
          'Lane was replaced during account validation.',
        );
      }
    }

    // Before the `unsupported` check below: a restored record has no handle at
    // all, so it would answer "does not support continuation" — true of the
    // record, and wrong about the conversation, which IS resumable. `released`
    // already means "record readable, process gone, use session resume", which
    // is exactly this state, and the callers that recover from it are written
    // against that code.
    if (tracked.restored) {
      throw new AgentContinueError(
        'released',
        AgentProcessManager.restoredRecordMessage(
          agentId,
          tracked.info.cliSessionId,
        ),
      );
    }

    const sdkHandle = tracked.sdkHandle;
    if (sdkHandle?.supportsContinuation?.() !== true || !sdkHandle.continue) {
      throw new AgentContinueError(
        'unsupported',
        `Agent ${agentId} does not support continuation`,
      );
    }

    this.assertLaneAdmitsTurn(agentId, tracked);
    // Reserve the lane until `status` is `running`: the pre-flight awaits
    // (even a text-only one yields), and a second continuation in that
    // window must be refused before it writes any turn state.
    if (this.continuationsInFlight.has(tracked))
      throw new AgentContinueError(
        'busy',
        `Agent ${agentId} is starting another turn.`,
      );
    this.continuationsInFlight.add(tracked);
    let content: LaneTurnContent | undefined;
    let preparedContinuation: (() => { done: Promise<number> }) | undefined;
    try {
      // Turn input pre-flight, before `turnSeq` or `status` change: a refusal
      // leaves the record exactly as it was.
      content = await this.applyContinuationTurnInput(
        agentId,
        tracked,
        sdkHandle,
        message,
        turnRequest,
        rawBody,
      );
      checkPiMessage?.(message);
      if (sdkHandle.prepareContinuation)
        preparedContinuation = await sdkHandle.prepareContinuation(
          message,
          content,
        );
      // The await may let another action change the lane. Check admission
      // again before the record turns `running`.
      if (this.agents.get(agentId) !== tracked)
        throw new AgentContinueError(
          'released',
          'Lane was replaced while preparing the turn.',
        );
      this.assertLaneAdmitsTurn(agentId, tracked);
      // The pre-flight above awaits. A grant that began meanwhile refuses the
      // turn here, before the record turns `running`; nothing awaits between
      // this check and `continue()` below.
      assertNoDesktopGrantAtMessage();
      checkPiMessage?.(message);
    } catch (error) {
      if (error instanceof LaneTurnInputRefusal)
        throw new AgentContinueError(
          'unsupported',
          error.reason,
          'turn-input-unsupported',
        );
      throw error;
    } finally {
      this.continuationsInFlight.delete(tracked);
    }

    const turn = Symbol('lane-turn');
    this.turns.set(tracked, turn);
    // This message starts a turn again: it is no longer a held one.
    if (messageId !== undefined) tracked.heldMessageIds?.delete(messageId);
    tracked.rawCommandTurn = isRawCommandDelivery(message, rawBody);

    // The continuation is the reason the subprocess was kept alive — stand the
    // idle countdown down before doing anything that can await.
    this.clearIdleRelease(tracked);

    tracked.hasExited = false;
    // This turn's rate-limit match reads only the segments it produces.
    tracked.turnSegmentStart = tracked.accumulatedSegments.length;
    tracked.outcomeUsage = undefined;
    this.laneUsageNormalizer.settleTurn(String(agentId));
    tracked.rateLimitMatched = undefined;
    tracked.infrastructureMatched = undefined;
    tracked.turnAdapterStdoutTail = undefined;
    // A stop or timeout of this turn never re-reads auth wording, so an
    // earlier turn's match must not label it `auth`.
    tracked.authMatched = undefined;
    if (tracked.cleanupHandle) {
      clearTimeout(tracked.cleanupHandle);
      tracked.cleanupHandle = undefined;
    }
    if (tracked.exitEmitHandle) {
      clearTimeout(tracked.exitEmitHandle);
      tracked.exitEmitHandle = undefined;
    }
    const infoBeforeTurn = tracked.info;
    const continuedAt = new Date().toISOString();
    tracked.turnStartedAt = continuedAt;
    tracked.info = {
      ...tracked.info,
      turnSeq: (tracked.info.turnSeq ?? 1) + 1,
      status: 'running',
      completedAt: undefined,
      lastActivityAt: continuedAt,
      exitCode: undefined,
      stopReason: undefined,
      stopResetAt: undefined,
      stopWindowKind: undefined,
      stopResetSource: undefined,
      failureKind: undefined,
    };
    // Every turn started here carries a caller's message, so the new task
    // gets a fresh call count.
    this.laneCounters.get(agentId)?.reset();
    tracked.guardToolCalls = undefined;
    tracked.queuedMessagesDropped = undefined;
    if (tracked.budget)
      this.budgetTelemetry.armDeadline(
        agentId,
        tracked,
        () => this.agents.get(agentId) === tracked,
      );
    this.armInactivityWatchdog(agentId, tracked);

    this.events.emit('agent:spawned', tracked.info);

    let outcome: { done: Promise<number> };
    try {
      // The previous turn's tail segments can still be pending in the 200 ms
      // flush window. Stamp the edge BEFORE the continuation can emit, so the
      // flush-time merge never fuses the two turns (TASK_2026_466 defect 5).
      this.outputBuffer.markTurnBoundary(agentId);
      checkPiMessage?.(message);
      outcome = preparedContinuation
        ? preparedContinuation()
        : content
          ? await sdkHandle.continue(message, content)
          : await sdkHandle.continue(message);
    } catch (error: unknown) {
      if (!this.isCurrentTurn(tracked, turn)) throw error;
      // A grant refused the continuation itself (a reopen that a skill lookup
      // needs): the lane stays live and the message goes back to the head of its
      // queue.
      if (
        this.holdGrantRefusedTurn(
          agentId,
          tracked,
          infoBeforeTurn,
          messageId,
          error,
        )
      )
        return;
      if (checkPiMessage && error instanceof AgentContinueError) {
        this.handleExit(agentId, 1, null);
        throw error;
      }
      if (accountScoped) {
        this.handleExit(agentId, 1, null);
        throw new LaneAccountResumeError(
          laneAccountErrorCode(error) ?? 'unavailable-storage',
        );
      }
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      this.logger.error('[AgentProcessManager] continue() failed to start', {
        agentId,
        error: errorMessage,
      });
      this.handleExit(agentId, 1, null);
      throw new AgentContinueError('unknown', errorMessage);
    }

    this.hostAttention?.releaseLaneFailure(agentId);

    outcome.done.then(
      (exitCode) => {
        if (!this.isCurrentTurn(tracked, turn)) return;
        this.handleExit(agentId, exitCode, null);
      },
      (error: unknown) => {
        if (!this.isCurrentTurn(tracked, turn)) return;
        // A grant refused the turn after it started: the lane stays live, and
        // the queued message goes back to the head of its queue.
        if (
          this.holdGrantRefusedTurn(
            agentId,
            tracked,
            infoBeforeTurn,
            messageId,
            error,
          )
        )
          return;
        const errorMessage =
          error instanceof Error ? error.message : String(error);
        this.logger.error('[AgentProcessManager] continued turn error', {
          agentId,
          error: errorMessage,
        });
        this.handleExit(agentId, 1, null);
      },
    );

    // Same ordering rule as the first turn in trackSdkHandle: registered after
    // the exit handler, so an `interrupt-resume` awaiting this observes a
    // settled record rather than racing the `busy` check.
    tracked.currentTurnDone = outcome.done.then(
      (exitCode) => exitCode,
      () => 1,
    );
    this.events.emit('agent:turn-started', {
      ...tracked.info,
      turnSeq: tracked.info.turnSeq,
      messageId,
    });
  }

  /**
   * Holds the turn when a grant refused it, from `continue()` or from `done`.
   * False when the error is no grant refusal, the message cannot be held, or
   * the lane is being stopped or released (a stop is not overwritten).
   */
  private holdGrantRefusedTurn(
    agentId: string,
    tracked: TrackedAgent,
    before: AgentProcessInfo,
    messageId: string | undefined,
    error: unknown,
  ): boolean {
    if (
      messageId === undefined ||
      !isDesktopGrantRefusal(error) ||
      tracked.stopInProgress ||
      tracked.subprocessReleased ||
      tracked.info.status !== 'running' ||
      !this.messageRouter.holdRefusedTurn(
        agentId,
        tracked,
        messageId,
        tracked.info.turnSeq,
      )
    )
      return false;
    this.logger.info(
      '[AgentProcessManager] Turn held by a desktop grant; message kept pending',
      { agentId },
    );
    this.settleHeldTurn(agentId, tracked, before, messageId);
    return true;
  }

  /**
   * Whether a grant held the last turn of this message and it has not started
   * a turn since. The dispatcher asks it before it records the message as
   * started. The id is dropped when the message starts a turn again and when
   * its queue entry ends (cancel, discard, a failed flush).
   */
  isTurnHeld(agentId: string, messageId: string): boolean {
    return this.agents.get(agentId)?.heldMessageIds?.has(messageId) ?? false;
  }

  /** Include router preflight refusals, which never started a manager turn. */
  private grantHeldMessageIds(tracked: TrackedAgent): Set<string> {
    return new Set([
      ...(tracked.heldMessageIds ?? []),
      ...tracked.pendingMessages
        .filter((entry) => entry.heldByGrant)
        .map((entry) => entry.messageId),
    ]);
  }

  /** Drops the held ids whose queue entry has ended. */
  private pruneHeldMessageIds(tracked: TrackedAgent): void {
    const held = tracked.heldMessageIds;
    if (!held) return;
    for (const id of held)
      if (!tracked.pendingMessages.some((entry) => entry.messageId === id))
        held.delete(id);
  }

  /**
   * A grant refused a turn that had started: the turn ran nothing. The lane
   * goes back to its record from before the turn, with no settlement and no
   * completion signal. The router already put the message back and returned
   * its envelope to `not-started`. The queue is offered again once per grant
   * change, so a lane that keeps refusing cannot loop. Each idle window
   * offers it again.
   */
  private settleHeldTurn(
    agentId: string,
    tracked: TrackedAgent,
    before: AgentProcessInfo,
    messageId: string,
  ): void {
    (tracked.heldMessageIds ??= new Set()).add(messageId);
    tracked.hasExited = true;
    clearTimeout(tracked.budgetTimer);
    this.flushDelta(agentId);
    this.clearInactivityTimers(tracked);
    // The turn ran nothing, but its owner may have changed since: a session
    // that adopted the lane, or a resolved tab id, stays.
    tracked.info = {
      ...before,
      parentSessionId: tracked.info.parentSessionId,
    };
    tracked.turnAdapterStdoutTail = undefined;
    this.events.emit('agent:spawned', tracked.info);
    clearLaneAdmission(tracked, 'inactivity');
    this.outputBuffer.discard(agentId);
    this.scheduleCleanup(agentId);
    this.scheduleIdleRelease(agentId);
    if (
      !desktopApprovalGuard.isGrantActive() &&
      tracked.heldRedispatchEpoch !== this.grantEpoch
    ) {
      tracked.heldRedispatchEpoch = this.grantEpoch;
      this.flushQueuedMessages(agentId, tracked);
    }
  }

  /**
   * Stop an agent process gracefully.
   *
   * A non-running agent is NOT a no-op. A continuation-capable agent that has
   * finished its turn still owns a live subprocess (that is the whole point of
   * the prompt mailbox), so returning early here left `ptah_agent_stop` unable
   * to reclaim the one thing the user asked it to reclaim — memory. The status
   * is deliberately left alone: the run really did complete, and rewriting it to
   * `stopped` would relabel a successful task as a cancelled one. Only the
   * process goes (TASK_2026_323 B11).
   */
  async stop(agentId: string, reason?: 'deadline'): Promise<AgentProcessInfo> {
    const tracked = this.agents.get(agentId);
    if (!tracked) {
      throw new Error(`Agent not found: ${agentId}`);
    }
    // A restored record owns no process, so the release below would return
    // early and report a successful stop for work this host never held.
    if (tracked.restored) {
      throw new Error(
        AgentProcessManager.restoredRecordMessage(
          agentId,
          tracked.info.cliSessionId,
        ),
      );
    }

    const status = reason === 'deadline' ? 'timeout' : 'stopped';
    if (tracked.info.status === 'starting') {
      clearTimeout(tracked.admissionTimer);
      tracked.startupAbort?.abort();
      this.mcpCredentials?.revokeSubject(agentId);
      this.outputBuffer.discard(agentId);
      const completedAt = new Date().toISOString();
      tracked.info = {
        ...tracked.info,
        status,
        completedAt,
        lastActivityAt: completedAt,
      };
      this.memoryGate.wake();
      tracked.hasExited = true;
      if (tracked.spawnReplied) {
        this.signalLaneCompletion(tracked);
        this.events.emit('agent:exited', tracked.info);
        this.scheduleCleanup(agentId);
      } else {
        this.agents.delete(agentId);
      }
      return tracked.info;
    }

    if (tracked.info.status !== 'running') {
      await this.releaseSubprocess(agentId, tracked, 'stopped');
      return tracked.info;
    }

    clearTimeout(tracked.budgetTimer);

    this.flushDelta(agentId);
    // Stamped BEFORE the kill, not after. The kill makes the handle settle,
    // which runs `handleExit` — and that path reads `status === 'running'` and
    // would relabel a user-requested stop as `failed`, both on the record and
    // on the completion signal it pushes first. Stamping the terminal status
    // here makes `handleExit` take its no-op branch and keeps the ONE signal
    // for this ending honest (TASK_2026_515).
    const stoppedAt = new Date().toISOString();
    tracked.info = {
      ...tracked.info,
      status,
      completedAt: stoppedAt,
      lastActivityAt: stoppedAt,
    };
    // Refuse continuations until the kill releases the subprocess.
    tracked.stopInProgress = true;
    this.clearInactivityTimers(tracked);
    const droppedIds = tracked.pendingMessages.map((entry) => entry.messageId);
    const heldIds = this.grantHeldMessageIds(tracked);
    this.messageRouter.discardPending(agentId, tracked);
    tracked.heldMessageIds = undefined;
    this.captureReportedSession(tracked);
    this.events.emit('agent:turn-settled', {
      ...tracked.info,
      turnSeq: tracked.info.turnSeq,
    });
    this.events.emit('agent:queue-updated', {
      agentId,
      failures: droppedIds.map((messageId) =>
        stoppedQueueFailure(messageId, heldIds, 'agent_stopped'),
      ),
    });
    this.releaseLaneCounter(agentId);
    this.signalLaneCompletion(tracked);
    await this.killProcess(tracked);
    tracked.subprocessReleased = true;
    this.mcpCredentials?.revokeSubject(agentId);
    await this.removeInstructionFiles(agentId);
    this.clearIdleRelease(tracked);
    this.outputBuffer.discard(agentId);

    this.scheduleCleanup(agentId);

    this.events.emit('agent:exited', tracked.info);

    this.logger.info('[AgentProcessManager] Agent stopped', { agentId });
    return tracked.info;
  }

  /**
   * Tear down every tracked agent. The one teardown entry point, called from
   * each host's shutdown path.
   *
   * It releases the subprocess of EVERY tracked agent, not just the running
   * ones. That distinction is the whole fix: the agents that orphan a
   * `claude.exe` are precisely the ones that have already COMPLETED and whose
   * continuation-capable handle is still holding the process open. The previous
   * `shutdownAll()` filtered to `status === 'running'`, so on quit it walked
   * past every orphan it was written to collect — and nothing called it anyway
   * (TASK_2026_323 B11).
   *
   * The wait is bounded by {@link DISPOSE_RELEASE_TIMEOUT_MS}: Electron's
   * `will-quit` is synchronous and VS Code's `deactivate()` has a finite budget,
   * so a release that has not settled by then keeps its already-issued abort and
   * tree-kill and the host stops waiting on it.
   */
  async disposeAll(): Promise<void> {
    this.disposing = true;
    this.budgetSettingsSubscription?.dispose();
    this.grantEndSubscription?.();
    for (const timer of this.laneNoticeRetryTimers) clearTimeout(timer);
    this.laneNoticeRetryTimers.clear();
    const entries = Array.from(this.agents.entries());
    for (const [, tracked] of entries) this.clearInactivityTimers(tracked);
    this.logger.info('[AgentProcessManager] Disposing all agents...', {
      agents: entries.length,
      running: entries.filter(
        ([, t]) => t.info.status === 'running' || t.info.status === 'starting',
      ).length,
    });

    const releases = entries.map(([id, tracked]) =>
      tracked.info.status === 'starting'
        ? this.stop(id)
        : this.releaseSubprocess(id, tracked, 'disposed'),
    );
    await Promise.race([
      Promise.allSettled(releases),
      new Promise<void>((resolve) =>
        this.unrefTimer(setTimeout(resolve, DISPOSE_RELEASE_TIMEOUT_MS)),
      ),
    ]);

    for (const [agentId, tracked] of this.agents) {
      clearTimeout(tracked.admissionTimer);
      if (tracked.cleanupHandle) {
        clearTimeout(tracked.cleanupHandle);
      }
      if (tracked.exitEmitHandle) {
        clearTimeout(tracked.exitEmitHandle);
      }
      this.clearInactivityTimers(tracked);
      clearTimeout(tracked.budgetTimer);
      this.clearIdleRelease(tracked);
      this.outputBuffer.discard(agentId);
    }
    try {
      const copilotAdapter = this.cliDetection.getAdapter('copilot');
      if (
        copilotAdapter &&
        'dispose' in copilotAdapter &&
        typeof (copilotAdapter as { dispose: () => Promise<void> }).dispose ===
          'function'
      ) {
        await (copilotAdapter as { dispose: () => Promise<void> }).dispose();
        this.logger.info('[AgentProcessManager] Copilot SDK adapter disposed');
      }
    } catch (error) {
      this.logger.warn(
        '[AgentProcessManager] Failed to dispose Copilot SDK adapter',
        error instanceof Error ? error : new Error(String(error)),
      );
    }

    this.agents.clear();
    this.resolvedParentSessions.clear();
    this.laneCounters.clear();
    this.logger.info(`[AgentProcessManager] ${entries.length} agents disposed`);
  }

  /**
   * Reserve one slot against the concurrent-agent cap.
   *
   * The check and the reservation must be atomic with respect to each other,
   * and nothing else may sit between them: read the cap, count the agents that
   * are running plus the ones already reserved, throw if the next one would not
   * fit, otherwise take the slot by incrementing `spawning`.
   *
   * Because the increment happens INSIDE the mutex it is visible to the next
   * caller before that caller runs its own check, so a burst of N simultaneous
   * spawns admits exactly `max` of them — no TOCTOU window, no over-admission.
   * Do not move the increment out of the lock to "simplify" this.
   *
   * EVERY caller must release the slot with `this.spawning--` in a `finally`,
   * on success and on throw alike. A missed release leaks a slot permanently
   * and the cap drifts down to zero.
   *
   * The error text is user-facing and asserted in specs — keep it verbatim.
   */
  private async reserveSpawnSlot(): Promise<void> {
    return this.acquireSpawnLock(async () => {
      const maxConcurrent = this.spawnEnvironment.maxConcurrentAgents();
      const runningCount = this.getRunningCount();
      if (runningCount + this.spawning >= maxConcurrent) {
        throw new AgentCapacityError(
          `Maximum concurrent agent limit reached (${maxConcurrent}). ` +
            `Stop a running agent before spawning a new one. ` +
            `Running agents: ${this.getRunningAgentIds().join(', ')}`,
        );
      }
      this.spawning++;
    });
  }

  /** Serializes synchronous slot reservation; never await I/O inside this lock. */
  private acquireSpawnLock<T>(fn: () => Promise<T>): Promise<T> {
    const release = this.spawnMutex;
    let resolve: () => void = () => {};
    this.spawnMutex = new Promise<void>((r) => {
      resolve = r;
    });
    return release.then(async () => {
      try {
        return await fn();
      } finally {
        resolve();
      }
    });
  }

  /**
   * Detach a timer from the event loop's ref count.
   *
   * Every timer this manager arms is a per-agent watchdog or a deferred
   * housekeeping tick — a thing that must fire IF the process is still alive,
   * never a reason for it to stay alive. Left ref'd, one spawned agent pins the
   * loop for a whole inactivity window (`DEFAULT_INACTIVITY_TIMEOUT`, and an
   * agent that keeps working re-arms it) and a completed one for another
   * thirty minutes (`COMPLETED_AGENT_TTL`); with several agents per session that
   * is the same open-handle defect commit 5dc525f02 fixed in
   * `wizard-generation-rpc.handlers.ts`, and it is what makes Jest report
   * "worker process has failed to exit gracefully".
   *
   * Guarded shape because `unref` exists on Node's `Timeout` but not on the
   * DOM's numeric handle, and not on every fake-timer implementation.
   */
  /**
   * The card link of a resumed lane (F2). The resumer names the record it
   * resumes; that link holds even when the resume gate started a fresh
   * handoff (no session id, so no `previous` by session). Only a tracked
   * record of the same CLI is linked, so a caller cannot point a new lane at
   * an unrelated card. Without one, the record that held the session links.
   */
  private resumedFromField(
    requested: string | undefined,
    cli: CliType,
    previous: AgentProcessInfo | undefined,
  ): Pick<AgentProcessInfo, 'resumedFromAgentId'> {
    const named = requested ? this.agents.get(requested)?.info : undefined;
    const source = named && named.cli === cli ? named : previous;
    return source ? { resumedFromAgentId: source.agentId } : {};
  }

  private unrefTimer(timer: NodeJS.Timeout): NodeJS.Timeout {
    if (typeof (timer as { unref?: () => void }).unref === 'function') {
      (timer as { unref: () => void }).unref();
    }
    return timer;
  }

  /**
   * Flush accumulated deltas for an agent and emit 'agent:output' event.
   */
  private flushDelta(agentId: string): void {
    const tracked = this.agents.get(agentId);
    const delta = this.outputBuffer.takeDelta(agentId, tracked);
    if (!tracked || !delta) return;

    // Keep the published activity timestamp on the throttled output path.
    if (tracked.info.status === 'running') {
      tracked.info = {
        ...tracked.info,
        lastActivityAt: new Date().toISOString(),
      };
    }

    this.events.emit('agent:output', this.withSteerChange(tracked, delta));
  }

  /**
   * Stamps `steerAvailable` on the delta when it changed since the last one
   * (D1). A Claude lane's steer opens when a tool starts and closes when it
   * ends; both produce output, so the throttled flush carries the change and
   * the composer refetches its preview. Handles without steer never stamp.
   */
  private withSteerChange(
    tracked: TrackedAgent,
    delta: AgentOutputDelta,
  ): AgentOutputDelta {
    const handle = tracked.sdkHandle;
    if (typeof handle?.steer !== 'function') return delta;
    const available =
      tracked.info.status === 'running' && handle.supportsSteer?.() !== false;
    if (available === tracked.publishedSteerAvailable) return delta;
    tracked.publishedSteerAvailable = available;
    return { ...delta, steerAvailable: available };
  }

  /**
   * Resolve the inactivity window a spawn asked for.
   *
   * `0` is the caller saying "no watchdog" and is honoured — a job that is
   * expected to sit silent for a day has no window that is both safe and
   * useful. There is no upper bound: the clamp that used to be here discarded
   * the caller's own number without telling it. A value that is not a usable
   * number at all is not a preference, so the default is used.
   */
  private static resolveInactivityTimeout(
    requested: number | undefined,
  ): number | undefined {
    if (requested === undefined) return DEFAULT_INACTIVITY_TIMEOUT;
    if (!Number.isFinite(requested) || requested < 0) {
      return DEFAULT_INACTIVITY_TIMEOUT;
    }
    return requested === 0 ? undefined : requested;
  }

  /** Record adapter activity before the output buffer's throttled flush. */
  private recordInactivityActivity(
    agentId: string,
    tracked: TrackedAgent,
  ): void {
    if (tracked.inactivitySinceMs === undefined) return;
    tracked.inactivitySinceMs = Date.now();
    if (!tracked.laneAdmission?.inactivity) return;
    clearLaneAdmission(tracked, 'inactivity');
    this.armInactivityWatchdog(agentId, tracked);
  }

  private armInactivityWatchdog(agentId: string, tracked: TrackedAgent): void {
    this.clearInactivityTimers(tracked);
    const window = tracked.inactivityTimeoutMs;
    if (window === undefined || this.disposing) return;
    tracked.inactivitySinceMs = Date.now();
    this.scheduleInactivityStep(
      agentId,
      tracked,
      'asked-handoff',
      window,
      window,
    );
  }

  private scheduleInactivityStep(
    agentId: string,
    tracked: TrackedAgent,
    phase: 'asked-handoff' | 'paused',
    silenceRequired: number,
    delay: number,
  ): void {
    const timer = this.unrefTimer(
      setTimeout(
        () => {
          if (
            this.agents.get(agentId) !== tracked ||
            tracked.timeoutHandle !== timer ||
            tracked.inactivitySinceMs === undefined
          )
            return;
          const remaining =
            silenceRequired - (Date.now() - tracked.inactivitySinceMs);
          if (remaining > 0) {
            this.scheduleInactivityStep(
              agentId,
              tracked,
              phase,
              silenceRequired,
              remaining,
            );
            return;
          }
          this.handleTimeout(agentId, phase);
          if (phase === 'asked-handoff' && tracked.timeoutHandle === timer) {
            const remainingToPause =
              2 * silenceRequired - (Date.now() - tracked.inactivitySinceMs);
            this.scheduleInactivityStep(
              agentId,
              tracked,
              'paused',
              2 * silenceRequired,
              remainingToPause,
            );
          }
        },
        Math.max(1, Math.min(delay, MAX_INACTIVITY_TIMER_MS)),
      ),
    );
    tracked.timeoutHandle = timer;
  }

  private clearInactivityTimers(tracked: TrackedAgent): void {
    clearTimeout(tracked.timeoutHandle);
    tracked.timeoutHandle = undefined;
    tracked.inactivitySinceMs = undefined;
  }

  /**
   * A silent lane is asked for a handoff at W and paused at 2W. It is never
   * killed or marked `timeout`: the process stays alive until a person stops
   * it, and real output clears the inactivity notice and re-arms from W.
   */
  private handleTimeout(
    agentId: string,
    phase: 'asked-handoff' | 'paused',
  ): void {
    const tracked = this.agents.get(agentId);
    if (!tracked || tracked.info.status !== 'running' || tracked.hasExited)
      return;
    const window = tracked.inactivityTimeoutMs;
    if (window === undefined) return;
    const silentMs = phase === 'paused' ? window * 2 : window;
    const notice: AgentActionNotice = {
      actor: 'ptah-watchdog',
      action: phase,
      reason: 'lane-inactive',
      nextStep: phase === 'paused' ? 'review-live-agent' : 'return-report',
      measured: silentMs,
      limit: silentMs,
      unit: 'milliseconds',
    };
    this.publishLaneNotice(agentId, 'inactivity', notice);
    if (
      phase === 'asked-handoff' &&
      tracked.laneAdmission?.inactivity === notice
    )
      this.askLaneForHandoff(agentId, tracked, notice);
  }

  /**
   * Arm the idle countdown for an agent whose turn just ended.
   *
   * Only continuation-capable handles get one, because they are the only ones
   * that deliberately outlive their turn: on the ptah-cli path `query()` is fed
   * a prompt mailbox whose generator does not return until `close()`, and
   * `close()` runs only on abort. A handle without continuation support has
   * already finished with its process, and the `scheduleCleanup` backstop
   * catches it at TTL either way.
   */
  private scheduleIdleRelease(agentId: string, deferred = false): void {
    const tracked = this.agents.get(agentId);
    if (!tracked || tracked.subprocessReleased || tracked.restored) return;
    if (!tracked.sdkHandle || !tracked.sdkAbortController) return;
    if (tracked.sdkHandle.supportsContinuation?.() !== true) return;

    this.clearIdleRelease(tracked);
    const idleMs = this.spawnEnvironment.sdkIdleReleaseMs();
    tracked.idleSince = Date.now();
    tracked.idleReleaseHandle = this.unrefTimer(
      setTimeout(() => {
        if (this.agents.get(agentId) !== tracked) return;
        // Cancellation can remove the last held receipt without a settings event.
        if (this.holdsQueuedWork(agentId, tracked)) {
          // A held message whose redispatch was lost (a flush was running when
          // it was held) is offered once per idle window, with no grant active.
          if (
            !isLanePaused(tracked) &&
            !desktopApprovalGuard.isGrantActive() &&
            tracked.info.status !== 'running'
          )
            this.flushQueuedMessages(agentId, tracked);
          this.scheduleIdleRelease(agentId);
          return;
        }
        if (tracked.sdkHandle?.isRootBusy?.()) {
          if (!deferred)
            this.logBusyRelease(tracked, 'idle-release', 'deferred');
          this.scheduleIdleRelease(agentId, true);
          return;
        }
        void this.releaseTracked(agentId, 'idle');
      }, idleMs),
    );
  }

  /**
   * Queued work that keeps the subprocess alive: a paused lane with pending
   * messages, and messages that wait for a desktop grant to end (held by a
   * refused turn, or left queued while a grant was active). Releasing the
   * process would drop them, or hand them to a cold resume that a grant
   * refuses.
   */
  private holdsQueuedWork(agentId: string, tracked: TrackedAgent): boolean {
    const waiting =
      isLanePaused(tracked) ||
      desktopApprovalGuard.isGrantActive() ||
      tracked.pendingMessages.some((entry) => entry.heldByGrant) ||
      [...(tracked.heldMessageIds ?? [])].some((id) =>
        tracked.pendingMessages.some((entry) => entry.messageId === id),
      );
    return waiting && this.messageRouter.hasPendingWork(agentId, tracked);
  }

  private clearIdleRelease(tracked: TrackedAgent): void {
    if (tracked.idleReleaseHandle) {
      clearTimeout(tracked.idleReleaseHandle);
      tracked.idleReleaseHandle = undefined;
    }
    tracked.idleSince = undefined;
  }

  /** Release an idle live handle before a cold resume starts another process. */
  async releaseIdleForResume(agentId: string): Promise<void> {
    const tracked = this.agents.get(agentId);
    if (!tracked || tracked.subprocessReleased || tracked.restored) return;
    const active =
      tracked.info.status === 'running' || tracked.info.status === 'starting';
    if (active && tracked.info.cliSessionId)
      this.assertResumeOwnerNotPaused(
        tracked.info.cli,
        tracked.info.cliSessionId,
      );
    if (active)
      throw new AgentContinueError('busy', 'The lane is still running.');
    if (this.holdsQueuedWork(agentId, tracked)) {
      const notice = currentLaneNotice(tracked);
      if (notice)
        throw new AgentLanePausedError(
          formatBudgetPauseNotice(notice, agentId),
        );
    }
    if (tracked.sdkHandle?.isRootBusy?.()) {
      this.logBusyRelease(tracked, 'cold-resume', 'refused');
      throw new AgentContinueError('busy', 'The lane root is still running.');
    }
    await this.releaseTracked(agentId, 'idle');
  }

  private logBusyRelease(
    tracked: TrackedAgent,
    origin: string,
    disposition: string,
  ): void {
    this.logger.info(
      '[AgentProcessManager] Automatic action deferred or refused',
      {
        origin,
        sessionId: tracked.info.cliSessionId ?? tracked.info.agentId,
        disposition,
      },
    );
  }

  /** Look up an agent and release it. No-op for an id that is already gone. */
  private async releaseTracked(
    agentId: string,
    reason: AgentReleaseReason,
  ): Promise<void> {
    const tracked = this.agents.get(agentId);
    if (!tracked) return;
    await this.releaseSubprocess(agentId, tracked, reason);
  }

  /**
   * Remove the lane's instruction files without ever throwing. A cleanup
   * failure is logged at warn and the caller's terminal bookkeeping — the
   * exit event, the timers, the buffers, the TTL schedule — still runs; a
   * rejected remove used to skip that bookkeeping or replace a spawn
   * failure (4332578869).
   */
  private async removeInstructionFiles(agentId: string): Promise<void> {
    try {
      await this.instructionFiles?.remove(agentId);
    } catch (error: unknown) {
      this.logger.warn(
        '[AgentProcessManager] Lane instruction cleanup failed',
        {
          agentId,
          error: error instanceof Error ? error.message : String(error),
        },
      );
    }
  }

  /**
   * End an agent's operating-system process while KEEPING its record.
   *
   * This is the memory reclamation that `handleExit` never did. It aborts the
   * SDK handle — on the ptah-cli path that closes the prompt mailbox, which
   * lets the prompt generator return, which lets the stream loop resolve and
   * stop the translation proxy — and tree-kills the child pid for handles that
   * expose one, via the same `killProcess` path `stop()` uses.
   *
   * What deliberately SURVIVES: `tracked.info`, the stdout/stderr buffers, the
   * accumulated segments and stream events. `ptah_agent_read` and the agent card
   * keep working until {@link COMPLETED_AGENT_TTL} removes the record. The only
   * capability lost is in-process continuation, and `agent:released` exists so
   * the UI can stop offering it and reach for a session resume instead.
   *
   * Takes the record rather than looking it up so the TTL backstop can release
   * an agent it is about to delete from the map.
   */
  private async releaseSubprocess(
    agentId: string,
    tracked: TrackedAgent,
    reason: AgentReleaseReason,
  ): Promise<void> {
    this.outputBuffer.discard(agentId);
    if (tracked.subprocessReleased) {
      this.mcpCredentials?.revokeSubject(agentId);
      await this.removeInstructionFiles(agentId);
      return;
    }
    // Set BEFORE the await: killProcess yields, and a second caller arriving in
    // that window would issue a duplicate abort and a duplicate tree-kill.
    tracked.subprocessReleased = true;
    this.clearInactivityTimers(tracked);
    this.mcpCredentials?.revokeSubject(agentId);
    this.releaseLaneCounter(agentId);
    // Nothing can deliver a queued message once the process is gone. Say so in
    // the log rather than leaving entries that look pending forever.
    const droppedIds = tracked.pendingMessages.map((entry) => entry.messageId);
    // An explicit Stop ends the messages that a grant held; an idle release
    // or a process exit keeps them recoverable.
    const heldIds =
      reason === 'stopped' ? this.grantHeldMessageIds(tracked) : undefined;
    this.messageRouter.discardPending(agentId, tracked);
    tracked.heldMessageIds = undefined;
    this.events.emit('agent:queue-updated', {
      agentId,
      failures: droppedIds.map((messageId) =>
        stoppedQueueFailure(messageId, heldIds, 'subprocess_released'),
      ),
    });

    const idleMs = tracked.idleSince ? Date.now() - tracked.idleSince : 0;
    this.clearIdleRelease(tracked);

    try {
      await this.killProcess(tracked);
    } catch (error: unknown) {
      this.logger.warn(
        `[AgentProcessManager] Subprocess release failed for ${agentId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    this.logger.info('[AgentProcessManager] Released agent subprocess', {
      agentId,
      reason,
      idleMs,
      cli: tracked.info.cli,
      status: tracked.info.status,
      cliSessionId: tracked.info.cliSessionId,
    });

    if (this.agents.get(agentId) !== tracked) return;
    this.events.emit('agent:released', {
      agentId,
      reason,
      cliSessionId: tracked.info.cliSessionId,
    });
    await this.removeInstructionFiles(agentId);
  }

  private handleExit(
    agentId: string,
    code: number | null,
    signal: string | null,
  ): void {
    const tracked = this.agents.get(agentId);
    if (!tracked) return;
    if (tracked.hasExited) return;
    tracked.hasExited = true;
    clearTimeout(tracked.budgetTimer);
    if (tracked.sdkHandle?.supportsContinuation?.() !== true) {
      void this.instructionFiles?.remove(agentId).catch((error: unknown) => {
        this.logger.warn(
          '[AgentProcessManager] Lane instruction cleanup failed',
          {
            agentId,
            error: error instanceof Error ? error.message : String(error),
          },
        );
      });
    }

    this.flushDelta(agentId);
    this.clearInactivityTimers(tracked);
    // A continuation-capable lane can start another caller turn on this
    // record, so its counter is kept (and reset by `continueConversation`) until
    // the subprocess is released, stopped or timed out.
    if (tracked.sdkHandle?.supportsContinuation?.() !== true) {
      this.releaseLaneCounter(agentId);
    }
    if (tracked.info.status === 'running') {
      let status: AgentStatus = code === 0 ? 'completed' : 'failed';
      const observedAt = Date.now();
      const isCopilot = tracked.info.cli === 'copilot';
      const copilotLimit = isCopilot
        ? copilotPromptLimit(tracked.sdkHandle?.getPromptError?.(), observedAt)
        : undefined;
      // Classified here, BEFORE `outputBuffer.discard` below, while the output
      // is still held. A timeout or a stop never reaches this branch: its
      // status is no longer `running`, so it is never read as a quota failure.
      const turnErrors = this.turnErrorTexts(tracked);
      const stdoutTail = this.turnStdoutTail(tracked);
      const stdoutEnd = stdoutTail.trimEnd();
      const terminalStdoutLine = stdoutEnd.slice(
        stdoutEnd.lastIndexOf('\n') + 1,
      );
      const failureTexts = code === 0 ? [] : [...turnErrors, stdoutTail];
      const isGrok = tracked.info.cli === 'grok';
      const structuredLimitTexts = isCopilot
        ? []
        : code === 0
          ? turnErrors.filter(
              (text) =>
                STRUCTURED_EXIT_ZERO_LIMIT_ERROR.test(text) ||
                (isGrok && GROK_WEEKLY_LIMIT_ERROR.test(text)),
            )
          : failureTexts;
      if (
        code === 0 &&
        isGrok &&
        GROK_WEEKLY_LIMIT_ERROR.test(terminalStdoutLine)
      ) {
        structuredLimitTexts.push(terminalStdoutLine);
      }
      const agyNotice =
        code === 0 && tracked.info.cli === 'antigravity'
          ? (this.classifyLaneFailure(tracked, observedAt, turnErrors) ??
            classifyAntigravityQuotaNotice(
              tracked.accumulatedSegments
                .slice(tracked.turnSegmentStart ?? 0)
                .filter(
                  (segment) =>
                    segment.type === 'text' || segment.type === 'info',
                )
                .map((segment) => segment.content)
                .join(''),
              observedAt,
            ))
          : null;
      const limit =
        agyNotice ??
        this.classifyLaneFailure(tracked, observedAt, structuredLimitTexts);
      if (limit) status = 'failed';
      const toolCalls =
        this.laneCounters.get(agentId)?.toolCallCount ?? tracked.guardToolCalls;
      tracked.infrastructureMatched =
        toolCalls === 0 &&
        (turnErrors.some((text) =>
          PROVIDER_CONNECTION_REFUSED_ERROR.test(text),
        ) ||
          (tracked.info.cli !== 'ptah-cli' &&
            !tracked.segmentsTruncated &&
            PROVIDER_CONNECTION_REFUSED_ERROR.test(
              tracked.accumulatedSegments
                .slice(tracked.turnSegmentStart ?? 0)
                .filter((segment) => segment.type === 'text')
                .map((segment) => segment.content)
                .join('')
                .trim(),
            )));
      if (tracked.infrastructureMatched) status = 'failed';
      const rateLimited =
        (isCopilot || code !== 0 || structuredLimitTexts.length > 0) &&
        this.matchLaneRateLimit(tracked, code, copilotLimit);
      const usageMatched = structuredLimitTexts.some((text) =>
        STRUCTURED_EXIT_ZERO_LIMIT_ERROR.test(text),
      );
      const authMatched =
        code === 0
          ? turnErrors.some((text) =>
              STRUCTURED_EXIT_ZERO_AUTH_ERROR.test(text),
            )
          : matchesAuthFailure(failureTexts);
      const sessionMismatch =
        code !== 0 &&
        turnErrors.some((text) => text.startsWith('session-mismatch:'));
      const stopReason = sessionMismatch
        ? 'session-mismatch'
        : limit || copilotLimit || rateLimited || usageMatched
          ? 'usage-limit'
          : authMatched
            ? 'auth'
            : undefined;
      const owner = tracked.info.quotaOwner;
      let snapshot: ReturnType<PlanLimitLedgerService['snapshotFor']>;
      if (
        stopReason === 'usage-limit' &&
        owner &&
        !isCodexApiRun(tracked.info)
      ) {
        try {
          snapshot = this.planLimits.snapshotFor?.(owner.key);
        } catch (error: unknown) {
          this.logger.warn(
            '[AgentProcessManager] Plan-limit ledger read failed',
            {
              agentId,
              errorName: error instanceof Error ? error.name : typeof error,
            },
          );
        }
      }
      const providerId = owner?.providerId ?? tracked.info.cli;
      const usesPools = modelPoolKeys(providerId).length > 0;
      const resetPool = modelPoolKeyForModel(providerId, tracked.info.model);
      const appliesToPool = (scope: string | undefined): boolean =>
        !usesPools ||
        !scope ||
        (resetPool !== undefined &&
          (modelPoolKeyForScope(providerId, scope) ??
            modelPoolKeyForModel(providerId, scope)) === resetPool);
      const registeredResets = [
        snapshot?.cooldown?.until,
        ...(snapshot?.ownerEvidence
          .filter((entry) => appliesToPool(entry.modelScope))
          .map((entry) => entry.resetsAt) ?? []),
        ...(snapshot?.windows
          .map((window) => normalizeModelPoolWindow(providerId, window))
          .filter(
            (window) =>
              window.exhaustion &&
              (!usesPools ||
                !window.group ||
                window.modelScope !== undefined) &&
              appliesToPool(window.modelScope ?? window.exhaustion.modelScope),
          )
          .map((window) => window.exhaustion?.resetsAt ?? window.resetsAt) ??
          []),
      ].filter(
        (value): value is number => value !== undefined && value > observedAt,
      );
      const rawParsedResetAt = copilotLimit?.resetsAt ?? limit?.resetsAt;
      const parsedResetAt =
        rawParsedResetAt !== undefined && Number.isFinite(rawParsedResetAt)
          ? Math.round(rawParsedResetAt)
          : undefined;
      const ledgerResetAt =
        registeredResets.length > 0 ? Math.min(...registeredResets) : undefined;
      const usageLimitStop = stopReason === 'usage-limit';
      // Provenance and window kind belong to a usage-limit stop only: a
      // session-mismatch exit that also matched a limit carries neither.
      const stopResetSource = !usageLimitStop
        ? undefined
        : parsedResetAt !== undefined
          ? 'error-derived'
          : ledgerResetAt !== undefined
            ? 'ledger'
            : undefined;
      const stopWindowKind =
        usageLimitStop && limit?.windowKey
          ? laneWindowDescriptor(limit.windowKey, limit.modelScope).kind
          : undefined;
      tracked.info = {
        ...tracked.info,
        status,
        exitCode: code ?? undefined,
        completedAt: new Date(observedAt).toISOString(),
        lastActivityAt: new Date(observedAt).toISOString(),
        // A structured provider quota line (402-shaped) that no CLI wording
        // claims is still quota, not a plain failure; a transient 429
        // (`rateLimited`) or any 429-shaped line keeps its undefined kind.
        failureKind:
          copilotLimit?.kind === 'quota'
            ? 'quota'
            : (limit?.failureKind ??
              (usageMatched &&
              !rateLimited &&
              !structuredLimitTexts.some(
                (text) =>
                  STRUCTURED_EXIT_ZERO_LIMIT_ERROR.test(text) &&
                  /\b429\b/.test(text),
              )
                ? 'quota'
                : undefined)),
        stopReason,
        stopResetAt: parsedResetAt ?? ledgerResetAt,
        stopWindowKind,
        stopResetSource,
      };
      tracked.authMatched = authMatched;
      if (status === 'failed') {
        void Promise.resolve(
          this.hostAttention?.presentLaneFailure(
            agentId,
            tracked.info.parentSessionId,
            observedAt,
          ),
        ).catch((error: unknown) => {
          this.logger.error(
            '[AgentProcessManager] Failure notice failed',
            error instanceof Error ? error : new Error('Failure notice failed'),
          );
        });
      }
      // A transient 429 is reported separately from quota exhaustion. A
      // structured Copilot 429 can additionally supply a ledger cooldown.
      tracked.rateLimitMatched = rateLimited;
      this.recordLaneLimits(
        tracked,
        code === 0 && !structuredLimitTexts.length && !agyNotice ? null : limit,
        observedAt,
        copilotLimit,
      );
      this.captureReportedSession(tracked);
    } else {
      // Already terminal (a stop or a timeout stamped it): the process has now
      // really exited. Its exit code rides the `agent:exited` below, so the
      // card can end "Stopping…" here and not at the stop request.
      const completedAt = tracked.info.completedAt ?? new Date().toISOString();
      tracked.info = {
        ...tracked.info,
        ...(code !== null ? { exitCode: code } : {}),
        ...(tracked.info.completedAt
          ? {}
          : { completedAt, lastActivityAt: completedAt }),
      };
    }
    tracked.turnAdapterStdoutTail = undefined;
    this.events.emit('agent:turn-settled', {
      ...tracked.info,
      turnSeq: tracked.info.turnSeq,
    });
    this.signalLaneCompletion(tracked);
    clearLaneAdmission(tracked, 'inactivity');
    this.outputBuffer.discard(agentId);

    this.scheduleCleanup(agentId);
    // The turn is over but a continuation-capable handle still owns its
    // subprocess, by design — start the clock on how long that stays true.
    this.scheduleIdleRelease(agentId);
    const exitInfo = { ...tracked.info, turnSeq: tracked.info.turnSeq };
    tracked.exitEmitHandle = this.unrefTimer(
      setTimeout(() => {
        const current = this.agents.get(agentId);
        if (current !== tracked || !current.hasExited) {
          return;
        }
        // The owner may have been upgraded during the grace delay
        // (`recordQuotaOwner`); the exit reference must not persist the older,
        // unknown one over it. Owners only ever upgrade, so the newer wins.
        const quotaOwner = tracked.info.quotaOwner;
        this.events.emit(
          'agent:exited',
          quotaOwner ? { ...exitInfo, quotaOwner } : exitInfo,
        );

        this.logger.info('[AgentProcessManager] Agent exited', {
          agentId,
          status: exitInfo.status,
          exitCode: code,
          signal,
        });
      }, this.exitGraceMs ?? GRACEFUL_EXIT_DELAY_MS),
    );

    // The single settle point, and therefore the only place a queued message
    // can be delivered: the status is now terminal, so `continueConversation`
    // will not refuse it as `busy`. One entry per settle — the turn this
    // starts settles again and drains the next. A paused lane holds its queue
    // here (the router refuses to flush); `releaseHeldWork` drains it later.
    this.flushQueuedMessages(agentId, tracked);
  }

  /**
   * The router holds each queue while a grant is active. When the grant
   * ends, an idle lane has no turn whose settle would drain its queue, so
   * each idle lane with queued messages drains one entry here. A running
   * lane drains at its own settle.
   */
  private drainQueuesAfterGrant(): void {
    if (this.disposing) return;
    for (const [agentId, tracked] of this.agents) {
      if (tracked.pendingMessages.length === 0) continue;
      if (
        tracked.info.status === 'running' ||
        tracked.info.status === 'starting'
      )
        continue;
      this.flushQueuedMessages(agentId, tracked);
    }
  }

  /** Deliver one queued message and report the queue's failures. */
  private flushQueuedMessages(agentId: string, tracked: TrackedAgent): void {
    const queuedIds = tracked.pendingMessages.map((entry) => entry.messageId);
    void this.messageRouter
      .flushPending(agentId, tracked, this)
      .then(() => {
        // An entry that failed or was withdrawn left the queue without a turn.
        this.pruneHeldMessageIds(tracked);
        const failures = queuedIds.flatMap((messageId) => {
          const status = this.messageRouter.messageStatus(
            agentId,
            tracked,
            messageId,
          );
          return status.status === 'failed'
            ? [
                {
                  messageId,
                  reason: status.reason,
                  ...(status.lastError ? { lastError: status.lastError } : {}),
                },
              ]
            : [];
        });
        this.events.emit('agent:queue-updated', { agentId, failures });
      })
      .catch((error: unknown) => {
        this.logger.error(
          '[AgentProcessManager] Queued message flush failed',
          error instanceof Error
            ? error
            : new Error('Queued message flush failed'),
        );
      });
  }

  /**
   * Whether a run hit its plan quota, read from its bounded turn output.
   * A Ptah CLI lane is read with its owner provider's wordings when the owner
   * names one, never with the Ollama wording while the provider is unknown.
   */
  private classifyLaneFailure(
    tracked: TrackedAgent,
    observedAt: number,
    texts: readonly string[],
  ): LaneLimitClassification | null {
    const limit = classifyLaneLimit({
      cliOrProvider: laneLimitWording(
        tracked.info.cli,
        tracked.info.quotaOwner?.providerId,
      ),
      texts,
      observedAt,
    });
    if (limit) {
      this.logger.debug(
        '[AgentProcessManager] Lane failure matched a quota wording',
        {
          agentId: tracked.info.agentId,
          cli: tracked.info.cli,
          pattern: limit.pattern,
          windowKey: limit.windowKey ?? null,
          resetKnown: limit.resetsAt !== undefined,
        },
      );
    }
    return limit;
  }

  /**
   * Whether this turn's bounded output names an API rate limit (HTTP 429).
   * An exit 0 reads only the current turn's error segments, never stdout: a
   * lane's final summary may legitimately discuss 429s. A failed exit reads
   * the current turn's error segments plus the stdout tail. Segments dropped
   * by the accumulation cap are not seen, so the match fails open.
   */
  private matchLaneRateLimit(
    tracked: TrackedAgent,
    code: number | null,
    copilotLimit?: CopilotPromptLimit,
  ): boolean {
    if (tracked.info.cli === 'copilot')
      return copilotLimit?.kind === 'rate-limit';
    const errors = this.turnErrorTexts(tracked);
    const texts =
      code === 0 ? errors : [...errors, this.turnStdoutTail(tracked)];
    const matched = matchesApiRateLimit(texts);
    if (matched) {
      this.logger.debug(
        '[AgentProcessManager] Lane turn matched an API rate-limit wording',
        {
          agentId: tracked.info.agentId,
          cli: tracked.info.cli,
          exitCode: code,
        },
      );
    }
    return matched;
  }

  /** The current turn's newest error segments, bounded like the failure texts. */
  private turnErrorTexts(tracked: TrackedAgent): readonly string[] {
    return tracked.accumulatedSegments
      .slice(tracked.turnSegmentStart ?? 0)
      .filter((segment) => segment.type === 'error')
      .slice(-LIMIT_CLASSIFIER_ERROR_SEGMENTS)
      .reverse()
      .map((segment) => segment.content.slice(-LIMIT_CLASSIFIER_SEGMENT_CHARS));
  }

  private turnStdoutTail(tracked: TrackedAgent): string {
    const tail = tracked.turnAdapterStdoutTail ?? '';
    // A clipped line has lost its prefix, so it cannot establish provider evidence.
    if (tail.length <= LIMIT_CLASSIFIER_TAIL_CHARS) return tail;
    const firstLineEnd = tail.indexOf('\n');
    return firstLineEnd === -1 ? '' : tail.slice(firstLineEnd + 1);
  }

  /**
   * File what this exit says about the run's quota owner: the quota failure
   * as window or owner evidence, or a completed system CLI lane as an S3
   * success. An owner still unknown, or still only a cli-store, is looked up
   * once more first, since the account it serves may have been read while
   * the lane ran. Nothing here can change how the exit itself is handled: a
   * ledger failure is only logged.
   */
  private recordLaneLimits(
    tracked: TrackedAgent,
    limit: LaneLimitClassification | null,
    observedAt: number,
    copilotLimit?: CopilotPromptLimit,
  ): void {
    // API home spend never becomes ChatGPT plan evidence on exit.
    if (isCodexApiRun(tracked.info)) return;
    const current = tracked.info.quotaOwner;
    // A cli-store owner is re-resolved too: the account it serves may have
    // been read while the lane ran, and `upgradeQuotaOwner` moves the run to
    // it only for the same provider (D2).
    if (
      !current ||
      current.identityKind === 'unknown' ||
      current.identityKind === 'cli-store'
    ) {
      const upgraded = upgradeQuotaOwner(
        current,
        tracked.info.nativeConnectionId || tracked.info.cli === 'antigravity'
          ? this.laneOwners.ownerForLane(
              tracked.info.cli,
              tracked.info.model,
              tracked.info.nativeConnectionId,
              tracked.sdkHandle?.launchOwner,
            )
          : this.laneOwners.ownerForLane(tracked.info.cli, tracked.info.model),
      );
      if (upgraded) {
        tracked.info = { ...tracked.info, quotaOwner: upgraded };
        this.rememberLaneOwner(tracked.info);
      }
    }
    const {
      agentId,
      cli,
      status,
      quotaOwner: runOwner,
      model,
      modelScope,
    } = tracked.info;
    // Gemini API is spend-only. CLI quota evidence belongs to the sign-in route.
    if (!runOwner || tracked.info.nativeConnectionId === 'gemini-api') return;
    try {
      if (copilotLimit) {
        const owner =
          runOwner.identityKind === 'unknown'
            ? quotaOwnerRefFromKey(
                unknownOwnerKey(
                  'copilot-cli',
                  `lane:${agentId}:${tracked.info.turnSeq ?? 0}`,
                ),
              )
            : runOwner;
        const { kind, resetsAt } = copilotLimit;
        if (
          kind === 'quota' ||
          (owner.identityKind === 'unknown' && resetsAt === undefined)
        ) {
          this.planLimits.recordOwnerEvidence(owner, {
            observedAt,
            source: 'error-derived',
            ...(resetsAt !== undefined && {
              resetsAt,
              resetSource: 'error-derived',
            }),
          });
        } else if (resetsAt !== undefined && resetsAt > observedAt) {
          this.planLimits.recordCooldown(owner, {
            observedAt,
            until: resetsAt,
          });
        }
        return;
      }
      if (limit) {
        // "Free usage exceeded" is the Zen free tier, not the Go subscription;
        // filed under Go it would never clear, as OpenCode successes prove
        // nothing about any allowance.
        const owner =
          limit.pattern === 'opencode-free-usage' &&
          runOwner.providerId === 'opencode-go'
            ? (this.laneOwners.ownerForLane('opencode', 'opencode/') ??
              runOwner)
            : runOwner;
        const pool = modelPoolKeyForModel(owner.providerId, model);
        if (modelPoolKeys(owner.providerId).length > 0 && pool === undefined)
          return;
        const evidence = laneLimitEvidence(
          limit,
          observedAt,
          owner.providerId,
          model,
          limit.resetsAt === undefined && pool !== undefined
            ? this.planLimits.snapshotFor?.(owner.key)?.windows
            : undefined,
        );
        if (evidence.kind === 'window') {
          this.planLimits.recordWindowEvidence(owner, evidence.window);
        } else {
          this.planLimits.recordOwnerEvidence(owner, evidence.evidence);
        }
        return;
      }
      const reset = tracked.info.stopResetAt;
      const usesPools = modelPoolKeys(runOwner.providerId).length > 0;
      const pool = modelPoolKeyForModel(runOwner.providerId, model);
      if (
        tracked.info.stopReason === 'usage-limit' &&
        reset !== undefined &&
        reset > observedAt &&
        (!usesPools || pool !== undefined)
      ) {
        this.planLimits.recordOwnerEvidence(runOwner, {
          observedAt,
          source: 'error-derived',
          resetsAt: reset,
          resetSource: 'error-derived',
          ...(pool && { modelScope: pool }),
        });
        return;
      }
      const billing = LANE_SUCCESS_BILLING[cli];
      // An unknown owner is never shared with anyone, so a success on it
      // proves nothing about any allowance (F65).
      if (
        status !== 'completed' ||
        tracked.infrastructureMatched ||
        !billing ||
        runOwner.identityKind === 'unknown'
      ) {
        return;
      }
      const legacyPool =
        cli === 'antigravity' ? antigravityModelPool(model) : undefined;
      const successScope =
        usesPools && pool === undefined ? undefined : modelScope;
      const modelScopes = [
        ...new Set(
          [successScope, pool, legacyPool].filter(
            (scope): scope is string => typeof scope === 'string',
          ),
        ),
      ];
      this.planLimits.recordSuccess({
        ownerKey: runOwner.key,
        modelScopes,
        billing,
        observedAt,
      });
    } catch (error: unknown) {
      this.logger.warn('[AgentProcessManager] Plan-limit ledger write failed', {
        agentId,
        cli,
        errorName: error instanceof Error ? error.name : typeof error,
      });
    }
  }

  /**
   * Keep the lane's current owner for limit lookups of that lane. A run on a
   * named Claude account is remembered under its route fingerprint, so it
   * never answers for the ambient lane or a lane on another account. A run
   * whose binding is unreadable is not remembered at all (fail closed).
   */
  private rememberLaneOwner(info: AgentProcessInfo): void {
    if (
      !info.quotaOwner ||
      info.nativeConnectionId === 'gemini-api' ||
      isCodexApiRun(info)
    )
      return;
    const fingerprint = laneRouteFingerprint(info);
    if (fingerprint === null) return;
    this.laneOwners.rememberLaneOwner(
      {
        cli: info.cli,
        ptahCliId: info.ptahCliId,
        ...(fingerprint !== undefined && {
          accountRouteFingerprint: fingerprint,
        }),
      },
      info.quotaOwner,
    );
  }

  private captureReportedSession(tracked: TrackedAgent): void {
    const reported = tracked.sdkHandle?.reportedSession?.();
    if (!reported) return;
    tracked.info.reportedSession = reported;
    if (reported.model && reported.efforts.provenance === 'native') {
      this.cliDetection.recordNativeSession(
        tracked.info.ptahCliId ?? tracked.info.cli,
        reported.model,
        reported.efforts,
      );
    }
  }

  /**
   * Push this lane's completion signal to the session that spawned it
   * (TASK_2026_515).
   *
   * Fire and forget, and deliberately so: a lane's teardown must not wait on a
   * chat session, and the notifier already reports every refusal at `warn`
   * rather than throwing. Called from EVERY terminal path — exit, timeout and
   * stop — with the duplicate guard living in the notifier, which keys on the
   * record's `completedAt` and therefore signals a continued lane's second
   * ending as the new event it is.
   */
  private signalLaneCompletion(tracked: TrackedAgent): void {
    // A stop can signal before the exit handler settles the MCP state.
    tracked.finalizeMcpAttachment?.();
    const modelLog = tracked.modelLog;
    const completedAt = tracked.info.completedAt;
    const outcome =
      modelLog && completedAt
        ? takeOutcomeLog(
            modelLog,
            tracked.info.agentId,
            tracked.info.cli,
            completedAt,
          )
        : undefined;
    if (outcome) {
      this.logger.info('[AgentProcessManager] Lane model outcome', outcome);
    }
    const info = { ...tracked.info };
    const reportsDelivered = tracked.reportsDelivered;
    const reportClaimsCompletion = this.completionClaims.delete(info.agentId);
    // A continuation-capable lane keeps its counter past a turn's exit, so read
    // the live count first and fall back to the one saved on release.
    const toolCalls =
      this.laneCounters.get(info.agentId)?.toolCallCount ??
      tracked.guardToolCalls;
    {
      // Durable usage capture (TASK_2026_870 Phase 1): the same turn total
      // the outcome recorder reads, recorded before the signal so a lane
      // whose chat parent is gone still lands its usage. Keyed by the same
      // agent id and completion stamp the notifier's duplicate guard uses,
      // so a repeated terminal call converges to the same rows.
      const usageRef = tracked.sdkHandle?.codexUsageRef;
      const sink = this.usageSink;
      const usageSink: SessionUsageSink | null | undefined =
        sink && isCodexApiRun(info)
          ? {
              recordUsage: (row) =>
                sink.recordUsage({
                  ...row,
                  billingMode: 'api-key',
                  ownerKey: this.laneOwners.codexApiSpendOwnerKey(),
                }),
            }
          : sink;
      if (!tracked.provisionalCli)
        recordLaneUsageOutcome(
          usageSink,
          this.logger,
          usageRef === undefined
            ? info
            : { ...info, codexAccount: { route: { usageRef } } },
          info.completedAt ?? new Date().toISOString(),
          tracked.outcomeUsage,
          tracked.sdkHandle?.getObservedNativeThreadId?.() ?? null,
          this.usageReconciliationTrigger,
          tracked.turnStartedAt,
          tracked.usageWorkspaceRoot,
        );
    }
    const context = {
      reportsDelivered,
      reportAttempts: tracked.reportAttempts ?? 0,
      reportsFailed: tracked.reportsFailed ?? 0,
      ...(tracked.heldBudgetWarning ? { heldBudgetWarning: true } : {}),
      ...(reportClaimsCompletion ? { reportClaimsCompletion: true } : {}),
      ...(tracked.outcomeUsage ? { usage: tracked.outcomeUsage } : {}),
      authMatched: tracked.authMatched ?? false,
      ...(tracked.rateLimitMatched ? { rateLimited: true } : {}),
      ...(tracked.infrastructureMatched ? { infrastructureMatched: true } : {}),
      ...(toolCalls !== undefined ? { toolCalls } : {}),
      ...(tracked.queuedMessagesDropped
        ? { queuedMessagesDropped: tracked.queuedMessagesDropped }
        : {}),
    };
    // A completed raw user `/command` turn (`/context`, `/compact`) is not
    // work the parent assigned: no completion envelope, no outcome row. Its
    // usage was recorded above. A failed or stopped one still reports.
    if (tracked.rawCommandTurn && info.status === 'completed') {
      this.logger.debug(
        '[AgentProcessManager] Command turn settled without a parent completion',
        {
          agentId: info.agentId,
        },
      );
      return;
    }
    const externalOwner = tracked.externalOwner;
    const deliver = (parentSessionId?: string) => {
      const completion = { ...info, parentSessionId };
      void Promise.resolve(this.laneCompletion.signal(completion, context))
        .then((result) =>
          this.externalCompletions?.recordFromSignal(
            completion,
            externalOwner,
            result,
          ),
        )
        .catch((error: unknown) => {
          this.logger.error(
            '[AgentProcessManager] Completion signal failed',
            error instanceof Error
              ? error
              : new Error('Completion signal failed'),
          );
        });
    };

    // Capture the settled turn now even if parent adoption is still deciding
    // where to deliver it. The lane can clear its hold and start another turn.
    const pending = this.pendingAdoptions.get(info.agentId);
    if (pending) pending.completions.push(deliver);
    else deliver(info.parentSessionId);
  }

  /**
   * Schedule removal of a completed agent from the map after TTL.
   * Prevents memory leaks from agents that are never read after completion.
   */
  private scheduleCleanup(agentId: string, deferred = false): void {
    const tracked = this.agents.get(agentId);
    if (!tracked) return;
    if (tracked.cleanupHandle) {
      clearTimeout(tracked.cleanupHandle);
    }

    tracked.cleanupHandle = this.unrefTimer(
      setTimeout(() => {
        // Backstop for the idle release. Dropping the record without ending its
        // process is how an orphan becomes permanent: nothing holds a reference
        // to abort afterwards, so it lives until the host quits. Fire-and-forget
        // BEFORE the delete, holding its own record reference, so the delete
        // below stays synchronous for callers reading the map right after.
        const record = this.agents.get(agentId);
        if (record !== tracked) return;
        if (this.holdsQueuedWork(agentId, tracked)) {
          this.scheduleCleanup(agentId);
          return;
        }
        if (record.sdkHandle?.isRootBusy?.()) {
          if (!deferred) this.logBusyRelease(record, 'ttl-release', 'deferred');
          this.scheduleCleanup(agentId, true);
          return;
        }
        if (record) {
          void this.releaseSubprocess(agentId, record, 'expired').catch(
            (error: unknown) => {
              this.logger.error(
                '[AgentProcessManager] Expired subprocess release failed',
                error instanceof Error
                  ? error
                  : new Error('Expired subprocess release failed'),
              );
            },
          );
        }
        this.agents.delete(agentId);
        this.messageRouter.forgetAgent(agentId);
        this.logger.info('[AgentProcessManager] Cleaned up completed agent', {
          agentId,
        });
        // The UI's agent card outlives this record. Announce the drop so a
        // follow-up box can stop offering `continueConversation` on an id that
        // can now only answer `not_found`, and reach for the session-resume path
        // instead. Emitted AFTER the delete so a listener that immediately calls
        // back in observes the same map this method just left behind.
        this.events.emit('agent:expired', { agentId });
      }, COMPLETED_AGENT_TTL),
    );
  }
  private async killProcess(tracked: TrackedAgent): Promise<void> {
    const captureTreeKillError = (err: unknown): void => {
      const error = err instanceof Error ? err : new Error(String(err));
      this.logger.warn('[AgentProcessManager] Process tree kill failed', error);
      this.sentryService.captureException(error, {
        errorSource: 'AgentProcessManager.killProcess.treeKill',
      });
    };

    const child = tracked.process;
    if (!child) {
      // SDK-handle branch (every current adapter). Abort fires the adapter's own
      // best-effort graceful stop + tree-kill; we ALSO tree-kill the live child's
      // process group here (defense in depth for handles whose abort path doesn't
      // reap descendants), then wait for the run to actually settle.
      if (tracked.sdkAbortController) {
        tracked.sdkAbortController.abort();

        const sdkPid = tracked.sdkHandle?.getPid?.();
        if (sdkPid) {
          // killProcessTree polls for real exit, so it already blocks until the
          // process (and group) is gone — no separate settle wait needed.
          await killProcessTree(sdkPid, 'SIGTERM', captureTreeKillError);
        } else {
          // No live child PID to kill, and none is missing. A handle without
          // `getPid` never spawned a child of its own: it handed that job to an
          // SDK that owns the process and reaps it from the same abort signal we
          // just fired (see the `SdkHandle` comment in `ptah-cli-registry.ts`).
          // So the abort IS the kill here, and all that is left is waiting for
          // the run to unwind — bounded, because a host on its way out cannot
          // wait forever for a run that already lost its prompt source.
          await this.waitForSdkSettle(tracked);
        }
      }
      return;
    }

    if (!child.pid) return;

    // Legacy tracked-ChildProcess branch: single shared tree-kill implementation
    // (Windows taskkill /T /F; POSIX process-group kill escalating to SIGKILL).
    await killProcessTree(child.pid, 'SIGTERM', captureTreeKillError);
  }

  /**
   * Wait for an aborted PID-less SDK run to unwind, for at most
   * {@link SDK_ABORT_SETTLE_MS}.
   *
   * The handle's `done` is what actually says "the run has ended", so it wins
   * the race whenever it can; the timer is only the ceiling. Both halves matter
   * for shutdown: the timer is unref'd so it can never be the reason a host
   * stays alive, and it is cleared the moment `done` wins so a settled kill
   * leaves nothing pending behind it.
   *
   * A rejected `done` counts as settled — a run that failed is a run that is
   * over, and killProcess has no error to report to.
   */
  private async waitForSdkSettle(tracked: TrackedAgent): Promise<void> {
    let settleTimer: NodeJS.Timeout | undefined;
    const bounded = new Promise<void>((resolve) => {
      settleTimer = this.unrefTimer(setTimeout(resolve, SDK_ABORT_SETTLE_MS));
    });
    try {
      const done = tracked.sdkHandle?.done;
      if (done === undefined) {
        await bounded;
      } else {
        await Promise.race([
          done.then(
            () => undefined,
            () => undefined,
          ),
          bounded,
        ]);
      }
    } finally {
      if (settleTimer) {
        clearTimeout(settleTimer);
      }
    }
  }

  private isCurrentTurn(tracked: TrackedAgent, turn: symbol): boolean {
    return (
      this.agents.get(tracked.info.agentId) === tracked &&
      this.turns.get(tracked) === turn
    );
  }

  private getRunningCount(): number {
    return Array.from(this.agents.values()).filter(
      (t) => t.info.status === 'running' || t.info.status === 'starting',
    ).length;
  }

  private getRunningAgentIds(): string[] {
    return Array.from(this.agents.entries())
      .filter(
        ([, t]) => t.info.status === 'running' || t.info.status === 'starting',
      )
      .map(([id]) => id);
  }

  /**
   * This prevents markAllInterrupted() from killing them when the parent session ends.
   * CLI agents run independently and should only stop on their own completion, timeout,
   * or explicit user action.
   */
  private markParentSubagentsAsCliAgent(
    parentSessionId: string | undefined,
  ): void {
    if (!parentSessionId) return;

    const running = this.subagentRegistry.getRunningBySession(parentSessionId);

    if (running.length === 0) {
      this.logger.debug(
        '[AgentProcessManager] No running subagents found to mark as CLI-orchestrating',
        { parentSessionId },
      );
      return;
    }

    for (const record of running) {
      this.subagentRegistry.update(record.toolCallId, { isCliAgent: true });
      this.logger.debug(
        '[AgentProcessManager] Marked subagent as CLI-orchestrating',
        {
          toolCallId: record.toolCallId,
          agentType: record.agentType,
          parentSessionId,
        },
      );
    }
  }
}

/**
 * The model scope a lane's runs are keyed by (TASK_2026_616, D3).
 *
 * Only a ptah-cli lane narrows a Claude model id to its rate-limit family:
 * that is the scope the ptah-cli stream loop itself reports
 * (`ptah-cli-stream-loop.service.ts`, `claudeModelFamily`), so a lane and
 * its own stream agree. Every other CLI keeps the trimmed, lowercased full
 * model id — the pre-TASK_2026_615 behaviour: a codex or antigravity id
 * that happens to contain `sonnet` is another provider's model and must
 * not fold onto a Claude family window.
 *
 * Providers with model pools resolve their ledger scope from the actual model
 * in `recordLaneLimits`. A legacy persisted family scope on a non-Claude lane
 * is refreshed on the lane's next run.
 */
function resolveModelScope(
  cli: CliType,
  model: string | null | undefined,
): string | null {
  const id = model?.trim().toLowerCase() || null;
  return cli === 'ptah-cli' ? (claudeModelFamily(id) ?? id) : id;
}

/** True when a usage increment carries a negative counter (a `turn` correction). */
function hasNegativeCounter(
  usage: NonNullable<CliOutputSegment['usage']>,
): boolean {
  return [
    usage.inputTokens,
    usage.outputTokens,
    usage.cacheReadTokens,
    usage.cacheWriteTokens,
    usage.totalTokens,
  ].some((value) => typeof value === 'number' && value < 0);
}
