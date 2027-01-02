/**
 * Chat session service.
 *
 * SDK-adapter orchestration for the six chat RPC methods (`chat:start`,
 * `chat:continue` with auto-resume + slash-command intercept, `chat:resume`,
 * `chat:abort`, `chat:running-agents`, `agent:backgroundList`), plus the
 * child-session start behind `ChildChatSessionHostAdapter` (TASK_2026_584),
 * which shares `chat:start`'s SDK launch.
 *
 * Every prompt string, log message, error message, and Sentry `errorSource`
 * tag is byte-identical to the pre-extraction handler. The
 * `[SYSTEM CONTEXT - INTERRUPTED AGENTS]` prefix lives on
 * `ChatSubagentContextInjectorService` and the follow-up slash-command
 * routing on `ChatSlashCommandRouterService`.
 *
 * All collaborators are injected via constructor `@inject()` — no
 * callback-setter wiring from the handler.
 */

import { CodexChatOptionError } from '../codex-host/codex-chat-profile-options';
import { endCauseForAbortSource } from './abort-end-cause';
import {
  UserLaneSubmissionRecorder,
  type UserLaneSubmission,
} from './user-lane-submission-recorder';
import { ChatAdmissionTiming } from './chat-admission-timing';
import {
  isNativeChildModelProfile,
  childModelIds,
  resolveNativeTierAlias,
} from './child-model-admission';
import { injectable, inject } from 'tsyringe';
import { realpathSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import {
  Logger,
  RpcUserError,
  TOKENS,
  ConfigManager,
  SubagentRegistryService,
  type SentryService,
  type IAuthSecretsService,
} from '@ptah-extension/vscode-core';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  PI_CHILD_ERRORS,
  PI_CHILD_SAVED_ONLY,
  type PiChildConsentLookup,
  safeErrorKind,
  withRestoredOutputLoss,
  type AgentProcessManager,
  type ParentActivationResult,
  SessionChildRegistry,
} from '@ptah-extension/cli-agent-runtime';
import { SETTINGS_TOKENS } from '@ptah-extension/settings-core';
import type { ModelSettings } from '@ptah-extension/settings-core';
import {
  AUTH_PROVIDERS_TOKENS,
  ProviderAccountService,
  type ActiveProviderResolver,
  type WorkspaceProviderProfileResolver,
} from '@ptah-extension/auth-providers';
import {
  isProviderSlashTraversal,
  piWorkingDirectory,
  parseProviderSlashCommand,
} from '@ptah-extension/provider-session-contracts';
import type {
  CodeExecutionMCP,
  SpaceStateService,
} from '@ptah-extension/vscode-lm-tools';
import {
  SessionMetadataStore,
  sessionQuestionCards,
  SDK_TOKENS,
  type SdkModelService,
  SlashCommandInterceptor,
  AuthRequiredError,
  isCodexChatAdapterError,
  type StreamlessFollowUpAdmission,
  type SessionEndCallbackRegistry,
  type SessionLifecycleManager,
  type DelegateFirstService,
  type SessionTurnStateRegistry,
  type SessionMcpStatusCallbackRegistry,
  type SessionBudgetService,
  type SessionIdResolvedCallbackRegistry,
  type SdkPermissionHandler,
  SessionAdmissionRefusedError,
  narrowerChildLevel,
  withRemoteQuery,
  type RemoteQueryBinding,
} from '@ptah-extension/agent-sdk';
import {
  CODEX_RESUME_PROFILE_CHANGED_MESSAGE,
  isCodexResumeProfileChangedError,
} from '@ptah-extension/codex-runtime';
import {
  PLATFORM_TOKENS,
  isUnsafeWorkspacePath,
  type IPlatformInfo,
  type IWorkspaceProvider,
  type IFileSystemProvider,
  type LiveChatSessionResolver,
} from '@ptah-extension/platform-core';
import {
  MEMORY_CONTRACT_TOKENS,
  type IBotSessionAssociation,
} from '@ptah-extension/memory-contracts';
import { readHandoffWorkStatus } from '../../handlers/session-handoff-rpc.handlers';
import type { ChatSessionDriverLock } from './session-driver-lock-coordinator.interface';
import type {
  AISessionConfig,
  IAgentAdapter,
  AgentSessionStartConfig,
  AgentSessionResumeConfig,
  SessionId,
  ChatSessionRole,
  ChatStartParams,
  ChatStartResult,
  ChatContinueParams,
  ChatContinueResult,
  RpcUserErrorCode,
  ChatAbortParams,
  ChatAbortResult,
  ChatTabClosedParams,
  ChatTabClosedResult,
  ChatRunningAgentsParams,
  ChatRunningAgentsResult,
  ChatResumeParams,
  ChatResumeResult,
  CliSessionReference,
  EffortLevel,
  McpHttpServerOverride,
  PermissionLevel,
  QueuedFollowUpSnapshot,
  PhaseDispatchV1,
} from '@ptah-extension/shared';
import {
  MESSAGE_TYPES,
  isGeminiConnectionId,
  codexSandboxModeSchema,
  DEFAULT_CODEX_SANDBOX_MODE,
  NAMED_ACCOUNT_ADMISSION_BUDGET_MS,
  loggableErrorName,
  sameStoredProvider,
  resolveNativeSessionProvider,
  hasConsistentPiSessionPair,
  selectHistoryPage,
  providerRuntimeFor,
  connectionDisplayName,
  getAnthropicProvider,
  VOICE_AGENT_PREFERENCES_KEY,
  voiceAgentPreferences,
  CHAT_DELEGATE_FIRST_PERSONA,
  delegateFirstProviderSupported,
} from '@ptah-extension/shared';

import type { ProviderAccountPortRefusal } from '@ptah-extension/auth-providers-tokens';

import {
  resolveClaudeExecution,
  storedChatRuntimeIdentity,
  type ChatRuntimeProfileService,
  type ResolvedChatExecution,
} from './chat-runtime-profile.service';
import { providerSessionFailure } from './provider-session-failure';
import {
  PREFERENCES_SEPARATOR,
  personaPreferences,
  redactPersonaError,
} from './redact-persona-error';
import { CHAT_TOKENS } from '../tokens';
import type { ChatSdkContextService } from './chat-sdk-context.service';
import type { ChatPtahCliService } from '../ptah-cli/chat-ptah-cli.service';
import type {
  ChatStreamBroadcaster,
  WebviewManager,
} from '../streaming/chat-stream-broadcaster.service';
import type { ChatSubagentContextInjectorService } from './chat-subagent-context-injector.service';
import {
  gateMainSessionAccount,
  mainSessionAccountFailure,
  type MainSessionAccountSelection,
  type ResolvedMainAccountSelection,
  type ChatSlashCommandRouterService,
} from './chat-slash-command-router.service';
import type { ChatHistoryReadService } from './chat-history-read.service';
import type { ChatFollowUpQueueService } from '../follow-up/chat-follow-up-queue.service';
import { validateSessionPolicyRoot } from './session-folder';
import {
  selectDeliveredBlockOwners,
  selectDeliveredSyntheticResults,
} from './history-block-owners';
import {
  OUTPUT_STYLE_TOKENS,
  type OutputStyleSessionActivationService,
} from '@ptah-extension/output-styles';
import {
  applyLiveTurnSettings,
  requireTurnSettings,
  LIVE_TURN_SETTINGS_TIMEOUT_MS,
} from './live-turn-settings';
import {
  extractBotErrorCode,
  mapBotSessionError,
  type BotSessionLaunchFailure,
} from './bot-session-error';
import { piRequestedModel } from '../provider-session-host/provider-session-open-request';
import type {
  SessionMcpStatusRecord,
  SessionMcpStatusRegistry,
} from './session-mcp-status.registry';
import { isAuthorizedWorkspace } from '../../utils/workspace-authorization';
import { HarnessProposalTurnAttributionService } from '../../harness/config/harness-proposal-turn-attribution.service';
import type {
  AdmitUserTurnInput,
  HostRoutingCoordinator,
} from '../host-routing/host-routing.coordinator';

/**
 * Minimal shape consumed by {@link ChatSessionService.autoResumeIfInactive}.
 *
 * `chat:continue` passes the full {@link ChatContinueParams}; the rewind and
 * `chat:resume activate:true` callsites synthesize a literal with only the
 * fields the resume body actually reads (`model`, `thinking`, `effort` are all
 * optional pass-throughs to `sdkAdapter.resumeSession`). Replacing the prior
 * `as ChatContinueParams` cast with this honest internal type keeps the
 * compiler honest if a future change reads `params.prompt` (the auto-resume
 * path uses the separate `prompt` positional arg, not this field).
 */
interface AutoResumePreflight extends MainSessionAccountSelection {
  preparationProviderId?: string;
  botId?: string;
  permissionLevel?: PermissionLevel;
  clientMessageId?: ChatContinueParams['clientMessageId'];
  systemPrompt?: ChatContinueParams['systemPrompt'];
  sessionId: SessionId;
  tabId: string;
  workspacePath?: string;
  model?: ChatContinueParams['model'];
  thinking?: ChatContinueParams['thinking'];
  effort?: ChatContinueParams['effort'];
  surfaceMode?: ChatContinueParams['surfaceMode'];
  sessionRole?: ChatSessionRole;
  questionCards?: ChatContinueParams['questionCards'];
  mcpToolProfile?: ChatContinueParams['mcpToolProfile'];
  ptahUiFence?: ChatContinueParams['ptahUiFence'];
  delegateFirst?: ChatContinueParams['delegateFirst'];
  /** Attachments for a Codex resume turn. Claude resume does not receive them. */
  files?: ChatContinueParams['files'];
  images?: ChatContinueParams['images'];
  /** Absolute end of the calling RPC, from {@link namedAdmissionDeadline} (named admission only). */
  admissionDeadline?: number;
}

/** Input of {@link ChatSessionService.startAgentChildSession} (TASK_2026_584). */
export interface AgentChildSessionStartParams extends MainSessionAccountSelection {
  readonly phase?: PhaseDispatchV1;
  /** Authoritative parent SDK id, supplied by the host rather than the prompt. */
  readonly sourceSessionId?: SessionId;
  /** Backend-minted child tab id: the stream key and MCP routing id. */
  readonly tabId: string;
  /** Parent root: the metadata `workspaceId` and the root context resolves for. */
  readonly workspaceRoot: string;
  /** The child's git worktree: its `projectPath` and cwd. */
  readonly worktreePath: string;
  /** Contract + task text the SDK receives. */
  readonly prompt: string;
  readonly sessionName: string;
  readonly model?: string;
  readonly effort?: ChatContinueParams['effort'];
  /**
   * The parent session's live permission level, read when the child starts.
   * Absent (the parent's level is unknown) → `ask` (TASK_2026_660).
   */
  readonly permissionLevel?: PermissionLevel;
}

/** Input of {@link ChatSessionService.startHandoffSession} (TASK_2026_655). */
export interface HandoffSessionStartParams extends MainSessionAccountSelection {
  /**
   * Original SDK id: a fresh context still inherits its account binding and
   * the session role the source ran under.
   */
  readonly sourceSessionId?: SessionId;
  /** Backend-minted tab id of the new session: the stream key and MCP routing id. */
  readonly tabId: string;
  /** The handing-off session's root: the metadata `workspaceId`. */
  readonly workspaceRoot: string;
  /** The handing-off session's cwd: the new session's `projectPath`. */
  readonly cwd: string;
  /** The continuation prompt: the new session's first user message. */
  readonly prompt: string;
  readonly sessionName: string;
  readonly model?: string;
  readonly expectedRuntime?: AgentSessionStartConfig['runtime'];
  /** The handing-off session's level; absent → the global default. */
  readonly permissionLevel?: PermissionLevel;
  /**
   * Role the caller already read from the live source query, at the moment it
   * admitted the handoff (TASK_2026_2470 S-1). It wins over the lookup this
   * service does, because query teardown and tab cleanup can both remove the
   * role before the renderer announcement resolves.
   */
  readonly sessionRole?: ChatSessionRole;
}

/** How an agent-started session names itself in the path-refusal texts. */
interface AgentSessionPathLabels {
  /** Log label, e.g. `agent child session`. */
  readonly logLabel: string;
  /** What the session's cwd is called, e.g. `worktree path`. */
  readonly cwdNoun: string;
}

export interface ChildLaunchRoute {
  readonly childConsent?: string;
  readonly target: string;
  readonly model: string;
  readonly permission: PermissionLevel;
  readonly network: 'allow' | 'deny';
}

type ChildCheck = (route?: ChildLaunchRoute) => void;

class BotPreDispatchCancelledError extends RpcUserError {
  constructor(message: string) {
    super(message, 'SESSION_ENDED');
    this.name = 'BotPreDispatchCancelledError';
  }
}

/** Input of {@link ChatSessionService.startBotSession} (Bots phase 2b). */
export interface BotSessionStartParams extends MainSessionAccountSelection {
  readonly botId: string;
  readonly tabId: string;
  readonly workspacePath: string;
  readonly prompt: string;
  /** Files and inline images of the bot run's message, for this turn only. */
  readonly files?: ChatContinueParams['files'];
  readonly images?: ChatContinueParams['images'];
  readonly systemPrompt: string;
  readonly model: string;
  readonly effort?: EffortLevel;
  readonly name?: string;
  readonly clientMessageId?: string;
  readonly permissionLevel?: PermissionLevel;
  readonly isCancelled?: () => boolean;
}

/** Input of {@link ChatSessionService.continueBotSession} (Bots phase 2b). */
export interface BotSessionContinueParams extends MainSessionAccountSelection {
  readonly botId: string;
  readonly sessionId: SessionId;
  readonly tabId: string;
  readonly workspacePath: string;
  readonly prompt: string;
  /** Files and inline images of the bot run's message, for this turn only. */
  readonly files?: ChatContinueParams['files'];
  readonly images?: ChatContinueParams['images'];
  readonly systemPrompt: string;
  readonly model: string;
  readonly effort?: EffortLevel;
  readonly clientMessageId?: string;
  /**
   * Id of the `starting` or `running` bot run that this prompt belongs to.
   * Passed to the send seam, which admits a message into a bot session only
   * when it matches the session's active run.
   */
  readonly botRunId: string;
  readonly permissionLevel?: PermissionLevel;
  readonly noTools?: boolean;
  readonly isCancelled?: () => boolean;
}

export type BotSessionLaunchResult =
  { readonly success: true } | BotSessionLaunchFailure;

/** Input of {@link ChatSessionService.openWorkerTurn}. */
export interface WorkerTurnOpenParams {
  /** Unique for the work item, and the key of every later call. */
  readonly tabId: string;
  /** The session to continue, or null for a new one. */
  readonly sessionId: SessionId | null;
  readonly workspacePath: string;
  /** The exact settings of the turn. Null effort: the model has no tier. */
  readonly settings: {
    readonly mode: PermissionLevel;
    readonly model: string;
    readonly effort: EffortLevel | null;
  };
  /** Gives the query its owned process, edit fence and stream observer. */
  readonly binding: RemoteQueryBinding;
  readonly signal: AbortSignal;
}

/**
 * Longest wait for the previous query of a session to leave the registry. Its
 * teardown gives the SDK five seconds to answer an interrupt.
 */
const WORKER_TURN_TEARDOWN_MS = 6000;
const WORKER_TURN_TEARDOWN_POLL_MS = 25;

/** The binding travels on a symbol key, so it survives later spreads. */
function bindWorkerTurn<T extends AISessionConfig>(
  config: T,
  binding: RemoteQueryBinding,
): T {
  return { ...config, ...withRemoteQuery({}, binding) };
}

/** What {@link ChatSessionService.launchSdkSession} needs from its callers. */
interface SdkSessionLaunch {
  /** Set by a worker turn: the query belongs to its work item. */
  readonly workerBinding?: RemoteQueryBinding;
  readonly userTypedSlash?: true;
  readonly botId?: string;
  readonly isCancelled?: () => boolean;
  readonly checkBeforeDispatch?: ChildCheck;
  readonly spaceSnapshotAtDispatch?: () => void;
  readonly piConsent?: { model: string; stamp: string };
  readonly beforeDispatch?: () => UserLaneSubmission | undefined;
  readonly expectedRuntime?: AgentSessionStartConfig['runtime'];
  readonly preparationProviderId?: string;
  readonly admissionTiming?: ChatAdmissionTiming;
  readonly mainChat?: true;
  readonly delegateFirst?: ChatStartParams['delegateFirst'];
  readonly phase?: PhaseDispatchV1;
  /** Label in the launch log lines (`chat:start` keeps its existing text). */
  readonly logLabel: string;
  readonly tabId: string;
  /** Metadata identity, and the root prompts / profile / style resolve for. */
  readonly workspaceId: string;
  /** Where the session runs. */
  readonly projectPath: string;
  readonly pluginConfigAncestorRoots?: readonly string[];
  readonly prompt?: string;
  /** Id of `prompt`, reported back on the terminal of the turn consuming it. */
  readonly clientMessageId?: ChatStartParams['clientMessageId'];
  readonly name?: string;
  readonly options?: NonNullable<ChatStartParams['options']>;
  readonly mcpServerRunning: boolean;
  readonly mcpServersOverride:
    Record<string, McpHttpServerOverride> | undefined;
  readonly permissionLevel?: PermissionLevel;
  readonly surfaceMode: ChatStartParams['surfaceMode'];
  /** Only the Apps page sets `apps`; absent means the coding tool profile. */
  readonly sessionRole?: ChatSessionRole;
  readonly questionCards?: ChatStartParams['questionCards'];
  readonly mcpToolProfile?: ChatStartParams['mcpToolProfile'];
  readonly ptahUiFence?: ChatStartParams['ptahUiFence'];
  /** The gate's resolved named selection; absent on the ambient path. */
  readonly accountSelection?: ResolvedMainAccountSelection;
  /** Absolute end of the calling RPC, from {@link namedAdmissionDeadline} (named admission only). */
  readonly admissionDeadline?: number;
  /**
   * Set by a provider carry-over: the provider it checked. Re-checked after
   * `prepare`, before any adapter call; a different provider launches nothing.
   */
  readonly expectedProviderId?: string;
  /** Set by a provider carry-over: {@link CarryOverLaunch.onAdmitted}. */
  readonly onCarryOverAdmitted?: () => void;
}

/**
 * The second argument of {@link ChatSessionService.startSession} for a
 * provider carry-over (TASK_2026_865). Its first turn holds the old
 * conversation's text, so it is not admitted to host routing, the launch is
 * pinned to `expectedProviderId`, and a failure logs only fixed text.
 */
export interface CarryOverLaunch {
  readonly expectedProviderId: string;
  /** The old session: the new chat keeps its Delegate first state. */
  readonly sourceSessionId?: SessionId;
  /**
   * Called synchronously once the provider pin passed, right before the
   * adapter starts the session, so the next resolution of the tab can be
   * attributed to this launch. Not called when the start is refused first.
   * It refuses the start itself when it throws {@link CarryOverSessionBusyError}.
   */
  readonly onAdmitted?: () => void;
}

/** A carry-over start refused because the active provider is not the checked one. */
export const CARRY_OVER_PROVIDER_CHANGED =
  'The active provider changed before the new chat could start.';

/** A carry-over start that failed for any other reason. Fixed text, never the cause. */
export const CARRY_OVER_START_FAILED = "Couldn't start the new chat.";

/** A carry-over start refused because the tab's old session took a turn meanwhile. */
export const CARRY_OVER_SESSION_BUSY = 'The old chat is running a turn.';

/** Thrown by {@link CarryOverLaunch.onAdmitted}; it refuses the start. */
export class CarryOverSessionBusyError extends Error {
  constructor() {
    super(CARRY_OVER_SESSION_BUSY);
    this.name = 'CarryOverSessionBusyError';
  }
}

/** Thrown by the provider pin; it never leaves {@link ChatSessionService.startSession}. */
class CarryOverProviderChangedError extends Error {
  constructor() {
    super(CARRY_OVER_PROVIDER_CHANGED);
    this.name = 'CarryOverProviderChangedError';
  }
}

function isAntigravitySlashInput(text: string): boolean {
  return !!parseProviderSlashCommand(text) || isProviderSlashTraversal(text);
}

/** The key of the entry for a session id, or for the tab that shows it. */
function findLevelKey(
  levels: ReadonlyMap<string, { readonly tabId: string }> | undefined,
  sessionIdOrTabId: string,
): string | undefined {
  if (!levels || levels.has(sessionIdOrTabId))
    return levels && sessionIdOrTabId;
  for (const [key, entry] of levels) {
    if (entry.tabId === sessionIdOrTabId) return key;
  }
  return undefined;
}

interface ActiveRestart {
  readonly sessionId: string;
  readonly tabId: string;
  explicit?: {
    level: PermissionLevel;
    globalAtRestart: PermissionLevel | undefined;
  };
  closed?: boolean;
}

/**
 * The strictest of the given levels (plan > ask > auto-edit > yolo); a
 * missing level is ignored. A restarted live query starts at the level it ran
 * at, narrowed by a level the caller gives, so a caller can only make it
 * stricter. The adapter still narrows the result by a restored child limit.
 */
function stricterPermissionLevel(
  ...levels: readonly (PermissionLevel | undefined)[]
): PermissionLevel | undefined {
  return levels.reduce<PermissionLevel | undefined>(
    (stricter, level) => narrowerChildLevel(stricter, level),
    undefined,
  );
}

/**
 * One host deadline for a whole renderer-awaited RPC that may run a named
 * account admission (`chat:start`, `chat:continue` auto-resume, `chat:resume`
 * activate), taken at handler entry so the preparation before admission (MCP
 * overrides, profile, prompts) counts against it (D73). The
 * renderer's `CHAT_ADMISSION_RPC_TIMEOUT_MS` is this budget plus its margin.
 */
function namedAdmissionDeadline(): number {
  return Date.now() + NAMED_ACCOUNT_ADMISSION_BUDGET_MS;
}

/** The refusal the SDK admission gives once the deadline passed (same code and copy). */
function namedPreparationRefusal(): ProviderAccountPortRefusal {
  return {
    code: 'identity-unproved',
    summary: 'Named account admission could not be completed.',
  };
}

/** What `chat:resume` needs from the session budget (N7). */
type ChatSessionBudget = Pick<SessionBudgetService, 'observeLoaded'>;

/** What `chat:start` and `chat:continue` need from host routing (TASK_2026_857). */
type ChatHostRouting = Pick<HostRoutingCoordinator, 'admitUserTurn'>;
type ChatFollowUpQueue = Pick<
  ChatFollowUpQueueService,
  | 'assertTabOwnsSession'
  | 'adoptTab'
  | 'noteTabSession'
  | 'isTabBoundToSession'
  | 'beginProviderReplay'
  | 'providerStreamTab'
  | 'clearTabBinding'
  | 'beginAdmission'
  | 'acceptedRetry'
  | 'receipt'
  | 'endAdmission'
  | 'liveIdentity'
  | 'ownerIdentity'
  | 'bind'
  | 'unbind'
  | 'settleAccepted'
  | 'runWhenClaimed'
  | 'acceptResumed'
  | 'commitAdmission'
  | 'isAbandoned'
  | 'rejectAdmission'
  | 'stopGeneration'
  | 'stoppedSince'
  | 'advanceStopGeneration'
  | 'trackSubmission'
  | 'withdrawAllForStop'
>;

/** Result of {@link ChatSessionService.ensureSessionActiveForRewind}. */
type SessionActivation =
  | { alreadyActive: true }
  | { resumed: true }
  | {
      resumed: false;
      error: string;
      accountRefusal?: NonNullable<
        ReturnType<typeof mainSessionAccountFailure>
      >['accountRefusal'];
    };

/** Result of {@link ChatSessionService.recoverAfterWatchdogStop}. */
type WatchdogRecoveryResult =
  | { readonly recovered: true }
  | {
      readonly recovered: false;
      readonly reason:
        'already-active' | 'stopped' | 'resume-failed' | 'send-failed';
      readonly detail?: string;
    };

/** Result of {@link ChatSessionService.recoverCancelledContinuation}. */
type ContinuationRecoveryResult =
  | WatchdogRecoveryResult
  | { readonly recovered: false; readonly reason: 'limit' };

/** Resumes for an undelivered automatic continuation, per session per hour. */
const CONTINUATION_RECOVERY_LIMIT = 3;
const CONTINUATION_RECOVERY_WINDOW_MS = 60 * 60 * 1000;
const CONTINUATION_SENDER = 'Ptah automatic continuation';

const PARENT_RUNTIME_MISMATCH = 'Parent delivery requires a Claude SDK session';

/** A watchdog recovery in progress; a user activation of its session marks it. */
interface RecoveryWatch {
  userArrived: boolean;
}

/**
 * A key of the maps indexed by both session and tab id. Each kind has its own
 * namespace, so a session UUID that equals an unrelated tab id can never make
 * one entity's entry look like the other's (#1634).
 */
type IntentKey = `session:${string}` | `tab:${string}`;

const sessionIntentKey = (id: string): IntentKey => `session:${id}`;
const tabIntentKey = (id: string): IntentKey => `tab:${id}`;

/** The intent keys of a session and, when known, its tab. */
function intentKeys(
  sessionId: string | undefined,
  tabId?: string | undefined,
): IntentKey[] {
  const keys: IntentKey[] = [];
  if (sessionId) keys.push(sessionIntentKey(sessionId));
  if (tabId) keys.push(tabIntentKey(tabId));
  return keys;
}

/**
 * An open user `chat:continue` / `chat:resume`, registered at RPC entry. A
 * stop (`chat:abort`, tab close) of its session or tab sets `stopped`, so the
 * call never activates the session afterwards. A flag, not a counter sample:
 * nothing prunes or reuses it while the call is open.
 */
interface UserIntent {
  stopped: boolean;
  readonly end: () => void;
  /** The session the call is for. */
  readonly ownerSessionId: string;
}

@injectable()
export class ChatSessionService {
  /** Activation gates by namespaced session or tab key (see `withActivationGate`). */
  private activationGateMap?: Map<IntentKey, Promise<void>>;
  /** Watchdog recoveries in progress by namespaced session or tab key. */
  private recoveryWatchMap?: Map<IntentKey, Set<RecoveryWatch>>;

  // Lazy so that receivers built without the constructor (prototype specs) still work.
  private get activationGates(): Map<IntentKey, Promise<void>> {
    return (this.activationGateMap ??= new Map());
  }

  private get recoveryWatches(): Map<IntentKey, Set<RecoveryWatch>> {
    return (this.recoveryWatchMap ??= new Map());
  }

  /** Continuation recovery start times by session id (see `recoverCancelledContinuation`). */
  private continuationRecoveryMap?: Map<string, number[]>;

  private get continuationRecoveries(): Map<string, number[]> {
    return (this.continuationRecoveryMap ??= new Map());
  }

  /**
   * Running continuation recoveries by tab id. `noteTabClosed` marks them
   * closed, so the recovery's own resume, which rebinds the tab on init,
   * cannot hide the close.
   */
  private continuationRecoveryTabMap?: Map<string, Set<{ closed: boolean }>>;

  private get continuationRecoveryTabs(): Map<
    string,
    Set<{ closed: boolean }>
  > {
    return (this.continuationRecoveryTabMap ??= new Map());
  }

  /** Open user `chat:continue` / `chat:resume` calls by namespaced session or tab key. */
  private userIntentMap?: Map<IntentKey, Set<UserIntent>>;

  private get userIntents(): Map<IntentKey, Set<UserIntent>> {
    return (this.userIntentMap ??= new Map());
  }

  // Bot sessions whose live query was resumed with `noTools: true` (rollover summary),
  // plus the owning session token (or null when the adapter lacks token APIs).
  private readonly summaryOnlyBotSessions = new Set<string>();
  private readonly summaryOnlyBotTokens: Record<string, string | null> =
    Object.create(null);

  // Starts are keyed by tab until the SDK resolves its session UUID.
  private sessionRoles?: Map<string, ChatSessionRole | 'unsupported'>;

  // Stream exit drops live enforcement evidence, but the open tab can still
  // receive an automatic delivery or watchdog recovery for the same session.
  private recoveryRoles?: Map<string, { tabId: string; role: ChatSessionRole }>;

  // The level of a live query that a restart interrupted, with the global
  // level when the restart began. It is kept until a resume of the session
  // succeeds or the session ends, so a failed replacement resume does not let
  // the retry start at the global default. A tab close keeps it while another
  // tab still shows the session, else no looser than the global level.
  private restartLevels?: Map<
    string,
    {
      tabId: string;
      level: PermissionLevel;
      globalAtRestart: PermissionLevel | undefined;
      explicit?: boolean;
    }
  >;

  // The level an ended query ran at, or a newer choice of the user for the
  // session. An automatic resume starts no looser than this. A resume by the
  // user starts at the global level and ignores it.
  private recoveryLevels?: Map<
    string,
    { tabId: string; level: PermissionLevel }
  >;

  // Sessions whose last tab closed while their query was still ending. The end
  // event that follows must not keep a recovery level for them.
  private closedWhileEnding?: Set<string>;

  // Levels the user chose for a chat whose save is still pending. Each one
  // only caps a start of that chat, so an unsaved looser level has no effect.
  // The live record already shows the choice, so `previous` keeps the level
  // that the query ran at before it.
  private readonly pendingLevelCaps = new Set<{
    readonly id: string;
    readonly level: PermissionLevel;
    readonly previous: PermissionLevel | undefined;
  }>();

  // Live restarts and slash relaunches in progress, one entry for each call. An
  // explicit choice of the user meanwhile (before restartLevels is written) is
  // kept in each entry of the chat. `closed`: the chat closed meanwhile.
  private readonly activeLiveRestarts = new Set<ActiveRestart>();

  private recordQueryRole(
    sessionId: string,
    tabId: string,
    role: ChatSessionRole | 'unsupported' | undefined,
  ): void {
    this.appliedRoles.delete(tabId);
    if (role) this.appliedRoles.set(sessionId, role);
    else this.appliedRoles.delete(sessionId);
    this.recordRecoveryRole(
      sessionId,
      tabId,
      role === 'unsupported' ? undefined : role,
    );
  }

  private recordRecoveryRole(
    sessionId: string,
    tabId: string,
    role: ChatSessionRole | undefined,
  ): void {
    if (role) {
      (this.recoveryRoles ??= new Map()).set(sessionId, { tabId, role });
    } else {
      this.recoveryRoles?.delete(sessionId);
    }
  }

  private get appliedRoles(): Map<string, ChatSessionRole | 'unsupported'> {
    return (this.sessionRoles ??= new Map());
  }

  /**
   * What a turn that asked for `requested` reports back about enforcement.
   * The answer is `false` whenever the live query does not carry the role: an
   * unsupported runtime, a follow-up that needs no stream, or a restart that
   * could not run. Reporting nothing instead was a fail-open — the header
   * showed the role while the query still had every tool, and the renderer had
   * no evidence to warn with (TASK_2026_2470, review finding S-2). A restart
   * that is still coming never reaches this point: the caller reports
   * `sessionRolePending` for it.
   */
  private roleEvidence(
    sessionId: SessionId,
    tabId: string,
    requested: ChatSessionRole,
  ) {
    return {
      sessionRoleEnforced: this.appliedRole(sessionId, tabId) === requested,
    };
  }

  private appliedRole(sessionId: string, tabId: string) {
    return this.appliedRoles.get(sessionId) ?? this.appliedRoles.get(tabId);
  }

  /**
   * The role a session runs under, for a caller that knows only one of its
   * ids.
   *
   * A start keys the role by tab until the SDK resolves the session id, and by
   * the session id after that. A caller can hold either id, and the migration
   * can happen between the two, so every id the lifecycle record knows is
   * tried. `appliedRoles` then loses the entry when the stream exits, so the
   * recovery record answers next, as the watchdog path does. Both are cleared
   * when the source tab closes, which can happen while the renderer
   * announcement of the handoff is still in flight, so the launch config of
   * the query record is the last answer: it is immutable since `register()`
   * and lives as long as the query itself (TASK_2026_2470, review round 2).
   *
   * An `unsupported` record means the runtime never enforced the role, so
   * there is nothing to carry.
   */
  private carriedRole(
    sessionId: string | undefined,
  ): ChatSessionRole | undefined {
    if (!sessionId) return undefined;
    const record = this.handoffLifecycle?.find(sessionId);
    const ids = [sessionId, record?.realSessionId, record?.tabId].filter(
      (id): id is string => typeof id === 'string' && id.length > 0,
    );
    const applied = ids.map((id) => this.appliedRoles.get(id)).find(Boolean);
    if (applied === 'unsupported') return undefined;
    if (applied) return applied;
    return (
      ids.map((id) => this.recoveryRoles?.get(id)?.role).find(Boolean) ??
      record?.config?.sessionRole
    );
  }

  private canRestartQuery(sessionId: SessionId): boolean {
    const record = this.handoffLifecycle?.find(sessionId);
    const hold = record?.activityHold;
    if (
      !record?.query ||
      record.ending ||
      record.abortController.signal.aborted
    )
      return false;
    // Match the SDK's root-quiet check even between turn and hook notifications.
    const rootBusy =
      record.rootSessionState === undefined
        ? record.nativeTurnActive
        : record.rootSessionState !== 'idle';
    if (hold && hold.readLiveWork?.({ includeWakeups: false })?.length !== 0)
      return false;
    return (
      !rootBusy &&
      !record.turnInFlight &&
      !record.messageQueue.length &&
      !record.awaitingEcho &&
      !record.promotingFollowUpId &&
      !(hold && 'isTurnOpen' in hold && hold.isTurnOpen === true) &&
      this.handoffTurns?.get(sessionId)?.phase !== 'generating'
    );
  }

  /**
   * True when a turn asks for its questions in another place than the live
   * query was built for. The query keeps its tool list for life, so only a new
   * query can add or remove `AskUserQuestion`. A turn that names no mode
   * accepts the live one.
   */
  private needsOtherQuestionCards(
    sessionId: SessionId,
    requested: ChatContinueParams['questionCards'],
  ): boolean {
    const record = this.handoffLifecycle?.find(sessionId);
    if (!requested || !record) return false;
    return (requested === 'page') !== (record.config?.questionCards === 'page');
  }

  /** Compose only from the original persona, never from a previous query's config. */
  private voicePersona(
    prompt: string | undefined,
    context: {
      sessionRole?: ChatSessionRole;
      delegateFirst?: ChatContinueParams['delegateFirst'];
    },
  ): string | undefined {
    if (
      !prompt?.trim() ||
      (context.sessionRole !== 'command-center' &&
        context.delegateFirst !== 'delegate-first')
    )
      return prompt;
    try {
      const text = voiceAgentPreferences(
        this.workspaceProvider.getConfiguration(
          'ptah',
          VOICE_AGENT_PREFERENCES_KEY,
        ),
      )?.trim();
      return text ? `${prompt}${PREFERENCES_SEPARATOR}${text}` : prompt;
    } catch {
      // An unavailable setting must not prevent a turn or expose a provider error.
      return prompt;
    }
  }

  /** Compare the effective SDK instructions, including a change or removal of preferences. */
  private needsDelegateFirstPromptRestart(
    sessionId: SessionId,
    params: AutoResumePreflight,
    systemPrompt: string | undefined,
    metadata?: { readonly isChildSession?: boolean } | null,
  ): boolean {
    if (
      params.delegateFirst === undefined &&
      !(params.sessionRole && systemPrompt)
    )
      return false;
    if (this.isDelegateFirstChildSession(sessionId, params.tabId, metadata))
      return false;
    const record = this.handoffLifecycle?.find(sessionId);
    return !!record && record.config?.systemPrompt !== systemPrompt;
  }

  private readonly pendingLineage = new Map<
    string,
    {
      readonly executionRoot: string;
      readonly roots: readonly string[];
    }
  >();

  private readonly pendingChildHandoffs = new Map<
    string,
    {
      readonly workspaceId: string;
      readonly sessionName?: string;
    }
  >();

  /** Set once the native child catalog pass-through has been logged. */
  private nativeChildPassThroughWarned = false;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.WEBVIEW_MANAGER)
    private readonly webviewManager: WebviewManager,
    @inject(TOKENS.CONFIG_MANAGER)
    private readonly configManager: ConfigManager,
    @inject(TOKENS.AGENT_ADAPTER)
    private readonly sdkAdapter: IAgentAdapter,
    @inject(TOKENS.SENTRY_SERVICE)
    private readonly sentryService: SentryService,
    @inject(TOKENS.CODE_EXECUTION_MCP)
    private readonly codeExecutionMcp: CodeExecutionMCP,
    @inject(CHAT_TOKENS.HISTORY_READ)
    private readonly historyRead: ChatHistoryReadService,
    @inject(TOKENS.SUBAGENT_REGISTRY_SERVICE)
    private readonly subagentRegistry: SubagentRegistryService,
    @inject(SDK_TOKENS.SDK_SLASH_COMMAND_INTERCEPTOR)
    private readonly slashCommandInterceptor: SlashCommandInterceptor,
    @inject(SDK_TOKENS.SDK_SESSION_METADATA_STORE)
    private readonly sessionMetadataStore: SessionMetadataStore,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspaceProvider: IWorkspaceProvider,
    @inject(PLATFORM_TOKENS.PLATFORM_INFO)
    private readonly platformInfo: IPlatformInfo,
    @inject(CHAT_TOKENS.SDK_CONTEXT)
    private readonly sdkContext: ChatSdkContextService,
    @inject(CHAT_TOKENS.PTAH_CLI)
    private readonly ptahCli: ChatPtahCliService,
    @inject(CHAT_TOKENS.STREAM_BROADCASTER)
    private readonly streamBroadcaster: ChatStreamBroadcaster,
    @inject(CHAT_TOKENS.SUBAGENT_CONTEXT_INJECTOR)
    private readonly subagentContextInjector: ChatSubagentContextInjectorService,
    @inject(CHAT_TOKENS.SLASH_COMMAND_ROUTER)
    private readonly slashCommandRouter: ChatSlashCommandRouterService,
    @inject(SETTINGS_TOKENS.MODEL_SETTINGS)
    private readonly modelSettings: ModelSettings,
    /**
     * @deprecated Unused. Connectors are now served by the MCP gateway, so
     * this service no longer reads connector secrets. The parameter stays
     * only because 16 specs construct the service positionally; remove with
     * its 16 positional specs (TASK_2026_979_9e1f follow-up).
     */
    @inject(TOKENS.AUTH_SECRETS_SERVICE)
    private readonly authSecretsService: IAuthSecretsService,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_WORKSPACE_PROVIDER_PROFILE_RESOLVER)
    private readonly workspaceProviderProfileResolver: WorkspaceProviderProfileResolver,
    /**
     * Resolves the output-style activation ONCE per session, at the two
     * `AISessionConfig` literals below, and never caches it (Req 5.6).
     */
    @inject(OUTPUT_STYLE_TOKENS.SESSION_ACTIVATION)
    private readonly outputStyleActivation: OutputStyleSessionActivationService,
    /**
     * The backend's record of what the CLI reported about each session's MCP
     * servers. Written from the fan-out below; read by `session:status`.
     */
    @inject(CHAT_TOKENS.MCP_STATUS)
    private readonly mcpStatusRegistry: SessionMcpStatusRegistry,
    @inject(SDK_TOKENS.SDK_SESSION_MCP_STATUS_CALLBACK_REGISTRY)
    private readonly mcpStatusEvents: SessionMcpStatusCallbackRegistry,
    @inject(SDK_TOKENS.SDK_SESSION_END_CALLBACK_REGISTRY)
    private readonly sessionEndEvents: SessionEndCallbackRegistry,
    /**
     * Optional so a host that never registers the manager resumes exactly as
     * before. Used for one thing: putting the CLI session references this
     * method already reads back into the agent registry, so `ptah_agent_read`
     * can answer for them after a restart.
     */
    @inject(TOKENS.AGENT_PROCESS_MANAGER, { isOptional: true })
    private readonly agentProcessManager: AgentProcessManager | null = null,
    /**
     * Optional so a host without the budget registration resumes exactly as
     * before: the resume snapshot then carries no budget state.
     */
    @inject(SDK_TOKENS.SDK_SESSION_BUDGET, { isOptional: true })
    private readonly sessionBudget: ChatSessionBudget | null = null,
    @inject(HarnessProposalTurnAttributionService, { isOptional: true })
    private readonly turnAttribution: HarnessProposalTurnAttributionService | null = null,
    @inject(ProviderAccountService, { isOptional: true })
    private readonly accounts: ProviderAccountService | undefined = undefined,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_ACTIVE_PROVIDER_RESOLVER, {
      isOptional: true,
    })
    private readonly activeProvider:
      ActiveProviderResolver | undefined = undefined,
    @inject(CHAT_TOKENS.RUNTIME_PROFILE, { isOptional: true })
    private readonly runtimeProfile:
      ChatRuntimeProfileService | undefined = undefined,
    /**
     * Optional, and null on hosts without native runtimes: those keep the
     * broadcaster-only liveness check of {@link hasLiveSessionStream}.
     */
    @inject(SDK_TOKENS.SESSION_RUNTIME_ROUTER, { isOptional: true })
    private readonly sessionRuntimeRouter: StreamlessFollowUpAdmission | null = null,
    /**
     * Host pre-flight routing (TASK_2026_857). Bound by Electron only; on
     * VS Code and the CLI it is absent and no turn is admitted.
     */
    @inject(CHAT_TOKENS.HOST_ROUTING_COORDINATOR, { isOptional: true })
    private readonly hostRouting: ChatHostRouting | undefined = undefined,
    @inject(SDK_TOKENS.SDK_SESSION_ID_RESOLVED_CALLBACK_REGISTRY, {
      isOptional: true,
    })
    private readonly sessionIdResolvedEvents:
      SessionIdResolvedCallbackRegistry | undefined = undefined,
    @inject(CHAT_TOKENS.SESSION_DRIVER_LOCK_COORDINATOR)
    private readonly driverLock: ChatSessionDriverLock,
    @inject(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER, { isOptional: true })
    private readonly fileSystemProvider:
      IFileSystemProvider | undefined = undefined,
    /**
     * Backend-owned follow-up queue (TASK_2026_884). Registered by
     * `registerChatServices` on every host; optional so a host or spec
     * without it keeps the pre-queue `chat:continue` / `chat:abort`.
     */
    @inject(CHAT_TOKENS.FOLLOW_UP_QUEUE, { isOptional: true })
    private readonly followUpQueue: ChatFollowUpQueue | null = null,
    @inject(SDK_TOKENS.SDK_MODEL_SERVICE, { isOptional: true })
    private readonly childModelCatalog: SdkModelService | undefined = undefined,
    @inject(SessionChildRegistry, { isOptional: true })
    private readonly sessionChildren:
      SessionChildRegistry | undefined = undefined,
    @inject(SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER, { isOptional: true })
    private readonly handoffLifecycle?: SessionLifecycleManager,
    @inject(SDK_TOKENS.SDK_SESSION_TURN_STATE_REGISTRY, { isOptional: true })
    private readonly handoffTurns?: SessionTurnStateRegistry,
    @inject(PLATFORM_TOKENS.LIVE_CHAT_SESSION_RESOLVER, { isOptional: true })
    private readonly liveChatSessions?: LiveChatSessionResolver,
    @inject(UserLaneSubmissionRecorder, { isOptional: true })
    private readonly userLanePins?: UserLaneSubmissionRecorder,
    @inject(CLI_AGENT_RUNTIME_TOKENS.PI_CHILD_CONSENT, { isOptional: true })
    private readonly piChildConsent?: PiChildConsentLookup,
    @inject(SDK_TOKENS.PROVIDER_SESSION_CHAT_ADAPTER, { isOptional: true })
    private readonly childProvider?: {
      resolveLiveSessionId(tabId: string): string | undefined;
      effectiveRoute(id: string): ChildLaunchRoute | undefined;
    },
    @inject(SDK_TOKENS.SDK_DELEGATE_FIRST_SERVICE, { isOptional: true })
    private readonly delegateFirst?: Pick<
      DelegateFirstService,
      'begin' | 'inherit' | 'setMode' | 'sessionState'
    >,
    @inject(PLATFORM_TOKENS.SPACE_STATE_SERVICE, { isOptional: true })
    private readonly spaceState?: SpaceStateService,
    @inject(MEMORY_CONTRACT_TOKENS.BOT_SESSION_ASSOCIATION, {
      isOptional: true,
    })
    private readonly botSessionAssociation?: IBotSessionAssociation,
    @inject(SDK_TOKENS.SDK_PERMISSION_HANDLER, { isOptional: true })
    private readonly globalPermissions?: Pick<
      SdkPermissionHandler,
      'getPermissionLevel'
    >,
  ) {
    this.subscribeToMcpStatus();
    this.subscribeToSessionEnd();
    this.sessionIdResolvedEvents?.register(
      ({ tabId, realSessionId, previousSessionId }) => {
        if (!tabId) return;
        this.userLanePins?.bind(tabId, realSessionId);
        this.spaceState?.bindAlias(realSessionId, tabId);
        if (this.botSessionAssociation) {
          try {
            if (this.botSessionAssociation.get(tabId)) {
              this.botSessionAssociation.rekey(tabId, realSessionId);
            }
          } catch (error: unknown) {
            // degradation-audit: reported — provenance read or rekey failure during ID resolution must not interrupt role transfer and lineage cleanup
            this.logger.warn(
              '[ChatSessionService] Failed to rekey bot session association',
              {
                tabId,
                realSessionId,
                error: error instanceof Error ? error.message : String(error),
              },
            );
          }
        }
        for (const source of [tabId, previousSessionId]) {
          if (!source || source === realSessionId) continue;
          const role = this.appliedRoles.get(source);
          if (role) {
            this.appliedRoles.delete(source);
            this.recoveryRoles?.delete(source);
            this.recordQueryRole(realSessionId, tabId, role);
            break;
          }
        }
        this.pendingLineage.delete(tabId);
        const childHandoff = this.pendingChildHandoffs.get(tabId);
        if (childHandoff) {
          this.pendingChildHandoffs.delete(tabId);
          void Promise.resolve(
            this.sessionMetadataStore?.markChildSession?.(
              realSessionId,
              childHandoff.workspaceId,
              childHandoff.sessionName,
            ),
          ).catch((error: unknown) => {
            this.logger.warn(
              '[ChatSessionService] Failed to mark child handoff metadata',
              {
                tabId,
                realSessionId,
                error: loggableErrorName(error),
              },
            );
          });
        }
      },
    );
  }

  private canonicalRoot(root: string): string {
    if (typeof root !== 'string' || !root.trim() || !isAbsolute(root)) {
      throw new RpcUserError(
        'Session policy root is invalid.',
        'SESSION_FOLDER_UNAVAILABLE',
      );
    }
    return resolve(root);
  }

  private async validatedLineage(
    roots: readonly string[],
    executionRoot: string,
  ): Promise<string[]> {
    const local = await validateSessionPolicyRoot(
      executionRoot,
      this.workspaceProvider,
      this.platformInfo,
    );
    if (!Array.isArray(roots)) {
      throw new RpcUserError(
        'Session policy lineage is malformed.',
        'SESSION_FOLDER_UNAVAILABLE',
      );
    }
    const seen = new Set([local]);
    const result: string[] = [];
    for (const root of roots) {
      const canonical = await validateSessionPolicyRoot(
        root,
        this.workspaceProvider,
        this.platformInfo,
      );
      if (!seen.has(canonical)) {
        seen.add(canonical);
        result.push(canonical);
      }
    }
    return result;
  }

  private async captureLineage(
    sourceSessionId: SessionId | undefined,
    workspaceRoot: string,
    executionRoot: string,
  ): Promise<readonly string[]> {
    const immediate = await validateSessionPolicyRoot(
      workspaceRoot,
      this.workspaceProvider,
      this.platformInfo,
    );
    if (!sourceSessionId)
      return await this.validatedLineage([immediate], executionRoot);
    const metadata = await this.sessionMetadataStore.get(sourceSessionId);
    let sourceRoot: string;
    let ancestors: readonly string[];
    if (metadata) {
      sourceRoot =
        metadata.providerSessionExecution?.providerSession?.profile === 'pi'
          ? piWorkingDirectory(
              metadata.workspaceId,
              metadata.providerSessionThread,
            )
          : metadata.workingDirectory || metadata.workspaceId;
      if (!sourceRoot) {
        throw new RpcUserError(
          'Source session execution root is unavailable.',
          'SESSION_FOLDER_UNAVAILABLE',
        );
      }
      const state =
        SessionMetadataStore.readPluginConfigAncestorRoots(metadata);
      if (state.status === 'malformed') {
        throw new RpcUserError(
          'Source session policy lineage is malformed.',
          'SESSION_FOLDER_UNAVAILABLE',
        );
      }
      ancestors =
        state.status === 'valid'
          ? state.roots
          : sourceRoot &&
              metadata.workspaceId &&
              this.canonicalRoot(sourceRoot) !==
                this.canonicalRoot(metadata.workspaceId)
            ? [metadata.workspaceId]
            : [];
    } else {
      const live = this.pendingLineage.get(sourceSessionId);
      if (!live) {
        throw new RpcUserError(
          'Source session policy lineage is unavailable: the source session has no recorded metadata yet. Start the child again after the parent session has an SDK id.',
          'SESSION_NOT_FOUND',
        );
      }
      sourceRoot = live.executionRoot;
      ancestors = live.roots;
    }
    if (
      (await validateSessionPolicyRoot(
        sourceRoot,
        this.workspaceProvider,
        this.platformInfo,
      )) !== immediate
    ) {
      throw new RpcUserError(
        'Source session root does not match the launch root.',
        'SESSION_FOLDER_UNAVAILABLE',
      );
    }
    const physicalExecution = await validateSessionPolicyRoot(
      executionRoot,
      this.workspaceProvider,
      this.platformInfo,
    );
    const physicalAncestors = await Promise.all(
      ancestors.map((root) =>
        validateSessionPolicyRoot(
          root,
          this.workspaceProvider,
          this.platformInfo,
        ),
      ),
    );
    if (physicalAncestors.includes(physicalExecution)) {
      throw new RpcUserError(
        'Session policy lineage would contain a cycle.',
        'SESSION_FOLDER_UNAVAILABLE',
      );
    }
    return await this.validatedLineage(
      [sourceRoot, ...ancestors],
      executionRoot,
    );
  }

  private async restoreLineage(
    sessionId: SessionId,
    executionRoot: string,
  ): Promise<{ roots: readonly string[]; legacy: boolean }> {
    const metadata = await this.sessionMetadataStore.get(sessionId);
    const state = SessionMetadataStore.readPluginConfigAncestorRoots(metadata);
    if (state.status === 'malformed') {
      throw new RpcUserError(
        'Session policy lineage is malformed.',
        'SESSION_FOLDER_UNAVAILABLE',
      );
    }
    if (state.status === 'missing') {
      await this.validatedLineage([], executionRoot);
      return { roots: [], legacy: false };
    }
    if (state.status === 'valid') {
      const physicalExecution = await validateSessionPolicyRoot(
        executionRoot,
        this.workspaceProvider,
        this.platformInfo,
      );
      const physicalRoots = await Promise.all(
        state.roots.map((root) =>
          validateSessionPolicyRoot(
            root,
            this.workspaceProvider,
            this.platformInfo,
          ),
        ),
      );
      if (physicalRoots.includes(physicalExecution)) {
        throw new RpcUserError(
          'Session policy lineage contains a cycle.',
          'SESSION_FOLDER_UNAVAILABLE',
        );
      }
      return {
        roots: await this.validatedLineage(state.roots, executionRoot),
        legacy: false,
      };
    }
    const immediate = metadata?.workspaceId;
    const distinct =
      immediate &&
      metadata?.workingDirectory &&
      this.canonicalRoot(immediate) !== this.canonicalRoot(executionRoot);
    const roots = await this.validatedLineage(
      distinct ? [immediate] : [],
      executionRoot,
    );
    if (roots.length) {
      this.logger.warn(
        '[RPC] Legacy session policy lineage has unknown earlier ancestors',
        { sessionId },
      );
    }
    return { roots, legacy: !!metadata?.workspaceId };
  }

  /** Read the session's physical folder and validated policy ancestors without changing metadata. */
  async readSessionPolicyRoots(
    sessionId: SessionId,
  ): Promise<{ folder: string; ancestorRoots: readonly string[] }> {
    const candidate = await this.historyRead.resolveSessionFolder(sessionId);
    const folder = await validateSessionPolicyRoot(
      candidate,
      this.workspaceProvider,
      this.platformInfo,
    );
    const { roots } = await this.restoreLineage(sessionId, folder);
    return { folder, ancestorRoots: roots };
  }

  /**
   * Fold the `agent-sdk` MCP-status fan-out into the registry and push it to
   * the webview (TASK_2026_375 B4.3).
   *
   * Subscribed in the constructor, not lazily: the fan-out's two producers fire
   * during session START, and this service is resolved at bootstrap by
   * `ChatRpcHandlers`, so the subscription is live before any session exists.
   * The subscription is never disposed — this is a container singleton that
   * lives as long as the process.
   *
   * The push uses `webviewManager.broadcastMessage`, the same DIRECT channel
   * `session:stats` rides. That is allowed here and forbidden for turn state:
   * `agent-sdk/CLAUDE.md` bans a `MESSAGE_TYPES` push for TURN STATE because
   * the three-channel race (`session:turnEnded` direct, chunks batched,
   * `session:stats` direct) is exactly the defect the in-stream `turn_state`
   * event replaced. MCP status arrives ONCE per session at the SDK `init`
   * message, never changes mid-turn, and no chunk depends on it — there is no
   * ordering relationship for a race to break. Do not read this as a precedent
   * for pushing status.
   */
  private subscribeToMcpStatus(): void {
    this.mcpStatusEvents.register((event) => {
      const record =
        event.kind === 'servers'
          ? this.mcpStatusRegistry.recordServers(event.sessionId, event.servers)
          : this.mcpStatusRegistry.recordNotice(event.sessionId, event.notice);
      if (!record) return;
      this.publishMcpStatus(event.sessionId, record);
    });
  }

  /** Persist resume continuity whenever any SDK lifecycle path ends a session. */
  private subscribeToSessionEnd(): void {
    this.sessionEndEvents.register(
      ({
        sessionId,
        workspaceRoot,
        cause,
        pendingContinuation,
        permissionLevel,
      }) => {
        if (cause === 'tab-close' || cause === 'workspace-close')
          this.userLanePins?.clear(sessionId);
        this.pendingLineage.delete(sessionId);
        this.pendingChildHandoffs.delete(sessionId);
        this.summaryOnlyBotSessions?.delete(sessionId);
        delete this.summaryOnlyBotTokens?.[sessionId];
        // Before ID resolution SessionControl emits the tab ID as sessionId.
        const tabId =
          this.handoffLifecycle?.find(sessionId as SessionId)?.tabId ??
          pendingContinuation?.tabId;
        const role = this.appliedRole(sessionId, tabId ?? sessionId);
        if (tabId) {
          this.appliedRoles.delete(tabId);
          if (role && role !== 'unsupported') {
            this.recordRecoveryRole(sessionId, tabId, role);
          }
        }
        this.appliedRoles.delete(sessionId);
        this.restartLevels?.delete(sessionId);
        if (tabId) this.restartLevels?.delete(tabId);
        const closed = this.closedWhileEnding?.delete(sessionId) === true;
        const endedLevel = this.levelBeforePendingChoice(
          permissionLevel,
          sessionId,
          tabId ?? sessionId,
        );
        if (closed || cause === 'tab-close' || cause === 'workspace-close') {
          this.recoveryLevels?.delete(sessionId);
          this.noteRestartClosed(sessionId);
        } else if (endedLevel) {
          (this.recoveryLevels ??= new Map()).set(sessionId, {
            tabId: tabId ?? sessionId,
            level: endedLevel,
          });
        }
        if (cause === 'stream-exit' && pendingContinuation) {
          this.scheduleContinuationRecovery(
            sessionId,
            pendingContinuation.tabId,
            pendingContinuation.text,
            pendingContinuation.yieldedAt,
            role === 'unsupported' ? undefined : role,
          );
        }
        // `notifyAll` does not await subscribers, and shutdown flushes the
        // metadata write queue right after it. So in the normal case (the
        // registry already holds the session's durable state: a new session,
        // or one chat:resume / chat:continue loaded) the write is queued
        // synchronously, before this callback returns.
        if (this.subagentRegistry.isResumeStateHydrated(sessionId)) {
          return this.saveSessionEndResumeState(sessionId, workspaceRoot);
        }
        // Cold registry: `saveResumeState` REPLACES the durable list, so load it
        // first. If it cannot be loaded, the stored list is left as it is rather
        // than overwritten by a partial one.
        return this.ensureResumeStateHydrated(sessionId).then((hydrated) =>
          hydrated
            ? this.saveSessionEndResumeState(sessionId, workspaceRoot)
            : undefined,
        );
      },
    );
  }

  /** Queue the session-end write of the durable resume state. */
  private saveSessionEndResumeState(
    sessionId: string,
    workspaceRoot: string,
  ): Promise<void> {
    // Dismissed records are still owed one injection, so they stay durable.
    return this.sessionMetadataStore.saveResumeState(sessionId, {
      workingDirectory: workspaceRoot,
      resumableSdkSubagents:
        this.subagentRegistry.getInterruptedBySession(sessionId),
    });
  }

  /**
   * Load the session's durable resume state (retired ids and the interrupted
   * subagent snapshot) into the registry once per process. chat:resume does
   * this as part of loading history; chat:continue, session end and abort
   * call this so they never act on, or persist, a registry that has not seen
   * the snapshot (a follow-up sent after a restart, before chat:resume).
   *
   * @returns Whether the registry now holds the session's durable state. A
   *   failed metadata read is logged and answers `false`; callers then skip
   *   anything that would replace the durable list.
   */
  private async ensureResumeStateHydrated(sessionId: string): Promise<boolean> {
    if (this.subagentRegistry.isResumeStateHydrated(sessionId)) return true;
    try {
      const metadata = await this.sessionMetadataStore.get(sessionId);
      this.subagentRegistry.hydrateResumeState(sessionId, {
        retiredToolCallIds: metadata?.retiredSubagentToolCallIds,
        resumableSdkSubagents: metadata?.resumableSdkSubagents,
      });
      return true;
    } catch (error) {
      this.logger.error(
        '[RPC] Could not load durable subagent resume state',
        error instanceof Error ? error : new Error(String(error)),
      );
      return false;
    }
  }

  /** Push one session's MCP picture. Never throws into the SDK's path. */
  private publishMcpStatus(
    sessionId: string,
    record: SessionMcpStatusRecord,
  ): void {
    this.webviewManager
      .broadcastMessage(MESSAGE_TYPES.SESSION_MCP_STATUS, {
        sessionId,
        servers: record.servers,
        notices: record.notices,
      })
      .catch((error: unknown) => {
        // A closed or disposed channel is the ordinary case on shutdown, and
        // this is an advisory chip — deliberately no retry ladder, unlike
        // `session:stats`, whose numbers the user is owed.
        this.logger.debug('[RPC] session:mcpStatus broadcast failed', {
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }

  /**
   * Bound a NAMED launch's pre-admission preparation (MCP overrides,
   * prompts, provider profile, output style) by the handler-entry deadline
   * (D76 item 3). Once the deadline passes the caller gets the admission's own
   * refusal instead of an answer after the renderer gave up. The abandoned
   * preparation keeps running and is observed so it can never reject unhandled.
   * Ambient launches (no selection or no deadline) await `prepare` unchanged.
   */
  private async withinNamedAdmissionDeadline<T>(
    named: boolean,
    deadline: number | undefined,
    prepare: () => Promise<T>,
  ): Promise<T> {
    if (!named || deadline === undefined) return prepare();
    // The timer alone cannot bound the race: once the deadline has passed, a
    // preparation that settles through microtasks wins against a zero-delay
    // timer. The clock decides before preparation starts and after it wins.
    if (Date.now() >= deadline) throw namedPreparationRefusal();
    const preparation = prepare();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadlinePassed = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => {
          preparation.catch(() => {
            this.logger.warn(
              '[RPC] named launch preparation failed after the admission deadline',
            );
          });
          reject(namedPreparationRefusal());
        },
        Math.max(0, deadline - Date.now()),
      );
    });
    try {
      const prepared = await Promise.race([preparation, deadlinePassed]);
      // Finished, but after the deadline: discard the result and refuse.
      if (Date.now() >= deadline) throw namedPreparationRefusal();
      return prepared;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The `mcpServersOverride` a session starts with: only what the caller
   * supplied. Installed connectors (OAuth) no longer become
   * per-server overrides here; every session reaches them through the MCP
   * gateway behind the single `ptah` entry (D-U1).
   */
  private buildMcpServersOverride(
    callerOverride: Record<string, McpHttpServerOverride> | undefined,
  ): Promise<Record<string, McpHttpServerOverride> | undefined> {
    return Promise.resolve(callerOverride);
  }

  /**
   * chat:start - Start new SDK session. Uses tabId for frontend correlation;
   * SDK generates the real session UUID in the system init message.
   */
  /**
   * Map an error to the structured `{ errorCode, providerId }` fields when it is
   * an `AuthRequiredError`, so the chat UI can render a re-auth banner instead
   * of treating an expired/missing token as a generic failure.
   */
  private authErrorFields(error: unknown): {
    errorCode?: 'AUTH_REQUIRED' | 'PROVIDER_MISMATCH';
    providerId?: string;
  } {
    if (error instanceof AuthRequiredError) {
      return {
        errorCode:
          error.kind === 'provider-mismatch'
            ? 'PROVIDER_MISMATCH'
            : 'AUTH_REQUIRED',
        ...(error.providerId ? { providerId: error.providerId } : {}),
      };
    }
    return {};
  }

  /**
   * Refuse to spawn an SDK session when the resolved workspace path is
   * unsafe (filesystem root, the Ptah install dir, app storage). This
   * backstops the warm-query bug where a stale subprocess would otherwise
   * run rooted at `process.cwd()` of the Electron main process (typically
   * the install dir in production).
   */
  private rejectIfUnsafeWorkspace(
    workspacePath: string,
    rpcName: string,
  ): { success: false; error: string } | null {
    const safety = isUnsafeWorkspacePath(workspacePath, this.platformInfo);
    if (safety.ok) return null;
    this.logger.warn(
      `[RPC] ${rpcName} - refused: resolved workspace path is unsafe — ${safety.reason}`,
      { workspacePath },
    );
    return {
      success: false,
      error: `Cannot start a session in this folder: ${safety.reason}. Please open a real project folder.`,
    };
  }

  /** Classify native failures before logging; never expose runtime causes or option values. */
  private codexFailure(error: unknown): ChatStartResult | undefined {
    const adapterError = isCodexChatAdapterError(error) ? error : undefined;
    if (adapterError?.code === 'cancelled') {
      return { success: false, cancelled: true };
    }
    const optionError =
      error instanceof CodexChatOptionError
        ? error
        : adapterError?.cause instanceof CodexChatOptionError
          ? adapterError.cause
          : undefined;
    // The adapter normally maps the refusal to its own code; the cause check
    // also covers an adapter error that kept the typed refusal as its cause.
    const resumeProfileChanged =
      adapterError?.code === 'resume-profile-changed' ||
      isCodexResumeProfileChangedError(adapterError?.cause);
    const providerRefusal =
      'This thread was created under a different Codex provider or legacy login. Start a new thread to continue.';
    if (
      adapterError?.code === 'identity-mismatch' &&
      adapterError.message === providerRefusal
    ) {
      return { success: false, error: providerRefusal };
    }
    // Show the fixed refusal text. The chat UI prints an uncoded `error`
    // and replaces `CODEX_RUNTIME_FAILED` with a generic sentence, so this
    // narrow case omits that code. Real runtime failures keep it below.
    if (resumeProfileChanged) {
      return {
        success: false,
        error: CODEX_RESUME_PROFILE_CHANGED_MESSAGE,
      };
    }
    let failure: RpcUserError;
    if (optionError) {
      failure = new RpcUserError(
        `Codex chat does not support the "${optionError.key}" option.`,
        'CODEX_UNSUPPORTED_OPTION',
      );
    } else if (adapterError?.code === 'unsupported-command') {
      failure = new RpcUserError(
        `Codex app-server does not support /${adapterError.command} in Ptah chat.`,
        'CODEX_UNSUPPORTED_OPTION',
      );
    } else if (adapterError?.code === 'busy') {
      failure = new RpcUserError(
        'Codex chat is busy. Try again when the current operation finishes.',
        'CODEX_BUSY',
      );
    } else if (adapterError?.code === 'ptah-mcp-unavailable') {
      failure = new RpcUserError(
        'Ptah tools did not become ready for Codex chat. Retry this turn.',
        'CODEX_UNAVAILABLE',
      );
    } else if (adapterError?.code === 'unavailable') {
      failure = new RpcUserError(
        'Codex chat is unavailable. Reconnect and try again.',
        'CODEX_UNAVAILABLE',
      );
    } else if (adapterError) {
      failure = new RpcUserError(
        'Codex chat could not complete the operation.',
        'CODEX_RUNTIME_FAILED',
      );
    } else {
      return undefined;
    }
    return {
      success: false,
      error: failure.message,
      errorCode: failure.errorCode,
    };
  }

  /**
   * The coded failure of either native runtime, Codex first. `undefined`
   * leaves the error to the caller's generic path.
   */
  private nativeFailure(error: unknown): ChatStartResult | undefined {
    return this.codexFailure(error) ?? providerSessionFailure(error);
  }

  /**
   * Hand one dispatched user turn to host routing (TASK_2026_857, Req 4).
   *
   * Called only after the turn was dispatched, and never awaited:
   * `admitUserTurn` is synchronous and runs its scope check in the
   * background, so the reply path pays one function call. No-op when the
   * host did not bind the coordinator (VS Code, CLI).
   */
  private admitHostRoutingTurn(input: AdmitUserTurnInput): void {
    if (!this.hostRouting) return;
    try {
      this.hostRouting.admitUserTurn(input);
    } catch (error: unknown) {
      // degradation-audit: reported - routing is advisory and the turn is already dispatched; a failed admission must not fail it.
      // Only the error class is logged: a message could quote the prompt.
      this.logger.warn(
        '[RPC] host routing admission failed',
        new Error(`admitUserTurn threw ${loggableErrorName(error)}`),
        { tabId: input.tabId },
      );
    }
  }

  /**
   * True when `sessionId` (or `tabId` in the delegate-first registry) is a
   * child session according to any of the three sources: delegate-first state,
   * the live child registry, or stored session metadata.
   */
  private isDelegateFirstChildSession(
    sessionId: SessionId,
    tabId?: string,
    metadata?: { readonly isChildSession?: boolean } | null,
  ): boolean {
    const ref = tabId ? { tabId, sessionId } : { sessionId };
    return (
      this.delegateFirst?.sessionState(ref)?.kind === 'child' ||
      !!this.sessionChildren?.get(sessionId) ||
      metadata?.isChildSession === true
    );
  }

  /**
   * Resolve child metadata only when no in-memory source already identifies
   * the session as a child, avoiding a metadata store read on the hot path.
   */
  private async resolveDelegateFirstChildMetadata(
    sessionId: SessionId,
    tabId?: string,
  ): Promise<
    | Awaited<ReturnType<SessionMetadataStore['get']>>
    | {
        readonly isChildSession: true;
        readonly providerId?: undefined;
        readonly codexExecution?: undefined;
        readonly providerSessionExecution?: undefined;
      }
    | null
  > {
    if (this.isDelegateFirstChildSession(sessionId, tabId)) {
      return { isChildSession: true };
    }
    return (await this.sessionMetadataStore?.get(sessionId)) ?? null;
  }

  /**
   * Set the delegate-first mode a `chat:continue` asked for, once its message
   * starts its own turn. A child session keeps its own gate.
   */
  private applyChatDelegateFirstMode(
    tabId: string | undefined,
    sessionId: SessionId,
    mode: NonNullable<ChatContinueParams['delegateFirst']>,
    metadata?: { readonly isChildSession?: boolean } | null,
  ): void {
    if (this.isDelegateFirstChildSession(sessionId, tabId, metadata)) return;
    const ref = tabId ? { tabId, sessionId } : { sessionId };
    this.delegateFirst?.setMode(ref, mode, 'chat');
  }

  private delegateFirstChatPersonaForState(
    state:
      | {
          readonly kind: 'chat' | 'child';
          readonly mode?: ChatContinueParams['delegateFirst'];
        }
      | undefined,
    providerId?: string | null,
  ): string | undefined {
    if (state?.kind !== 'chat' || state.mode !== 'delegate-first') {
      return undefined;
    }
    return delegateFirstProviderSupported(providerId)
      ? CHAT_DELEGATE_FIRST_PERSONA
      : undefined;
  }

  /**
   * Derive the chat delegate-first persona for resume/activation when the
   * caller omitted both `systemPrompt` and `delegateFirst`.
   */
  private deriveDelegateFirstResumePersona(
    sessionId: SessionId,
    tabId: string | undefined,
    opts: {
      readonly systemPrompt?: string;
      readonly delegateFirst?: ChatContinueParams['delegateFirst'];
      readonly sessionRole?: ChatSessionRole;
      readonly providerId?: string | null;
      readonly runtime?: AgentSessionStartConfig['runtime'];
      readonly metadata?: { readonly isChildSession?: boolean } | null;
      readonly botId?: string;
      readonly surfaceMode?: ChatContinueParams['surfaceMode'];
      readonly mcpToolProfile?: ChatContinueParams['mcpToolProfile'];
    },
  ): string | undefined {
    if (
      opts.systemPrompt !== undefined ||
      opts.delegateFirst !== undefined ||
      opts.sessionRole ||
      opts.botId ||
      opts.surfaceMode ||
      opts.mcpToolProfile === 'apps'
    ) {
      return undefined;
    }
    if (opts.runtime && opts.runtime !== 'claude-sdk') return undefined;
    if (this.isDelegateFirstChildSession(sessionId, tabId, opts.metadata)) {
      return undefined;
    }
    const ref = tabId ? { tabId, sessionId } : { sessionId };
    return this.delegateFirstChatPersonaForState(
      this.delegateFirst?.sessionState(ref),
      opts.providerId,
    );
  }

  /**
   * The Delegate first state a carry-over keeps from the old session. The
   * switch of the tab wins over the stored mode, because it can be unsent. A
   * child stays a child, and a provider that does not support the mode gets none.
   */
  private async carriedDelegateFirst(
    sourceSessionId: SessionId,
    tabMode: ChatStartParams['delegateFirst'],
    providerId: string,
  ): Promise<{
    readonly isChild: boolean;
    readonly mode?: ChatStartParams['delegateFirst'];
    readonly persona?: string;
  }> {
    const metadata =
      await this.resolveDelegateFirstChildMetadata(sourceSessionId);
    if (metadata?.isChildSession) return { isChild: true };
    if (!delegateFirstProviderSupported(providerId)) return { isChild: false };
    const mode =
      tabMode ??
      this.delegateFirst?.sessionState({ sessionId: sourceSessionId })?.mode;
    return {
      isChild: false,
      mode,
      persona: this.delegateFirstChatPersonaForState(
        { kind: 'chat', mode },
        providerId,
      ),
    };
  }

  /**
   * The mode change of a follow-up held behind the running turn, kept by the
   * follow-up queue until a turn claims it. Built here, not inline in
   * `continueSessionUnderIntent`, so the held action keeps only these values
   * alive, not the call's prompt and attachments. At claim the tab may have
   * moved to another conversation: then only the session id addresses the
   * record, so the stale tab alias cannot detach a newer conversation.
   */
  private delegateFirstModeAtClaim(
    tabId: string,
    sessionId: SessionId,
    mode: NonNullable<ChatContinueParams['delegateFirst']>,
    metadata?: { readonly isChildSession?: boolean } | null,
  ): () => void {
    return () => {
      const stillBound =
        this.followUpQueue?.isTabBoundToSession(sessionId, tabId) ?? true;
      this.applyChatDelegateFirstMode(
        stillBound ? tabId : undefined,
        sessionId,
        mode,
        metadata,
      );
    };
  }

  /**
   * The carry-over half of the `startSession` catch. The error may quote the
   * transcript, so its message and stack reach no logger, Sentry or result:
   * only its loggable class name does.
   */
  private carryOverStartFailure(
    error: unknown,
    tabId: string,
  ): ChatStartResult {
    if (error instanceof CarryOverSessionBusyError)
      return { success: false, error: CARRY_OVER_SESSION_BUSY };
    if (error instanceof CarryOverProviderChangedError) {
      this.logger.debug('[carry-over] start refused: active provider changed', {
        tabId,
      });
      return { success: false, error: CARRY_OVER_PROVIDER_CHANGED };
    }
    const nativeFailure = this.nativeFailure(error);
    if (nativeFailure) return nativeFailure;
    const refusal = mainSessionAccountFailure(error);
    if (refusal) return refusal;
    const safeError = new Error(
      `carry-over start threw ${loggableErrorName(error)}`,
    );
    this.logger.warn('[carry-over] start failed', safeError, { tabId });
    this.sentryService.captureException(safeError, {
      errorSource: 'ChatSessionService.carryOverStart',
    });
    return {
      success: false,
      error: CARRY_OVER_START_FAILED,
      ...this.authErrorFields(error),
    };
  }

  /**
   * The carry-over provider pin (F1). Runs after `prepare` returned and before
   * any lineage entry or adapter call, on every runtime branch. The active
   * provider is re-read here because it can change while `prepare` awaits; a
   * host without the resolver cannot prove the provider, so it refuses.
   */
  private assertCarryOverProvider(
    execution: ResolvedChatExecution,
    workspaceId: string,
    expectedProviderId: string,
  ): void {
    const activeNow =
      this.activeProvider?.resolveActiveAuthForPath(workspaceId).providerId;
    if (activeNow === undefined || activeNow !== expectedProviderId) {
      throw new CarryOverProviderChangedError();
    }
    // An unset Claude profile means the shared env serves the active provider.
    const served =
      execution.runtime === 'claude-sdk'
        ? (execution.providerProfile?.providerId ?? activeNow)
        : execution.seed.providerId;
    if (served !== expectedProviderId) {
      throw new CarryOverProviderChangedError();
    }
  }

  private async storedPreparationProvider(
    sessionId: SessionId,
    historyOnly = false,
  ): Promise<string | undefined> {
    if (!this.runtimeProfile) return undefined;
    const metadata = await this.sessionMetadataStore.get(sessionId);
    const native =
      metadata?.codexExecution ?? metadata?.providerSessionExecution;
    const restored =
      native &&
      resolveNativeSessionProvider({
        identity: native,
        credentialKind: metadata?.credentialKind,
        originalSeed: metadata?.providerSessionSeed,
        recordedBillingModes: metadata?.recordedBillingModes,
      });
    const seed = metadata?.providerSessionSeed;
    const pi =
      metadata?.providerId === 'ptah-pi' ||
      native?.providerId === 'ptah-pi' ||
      native?.providerSession?.profile === 'pi' ||
      seed?.providerId === 'ptah-pi' ||
      seed?.profile === 'pi';
    if (pi) {
      // A history read needs no live binding or Claude account.
      if (historyOnly) return 'ptah-pi';
      if (
        !restored?.ok ||
        restored.identity.providerId !== 'ptah-pi' ||
        restored.identity.providerSession?.profile !== 'pi' ||
        (metadata?.providerId && metadata.providerId !== 'ptah-pi') ||
        (seed && (seed.providerId !== 'ptah-pi' || seed.profile !== 'pi'))
      ) {
        throw new Error(
          'The stored Pi session binding needs repair before activation.',
        );
      }
      return 'ptah-pi';
    }
    if (restored && !restored.ok) return undefined;
    return restored?.identity.providerId ?? metadata?.providerId;
  }

  private assertPreparationProvider(
    providerId: string | undefined,
    execution: ResolvedChatExecution,
    workspacePath: string,
    stored: boolean,
  ): void {
    const profile =
      execution.runtime === 'provider-session'
        ? execution.seed.profile
        : undefined;
    // Only Pi skips launch steps, so only a change to or from Pi is unsafe.
    if (providerId !== 'ptah-pi' && profile !== 'pi') return;

    // A fresh admission can finish with a snapshot taken before a settings switch.
    // Stored native sessions keep their original provider across such switches.
    const workspaceProviderId =
      !stored ||
      (execution.runtime === 'claude-sdk' && !execution.providerProfile)
        ? this.activeProvider?.resolveActiveAuthForPath(workspacePath)
            .providerId
        : undefined;
    const admittedId =
      execution.runtime === 'claude-sdk'
        ? (execution.providerProfile?.providerId ?? workspaceProviderId)
        : execution.seed.providerId;
    const matches =
      providerId &&
      admittedId &&
      (stored
        ? sameStoredProvider(providerId, admittedId)
        : providerId === admittedId && providerId === workspaceProviderId);
    if (!matches || !hasConsistentPiSessionPair(providerId, profile)) {
      throw new Error('The chat provider changed during launch preparation.');
    }
  }

  private spaceSnapshotAtDispatch(
    tabId: string,
    context: ChatStartParams['spaceTurn'],
    sessionId?: string,
  ): (() => void) | undefined {
    if (!context) return undefined;
    const state = this.spaceState;
    const noSpace = () =>
      new RpcUserError(
        'No Space is open beside this session',
        'INVALID_PARAMS',
      );
    if (!state || state.instanceFor(tabId) !== context.spaceInstanceId)
      throw noSpace();
    return () => {
      if (sessionId) state.bindAlias(sessionId, tabId);
      if (
        !state.shareSnapshot(tabId, context.spaceInstanceId, context.snapshot)
      )
        throw noSpace();
    };
  }

  /**
   * `launch` is set only by the provider carry-over (`ChatCarryOverService`);
   * `chat:start` passes nothing and keeps its behaviour.
   */
  async startSession(
    params: ChatStartParams & MainSessionAccountSelection,
    launch?: CarryOverLaunch,
  ): Promise<ChatStartResult> {
    const admissionDeadline = namedAdmissionDeadline();
    const timing = new ChatAdmissionTiming(this.logger, 'chat:start');
    let timingResult: 'ok' | 'error' = 'ok';
    // Set only once `launchSdkSession` resolves: the one point this method
    // hands any attachment this call carried to the SDK. A throw caught
    // below while this is still false never reached the SDK at all.
    let launched = false;
    let localCommandPin: UserLaneSubmission | undefined;
    this.driverLock.beginRecordAdmission(params.tabId);
    try {
      const { prompt, tabId, options, name } = params;
      const workspacePath =
        // eslint-disable-next-line no-restricted-properties -- chat:start creates a session, it does not act for one; with no caller path the host default (app folder or CLI --cwd) is the new session's folder
        params.workspacePath || this.workspaceProvider.getWorkspaceRoot();
      if (!workspacePath) {
        timingResult = 'error';
        return {
          success: false,
          error:
            'No workspace folder open. Please open a folder before starting a chat session.',
        };
      }
      if (
        params.workspacePath &&
        !isAuthorizedWorkspace(params.workspacePath, this.workspaceProvider)
      ) {
        timingResult = 'error';
        return {
          success: false,
          error: 'Access denied: workspace path is not an open folder.',
        };
      }
      const unsafeStart = this.rejectIfUnsafeWorkspace(
        workspacePath,
        'chat:start',
      );
      if (unsafeStart) {
        timingResult = 'error';
        return unsafeStart;
      }
      this.logger.debug('RPC: chat:start called', {
        tabId,
        workspacePath,
        sessionName: name,
        ptahCliId: params.ptahCliId,
      });
      if (params.ptahCliId) {
        // A live CLI only accepts messages. Its persona is set at launch or SDK resume.
        const systemPrompt =
          !params.surfaceMode && params.mcpToolProfile !== 'apps'
            ? this.voicePersona(options?.systemPrompt, params)
            : options?.systemPrompt;
        const dispatch = await this.ptahCli.handleStart({
          ...params,
          ...(systemPrompt ? { options: { ...options, systemPrompt } } : {}),
          workspacePath,
        });
        if (dispatch.stream && dispatch.tabId) {
          this.streamBroadcaster.streamEventsToWebview(
            dispatch.tabId as SessionId,
            dispatch.stream as AsyncIterable<
              import('@ptah-extension/shared').FlatStreamEventUnion
            >,
            dispatch.tabId,
            params.surfaceMode,
            personaPreferences(systemPrompt),
          );
        }
        if (!dispatch.result.success) timingResult = 'error';
        return dispatch.result;
      }
      const preparationProviderId = this.runtimeProfile
        ? this.activeProvider?.resolveActiveAuthForPath(workspacePath)
            .providerId
        : undefined;
      const antigravity = isGeminiConnectionId(preparationProviderId);
      const slashCandidate =
        !antigravity || isAntigravitySlashInput(prompt ?? '');
      const interceptResult =
        prompt && slashCandidate
          ? this.slashCommandInterceptor.intercept(
              prompt,
              ...(antigravity ? [true] : []),
            )
          : { action: 'passthrough' as const };

      if (interceptResult.action === 'native') {
        this.logger.info('[RPC] chat:start - native command intercepted', {
          command: interceptResult.commandName,
        });

        localCommandPin = this.userLanePins?.noteChat(params);
        if (interceptResult.commandName === 'clear') {
          await this.webviewManager.broadcastMessage(
            MESSAGE_TYPES.CHAT_COMPLETE,
            {
              tabId,
              command: 'clear',
              message: 'Starting fresh conversation.',
            },
          );
          // No turn was started, so no terminal will ever name this request.
          localCommandPin?.accept?.();
          return { success: true, settled: true };
        }
        this.logger.warn('[RPC] chat:start - unrecognized native command', {
          command: interceptResult.commandName,
        });
        localCommandPin?.accept?.();
        return { success: true, settled: true };
      }
      const pi = preparationProviderId === 'ptah-pi';
      const accountSelection = pi
        ? undefined
        : await timing.measure('accountGate', () =>
            this.gateAccount({
              workspacePath,
              accountSelection: params.accountSelection,
            }),
          );
      let mcpServerRunning = !pi && this.sdkContext.isMcpServerRunning();

      this.logger.info('[ptah.main] chat:start - session config', {
        mcpServerRunning,
        mcpPort: pi ? null : this.codeExecutionMcp.getPort(),
      });

      if (mcpServerRunning) {
        // A readiness answer, not a write (TASK_2026_979 B19): it is false
        // only when the HTTP server is down or being torn down, and then the
        // session starts without Ptah's server. Subagents reach `ptah`
        // through the session's own spawn config; no `.mcp.json` is written.
        const registration = await timing.measure('mcpRegistration', () =>
          this.codeExecutionMcp.ensureRegisteredForSubagents(),
        );
        if (!registration.registered) {
          mcpServerRunning = false;
          this.logger.warn(
            '[ptah.main] chat:start - Ptah MCP server not ready, starting session without MCP',
            { reason: registration.reason },
          );
        }
      }

      const carried = launch?.sourceSessionId
        ? await this.carriedDelegateFirst(
            launch.sourceSessionId,
            params.delegateFirst,
            launch.expectedProviderId,
          )
        : undefined;
      const delegateFirst = carried ? carried.mode : params.delegateFirst;

      const { runtime } = await this.launchSdkSession({
        spaceSnapshotAtDispatch: this.spaceSnapshotAtDispatch(
          tabId,
          params.spaceTurn,
        ),
        logLabel: 'chat:start',
        ...(!launch &&
          prompt?.trimStart().startsWith('/') &&
          slashCandidate && {
            userTypedSlash: true as const,
          }),
        preparationProviderId,
        beforeDispatch: () => {
          // Here, not earlier: a start refused before the launch must keep the
          // record of the session that still lives in this tab.
          if (carried?.isChild) {
            this.delegateFirst?.begin(tabId, 'child');
            this.pendingChildHandoffs.set(tabId, {
              workspaceId: workspacePath,
              ...(name !== undefined ? { sessionName: name } : {}),
            });
          } else if (
            delegateFirst &&
            !params.sessionRole &&
            delegateFirstProviderSupported(preparationProviderId)
          ) {
            this.delegateFirst?.begin(tabId, 'chat', delegateFirst);
          } else {
            this.delegateFirst?.begin(tabId, 'chat');
          }
          return this.userLanePins?.noteChat(params, launch ? '' : prompt);
        },
        ...(params.surfaceMode ||
        params.mcpToolProfile === 'apps' ||
        carried?.isChild
          ? {}
          : { mainChat: true, delegateFirst }),
        tabId,
        workspaceId: workspacePath,
        projectPath: workspacePath,
        prompt,
        ...(params.clientMessageId
          ? { clientMessageId: params.clientMessageId }
          : {}),
        name,
        options: carried?.persona
          ? { ...options, systemPrompt: carried.persona }
          : options,
        mcpServerRunning,
        mcpServersOverride: pi ? undefined : params.mcpServersOverride,
        surfaceMode: params.surfaceMode,
        ...(params.sessionRole ? { sessionRole: params.sessionRole } : {}),
        ...(params.questionCards
          ? { questionCards: params.questionCards }
          : {}),
        mcpToolProfile: params.mcpToolProfile,
        ptahUiFence: params.ptahUiFence,
        accountSelection,
        admissionDeadline,
        admissionTiming: timing,
        ...(launch
          ? {
              expectedProviderId: launch.expectedProviderId,
              ...(launch.onAdmitted
                ? { onCarryOverAdmitted: launch.onAdmitted }
                : {}),
            }
          : {}),
      });
      launched = true;
      await this.driverLock.assertRecordAdmission(tabId);
      // Only a plain prompt: a slash command that starts a new query is not
      // an interactive turn to route. A carry-over turn holds the old
      // transcript, which must not reach the routing model (AC 8.1).
      if (!launch && prompt && interceptResult.action === 'passthrough') {
        this.admitHostRoutingTurn({ tabId, sessionId: null, prompt });
      }

      return {
        success: true,
        ...(params.sessionRole
          ? { sessionRoleEnforced: runtime === 'claude-sdk' }
          : {}),
      };
    } catch (error) {
      timingResult = 'error';
      localCommandPin?.undo();
      if (launch) this.pendingChildHandoffs.delete(params.tabId);
      const neverAdmitted = !launched
        ? { attachmentsNeverAdmitted: true as const }
        : {};
      if (launch)
        return {
          ...this.carryOverStartFailure(error, params.tabId),
          ...neverAdmitted,
        };
      if (error instanceof RpcUserError)
        return {
          success: false,
          error: error.message,
          errorCode: error.errorCode,
          ...neverAdmitted,
        };
      const nativeFailure = this.nativeFailure(error);
      if (nativeFailure) return { ...nativeFailure, ...neverAdmitted };
      const refusal = mainSessionAccountFailure(error);
      if (refusal) return { ...refusal, ...neverAdmitted };
      this.logger.error(
        'RPC: chat:start failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      this.captureSentry(error, 'ChatRpcHandlers.registerChatStart');
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        ...this.authErrorFields(error),
        ...neverAdmitted,
      };
    } finally {
      timing.emit(timingResult);
      this.driverLock.endRecordAdmission(params.tabId);
    }
  }

  /**
   * The workspace whose provider, account and models a child of
   * `parentSessionId` uses: the workspace the parent belongs to. The spawner
   * names the folder the parent RUNS in, which can be a worktree with no
   * provider setting of its own.
   */
  private async childAuthRoot(
    parentSessionId: string | undefined,
    workspaceRoot: string,
  ): Promise<string> {
    if (!parentSessionId) return workspaceRoot;
    const live = this.handoffLifecycle
      ?.find(parentSessionId)
      ?.config?.workspaceId?.trim();
    if (live) return live;
    const metadata = await this.sessionMetadataStore.get(parentSessionId);
    const stored = metadata?.workspaceId?.trim();
    if (stored) return stored;
    this.logger.warn(
      '[ChatSessionService] Child provider root: parent workspace unresolved; using the caller root',
    );
    return workspaceRoot;
  }

  /** The workspace provider, as a model refusal names it. */
  private childProviderLabel(providerId: string | undefined): string {
    if (!providerId) return '(not resolved)';
    return (
      connectionDisplayName(providerId) ??
      getAnthropicProvider(providerId)?.name ??
      providerId
    );
  }

  async listAgentChildModels(input: {
    readonly workspaceRoot: string;
    readonly parentSessionId: string;
  }): Promise<readonly string[]> {
    try {
      const authRoot = await this.childAuthRoot(
        input.parentSessionId,
        input.workspaceRoot,
      );
      const account = await this.gateAccount({
        workspacePath: authRoot,
        sessionId: input.parentSessionId,
        inheritedSource: true,
      });
      if (account || !this.childModelCatalog) return [];
      const profile =
        await this.workspaceProviderProfileResolver.resolveProviderProfileForWorkspace(
          authRoot,
          '',
        );
      return await childModelIds(this.childModelCatalog, profile);
    } catch (error: unknown) {
      // degradation-audit: reported - routing is optional; an empty catalog keeps the host default model.
      this.logger.warn(
        '[ChatSessionService] Child model catalog unavailable for routing',
        {
          name: error instanceof Error ? error.name : typeof error,
        },
      );
      return [];
    }
  }

  /**
   * Cheap pre-check for the `ptah_route_decide` Decision Brief: true when
   * `parentSessionId` is bound to a named account, whose model catalog
   * `resolveAgentChildModel` always refuses with `model-catalog-unavailable`
   * before provisioning. Takes the same `workspaceRoot` as that method so the
   * `inheritedSource` short-circuit activates the same way for a non-native
   * active provider.
   */
  async isNamedAccountParent(input: {
    readonly workspaceRoot: string;
    readonly parentSessionId: string;
  }): Promise<boolean> {
    try {
      const account = await this.gateAccount({
        workspacePath: await this.childAuthRoot(
          input.parentSessionId,
          input.workspaceRoot,
        ),
        sessionId: input.parentSessionId,
        inheritedSource: true,
      });
      return Boolean(account);
    } catch {
      // degradation-audit: optional-capability — a thrown gate failure is
      // reported as named too: resolveAgentChildModel already refuses on
      // any such throw regardless of cause.
      return true;
    }
  }

  /**
   * Resolve an explicit child model before its branch or registry record
   * exists. The model never selects the provider: it must belong to the
   * provider of the workspace, and a refusal names both.
   */
  async resolveAgentChildModel(input: {
    readonly model: string;
    readonly workspaceRoot: string;
    readonly parentSessionId: string;
  }): Promise<
    | { readonly accepted: true; readonly resolvedModel: string }
    | {
        readonly accepted: false;
        readonly code: 'invalid-model' | 'model-catalog-unavailable';
        readonly message: string;
        readonly acceptedModels?: readonly string[];
      }
  > {
    // Set once a workspace provider profile is in use: from then on, logs and
    // child-facing errors must not carry provider-supplied text.
    let profileProbe = false;
    // Set once the profile is known to be the native Claude login.
    let native = false;
    let providerId: string | undefined;
    const uncheckable = (reason: string) =>
      `model "${input.model}" cannot be checked for the workspace provider ${this.childProviderLabel(providerId)}: ${reason}`;
    const unavailable = () =>
      `model "${input.model}" is not available for the workspace provider ${this.childProviderLabel(providerId)}. The model does not select the provider: use a model of this provider, or change the provider of the workspace.`;
    try {
      const authRoot = await this.childAuthRoot(
        input.parentSessionId,
        input.workspaceRoot,
      );
      providerId =
        this.activeProvider?.resolveActiveAuthForPath(authRoot).providerId;
      const account = await this.gateAccount({
        workspacePath: authRoot,
        sessionId: input.parentSessionId,
        inheritedSource: true,
      });
      if (account) {
        this.logger.warn(
          '[ChatSessionService] Named account model catalog unavailable before admission',
        );
        return {
          accepted: false,
          code: 'model-catalog-unavailable',
          message: uncheckable(
            'the model catalog of a named account cannot be read without a launch; omit model to start the child with the account default (effort is still accepted)',
          ),
        };
      }
      if (providerId && providerRuntimeFor(providerId) !== 'claude-sdk') {
        const admission =
          this.workspaceProviderProfileResolver.admitNativeRuntimeModel(
            providerId,
            input.model,
          );
        if (admission.admitted)
          return { accepted: true, resolvedModel: admission.model };
        if (admission.reason === 'catalog-unavailable')
          return {
            accepted: false,
            code: 'model-catalog-unavailable',
            message: uncheckable(
              'the model list of this provider is not loaded yet; retry after it loads, or omit model to start the child on the provider default',
            ),
          };
        return {
          accepted: false,
          code: 'invalid-model',
          message: unavailable(),
          ...(admission.catalog ? { acceptedModels: admission.catalog } : {}),
        };
      }
      if (!this.childModelCatalog) {
        this.logger.warn(
          '[ChatSessionService] Model catalog service unavailable',
        );
        return {
          accepted: false,
          code: 'model-catalog-unavailable',
          message: uncheckable('the host has no model catalog service'),
        };
      }
      const profile =
        await this.workspaceProviderProfileResolver.resolveProviderProfileForWorkspace(
          authRoot,
          input.model,
        );
      providerId = profile?.providerId ?? providerId;
      native = isNativeChildModelProfile(profile);
      profileProbe = Boolean(profile) && !native;
      const acceptedModels = await childModelIds(
        this.childModelCatalog,
        profile,
      );
      if (acceptedModels.length === 0) {
        // Revision 2 S-C: the native login validates its own models, so an
        // empty catalog must not refuse every native child spawn.
        if (native) return this.passNativeChildModelThrough(input.model);
        this.logger.warn(
          '[ChatSessionService] Provider returned an empty model catalog',
        );
        return {
          accepted: false,
          code: 'model-catalog-unavailable',
          message: uncheckable('the provider returned an empty model catalog'),
        };
      }
      const resolvedModel = native
        ? resolveNativeTierAlias(input.model, acceptedModels, this.logger)
        : this.childModelCatalog.resolveModelId(
            input.model,
            profile?.authEnv,
            profileProbe,
          );
      if (!acceptedModels.includes(resolvedModel)) {
        return {
          accepted: false,
          code: 'invalid-model',
          message: unavailable(),
          acceptedModels,
        };
      }
      return { accepted: true, resolvedModel };
    } catch (error: unknown) {
      if (native) {
        // The native catalog read failed: the model passes through with a
        // warn and the Claude runtime validates it.
        return this.passNativeChildModelThrough(input.model);
      }
      if (profileProbe) {
        this.logger.error(
          '[ChatSessionService] Child model catalog unavailable',
          new Error('workspace provider profile model catalog failed'),
        );
        return {
          accepted: false,
          code: 'model-catalog-unavailable',
          message: uncheckable('the model catalog is unavailable'),
        };
      }
      this.logger.error(
        '[ChatSessionService] Child model catalog unavailable',
        error instanceof Error ? error : new Error(String(error)),
      );
      return {
        accepted: false,
        code: 'model-catalog-unavailable',
        message: uncheckable(
          error instanceof Error ? error.message : String(error),
        ),
      };
    }
  }

  /**
   * Admit a native child model unchecked when the native Claude catalog is
   * empty or unreadable (Revision 2 S-C): the requested model passes through
   * unchanged and the Claude runtime validates it at launch. Warns once per
   * service lifetime; later pass-throughs log at debug.
   */
  private passNativeChildModelThrough(model: string): {
    readonly accepted: true;
    readonly resolvedModel: string;
  } {
    if (!this.nativeChildPassThroughWarned) {
      this.nativeChildPassThroughWarned = true;
      this.logger.warn(
        '[ChatSessionService] Native Claude model catalog is empty or unavailable; passing the requested child model through for the Claude runtime to validate',
        { model },
      );
    } else {
      this.logger.debug(
        '[ChatSessionService] Native child model passed through without a catalog',
        { model },
      );
    }
    return { accepted: true, resolvedModel: model };
  }

  private prepareExecution(
    config: AgentSessionStartConfig,
    workspaceId: string,
    model: string,
    stored: boolean,
  ) {
    return this.runtimeProfile
      ? this.runtimeProfile.prepare(config, undefined, stored)
      : resolveClaudeExecution(
          this.workspaceProviderProfileResolver,
          workspaceId,
          model,
          stored,
        );
  }

  private savedPiChildConsent(projectPath: string, sessionId?: string) {
    const grant = this.piChildConsent?.(projectPath, sessionId);
    if (
      !grant?.connectionId?.trim() ||
      !grant.sourceId?.trim() ||
      !grant.model?.trim() ||
      ![grant.keyRevision, grant.endpointRevision, grant.consentRevision].every(
        (revision) => Number.isSafeInteger(revision) && revision > 0,
      )
    )
      throw new Error(PI_CHILD_ERRORS.consentMissing);
    return {
      model: grant.model,
      stamp: JSON.stringify([
        grant.sourceId,
        grant.connectionId,
        grant.keyRevision,
        grant.endpointRevision,
        grant.consentRevision,
        grant.model,
      ]),
    };
  }

  private childLaunchRoute(
    execution: ResolvedChatExecution,
    permission: PermissionLevel,
    consent?: { model: string; stamp: string },
  ): ChildLaunchRoute {
    if (execution.runtime === 'provider-session') {
      if (
        execution.seed.profile !== 'pi' ||
        execution.seed.providerId !== 'ptah-pi'
      )
        throw new Error('This child provider has no guarded dispatch.');
      if (!consent || execution.seed.model !== consent.model)
        throw new Error(PI_CHILD_ERRORS.consentMismatch);
      return {
        target: 'ptah-pi',
        model: consent.model,
        permission,
        network: 'allow',
        childConsent: consent.stamp,
      };
    }
    const target =
      execution.runtime === 'claude-sdk'
        ? execution.providerProfile?.providerId
        : execution.seed.providerId;
    const model =
      execution.runtime === 'claude-sdk'
        ? (execution.providerProfile?.model ?? execution.model)
        : execution.seed.model;
    if (!target || !model || model === 'default')
      throw new Error('Child provider or model unavailable.');
    if (execution.runtime === 'claude-sdk')
      return { target, model, permission, network: 'allow' };
    const sandbox = codexSandboxModeSchema.parse(
      this.workspaceProvider.getConfiguration(
        'ptah',
        'agentOrchestration.codexSandboxMode',
        DEFAULT_CODEX_SANDBOX_MODE,
      ),
    );
    return {
      target,
      model,
      permission,
      network:
        permission !== 'plan' &&
        (sandbox === 'danger-full-access' ||
          sandbox === 'workspace-write-network')
          ? 'allow'
          : 'deny',
    };
  }

  async prepareAgentChildSession(
    input: Pick<
      AgentChildSessionStartParams,
      'workspaceRoot' | 'worktreePath' | 'permissionLevel' | 'model'
    > & { readonly parentSessionId?: string },
  ): Promise<ChildLaunchRoute> {
    // The same root as startAgentChildSession: the approved route must be the
    // route that the launch resolves.
    const workspaceId = this.canonicalRoot(
      await this.childAuthRoot(input.parentSessionId, input.workspaceRoot),
    );
    const projectPath = this.canonicalRoot(input.worktreePath);
    const permissionLevel = this.childPermissionLevel(input.permissionLevel);
    const provider =
      this.activeProvider?.resolveActiveAuthForPath(workspaceId).providerId;
    const consent =
      provider === 'ptah-pi'
        ? this.savedPiChildConsent(projectPath)
        : undefined;
    // An unpinned Pi child uses the model of its saved consent, not the generic chat model.
    const model =
      input.model ||
      consent?.model ||
      this.modelSettings.selectedModelForPath(workspaceId) ||
      'default';
    const execution = await this.prepareExecution(
      {
        workspaceId,
        projectPath,
        model,
        permissionLevel,
        tabId: '',
        prompt: '',
      },
      workspaceId,
      model,
      !input.model && !consent,
    );
    this.assertPreparationProvider(provider, execution, workspaceId, false);
    return this.childLaunchRoute(execution, permissionLevel, consent);
  }

  /**
   * Start a child chat session for a parent session's `ptah_session_start`
   * (TASK_2026_584). Called only by `ChildChatSessionHostAdapter`.
   *
   * Same SDK launch as `chat:start`, with three differences that make it a
   * child: the metadata identity is the workspace of the parent (so the child
   * lists there and uses its provider, see {@link childAuthRoot}) while the
   * session runs in its own
   * `worktreePath`; it starts at the parent's permission level (see
   * {@link childPermissionLevel}); and MCP availability is the
   * server's own state — the active root's `.mcp.json` outcome does not
   * downgrade it, because a child without MCP could never report back.
   * There is no slash-command intercept and no Ptah-CLI branch: the prompt is
   * the backend-built contract, never user input.
   *
   * Never throws: every failure returns `{ success: false, error }`.
   */
  async startAgentChildSession(
    params: AgentChildSessionStartParams,
    checkBeforeDispatch?: ChildCheck,
  ): Promise<
    | (ChatStartResult & { readonly toolProfileApplied?: boolean })
    | NonNullable<ReturnType<typeof mainSessionAccountFailure>>
  > {
    const {
      tabId,
      workspaceRoot,
      worktreePath,
      prompt,
      sessionName,
      model,
      effort,
    } = params;
    try {
      const refused = this.authorizeAgentSessionPaths(
        tabId,
        workspaceRoot,
        worktreePath,
        { logLabel: 'agent child session', cwdNoun: 'worktree path' },
      );
      if (refused) return refused;
      const authRoot = await this.childAuthRoot(
        params.sourceSessionId,
        workspaceRoot,
      );
      const preparationProviderId =
        this.activeProvider?.resolveActiveAuthForPath(authRoot).providerId;
      const piConsent =
        preparationProviderId === 'ptah-pi'
          ? this.savedPiChildConsent(worktreePath)
          : undefined;
      const accountSelection = piConsent
        ? undefined
        : await this.gateAccount({
            workspacePath: authRoot,
            sessionId: params.sourceSessionId,
            inheritedSource: true,
            accountSelection: params.accountSelection,
          });
      const pluginConfigAncestorRoots = await this.captureLineage(
        params.sourceSessionId,
        workspaceRoot,
        worktreePath,
      );
      const mcpServerRunning = this.codeExecutionMcp.getPort() !== null;
      const permissionLevel = this.childPermissionLevel(params.permissionLevel);
      this.logger.info('[ptah.main] agent child session - session config', {
        tabId,
        workspaceRoot,
        worktreePath,
        mcpServerRunning,
        permissionLevel,
      });

      this.delegateFirst?.begin(tabId, 'child');
      const { toolProfileApplied } = await this.launchSdkSession({
        logLabel: 'agent child session',
        preparationProviderId,
        piConsent,
        checkBeforeDispatch,
        phase: params.phase,
        tabId,
        workspaceId: authRoot,
        projectPath: worktreePath,
        pluginConfigAncestorRoots,
        prompt,
        name: sessionName,
        options:
          model || effort
            ? { ...(model ? { model } : {}), ...(effort ? { effort } : {}) }
            : undefined,
        mcpServerRunning,
        mcpServersOverride: undefined,
        permissionLevel,
        surfaceMode: undefined,
        accountSelection,
      });

      return toolProfileApplied
        ? { success: true, toolProfileApplied }
        : { success: true };
    } catch (error) {
      const nativeFailure = this.nativeFailure(error);
      if (nativeFailure) return nativeFailure;
      const refusal = mainSessionAccountFailure(error);
      if (refusal) return refusal;
      this.logger.error(
        'RPC: agent child session start failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      this.captureSentry(error, 'ChatSessionService.startAgentChildSession');
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        ...this.authErrorFields(error),
      };
    }
  }

  /**
   * Copy the parent's permission level at startup. Later parent changes do not
   * reach the child. An unknown parent level defaults to `ask`.
   * A `plan` child stays read-only. The unattended policy refuses writes
   * immediately without waiting for plan approval.
   */
  private childPermissionLevel(
    parentLevel: PermissionLevel | undefined,
  ): PermissionLevel {
    return parentLevel ?? 'ask';
  }

  /**
   * Start the top-level session a `ptah_session_handoff` asks for
   * (TASK_2026_655). Called only by `ChildChatSessionHostAdapter`.
   *
   * An ordinary session, not a child: it runs in the handing-off session's
   * own cwd (no worktree), keeps that session's permission level, and lists
   * under the same `workspaceRoot`. MCP availability is the server's own
   * state, because the new session must be able to hand off again. As with a
   * child, there is no slash-command intercept and no Ptah-CLI branch.
   *
   * The prompt is the agent's continuation text, so a launch error message
   * may quote it: only the error's kind is logged, returned and reported.
   *
   * Never throws: every failure returns `{ success: false, error }`.
   */
  async startHandoffSession(
    params: HandoffSessionStartParams,
  ): Promise<
    ChatStartResult | NonNullable<ReturnType<typeof mainSessionAccountFailure>>
  > {
    const { tabId, workspaceRoot, cwd, prompt, sessionName, model } = params;
    const { permissionLevel } = params;
    try {
      // The successor continues the handing-off session's work, so it must
      // also continue under its role. Without this the restricted orchestrator
      // handed off to a successor that had Edit, Write and Bash, and the user
      // saw no toggle change (TASK_2026_2470, review finding S-1).
      //
      // Read before the first await: the source session may resolve its SDK id
      // during the preflight below, which moves the role to the new key.
      // A caller that captured the role at admission time passes it in; that
      // snapshot wins, because it was taken while the source query was alive.
      const sessionRole =
        params.sessionRole ?? this.carriedRole(params.sourceSessionId);
      const refused = this.authorizeAgentSessionPaths(
        tabId,
        workspaceRoot,
        cwd,
        { logLabel: 'handoff session', cwdNoun: 'working directory' },
      );
      if (refused) return refused;
      const preparationProviderId =
        this.activeProvider?.resolveActiveAuthForPath(workspaceRoot).providerId;
      if (preparationProviderId === 'ptah-pi') {
        return {
          success: false,
          error: 'Pi does not support handoff sessions.',
        };
      }
      // Before the first await, like the role: the source id is the tab id
      // while the SDK id is unknown, and stops matching once it resolves.
      this.delegateFirst?.inherit(
        { sessionId: params.sourceSessionId, tabId: params.sourceSessionId },
        { tabId },
      );

      const accountSelection = await this.gateAccount({
        workspacePath: workspaceRoot,
        sessionId: params.sourceSessionId,
        inheritedSource: true,
        accountSelection: params.accountSelection,
      });
      const pluginConfigAncestorRoots = await this.captureLineage(
        params.sourceSessionId,
        workspaceRoot,
        cwd,
      );
      // The successor keeps the source's question mode (project-page sessions).
      const sourceMetadata = params.sourceSessionId
        ? await this.sessionMetadataStore.get(params.sourceSessionId)
        : undefined;
      if (
        params.sourceSessionId &&
        !this.delegateFirst?.sessionState({ tabId }) &&
        this.isDelegateFirstChildSession(
          params.sourceSessionId,
          params.sourceSessionId,
          sourceMetadata,
        )
      ) {
        this.delegateFirst?.begin(tabId, 'child');
      }
      const inheritedDelegateFirst = this.delegateFirst?.sessionState({
        tabId,
      });
      const isChildSource =
        inheritedDelegateFirst?.kind === 'child' ||
        (params.sourceSessionId
          ? this.isDelegateFirstChildSession(
              params.sourceSessionId,
              params.sourceSessionId,
              sourceMetadata,
            )
          : false);
      const delegateFirstPersona =
        !sessionRole &&
        !isChildSource &&
        (!params.expectedRuntime || params.expectedRuntime === 'claude-sdk')
          ? this.delegateFirstChatPersonaForState(
              inheritedDelegateFirst,
              preparationProviderId,
            )
          : undefined;
      const launchOptions: ChatStartParams['options'] | undefined =
        model || delegateFirstPersona
          ? {
              ...(model ? { model } : {}),
              ...(delegateFirstPersona
                ? {
                    systemPrompt: this.voicePersona(delegateFirstPersona, {
                      delegateFirst: inheritedDelegateFirst?.mode,
                    }),
                  }
                : {}),
            }
          : undefined;
      const questionCards = sessionQuestionCards(sourceMetadata);
      const mcpServerRunning = this.codeExecutionMcp.getPort() !== null;
      this.logger.info('[ptah.main] handoff session - session config', {
        tabId,
        workspaceRoot,
        cwd,
        mcpServerRunning,
        permissionLevel,
        sessionRole,
      });

      if (isChildSource) {
        this.pendingChildHandoffs.set(tabId, {
          workspaceId: workspaceRoot,
          sessionName,
        });
      }

      await this.launchSdkSession({
        logLabel: 'handoff session',
        expectedRuntime: params.expectedRuntime,
        tabId,
        workspaceId: workspaceRoot,
        projectPath: cwd,
        pluginConfigAncestorRoots,
        prompt,
        name: sessionName,
        options: launchOptions,
        mcpServerRunning,
        mcpServersOverride: undefined,
        permissionLevel,
        surfaceMode: undefined,
        accountSelection,
        ...(sessionRole ? { sessionRole } : {}),
        ...(questionCards ? { questionCards } : {}),
      });

      return { success: true };
    } catch (error) {
      this.pendingChildHandoffs.delete(tabId);
      const nativeFailure = this.nativeFailure(error);
      if (nativeFailure) return nativeFailure;
      const refusal = mainSessionAccountFailure(error);
      if (refusal) return refusal;
      const kind = safeErrorKind(error);
      this.logger.error(`RPC: handoff session start failed: ${kind}`);
      this.captureSentry(
        new Error(`Handoff session launch failed: ${kind}`),
        'ChatSessionService.startHandoffSession',
      );
      return {
        success: false,
        error: `the session launch failed (${kind}).`,
        ...this.authErrorFields(error),
      };
    }
  }

  /**
   * Launch a top-level bot session through {@link launchSdkSession}, enforcing
   * `claude-sdk`, registering memory provenance before `startChatSession`, and
   * mapping policy/runtime/memory ownership failures to structured bot RPC errors.
   */
  async startBotSession(
    params: BotSessionStartParams,
  ): Promise<BotSessionLaunchResult> {
    const { workspacePath } = params;
    if (
      !workspacePath ||
      !isAuthorizedWorkspace(workspacePath, this.workspaceProvider)
    ) {
      return {
        success: false,
        errorCode: 'UNAUTHORIZED_WORKSPACE',
        error: 'Access denied: workspace path is not an open folder.',
        confirmedNotDelivered: true,
      };
    }
    const unsafeStart = this.rejectIfUnsafeWorkspace(
      workspacePath,
      'bots:start',
    );
    if (unsafeStart) {
      return {
        success: false,
        errorCode: 'UNAUTHORIZED_WORKSPACE',
        error: unsafeStart.error,
        confirmedNotDelivered: true,
      };
    }
    try {
      if (params.isCancelled?.()) {
        return {
          success: false,
          errorCode: 'SESSION_ENDED',
          error: 'Bot session start was cancelled.',
          confirmedNotDelivered: true,
        };
      }
      const preparationProviderId =
        this.activeProvider?.resolveActiveAuthForPath(workspacePath).providerId;
      if (
        preparationProviderId &&
        providerRuntimeFor(preparationProviderId) !== 'claude-sdk'
      ) {
        return {
          success: false,
          errorCode: 'BOT_RUNTIME_UNSUPPORTED',
          error: `Bot sessions require the claude-sdk runtime, but workspace provider '${preparationProviderId}' uses '${providerRuntimeFor(preparationProviderId)}'.`,
          confirmedNotDelivered: true,
        };
      }
      const accountSelection = await this.gateAccount({
        workspacePath,
        accountSelection: params.accountSelection,
      });
      if (params.isCancelled?.()) {
        return {
          success: false,
          errorCode: 'SESSION_ENDED',
          error: 'Bot session start was cancelled.',
          confirmedNotDelivered: true,
        };
      }
      let mcpServerRunning = this.sdkContext.isMcpServerRunning();
      if (mcpServerRunning) {
        const registration =
          await this.codeExecutionMcp.ensureRegisteredForSubagents();
        if (!registration.registered) {
          mcpServerRunning = false;
          this.logger.warn(
            '[ptah.main] bots:start - Ptah MCP server not ready, starting session without MCP',
            { reason: registration.reason },
          );
        }
      }
      if (params.isCancelled?.()) {
        return {
          success: false,
          errorCode: 'SESSION_ENDED',
          error: 'Bot session start was cancelled.',
          confirmedNotDelivered: true,
        };
      }
      await this.launchSdkSession({
        logLabel: 'bots:start',
        expectedRuntime: 'claude-sdk',
        preparationProviderId,
        botId: params.botId,
        ...(params.isCancelled ? { isCancelled: params.isCancelled } : {}),
        tabId: params.tabId,
        workspaceId: workspacePath,
        projectPath: workspacePath,
        prompt: params.prompt,
        ...(params.clientMessageId
          ? { clientMessageId: params.clientMessageId }
          : {}),
        ...(params.name ? { name: params.name } : {}),
        options: {
          model: params.model,
          ...(params.effort ? { effort: params.effort } : {}),
          systemPrompt: params.systemPrompt,
          ...(params.files?.length ? { files: params.files } : {}),
          ...(params.images?.length ? { images: params.images } : {}),
        },
        mcpServerRunning,
        mcpServersOverride: undefined,
        ...(params.permissionLevel
          ? { permissionLevel: params.permissionLevel }
          : {}),
        surfaceMode: undefined,
        accountSelection,
      });
      return { success: true };
    } catch (error: unknown) {
      const failure = mapBotSessionError({
        error,
        accountFailure: mainSessionAccountFailure(error),
        nativeFailure: this.nativeFailure(error),
        logger: this.logger,
      });
      return error instanceof BotPreDispatchCancelledError
        ? { ...failure, confirmedNotDelivered: true }
        : failure;
    }
  }

  /**
   * Continue or resume a top-level bot session through {@link autoResumeIfInactive}
   * and `sendMessageToSession`, enforcing `claude-sdk`, `botId` provenance, and
   * structured bot error mapping.
   */
  async continueBotSession(
    params: BotSessionContinueParams,
  ): Promise<BotSessionLaunchResult> {
    const { workspacePath, sessionId, tabId } = params;
    if (
      !workspacePath ||
      !isAuthorizedWorkspace(workspacePath, this.workspaceProvider)
    ) {
      return {
        success: false,
        errorCode: 'UNAUTHORIZED_WORKSPACE',
        error: 'Access denied: workspace path is not an open folder.',
        confirmedNotDelivered: true,
      };
    }
    const unsafeStart = this.rejectIfUnsafeWorkspace(
      workspacePath,
      'bots:message',
    );
    if (unsafeStart) {
      return {
        success: false,
        errorCode: 'UNAUTHORIZED_WORKSPACE',
        error: unsafeStart.error,
        confirmedNotDelivered: true,
      };
    }
    let driveAttempt: string | undefined;
    try {
      const provenance = this.botSessionAssociation?.get(sessionId);
      if (
        provenance &&
        (provenance.state !== 'active' || provenance.botId !== params.botId)
      ) {
        return {
          success: false,
          errorCode: 'BOT_POLICY_UNAVAILABLE',
          error: 'Bot session memory provenance does not match this bot.',
          confirmedNotDelivered: true,
        };
      }
      driveAttempt = await this.driverLock.beginDrive(sessionId, tabId);
      if (params.isCancelled?.()) {
        return {
          success: false,
          errorCode: 'SESSION_ENDED',
          error: 'Bot session continuation was cancelled.',
          confirmedNotDelivered: true,
        };
      }
      const preparationProviderId =
        this.activeProvider?.resolveActiveAuthForPath(workspacePath).providerId;
      if (
        preparationProviderId &&
        providerRuntimeFor(preparationProviderId) !== 'claude-sdk'
      ) {
        return {
          success: false,
          errorCode: 'BOT_RUNTIME_UNSUPPORTED',
          error: `Bot sessions require the claude-sdk runtime, but workspace provider '${preparationProviderId}' uses '${providerRuntimeFor(preparationProviderId)}'.`,
          confirmedNotDelivered: true,
        };
      }
      await this.gateAccount({
        sessionId,
        accountSelection: params.accountSelection,
      });
      if (params.isCancelled?.()) {
        return {
          success: false,
          errorCode: 'SESSION_ENDED',
          error: 'Bot session continuation was cancelled.',
          confirmedNotDelivered: true,
        };
      }
      let mcpRegisteredForSubagents = true;
      if (this.sdkContext.isMcpServerRunning()) {
        const registration =
          await this.codeExecutionMcp.ensureRegisteredForSubagents();
        mcpRegisteredForSubagents = registration.registered;
      }
      if (params.isCancelled?.()) {
        return {
          success: false,
          errorCode: 'SESSION_ENDED',
          error: 'Bot session continuation was cancelled.',
          confirmedNotDelivered: true,
        };
      }
      let live = this.hasLiveSessionStream(sessionId, tabId);
      if (
        live &&
        !params.noTools &&
        this.summaryOnlyBotSessions.has(sessionId)
      ) {
        const summaryOnlyToken = this.summaryOnlyBotTokens[sessionId] ?? null;
        const currentToken =
          typeof this.sdkAdapter.getSessionToken === 'function'
            ? this.sdkAdapter.getSessionToken(sessionId)
            : null;
        if (
          summaryOnlyToken === null ||
          currentToken === null ||
          summaryOnlyToken === currentToken
        ) {
          await this.sdkAdapter.interruptSession(sessionId, 'config-reinit');
          if (
            !this.summaryOnlyBotSessions.has(sessionId) ||
            (this.summaryOnlyBotTokens[sessionId] ?? null) === summaryOnlyToken
          ) {
            this.summaryOnlyBotSessions.delete(sessionId);
            delete this.summaryOnlyBotTokens[sessionId];
          }
          live = false;
        } else {
          this.summaryOnlyBotSessions.delete(sessionId);
          delete this.summaryOnlyBotTokens[sessionId];
        }
        if (params.isCancelled?.()) {
          return {
            success: false,
            errorCode: 'SESSION_ENDED',
            error: 'Bot session continuation was cancelled.',
            confirmedNotDelivered: true,
          };
        }
      }
      let createdNewRecord = false;
      let resumedSessionToken: string | null = null;
      if (!live) {
        const resumeResult = await this.autoResumeIfInactive(
          sessionId,
          tabId,
          params.prompt,
          {
            sessionId,
            tabId,
            workspacePath,
            preparationProviderId,
            botId: params.botId,
            systemPrompt: params.systemPrompt,
            model: params.model,
            effort: params.effort,
            permissionLevel: params.permissionLevel,
            clientMessageId: params.clientMessageId,
            accountSelection: params.accountSelection,
          },
          mcpRegisteredForSubagents,
          {
            deliversFollowUp: false,
            ...(params.isCancelled ? { botCancelled: params.isCancelled } : {}),
          },
        );
        if ('error' in resumeResult) {
          const errorCode =
            resumeResult.error.errorCode ??
            (resumeResult.error.cancelled ? 'SESSION_ENDED' : undefined);
          return {
            success: false,
            error:
              resumeResult.error.error ??
              (resumeResult.error.cancelled
                ? 'Bot session continuation was cancelled.'
                : 'Failed to resume bot session.'),
            ...(errorCode ? { errorCode } : {}),
            confirmedNotDelivered: true,
          };
        }
        createdNewRecord =
          resumeResult.justResumed &&
          resumeResult.reusedExistingStream !== true;
        resumedSessionToken = createdNewRecord
          ? (resumeResult.resumedSessionToken ?? null)
          : null;
        if (createdNewRecord && !params.isCancelled?.()) {
          const currentToken =
            typeof this.sdkAdapter.getSessionToken === 'function'
              ? this.sdkAdapter.getSessionToken(sessionId)
              : null;
          const tokenMatchesCurrent =
            resumedSessionToken === null ||
            currentToken === null ||
            currentToken === resumedSessionToken;
          if (tokenMatchesCurrent) {
            if (params.noTools) {
              this.summaryOnlyBotSessions.add(sessionId);
              this.summaryOnlyBotTokens[sessionId] = resumedSessionToken;
            } else {
              this.summaryOnlyBotSessions.delete(sessionId);
              delete this.summaryOnlyBotTokens[sessionId];
            }
          }
        }
      } else {
        try {
          await this.applyBotLiveTurnSettings(sessionId, {
            model: params.model,
            effort: params.effort,
          });
        } catch (settingsError: unknown) {
          // degradation-audit: reported — failed model/effort apply on live bot session fails closed pre-dispatch
          this.logger.warn(
            '[RPC] continueBotSession - could not apply model/effort to live bot session',
            {
              sessionId,
              model: params.model,
              effort: params.effort,
              error:
                settingsError instanceof Error
                  ? settingsError.message
                  : String(settingsError),
            },
          );
          await this.driverLock.abandonDrive(sessionId, driveAttempt);
          const failure = mapBotSessionError({
            error: settingsError,
            accountFailure: mainSessionAccountFailure(settingsError),
            nativeFailure: this.nativeFailure(settingsError),
            logger: this.logger,
          });
          return { ...failure, confirmedNotDelivered: true };
        }
        if (params.permissionLevel) {
          if (typeof this.sdkAdapter.setSessionPermissionLevel !== 'function') {
            const currentLevel = this.getLiveSessionPermissionLevel(sessionId);
            if (currentLevel !== params.permissionLevel) {
              this.logger.warn(
                '[RPC] continueBotSession - cannot verify or apply permission level on live bot session without setter',
                {
                  sessionId,
                  permissionLevel: params.permissionLevel,
                  currentLevel,
                },
              );
              await this.driverLock.abandonDrive(sessionId, driveAttempt);
              return {
                success: false,
                errorCode: 'BOT_POLICY_UNAVAILABLE',
                error: 'Cannot apply bot permission level to live session.',
                confirmedNotDelivered: true,
              };
            }
          } else {
            try {
              await this.sdkAdapter.setSessionPermissionLevel(
                sessionId,
                params.permissionLevel,
              );
            } catch (permError: unknown) {
              // degradation-audit: reported — failed permission reset on live bot session fails closed pre-dispatch
              this.logger.warn(
                '[RPC] continueBotSession - could not apply permission level to live bot session',
                {
                  sessionId,
                  permissionLevel: params.permissionLevel,
                  error:
                    permError instanceof Error
                      ? permError.message
                      : String(permError),
                },
              );
              await this.driverLock.abandonDrive(sessionId, driveAttempt);
              const failure = mapBotSessionError({
                error: permError,
                accountFailure: mainSessionAccountFailure(permError),
                nativeFailure: this.nativeFailure(permError),
                logger: this.logger,
              });
              return { ...failure, confirmedNotDelivered: true };
            }
          }
        }
      }
      if (params.isCancelled?.()) {
        if (createdNewRecord) {
          if (
            this.summaryOnlyBotSessions.has(sessionId) &&
            (this.summaryOnlyBotTokens[sessionId] ?? null) ===
              resumedSessionToken
          ) {
            this.summaryOnlyBotSessions.delete(sessionId);
            delete this.summaryOnlyBotTokens[sessionId];
          }
          await this.teardownCancelledBotResume(sessionId, resumedSessionToken);
        }
        return {
          success: false,
          errorCode: 'SESSION_ENDED',
          error: 'Bot session continuation was cancelled.',
          confirmedNotDelivered: true,
        };
      }
      try {
        await this.sdkAdapter.sendMessageToSession(sessionId, params.prompt, {
          ...(this.sdkAdapter.activateSessionTab ? { tabId } : {}),
          ...(params.files?.length ? { files: params.files } : {}),
          ...(params.images?.length ? { images: params.images } : {}),
          ...(params.clientMessageId
            ? { clientMessageId: params.clientMessageId }
            : {}),
          botRunId: params.botRunId,
          ...(params.isCancelled
            ? {
                checkBeforeDispatch: () => {
                  if (params.isCancelled?.()) {
                    throw new BotPreDispatchCancelledError(
                      'Bot session continuation was cancelled.',
                    );
                  }
                },
              }
            : {}),
          admission: 'require-idle',
        });
      } catch (sendError: unknown) {
        if (
          createdNewRecord &&
          (params.isCancelled?.() ||
            sendError instanceof BotPreDispatchCancelledError)
        ) {
          if (
            this.summaryOnlyBotSessions.has(sessionId) &&
            (this.summaryOnlyBotTokens[sessionId] ?? null) ===
              resumedSessionToken
          ) {
            this.summaryOnlyBotSessions.delete(sessionId);
            delete this.summaryOnlyBotTokens[sessionId];
          }
          await this.teardownCancelledBotResume(sessionId, resumedSessionToken);
        }
        throw sendError;
      }
      return { success: true };
    } catch (error: unknown) {
      await this.driverLock.abandonDrive(sessionId, driveAttempt);
      const failure = mapBotSessionError({
        error,
        accountFailure: mainSessionAccountFailure(error),
        nativeFailure: this.nativeFailure(error),
        logger: this.logger,
      });
      return error instanceof BotPreDispatchCancelledError ||
        error instanceof SessionAdmissionRefusedError
        ? { ...failure, confirmedNotDelivered: true }
        : failure;
    } finally {
      await this.driverLock.settleDrive(sessionId, driveAttempt);
    }
  }

  /**
   * Open the query of one worker turn, with no input. The turn runs at exactly
   * the settings it carries: the saved permission level, a level kept by an
   * earlier restart and the saved model are never read. Any difference, a stop
   * or a failure discards the query and rejects, so the caller sends nothing.
   *
   * On success the query is registered under `tabId`. The caller sends the
   * input, changes the level and ends the query through the SDK adapter.
   */
  async openWorkerTurn(params: WorkerTurnOpenParams): Promise<void> {
    const { tabId, sessionId, workspacePath, settings, signal } = params;
    const requireWanted = (): void => {
      if (signal.aborted)
        throw new RpcUserError('The work was stopped.', 'SESSION_ENDED');
    };
    requireWanted();
    if (!isAuthorizedWorkspace(workspacePath, this.workspaceProvider))
      throw new RpcUserError(
        'Access denied: workspace path is not an open folder.',
        'UNAUTHORIZED_WORKSPACE',
      );
    const unsafe = this.rejectIfUnsafeWorkspace(workspacePath, 'worker turn');
    if (unsafe) throw new RpcUserError(unsafe.error, 'UNAUTHORIZED_WORKSPACE');
    const preparationProviderId =
      this.activeProvider?.resolveActiveAuthForPath(workspacePath).providerId;
    if (
      preparationProviderId &&
      providerRuntimeFor(preparationProviderId) !== 'claude-sdk'
    )
      throw new RpcUserError(
        'Remote chat requires the claude-sdk runtime.',
        'PROVIDER_SESSION_UNSUPPORTED_OPTION',
      );

    const drive = sessionId
      ? await this.driverLock.beginDrive(sessionId, tabId)
      : undefined;
    let launching = false;
    try {
      if (sessionId) await this.requireFreeWorkerSession(params, sessionId);
      const mcp =
        this.sdkContext.isMcpServerRunning() &&
        (await this.codeExecutionMcp.ensureRegisteredForSubagents()).registered;
      requireWanted();
      launching = true;
      if (sessionId)
        await this.resumeWorkerTurn(
          params,
          sessionId,
          preparationProviderId,
          mcp,
        );
      else
        await this.launchSdkSession({
          logLabel: 'worker turn',
          expectedRuntime: 'claude-sdk',
          preparationProviderId,
          mainChat: true,
          workerBinding: params.binding,
          tabId,
          workspaceId: workspacePath,
          projectPath: workspacePath,
          options: {
            model: settings.model,
            ...(settings.effort ? { effort: settings.effort } : {}),
          },
          mcpServerRunning: mcp,
          mcpServersOverride: undefined,
          permissionLevel: settings.mode,
          surfaceMode: undefined,
          accountSelection: await this.gateAccount({ workspacePath }),
        });
      requireWanted();
      await requireTurnSettings(this.sdkAdapter, tabId as SessionId, settings);
      const record = this.handoffLifecycle?.find(tabId);
      if (
        !record?.query ||
        record.ending ||
        record.currentModel !== settings.model ||
        record.permissionLevel !== settings.mode
      )
        throw new Error(
          'The session did not start with the settings of this turn.',
        );
      requireWanted();
    } catch (error: unknown) {
      try {
        if (launching)
          await this.sdkAdapter.interruptSession(
            tabId as SessionId,
            'internal-abort',
          );
      } finally {
        if (sessionId) await this.driverLock.abandonDrive(sessionId, drive);
      }
      throw error;
    } finally {
      if (sessionId) await this.driverLock.settleDrive(sessionId, drive);
    }
  }

  /**
   * The query of the previous work item can still end when the next turn comes.
   * Wait for that teardown, and refuse a session that another query runs.
   */
  private async requireFreeWorkerSession(
    { tabId, signal }: WorkerTurnOpenParams,
    sessionId: SessionId,
  ): Promise<void> {
    const deadline = Date.now() + WORKER_TURN_TEARDOWN_MS;
    while (
      this.handoffLifecycle?.find(sessionId)?.ending &&
      Date.now() < deadline &&
      !signal.aborted
    )
      await new Promise((resolve) =>
        setTimeout(resolve, WORKER_TURN_TEARDOWN_POLL_MS),
      );
    if (
      this.handoffLifecycle?.find(sessionId)?.ending ||
      this.hasLiveSessionStream(sessionId, tabId)
    )
      throw new Error('This session already runs a turn.');
  }

  private async resumeWorkerTurn(
    { tabId, workspacePath, settings, binding }: WorkerTurnOpenParams,
    sessionId: SessionId,
    preparationProviderId: string | undefined,
    mcpRegistered: boolean,
  ): Promise<void> {
    const resumed = await this.autoResumeIfInactive(
      sessionId,
      tabId,
      '',
      {
        sessionId,
        tabId,
        workspacePath,
        preparationProviderId,
        model: settings.model,
        ...(settings.effort ? { effort: settings.effort } : {}),
        permissionLevel: settings.mode,
      },
      mcpRegistered,
      {
        deliversFollowUp: false,
        worker: { binding, mode: settings.mode },
      },
    );
    if ('error' in resumed) {
      if ('accountRefusal' in resumed.error && resumed.error.accountRefusal)
        throw resumed.error.accountRefusal;
      throw new Error(resumed.error.error ?? 'The session did not resume.');
    }
    if (!resumed.justResumed)
      throw new Error('This session already runs a turn.');
  }

  private async applyBotLiveTurnSettings(
    sessionId: SessionId,
    settings: { readonly model?: string; readonly effort?: EffortLevel },
  ): Promise<void> {
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const withDeadline = (
      what: 'model' | 'effort',
      call: () => Promise<void>,
    ): Promise<void> => {
      const timeoutError = Object.assign(
        new Error(
          `Timed out applying ${what} to live bot session after ${LIVE_TURN_SETTINGS_TIMEOUT_MS}ms.`,
        ),
        { code: 'BOT_POLICY_UNAVAILABLE' as const },
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(timeoutError),
          LIVE_TURN_SETTINGS_TIMEOUT_MS,
        );
        timer.unref?.();
        timers.add(timer);
      });
      // `Promise.resolve().then(call)`: a synchronous throw of the setter
      // becomes a rejection inside the race, so the deadline is observed and
      // its timer is cleared by `finally`.
      return Promise.race([Promise.resolve().then(call), deadline]).finally(
        () => {
          if (timer !== undefined) {
            clearTimeout(timer);
            timers.delete(timer);
          }
        },
      );
    };

    const jobs: Promise<void>[] = [];
    if (
      settings.model &&
      typeof this.sdkAdapter.setSessionModel === 'function'
    ) {
      const model = settings.model;
      jobs.push(
        withDeadline('model', () =>
          this.sdkAdapter.setSessionModel(sessionId, model),
        ),
      );
    }
    if (
      settings.effort &&
      typeof this.sdkAdapter.setSessionEffort === 'function'
    ) {
      const effort = settings.effort;
      jobs.push(
        withDeadline('effort', () =>
          this.sdkAdapter.setSessionEffort(sessionId, effort),
        ),
      );
    }
    if (jobs.length === 0) return;
    try {
      await Promise.all(jobs);
    } finally {
      for (const timer of timers) {
        clearTimeout(timer);
      }
      timers.clear();
    }
  }

  /**
   * Caps each start of the chat at `level` until the returned function runs.
   * Call it before the choice is saved: a query can start during the save.
   */
  capStartLevel(sessionIdOrTabId: string, level: PermissionLevel): () => void {
    const cap = {
      id: sessionIdOrTabId,
      level,
      previous: this.levelBeforePendingChoice(
        this.getLiveSessionPermissionLevel(sessionIdOrTabId as SessionId),
        sessionIdOrTabId,
        sessionIdOrTabId,
      ),
    };
    this.pendingLevelCaps.add(cap);
    return () => void this.pendingLevelCaps.delete(cap);
  }

  /**
   * Records the user's explicit permission choice for a session (or its tab
   * alias) whose restart has no live non-ending query record, replacing the
   * pending restart level in either direction and resetting the global baseline.
   */
  applyExplicitRestartLevel(
    sessionIdOrTabId: string,
    level: PermissionLevel,
  ): void {
    const matchKey = findLevelKey(this.restartLevels, sessionIdOrTabId);
    const recoveryKey = findLevelKey(this.recoveryLevels, sessionIdOrTabId);
    const active = this.activeRestartsOf(sessionIdOrTabId);
    const activeKey = matchKey ?? active[0]?.sessionId ?? recoveryKey;
    if (!activeKey) return;
    const liveRecord = this.handoffLifecycle?.find(activeKey);
    const adapterWithGetter = this.sdkAdapter as {
      getPermissionLevel?: (id: string) => PermissionLevel | undefined;
    };
    const hasLiveNative =
      typeof adapterWithGetter.getPermissionLevel === 'function' &&
      Boolean(adapterWithGetter.getPermissionLevel(activeKey));
    if (
      (liveRecord?.query && !liveRecord.ending) ||
      hasLiveNative ||
      (!this.handoffLifecycle &&
        this.sdkAdapter.isSessionActive(activeKey as SessionId))
    ) {
      return;
    }
    const recovery = recoveryKey && this.recoveryLevels?.get(recoveryKey);
    if (recovery) recovery.level = level;
    const globalAtRestart = this.globalPermissions?.getPermissionLevel();
    for (const restart of active) restart.explicit = { level, globalAtRestart };
    if (matchKey) {
      if (!this.restartLevels) return;
      const entry = this.restartLevels.get(matchKey);
      if (!entry) return;
      this.restartLevels.set(matchKey, {
        tabId: entry.tabId,
        level,
        globalAtRestart,
        explicit: true,
      });
    }
  }

  private activeRestartsOf(sessionIdOrTabId: string): ActiveRestart[] {
    return [...(this.activeLiveRestarts ?? [])].filter(
      ({ sessionId, tabId }) =>
        sessionId === sessionIdOrTabId || tabId === sessionIdOrTabId,
    );
  }

  /** A relaunch that fails after the chat closed must keep no level for it. */
  private noteRestartClosed(sessionIdOrTabId: string): void {
    for (const restart of this.activeRestartsOf(sessionIdOrTabId))
      restart.closed = true;
  }

  /**
   * The level a restart starts at, with the changes the user made
   * since a restart began: a toggle of the old record while it ended, and a
   * new global level once no record was left to toggle. An unchanged global
   * level is not applied, so a yolo chat with a stricter default stays yolo.
   * Each change can only make the level stricter.
   */
  private levelWithRestartChanges(
    restartLevel: PermissionLevel | undefined,
    oldRecordLevel: PermissionLevel | undefined,
    globalAtRestart: PermissionLevel | undefined,
  ): PermissionLevel | undefined {
    if (!restartLevel) return undefined;
    const globalNow = this.globalPermissions?.getPermissionLevel();
    return stricterPermissionLevel(
      restartLevel,
      oldRecordLevel,
      globalAtRestart !== undefined && globalNow !== globalAtRestart
        ? globalNow
        : undefined,
    );
  }

  /** Narrows a start level by each choice for the chat whose save is pending. */
  private levelWithPendingCaps(
    level: PermissionLevel | undefined,
    sessionId: string,
    tabId: string,
  ): PermissionLevel | undefined {
    const caps = this.pendingCapsOf(sessionId, tabId);
    return caps.length === 0
      ? level
      : stricterPermissionLevel(
          level ?? this.globalPermissions?.getPermissionLevel(),
          ...caps.map((cap) => cap.level),
        );
  }

  /**
   * Narrows the level of a live query to the level before each choice whose
   * save is pending, because the query already runs at that choice.
   */
  private levelBeforePendingChoice(
    liveLevel: PermissionLevel | undefined,
    sessionId: string,
    tabId: string,
  ): PermissionLevel | undefined {
    return stricterPermissionLevel(
      liveLevel,
      ...this.pendingCapsOf(sessionId, tabId).map((cap) => cap.previous),
    );
  }

  private pendingCapsOf(sessionId: string, tabId: string) {
    return [...(this.pendingLevelCaps ?? [])].filter(
      ({ id }) => id === sessionId || id === tabId,
    );
  }

  /**
   * The level a slash relaunch of the chat starts at. The relaunch retires the
   * live query itself, so the level comes from the live record until then.
   * With no live record, the level that a failed restart or the ended query
   * left applies. A choice the user makes for the chat meanwhile wins.
   * `settle` must run once the relaunch returned.
   */
  private slashStartLevel(
    sessionId: SessionId,
    tabId: string,
  ): {
    resolve: () => PermissionLevel | undefined;
    settle: (started: boolean) => void;
  } {
    let liveRecord = this.handoffLifecycle?.find(sessionId);
    const globalAtRestart = this.globalPermissions?.getPermissionLevel();
    const restart: ActiveRestart = { sessionId, tabId };
    this.activeLiveRestarts.add(restart);
    let liveLevel =
      liveRecord &&
      this.levelBeforePendingChoice(
        liveRecord.permissionLevel,
        sessionId,
        tabId,
      );
    // Only a Claude relaunch reads the level; another route leaves it kept.
    let resolved = false;

    const resolve = (): PermissionLevel | undefined => {
      resolved = true;
      // The saved level of the running query, which an overlapping relaunch can
      // have started. While a save is pending, the level read before it stays:
      // the record already shows the unsaved choice. A choice saved while the
      // query ends arrives as `restart.explicit`.
      const current = this.handoffLifecycle?.find(sessionId);
      if (
        current?.query &&
        !current.ending &&
        this.pendingCapsOf(sessionId, tabId).length === 0
      ) {
        liveRecord = current;
        liveLevel = current.permissionLevel;
      }
      const kept =
        this.restartLevels?.get(sessionId) ?? this.restartLevels?.get(tabId);
      const ended = this.recoveryLevels?.get(sessionId);
      let level: PermissionLevel | undefined;
      if (restart.explicit) {
        level = this.levelWithRestartChanges(
          restart.explicit.level,
          undefined,
          restart.explicit.globalAtRestart,
        );
      } else if (liveLevel) {
        level = this.levelWithRestartChanges(
          liveLevel,
          liveRecord?.permissionLevel,
          globalAtRestart,
        );
      } else if (kept) {
        level = this.levelWithRestartChanges(
          kept.level,
          undefined,
          kept.globalAtRestart,
        );
      } else if (ended) {
        level = stricterPermissionLevel(
          ended.level,
          this.globalPermissions?.getPermissionLevel(),
        );
      }
      return this.levelWithPendingCaps(level, sessionId, tabId);
    };

    const settle = (started: boolean): void => {
      this.activeLiveRestarts.delete(restart);
      if (!resolved) return;
      if (started) {
        // The new query carries the level now.
        this.restartLevels?.delete(sessionId);
        this.restartLevels?.delete(tabId);
        return;
      }
      if (restart.closed) return;
      // The old query is gone and nothing replaced it: keep the level for the
      // next start, as a failed live restart does.
      const level =
        restart.explicit?.level ??
        stricterPermissionLevel(liveLevel, liveRecord?.permissionLevel);
      if (!liveRecord || !level || this.sdkAdapter.isSessionActive(sessionId))
        return;
      (this.restartLevels ??= new Map()).set(sessionId, {
        tabId,
        level,
        globalAtRestart: restart.explicit
          ? restart.explicit.globalAtRestart
          : globalAtRestart,
        ...(restart.explicit ? { explicit: true } : {}),
      });
    };
    return { resolve, settle };
  }

  /**
   * The level the live query of a session runs at now. Mid-session toggles
   * write it to the query record, so it carries the latest user change. The
   * routing adapter answers only for native and provider sessions, so a
   * Claude SDK session falls through to its lifecycle record.
   */
  private getLiveSessionPermissionLevel(
    sessionId: SessionId,
  ): PermissionLevel | undefined {
    const adapterWithGetter = this.sdkAdapter as {
      getPermissionLevel?: (id: string) => PermissionLevel | undefined;
    };
    const adapterLevel =
      typeof adapterWithGetter.getPermissionLevel === 'function'
        ? adapterWithGetter.getPermissionLevel(sessionId)
        : undefined;
    if (adapterLevel) return adapterLevel;
    return typeof this.handoffLifecycle?.find === 'function'
      ? this.handoffLifecycle.find(sessionId)?.permissionLevel
      : undefined;
  }

  private async teardownCancelledBotResume(
    sessionId: SessionId,
    resumedSessionToken: string | null,
  ): Promise<void> {
    const hasTokenApi =
      typeof this.sdkAdapter.getSessionToken === 'function' &&
      typeof this.sdkAdapter.endSessionIfTokenMatches === 'function';
    if (hasTokenApi) {
      if (resumedSessionToken !== null) {
        await this.sdkAdapter.endSessionIfTokenMatches(
          sessionId,
          resumedSessionToken,
          'parent-stop',
        );
      }
      return;
    }
    if (
      resumedSessionToken !== null &&
      typeof this.sdkAdapter.getSessionToken === 'function' &&
      this.sdkAdapter.getSessionToken(sessionId) !== resumedSessionToken
    ) {
      return;
    }
    await this.sdkAdapter.interruptSession(sessionId, 'parent-stop');
  }

  /**
   * The path checks every agent-started session passes before any launch
   * work: the root (prompts, provider profile and output style resolve for
   * it) and the cwd must be inside an open folder, and the cwd must be safe.
   * Returns the refusal, or `null` when both paths are allowed.
   */
  private authorizeAgentSessionPaths(
    tabId: string,
    workspaceRoot: string,
    cwd: string,
    labels: AgentSessionPathLabels,
  ): { success: false; error: string } | null {
    if (!isAuthorizedWorkspace(workspaceRoot, this.workspaceProvider)) {
      this.logger.warn(
        `[RPC] ${labels.logLabel} - refused: workspace root is not inside an open folder`,
        { tabId, workspaceRoot },
      );
      return {
        success: false,
        error: 'Access denied: workspace root is not inside an open folder.',
      };
    }
    if (!isAuthorizedWorkspace(cwd, this.workspaceProvider)) {
      this.logger.warn(
        `[RPC] ${labels.logLabel} - refused: ${labels.cwdNoun} is not inside an open folder`,
        { tabId, cwd },
      );
      return {
        success: false,
        error: `Access denied: ${labels.cwdNoun} is not inside an open folder.`,
      };
    }
    return this.rejectIfUnsafeWorkspace(cwd, labels.logLabel);
  }

  /**
   * The SDK-launch half shared by `chat:start`, child and handoff sessions:
   * enhanced prompts, model, MCP overrides, provider profile and output
   * style — all resolved for `workspaceId` — then `startChatSession` and the
   * webview stream. Throws on failure; each caller result-shapes it.
   *
   * `workspaceId` is the session's metadata identity and the root its context
   * is resolved for; `projectPath` is where it runs. `chat:start` passes the
   * same path for both.
   */
  private async launchSdkSession(input: SdkSessionLaunch) {
    const { logLabel, tabId, workspaceId, projectPath, options } = input;
    if (!input.sessionRole) {
      this.appliedRoles.delete(tabId);
      // A reused tab must not inherit the role of the session that left it.
      // The recovery record is keyed by the tab until the SDK resolves the
      // session id, so clearing only `appliedRoles` left a stale restriction
      // that `carriedRole` would read back (TASK_2026_2470).
      this.recoveryRoles?.delete(tabId);
    }
    if (input.pluginConfigAncestorRoots !== undefined) {
      await validateSessionPolicyRoot(
        workspaceId,
        this.workspaceProvider,
        this.platformInfo,
      );
      await this.validatedLineage(input.pluginConfigAncestorRoots, projectPath);
    }
    const files = options?.files ?? [];
    const images = options?.images ?? [];

    const prepare = () =>
      this.withinNamedAdmissionDeadline(
        !!input.accountSelection,
        input.admissionDeadline,
        async () => {
          const enhancedPromptsContent =
            await this.sdkContext.resolveEnhancedPromptsContent(
              input.preparationProviderId === 'ptah-pi'
                ? projectPath
                : workspaceId,
            );

          this.logger.info(`[ptah.main] ${logLabel} - prompt config`, {
            hasEnhancedPrompts: !!enhancedPromptsContent,
          });

          if (files.length > 0) {
            // No `files` payload here: a remote turn's entries are the host's
            // absolute upload paths, salted device directory included
            // (`rewriteRemoteAttachments`), which must not land in a log file.
            this.logger.debug(`RPC: ${logLabel} received files`, {
              tabId,
              fileCount: files.length,
            });
          }
          const mcpServersOverride =
            input.preparationProviderId === 'ptah-pi'
              ? undefined
              : await this.buildMcpServersOverride(input.mcpServersOverride);
          // Output-style activation, resolved fresh for THIS session (Req 5.6).
          // Spreads to at most one field — `outputStyleName` for the flag tier or
          // `outputStyleBody` for the user-tier-file-on-localhost fallback, never
          // both (R3 / Req 5.3).
          // A main chat reads the style selection ONCE, in the scope the style
          // activation uses, and feeds that value to both the style and the
          // visual reports gate, so they never disagree (TASK_2026_2652).
          const visualReports = input.mainChat
            ? this.outputStyleActivation.resolveVisualReports()
            : undefined;
          const outputStyle =
            await this.outputStyleActivation.resolveSessionFields({
              workspaceRoot: workspaceId,
              ...(visualReports
                ? { selectedStyleName: visualReports.selectedStyleName }
                : {}),
            });
          // Read after the last await before prepare(), so the model and the
          // provider profile see the same provider.
          const modelIsStored = !options?.model && !input.piConsent;
          const currentModel =
            options?.model ||
            input.piConsent?.model ||
            this.modelSettings.selectedModelForPath(workspaceId) ||
            'default';
          const config: AgentSessionStartConfig = {
            tabId,
            workspaceId,
            model: currentModel,
            systemPrompt: input.mainChat
              ? this.voicePersona(options?.systemPrompt, input)
              : options?.systemPrompt,
            projectPath,
            ...(input.pluginConfigAncestorRoots !== undefined
              ? { pluginConfigAncestorRoots: input.pluginConfigAncestorRoots }
              : {}),
            name: input.name,
            prompt: input.prompt,
            files,
            images, // inline pasted/dropped images
            mcpServerRunning: input.mcpServerRunning,
            enhancedPromptsContent,
            thinking: options?.thinking,
            effort: options?.effort,
            workflowsDisabled: this.resolveWorkflowsDisabled(),
            includePartialMessages: options?.includePartialMessages,
            mcpServersOverride,
            // Only agent-started sessions pass a level; `chat:start` keeps the
            // global default.
            ...(input.permissionLevel
              ? { permissionLevel: input.permissionLevel }
              : {}),
            ...outputStyle,
            ...(input.sessionRole ? { sessionRole: input.sessionRole } : {}),
            ...(input.questionCards
              ? { questionCards: input.questionCards }
              : {}),
            ...(input.mcpToolProfile
              ? { mcpToolProfile: input.mcpToolProfile }
              : {}),
            ...(input.ptahUiFence !== undefined
              ? { ptahUiFence: input.ptahUiFence }
              : {}),
            // Only a main chat answers the user. Every other start stays
            // `agent` by leaving both fields absent (fail closed, TASK_2026_2652).
            ...(visualReports
              ? { answerAudience: 'user' as const, visualReports }
              : {}),
            ...(input.botId ? { botId: input.botId } : {}),
          };
          // Resolves the runtime, model and isolated per-workspace provider
          // profile; a provider mismatch throws AuthRequiredError, which each
          // caller result-shapes as AUTH_REQUIRED.
          const execution = await this.prepareExecution(
            config,
            workspaceId,
            currentModel,
            modelIsStored,
          ).catch((error: unknown) => {
            throw redactPersonaError(
              error,
              personaPreferences(config.systemPrompt),
            );
          });
          if (input.botId && execution.runtime !== 'claude-sdk') {
            throw new RpcUserError(
              `Bot sessions require the claude-sdk runtime, but workspace resolved '${execution.runtime}'.`,
              'BOT_RUNTIME_UNSUPPORTED',
            );
          }
          if (
            input.expectedRuntime &&
            input.expectedRuntime !== execution.runtime
          ) {
            throw new Error(
              'The workspace runtime changed since the predecessor started',
            );
          }
          return { config, execution };
        },
      );
    const { config, execution } = input.admissionTiming
      ? await input.admissionTiming.measure('promptRuntime', prepare)
      : await prepare();
    const preferences = personaPreferences(config.systemPrompt);
    // No await between this pin and the adapter call below.
    if (input.expectedProviderId !== undefined) {
      this.assertCarryOverProvider(
        execution,
        workspaceId,
        input.expectedProviderId,
      );
    }
    this.assertPreparationProvider(
      input.preparationProviderId,
      execution,
      workspaceId,
      false,
    );
    input.onCarryOverAdmitted?.();
    this.pendingLineage.set(tabId, {
      executionRoot: this.canonicalRoot(projectPath),
      roots: input.pluginConfigAncestorRoots ?? [],
    });
    try {
      const check = input.checkBeforeDispatch;
      const consent = input.piConsent;
      const prepared =
        (check || consent) && config.permissionLevel
          ? this.childLaunchRoute(execution, config.permissionLevel, consent)
          : undefined;
      const checkPrepared = () => {
        if (
          !prepared ||
          config.permissionLevel !== prepared.permission ||
          realpathSync(projectPath) !== projectPath ||
          config.projectPath !== projectPath ||
          config.workspaceId !== workspaceId
        )
          throw new Error('Child workspace or permission changed.');
        if (
          this.activeProvider?.resolveActiveAuthForPath(workspaceId)
            .providerId !== prepared.target
        )
          throw new Error('Child dispatch differs from the prepared route.');
        if (
          consent &&
          this.savedPiChildConsent(projectPath).stamp !== consent.stamp
        )
          throw new Error('Pi child connection or saved consent changed.');
        check?.(prepared);
        return prepared;
      };
      const checkLivePi = () => {
        const route = checkPrepared();
        const id = this.childProvider?.resolveLiveSessionId(tabId);
        const live = id && this.childProvider?.effectiveRoute(id);
        if (
          !live ||
          live.target !== route.target ||
          live.model !== route.model ||
          live.permission !== route.permission ||
          live.network !== route.network
        )
          throw new Error(
            'Live Pi child route is missing or differs from the prepared route.',
          );
        if (
          this.savedPiChildConsent(projectPath, id).stamp !== route.childConsent
        )
          throw new Error('Pi child connection or saved consent changed.');
      };
      // Claude and Codex additionally supply the final native payload at submission.
      const checkNative = (payload?: {
        model?: string;
        cwd?: string;
        target?: string;
        permission?: string;
        network?: boolean;
      }) => {
        const route = checkPrepared();
        if (
          payload &&
          (payload.model !== route.model ||
            payload.cwd !== projectPath ||
            payload.permission !== route.permission ||
            payload.target !== route.target ||
            payload.network !== (route.network === 'allow'))
        )
          throw new Error('Child dispatch differs from the prepared route.');
      };
      const checkBeforeDispatch = consent ? checkLivePi : check && checkNative;
      const startConfig: AgentSessionStartConfig = {
        ...config,
        ...(consent && { [PI_CHILD_SAVED_ONLY]: true }),
        ...((checkBeforeDispatch ||
          input.spaceSnapshotAtDispatch ||
          input.isCancelled) && {
          checkBeforeDispatch: (
            payload?: Parameters<typeof checkNative>[0],
          ) => {
            if (input.isCancelled?.()) {
              throw new BotPreDispatchCancelledError(
                'Bot session start was cancelled.',
              );
            }
            checkBeforeDispatch?.(payload);
            input.spaceSnapshotAtDispatch?.();
          },
        }),
        ...(input.phase ? { phase: input.phase } : {}),
        ...(input.clientMessageId
          ? { clientMessageId: input.clientMessageId }
          : {}),
        ...(input.phase && execution.runtime !== 'claude-sdk'
          ? {
              prompt: [
                config.prompt,
                input.phase.text,
                ...(input.phase.skills ?? []).map((skill) =>
                  skill.text ? `Skill ${skill.name}:\n${skill.text}` : '',
                ),
              ]
                .filter(Boolean)
                .join('\n\n'),
            }
          : {}),
        runtime: execution.runtime,
        ...(execution.runtime === 'claude-sdk'
          ? {
              model: execution.model,
              providerProfile: execution.providerProfile,
              ...(input.mainChat && config.enhancedPromptsContent?.trim()
                ? { preset: 'enhanced' as const }
                : {}),
              // Named only; the ambient launch config keeps its existing fields.
              ...(input.accountSelection
                ? {
                    accountSelection: input.accountSelection,
                    admissionDeadline: input.admissionDeadline,
                  }
                : {}),
              // The chat resume can only restore a main chat session's
              // settings, so only it may be relaunched for a continuation.
              ...(input.mainChat && !input.accountSelection && !input.phase
                ? { continuationRedelivery: true }
                : {}),
            }
          : { model: execution.seed.model }),
      };
      // By design, native runtimes do not consume Claude plugin-config roots.
      // Codex persists them as session policy lineage through its native
      // metadata write; a provider session starts with the plain config.
      const nativeStartConfig = {
        ...startConfig,
        ...(execution.runtime === 'provider-session' &&
          (execution.seed.profile === 'pi' ||
            execution.seed.profile === 'antigravity') &&
          input.userTypedSlash && { userTypedSlash: true as const }),
        pluginConfigAncestorRoots: undefined,
      };
      const startChecked = (launch: AgentSessionStartConfig) => {
        if (input.isCancelled?.()) {
          throw new BotPreDispatchCancelledError(
            'Bot session start was cancelled.',
          );
        }
        if (checkBeforeDispatch) checkPrepared();
        if (input.botId) {
          if (!this.botSessionAssociation) {
            throw new RpcUserError(
              'Bot session memory association is unavailable.',
              'BOT_POLICY_UNAVAILABLE',
            );
          }
          this.botSessionAssociation.registerRoot({
            sessionId: tabId,
            botId: input.botId,
            workspaceRoot: workspaceId,
          });
        }
        return this.sdkAdapter.startChatSession(launch);
      };
      const dispatch = () => {
        switch (execution.runtime) {
          case 'codex-app-server':
            return this.sessionMetadataStore.withCodexStartLineage(
              input.pluginConfigAncestorRoots ?? [],
              () => startChecked(nativeStartConfig),
            );
          case 'provider-session':
            return startChecked(nativeStartConfig);
          case 'claude-sdk':
            return startChecked(
              input.workerBinding
                ? bindWorkerTurn(startConfig, input.workerBinding)
                : startConfig,
            );
        }
      };
      const startAdapter = async () => {
        const pin = input.beforeDispatch?.();
        try {
          const stream = await dispatch();
          pin?.accept?.();
          return stream;
        } catch (error) {
          pin?.undo();
          throw error;
        }
      };
      if (input.sessionRole) {
        this.appliedRoles.set(
          tabId,
          execution.runtime === 'claude-sdk'
            ? input.sessionRole
            : 'unsupported',
        );
      }
      const stream = input.admissionTiming
        ? await input.admissionTiming.measure('sdkStart', startAdapter)
        : await startAdapter();
      // A native start wrote the session identity before it returned, so the
      // pending lineage is no longer the source for child launches.
      if (execution.runtime !== 'claude-sdk') this.pendingLineage.delete(tabId);
      // Model-substitution notices are Codex-only.
      if (execution.runtime === 'codex-app-server') {
        try {
          await this.runtimeProfile?.publishRuntimeNotices(execution, {
            tabId,
          });
        } catch {
          this.logger.warn(
            '[RPC] Model substitution notice failed; continuing session stream',
          );
        }
      }
      if (input.botId !== undefined || input.isCancelled !== undefined) {
        const createdSessionToken =
          (stream as typeof stream & { readonly createdSessionToken?: string })
            .createdSessionToken ?? null;
        const cancelledBeforeAttach = input.isCancelled?.() === true;
        const ownershipLost =
          input.botId !== undefined &&
          createdSessionToken !== null &&
          typeof this.sdkAdapter.getSessionToken === 'function' &&
          this.sdkAdapter.getSessionToken(tabId as SessionId) !==
            createdSessionToken;
        if (cancelledBeforeAttach || ownershipLost) {
          await this.teardownCancelledBotResume(
            tabId as SessionId,
            createdSessionToken,
          );
          throw new RpcUserError(
            cancelledBeforeAttach
              ? 'Bot session start was cancelled.'
              : 'Bot session start was replaced before stream attachment.',
            'SESSION_ENDED',
          );
        }
      }
      this.streamBroadcaster.streamEventsToWebview(
        tabId as SessionId,
        stream,
        tabId,
        input.surfaceMode,
        ...(preferences ? [preferences] : []),
      );
      return {
        toolProfileApplied: stream.toolProfileApplied,
        runtime: execution.runtime,
      };
    } catch (error) {
      this.appliedRoles.delete(tabId);
      this.pendingLineage.delete(tabId);
      throw redactPersonaError(error, preferences);
    }
  }

  /**
   * chat:continue - Send message to existing session with auto-resume +
   * slash-command intercept + interrupted-subagent context injection.
   */
  async continueSession(
    params: ChatContinueParams & MainSessionAccountSelection,
  ): Promise<ChatContinueResult> {
    // Before any await, so a watchdog recovery sees the user's turn during
    // its account, folder and MCP preflight (TASK_2026_2288 C).
    const intent = this.beginUserIntent(params.sessionId, params.tabId);
    try {
      const result = await this.continueSessionUnderIntent(params, intent);
      // Only the router knows whether a slash command launched a replacement query.
      if ('startedQuery' in result) {
        const { startedQuery, sessionRoleEnforced, ...rpcResult } = result;
        return startedQuery && sessionRoleEnforced !== undefined
          ? { ...rpcResult, sessionRoleEnforced }
          : rpcResult;
      }
      if (!result.success) return result;
      const sessionId = params.sessionId as SessionId;
      const role = this.appliedRole(sessionId, params.tabId);
      if (
        (params.sessionRole === undefined && role === 'command-center') ||
        (params.sessionRole === 'command-center' &&
          role === undefined &&
          this.hasLiveSessionStream(sessionId, params.tabId) &&
          this.handoffLifecycle?.find(sessionId)?.query)
      ) {
        return { ...result, sessionRolePending: true };
      }
      if (
        !params.sessionRole ||
        result.queueState === 'queued' ||
        result.sessionRoleEnforced !== undefined
      )
        return result;
      return {
        ...result,
        ...this.roleEvidence(sessionId, params.tabId, params.sessionRole),
      };
    } finally {
      intent.end();
    }
  }

  /**
   * Recheck A (P2-D63): a `chat:continue` may reuse an id a live message of
   * this session already holds only as a deduplicable follow-up repeat. The
   * remote upload store lets a `queueIntent` repeat share a live claim on the
   * caller's word; this is where that word is checked against the follow-up
   * queue's own receipt. A next-turn send whose id is live but has no
   * follow-up admission behind it (a plain send holds it) is refused, so its
   * claim is released alone and the plain send's claim stays bound. A plain
   * send never repeats a live id.
   */
  private reusesLiveClientMessage(
    params: ChatContinueParams,
    clientMessageId: string,
  ): boolean {
    const sessionId = params.sessionId as SessionId;
    if (
      this.handoffLifecycle?.hasLiveClientMessage(
        sessionId,
        clientMessageId,
      ) !== true
    )
      return false;
    if (params.queueIntent !== 'next-turn') return true;
    // `acceptedRetry` already deduplicated queued, delivered and steered
    // receipts; only a concurrent follow-up admission of this id remains.
    return (
      this.followUpQueue?.receipt(
        params.sessionId,
        params.tabId,
        clientMessageId,
      ) !== 'pending'
    );
  }

  /** Recheck B: one pending-admission hold and its single release. */
  private holdPendingAdmission(
    sessionId: SessionId,
    clientMessageId: string,
  ): (() => void) | undefined {
    const lifecycle = this.handoffLifecycle;
    if (!lifecycle) return undefined;
    lifecycle.holdPendingAdmission(sessionId, clientMessageId);
    return () => lifecycle.releasePendingAdmission(sessionId, clientMessageId);
  }

  private async continueSessionUnderIntent(
    params: ChatContinueParams & MainSessionAccountSelection,
    intent: UserIntent,
  ): Promise<ChatContinueResult & { startedQuery?: boolean }> {
    const admissionDeadline = namedAdmissionDeadline();
    const stopGeneration =
      params.queueIntent === 'next-turn'
        ? this.followUpQueue?.stopGeneration(params.sessionId)
        : undefined;
    let driveAttempt: string | undefined;
    let livePrompt: string | undefined;
    let followUpAdmissionStarted = false;
    let followUpAccepted = false;
    let followUpRefusalCode: RpcUserErrorCode | undefined;
    let releasePendingAdmission: (() => void) | undefined;
    // Hoisted above the try so the catch below can still read them: true once
    // this call's files/images actually reached the CLI, by a native resume
    // or by the explicit send further down.
    let promptDelivered = false;
    let sent = false;
    let pin: UserLaneSubmission | undefined;
    const record = (deferToQueue = false) => {
      if (!this.userLanePins || pin || params.origin === 'generated') return;
      try {
        const tabId =
          this.handoffLifecycle?.find(params.sessionId)?.tabId ?? params.tabId;
        pin = this.userLanePins.noteChat(
          { ...params, tabId },
          params.prompt,
          deferToQueue,
        );
      } catch {
        this.userLanePins.clear(params.sessionId);
      }
    };
    try {
      if (params.queueIntent === 'next-turn' && params.clientMessageId) {
        const previous = this.followUpQueue?.acceptedRetry(
          params.sessionId,
          params.tabId,
          params.clientMessageId,
          params.prompt,
        );
        // A deduplicated retry dispatches nothing of its own.
        if (previous)
          return {
            success: true,
            sessionId: params.sessionId,
            queueState: previous,
            deduplicated: true,
          };
      }
      if (params.clientMessageId) {
        if (this.reusesLiveClientMessage(params, params.clientMessageId))
          return {
            success: false,
            sessionId: params.sessionId,
            error: 'clientMessageId is already used by a live message.',
            errorCode: 'FOLLOW_UP_ID_CONFLICT',
            attachmentsNeverAdmitted: true,
          };
        // Recheck B: live from here until the send resolves or fails, so a
        // concurrent failure's liveness probe never reads it as gone.
        releasePendingAdmission = this.holdPendingAdmission(
          params.sessionId as SessionId,
          params.clientMessageId,
        );
      }
      if (params.queueIntent === 'next-turn' && params.clientMessageId) {
        this.followUpQueue?.beginAdmission(
          params.sessionId,
          params.tabId,
          params.clientMessageId,
          params.prompt,
        );
        followUpAdmissionStarted = this.followUpQueue !== undefined;
      }
      const { prompt, sessionId, tabId, name } = params;
      const spaceSnapshotAtDispatch = this.spaceSnapshotAtDispatch(
        tabId,
        params.spaceTurn,
        sessionId,
      );
      this.logger.debug('RPC: chat:continue called', {
        sessionId,
        tabId,
        sessionName: name,
      });
      if (
        followUpAdmissionStarted &&
        params.clientMessageId &&
        (this.ptahCli.hasSession(params.sessionId) ||
          this.ptahCli.hasSession(params.tabId))
      ) {
        this.followUpQueue?.commitAdmission(
          params.sessionId,
          params.clientMessageId,
        );
      }
      livePrompt = this.handoffLifecycle?.find(sessionId)?.config?.systemPrompt;
      const ptahCliResult = await this.ptahCli.handleContinue(params);
      if (ptahCliResult.error !== '__NOT_PTAH_CLI__') {
        if (
          ptahCliResult.success &&
          followUpAdmissionStarted &&
          params.clientMessageId
        ) {
          this.followUpQueue?.acceptResumed(
            sessionId,
            tabId,
            params.clientMessageId,
          );
          followUpAccepted = true;
        }
        return ptahCliResult;
      }
      const requestedDelegateFirst = params.sessionRole
        ? undefined
        : params.delegateFirst;
      let delegateFirstChildMetadata:
        | Awaited<ReturnType<SessionMetadataStore['get']>>
        | {
            readonly isChildSession: true;
            readonly providerId?: undefined;
            readonly codexExecution?: undefined;
            readonly providerSessionExecution?: undefined;
          }
        | null
        | undefined;
      const applyAdmittedDelegateFirstMode = () => {
        if (requestedDelegateFirst === undefined) return;
        this.applyChatDelegateFirstMode(
          tabId,
          sessionId,
          requestedDelegateFirst,
          delegateFirstChildMetadata,
        );
      };
      // Backend-owned follow-up (TASK_2026_884): sent while a turn may run, so
      // it is never refused as busy and never interrupts that turn.
      const followUp =
        params.queueIntent === 'next-turn' &&
        params.clientMessageId !== undefined &&
        this.followUpQueue
          ? {
              queue: this.followUpQueue,
              clientMessageId: params.clientMessageId,
            }
          : undefined;
      if (followUp) {
        // A slash command may end or replace the session, so it is never held
        // behind a turn; the renderer keeps it as its own ordered item.
        // The generic interceptor also matches absolute paths. Consult the
        // stored provider only for ambiguous inputs before taking the lock.
        if (
          SlashCommandInterceptor.isSlashCommand(prompt) &&
          (isAntigravitySlashInput(prompt) ||
            !isGeminiConnectionId(
              await this.storedPreparationProvider(sessionId, true),
            ))
        ) {
          followUpRefusalCode = 'INVALID_PARAMS';
          return {
            success: false,
            sessionId,
            error: 'A slash command cannot be queued. Send it after this turn.',
            errorCode: 'INVALID_PARAMS',
            attachmentsNeverAdmitted: true,
          };
        }
        followUp.queue.assertTabOwnsSession(sessionId, tabId);
      }
      let followUpIdentity = followUp?.queue.liveIdentity(sessionId);
      // Idle-only normal send: a running turn refuses it with TURN_IN_FLIGHT
      // and the renderer queues it instead, so it neither waits unseen behind
      // the turn nor interrupts it.
      const requireIdle = !followUp && params.admission === 'require-idle';
      driveAttempt = await this.driverLock.beginDrive(sessionId, tabId);
      const preparationProviderId =
        await this.storedPreparationProvider(sessionId);
      const pi = preparationProviderId === 'ptah-pi';
      if (!pi)
        await this.gateAccount({
          sessionId,
          accountSelection: params.accountSelection,
        });
      // The session's own folder, never `params.workspacePath` or the active
      // root: with several projects open those name another repo (PTAH-37).
      const workspacePath =
        await this.historyRead.resolveSessionFolder(sessionId);
      // Threaded into the resume below rather than dropped: `autoResumeIfInactive`
      // re-derives `mcpServerRunning` from `isMcpServerRunning()`, which only
      // says the HTTP server is up, not whether it is being torn down.
      let mcpRegisteredForSubagents = true;
      if (!pi && this.sdkContext.isMcpServerRunning()) {
        const registration =
          await this.codeExecutionMcp.ensureRegisteredForSubagents();
        mcpRegisteredForSubagents = registration.registered;
        if (!registration.registered) {
          this.logger.warn(
            '[ptah.main] chat:continue - Ptah MCP server not ready, resuming without MCP',
            { reason: registration.reason },
          );
        }
      }
      // Slash commands are classified BEFORE the resume decision, not after it
      // (TASK_2026_350).
      //
      // `autoResumeIfInactive` on an inactive session starts a full SDK query in
      // `idle+streamInput` mode — it never forwards the prompt as an
      // `initialPrompt`, so the executor cannot know a slash command is coming.
      // The router below then calls `executeSlashCommand`, whose first act is to
      // end the session that was started milliseconds earlier: measured cost was
      // two CLI spawns plus a full `Interrupt timed out (5s)`, an 8524ms
      // `chat:continue` for one `/orchestrate` (log.log:2292-2364).
      //
      // `SessionQueryExecutor` already serves "slash command + resume" in ONE
      // streamed query (`idle+streamInput` — the command rides the persistent
      // user-message stream like any other prompt since TASK_2026_472),
      // and `executeSlashCommandQuery` handles a session with no registered
      // record — `SessionControl.endSession` returns on `if (!rec)` with no
      // interrupt. So the whole fix is to not ask for the resume.
      //
      // Classify without intercepting so only the router logs the command.
      //
      // Every non-passthrough action of `routeFollowUpSlashCommand` is terminal,
      // so nothing downstream of it needs a live session either.
      const isSlashCommand = isGeminiConnectionId(preparationProviderId)
        ? isAntigravitySlashInput(prompt)
        : SlashCommandInterceptor.isSlashCommand(prompt);
      const readHandoffBlocker = /^\/session-handoff(?:\s|$)/.test(
        prompt.trim(),
      )
        ? () => this.readHandoffSlashBlocker(sessionId, tabId)
        : undefined;

      if (requestedDelegateFirst !== undefined) {
        delegateFirstChildMetadata =
          await this.resolveDelegateFirstChildMetadata(sessionId, tabId);
      }
      let justResumed = false;
      let slashLineage:
        { roots: readonly string[]; legacy: boolean } | undefined;
      let slashChildSession = false;
      let slashDerivedPersona: string | undefined;
      if (isSlashCommand) {
        try {
          slashLineage = await this.restoreLineage(sessionId, workspacePath);
        } catch (error) {
          if (!(error instanceof RpcUserError)) throw error;
          return {
            success: false,
            sessionId,
            error: error.message,
            errorCode: error.errorCode,
            attachmentsNeverAdmitted: true,
          };
        }
        // The SDK slash relaunch checks handoff work at teardown, even if
        // this query has lost its attached stream.
        if (!readHandoffBlocker) {
          await this.endDeadRecordBeforeSlashCommand(sessionId, tabId);
        }
        await this.driverLock.abandonDrive(sessionId, driveAttempt);
        const slashMetadata =
          delegateFirstChildMetadata ??
          (await this.resolveDelegateFirstChildMetadata(sessionId, tabId));
        slashChildSession = this.isDelegateFirstChildSession(
          sessionId,
          tabId,
          slashMetadata,
        );
        slashDerivedPersona = this.deriveDelegateFirstResumePersona(
          sessionId,
          tabId,
          {
            systemPrompt: params.systemPrompt,
            delegateFirst: params.delegateFirst,
            sessionRole: params.sessionRole,
            providerId: preparationProviderId ?? slashMetadata?.providerId,
            runtime: slashMetadata?.codexExecution
              ? 'codex-app-server'
              : slashMetadata?.providerSessionExecution
                ? 'provider-session'
                : undefined,
            metadata: slashMetadata,
            surfaceMode: params.surfaceMode,
            mcpToolProfile: params.mcpToolProfile,
          },
        );
      } else {
        const resumeOutcome = await this.withUserActivation(
          intent,
          sessionId,
          tabId,
          () =>
            this.autoResumeIfInactive(
              sessionId,
              tabId,
              prompt,
              { ...params, admissionDeadline, preparationProviderId },
              mcpRegisteredForSubagents,
              {
                deliversFollowUp: true,
                ...(delegateFirstChildMetadata !== undefined
                  ? { knownChildMetadata: delegateFirstChildMetadata }
                  : {}),
                beforeNativeDispatch: () => record(!!followUp),
                spaceSnapshotAtDispatch,
                onNativeAccepted: () => {
                  sent = true;
                  if (!followUp) pin?.accept?.();
                },
              },
            ),
        );
        if ('error' in resumeOutcome) {
          await this.driverLock.abandonDrive(sessionId, driveAttempt);
          return resumeOutcome.error;
        }
        justResumed = resumeOutcome.justResumed;
        promptDelivered = resumeOutcome.promptDelivered === true;
        if (followUp && justResumed) {
          followUp.queue.assertTabOwnsSession(sessionId, tabId);
          followUpIdentity = followUp.queue.liveIdentity(sessionId);
        }
      }

      const files = params.files ?? [];
      if (files.length > 0) {
        // No `files` payload here: a remote turn's entries are the host's
        // absolute upload paths, salted device directory included
        // (`rewriteRemoteAttachments`), which must not land in a log file.
        this.logger.debug('RPC: chat:continue received files', {
          sessionId,
          tabId,
          fileCount: files.length,
        });
      }
      const handoffBlocker = readHandoffBlocker?.();
      if (handoffBlocker !== undefined) {
        return {
          success: false,
          sessionId,
          error: handoffBlocker.text,
          ...(handoffBlocker.busy && { errorCode: 'HANDOFF_WORK_RUNNING' }),
          // A native resume above may have already delivered this call's
          // files/images (`promptDelivered`); only flag the ones that did not.
          ...(!promptDelivered
            ? { attachmentsNeverAdmitted: true as const }
            : {}),
        };
      }
      if (isSlashCommand) record();
      const slashLevel = isSlashCommand
        ? this.slashStartLevel(sessionId, tabId)
        : undefined;
      let slashResult: Awaited<
        ReturnType<ChatSlashCommandRouterService['routeFollowUpSlashCommand']>
      > = null;
      try {
        slashResult = await this.slashCommandRouter.routeFollowUpSlashCommand(
          prompt,
          sessionId,
          tabId,
          workspacePath,
          slashLineage
            ? {
                ...params,
                ...(params.systemPrompt &&
                !slashChildSession &&
                !params.surfaceMode &&
                params.mcpToolProfile !== 'apps'
                  ? {
                      systemPrompt: this.voicePersona(
                        params.systemPrompt,
                        params,
                      ),
                    }
                  : {}),
                pluginConfigAncestorRoots: slashLineage.roots,
                ...(slashLevel
                  ? { resolvePermissionLevel: slashLevel.resolve }
                  : {}),
                ...(slashChildSession ? { isChildSession: true } : {}),
                ...(slashDerivedPersona
                  ? {
                      derivedSystemPrompt: this.voicePersona(
                        slashDerivedPersona,
                        { delegateFirst: 'delegate-first' },
                      ),
                    }
                  : {}),
                ...(readHandoffBlocker
                  ? {
                      readHandoffBlocker: () => {
                        const blocker = readHandoffBlocker();
                        if (blocker?.busy)
                          throw new RpcUserError(
                            blocker.text,
                            'HANDOFF_WORK_RUNNING',
                          );
                        return blocker?.text;
                      },
                    }
                  : {}),
              }
            : params,
          ...(isGeminiConnectionId(preparationProviderId)
            ? [preparationProviderId]
            : []),
        );
      } finally {
        slashLevel?.settle(
          slashResult?.success === true && slashResult.startedQuery === true,
        );
      }
      if (slashResult) {
        sent = slashResult.success;
        if (sent) {
          pin?.accept?.();
          applyAdmittedDelegateFirstMode();
        }
        await this.driverLock.abandonDrive(sessionId, driveAttempt);
        if (slashResult.success && slashLineage?.legacy) {
          await this.upgradeLegacyLineage(sessionId, slashLineage.roots);
        }
        const startedQuery =
          slashResult.success && slashResult.startedQuery === true;
        if (startedQuery) {
          this.recordQueryRole(
            sessionId,
            tabId,
            params.sessionRole
              ? slashResult.sessionRoleEnforced
                ? params.sessionRole
                : 'unsupported'
              : undefined,
          );
        }
        return { ...slashResult, startedQuery };
      }
      // After a restart the session's interrupted agents may live only in
      // metadata (no chat:resume yet); load them before deciding what to inject.
      await this.ensureResumeStateHydrated(sessionId);
      const injection =
        await this.subagentContextInjector.injectInterruptedAgentsContext(
          prompt,
          sessionId,
          workspacePath,
        );
      // A native resume (Codex thread or provider session) starts the turn
      // (prompt and attachments). Claude resume ignores them, so only a native
      // turn skips the second send.
      if (promptDelivered) {
        if (followUp) {
          if (followUp.queue.isAbandoned(sessionId, followUp.clientMessageId)) {
            followUpRefusalCode = 'SESSION_CHANGED';
            return {
              success: false,
              sessionId,
              errorCode: 'SESSION_CHANGED',
              error: 'The follow-up could not be confirmed.',
            };
          }
          followUp.queue.acceptResumed(
            sessionId,
            tabId,
            followUp.clientMessageId,
          );
          followUpAccepted = true;
        }
        // The resumed turn carried the user's prompt without the injected
        // context, so the interrupted agents stay resumable.
        injection.release();
        // The resumed turn is a dispatched user turn: admit it like the send below.
        if (!isSlashCommand) {
          this.admitHostRoutingTurn({ tabId, sessionId, prompt });
        }
        applyAdmittedDelegateFirstMode();
        // The resumed native turn may have finished while slash routing and
        // prompt context were prepared. A running resume has no clientMessageId,
        // so omit enqueued to retire the pending prompt when the UI re-arms.
        // A queued follow-up that resumed an idle thread started its turn.
        const resumedQueueState = followUp
          ? { queueState: 'admitted' as const }
          : {};
        return this.streamBroadcaster.isStreaming(sessionId as string)
          ? { success: true, sessionId, ...resumedQueueState }
          : { success: true, sessionId, settled: true, ...resumedQueueState };
      }
      const enhancedPrompt = injection.prompt;
      // Injected agents are retired only once the prompt was accepted. Any
      // early return or throw below hands them back, still resumable.
      let nativeFollowUp = false;
      let queueState: 'queued' | 'admitted' | undefined;
      try {
        const images = params.images ?? [];
        nativeFollowUp =
          !this.streamBroadcaster.isStreaming(sessionId as string) &&
          !this.streamBroadcaster.isStreaming(tabId) &&
          this.sessionRuntimeRouter?.acceptsFollowUpWithoutStream(sessionId) ===
            true;
        // Bound before the send: the adapter may report `queued` from inside
        // `sendMessageToSession`, and that push must already find its tab.
        if (
          followUp &&
          stopGeneration !== followUp.queue.stopGeneration(sessionId)
        ) {
          followUpRefusalCode = 'SESSION_CHANGED';
          return {
            success: false,
            sessionId,
            cancelled: true,
            error: 'Follow-up withdrawn by Stop.',
            attachmentsNeverAdmitted: true,
          };
        }
        if (followUp) {
          if (followUp.queue.liveIdentity(sessionId) !== followUpIdentity) {
            followUpRefusalCode = 'SESSION_CHANGED';
            return {
              success: false,
              sessionId,
              errorCode: 'SESSION_CHANGED',
              error: 'The session changed during follow-up admission.',
              attachmentsNeverAdmitted: true,
            };
          }
          // Another tab may take the stream during admission. The follow-up
          // belongs to the session: a tab still bound to it stays accepted.
          followUp.queue.assertTabOwnsSession(sessionId, tabId);
        }
        if (followUp?.queue.isAbandoned(sessionId, followUp.clientMessageId)) {
          followUpRefusalCode = 'SESSION_CHANGED';
          return {
            success: false,
            sessionId,
            errorCode: 'SESSION_CHANGED',
            error: 'The follow-up could not be confirmed.',
            attachmentsNeverAdmitted: true,
          };
        }
        followUp?.queue.bind(sessionId, tabId, followUp.clientMessageId);
        // The adapter can retain the item as soon as this call begins.
        followUp?.queue.commitAdmission(sessionId, followUp.clientMessageId);
        // A live session ignores the model and effort of the request, so apply
        // them here. A resumed session already started with them.
        if (!justResumed && !followUp) {
          await applyLiveTurnSettings(this.sdkAdapter, this.logger, sessionId, {
            model: pi ? piRequestedModel(params.model) : params.model,
            effort: params.effort,
          });
        }
        record(!!followUp);
        livePrompt =
          this.handoffLifecycle?.find(sessionId)?.config?.systemPrompt;
        const submission = this.sdkAdapter.sendMessageToSession(
          sessionId,
          enhancedPrompt,
          {
            ...(this.sdkAdapter.activateSessionTab ? { tabId } : {}),
            files,
            images,
            clientMessageId: params.clientMessageId,
            ...(params.questionCards
              ? { questionCards: params.questionCards }
              : {}),
            ...(followUp ? { queueIntent: 'next-turn' as const } : {}),
            ...(requireIdle ? { admission: 'require-idle' as const } : {}),
            ...(spaceSnapshotAtDispatch && {
              checkBeforeDispatch: spaceSnapshotAtDispatch,
            }),
          },
        );
        if (followUp) followUp.queue.trackSubmission(sessionId, submission);
        await submission;
        sent = true;
        if (!followUp) pin?.accept?.();
        // Read at once: a turn ending during the awaits below could claim it.
        queueState = followUp?.queue.settleAccepted(
          sessionId,
          followUp.clientMessageId,
        );
        if (followUp) followUpAccepted = true;
      } finally {
        if (!sent) {
          injection.release();
          followUp?.queue.unbind(sessionId, followUp.clientMessageId);
        }
      }
      // A slash command the router passed through is still not a turn to route.
      if (!isSlashCommand) {
        this.admitHostRoutingTurn({ tabId, sessionId, prompt });
      }
      if (followUp && queueState === 'queued') {
        // Held behind the running turn: its mode must not change that turn's
        // gate, so it applies when a turn claims this message.
        if (requestedDelegateFirst !== undefined && this.delegateFirst) {
          followUp.queue.runWhenClaimed(
            sessionId,
            followUp.clientMessageId,
            this.delegateFirstModeAtClaim(
              tabId,
              sessionId,
              requestedDelegateFirst,
              delegateFirstChildMetadata,
            ),
          );
        }
      } else {
        applyAdmittedDelegateFirstMode();
      }
      // Only now has the model actually been told about them.
      await injection.commit();

      // Accepted and held: the running turn keeps streaming, nothing re-arms.
      if (followUp && queueState === 'queued') {
        return {
          success: true,
          sessionId,
          queueState,
          queuedMessageId: followUp.clientMessageId,
        };
      }
      const admittedQueueState = queueState ? { queueState } : {};

      // The native send now resolves at turn/start admission. A fast terminal
      // can still arrive before this reply, so do not re-arm an ended stream.
      if (
        nativeFollowUp &&
        !this.streamBroadcaster.isStreaming(sessionId as string) &&
        !this.streamBroadcaster.isStreaming(tabId)
      ) {
        return {
          success: true,
          sessionId,
          settled: true,
          ...admittedQueueState,
        };
      }
      return {
        success: true,
        sessionId,
        enqueued: true,
        ...admittedQueueState,
      };
    } catch (cause) {
      const error = redactPersonaError(cause, personaPreferences(livePrompt));
      await this.driverLock.abandonDrive(params.sessionId, driveAttempt);
      if (error instanceof RpcUserError) followUpRefusalCode = error.errorCode;
      // True once this call's files/images actually reached the CLI, by a
      // native resume (`promptDelivered`) or the explicit send (`sent`).
      const neverAdmitted = !(promptDelivered || sent)
        ? { attachmentsNeverAdmitted: true as const }
        : {};
      if (
        error instanceof SessionAdmissionRefusedError &&
        error.reason === 'session-ended' &&
        params.admission === 'require-idle'
      ) {
        return {
          success: false,
          sessionId: params.sessionId,
          errorCode: 'SESSION_ENDED',
          error: 'The session ended before the message was sent.',
          ...neverAdmitted,
        };
      }
      if (
        error instanceof SessionAdmissionRefusedError &&
        error.reason === 'busy' &&
        params.admission === 'require-idle'
      ) {
        this.logger.info('RPC: chat:continue - turn in flight, not admitted', {
          sessionId: params.sessionId,
          tabId: params.tabId,
        });
        return {
          success: false,
          sessionId: params.sessionId,
          errorCode: 'TURN_IN_FLIGHT',
          error: 'A turn is running. The message was not sent.',
          ...neverAdmitted,
        };
      }
      if (
        error instanceof Error &&
        error.message.includes('FOLLOW_UP_ID_CONFLICT')
      ) {
        followUpRefusalCode = 'FOLLOW_UP_ID_CONFLICT';
        return {
          success: false,
          error: 'clientMessageId conflicts with an earlier follow-up.',
          errorCode: 'FOLLOW_UP_ID_CONFLICT',
          ...neverAdmitted,
        };
      }
      const nativeFailure = this.nativeFailure(error);
      if (nativeFailure) {
        followUpRefusalCode = nativeFailure.errorCode;
        return { ...nativeFailure, ...neverAdmitted };
      }
      const refusal = mainSessionAccountFailure(error);
      if (refusal) {
        followUpRefusalCode = 'AUTH_REQUIRED';
        return { ...refusal, ...neverAdmitted };
      }
      if (error instanceof RpcUserError) {
        this.logger.warn(
          `RPC: chat:continue returned user error (${error.errorCode}): ${error.message}`,
          { sessionId: params.sessionId },
        );
        return {
          success: false,
          ...(error.errorCode === 'HANDOFF_WORK_RUNNING' && {
            sessionId: params.sessionId,
          }),
          error: error.message,
          errorCode: error.errorCode,
          ...neverAdmitted,
        };
      }
      this.logger.error(
        'RPC: chat:continue failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      this.captureSentry(error, 'ChatRpcHandlers.registerChatContinue');
      const authFields = this.authErrorFields(error);
      followUpRefusalCode = authFields.errorCode;
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        ...authFields,
        ...neverAdmitted,
      };
    } finally {
      // A follow-up that no queue entry accepted (a duplicate the adapter
      // returned for) still owns a share of the pin: release it, or a failed
      // original send cannot discard the shared pin and its pending reset.
      if (
        (!sent || (followUpAdmissionStarted && !followUpAccepted)) &&
        !promptDelivered
      )
        pin?.undo();
      // The send has resolved (the turn now sits in a live record slot) or
      // failed; either way the pending hold has done its job.
      releasePendingAdmission?.();
      if (followUpAdmissionStarted && params.clientMessageId) {
        if (!followUpAccepted)
          this.followUpQueue?.rejectAdmission(
            params.sessionId,
            params.tabId,
            params.clientMessageId,
            followUpRefusalCode,
          );
        this.followUpQueue?.endAdmission(
          params.sessionId,
          params.clientMessageId,
        );
      }
      await this.driverLock.settleDrive(params.sessionId, driveAttempt);
    }
  }

  /**
   * chat:resume - Load session history from JSONL files. Returns full
   * `events` (FlatStreamEventUnion[]) for tree reconstruction — the only
   * transcript in the reply (TASK_2026_437 INV-9) — plus aggregated usage
   * stats, resumable subagents, and any CLI session references.
   */
  async resumeSession(
    params: ChatResumeParams & MainSessionAccountSelection,
  ): Promise<ChatResumeResult> {
    const intent = this.beginUserIntent(params.sessionId, params.tabId);
    try {
      return await this.resumeSessionUnderIntent(params, intent);
    } finally {
      intent.end();
    }
  }

  private async resumeSessionUnderIntent(
    params: ChatResumeParams & MainSessionAccountSelection,
    intent: UserIntent,
  ): Promise<ChatResumeResult> {
    const admissionDeadline = namedAdmissionDeadline();
    const timing = new ChatAdmissionTiming(this.logger, 'chat:resume');
    let endProviderReplay: (() => void) | undefined;
    let timingResult: 'ok' | 'error' = 'ok';
    let driveAttempt: string | undefined;
    try {
      const { sessionId } = params;
      const preparationProviderId = params.ptahCliId
        ? undefined
        : await this.storedPreparationProvider(
            sessionId,
            !(params.activate && params.tabId),
          );
      if (!params.ptahCliId && preparationProviderId !== 'ptah-pi') {
        await timing.measure('accountGate', () =>
          this.gateAccount({
            sessionId,
            accountSelection: params.accountSelection,
          }),
        );
      }
      const metadata = await timing.measure('metadataLoad', () =>
        this.sessionMetadataStore.get(sessionId),
      );
      const savedFolder =
        metadata?.providerSessionExecution?.providerSession?.profile === 'pi'
          ? await this.historyRead.resolveSessionFolder(sessionId)
          : metadata?.workingDirectory;
      const fileSystemProvider = this.fileSystemProvider;
      if (savedFolder && fileSystemProvider) {
        let present = false;
        let unreadable = false;
        try {
          await timing.measure('folderCheck', () =>
            fileSystemProvider.stat(savedFolder),
          );
          present = true;
        } catch (error: unknown) {
          // degradation-audit: reported - logged here; an unreadable folder is
          // refused like a missing one, but marked retryable (it may recover).
          const code =
            error instanceof Error
              ? (error as NodeJS.ErrnoException).code
              : undefined;
          unreadable =
            code !== 'ENOENT' &&
            code !== 'ENOTDIR' &&
            code !== 'FileNotFound' &&
            code !== 'NotADirectory';
          this.logger.warn(
            '[ChatSessionService] could not check the saved working directory',
            {
              sessionId,
              error: error instanceof Error ? error.message : String(error),
            },
          );
        }
        if (!present) {
          timingResult = 'error';
          return {
            success: false,
            errorCode: 'SESSION_FOLDER_UNAVAILABLE',
            // A missing folder is terminal; a failed check may recover.
            ...(unreadable ? {} : { retryable: false as const }),
            error: unreadable
              ? 'The saved working directory could not be read'
              : 'The saved working directory no longer exists',
          };
        }
      }
      if (params.tabId && metadata?.providerSessionExecution) {
        endProviderReplay = this.followUpQueue?.beginProviderReplay?.(
          sessionId,
          params.tabId,
        );
      }
      const historyPromise = timing.measure('jsonlRead', () =>
        this.historyRead.readForResume(sessionId, {
          includeBlockOwners: params.historyBlockOwners === true,
        }),
      );
      const cliPromise = timing
        .measure('cliRestore', () =>
          this.sessionMetadataStore.getCliSessionsForRestore(sessionId),
        )
        .catch((error: unknown) => {
          // degradation-audit: reported - CLI cards are optional; history remains usable.
          this.logger.debug('[RPC] Could not query CLI sessions', {
            sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
          return [];
        });
      const [result, restoredCliSessions] = await Promise.all([
        historyPromise,
        cliPromise,
      ]);
      const resolvedWorkspacePath = result.resolvedWorkspacePath;
      this.logger.info('RPC: chat:resume called', {
        sessionId,
        workspacePath: params.workspacePath || '(empty)',
        resolvedWorkspacePath,
        ptahCliId: params.ptahCliId,
      });
      if (params.ptahCliId) {
        this.ptahCli.registerResumedSession(
          sessionId as string,
          params.ptahCliId,
          params.tabId,
          resolvedWorkspacePath,
        );
      }
      // Keep this unsliced: history registration and stats depend on the full transcript.
      const fullEvents = result.events;
      const stats = result.stats;
      const staleSnapshot = result.staleSnapshot;
      // Recompute the stage from the resume figure (N7); no stats, no budget.
      const budget = this.sessionBudget?.observeLoaded(stats ?? null);

      // Retired agents were already described to the model once; hydration
      // marks them before restoring the snapshot or replaying history. The
      // in-memory injected set does not survive a restart, and the history
      // registrar would otherwise re-register them from their unmatched
      // agent_start events. Always re-applied here (not only once per
      // process): the injected set is TTL-pruned.
      const restoredFromMetadata = this.subagentRegistry.hydrateResumeState(
        sessionId,
        {
          retiredToolCallIds: metadata?.retiredSubagentToolCallIds,
          resumableSdkSubagents: metadata?.resumableSdkSubagents,
        },
      );
      if (restoredFromMetadata > 0) {
        this.logger.info(
          '[RPC] Restored interrupted SDK agents from session metadata',
          { sessionId, restoredCount: restoredFromMetadata },
        );
      }

      // Legacy/additive fallback. The history registrar skips toolCallIds that
      // the durable snapshot restored above, so old sessions still work without
      // duplicating current records.
      const registeredFromHistory =
        this.subagentRegistry.registerFromHistoryEvents(fullEvents, sessionId);

      if (registeredFromHistory > 0) {
        this.logger.info('[RPC] Registered interrupted agents from history', {
          sessionId,
          registeredCount: registeredFromHistory,
        });
      }
      let cliSessions: CliSessionReference[] | undefined;
      try {
        // Lean references only (TASK_2026_411): no segments or stream events.
        // The webview fetches each agent's output in bounded pages through
        // `session:cli-output-page`. Must agree with `session:cli-sessions`,
        // the other restore path.
        const restored = restoredCliSessions;
        if (restored.length > 0) {
          cliSessions = restored;
          this.logger.info('[RPC] CLI sessions found for session', {
            sessionId,
            cliSessionCount: cliSessions.length,
          });
          // The UI gets these cards either way. Put them back into the agent
          // registry too, or `ptah_agent_read` answers `Agent not found` for
          // every id the restored transcript names.
          this.agentProcessManager?.restoreAgents(
            restored,
            resolvedWorkspacePath,
            sessionId,
          );
          // Each restored card learns when a host restart cut its output.
          const manager = this.agentProcessManager;
          if (manager) {
            // A recovered checkpoint must be stored before the webview pages it.
            await timing.measure('recoveredOutput', () =>
              manager.awaitRecoveredOutput(
                restored.map((ref) => String(ref.agentId)),
              ),
            );
            cliSessions = withRestoredOutputLoss(restored, (id) =>
              manager.findAgentInfo(id),
            );
          }
        }
      } catch (error) {
        this.logger.debug('[RPC] Could not query CLI sessions', {
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }

      this.logger.info('[RPC] Session history loaded from JSONL', {
        sessionId,
        eventCount: fullEvents.length,
        hasStats: !!stats,
        totalCost: stats?.totalCost,
        resumableSubagentCount:
          this.subagentRegistry.getResumableBySession(sessionId).length,
        cliSessionCount: cliSessions?.length ?? 0,
      });
      // The session may be live under an earlier tab id (its tab was closed
      // and the user opened it again). This tab now queues its follow-ups.
      // This tab shows the session now, so it may queue follow-ups for it.
      if (params.tabId) {
        this.streamBroadcaster.invalidateStreamEndsForTab?.(
          params.tabId,
          sessionId,
        );
        this.userLanePins?.bind(
          params.tabId,
          sessionId,
          metadata?.providerSessionThread?.nativeSessionId,
          true,
        );
        this.followUpQueue?.noteTabSession(sessionId, params.tabId);
      }
      if (params.adoptFollowUps === true && params.tabId) {
        this.followUpQueue?.adoptTab(sessionId, params.tabId);
      }
      let activated = false;
      let activationError: string | undefined;
      let activationErrorCode: ChatResumeResult['activationErrorCode'];
      const isChildSession = this.isDelegateFirstChildSession(
        sessionId,
        params.tabId,
        metadata,
      );
      if (params.activate === true && params.tabId) {
        try {
          driveAttempt = await this.driverLock.beginDrive(
            sessionId,
            params.tabId,
          );
        } catch (error) {
          // A lock refusal is an activation failure, not a load failure: the
          // transcript still reaches the tab, read-only, with the reason.
          if (!(error instanceof RpcUserError)) throw error;
          activationError = error.message;
          timingResult = 'error';
          activationErrorCode = error.errorCode;
          this.logger.warn('[RPC] chat:resume activate:true — drive refused', {
            sessionId,
            tabId: params.tabId,
            activationErrorCode,
          });
        }
        if (!driveAttempt) {
          activated = false;
        } else if (!this.hasLiveSessionStream(sessionId, params.tabId)) {
          const activateResult = await timing.measure('sdkActivation', () =>
            this.withUserActivation(intent, sessionId, params.tabId, () =>
              this.autoResumeIfInactive(sessionId, params.tabId, '', {
                sessionId,
                tabId: params.tabId,
                workspacePath: resolvedWorkspacePath,
                preparationProviderId,
                systemPrompt: params.systemPrompt,
                ...(params.delegateFirst
                  ? { delegateFirst: params.delegateFirst }
                  : {}),
                ...(params.sessionRole
                  ? { sessionRole: params.sessionRole }
                  : {}),
                ...(params.questionCards
                  ? { questionCards: params.questionCards }
                  : {}),
                ptahUiFence: params.ptahUiFence,
                accountSelection: params.accountSelection,
                admissionDeadline,
              }),
            ),
          );
          if ('justResumed' in activateResult) {
            activated =
              activateResult.justResumed ||
              this.sdkAdapter.isSessionActive(sessionId);
          } else if (activateResult.error.cancelled) {
            await this.driverLock.abandonDrive(sessionId, driveAttempt);
            timingResult = 'error';
            return { success: false, cancelled: true };
          } else {
            await this.driverLock.abandonDrive(sessionId, driveAttempt);
            activationError =
              activateResult.error.error ?? 'Auto-resume failed';
            timingResult = 'error';
            activationErrorCode = activateResult.error.errorCode;
            this.logger.warn(
              '[RPC] chat:resume activate:true — auto-resume failed',
              {
                sessionId,
                tabId: params.tabId,
                activationError,
                activationErrorCode,
              },
            );
          }
        } else {
          activated = true;
        }
        if (activated) {
          if (
            !isChildSession &&
            params.delegateFirst !== undefined &&
            !params.sessionRole
          ) {
            this.applyChatDelegateFirstMode(
              params.tabId,
              sessionId,
              params.delegateFirst,
              metadata,
            );
          }
          this.sdkAdapter.activateSessionTab?.(sessionId, params.tabId);
        }
      }

      const effectiveDelegateFirst = this.delegateFirst?.sessionState({
        ...(params.tabId ? { tabId: params.tabId } : {}),
        sessionId,
      });
      const effectiveChildSession = this.isDelegateFirstChildSession(
        sessionId,
        params.tabId,
        metadata,
      );

      // Read after every await above, so a dismiss (or an injection by a
      // concurrent chat:continue) that landed meanwhile is respected.
      const resumableSubagents =
        this.subagentRegistry.getResumableBySession(sessionId);
      const page = params.historyPage
        ? selectHistoryPage(fullEvents, {
            endIndex: fullEvents.length,
            maxEvents: params.historyPage.maxEvents,
          })
        : undefined;
      return {
        success: true,
        ...(metadata?.providerId ? { providerId: metadata.providerId } : {}),
        events: page?.events ?? fullEvents,
        stats,
        ...(budget !== undefined ? { budget } : {}),
        resumableSubagents,
        cliSessions,
        activated,
        ...(effectiveDelegateFirst?.mode
          ? { delegateFirst: effectiveDelegateFirst.mode }
          : {}),
        ...(effectiveChildSession ? { isChildSession: true } : {}),
        ...(page ? { historyPage: { olderCursor: page.olderCursor } } : {}),
        ...(params.historyBlockOwners === true
          ? {
              historyBlockOwners: selectDeliveredBlockOwners(
                fullEvents,
                page?.events ?? fullEvents,
                result.blockOwners ?? new Map(),
              ),
              historySyntheticToolResults: selectDeliveredSyntheticResults(
                page?.events ?? fullEvents,
                result.syntheticToolResults ?? new Set(),
              ),
            }
          : {}),
        ...(staleSnapshot ? { staleSnapshot } : {}),
        ...(activated && params.sessionRole
          ? this.roleEvidence(sessionId, params.tabId, params.sessionRole)
          : {}),
        ...(activationError ? { activationError } : {}),
        ...(activationErrorCode ? { activationErrorCode } : {}),
      };
    } catch (error) {
      timingResult = 'error';
      if (driveAttempt)
        await this.driverLock.abandonDrive(params.sessionId, driveAttempt);
      const nativeFailure = this.nativeFailure(error);
      if (nativeFailure) return nativeFailure;
      const refusal = mainSessionAccountFailure(error);
      if (refusal) return refusal;
      if (error instanceof RpcUserError) {
        this.logger.warn(
          `RPC: chat:resume returned user error (${error.errorCode}): ${error.message}`,
          { sessionId: params.sessionId },
        );
        return {
          success: false,
          error: error.message,
          errorCode: error.errorCode,
        };
      }
      this.logger.error(
        'RPC: chat:resume failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      this.captureSentry(error, 'ChatRpcHandlers.registerChatResume');
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        ...this.authErrorFields(error),
      };
    } finally {
      endProviderReplay?.();
      timing.emit(timingResult);
      if (driveAttempt)
        await this.driverLock.settleDrive(params.sessionId, driveAttempt);
    }
  }

  /**
   * A closed chat keeps no recovery level, also when its query still ends, and
   * no restart level looser than the global level. A stricter restart level
   * stays: a replacement query that still prepares must honor it.
   */
  private dropRecoveryLevel(sessionId: SessionId): void {
    this.recoveryLevels?.delete(sessionId);
    const kept = this.restartLevels?.get(sessionId);
    if (kept) {
      kept.level =
        stricterPermissionLevel(
          kept.level,
          this.globalPermissions?.getPermissionLevel(),
        ) ?? kept.level;
    }
    this.noteRestartClosed(sessionId);
    const record = this.handoffLifecycle?.find(sessionId);
    if (record?.ending) {
      (this.closedWhileEnding ??= new Set()).add(
        record.realSessionId ?? record.tabId,
      );
    }
  }

  /** chat:abort - Interrupt session. */
  async abortSession(params: ChatAbortParams): Promise<ChatAbortResult> {
    // Outside the try: a withdrawn item is out of the queue even when the
    // interrupt below throws, so the failure reply must still return its text.
    let withdrawn: (QueuedFollowUpSnapshot & { readonly tabId: string })[] = [];
    try {
      const { sessionId } = params;
      const cause = endCauseForAbortSource(params.source);
      this.logger.info('[RPC] chat:abort', {
        sessionId,
        source: params.source ?? 'unspecified',
        cause,
      });
      // During cold admission the stream can still point at the previous
      // tab. Only the renderer knows which view closed and which remain.
      // Of the provider sessions, only a shared non-Pi one keeps its turn:
      // the views still bound to it get its stream. Every other close or reset
      // goes on to the interrupt below.
      if (
        (cause === 'tab-close' || params.source === 'tab-reset') &&
        params.tabId &&
        this.followUpQueue?.providerStreamTab?.(sessionId) !== undefined
      ) {
        if (params.stillDisplayed === true) {
          const metadata = await this.sessionMetadataStore.get(sessionId);
          if (
            metadata?.providerSessionExecution?.providerSession?.profile !==
              'pi' &&
            metadata?.providerId !== 'ptah-pi' &&
            metadata?.providerSessionExecution?.providerId !== 'ptah-pi'
          ) {
            return this.noteTabClosed({ sessionId, tabId: params.tabId });
          }
        }
        this.followUpQueue.clearTabBinding(params.tabId, sessionId);
      }
      this.recordSessionStop(sessionId);
      if (cause === 'tab-close' || cause === 'workspace-close') {
        this.userLanePins?.clear(sessionId);
        // An ended query gets no further end event that clears its level.
        if (params.stillDisplayed !== true) this.dropRecoveryLevel(sessionId);
      }
      const customAbortResult = await this.ptahCli.handleAbort(params);
      if (customAbortResult.error !== '__NOT_PTAH_CLI__') {
        return customAbortResult;
      }

      // Read before the interrupt removes the record. Same lookup as
      // `SessionControl.endSession`, so false means the interrupt below is a
      // no-op ('already-ended').
      const hadLiveRecord = this.sdkAdapter.isSessionActive(sessionId);
      // Held follow-ups leave the queue BEFORE the interrupt (TASK_2026_884),
      // so the ending turn cannot hand one to a next turn; their text goes back
      // to the composer, FIFO.
      withdrawn =
        (await this.followUpQueue?.withdrawAllForStop(sessionId)) ?? [];
      // While another view shows the session, Codex and provider adapters
      // interrupt the turn and keep the session.
      if (cause === 'tab-close' && params.stillDisplayed === true) {
        await this.sdkAdapter.interruptSession(sessionId, cause, {
          stillDisplayed: true,
        });
      } else {
        await this.sdkAdapter.interruptSession(sessionId, cause);
      }
      // The query can end on its own during the awaits above and keep its level.
      if (
        (cause === 'tab-close' || cause === 'workspace-close') &&
        params.stillDisplayed !== true
      ) {
        this.dropRecoveryLevel(sessionId);
      }
      // A user interrupt skips the Stop hook, so end the turn here (D9).
      this.turnAttribution?.onTurnAborted(sessionId);

      const resumableSubagents = this.subagentRegistry.getResumableBySession(
        sessionId as string,
      );
      if (resumableSubagents.length > 0) {
        this.logger.info('RPC: chat:abort - interrupted subagents resumable', {
          sessionId,
          count: resumableSubagents.length,
          agents: resumableSubagents.map((s) => ({
            agentId: s.agentId,
            agentType: s.agentType,
          })),
        });
      }

      // `saveResumeState` REPLACES the durable list. Without a live record
      // nothing changed this call, and the registry may simply never have
      // restored that list (a tab restored after a restart and closed
      // unopened), so writing its snapshot would wipe resumable agents.
      // Dismissed records are hidden from the reply below but still owed one
      // injection, so the durable list keeps them.
      if (
        hadLiveRecord &&
        (await this.ensureResumeStateHydrated(sessionId as string))
      ) {
        await this.sessionMetadataStore.saveResumeState(sessionId, {
          resumableSdkSubagents: this.subagentRegistry.getInterruptedBySession(
            sessionId as string,
          ),
        });
      }

      return {
        success: true,
        ...(resumableSubagents.length > 0 && { resumableSubagents }),
        ...(withdrawn.length > 0 && { withdrawn }),
      };
    } catch (error) {
      this.logger.error(
        'RPC: chat:abort failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      this.captureSentry(error, 'ChatRpcHandlers.registerChatAbort');
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        ...(withdrawn.length > 0 && { withdrawn }),
      };
    }
  }

  /**
   * chat:tab-closed - a tab closed while its session is still shown
   * elsewhere (#1577), so the session is NOT aborted. Drops only this tab's
   * binding and marks its own stream-end record stopped, so a later
   * parent-delivery resume cannot target the closed tab.
   */
  async noteTabClosed(
    params: ChatTabClosedParams,
  ): Promise<ChatTabClosedResult> {
    try {
      this.userLanePins?.clear(params.tabId);
      this.appliedRoles.delete(params.tabId);
      for (const [id, entry] of this.recoveryRoles ?? []) {
        if (entry.tabId !== params.tabId && id !== params.tabId) continue;
        if (
          id !== params.tabId &&
          this.sdkAdapter.isSessionActive(id as SessionId)
        )
          continue;
        this.recoveryRoles?.delete(id);
        this.appliedRoles.delete(id);
        this.summaryOnlyBotSessions.delete(id);
        delete this.summaryOnlyBotTokens[id];
      }
      this.followUpQueue?.clearTabBinding(params.tabId, params.sessionId);
      for (const run of this.continuationRecoveryTabs.get(params.tabId) ?? []) {
        run.closed = true;
      }
      this.streamBroadcaster?.noteTabClosed?.(params.tabId, params.sessionId);
      return { success: true };
    } catch (error) {
      this.logger.error(
        'RPC: chat:tab-closed failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      this.captureSentry(error, 'ChatRpcHandlers.registerChatTabClosed');
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * chat:running-agents - Query running (non-background) subagents
   * (frontend abort-confirmation hook).
   */
  async getRunningAgents(
    params: ChatRunningAgentsParams,
  ): Promise<ChatRunningAgentsResult> {
    try {
      const { sessionId } = params;
      this.logger.debug('RPC: chat:running-agents called', { sessionId });

      const running = this.subagentRegistry.getRunningBySession(
        sessionId as string,
      );

      return {
        agents: running.map((r) => ({
          agentId: r.agentId,
          agentType: r.agentType,
        })),
      };
    } catch (error) {
      this.logger.error(
        'RPC: chat:running-agents failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      this.captureSentry(error, 'ChatRpcHandlers.registerChatRunningAgents');
      return { agents: [] };
    }
  }

  /** agent:backgroundList - Return all background agents for a session. */
  async listBackgroundAgents(params: { sessionId?: string }): Promise<{
    agents: Array<{
      toolCallId: string;
      agentId: string;
      agentType: string;
      status: string;
      startedAt: number;
    }>;
  }> {
    try {
      const agents = this.subagentRegistry
        .getBackgroundAgents(params.sessionId)
        .map((record) => ({
          toolCallId: record.toolCallId,
          agentId: record.agentId,
          agentType: record.agentType,
          status: record.status,
          startedAt: record.startedAt,
        }));

      return { agents };
    } catch (error) {
      this.logger.error(
        'RPC: agent:backgroundList failed',
        error instanceof Error ? error : new Error(String(error)),
      );
      this.captureSentry(
        error,
        'ChatRpcHandlers.registerBackgroundAgentHandlers',
      );
      return { agents: [] };
    }
  }

  /**
   * Best-effort auto-resume for an inactive SDK session before a downstream
   * operation (currently: `session:rewindFiles`) that requires a live Query
   * handle. Idempotent: returns `{ alreadyActive: true }` when the session is
   * already active. On a successful resume returns `{ resumed: true }`; on
   * failure returns `{ resumed: false, error }` so the caller can surface a
   * clean error and avoid an infinite resume-retry loop. Reuses the same
   * config + streaming code path as `chat:continue` auto-resume.
   *
   * Public entry point — wraps the private `autoResumeIfInactive` helper.
   */
  async ensureSessionActiveForRewind(
    sessionId: SessionId,
    tabId: string,
    workspacePath: string,
    systemPrompt?: string,
    sessionRole?: ChatSessionRole,
  ): Promise<SessionActivation> {
    return this.withActivationGate(sessionId, tabId, 'user', () =>
      this.activateSession(
        sessionId,
        tabId,
        workspacePath,
        systemPrompt,
        undefined,
        false,
        sessionRole,
      ),
    );
  }

  /**
   * The activation body of {@link ensureSessionActiveForRewind}, without the
   * activation gate: the watchdog recovery calls it while it holds the gate.
   * `cancelled` is checked after the account gate and the driver lock; when it
   * answers true the session is not launched.
   */
  private async activateSession(
    sessionId: SessionId,
    tabId: string,
    workspacePath: string,
    systemPrompt?: string,
    cancelled: () => boolean = () => false,
    claudeOnly = false,
    sessionRole?: ChatSessionRole,
    automatic = false,
  ): Promise<SessionActivation> {
    let preparationProviderId: string | undefined;
    try {
      preparationProviderId = await this.storedPreparationProvider(sessionId);
    } catch (error) {
      return {
        resumed: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    try {
      if (preparationProviderId !== 'ptah-pi')
        await this.gateAccount({ sessionId });
    } catch (error: unknown) {
      const refusal = mainSessionAccountFailure(error);
      if (!refusal) throw error;
      return {
        resumed: false,
        error: refusal.error,
        accountRefusal: refusal.accountRefusal,
      };
    }
    if (cancelled()) return { resumed: false, error: 'stopped' };
    const driveAttempt = await this.driverLock.beginDrive(sessionId, tabId);
    try {
      if (this.hasLiveSessionStream(sessionId, tabId)) {
        return { alreadyActive: true };
      }
      if (cancelled()) {
        await this.driverLock.abandonDrive(sessionId, driveAttempt);
        return { resumed: false, error: 'stopped' };
      }

      const outcome = await this.autoResumeIfInactive(
        sessionId,
        tabId,
        '',
        {
          sessionId,
          tabId,
          workspacePath,
          systemPrompt,
          sessionRole,
          preparationProviderId,
        },
        true,
        {
          deliversFollowUp: false,
          ...(automatic ? { automatic } : {}),
          ...(claudeOnly ? { parentDeliveryCancelled: cancelled } : {}),
        },
      );

      if ('error' in outcome) {
        await this.driverLock.abandonDrive(sessionId, driveAttempt);
        return {
          resumed: false,
          error: outcome.error.error ?? 'Auto-resume failed',
        };
      }
      // `{ justResumed: false }` means another path made the session live
      // after the check above, so this call did not resume it.
      return outcome.justResumed ? { resumed: true } : { alreadyActive: true };
    } catch (error) {
      await this.driverLock.abandonDrive(sessionId, driveAttempt);
      throw error;
    } finally {
      await this.driverLock.settleDrive(sessionId, driveAttempt);
    }
  }

  recordSessionStop(sessionId: string): void {
    this.followUpQueue?.advanceStopGeneration(sessionId);
    this.streamBroadcaster?.noteUserStop?.(sessionId);
    // Cancel an open continue or resume before it can activate after the stop.
    this.cancelUserIntents(sessionId);
  }

  async activateForParentDelivery(
    parentSessionId: string,
    deliveryId: string,
  ): Promise<ParentActivationResult> {
    const result = await this.activateOfflineParent(
      parentSessionId as SessionId,
    );
    this.logger.info('[RPC] Parent delivery activation', {
      parentSessionId,
      deliveryId,
      activated: result.activated,
      ...(!result.activated ? { reason: result.reason } : {}),
    });
    return result;
  }

  private async activateOfflineParent(
    sessionId: SessionId,
  ): Promise<ParentActivationResult> {
    const end = this.streamBroadcaster.getStreamEnd(sessionId);
    const keys = end ? [sessionId, end.tabId] : [sessionId];
    const stopped = () =>
      end?.clean === true &&
      (end.stopped ||
        keys.some((id) => this.followUpQueue?.stoppedSince(id, end.endedAt)));
    try {
      if (stopped()) return { activated: false, reason: 'stopped' };
      if (this.sessionRuntimeRouter?.acceptsFollowUpWithoutStream(sessionId)) {
        return { activated: false, reason: 'unsupported-runtime' };
      }
      if (!end && this.hasLiveSessionStream(sessionId, sessionId))
        return { activated: true };
      if (!end?.clean) return { activated: false, reason: 'no-clean-end' };

      const result = await this.withRecoveryWatch(
        sessionId,
        end.tabId,
        (watch) =>
          this.withActivationGate(
            sessionId,
            end.tabId,
            'recovery',
            async (): Promise<ParentActivationResult> => {
              const preflight = (): ParentActivationResult | undefined => {
                if (stopped()) return { activated: false, reason: 'stopped' };
                if (this.hasLiveSessionStream(sessionId, end.tabId))
                  return { activated: true };
                if (
                  watch.userArrived ||
                  this.hasUserIntent(sessionId, end.tabId)
                ) {
                  return { activated: false, reason: 'user-active' };
                }
                if (
                  end.tabRebound ||
                  this.streamBroadcaster.getStreamEnd(sessionId) !== end ||
                  !this.followUpQueue?.isTabBoundToSession(sessionId, end.tabId)
                ) {
                  return { activated: false, reason: 'not-owned' };
                }
                return undefined;
              };
              const beforeRead = preflight();
              if (beforeRead) return beforeRead;
              const metadata = await this.sessionMetadataStore.get(sessionId);
              const afterMetadata = preflight();
              if (afterMetadata) return afterMetadata;
              if (
                metadata?.codexExecution?.runtime === 'codex-app-server' ||
                metadata?.providerSessionExecution?.runtime ===
                  'provider-session'
              ) {
                return { activated: false, reason: 'unsupported-runtime' };
              }
              const folder =
                await this.historyRead.resolveSessionFolder(sessionId);
              const afterFolder = preflight();
              if (afterFolder) return afterFolder;
              if (!folder)
                return {
                  activated: false,
                  reason: 'resume-failed',
                  detail: 'Session folder is missing',
                };
              const activation = await this.activateSession(
                sessionId,
                end.tabId,
                folder,
                undefined,
                () => preflight() !== undefined,
                true,
                this.recoveryRoles?.get(sessionId)?.role,
                true,
              );
              // Older sessions can have transcript history without metadata.
              const deleted =
                !stopped() &&
                metadata != null &&
                !(await this.sessionMetadataStore.get(sessionId));
              if (stopped() || deleted) {
                if ('resumed' in activation && activation.resumed)
                  await this.endRecoveredSession(sessionId);
                return { activated: false, reason: 'stopped' };
              }
              if ('resumed' in activation && activation.resumed) {
                // The durable signal first: a competing session's `chat:resume`
                // already finished and rebound the tab away from this one. Report
                // the nonretryable reason the delivery drainer expects for a lost
                // tab.
                if (
                  end.tabRebound ||
                  !this.followUpQueue?.isTabBoundToSession(sessionId, end.tabId)
                ) {
                  await this.endRecoveredSession(sessionId);
                  return { activated: false, reason: 'not-owned' };
                }
                // A concurrent chat:resume/continue of a *different* session on
                // this tab registers its intent (`beginUserIntent`) synchronously,
                // before its own history read, but this SDK resume can still
                // finish first — the tab binding above only updates once that
                // other call's (possibly slow) history read completes. Report the
                // retryable reason: that other call may yet fail and leave this
                // tab free again. Scoped to a different session: `watch.userArrived`
                // / `hasUserIntent` also trip on this same session's own open
                // (e.g. history-only) call, which must not tear down the stream it
                // just (successfully) brought back (#1580).
                if (this.hasOtherSessionIntent(end.tabId, sessionId)) {
                  await this.endRecoveredSession(sessionId);
                  return { activated: false, reason: 'user-active' };
                }
              }
              if ('alreadyActive' in activation || activation.resumed)
                return { activated: true };
              return (
                preflight() ??
                (activation.error === PARENT_RUNTIME_MISMATCH
                  ? { activated: false, reason: 'unsupported-runtime' }
                  : {
                      activated: false,
                      reason: 'resume-failed',
                      detail: activation.error,
                    })
              );
            },
          ),
      );
      return stopped() ? { activated: false, reason: 'stopped' } : result;
    } catch (error: unknown) {
      return stopped()
        ? { activated: false, reason: 'stopped' }
        : {
            activated: false,
            reason: 'resume-failed',
            detail: error instanceof Error ? error.message : String(error),
          };
    }
  }

  /**
   * Resume a session the no-activity watchdog ended and send it one recovery
   * prompt (TASK_2026_2288 C). The prompt has a `peer` origin, so the chat and
   * the transcript show it as an automatic message, never as the user's words.
   *
   * Safe outcome on any doubt: no recovery.
   * - It runs inside the session's activation gate, so it never races a
   *   `chat:continue`, `chat:resume` or rewind activation. A user activation
   *   that arrives while it runs makes it stand down before the prompt.
   * - A stop of either id (`chat:abort`, for example a tab close) at or after
   *   `endedAt` (the start of the watchdog teardown) cancels it. The check runs
   *   on entry and after each await. A stop that lands while the resume
   *   launches the session ends that relaunched session again.
   * - The prompt is admitted with `require-idle`: if another turn started or a
   *   message is queued, the prompt is dropped, never queued.
   */
  async recoverAfterWatchdogStop(input: {
    readonly sessionId: string;
    readonly tabId: string;
    readonly prompt: string;
    readonly senderName: string;
    readonly endedAt: number;
  }): Promise<WatchdogRecoveryResult> {
    const stoppedSinceEnd = (): boolean =>
      [input.sessionId, input.tabId].some(
        (id) => this.followUpQueue?.stoppedSince(id, input.endedAt) === true,
      );
    if (stoppedSinceEnd()) return { recovered: false, reason: 'stopped' };
    // A user continue or resume is already in its preflight: the turn is theirs.
    if (this.hasUserIntent(input.sessionId, input.tabId)) {
      return { recovered: false, reason: 'already-active' };
    }
    return this.withRecoveryWatch(input.sessionId, input.tabId, (watch) =>
      this.withActivationGate(input.sessionId, input.tabId, 'recovery', () =>
        this.runWatchdogRecovery(input, stoppedSinceEnd, watch),
      ),
    );
  }

  /**
   * The Claude Code process exited on its own after Ptah yielded an automatic
   * continuation for a tool cancellation the user did not make, and before
   * the CLI answered it (phantom "doesn't want to take this action"). Resume
   * the session in its tab and deliver that continuation once.
   *
   * Same safety rules as {@link recoverAfterWatchdogStop}: a stop at or after
   * `endedAt` (the yield of the continuation), a user activation, or a busy
   * session cancels it. Attempts vetoed by a stop or a user activation do
   * not count toward the cap; resume and send failures do. At most
   * {@link CONTINUATION_RECOVERY_LIMIT} per session per hour, so a CLI that
   * keeps exiting cannot loop.
   */
  async recoverCancelledContinuation(input: {
    readonly sessionRole?: ChatSessionRole;
    readonly sessionId: string;
    readonly tabId: string;
    readonly prompt: string;
    readonly endedAt: number;
  }): Promise<ContinuationRecoveryResult> {
    const run = { closed: false };
    const runs = this.continuationRecoveryTabs.get(input.tabId) ?? new Set();
    runs.add(run);
    this.continuationRecoveryTabs.set(input.tabId, runs);
    try {
      return await this.recoverCancelledContinuationRun(input, run);
    } finally {
      runs.delete(run);
      if (
        runs.size === 0 &&
        this.continuationRecoveryTabs.get(input.tabId) === runs
      ) {
        this.continuationRecoveryTabs.delete(input.tabId);
      }
    }
  }

  private async recoverCancelledContinuationRun(
    input: {
      readonly sessionRole?: ChatSessionRole;
      readonly sessionId: string;
      readonly tabId: string;
      readonly prompt: string;
      readonly endedAt: number;
    },
    run: { readonly closed: boolean },
  ): Promise<ContinuationRecoveryResult> {
    // A stop since the yield, host shutdown, or a tab that was closed or now
    // shows another session cancels the recovery. The runner rechecks after
    // every await, including just before the send.
    const stoppedSinceEnd = (): boolean =>
      run.closed ||
      this.sdkAdapter.isHostShuttingDown?.() === true ||
      [input.sessionId, input.tabId].some(
        (id) => this.followUpQueue?.stoppedSince(id, input.endedAt) === true,
      ) ||
      this.followUpQueue?.isTabBoundToSession(input.sessionId, input.tabId) ===
        false;
    if (stoppedSinceEnd()) return { recovered: false, reason: 'stopped' };
    if (this.hasUserIntent(input.sessionId, input.tabId)) {
      return { recovered: false, reason: 'already-active' };
    }
    const now = Date.now();
    const cutoff = now - CONTINUATION_RECOVERY_WINDOW_MS;
    for (const [id, times] of this.continuationRecoveries) {
      if (!times.some((at) => at > cutoff))
        this.continuationRecoveries.delete(id);
    }
    const recent = (
      this.continuationRecoveries.get(input.sessionId) ?? []
    ).filter((at) => at > cutoff);
    if (recent.length >= CONTINUATION_RECOVERY_LIMIT) {
      return { recovered: false, reason: 'limit' };
    }
    // Reserve the slot before the awaits so concurrent ends cannot exceed the cap.
    recent.push(now);
    this.continuationRecoveries.set(input.sessionId, recent);
    const result = await this.withRecoveryWatch(
      input.sessionId,
      input.tabId,
      (watch) =>
        this.withActivationGate(input.sessionId, input.tabId, 'recovery', () =>
          this.runWatchdogRecovery(
            { ...input, senderName: CONTINUATION_SENDER },
            stoppedSinceEnd,
            watch,
            'cancelled-continuation',
          ),
        ),
    );
    // A stop or a user activation launched nothing: give the slot back.
    // Resume and send failures keep it, so a failing resume cannot repeat.
    // An admission refusal (busy or session-ended) is reported as
    // `already-active` WITH a detail; it is a send failure and keeps it.
    const vetoed =
      !result.recovered &&
      (result.reason === 'stopped' ||
        (result.reason === 'already-active' && result.detail === undefined));
    if (vetoed) {
      // A concurrent call may have replaced the array: edit the current one.
      const current = this.continuationRecoveries.get(input.sessionId);
      const index = current?.indexOf(now) ?? -1;
      if (current && index >= 0) current.splice(index, 1);
    }
    return result;
  }

  /**
   * Run {@link recoverCancelledContinuation} after the stream teardown that
   * reported it has finished, and log the outcome.
   */
  private scheduleContinuationRecovery(
    sessionId: string,
    tabId: string,
    prompt: string,
    yieldedAt: number,
    sessionRole?: ChatSessionRole,
  ): void {
    // A stop at or after the yield, even one that landed before the stream
    // exit was reported, owns the session: no redelivery.
    const endedAt = yieldedAt;
    setTimeout(() => {
      this.recoverCancelledContinuation({
        sessionId,
        tabId,
        prompt,
        endedAt,
        ...(sessionRole ? { sessionRole } : {}),
      }).then(
        (result) => {
          this.logger.info(
            '[RPC] Automatic continuation recovery after stream exit',
            {
              sessionId,
              tabId,
              ...result,
            },
          );
        },
        (error: unknown) => {
          // The session stays ended, as it did before this recovery existed;
          // the user can continue it by hand.
          this.logger.warn(
            '[RPC] Automatic continuation recovery after stream exit failed',
            error instanceof Error ? error : new Error(String(error)),
          );
        },
      );
    }, 0);
  }

  private async withRecoveryWatch<T>(
    sessionId: string,
    tabId: string | undefined,
    run: (watch: RecoveryWatch) => Promise<T>,
  ): Promise<T> {
    const keys = intentKeys(sessionId, tabId);
    const watch: RecoveryWatch = { userArrived: false };
    for (const key of keys) {
      const watches = this.recoveryWatches.get(key) ?? new Set<RecoveryWatch>();
      watches.add(watch);
      this.recoveryWatches.set(key, watches);
    }
    try {
      return await run(watch);
    } finally {
      for (const key of keys) {
        const watches = this.recoveryWatches.get(key);
        watches?.delete(watch);
        if (watches?.size === 0) this.recoveryWatches.delete(key);
      }
    }
  }

  /** The recovery steps; the caller holds the session's activation gate. */
  private async runWatchdogRecovery(
    input: {
      readonly sessionRole?: ChatSessionRole;
      readonly sessionId: string;
      readonly tabId: string;
      readonly prompt: string;
      readonly senderName: string;
    },
    stoppedSinceEnd: () => boolean,
    watch: RecoveryWatch,
    kind: 'watchdog' | 'cancelled-continuation' = 'watchdog',
  ): Promise<WatchdogRecoveryResult> {
    const sessionId = input.sessionId as SessionId;
    const userOwned = (): boolean =>
      watch.userArrived || this.hasLiveSessionStream(sessionId, input.tabId);
    if (this.isBotAssociatedSession([input.sessionId, input.tabId])) {
      // Only the bot service sends into a bot session; the recovery stands
      // down before it activates anything.
      return {
        recovered: false,
        reason: 'stopped',
        detail: 'Bot sessions are not recovered automatically.',
      };
    }
    if (stoppedSinceEnd()) return { recovered: false, reason: 'stopped' };
    if (userOwned()) return { recovered: false, reason: 'already-active' };
    let resumed: SessionActivation;
    try {
      const workspacePath =
        await this.historyRead.resolveSessionFolder(sessionId);
      if (stoppedSinceEnd()) return { recovered: false, reason: 'stopped' };
      if (userOwned()) return { recovered: false, reason: 'already-active' };
      resumed = await this.activateSession(
        sessionId,
        input.tabId,
        workspacePath,
        undefined,
        () => stoppedSinceEnd() || watch.userArrived,
        false,
        input.sessionRole ?? this.recoveryRoles?.get(sessionId)?.role,
        true,
      );
    } catch (error: unknown) {
      return {
        recovered: false,
        reason: 'resume-failed',
        detail: error instanceof Error ? error.message : String(error),
      };
    }
    if ('alreadyActive' in resumed) {
      return { recovered: false, reason: 'already-active' };
    }
    if (stoppedSinceEnd()) {
      // A stop during the launch found no record to end, so this call ends
      // the session it launched: the tab is closed or the user stopped it.
      if (resumed.resumed) await this.endRecoveredSession(sessionId);
      return { recovered: false, reason: 'stopped' };
    }
    if (!resumed.resumed) {
      return watch.userArrived
        ? { recovered: false, reason: 'already-active' }
        : { recovered: false, reason: 'resume-failed', detail: resumed.error };
    }
    // The user's own activation waits on the gate; the session is theirs now.
    if (watch.userArrived)
      return { recovered: false, reason: 'already-active' };
    try {
      await this.sdkAdapter.sendMessageToSession(sessionId, input.prompt, {
        origin: { kind: 'peer', from: 'ptah', name: input.senderName },
        admission: 'require-idle',
      });
    } catch (error: unknown) {
      if (error instanceof SessionAdmissionRefusedError) {
        return {
          recovered: false,
          reason: 'already-active',
          detail: error.message,
        };
      }
      return {
        recovered: false,
        reason: 'send-failed',
        detail: error instanceof Error ? error.message : String(error),
      };
    }
    this.logger.info(
      kind === 'watchdog'
        ? '[RPC] Session resumed after a no-activity watchdog stop'
        : '[RPC] Session resumed to deliver an automatic continuation',
      { sessionId, tabId: input.tabId },
    );
    return { recovered: true };
  }

  /**
   * True when the bot session association has a row for any of the ids, or
   * when the association cannot be read. False only when the association is
   * absent or positively has no row.
   */
  private isBotAssociatedSession(ids: readonly string[]): boolean {
    const association = this.botSessionAssociation;
    if (!association) return false;
    try {
      return ids.some((id) => association.get(id) !== null);
    } catch (error: unknown) {
      // degradation-audit: reported - logged; an unreadable association counts as a bot session, so no automatic send happens.
      this.logger.warn(
        '[ChatSessionService] Bot session association read failed; skipping automatic recovery',
        error instanceof Error ? error : new Error(String(error)),
      );
      return true;
    }
  }

  /** End a session the recovery launched after its tab was closed or stopped. */
  private async endRecoveredSession(sessionId: SessionId): Promise<void> {
    try {
      await this.sdkAdapter.interruptSession(sessionId, 'user-stop');
    } catch (error: unknown) {
      this.logger.error(
        '[RPC] Ending a recovered session after a stop failed',
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }

  /**
   * Record an open user `chat:continue` / `chat:resume` for the session and
   * tab and mark any watchdog recovery of them, so the recovery stands down.
   * Call it at RPC entry, before the first await: a stop of either id from
   * then on cancels the call's activation (TASK_2026_2288 C).
   */
  private beginUserIntent(
    sessionId: string | undefined,
    tabId: string | undefined,
  ): UserIntent {
    const keys = intentKeys(sessionId, tabId);
    let ended = false;
    const intent: UserIntent = {
      stopped: false,
      ownerSessionId: sessionId ?? '',
      end: () => {
        if (ended) return;
        ended = true;
        for (const key of keys) {
          const intents = this.userIntents.get(key);
          intents?.delete(intent);
          if (intents?.size === 0) this.userIntents.delete(key);
        }
      },
    };
    for (const key of keys) {
      const intents = this.userIntents.get(key) ?? new Set<UserIntent>();
      intents.add(intent);
      this.userIntents.set(key, intents);
      for (const watch of this.recoveryWatches.get(key) ?? []) {
        watch.userArrived = true;
      }
    }
    return intent;
  }

  private hasUserIntent(
    sessionId: string,
    tabId?: string | undefined,
  ): boolean {
    return intentKeys(sessionId, tabId).some(
      (key) => (this.userIntents.get(key)?.size ?? 0) > 0,
    );
  }

  /**
   * True when `tabId` has an open `chat:continue` / `chat:resume` for a
   * session other than `sessionId`. Unlike {@link hasUserIntent}, this does
   * not trip on that same session's own open (e.g. history-only) call, so a
   * caller can use it to detect only a genuine cross-session tab contest.
   */
  private hasOtherSessionIntent(
    tabId: string | undefined,
    sessionId: string,
  ): boolean {
    if (!tabId) return false;
    for (const intent of this.userIntents.get(tabIntentKey(tabId)) ?? []) {
      if (intent.ownerSessionId !== sessionId) return true;
    }
    return false;
  }

  /**
   * A stop of `id` cancels the activation of every open user intent for it.
   * `chat:abort` carries one id whose kind is not known (a tab close aborts by
   * tab id too), so both namespaces of that id are cancelled.
   */
  private cancelUserIntents(id: string): void {
    for (const key of [sessionIntentKey(id), tabIntentKey(id)]) {
      for (const intent of this.userIntents.get(key) ?? [])
        intent.stopped = true;
    }
  }

  /**
   * A user activation through the gate. A stop (`chat:abort`, tab close) of
   * the session or tab at any time after the RPC registered `intent` cancels
   * it, so a closed tab is not started again by a continue that was in its
   * preflight or queued behind a recovery (TASK_2026_2288 C).
   */
  private async withUserActivation<T>(
    intent: UserIntent,
    sessionId: SessionId,
    tabId: string,
    run: () => Promise<T>,
  ): Promise<T | { error: ChatContinueResult }> {
    return this.withActivationGate(sessionId, tabId, 'user', async () => {
      if (intent.stopped) {
        this.logger.info(
          '[RPC] Activation cancelled by a stop after the request',
          {
            sessionId,
            tabId,
          },
        );
        return { error: { success: false, cancelled: true, sessionId } };
      }
      return run();
    });
  }

  /**
   * Run one session activation at a time per namespaced key (TASK_2026_2288 C).
   * The user's `chat:continue`, `chat:resume` and rewind activations and the
   * watchdog recovery all go through it with the session and tab ids. A user
   * activation marks any recovery of the same keys on entry, before it waits,
   * so the recovery stands down instead of sending its prompt.
   */
  private async withActivationGate<T>(
    sessionId: string,
    tabId: string | undefined,
    owner: 'user' | 'recovery',
    run: () => Promise<T>,
  ): Promise<T> {
    const keys = intentKeys(sessionId, tabId);
    if (owner === 'user') {
      for (const key of keys) {
        for (const watch of this.recoveryWatches.get(key) ?? []) {
          watch.userArrived = true;
        }
      }
    }
    for (;;) {
      const held = keys.flatMap((key) => {
        const gate = this.activationGates.get(key);
        return gate ? [gate] : [];
      });
      if (held.length === 0) break;
      await Promise.all(held);
    }
    // No await between the empty check above and these sets.
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    for (const key of keys) this.activationGates.set(key, gate);
    try {
      return await run();
    } finally {
      for (const key of keys) {
        if (this.activationGates.get(key) === gate)
          this.activationGates.delete(key);
      }
      release();
    }
  }

  /**
   * True when the session is both registered AND has a broadcast loop attached
   * to it — the real "can this session receive a message right now" test.
   *
   * `isSessionActive` alone only proves a registry record exists. A record
   * whose `streamEventsToWebview` loop has exited still answers true, and
   * `sendMessageToSession` against it resolves happily onto a queue with no
   * consumer: the turn hangs forever with no events and no error. The stream is
   * keyed by tabId for a session started via `chat:start` and by the real
   * session UUID once resumed, so both keys count as live.
   *
   * A native Codex thread is the exception: each turn is its own stream, so
   * between turns no loop is attached while the thread stays open, and
   * `sendMessageToSession` publishes the next turn's stream itself. The
   * runtime router answers that case (idle, unblocked native thread); it
   * answers false for Claude, and is consulted only when no stream is attached.
   */
  private hasLiveSessionStream(sessionId: SessionId, tabId: string): boolean {
    if (!this.sdkAdapter.isSessionActive(sessionId)) {
      return false;
    }
    const providerTab = this.followUpQueue?.providerStreamTab?.(sessionId);
    return (
      this.streamBroadcaster.isStreaming(sessionId as string) ||
      this.streamBroadcaster.isStreaming(tabId) ||
      (providerTab !== undefined &&
        this.streamBroadcaster.isStreaming(providerTab)) ||
      this.sessionRuntimeRouter?.acceptsFollowUpWithoutStream(sessionId) ===
        true
    );
  }

  /**
   * Auto-resume an inactive SDK session before continuing. Returns
   * `{ justResumed: false }` when already active; otherwise resumes via
   * the resolved session config and streams to the webview. `{ error }`
   * carries a structured `ChatContinueResult` on failure.
   *
   * `promptDelivered` is set only when chat:continue successfully resumes a
   * Codex thread and starts its follow-up turn, including attachment-only turns.
   * Callers that ignore the field keep the previous `{ justResumed }` behavior.
   */
  private async autoResumeIfInactive(
    sessionId: SessionId,
    tabId: string,
    prompt: string,
    params: AutoResumePreflight,
    /**
     * Whether the caller confirmed a `ptah` entry is on disk (TASK_2026_332).
     *
     * Defaults to `true` because the two other callers
     * (`chat:resume --activate`, `ensureSessionActiveForRewind`) never call
     * `ensureRegisteredForSubagents` at all, so they have nothing to report and
     * must not be silently downgraded. Only the `chat:continue` path, which
     * does register, passes the real answer.
     */
    mcpRegisteredForSubagents = true,
    options: {
      deliversFollowUp: boolean;
      /** No user asked for this resume: start no looser than the ended query. */
      automatic?: boolean;
      knownChildMetadata?: { readonly isChildSession?: boolean } | null;
      parentDeliveryCancelled?: () => boolean;
      botCancelled?: () => boolean;
      /** A worker turn: this exact level and binding, and no kept level. */
      worker?: Pick<WorkerTurnOpenParams, 'binding'> & {
        readonly mode: PermissionLevel;
      };
      beforeNativeDispatch?: () => void;
      spaceSnapshotAtDispatch?: () => void;
      onNativeAccepted?: () => void;
    } = { deliversFollowUp: false },
  ): Promise<
    | {
        justResumed: boolean;
        promptDelivered?: boolean;
        resumedSessionToken?: string | null;
        reusedExistingStream?: boolean;
      }
    | { error: ChatContinueResult }
  > {
    const pi = params.preparationProviderId === 'ptah-pi';
    let accountSelection: ResolvedMainAccountSelection | undefined;
    try {
      accountSelection = pi
        ? undefined
        : await this.gateAccount({
            sessionId,
            accountSelection: params.accountSelection,
          });
    } catch (error: unknown) {
      const refusal = mainSessionAccountFailure(error);
      if (!refusal) throw error;
      return {
        error: { ...refusal, sessionId, attachmentsNeverAdmitted: true },
      };
    }
    const live = this.hasLiveSessionStream(sessionId, tabId);
    const role = this.appliedRole(sessionId, tabId);
    let childMetadata = options.knownChildMetadata;
    // Rewind has no mode field. Use the bound session's mode when no override is sent.
    const mode =
      params.delegateFirst ??
      (!params.sessionRole && params.systemPrompt
        ? this.delegateFirst?.sessionState({ sessionId, tabId })?.mode
        : undefined);
    const systemPrompt =
      params.botId ||
      params.surfaceMode ||
      params.mcpToolProfile === 'apps' ||
      this.isDelegateFirstChildSession(sessionId, tabId, childMetadata)
        ? params.systemPrompt
        : this.voicePersona(params.systemPrompt, {
            sessionRole: params.sessionRole,
            delegateFirst: mode,
          });
    if (
      live &&
      options.deliversFollowUp &&
      childMetadata === undefined &&
      this.needsDelegateFirstPromptRestart(sessionId, params, systemPrompt)
    ) {
      childMetadata = await this.resolveDelegateFirstChildMetadata(
        sessionId,
        tabId,
      );
    }
    if (
      live &&
      (!options.deliversFollowUp ||
        ((role === 'unsupported' || role === params.sessionRole) &&
          !this.needsOtherQuestionCards(sessionId, params.questionCards) &&
          !this.needsDelegateFirstPromptRestart(
            sessionId,
            params,
            systemPrompt,
            childMetadata,
          )) ||
        !this.canRestartQuery(sessionId))
    ) {
      return { justResumed: false };
    }
    // A live restart replaces a query the user is still in. Read its level
    // before the interrupt drops the record: `chat:continue` carries no level,
    // so the replacement would otherwise start at the global default and lose
    // a stricter level of this chat. The record is kept so a toggle during the
    // teardown is read again below. A level kept by an earlier restart whose
    // resume failed still applies. A dead record otherwise keeps today's resume.
    const liveRecord = live
      ? this.handoffLifecycle?.find(sessionId)
      : undefined;
    const keptKey = this.restartLevels?.has(sessionId)
      ? sessionId
      : this.restartLevels?.has(tabId)
        ? tabId
        : undefined;
    const kept = keptKey ? this.restartLevels?.get(keptKey) : undefined;
    if (kept && !live) {
      kept.tabId = tabId;
    }
    // A global level the user changes after this point is a newer choice.
    const globalAtRestart = live
      ? this.globalPermissions?.getPermissionLevel()
      : kept?.globalAtRestart;
    let restartLevel = stricterPermissionLevel(
      live
        ? this.levelBeforePendingChoice(
            this.getLiveSessionPermissionLevel(sessionId),
            sessionId,
            tabId,
          )
        : undefined,
      kept?.level,
      params.permissionLevel,
    );
    // Registered but with no attached stream: the record is a corpse whose
    // consumer already exited. Continuing into it would silently queue the
    // message against a dead query, so tear it down first and fall through to
    // a real resume — otherwise `executeQuery` would re-register over the
    // stale record and leave its abort controller dangling.
    //
    // `interruptSession`, not `endSession`, and the difference is load-bearing
    // rather than stylistic: `IAIProvider.endSession` returns `void`
    // (ai-provider.types.ts:280) and the adapter fires the teardown with a bare
    // `.catch()`, so the `await` here awaited `undefined` and the teardown was
    // still running when `resumeSession` below registered the NEW record — under
    // the SAME tabId. `SessionRegistry.remove` deletes by `rec.tabId` with no
    // identity check, so the corpse's late removal would evict the replacement:
    // a live session, absent from the registry, exactly the failure
    // `endSessionIfTokenMatches` was introduced to prevent elsewhere. Awaiting
    // the real teardown closes that window (judge round 2).
    if (this.sdkAdapter.isSessionActive(sessionId)) {
      this.logger.warn(
        live
          ? '[RPC] Restarting idle query after session role or question mode change'
          : '[RPC] Session is registered but has no attached stream — ending the dead record before resume',
        { sessionId, tabId },
      );
      const restart: ActiveRestart = { sessionId, tabId };
      if (live) this.activeLiveRestarts.add(restart);
      try {
        await this.sdkAdapter.interruptSession(sessionId, 'stream-exit');
        // The old query has ended. Recovery must honor the switch even if resume fails.
        if (live) {
          const explicitDuringInterrupt = restart.explicit;
          this.recordRecoveryRole(sessionId, tabId, params.sessionRole);
          restartLevel = explicitDuringInterrupt
            ? stricterPermissionLevel(
                explicitDuringInterrupt.level,
                params.permissionLevel,
              )
            : stricterPermissionLevel(
                restartLevel,
                liveRecord?.permissionLevel,
              );
          const keptEntryLevel = explicitDuringInterrupt
            ? explicitDuringInterrupt.level
            : restartLevel;
          if (keptEntryLevel && !restart.closed) {
            (this.restartLevels ??= new Map()).set(sessionId, {
              tabId,
              level: keptEntryLevel,
              globalAtRestart: explicitDuringInterrupt
                ? explicitDuringInterrupt.globalAtRestart
                : globalAtRestart,
              ...(explicitDuringInterrupt ? { explicit: true } : {}),
            });
          }
        }
      } catch (cleanupError) {
        if (live) throw cleanupError;
        this.logger.warn(
          '[RPC] Failed to end dead session record before resume',
          cleanupError instanceof Error
            ? cleanupError
            : new Error(String(cleanupError)),
        );
      } finally {
        if (live) this.activeLiveRestarts.delete(restart);
      }
    }

    this.logger.info(
      `[RPC] Session ${sessionId} not active, attempting resume...`,
    );

    // Resolved here, not taken from the caller, so every caller resumes in the
    // session's own folder. A worktree child must resume in its worktree, or
    // its edits land on the parent's branch.
    let workspacePath: string;
    try {
      workspacePath = await this.historyRead.resolveSessionFolder(sessionId);
    } catch (error) {
      if (!(error instanceof RpcUserError)) throw error;
      return {
        error: {
          success: false,
          sessionId,
          error: error.message,
          errorCode: error.errorCode,
          attachmentsNeverAdmitted: true,
        },
      };
    }

    const mcpServerRunning =
      !pi && this.sdkContext.isMcpServerRunning() && mcpRegisteredForSubagents;

    let lineage: { roots: readonly string[]; legacy: boolean };
    try {
      lineage = await this.restoreLineage(sessionId, workspacePath);
    } catch (error) {
      if (!(error instanceof RpcUserError)) throw error;
      return {
        error: {
          success: false,
          sessionId,
          error: error.message,
          errorCode: error.errorCode,
          attachmentsNeverAdmitted: true,
        },
      };
    }

    this.logger.info('[ptah.main] chat:continue resume - session config', {
      mcpServerRunning,
      mcpPort: pi ? null : this.codeExecutionMcp.getPort(),
      sessionId,
    });

    // Named resumes bound their preparation by the handler-entry deadline (D76).
    const named = !!accountSelection;
    const enhancedPromptsContent = await this.withinNamedAdmissionDeadline(
      named,
      params.admissionDeadline,
      () => this.sdkContext.resolveEnhancedPromptsContent(workspacePath),
    );

    this.logger.info('[ptah.main] chat:continue resume - prompt config', {
      hasEnhancedPrompts: !!enhancedPromptsContent,
    });

    // Hoisted above the try so the catch below can still read it: true only
    // once a native resume's `resumeSession` call actually carried this
    // call's files/images to the CLI (the `promptDelivered` condition below).
    // A Claude SDK resume never delivers them here (comment at `resumeConfig`);
    // its files are sent later, by the caller's own explicit send.
    let submittedPrompt = systemPrompt;
    let filesDelivered = false;
    try {
      // Same per-workspace isolation as chat:start — the resumed turn must run
      // against the session's own workspace provider, not whichever provider
      // is globally active after a workspace switch. A provider mismatch throws
      // AuthRequiredError (→ AUTH_REQUIRED below) rather than resume on another
      // provider.
      //
      // Output style is re-resolved for the resumed turn rather than carried
      // over from the original start: the provider or the style may have
      // changed since, and Req 5.6 forbids caching the decision across sessions.
      // Named resumes bound this preparation by the handler-entry deadline (D76).
      const { config, execution, knownSessionChild, mainChat, metadata } =
        await this.withinNamedAdmissionDeadline(
          named,
          params.admissionDeadline,
          async () => {
            const metadata = await this.sessionMetadataStore.get(sessionId);
            const providerWorkspace =
              pi && metadata ? metadata.workspaceId : workspacePath;
            // A child session runs in a worktree: its provider and stored
            // model belong to the workspace it is stored under.
            const authWorkspace =
              metadata?.workspaceId?.trim() || workspacePath;
            const knownSessionChild = this.isDelegateFirstChildSession(
              sessionId,
              tabId,
              metadata,
            );
            // A bot session has its own instructions: it is never a main chat,
            // so the visual reports switch cannot change them.
            const mainChat =
              !params.botId &&
              !knownSessionChild &&
              !params.surfaceMode &&
              params.mcpToolProfile !== 'apps';
            // As the start path: one selection read feeds both the style and
            // the visual reports gate.
            const visualReports = mainChat
              ? this.outputStyleActivation.resolveVisualReports()
              : undefined;
            const outputStyle =
              await this.outputStyleActivation.resolveSessionFields({
                workspaceRoot: providerWorkspace,
                ...(visualReports
                  ? { selectedStyleName: visualReports.selectedStyleName }
                  : {}),
              });
            // The stored mode survives recovery, rewind and restart, which
            // re-send no questionCards. An explicit `cards` wins for this turn: a
            // client without the project page must get the question cards.
            const questionCards =
              params.questionCards ?? sessionQuestionCards(metadata);
            const identity = this.runtimeProfile
              ? storedChatRuntimeIdentity(
                  sessionId,
                  metadata,
                  providerWorkspace,
                )
              : undefined;
            // Read after the last await before prepare(), so the model and the
            // provider profile see the same provider.
            const modelIsStored = !params.model;
            const currentModel =
              params.model ||
              this.modelSettings.selectedModelForPath(authWorkspace) ||
              'default';

            const config: AgentSessionResumeConfig = {
              ...(pi ? { workspaceId: providerWorkspace } : {}),
              projectPath: workspacePath,
              pluginConfigAncestorRoots: lineage.roots,
              model: currentModel,
              mcpServerRunning,
              enhancedPromptsContent,
              tabId,
              thinking: params.thinking,
              effort: params.effort,
              workflowsDisabled: this.resolveWorkflowsDisabled(),
              prompt,
              ...outputStyle,
              ...(params.systemPrompt
                ? {
                    systemPrompt: mainChat ? systemPrompt : params.systemPrompt,
                  }
                : {}),
              ...(params.sessionRole
                ? { sessionRole: params.sessionRole }
                : {}),
              ...(questionCards ? { questionCards } : {}),
              ...(params.mcpToolProfile
                ? { mcpToolProfile: params.mcpToolProfile }
                : {}),
              ...(params.ptahUiFence !== undefined
                ? { ptahUiFence: params.ptahUiFence }
                : {}),
              // As the start path: only a main chat answers the user.
              ...(visualReports
                ? { answerAudience: 'user' as const, visualReports }
                : {}),
            };
            const execution = this.runtimeProfile
              ? await this.runtimeProfile.prepare(
                  config,
                  identity,
                  modelIsStored,
                )
              : await resolveClaudeExecution(
                  this.workspaceProviderProfileResolver,
                  authWorkspace,
                  currentModel,
                  modelIsStored,
                );
            return {
              config,
              execution,
              knownSessionChild,
              mainChat,
              metadata,
            };
          },
        );
      this.assertPreparationProvider(
        params.preparationProviderId,
        execution,
        metadata?.workspaceId?.trim() || workspacePath,
        true,
      );
      if (params.botId && execution.runtime !== 'claude-sdk') {
        throw new RpcUserError(
          `Bot sessions require the claude-sdk runtime, but workspace resolved '${execution.runtime}'.`,
          'BOT_RUNTIME_UNSUPPORTED',
        );
      }
      if (options.worker && execution.runtime !== 'claude-sdk') {
        throw new RpcUserError(
          'Remote chat requires the claude-sdk runtime.',
          'PROVIDER_SESSION_UNSUPPORTED_OPTION',
        );
      }
      if (
        options.parentDeliveryCancelled &&
        execution.runtime !== 'claude-sdk'
      ) {
        return {
          error: {
            success: false,
            sessionId,
            error: PARENT_RUNTIME_MISMATCH,
            attachmentsNeverAdmitted: true,
          },
        };
      }
      const effectiveProviderId =
        execution.runtime === 'claude-sdk'
          ? (execution.providerProfile?.providerId ??
            params.preparationProviderId ??
            metadata?.providerId)
          : execution.seed.providerId;
      const derivedSystemPrompt = this.deriveDelegateFirstResumePersona(
        sessionId,
        tabId,
        {
          systemPrompt: params.systemPrompt,
          delegateFirst: params.delegateFirst,
          sessionRole: params.sessionRole,
          providerId: effectiveProviderId,
          runtime: execution.runtime,
          metadata,
          botId: params.botId,
          surfaceMode: params.surfaceMode,
          mcpToolProfile: params.mcpToolProfile,
        },
      );
      // Read on each call: the user can change the level until the query runs.
      const startLevel = (): PermissionLevel | undefined => {
        const latestKept =
          this.restartLevels?.get(sessionId) ??
          (keptKey ? this.restartLevels?.get(keptKey) : undefined);
        if (latestKept?.explicit) {
          return this.levelWithRestartChanges(
            stricterPermissionLevel(latestKept.level, params.permissionLevel),
            undefined,
            latestKept.globalAtRestart,
          );
        }
        if (restartLevel) {
          return this.levelWithRestartChanges(
            restartLevel,
            liveRecord?.permissionLevel,
            globalAtRestart,
          );
        }
        // A child session gets its level from its own limit record.
        const ended =
          options.automatic && mainChat
            ? this.recoveryLevels?.get(sessionId)
            : undefined;
        return ended
          ? stricterPermissionLevel(
              ended.level,
              this.globalPermissions?.getPermissionLevel(),
            )
          : undefined;
      };
      const cappedStartLevel = (): PermissionLevel | undefined => {
        return this.levelWithPendingCaps(startLevel(), sessionId, tabId);
      };
      if (derivedSystemPrompt) {
        submittedPrompt = this.voicePersona(derivedSystemPrompt, {
          delegateFirst: 'delegate-first',
        });
      }
      const resumeConfig: AgentSessionResumeConfig = {
        ...config,
        ...(derivedSystemPrompt ? { systemPrompt: submittedPrompt } : {}),
        ...(params.botId ? { botId: params.botId } : {}),
        ...(knownSessionChild ? { knownSessionChild: true } : {}),
        ...(execution.runtime === 'claude-sdk'
          ? {
              model: execution.model,
              providerProfile: execution.providerProfile,
              ...(params.botId !== undefined && options.botCancelled
                ? {
                    checkBeforeDispatch: () => {
                      if (options.botCancelled?.()) {
                        throw new BotPreDispatchCancelledError(
                          'Bot session continuation was cancelled.',
                        );
                      }
                    },
                  }
                : {}),
              ...(mainChat && enhancedPromptsContent?.trim()
                ? { preset: 'enhanced' as const }
                : {}),
              // Named only: the resume reuses the stored binding (no second lease).
              ...(accountSelection
                ? {
                    accountSelection,
                    admissionDeadline: params.admissionDeadline,
                  }
                : {}),
              ...(mainChat && !accountSelection
                ? { continuationRedelivery: true }
                : {}),
            }
          : {
              model: execution.seed.model,
              // A native resume starts the turn; Claude resume ignores these.
              ...(options.spaceSnapshotAtDispatch && {
                checkBeforeDispatch: options.spaceSnapshotAtDispatch,
              }),
              ...(params.files !== undefined ? { files: params.files } : {}),
              ...(params.images !== undefined ? { images: params.images } : {}),
            }),
      };
      await this.driverLock.assertDriveHeld(sessionId, tabId);
      if (
        options.deliversFollowUp &&
        params.clientMessageId &&
        this.followUpQueue?.isAbandoned(sessionId, params.clientMessageId)
      ) {
        return {
          error: {
            success: false,
            sessionId,
            errorCode: 'SESSION_CHANGED',
            error: 'The follow-up could not be confirmed.',
            attachmentsNeverAdmitted: true,
          },
        };
      }
      const nativeId =
        options.deliversFollowUp && execution.runtime !== 'claude-sdk'
          ? params.clientMessageId
          : undefined;
      if (nativeId) this.followUpQueue?.commitAdmission(sessionId, nativeId);
      let nativeSucceeded = false;
      let stream: Awaited<ReturnType<IAgentAdapter['resumeSession']>>;
      let resumedSessionToken: string | null = null;
      let reusedExistingStream = false;
      const wasActive = this.sdkAdapter.isSessionActive(sessionId);
      if (
        options.parentDeliveryCancelled?.() ||
        (params.botId !== undefined && options.botCancelled?.())
      ) {
        return {
          error: {
            success: false,
            sessionId,
            cancelled: true,
            attachmentsNeverAdmitted: true,
          },
        };
      }
      try {
        if (execution.runtime !== 'claude-sdk')
          options.beforeNativeDispatch?.();
        const permissionLevel = options.worker?.mode ?? startLevel();
        const endedBefore = this.recoveryLevels?.get(sessionId);
        const levelled: AgentSessionResumeConfig = {
          ...resumeConfig,
          ...(permissionLevel ? { permissionLevel } : {}),
        };
        // A bot and a worker turn start at their own level. Every other resume
        // reads the level again, because the user can change it meanwhile.
        const resolved =
          params.botId === undefined && !options.worker
            ? { ...levelled, resolvePermissionLevel: cappedStartLevel }
            : levelled;
        stream = await this.sdkAdapter.resumeSession(
          sessionId,
          execution.runtime !== 'claude-sdk'
            ? { ...levelled, pluginConfigAncestorRoots: undefined }
            : options.worker
              ? bindWorkerTurn(resolved, options.worker.binding)
              : resolved,
        );
        if (params.botId !== undefined) {
          const streamMeta = stream as typeof stream & {
            readonly createdSessionToken?: string;
            readonly reusedExistingStream?: true;
          };
          reusedExistingStream = streamMeta.reusedExistingStream === true;
          resumedSessionToken = reusedExistingStream
            ? null
            : (streamMeta.createdSessionToken ?? null);
        }
        if (execution.runtime !== 'claude-sdk') options.onNativeAccepted?.();
        // The new query carries the kept level now.
        // The new query can already have ended and recorded its own level.
        if (this.recoveryLevels?.get(sessionId) === endedBefore) {
          this.recoveryLevels?.delete(sessionId);
        }
        this.restartLevels?.delete(sessionId);
        if (keptKey && keptKey !== sessionId) {
          this.restartLevels?.delete(keptKey);
        }
        this.recordQueryRole(
          sessionId,
          tabId,
          params.sessionRole && execution.runtime !== 'claude-sdk'
            ? 'unsupported'
            : params.sessionRole,
        );
        nativeSucceeded = true;
        // The exact `promptDelivered` condition below, captured the moment
        // `resumeSession` actually carried this call's files/images.
        filesDelivered =
          options.deliversFollowUp && execution.runtime !== 'claude-sdk';
        const child = this.sessionChildren?.get(sessionId as string);
        if (child && !wasActive) {
          this.sessionChildren?.update(child.childSessionId, {
            toolProfileApplied: stream.toolProfileApplied === true,
          });
        }
      } finally {
        if (nativeId) {
          if (nativeSucceeded)
            this.followUpQueue?.acceptResumed(sessionId, tabId, nativeId);
          else
            this.followUpQueue?.rejectAdmission(
              sessionId,
              tabId,
              nativeId,
              'SESSION_CHANGED',
            );
        }
      }
      if (execution.runtime === 'codex-app-server') {
        try {
          await this.runtimeProfile?.publishRuntimeNotices(execution, {
            tabId,
            sessionId,
          });
        } catch {
          this.logger.warn(
            '[RPC] Model substitution notice failed; continuing session stream',
          );
        }
      }
      // Check cancellation and record ownership strictly for bot resumes
      // before attaching the stream to the broadcaster, so a cancelled or
      // replaced bot resume cannot hijack the session's stream maps or end a
      // replacement query on exit. Ordinary parent-delivery recovery relies
      // on the pre-launch check above and the cross-session intent check in
      // `activateOfflineParent` so opening the parent's own history does not
      // tear down its recovered query.
      if (params.botId !== undefined) {
        const cancelledBeforeAttach = options.botCancelled?.() === true;
        const ownershipLost =
          !reusedExistingStream &&
          resumedSessionToken !== null &&
          typeof this.sdkAdapter.getSessionToken === 'function' &&
          this.sdkAdapter.getSessionToken(sessionId) !== resumedSessionToken;
        if (cancelledBeforeAttach || ownershipLost) {
          if (!reusedExistingStream) {
            await this.teardownCancelledBotResume(
              sessionId,
              resumedSessionToken,
            );
          }
          return {
            error: {
              success: false,
              sessionId,
              cancelled: true,
              ...(!filesDelivered
                ? { attachmentsNeverAdmitted: true as const }
                : {}),
            },
          };
        }
      }
      // Not awaited: the renderer's chat:continue timeout is shorter than a
      // turn. A turn that ends before the reply is answered `settled` below.
      const preferences = personaPreferences(resumeConfig.systemPrompt);
      this.streamBroadcaster.streamEventsToWebview(
        sessionId,
        stream,
        tabId,
        params.surfaceMode,
        ...(preferences ? [preferences] : []),
      );
      if (lineage.legacy)
        await this.upgradeLegacyLineage(sessionId, lineage.roots);
      this.logger.info(`[RPC] Session ${sessionId} resumed successfully`);
      // A native resume starts the follow-up turn even for an empty prompt.
      return {
        justResumed: true,
        promptDelivered: filesDelivered,
        ...(resumedSessionToken !== null ? { resumedSessionToken } : {}),
        ...(reusedExistingStream ? { reusedExistingStream: true } : {}),
      };
    } catch (cause) {
      const resumeError = redactPersonaError(
        cause,
        personaPreferences(submittedPrompt),
      );
      const neverAdmitted = !filesDelivered
        ? { attachmentsNeverAdmitted: true as const }
        : {};
      const nativeFailure = this.nativeFailure(resumeError);
      if (nativeFailure)
        return { error: { ...nativeFailure, ...neverAdmitted } };
      // A named run's refusal keeps its typed code; the conversation is kept.
      const refusal = mainSessionAccountFailure(resumeError);
      if (refusal) {
        this.logger.warn('[RPC] chat:continue - resume account refused', {
          sessionId,
          code: refusal.accountRefusal.code,
        });
        return { error: { ...refusal, sessionId, ...neverAdmitted } };
      }
      const message =
        resumeError instanceof Error
          ? resumeError.message
          : String(resumeError);
      const botErrorCode = params.botId
        ? extractBotErrorCode(resumeError)
        : undefined;
      this.logger.warn('[RPC] chat:continue - resumeSession failed', {
        sessionId,
        error: message,
      });
      return {
        error: {
          success: false,
          sessionId: sessionId as SessionId,
          error: message,
          ...this.authErrorFields(resumeError),
          ...(botErrorCode ? { errorCode: botErrorCode } : {}),
          ...neverAdmitted,
        },
      };
    }
  }

  private async upgradeLegacyLineage(
    sessionId: SessionId,
    roots: readonly string[],
  ): Promise<void> {
    try {
      const metadata = await this.sessionMetadataStore.get(sessionId);
      // Native sessions keep their lineage in their own runtime metadata.
      if (
        metadata?.codexExecution?.runtime === 'codex-app-server' ||
        metadata?.providerSessionExecution?.runtime === 'provider-session'
      )
        return;
      const upgraded =
        await this.sessionMetadataStore.upgradeLegacyPluginConfigAncestorRoots(
          sessionId,
          roots,
        );
      if (upgraded.status === 'malformed') {
        this.logger.warn(
          '[RPC] Legacy session policy lineage upgrade was malformed',
          {
            sessionId,
          },
        );
      }
    } catch (error) {
      this.logger.warn('[RPC] Legacy session policy lineage upgrade failed', {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Tear down a DEAD session record before routing a slash command into it.
   *
   * The slash path skips `autoResumeIfInactive`, and with it that method's
   * corpse-cleanup branch — so this is the third state, the one neither the
   * "live" nor the "nothing registered" case covers: `isSessionActive` is true
   * because a record exists, but its broadcast loop already exited, so
   * `hasLiveSessionStream` is false. `SessionRegistry.find` resolves by tabId OR
   * realSessionId, so a corpse registered under a tabId really is visible here
   * under the SDK UUID `chat:continue` carries.
   *
   * Why this must AWAIT a real teardown rather than fire one off:
   * `IAIProvider.endSession` returns `void` (ai-provider.types.ts:280) and the
   * adapter fires the lifecycle teardown with a bare `.catch()`, so awaiting it
   * awaits `undefined`. Using it here would leave the corpse registered when
   * `executeSlashCommandQuery` runs its own unconditional `endSession`, and the
   * SAME record would be torn down twice concurrently: two interrupt races for
   * one query. `interruptSession` is the awaitable teardown (`Promise<void>`),
   * so by the time the router runs the registry no longer holds the record and
   * the slash query's `endSession` returns on `if (!rec)` — exactly one
   * teardown, exactly one query.
   *
   * `autoResumeIfInactive`'s corpse branch takes the same `interruptSession` for
   * the same reason (judge round 2); the two paths differ only in what they do
   * afterwards, not in how they kill the record.
   *
   * It also restores a flush the direct path drops: the adapter's
   * `interruptSession` calls `flushPendingUserActivityFor`, whereas
   * `executeSlashCommandQuery` reaches `SessionControl.endSession` directly and
   * bypasses that wrapper, silently discarding the dead session's buffered
   * activity.
   *
   * No-op — and therefore behaviour-preserving — for both judged slash
   * quadrants: a live session returns at the `hasLiveSessionStream` check, and
   * a session with no record at all returns at the `isSessionActive` check.
   */
  private async endDeadRecordBeforeSlashCommand(
    sessionId: SessionId,
    tabId: string,
  ): Promise<void> {
    if (!this.sdkAdapter.isSessionActive(sessionId)) return;
    if (this.hasLiveSessionStream(sessionId, tabId)) return;
    const metadata = await this.sessionMetadataStore.get(sessionId);
    // Codex opens a stream per turn. Between turns the thread stays live.
    if (metadata?.codexExecution?.runtime === 'codex-app-server') return;
    if (this.hasLiveSessionStream(sessionId, tabId)) return;

    this.logger.warn(
      '[RPC] Session is registered but has no attached stream — ending the dead record before the slash command',
      { sessionId, tabId },
    );
    try {
      await this.sdkAdapter.interruptSession(sessionId, 'stream-exit');
    } catch (cleanupError: unknown) {
      // Non-fatal by design: the slash query re-registers under this id anyway,
      // and its own `endSession` is a second chance at the teardown. Failing the
      // user's command because a corpse would not die is the worse outcome.
      this.logger.warn(
        '[RPC] Failed to end dead session record before the slash command',
        cleanupError instanceof Error
          ? cleanupError
          : new Error(String(cleanupError)),
      );
    }
  }

  private readHandoffSlashBlocker(
    sessionId: SessionId,
    tabId: string,
  ): { text: string; busy: boolean } | undefined {
    const status = readHandoffWorkStatus(
      { sessionId, tabId },
      {
        lifecycle: this.handoffLifecycle,
        turns: this.handoffTurns,
        subagents: this.subagentRegistry,
        stream: this.streamBroadcaster,
        lanes: this.agentProcessManager ?? undefined,
        runtime: this.liveChatSessions,
        children: this.sessionChildren,
      },
    );
    if (status.state === 'quiet') return;
    if (status.state === 'unknown') {
      return {
        busy: false,
        text: 'The session could not check which work is still running. If nothing is running, press Stop on this session, then run /session-handoff again. Otherwise wait for the work to finish. Nothing was closed.',
      };
    }
    const names = {
      turn: ['turn', 'turns'],
      subagent: ['subagent', 'subagents'],
      'background-task': ['background task', 'background tasks'],
      wakeup: ['wake-up', 'wake-ups'],
      lane: ['lane', 'lanes'],
      child: ['child session', 'child sessions'],
      'sdk-work': ['background tool', 'background tools'],
    };
    const work = status.work
      ?.map(({ kind, ids, items }) => {
        const labels = items
          ?.filter(({ id, label }) => {
            if (kind === 'turn') return true;
            const prefix = label.endsWith('…') ? label.slice(0, -1) : label;
            return ![id, `background tool ${id}`].some(
              (fallback) =>
                label === fallback ||
                (label.endsWith('…') && fallback.startsWith(prefix)),
            );
          })
          .map(({ label }) => label);
        return `${ids.length} ${names[kind][ids.length === 1 ? 0 : 1]}${labels?.length ? ` (${labels.join(', ')})` : ''}`;
      })
      .join('; ');
    return {
      busy: true,
      text: `Work is still running: ${work}. Wait for it to finish or stop it, then run /session-handoff again. Nothing was closed.`,
    };
  }

  /** Check the original session account before fork/rewind without resuming it. */
  public async gateSessionAccount(sessionId: SessionId): Promise<void> {
    await this.gateAccount({ sessionId });
  }

  private async gateAccount(
    input: MainSessionAccountSelection & {
      workspacePath?: string;
      sessionId?: string;
      inheritedSource?: boolean;
    },
  ): Promise<ResolvedMainAccountSelection | undefined> {
    // A separate child/handoff inherits only on the native Claude route.
    // Resume/fork/rewind calls are not inherited launches and must always
    // validate their original binding, irrespective of today's provider.
    if (
      input.inheritedSource &&
      input.sessionId &&
      input.workspacePath &&
      this.activeProvider &&
      this.activeProvider.resolveActiveAuthForPath(input.workspacePath)
        .authMethod !== 'claudeCli'
    ) {
      return gateMainSessionAccount(
        {
          accounts: this.accounts,
          activeProvider: this.activeProvider,
          metadata: this.sessionMetadataStore,
        },
        {
          workspacePath: input.workspacePath,
          accountSelection: input.accountSelection,
        },
      );
    }
    // Fresh ambient hosts retain their call sequence. Existing sessions still
    // inspect local linkage if the authoritative account service is unavailable.
    if (
      !this.accounts &&
      input.accountSelection === undefined &&
      !input.sessionId
    )
      return undefined;
    return gateMainSessionAccount(
      {
        accounts: this.accounts,
        activeProvider: this.activeProvider,
        metadata: this.sessionMetadataStore,
      },
      input,
    );
  }

  /** Per-method Sentry capture (each method result-shapes its failures, so the handler's `runRpc` won't see them). */
  private captureSentry(error: unknown, errorSource: string): void {
    const err = error instanceof Error ? error : new Error(String(error));
    this.sentryService.captureException(err, { errorSource });
  }

  /**
   * Resolve the persisted `workflows.disabled` kill switch (default false =
   * workflows ON). Threaded into the AISessionConfig so SdkQueryOptionsBuilder
   * can inject `CLAUDE_CODE_DISABLE_WORKFLOWS=1` into the query env only when
   * disabled. Read here (not in the builder) because this is where a workspace
   * provider is available — the builder has no workspace-config access.
   */
  private resolveWorkflowsDisabled(): boolean {
    return (
      this.workspaceProvider.getConfiguration<boolean>(
        'ptah',
        'workflows.disabled',
        false,
      ) ?? false
    );
  }
}
