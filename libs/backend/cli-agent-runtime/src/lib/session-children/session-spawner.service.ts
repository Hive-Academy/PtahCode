/**
 * `ISessionSpawner` (TASK_2026_584): child chat sessions a parent session
 * starts with `ptah_session_start`, each in its own git worktree and its own
 * tab.
 *
 * The spawner guards, provisions the worktree, records the parent → child
 * link and the child's unattended permission policy, then asks the host port
 * to start an ordinary chat session. It never owns the stream: it observes
 * the child through host-wide SDK fan-outs subscribed ONCE here (turn
 * ended/failed, SDK id resolved, session end, permission prompt lifecycle)
 * and released in `dispose()`. Only queued admissions poll.
 *
 * Children keep running when their parent ends (user decision, Revision 1):
 * only `stop` (or the Stop button in the child's own tab) ends one. While the
 * parent is not live, the latest undelivered completion per child is held
 * and handed to the parent's next `ptah_session_*` call.
 *
 * Timers: runtime warning/cap, handoff grace, session-end grace, and a bounded
 * tool-driven predecessor retirement fallback; all cleared on release/dispose.
 */
import { inject, injectable, type DependencyContainer } from 'tsyringe';
import {
  SessionMemoryAdmission,
  SessionMemoryTicket,
  SessionSlotAdmission,
  SessionSlotTicket,
} from './session-memory-admission';
import {
  SESSION_CHILD_START_LIMIT,
  SessionChildStartStore,
  piChildStartReceipt,
} from './session-child-start.store';
import { ChildLevelFollower } from './session-child-level-follow';
import { waitForChildStart } from './session-start-stop-wait';
import {
  piInstruction,
  type PiLaneCall,
  type PiInstruction,
} from '../cli-agents/cli-lane-policy-resolver';

interface PiChildRoute {
  readonly permission: PermissionLevel;
  readonly target: string;
  readonly childConsent?: string;
  readonly network: 'allow' | 'deny';
  readonly model?: string;
}

/** Implemented by a host that can revalidate at the provider or queue commit. */
interface PiChildHost extends IChildChatSessionHost {
  prepareChild?(input: {
    /** The caller: its workspace decides the provider and the default model. */
    parentSessionId?: string;
    workspaceRoot: string;
    worktreePath: string;
    permissionLevel: PermissionLevel;
    model?: string;
  }): Promise<PiChildRoute>;
  piChildRoute?(
    owner: string,
    childId?: string,
    model?: string,
  ): PiChildRoute | undefined;
  startApprovedChild?(
    input: Parameters<IChildChatSessionHost['startChildSession']>[0],
    check: (route?: PiChildRoute) => void,
  ): Promise<ChildChatSessionStartOutcome>;
}
import type { ProviderAccountPortRefusal } from '@ptah-extension/auth-providers-tokens';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { taskCarrierError } from '@ptah-extension/task-specs';
import { access, readFile, realpath } from 'node:fs/promises';
import {
  SDK_TOKENS,
  ProviderTurnEndError,
  SessionAdmissionRefusedError,
  parseSessionEndCause,
  type CodexChatAdapter,
  type PermissionPromptLifecycleEvent,
  type ProviderSessionChatAdapter,
  type SdkAdapterEvents,
  type SdkAdapterTurnEndedEvent,
  type SdkAdapterTurnFailedEvent,
  type SdkPermissionHandler,
  type SessionBackgroundUseReader,
  type SessionBudgetService,
  type SessionEndCallbackRegistry,
  type SessionEndPayload,
  type SessionToolDispositionRegistry,
  type SessionIdResolvedCallbackRegistry,
  type SessionIdResolvedPayload,
  isRootBusy,
  whenRootQuiet,
  type SessionLifecycleManager,
  type SessionTurnStateRegistry,
  type UnattendedSessionPolicy,
  type UnattendedSessionPolicyRegistry,
  CHILD_LIMIT_RECORD_VERSION,
  levelOfChildLimit,
  narrowerChildLevel,
  readChildLimit,
  type ChildLimitRead,
  type SessionChildLimit,
  type SessionMetadataStore,
} from '@ptah-extension/agent-sdk';
import {
  MEMORY_CONTRACT_TOKENS,
  type ITranscriptReader,
} from '@ptah-extension/memory-contracts';
import {
  PLATFORM_TOKENS,
  isPathWithinRoots,
  resolveWorkspaceSkillPath,
  type IMcpServerStatus,
  type IMcpSubagentRootRegistrar,
  type IOutputChannel,
  type IPlatformInfo,
  type ISessionOrganizationRecorder,
  type IWorkspaceProvider,
  type LiveChatSession,
  type LiveChatSessionResolver,
} from '@ptah-extension/platform-core';
import {
  stripSpokenBlock,
  formatChildPauseNotice,
  formatProviderHang,
  formatProviderInputClosed,
  formatWatchdogFinalFailure,
  formatWatchdogNoSafeRetry,
  type AgentActionNotice,
  SessionId,
  isLiveAgentStatus,
  isPermissionLevel,
  normalizeWorkspaceRoot,
  type AgentSessionOpenedPayload,
  type AgentSessionCloseTabTarget,
  type AIMessageOrigin,
  type HeldPeerMessage,
  type HeldPeerMessagesDropped,
  type IAgentAdapter,
  type PermissionLevel,
  type SessionTurnPhase,
  type SessionEndCause,
} from '@ptah-extension/shared';
import {
  TOKENS,
  resolveWorktreePath,
  type Logger,
} from '@ptah-extension/vscode-core';
import { CLI_AGENT_RUNTIME_TOKENS, PI_CHILD_ERRORS } from '../di/tokens';
import type { AgentProcessManager } from '../cli-agents/agent-process-manager.service';
import { AgentSpawnEnvironment } from '../cli-agents/agent-spawn-environment.service';
import {
  escapeAttribute,
  LaneCompletionNotifier,
} from '../cli-agents/lane-completion-notifier.service';
import { resolveChildSettings } from './child-setting-resolution';
import { childSettingSources } from './session-spawner.port';
import type {
  ChildChatSessionStartInput,
  ChildChatSessionStartOutcome,
  WatchdogRecoveryOutcome,
  IChildChatSessionHost,
} from './child-chat-session-host.port';
import type { IChildSettingRouter } from './child-setting-router.port';
import {
  ChildWorktreeProvisioner,
  type ChildWorktree,
} from './child-worktree.provisioner';
import {
  hasUndeliveredQuietNote,
  hasUndeliveredWakingCompletion,
  SessionChildRegistry,
  type SessionChildAttachRefusal,
  type SessionChildHeldCompletion,
  type SessionChildRecord,
  type SessionChildReservation,
} from './session-child.registry';
import {
  composeSessionChildPrompt,
  renderSessionChildContract,
} from './session-child-contract';
import {
  readSessionChildSettings,
  type SessionChildSettings,
} from './session-child-settings';
import {
  renderRuntimeCapWarning,
  renderSuccessorTask,
  routeSessionEndCause,
  runtimeWarnDelayMs,
  sessionChildHandoffPath,
  successionEndReason,
} from './session-child-succession';
import {
  HandoffWatchdogRecovery,
  isProviderNoResponse,
  watchdogReplayPrompt,
  WATCHDOG_RECOVERY_SENDER,
} from './handoff-watchdog-recovery';
import {
  deliveryTarget,
  latestDeliveryTarget,
} from './session-handoff-lineage';
import type { SessionHandoffAckStore } from './session-handoff-ack.store';
import { SessionChildCloseController } from './session-child-close';
import { childOutcomeOf } from './session-child-outcome';
import {
  lostHeldMessagesNotice,
  previewOf,
  replayHeldPeerMessages,
  transferHeldPeerMessages,
} from './session-held-message-transfer';
import type {
  ChildTabCloseOutcome,
  ChildTabCloser,
} from './child-tab-closer.port';
import type { HandoffPredecessorCloser } from './session-handoff.port';
import { handoffLiveWorkDetail, readHandoffSdkWork } from './handoff-sdk-work';
import { safeErrorKind } from './safe-error-kind';
import {
  SESSION_CHILD_FIRST_TURN_TIMEOUT_MS,
  firstTurnFailureText,
  firstTurnNotStarted,
  type FirstTurnProbe,
} from './session-child-first-turn.watchdog';
import type {
  ISessionSpawner,
  SessionChildClearQuery,
  SessionChildClearResult,
  SessionChildClearSkipReason,
  SessionChildCloseForTaskQuery,
  SessionChildCloseForTaskResult,
  SessionChildCloseQuery,
  SessionChildCloseResult,
  SessionChildCompletionDelivery,
  SessionChildCompletionEnvelope,
  SessionChildEligibility,
  SessionChildLookupRefusal,
  SessionChildQuery,
  SessionChildReadResult,
  SessionChildRollbackStep,
  SessionChildSendRequest,
  SessionChildSendResult,
  SessionChildSettle,
  SessionChildSnapshot,
  SessionChildStartupCancelResult,
  SessionChildStartupDismissResult,
  SessionChildStartupRow,
  SessionChildStartupSnapshot,
  SessionChildStartupState,
  SessionChildStartupUpdate,
  SessionChildStartRequest,
  SessionChildStartResult,
  SessionChildStatus,
  SessionChildStopQuery,
  SessionChildStopResult,
  SessionChildSuccessionRequest,
  SessionChildSuccessionResult,
  SessionSpawnRefusalCode,
  SessionChildLastCompletion,
  SessionChildQuietNote,
} from './session-spawner.port';

const LOG_PREFIX = '[SessionSpawner]';
/** Start of the `from` of a peer message that a session sent. */
const SESSION_ORIGIN_PREFIX = 'ptah-session:';
/** Tries and delay to save the limit while the session record is created. */
const CHILD_LIMIT_WRITE_ATTEMPTS = 3;
const CHILD_LIMIT_WRITE_RETRY_MS = 250;

/** How long an ended child session may take to re-register before it is ended. */
export const SESSION_CHILD_GRACE_MS = 30_000;
export const SESSION_READ_DEFAULT_TAIL_KIB = 32;
export const SESSION_READ_MAX_TAIL_KIB = 256;
/** JSONL bytes read per KiB of transcript returned: the JSONL is far more verbose. */
const TRANSCRIPT_BYTES_PER_OUTPUT_KIB = 4 * 1024;

/** Which caller settled a turn: a `Stop`/`StopFailure` hook or the query's `result`. */
type SettleSource = 'hook' | 'result';

/**
 * The last turn this runtime settled: its correlation id, its 1-based turn
 * number, and which source's outcome is currently recorded for it. A later
 * call for the SAME `revision` from a source not yet `seen` is a dedupe-hit
 * (TASK_2026_2378 D9); a repeat from an already-seen source is a NEW turn,
 * because each source fires at most once per turn (a hook per turn, a
 * `result` per query) — this keeps a later turn that fails before its first
 * assistant chunk (and so still carries the previous turn's id) from being
 * swallowed. `finalizedBy: 'result'` means the authoritative outcome already
 * landed (or is in flight) for that turn, so a slower hook-sourced write must
 * not overwrite it, regardless of which async chain's notifier call resolves
 * first (TASK_2026_2378 D10).
 */
interface SettledTurn {
  readonly revision: number;
  readonly turn: number;
  readonly finalizedBy: SettleSource;
  readonly seen: Readonly<Record<SettleSource, boolean>>;
  /** The outcome currently authoritative for the turn. */
  readonly status: SessionChildSettle['status'];
  readonly cause?: SessionEndCause;
  /**
   * The delivery in flight or landed for the turn; a correction chains after
   * it. Whether it is still pending is tracked per promise in
   * `SessionSpawnerService.pendingDeliveries`, not on this object, because
   * entries are replaced by spread while the delivery runs (TASK_2026_2378
   * D15).
   */
  readonly delivery?: Promise<void>;
}

const QUEUED_INPUT_SETTLE_FALLBACK_MS = 30_000;
const LANE_STOP_WAIT_MS = 10_000;

/** Per-child state that is not part of the serialisable record. */
interface ChildRuntime {
  readonly worktree: ChildWorktree;
  policy: UnattendedSessionPolicy;
  readonly settings: SessionChildSettings;
  /** The level of the start, then the level the child follows its parent to. */
  permissionLevel?: PermissionLevel;
  /** The level the user set in the tab of a predecessor. It wins over the parent. */
  readonly userLevel?: PermissionLevel;
  /** The record of the predecessor was unusable: never follow to a wider level. */
  readonly narrowOnly?: boolean;
  readonly model?: string;
  readonly effort?: SessionChildStartRequest['effort'];
  releasePolicy?: () => void;
  /** The exact string given to `retainRoot`; `releaseRoot` must get the same one. */
  mcpRoot?: string;
  runtimeTimer?: ReturnType<typeof setTimeout>;
  /** When this live session began its runtime reminder cycle. */
  runtimeStartedAt?: number;
  warnTimer?: ReturnType<typeof setTimeout>;
  retireTimer?: ReturnType<typeof setTimeout>;
  handoffOwner?: ChildHandoffOwner;
  retirementDeferred?: string;
  waitingForRootQuiet?: boolean;
  recheckRetirement?: boolean;
  retirementRecheckDelayMs?: number;
  /** Advisory first-turn probe. */
  firstTurnTimer?: ReturnType<typeof setTimeout>;
  readonly lineageId: string;
  firstInput?: ChildChatSessionStartInput;
  watchdogFailure?: string;
  observedTurnResult?: boolean;
  escalationPublished?: boolean;
  /** Pause state to restore when every send that resumed the child fails. */
  resumeProbe?: ResumeProbe;
  endCause?: SessionEndCause;
  /** `turnsSettled` when the session ended; a later settle owns the turn. */
  turnsSettledAtEnd?: number;
  succeeding: boolean;
  /** Every replayed held message has its FIFO slot: new sends may queue behind them. */
  replayQueued?: boolean;
  /** A failed handoff is giving this child its held messages back. */
  returningHeld?: boolean;
  graceTimer?: ReturnType<typeof setTimeout>;
  /** Timestamp of the last settled turn event, for dedupe. */
  lastSettleTimestamp?: number;
  deferredSettle?: {
    event: SdkAdapterTurnEndedEvent;
    timer: ReturnType<typeof setTimeout>;
  };
  /**
   * Every turn-revision-keyed event this runtime has settled (see
   * {@link SettledTurn}), keyed by turn number. The hook path and the
   * result-subtype path can both settle one turn; the second is a
   * dedupe-hit (TASK_2026_2378 D9/D10). A `Map`, not a single slot, so a
   * still-in-flight correction for an older turn survives a newer turn
   * settling first (TASK_2026_2378 D11, review-codex-3.md finding 3) —
   * entries older than the immediately-previous turn are pruned once a new
   * turn's entry is written.
   */
  settledTurns: Map<number, SettledTurn>;
  /** Set while the spawner itself ends the child; events are then ignored. */
  stopping: boolean;
  pendingRequestId?: string;
}

interface SuccessorLevel {
  readonly level: PermissionLevel;
  readonly userLevel?: PermissionLevel;
  readonly narrowOnly?: boolean;
}

interface ChildHandoffOwner {
  readonly runtime: LiveChatSession['runtime'];
  /** SDK registration token or native runtime session ID. */
  readonly id: string;
}

/**
 * Correct a held envelope's cause everywhere it was already baked into
 * rendered text, not just the `cause` field (TASK_2026_2378 D11,
 * review-codex-3.md finding 4: a shallow `{ ...envelope, cause }` patch left
 * `.text` and `.completion.parentSignal` showing the OLD cause, so the
 * parent's eventual view of a held completion still contradicted the
 * corrected `cause` field). `buildSessionChildCompletionEnvelope`
 * (`lane-completion-notifier.service.ts`) bakes `Cause: ${cause}.` into both
 * strings independently at construction, so both need the same replacement.
 *
 * KNOWN LIMITATION: this can only correct a cause that was already rendered.
 * If the original envelope had no `cause` at all (a plain `'completed'` whose
 * `deliverSettle` correction has `cause` but no earlier `Cause:` line to
 * replace), the text is left unchanged and only the `cause` field is patched
 * — `correctSettledCause`'s own `last.cause === cause` guard already prevents
 * calling this for a true no-op, but it does not prevent this gap for a
 * cause appearing for the first time. Splicing in a fresh `Cause:` line for
 * that case is not implemented; it has not been exercised by the status-FLIP
 * path (a full re-delivery, not a cause-only correction) in practice.
 */
function correctEnvelopeCause(
  envelope: SessionChildCompletionEnvelope,
  cause: SessionEndCause,
): SessionChildCompletionEnvelope {
  const oldCause = envelope.cause;
  const replaceCause = (text: string): string =>
    oldCause ? text.replace(`Cause: ${oldCause}.`, `Cause: ${cause}.`) : text;
  return {
    ...envelope,
    cause,
    text: replaceCause(envelope.text),
    ...(envelope.completion
      ? {
          completion: {
            ...envelope.completion,
            parentSignal: replaceCause(envelope.completion.parentSignal),
          },
        }
      : {}),
  };
}

/**
 * Mark an already-built envelope stale, the same way
 * `buildSessionChildCompletionEnvelope` would have if it had known the child
 * was stopped at construction time. A held completion is built once, at
 * signal time, and stored on the registry record until a later
 * `takeHeldCompletions` call hands it to the parent; the child can stop in
 * between, so staleness has to be checked and spliced in at that later read,
 * not baked in once. Insert the same two lines
 * `buildSessionChildCompletionEnvelope` unshifts, right after the opening
 * tag, in both `.text` and `.completion.parentSignal`, so the result is
 * byte-identical to building the envelope fresh with `stopped` already known.
 */
function markEnvelopeStale(
  envelope: SessionChildCompletionEnvelope,
  stopped: { endedAt: string; reason: string },
): SessionChildCompletionEnvelope {
  const staleLines =
    `This signal is from before the child session was stopped at ${stopped.endedAt}. Do not treat it as new work.\n` +
    `Stop reason: ${stopped.reason}\n`;
  // A replacer function, not a template string: `stopped.reason` can contain
  // a literal `$` (for example from a propagated interrupt error message),
  // and `String.replace` expands `$&`/`$'`/`` $` `` in a string replacement.
  const insertStaleNote = (text: string): string =>
    text.replace(
      /(<agent-lane-completed[^>]*>\n)/,
      (_match, open: string) => `${open}${staleLines}`,
    );
  return {
    ...envelope,
    text: insertStaleNote(envelope.text),
    ...(envelope.completion
      ? {
          completion: {
            ...envelope.completion,
            parentSignal: insertStaleNote(envelope.completion.parentSignal),
          },
        }
      : {}),
  };
}

interface ResumeProbe {
  readonly notice?: AgentActionNotice;
  readonly escalationPublished?: boolean;
  inflight: number;
  accepted: boolean;
}

type StartRefusal = Extract<SessionChildStartResult, { ok: false }>;

type OwnedLookup =
  | {
      readonly ok: true;
      readonly child: SessionChildRecord;
      readonly caller: SessionId;
    }
  | { readonly ok: false; readonly refusal: SessionChildLookupRefusal };

/** The checked arguments of a start, before any route or git work. */
interface PreparedStart {
  readonly root: string;
  readonly branch: string;
  readonly task: string;
  readonly paths: Extract<ChildPaths, { ok: true }>;
}

interface StartGuardPass {
  readonly ok: true;
  readonly caller: SessionId;
  readonly permissionLevel?: PermissionLevel;
  readonly adapter: IAgentAdapter;
  readonly host: IChildChatSessionHost;
  readonly settings: SessionChildSettings;
}

type ReservedStart = StartGuardPass & {
  readonly reservation: SessionChildReservation;
};

interface StartAdmission {
  providerInvoked?: boolean;
  readonly controller: AbortController;
  readonly slot: SessionSlotTicket;
  readonly memory: SessionMemoryTicket;
  returnedQueued: boolean;
  persistenceFailed?: boolean;
  leaseTimeout?: string;
  cancelled?: string;
  terminal?: SessionChildRecord;
}

interface StartEligibilityPass {
  readonly ok: true;
  readonly caller: SessionId;
  readonly callerSdkId: string | undefined;
  readonly adapter: IAgentAdapter;
  readonly host: IChildChatSessionHost;
}

@injectable()
export class SessionSpawnerService implements ISessionSpawner {
  private readonly runtimes = new Map<string, ChildRuntime>();
  /** SDK ids of limited children whose limit could not be saved. */
  private readonly unsavedLimitIds = new Set<string>();
  /** `SettledTurn.delivery` promises that have not settled yet. */
  private readonly pendingDeliveries = new WeakSet<Promise<void>>();
  private readonly retiring = new Set<string>();
  private retirementTimer?: ReturnType<typeof setTimeout>;
  /** The start promise of each pending (`starting`) child id. */
  private readonly pendingStarts = new Map<
    string,
    Promise<SessionChildStartResult>
  >();
  private readonly disposers: Array<() => void> = [];
  /** Lane ids, by child id, whose stop() call rejected and so must be retried. */
  private readonly unresolvedLaneStops = new Map<string, Set<string>>();
  /** Worktrees an unrecorded-task attach has claimed until its child is live. */
  private readonly attachClaims = new Set<string>();
  private readonly attachClaimByReservation = new Map<
    SessionChildReservation,
    string
  >();
  private readonly admissions = new Map<string, StartAdmission>();
  private readonly startupRecords = new Map<string, SessionChildRecord>();
  private readonly clearedQuietTargets = new Map<string, SessionChildRecord>();
  private readonly startupRows = new Map<string, SessionChildStartupRow>();
  private readonly startupListeners = new Set<
    (update: SessionChildStartupUpdate) => void
  >();
  private startupRevision = 0;
  private readonly startStore?: SessionChildStartStore;
  private readonly queuedStartListeners = new Map<
    string,
    (child: SessionChildSnapshot) => void
  >();

  onQueuedStart(
    childSessionId: string,
    listener: (child: SessionChildSnapshot) => void,
  ): void {
    if (this.admissions.get(childSessionId)?.returnedQueued)
      this.queuedStartListeners.set(childSessionId, listener);
  }
  private readonly levelFollower: ChildLevelFollower;
  private readonly memoryAdmission: SessionMemoryAdmission;
  private readonly slotAdmission: SessionSlotAdmission;
  private disposed = false;
  private shutdownFlush: Promise<void> | null = null;
  private readonly watchdogRecovery = new HandoffWatchdogRecovery({
    log: (message) => this.log(message),
  });

  constructor(
    @inject(SessionChildRegistry)
    private readonly registry: SessionChildRegistry,
    @inject(ChildWorktreeProvisioner)
    private readonly provisioner: ChildWorktreeProvisioner,
    @inject(LaneCompletionNotifier)
    private readonly notifier: LaneCompletionNotifier,
    @inject(AgentSpawnEnvironment)
    private readonly environment: AgentSpawnEnvironment,
    @inject(TOKENS.AGENT_PROCESS_MANAGER)
    private readonly agents: AgentProcessManager,
    @inject(SDK_TOKENS.SDK_UNATTENDED_SESSION_POLICY_REGISTRY)
    private readonly policies: UnattendedSessionPolicyRegistry,
    @inject(SDK_TOKENS.SDK_ADAPTER_EVENTS)
    adapterEvents: SdkAdapterEvents,
    @inject(SDK_TOKENS.SDK_SESSION_ID_RESOLVED_CALLBACK_REGISTRY)
    idResolved: SessionIdResolvedCallbackRegistry,
    @inject(SDK_TOKENS.SDK_SESSION_END_CALLBACK_REGISTRY)
    sessionEnd: SessionEndCallbackRegistry,
    @inject(SDK_TOKENS.SDK_PERMISSION_HANDLER)
    private readonly permissions: SdkPermissionHandler,
    @inject(SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER)
    private readonly lifecycle: SessionLifecycleManager,
    @inject(SDK_TOKENS.SDK_SESSION_TURN_STATE_REGISTRY)
    private readonly turnState: SessionTurnStateRegistry,
    @inject(MEMORY_CONTRACT_TOKENS.TRANSCRIPT_READER)
    private readonly transcripts: ITranscriptReader,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspace: IWorkspaceProvider,
    @inject(PLATFORM_TOKENS.OUTPUT_CHANNEL)
    private readonly output: IOutputChannel,
    /** Absent in a host without a chat runtime → `chat-runtime-unavailable`. */
    @inject(TOKENS.AGENT_ADAPTER, { isOptional: true })
    private readonly adapter: IAgentAdapter | null = null,
    /**
     * Where the chat host port (`CHILD_CHAT_SESSION_HOST`) is looked up, at
     * `start()` time and never here: `registerChatServices` registers it in a
     * later phase than this spawner, so a constructor injection would capture
     * `null` for the life of the process whenever anything resolves the
     * spawner first (B5 review, Task 6.6). Optional for the same reason as in
     * `PtahCliRegistry`: every host registers `DI_CONTAINER`. Absent, or no
     * host registered at `start()` → `chat-runtime-unavailable`.
     */
    @inject(PLATFORM_TOKENS.DI_CONTAINER, { isOptional: true })
    private readonly container: DependencyContainer | null = null,
    /** Absent or port-less (CLI host) → `mcp-unavailable`. */
    @inject(PLATFORM_TOKENS.MCP_SERVER_STATUS, { isOptional: true })
    private readonly mcpStatus: IMcpServerStatus | null = null,
    /** Absent → the child starts with `subagentPtahTools: 'unavailable'`. */
    @inject(PLATFORM_TOKENS.MCP_SUBAGENT_ROOT_REGISTRAR, { isOptional: true })
    private readonly rootRegistrar: IMcpSubagentRootRegistrar | null = null,
    /**
     * Durable organization of the child (TASK_2026_580, R-TL8): lineage,
     * worktree, branch and task link, written once its SDK id binds. Bound
     * only where SQLite is (not VS Code); absent → nothing is recorded.
     */
    @inject(PLATFORM_TOKENS.SESSION_ORGANIZATION_RECORDER, { isOptional: true })
    private readonly organizationRecorder: ISessionOrganizationRecorder | null = null,
    /**
     * The session budget (TASK_2026_597 N7). An interrupt keeps a session's
     * budget (a Stop is not an end), so the spawner releases a child's entry
     * itself when the child truly ends. Absent → nothing to release.
     */
    @inject(SDK_TOKENS.SDK_SESSION_BUDGET, { isOptional: true })
    private readonly sessionBudget: Pick<
      SessionBudgetService,
      'release'
    > | null = null,
    @inject(TOKENS.LOGGER, { isOptional: true })
    private readonly logger: Logger | null = null,
    /**
     * Override of the child setting router (direct unit tests). The real
     * lookup is lazy at start() time, because the token is bound after this
     * singleton can resolve.
     */
    @inject(CLI_AGENT_RUNTIME_TOKENS.CHILD_SETTING_ROUTER, { isOptional: true })
    private readonly childSettingRouter: IChildSettingRouter | null = null,
    @inject(CLI_AGENT_RUNTIME_TOKENS.CHILD_MEMORY_PROBE, { isOptional: true })
    private readonly memoryProbe: (() => number) | null = null,
    @inject(PLATFORM_TOKENS.PLATFORM_INFO, { isOptional: true })
    platformInfo: Pick<IPlatformInfo, 'globalStoragePath'> | null = null,
    /**
     * Keeps the limit of each child across an app restart. Absent: the
     * limit lives in memory only, as before.
     */
    @inject(SDK_TOKENS.SDK_SESSION_METADATA_STORE, { isOptional: true })
    private readonly metadataStore: Pick<
      SessionMetadataStore,
      'get' | 'setChildLimit' | 'setChildUserLevel' | 'narrowChildLevel'
    > | null = null,
    /** Absent: no session is closed to background use. */
    @inject(SDK_TOKENS.SESSION_BACKGROUND_USE, { isOptional: true })
    private readonly backgroundUse: Pick<
      SessionBackgroundUseReader,
      'isBackgroundUseOff'
    > | null = null,
  ) {
    const admissionSettings = () => readSessionChildSettings(this.workspace);
    this.memoryAdmission = new SessionMemoryAdmission(
      admissionSettings,
      this.memoryProbe ?? undefined,
    );
    this.slotAdmission = new SessionSlotAdmission(
      this.registry,
      admissionSettings,
    );
    if (platformInfo?.globalStoragePath) {
      this.startStore = new SessionChildStartStore(
        join(platformInfo.globalStoragePath, 'child-session-starts.json'),
        (error) =>
          this.log(
            `child-start history storage failed: ${errorMessage(error)}`,
          ),
      );
      this.restoreStartupHistory();
    }
    this.levelFollower = new ChildLevelFollower({
      registry: this.registry,
      runtimes: this.runtimes,
      policies: this.policies,
      store: this.metadataStore,
      adapter: this.adapter,
      ownerIds: (id) => this.ownerIds(id),
      activeIdOf: (child) => this.activeIdOf(child),
      reportsTurnLevel: (id) => !this.lifecycle.find(id),
      liveLevelOf: (id) => this.callerPermissionLevel(id),
      isLimitUnsaved: (child) =>
        !!child.sdkSessionId && this.unsavedLimitIds.has(child.sdkSessionId),
      endChild: (child, reason) => this.endChildAboveParent(child, reason),
      log: (message) => this.log(message),
    });
    // Every runtime reads the current level of a parent through the registry.
    this.policies.setParentLevelResolver((id) =>
      this.levelFollower.parentLevelOf(id),
    );
    // Every runtime announces a live level change; live children follow it.
    this.policies.setLevelChangeListener((id, level, source) =>
      this.levelFollower.onLevelChange(id, level, source),
    );
    this.disposers.push(
      () => this.policies.setLevelChangeListener(undefined),
      this.registry.onSlotReleased(() => this.slotAdmission.wake()),
      this.registry.onRemoved((id) => this.removeStartup(id)),
      adapterEvents.onTurnEnded((event) => this.onTurnEnded(event)),
      adapterEvents.onTurnFailed((event) => this.onTurnFailed(event)),
      idResolved.register((payload) => this.onSessionIdResolved(payload)),
      sessionEnd.register((payload) => this.onSessionEnd(payload)),
      this.registry.onReparent((child) => {
        const runtime = this.runtimes.get(child.childSessionId);
        if (runtime)
          this.watchdogRecovery.cancelScheduled(
            this.firstInputKey(child, runtime),
          );
      }),
      permissions.onPromptLifecycle((event) => this.onPromptLifecycle(event)),
    );
    const releaseDropped = this.adapter?.onHeldPeerMessagesDropped?.((event) =>
      this.onHeldPeerMessagesDropped(event),
    );
    if (releaseDropped) this.disposers.push(releaseDropped);
  }

  /* ------------------------------------------------------------------------
   * start
   * ---------------------------------------------------------------------- */

  async start(
    request: SessionChildStartRequest,
  ): Promise<SessionChildStartResult> {
    AgentSpawnEnvironment.rejectPiAuthorityFields(request);
    const pi = AgentSpawnEnvironment.piCall;
    if (pi) {
      const card = piInstruction(pi, 'start');
      if (
        request.callerSessionId !== pi.ownerId ||
        request.task?.trim() !== card.instruction ||
        card.targetId ||
        !this.piChildHost()?.prepareChild ||
        !this.piChildHost()?.startApprovedChild
      )
        throw new Error('Cannot launch the approved Pi child session');
      AgentSpawnEnvironment.consumePiInstruction(pi);
    }
    const guard = this.guardStart(request);
    if (!guard.ok) return guard;
    if ('child' in guard) {
      if (pi) throw new Error('Pi start resolved to an existing child');
      return this.joinPendingStart(guard);
    }
    return this.provisionAndStart(request, guard);
  }

  private readonly recoveringStarts = new Map<
    string,
    Promise<SessionChildStartResult>
  >();
  private readonly recoveryControllers = new Set<AbortController>();

  /** Release the worktree claim of one start; safe to call more than once. */
  private releaseAttachClaim(reservation: SessionChildReservation): void {
    const claimed = this.attachClaimByReservation.get(reservation);
    if (claimed === undefined) return;
    this.attachClaimByReservation.delete(reservation);
    this.attachClaims.delete(claimed);
  }

  /** True when the id belongs to a recorded child session (live or ended). */
  isChildSession(callerSessionId: string | undefined): boolean {
    const id = callerSessionId?.trim();
    if (!id) return false;
    const sdkId = this.sdkIdOf(id);
    const tabId = this.lifecycle.find(id)?.tabId;
    if (
      this.registry.isChild(id) ||
      this.registry.isChild(sdkId) ||
      this.registry.isChild(tabId)
    ) {
      return true;
    }
    // After an app restart the registry is empty. A resumed limited child
    // still has its stored policy under its tab id, so it counts as a child
    // whichever of its ids the caller passes.
    return [id, sdkId, tabId].some(
      (key) =>
        key !== undefined && this.policies.get(key)?.limitedByChild === true,
    );
  }

  canStart(callerSessionId: string | undefined): SessionChildEligibility {
    const eligibility = this.checkStartEligibility(callerSessionId);
    if (!eligibility.ok) return eligibility;
    const settings = readSessionChildSettings(this.workspace);
    if (
      settings.maxConcurrent > 0 &&
      this.registry.liveCount() >= settings.maxConcurrent
    ) {
      return {
        ok: false,
        code: 'cap-reached',
        reason: `${settings.maxConcurrent} child sessions are already live in this host (agentSessions.maxConcurrent)`,
      };
    }
    return { ok: true };
  }

  /**
   * Cheap pre-check for the `ptah_route_decide` Decision Brief: true when
   * the caller session is pinned to a named account, so a `child-session`
   * card must omit `model` (the host refuses an explicit one before
   * provisioning). Reuses `checkStartEligibility`'s same liveness and MCP
   * checks as `canStart()`, short of its `maxConcurrent` cap check. A host
   * without the port method, or with no live caller, reports `false`.
   */
  async isNamedAccountParent(
    callerSessionId: string | undefined,
    workspaceRoot: string,
  ): Promise<boolean> {
    const eligibility = this.checkStartEligibility(callerSessionId);
    if (!eligibility.ok || !eligibility.host.isNamedAccountParent) return false;
    try {
      return await eligibility.host.isNamedAccountParent({
        workspaceRoot,
        parentSessionId: eligibility.caller,
      });
    } catch {
      // degradation-audit: optional-capability — unknown is the same risk as
      // named: a card with no model always starts.
      return true;
    }
  }

  /** Shared, read-only checks. Request-specific branch and slot checks follow in start. */
  private checkStartEligibility(
    callerSessionId: string | undefined,
  ): StartEligibilityPass | Extract<SessionChildEligibility, { ok: false }> {
    if (this.disposed) {
      return {
        ok: false,
        code: 'chat-runtime-unavailable',
        reason: 'the host is shutting down',
      };
    }
    const host = this.lookupHost();
    const adapter = this.adapter;
    if (!host || !adapter) {
      return {
        ok: false,
        code: 'chat-runtime-unavailable',
        reason: 'this host has no chat runtime to start a child session in',
      };
    }
    const caller = SessionId.safeParse(callerSessionId?.trim());
    if (!caller || !adapter.isSessionActive(caller)) {
      return {
        ok: false,
        code: 'unattributed-caller',
        reason:
          'ptah_session_start must be called from a live chat session; this ' +
          'caller has no live session id',
      };
    }
    const callerSdkId = this.sdkIdOf(caller);
    if (this.isChildSession(caller)) {
      return {
        ok: false,
        code: 'depth-exceeded',
        reason:
          'a child session cannot start child sessions (depth is limited to 1)',
      };
    }
    if ((this.mcpStatus?.getPort() ?? null) === null) {
      return {
        ok: false,
        code: 'mcp-unavailable',
        reason:
          'the Ptah MCP server is not running in this host, so a child could ' +
          'not report back or be steered',
      };
    }
    return { ok: true, caller, callerSdkId, adapter, host };
  }

  /** Request-independent checks and same-branch deduplication. */
  private guardStart(
    request: SessionChildStartRequest,
  ): StartGuardPass | SessionChildStartResult {
    const eligibility = this.checkStartEligibility(request.callerSessionId);
    if (!eligibility.ok)
      return this.refuseStart(eligibility.code, eligibility.reason);
    const { caller, callerSdkId, adapter, host } = eligibility;
    const root = this.resolveRoot();
    if (typeof root !== 'string') return root;
    // Task-bearing retries must pass carrier validation before joining a
    // same-branch start. provisionAndStart repeats the lookup after validation.
    const existing =
      request.taskFolder === undefined &&
      request.taskId === undefined &&
      !request.attachToSessionId &&
      this.existingStart(
        [caller, callerSdkId],
        request.branch?.trim() ?? '',
        root,
      );
    if (existing && existing.startup?.kind !== 'reconciliation-required') {
      this.log(
        `start for ${caller} on ${existing.branch} returns existing child ${existing.childSessionId}`,
      );
      return {
        ok: true,
        child: this.snapshotOf(existing),
        alreadyExists: true,
      };
    }
    const settings = readSessionChildSettings(this.workspace);
    return {
      ok: true,
      caller,
      permissionLevel: this.callerPermissionLevel(caller),
      adapter,
      host,
      settings,
    };
  }

  /**
   * A pending or live child of this caller on `branch` (TASK_2026_932 E2): a
   * retried start after a client timeout gets that child, not a second one.
   */
  private existingStart(
    callerIds: readonly (string | undefined)[],
    branch: string,
    root: string,
  ): SessionChildRecord | undefined {
    if (!branch) return undefined;
    return [
      ...this.registry.pendingOf(callerIds),
      ...this.registry.childrenOf(callerIds).filter((c) => !c.terminalStatus),
    ].find(
      (record) =>
        record.branch === branch &&
        normalizeWorkspaceRoot(record.workspaceRoot) ===
          normalizeWorkspaceRoot(root),
    );
  }

  /**
   * Register accepted starts after argument checks, before admission or side effects.
   */
  private async provisionAndStart(
    request: SessionChildStartRequest,
    guard: StartGuardPass,
    reuse?: SessionChildRecord,
  ): Promise<SessionChildStartResult> {
    const childTabId = reuse?.childSessionId ?? SessionId.create();
    const root = this.resolveRoot();
    if (typeof root !== 'string') return root;

    const branch = request.branch?.trim() ?? '';
    const task = request.task?.trim() ?? '';
    if (!task) return this.refuseStart('invalid-arguments', 'task is empty');
    if (!branch)
      return this.refuseStart('invalid-arguments', 'branch is empty');

    // The path the provisioner will create: the same deterministic function,
    // so task folder and deliverables are checked before any git work.
    const pi = AgentSpawnEnvironment.piCall;
    const plannedPath = pi
      ? await plannedPiFolder(root, branch)
      : resolveWorktreePath(root, branch);
    if (pi) this.checkPiStart(pi, guard.caller, plannedPath, task);
    if (request.attachToSessionId && !request.taskId) {
      return this.refuseStart(
        'invalid-arguments',
        'attachToSessionId requires taskId',
      );
    }
    const paths = resolveChildPaths(plannedPath, request);
    if (!paths.ok) return this.refuseStart('invalid-arguments', paths.detail);

    if (
      request.taskId !== undefined &&
      !/^[A-Za-z0-9_-]+$/.test(request.taskId)
    ) {
      return this.refuseStart(
        'invalid-arguments',
        'taskId has an invalid form',
      );
    }
    const joinExisting = () => {
      const existing =
        !request.attachToSessionId &&
        this.existingStart(
          [guard.caller, this.sdkIdOf(guard.caller)],
          branch,
          root,
        );
      if (!existing || existing === reuse) return undefined;
      if (pi) throw new Error('Pi start resolved to an existing child');
      const joined: Extract<SessionChildStartResult, { ok: true }> = {
        ok: true,
        child: this.snapshotOf(existing),
        alreadyExists: true,
      };
      if (existing.startup?.kind !== 'reconciliation-required')
        return this.joinPendingStart(joined);
      const id = existing.childSessionId;
      const pending = this.recoveringStarts.get(id);
      if (pending) return pending;
      const recovery = this.recoverStart(
        existing,
        request,
        guard,
        joined,
      ).finally(() => {
        this.recoveringStarts.delete(id);
      });
      this.recoveringStarts.set(id, recovery);
      return recovery;
    };

    // A fresh checkout comes from baseRef and may lack the caller's uncommitted
    // task. Check the scoped source workspace before Git. Attach checks the
    // existing canonical worktree instead, including tasks created there.
    if (!request.attachToSessionId && (request.taskFolder || request.taskId)) {
      const error = await childTaskError(root, request);
      if (error) return this.refuseStart('invalid-arguments', error);
      const existing = joinExisting();
      if (existing) return existing;
    }

    const skillPrompts: string[] = [];
    const resolvedSkills: { name: string; text: string }[] = [];
    for (const skill of request.skills ?? request.phase?.skills ?? []) {
      if (skill.text !== undefined) {
        skillPrompts.push(`Skill ${skill.name}:\n${skill.text}`);
        resolvedSkills.push({ name: skill.name, text: skill.text });
        continue;
      }
      if (!skill.path?.trim()) {
        return this.refuseStart(
          'invalid-arguments',
          `Skill ${skill.name} delivery unavailable: no text or path was provided`,
        );
      }
      let skillPath: string | undefined;
      try {
        skillPath = resolveWorkspaceSkillPath(root, skill.path);
      } catch (error: unknown) {
        // degradation-audit: reported - the skill path refusal is returned to the caller.
        return this.refuseStart('invalid-arguments', errorMessage(error));
      }
      if (!skillPath) {
        return this.refuseStart(
          'invalid-arguments',
          `Skill ${skill.name} delivery unavailable: file not found`,
        );
      }
      try {
        const text = await readFile(skillPath, 'utf8');
        skillPrompts.push(`Skill ${skill.name}:\n${text}`);
        resolvedSkills.push({ name: skill.name, text });
      } catch (error: unknown) {
        return this.refuseStart(
          'invalid-arguments',
          `Skill ${skill.name} delivery unavailable: cannot read ${skillPath}: ${errorMessage(error)}`,
        );
      }
    }

    if (this.disposed)
      return this.refuseStart(
        'chat-runtime-unavailable',
        'the host is shutting down',
      );
    if (!guard.adapter.isSessionActive(guard.caller))
      return this.refuseStart(
        'unattributed-caller',
        'The parent session ended before the child was admitted.',
      );
    // Another start may have registered while we were reading skills.
    const existing = joinExisting();
    if (existing) return existing;
    if (!reuse && this.startupRecords.size >= SESSION_CHILD_START_LIMIT)
      return this.refuseStart(
        'cap-reached',
        'The host startup history is full. Resolve pending reconciliation before starting another child.',
      );

    if (pi) this.checkPiStart(pi, guard.caller, plannedPath, task);
    const record =
      reuse ??
      this.registry.addPending(
        this.pendingRecordOf(childTabId, request, guard, {
          root,
          branch,
          task,
          plannedPath,
          paths,
        }),
      );
    const admission: StartAdmission = {
      controller: new AbortController(),
      slot: new SessionSlotTicket(childTabId),
      memory: new SessionMemoryTicket(childTabId),
      returnedQueued: false,
    };
    this.admissions.set(childTabId, admission);
    const slotReady = this.slotAdmission.wait(admission.slot);
    let publishQueued: (result: SessionChildStartResult) => void = () =>
      undefined;
    const queuedResult = new Promise<SessionChildStartResult>((resolve) => {
      publishQueued = resolve;
    });
    const queue = async (reason: 'slot' | 'memory', detail: string) => {
      if (pi) {
        try {
          this.checkPiStart(pi, guard.caller, plannedPath, task);
        } catch (error) {
          // degradation-audit: reported — cancelAdmission saves the refusal reason for runAcceptedStart to surface.
          this.cancelAdmission(admission, errorMessage(error));
          return;
        }
      }
      const saved = this.setStartup(record, { kind: 'queued', reason, detail });
      const child = this.snapshotOf(record);
      if (await saved) {
        admission.returnedQueued = true;
        publishQueued({ ok: true, child });
      } else {
        admission.persistenceFailed = true;
        this.cancelAdmission(
          admission,
          'Could not persist the child startup record.',
        );
      }
    };
    const run = this.runAcceptedStart(
      record,
      request,
      guard,
      { root, branch, task, paths, skillPrompts, resolvedSkills },
      admission,
      slotReady,
      queue,
    ).finally(() => {
      this.admissions.delete(childTabId);
      this.pendingStarts.delete(childTabId);
      this.queuedStartListeners.delete(childTabId);
    });
    this.pendingStarts.set(childTabId, run);
    return Promise.race([run, queuedResult]);
  }

  private async recoverStart(
    existing: SessionChildRecord,
    request: SessionChildStartRequest,
    guard: StartGuardPass,
    joined: Extract<SessionChildStartResult, { ok: true }>,
  ): Promise<SessionChildStartResult> {
    if (this.pendingStarts.has(existing.childSessionId))
      return this.joinPendingStart(joined);
    const controller = new AbortController();
    this.recoveryControllers.add(controller);
    const timeoutDetail =
      'Session waited for the repository checkout lease during recovery and timed out';
    const deadline = setTimeout(
      () => controller.abort(),
      guard.settings.spawnQueueTimeoutMs,
    );
    deadline.unref?.();
    let outcome;
    try {
      outcome = await this.provisioner.reconcile(
        existing.workspaceRoot,
        existing.branch,
        existing.childSessionId,
        controller.signal,
        () => clearTimeout(deadline),
      );
    } catch (error: unknown) {
      // degradation-audit: reported — log unexpected reconciliation errors and preserve the retryable start.
      if (!controller.signal.aborted)
        this.log(
          `Child checkout reconciliation failed: ${errorMessage(error)}`,
        );
      outcome = { kind: 'liveness-unknown' as const };
    } finally {
      clearTimeout(deadline);
      this.recoveryControllers.delete(controller);
    }
    if (controller.signal.aborted) {
      return {
        ok: false,
        refusal: 'session-start-failed',
        detail: this.disposed ? 'the host is shutting down' : timeoutDetail,
        childSessionId: existing.childSessionId,
      };
    }
    if (outcome.kind === 'complete') {
      const started = await this.provisionAndStart(request, guard, existing);
      return started.ok ? { ...started, alreadyExists: true } : started;
    }
    if (
      outcome.kind === 'liveness-unknown' ||
      (outcome.kind === 'incomplete' && !outcome.cleaned)
    )
      return this.joinPendingStart(joined);
    const detail = 'The previous checkout stopped before completion.';
    const rollback =
      outcome.kind === 'incomplete' ? outcome.rollback : undefined;
    const state: SessionChildStartupState = {
      kind: 'failed',
      detail,
      refusal: 'worktree-failed',
      rollback,
    };
    const ended = this.registry.finishPending(
      existing.childSessionId,
      'failed',
      detail,
      { ...existing, startup: state },
      rollback,
    );
    if (ended) await this.setStartup(ended, state);
    return this.provisionAndStart(request, guard);
  }

  private async runAcceptedStart(
    record: SessionChildRecord,
    request: SessionChildStartRequest,
    guard: StartGuardPass,
    prepared: PreparedStart & {
      readonly skillPrompts: readonly string[];
      readonly resolvedSkills: readonly { name: string; text: string }[];
    },
    admission: StartAdmission,
    slotReady: Promise<void>,
    queue: (reason: 'memory' | 'slot', detail: string) => Promise<void>,
  ): Promise<SessionChildStartResult> {
    const id = record.childSessionId;
    let result: SessionChildStartResult;
    let timedOut = false;
    try {
      if (admission.slot.waiting)
        void queue('slot', 'Waiting for a child session slot to become free.');
      await slotReady;
      admission.slot.admitted();
      const reservation = admission.slot.reservation;
      if (!reservation)
        throw new Error('Slot admission completed without a reservation');
      if (admission.cancelled) throw new Error(admission.cancelled);
      const memoryReady = this.memoryAdmission.wait(admission.memory);
      if (admission.memory.waiting)
        void queue(
          'memory',
          'Waiting for free memory to reach the configured threshold.',
        );
      await memoryReady;
      admission.memory.admitted();
      if (admission.cancelled) throw new Error(admission.cancelled);
      if (
        !(await this.setStartup(record, {
          kind: 'provisioning',
          stage: 'routing',
        }))
      ) {
        admission.persistenceFailed = true;
        throw new Error('Could not persist the child startup record.');
      }
      if (admission.persistenceFailed)
        throw new Error('Could not persist the child startup record.');
      result = await this.routeAndStart(
        id,
        request,
        { ...guard, reservation },
        prepared,
        admission,
      );
    } catch (error: unknown) {
      const detail = errorMessage(error);
      timedOut = admission.slot.didTimeOut || admission.memory.didTimeOut;
      result = this.refuseStart('session-start-failed', detail);
    } finally {
      admission.slot.admitted();
      admission.memory.admitted();
      const reservation = admission.slot.reservation;
      if (reservation) {
        this.releaseAttachClaim(reservation);
        this.registry.release(reservation);
      }
      this.slotAdmission.wake();
      this.memoryAdmission.wake();
    }
    if (result.ok) {
      await this.removeStartup(id);
      const listener = this.queuedStartListeners.get(id);
      try {
        const child = this.registry.get(id);
        listener?.(child ? this.snapshotOf(child) : result.child);
      } catch (error: unknown) {
        // degradation-audit: reported - notification failure does not undo a started child.
        this.log(`Queued worktree notification failed: ${errorMessage(error)}`);
      }
      const child = this.registry.get(id);
      return child ? { ...result, child: this.snapshotOf(child) } : result;
    }
    if (
      record.startup?.kind === 'reconciliation-required' &&
      !result.rollback &&
      !result.reconciliationRequired
    ) {
      await this.setStartup(record, record.startup);
      return { ...result, childSessionId: id };
    }
    const detail =
      admission.cancelled ?? admission.leaseTimeout ?? result.detail;
    const status = admission.persistenceFailed
      ? 'failed'
      : admission.cancelled
        ? 'stopped'
        : timedOut || admission.leaseTimeout
          ? 'timed-out'
          : 'failed';
    const latest = this.startupRecords.get(id) ?? record;
    if (result.reconciliationRequired) {
      // Provider setup may already have promoted the pending entry. Restore
      // it so a retry can use the same checkout owner after failed rollback.
      this.registry.returnToPending(latest);
      await this.setStartup(latest, {
        kind: 'reconciliation-required',
        detail: result.detail,
        worktree: result.reconciliationRequired,
        rollback: result.rollback,
      });
    } else {
      const state: SessionChildStartupState = {
        kind: 'failed',
        detail,
        refusal: result.refusal,
        rollback: result.rollback,
      };
      const ended = this.registry.finishPending(
        id,
        status,
        detail,
        { ...latest, startup: state },
        result.rollback,
      );
      if (ended && this.registry.get(id)) {
        admission.terminal = ended;
        await this.setStartup(ended, state);
        if (admission.returnedQueued && this.registry.get(id) === ended)
          await this.settle(
            id,
            status === 'timed-out' ? 'timeout' : 'failed',
            detail,
            Date.now(),
          );
      }
    }
    return {
      ...result,
      detail: result.reconciliationRequired ? result.detail : detail,
      childSessionId: id,
    };
  }

  /**
   * A retried start that found an existing child. When that child is still a
   * pending start, the retry waits for it and returns its real result, so a
   * start that fails later is not reported as started (review M3).
   */
  private async joinPendingStart(
    existing: Extract<SessionChildStartResult, { ok: true }>,
  ): Promise<SessionChildStartResult> {
    const run = this.pendingStarts.get(existing.child.childSessionId);
    if (
      existing.child.status === 'queued' &&
      this.admissions.get(existing.child.childSessionId)?.returnedQueued
    )
      return existing;
    if (existing.child.startup?.kind === 'reconciliation-required')
      return {
        ok: false,
        refusal: 'worktree-failed',
        detail: existing.child.startup.detail,
        childSessionId: existing.child.childSessionId,
        reconciliationRequired: existing.child.startup.worktree,
        rollback: existing.child.startup.rollback,
      };
    if (!run) return existing;
    const settled = await run;
    return settled.ok ? { ...settled, alreadyExists: true } : settled;
  }

  private pendingRecordOf(
    childTabId: string,
    request: SessionChildStartRequest,
    guard: StartGuardPass,
    start: PreparedStart & { readonly plannedPath: string },
  ): SessionChildRecord {
    const parentSdkSessionId = this.sdkIdOf(guard.caller);
    return {
      childSessionId: childTabId,
      parentSessionId: guard.caller,
      ...(parentSdkSessionId ? { parentSdkSessionId } : {}),
      ...(AgentSpawnEnvironment.piCall?.card && {
        piInstruction: piChildStartReceipt(AgentSpawnEnvironment.piCall.card),
      }),
      label: request.label?.trim() || start.branch,
      ...(request.taskId ? { taskId: request.taskId } : {}),
      branch: start.branch,
      baseRef: request.baseRef?.trim() ?? '',
      workspaceRoot: start.root,
      worktreePath: start.plannedPath,
      ...(start.paths.taskFolder ? { taskFolder: start.paths.taskFolder } : {}),
      deliverables: start.paths.deliverables,
      subagentPtahTools: 'unavailable',
      startedAt: new Date().toISOString(),
      turnsSettled: 0,
      reportsDelivered: 0,
      reportsRefused: 0,
      task: start.task,
    };
  }

  /** Model route, worktree, registry record and host start of a pending child. */
  private async routeAndStart(
    childTabId: string,
    request: SessionChildStartRequest,
    guard: ReservedStart,
    {
      root,
      branch,
      task,
      paths,
      skillPrompts,
      resolvedSkills,
    }: PreparedStart & {
      readonly skillPrompts: readonly string[];
      readonly resolvedSkills: readonly { name: string; text: string }[];
    },
    admission: StartAdmission,
  ): Promise<SessionChildStartResult> {
    // A limited child needs a saved limit, or a restart would give it the
    // user's mode. Without a store the start is refused before any worktree
    // or session exists. A yolo child has no limit to save.
    if (!this.metadataStore && guard.permissionLevel !== 'yolo') {
      return this.refuseStart(
        'session-start-failed',
        'this host cannot save the limit of a limited child session',
      );
    }
    // After the cheap argument checks, still before any git work: a refused
    // model leaves no worktree, branch or registry record behind.
    const resolution = await resolveChildSettings(
      guard.host,
      this.lookupChildSettingRouter(),
      request,
      root,
      guard.caller,
      task,
      branch,
      this.logger,
    );
    if (!resolution.ok)
      return this.refuseStart(resolution.code, resolution.detail);
    const {
      model: resolvedModel,
      effort: resolvedEffort,
      modelSource,
      effortSource,
      settingReason,
    } = resolution;

    const pi = AgentSpawnEnvironment.piCall;
    let checkPi: (() => void) | undefined;
    if (pi) {
      const folder = await plannedPiFolder(root, branch);
      const route = await this.preparePiStart(
        guard.caller,
        root,
        folder,
        resolvedModel,
      );
      checkPi = () =>
        this.checkPiStart(
          pi,
          guard.caller,
          folder,
          task,
          route,
          resolvedEffort,
        );
      checkPi();
    }
    const beforeProvision = admission.cancelled;
    if (beforeProvision)
      return this.refuseStart('session-start-failed', beforeProvision);
    if (this.disposed)
      return this.refuseStart(
        'session-start-failed',
        'host disposed before start',
      );
    const startupRecord = this.startupRecords.get(childTabId);
    if (!startupRecord) throw new Error('Child startup record is missing');
    let provisioned;
    if (request.attachToSessionId) {
      // Real paths close the symlink gap between a registered path and the
      // deterministic path a fresh start would otherwise create.
      let canonical: string;
      try {
        canonical = await realpath(resolveWorktreePath(root, branch));
      } catch {
        return this.refuseStart(
          'branch-exists',
          `attach found no worktree for branch "${branch}" in this workspace (it was removed, or the branch differs from the target child's branch)`,
        );
      }
      const check = this.registry.checkAttachTarget(
        request.attachToSessionId,
        request.taskId ?? '',
        branch,
        canonical,
        [guard.caller, this.sdkIdOf(guard.caller)],
      );
      if (!check.ok) {
        return this.refuseStart(
          'branch-exists',
          `attach requires a registered child with the same taskId, canonical worktree and branch (${ATTACH_REFUSAL_TEXT[check.reason]})`,
        );
      }
      // degradation-audit: reported - an unresolvable registered path never
      // equals the canonical path, so the start is refused with the reason below.
      if (
        (await realpath(check.record.worktreePath).catch(() => '')) !==
        canonical
      ) {
        return this.refuseStart(
          'branch-exists',
          `attach requires a registered child with the same taskId, canonical worktree and branch (${ATTACH_REFUSAL_TEXT['worktree-differs']})`,
        );
      }
      const error = await childTaskError(canonical, request);
      if (error) return this.refuseStart('branch-exists', error);

      // Only this fallback takes the per-worktree claim and refuses a live
      // occupant. An attach to a record with the same recorded task id is the
      // parent's explicit request for one more session of that task in the
      // worktree, also while the target child is live, so it does not
      // serialize on the claim.
      if (check.taskUnrecorded) {
        const taskId = request.taskId ?? '';
        // The wait above let the registry change. Decide on the current
        // state, then claim the worktree in the same synchronous step, so
        // one worktree never gets two coordinators from this fallback.
        const current = this.registry.checkAttachTarget(
          request.attachToSessionId,
          taskId,
          branch,
          canonical,
          [guard.caller, this.sdkIdOf(guard.caller)],
        );
        if (!current.ok) {
          return this.refuseStart(
            'branch-exists',
            `attach requires a registered child with the same taskId, canonical worktree and branch (${ATTACH_REFUSAL_TEXT[current.reason]})`,
          );
        }
        // A record that is not ended is a child that starts or works. An
        // ended record can still have an active session: the user can resume
        // an ended child from its tab, and the record stays ended.
        const occupied = this.registry
          .listByCwd(canonical)
          .some(
            (record) =>
              !record.terminalStatus || this.activeIdOf(record) !== null,
          );
        if (this.attachClaims.has(canonical) || occupied) {
          return this.refuseStart(
            'branch-exists',
            `a live session already works in worktree ${canonical}; stop it before you attach a new child to a worktree whose child has no recorded task`,
          );
        }
        this.attachClaims.add(canonical);
        this.attachClaimByReservation.set(guard.reservation, canonical);
      }
      await this.setStartup(startupRecord, {
        kind: 'provisioning',
        stage: 'checkout',
      });
      provisioned = await this.provisioner.attach(root, branch, canonical);
    } else {
      await this.setStartup(startupRecord, {
        kind: 'queued',
        reason: 'slot',
        detail: 'Waiting for the repository checkout lease.',
      });
      const deadline = setTimeout(() => {
        admission.leaseTimeout =
          'Session waited for the repository checkout lease and timed out';
        admission.controller.abort();
      }, guard.settings.spawnQueueTimeoutMs);
      deadline.unref?.();
      const signal = admission.controller.signal;
      const clearDeadline = () => clearTimeout(deadline);
      if (signal.aborted) clearDeadline();
      else signal.addEventListener('abort', clearDeadline, { once: true });
      try {
        provisioned = await this.provisioner.create(
          root,
          branch,
          request.baseRef,
          signal,
          () => {
            clearDeadline();
            void this.setStartup(startupRecord, {
              kind: 'provisioning',
              stage: 'checkout',
            });
          },
          childTabId,
          ...(checkPi ? [checkPi] : []),
        );
      } finally {
        clearDeadline();
        signal.removeEventListener('abort', clearDeadline);
      }
    }
    if (!provisioned.ok) {
      this.log(`start refused (${provisioned.refusal}): ${provisioned.detail}`);
      return {
        ok: false,
        refusal: provisioned.refusal,
        detail: provisioned.detail,
        ...('rollback' in provisioned && provisioned.rollback
          ? { rollback: provisioned.rollback }
          : {}),
        ...('reconciliationRequired' in provisioned &&
        provisioned.reconciliationRequired
          ? { reconciliationRequired: provisioned.reconciliationRequired }
          : {}),
      };
    }
    // Stamped after `git worktree add` returned: every checked-out file is
    // older, so it never reads as this child's deliverable.
    const startedAt = new Date().toISOString();
    const { worktree } = provisioned;
    const afterProvision = admission.cancelled ?? admission.leaseTimeout;
    if (afterProvision) return this.failAfterCheckout(worktree, afterProvision);
    let canonicalWorktreePath: string;
    try {
      canonicalWorktreePath = await realpath(worktree.worktreePath);
    } catch (error: unknown) {
      // degradation-audit: reported - a vanished worktree is rolled back and refused.
      return this.failAfterCheckout(
        worktree,
        `Could not resolve the child worktree: ${errorMessage(error)}`,
      );
    }
    const taskId =
      request.taskId ?? (paths.taskFolder && basename(paths.taskFolder));
    if (!request.attachToSessionId && taskId) {
      const error = await childTaskError(canonicalWorktreePath, request);
      if (error) {
        return this.failAfterCheckout(
          worktree,
          `The new worktree (from baseRef) has no valid task.md for ${taskId}; commit the task to the baseRef/branch you start from (or attach to the worktree that holds it) and retry.`,
        );
      }
    }

    const parentSdkSessionId = this.sdkIdOf(guard.caller);
    const label = request.label?.trim() || branch;
    let receipt: SessionChildRecord['piInstruction'];
    try {
      if (pi?.card) receipt = piChildStartReceipt(pi.card);
    } catch {
      return this.failAfterCheckout(
        worktree,
        'The approved child receipt is invalid.',
      );
    }
    const effectiveModel = receipt?.model ?? resolvedModel;
    const record: SessionChildRecord = {
      ...(receipt && { piInstruction: receipt }),
      childSessionId: childTabId,
      parentSessionId: guard.caller,
      ...(parentSdkSessionId ? { parentSdkSessionId } : {}),
      label,
      ...(effectiveModel ? { model: effectiveModel } : {}),
      ...(resolvedEffort ? { effort: resolvedEffort } : {}),
      modelSource,
      effortSource,
      ...(settingReason ? { settingReason } : {}),
      ...(request.taskId ? { taskId: request.taskId } : {}),
      branch,
      baseRef: worktree.baseSha,
      workspaceRoot: root,
      worktreePath: canonicalWorktreePath,
      ...(paths.taskFolder ? { taskFolder: paths.taskFolder } : {}),
      deliverables: paths.deliverables,
      subagentPtahTools: 'unavailable',
      startedAt,
      turnsSettled: 0,
      reportsDelivered: 0,
      reportsRefused: 0,
      task,
      ...(request.phase
        ? {
            phaseKind: request.phase.kind,
            phaseDisallowedTools: [
              ...request.phase.toolProfile.disallowedTools,
            ],
          }
        : {}),
    };

    const runtime: ChildRuntime = {
      lineageId: childTabId,
      worktree,
      policy: this.policyFor(
        guard.settings,
        label,
        worktree.worktreePath,
        guard.caller,
        branch,
        guard.permissionLevel,
      ),
      settings: guard.settings,
      permissionLevel: guard.permissionLevel,
      model: resolvedModel,
      effort: resolvedEffort,
      succeeding: false,
      stopping: false,
      settledTurns: new Map(),
    };
    try {
      await this.setStartup(
        { ...record, startedAt: startupRecord.startedAt },
        { kind: 'provisioning', stage: 'provider' },
      );
      if (admission.cancelled)
        return await this.failStart(childTabId, runtime, admission.cancelled);
      this.registry.add(record, guard.reservation);
      this.runtimes.set(childTabId, runtime);
      runtime.releasePolicy = this.registerPolicy(childTabId, runtime);
      await this.retainMcpRoot(childTabId, runtime, worktree.worktreePath);
      const beforeHostStart =
        admission.cancelled ??
        (this.runtimes.get(childTabId) !== runtime
          ? 'child runtime released before start'
          : undefined);
      if (beforeHostStart)
        return await this.failStart(childTabId, runtime, beforeHostStart);
      if (this.disposed)
        return await this.failStart(
          childTabId,
          runtime,
          'host disposed before start',
        );

      const contract = renderSessionChildContract({
        parentLabel: `session ${guard.caller}`,
        label,
        branch,
        worktreePath: worktree.worktreePath,
        bashAllowlist: guard.settings.bashAllowlist,
        denyWindowMs: guard.settings.permissionDenyWindowMs,
        ...(guard.permissionLevel
          ? { permissionLevel: guard.permissionLevel }
          : {}),
        ...(paths.taskFolder ? { taskFolder: paths.taskFolder } : {}),
        deliverables: paths.deliverables,
      });
      const stored = this.registry.get(childTabId) ?? record;
      admission.providerInvoked = true;
      const outcome = await this.startOnHost(
        guard.host,
        {
          tabId: childTabId,
          workspaceRoot: root,
          // The approval names the real path.
          worktreePath: pi ? canonicalWorktreePath : worktree.worktreePath,
          prompt: composeSessionChildPrompt(
            contract,
            [...(!request.phase ? skillPrompts : []), task]
              .filter(Boolean)
              .join('\n\n'),
          ),
          descriptor: this.descriptorOf(stored),
          sessionName: label,
          ...(guard.permissionLevel
            ? { permissionLevel: guard.permissionLevel }
            : {}),
          ...(resolvedModel ? { model: resolvedModel } : {}),
          ...(resolvedEffort ? { effort: resolvedEffort } : {}),
          ...(request.phase
            ? { phase: { ...request.phase, skills: resolvedSkills } }
            : {}),
        },
        pi,
      );
      const afterHostStart = admission.cancelled;
      if (
        afterHostStart &&
        (!outcome.started ||
          (await this.interruptInBackground(childTabId, 'cancelled-startup')))
      ) {
        return await this.failStart(childTabId, runtime, afterHostStart);
      }
      if (!outcome.started) {
        return await this.failStart(
          childTabId,
          runtime,
          outcome.error,
          outcome.accountRefusal,
        );
      }
      if (outcome.toolProfileApplied === true) {
        this.registry.update(childTabId, { toolProfileApplied: true });
      }

      this.levelFollower.reconcile(childTabId, 'new');
      this.armRuntimeCap(runtime, childTabId);
      this.armFirstTurnWatchdog(runtime, childTabId);
      if (worktree.childStartId) {
        // degradation-audit: reported — log the failure and preserve the checkout journal for diagnosis.
        await this.provisioner
          .commitCheckout(worktree)
          .catch((error: unknown) => {
            this.log(
              `Completed child checkout journal could not be cleared: ${errorMessage(error)}`,
            );
          });
      }
      this.log(
        `started ${childTabId} (${label}) for ${guard.caller} on ${branch} in ` +
          `${worktree.worktreePath}; tab announced: ${outcome.uiAnnounced}`,
      );
      const live = this.registry.get(childTabId) ?? stored;
      return { ok: true, child: this.snapshotOf(live) };
    } catch (error: unknown) {
      // degradation-audit: reported - an unexpected failure after the
      // worktree exists is rolled back and returned as `session-start-failed`
      // with the per-step table.
      return await this.failStart(childTabId, runtime, errorMessage(error));
    }
  }

  /** The parent root, inside the open folders. */
  private resolveRoot(): string | StartRefusal {
    let root: string | undefined;
    try {
      root = this.environment.scopedWorkspaceRoot();
    } catch (error: unknown) {
      // degradation-audit: reported - the caller declared a workspace this
      // host does not have open; refused by name as `no-workspace`.
      return this.refuseStart('no-workspace', errorMessage(error));
    }
    if (!root) {
      return this.refuseStart('no-workspace', 'no workspace folder is open');
    }
    if (!isPathWithinRoots(root, this.workspace.getWorkspaceFolders())) {
      return this.refuseStart(
        'no-workspace',
        `the workspace root ${root} is not inside an open folder`,
      );
    }
    return root;
  }

  private async startOnHost(
    host: IChildChatSessionHost,
    input: Parameters<IChildChatSessionHost['startChildSession']>[0],
    pi?: PiLaneCall,
  ): Promise<
    ChildChatSessionStartOutcome & {
      readonly accountRefusal?: ProviderAccountPortRefusal;
    }
  > {
    try {
      const runtime = this.runtimes.get(input.tabId);
      if (runtime) runtime.firstInput ??= input;
      const row = this.registry.get(input.tabId);
      if (!pi && row && 'piInstruction' in row)
        throw new Error('Pi child restart requires approval');
      if (pi) {
        const guardedHost: PiChildHost = host;
        if (!row || !guardedHost.startApprovedChild)
          throw new Error('Pi child launch unavailable');
        const check = (route?: PiChildRoute) => {
          const live = this.registry.get(input.tabId);
          if (
            !live ||
            live.terminalStatus ||
            live.task !== row.task ||
            live.worktreePath !== input.worktreePath ||
            input.permissionLevel !== pi.card?.effectiveMode ||
            live.parentSessionId !== row.parentSessionId
          )
            throw new Error('Pi child launch policy changed');
          this.checkPiStart(
            pi,
            SessionId.from(row.parentSessionId),
            input.worktreePath,
            row.task,
            route,
            input.effort,
          );
        };
        check();
        return await guardedHost.startApprovedChild(input, check);
      }
      return await host.startChildSession(input);
    } catch (error: unknown) {
      // degradation-audit: reported - a throwing host is the same outcome as
      // `started: false`: the caller rolls back and reports the reason.
      return { started: false, error: errorMessage(error) };
    }
  }

  private async retainMcpRoot(
    childTabId: string,
    runtime: ChildRuntime,
    worktreePath: string,
  ): Promise<void> {
    if (!this.rootRegistrar) {
      this.log(
        `${childTabId}: no MCP root registrar; subagent Ptah tools unavailable`,
      );
      return;
    }
    try {
      const retention = await this.rootRegistrar.retainRoot(worktreePath);
      if (retention.registered) {
        if (this.runtimes.get(childTabId) !== runtime) {
          await this.releaseMcpRoot(worktreePath);
          return;
        }
        runtime.mcpRoot = worktreePath;
        this.registry.update(childTabId, { subagentPtahTools: 'available' });
      } else {
        this.log(
          `${childTabId}: MCP root not retained (${retention.reason ?? 'no reason given'}); ` +
            'subagent Ptah tools unavailable',
        );
      }
    } catch (error: unknown) {
      // degradation-audit: optional-capability - the child still starts; its
      // status reports subagent Ptah tools as unavailable.
      this.log(`${childTabId}: MCP root retain failed: ${errorMessage(error)}`);
    }
  }

  /** Reverse rollback of everything this start created, every step reported. */
  private async failStart(
    childTabId: string,
    runtime: ChildRuntime,
    error: string,
    accountRefusal?: ProviderAccountPortRefusal,
  ): Promise<SessionChildStartResult> {
    this.log(`start of ${childTabId} failed: ${error}; rolling back`);
    const rollback: SessionChildRollbackStep[] = [];
    this.clearTimers(runtime);
    if (runtime.mcpRoot) {
      rollback.push(await this.releaseMcpRoot(runtime.mcpRoot));
      runtime.mcpRoot = undefined;
    }
    if (runtime.releasePolicy) {
      runtime.releasePolicy();
      runtime.releasePolicy = undefined;
      rollback.push({ step: 'release-policy', ok: true });
    }
    this.runtimes.delete(childTabId);
    const linked = this.registry.get(childTabId) !== undefined;
    const checkoutRollback =
      runtime.worktree.owned === false
        ? []
        : await this.provisioner.rollback(runtime.worktree);
    rollback.push(
      {
        step: 'remove-link',
        ok: linked,
        ...(linked ? {} : { detail: 'the child link was never recorded' }),
      },
      ...checkoutRollback,
    );
    for (const step of rollback) {
      this.log(`rollback ${step.step}: ${rollbackStepOutcome(step)}`);
    }
    return {
      ok: false,
      refusal: 'session-start-failed',
      detail: error,
      ...(accountRefusal ? { accountRefusal } : {}),
      ...this.checkoutReconciliation(runtime.worktree, checkoutRollback),
      rollback,
    };
  }

  private checkoutReconciliation(
    worktree: ChildWorktree,
    rollback: readonly SessionChildRollbackStep[],
  ) {
    if (!worktree.childStartId || !rollback.some((step) => !step.ok)) return {};
    const { branch, worktreePath, baseSha } = worktree;
    return { reconciliationRequired: { branch, worktreePath, baseSha } };
  }

  private async failAfterCheckout(
    worktree: ChildWorktree,
    detail: string,
  ): Promise<SessionChildStartResult> {
    const rollback =
      worktree.owned === false ? [] : await this.provisioner.rollback(worktree);
    return {
      ok: false,
      refusal: 'session-start-failed',
      detail,
      rollback,
      ...this.checkoutReconciliation(worktree, rollback),
    };
  }

  /* ------------------------------------------------------------------------
   * send / status / read / stop
   * ---------------------------------------------------------------------- */

  private piControlCard(
    action: 'stop' | 'close',
    query: SessionChildCloseQuery,
  ): PiInstruction {
    const caller = SessionId.safeParse(query.callerSessionId);
    const mode = caller && this.callerPermissionLevel(caller);
    const owned = this.resolveOwned(
      query.callerSessionId,
      query.childSessionId,
      false,
    );
    const child =
      this.ownedPending(query.callerSessionId, query.childSessionId) ??
      (owned.ok ? owned.child : undefined);
    if (!mode || !child) throw new Error('Pi child control unavailable');
    return {
      action,
      target: 'child session',
      targetId: child.childSessionId,
      childGeneration: this.registry.childGeneration(child.childSessionId),
      folder: child.worktreePath,
      instruction:
        action === 'stop'
          ? 'Stop this child session'
          : 'Close this child session',
      effectiveMode: mode,
      network: false,
      separateLaneSpending: false,
    };
  }

  private checkPiControl(
    action: 'stop' | 'close',
    query: SessionChildCloseQuery,
  ) {
    const pi = AgentSpawnEnvironment.piCall;
    if (!pi) return;
    const card = piInstruction(pi, action);
    const live = this.piControlCard(action, query);
    if (
      query.callerSessionId !== pi.ownerId ||
      card.childGeneration !== live.childGeneration ||
      card.targetId !== live.targetId ||
      card.folder !== live.folder ||
      card.effectiveMode !== live.effectiveMode ||
      live.effectiveMode !== pi.chatMode ||
      ('followHandoff' in query && query.followHandoff)
    )
      throw new Error('Pi child control changed after approval');
    AgentSpawnEnvironment.consumePiInstruction(pi);
  }

  /** Resolve the same host route used by start and send before Gate prompts. */
  async previewPiChild(
    request:
      | SessionChildStartRequest
      | SessionChildSendRequest
      | (SessionChildCloseQuery & { action: 'stop' | 'close' }),
  ): Promise<PiInstruction> {
    if ('action' in request) return this.piControlCard(request.action, request);
    const host = this.piChildHost();
    if (!host?.piChildRoute) {
      if (!('childSessionId' in request))
        throw this.piStartFailure('route-unavailable');
      throw new Error('Pi child route unavailable');
    }
    if ('childSessionId' in request) {
      this.requirePiIdleSend(request.mode);
      const owned = this.resolveOwned(
        request.callerSessionId,
        request.childSessionId,
        false,
      );
      if (!owned.ok || owned.child.terminalStatus || !this.adapter)
        throw new Error('Pi child delivery unavailable');
      const id = this.activeIdOf(owned.child);
      const route =
        id && host.piChildRoute(owned.caller, id, owned.child.model);
      const mode = id && this.callerPermissionLevel(id);
      if (
        !id ||
        !route?.target ||
        !['allow', 'deny'].includes(route.network) ||
        !mode ||
        route.permission !== mode
      )
        throw new Error(
          'Pi child provider, network or permission cannot be confirmed',
        );
      this.checkRecordedChildPolicy(
        owned.child,
        route,
        mode,
        await this.levelFollower.allowedLevelOf(owned.child.childSessionId),
      );
      return {
        action: 'send',
        childGeneration: this.registry.childGeneration(
          owned.child.childSessionId,
        ),
        target: route.target,
        targetId: id,
        effectiveMode: mode,
        ...(route.model && { options: { model: route.model } }),
        folder: owned.child.worktreePath,
        instruction: request.message,
        network: route.network === 'allow',
        separateLaneSpending: true,
      };
    }
    const eligible = this.checkStartEligibility(request.callerSessionId);
    if (!eligible.ok) throw this.piStartFailure(eligible.code);
    const root = this.resolveRoot();
    if (typeof root !== 'string') throw this.piStartFailure(root.refusal);
    if (!host.startApprovedChild)
      throw this.piStartFailure('approved-start-unavailable');
    const branch = request.branch?.trim();
    const task = request.task?.trim();
    if (!task || !branch) throw this.piStartFailure('task-and-branch-required');
    const resolution = await resolveChildSettings(
      host,
      this.lookupChildSettingRouter(),
      request,
      root,
      eligible.caller,
      task,
      branch,
      this.logger,
    );
    if (!resolution.ok) throw this.piStartFailure(resolution.code);
    const folder = await plannedPiFolder(root, branch);
    const route = await this.preparePiStart(
      eligible.caller,
      root,
      folder,
      resolution.model,
    );
    return {
      action: 'start',
      target: route.target,
      effectiveMode: route.permission,
      folder,
      ...(route.childConsent && { childConsent: route.childConsent }),
      options: {
        model: route.model,
        ...(resolution.effort && { effort: resolution.effort }),
      },
      instruction: task,
      network: route.network === 'allow',
      separateLaneSpending: true,
    };
  }

  private piStartFailure(code: string): Error {
    this.logger?.warn('[SessionSpawner] Pi child start refused', { code });
    return new Error(`Pi child start unavailable (${code})`);
  }

  private async preparePiStart(
    owner: SessionId,
    workspaceRoot: string,
    worktreePath: string,
    model?: string,
  ) {
    const permissionLevel = this.callerPermissionLevel(owner);
    const host = this.piChildHost();
    if (!host?.prepareChild) throw this.piStartFailure('provider-unavailable');
    if (!permissionLevel || permissionLevel === 'plan')
      throw this.piStartFailure('permission-unavailable');
    let route: PiChildRoute;
    try {
      route = await host.prepareChild({
        parentSessionId: owner,
        workspaceRoot,
        worktreePath,
        permissionLevel,
        model,
      });
    } catch (error) {
      // Provider errors may include private paths, prompts or credentials.
      const message = error instanceof Error ? error.message : '';
      if (message === PI_CHILD_ERRORS.consentMismatch)
        throw this.piStartFailure('pi-model-consent-mismatch');
      if (message === PI_CHILD_ERRORS.consentMissing)
        throw this.piStartFailure('pi-consent-unavailable');
      throw this.piStartFailure('provider-preparation-failed');
    }
    if (
      !route.target ||
      !route.model ||
      !['allow', 'deny'].includes(route.network) ||
      route.permission !== permissionLevel ||
      this.callerPermissionLevel(owner) !== permissionLevel
    )
      throw this.piStartFailure('launch-policy-unconfirmed');
    return route;
  }

  private checkPiStart(
    pi: PiLaneCall,
    owner: SessionId,
    folder: string,
    task: string,
    route?: PiChildRoute,
    effort?: string,
  ): void {
    const card = piInstruction(pi, 'start');
    if (
      owner !== pi.ownerId ||
      card.folder !== folder ||
      card.instruction !== task ||
      card.effectiveMode !== pi.chatMode ||
      this.callerPermissionLevel(owner) !== card.effectiveMode ||
      !card.options?.model ||
      (route &&
        (route.target !== card.target ||
          route.childConsent !== card.childConsent ||
          route.model !== card.options.model ||
          route.permission !== card.effectiveMode ||
          route.network !== (card.network ? 'allow' : 'deny') ||
          effort !== card.options.effort))
    )
      throw new Error(
        'Live child session differs from Pi instruction approval',
      );
  }

  /**
   * `allowed` is the level that the shared rule gives the child now. The child
   * may be narrower, never wider. The network of a route can depend on the
   * level, so the start value counts only at the start level; the approval
   * card always shows the current one.
   */
  private checkRecordedChildPolicy(
    child: SessionChildRecord,
    route: PiChildRoute,
    mode: PermissionLevel,
    allowed: PermissionLevel,
  ): void {
    const recorded = child.piInstruction;
    if (
      recorded &&
      (narrowerChildLevel(mode, allowed) !== mode ||
        recorded.target !== route.target ||
        recorded.folder !== child.worktreePath ||
        (recorded.effectiveMode === mode &&
          recorded.network !== (route.network === 'allow')) ||
        recorded.model !== route.model)
    ) {
      throw new Error('Recorded Pi child policy differs from live policy');
    }
  }

  private piChildHost(): PiChildHost | undefined {
    return this.lookupHost() ?? undefined;
  }

  private requirePiIdleSend(mode: SessionChildSendRequest['mode']): void {
    if (mode !== 'if-idle') {
      throw new Error(
        'Pi can send only to an idle child. Use if-idle and wait if the child is busy.',
      );
    }
  }

  private checkPiSession(
    pi: PiLaneCall,
    owner: SessionId,
    action: 'send',
    folder: string,
    instruction: string,
    allowedLevel: PermissionLevel,
    model?: string,
    targetId?: SessionId,
  ) {
    const card = piInstruction(pi, action);
    const route = this.piChildHost()?.piChildRoute?.(owner, targetId, model);
    if (
      !route ||
      !['allow', 'deny'].includes(route.network) ||
      owner !== pi.ownerId ||
      card.target !== route.target ||
      route.permission !== card.effectiveMode ||
      card.targetId !== targetId ||
      card.folder !== folder ||
      card.instruction !== instruction ||
      card.network !== (route.network === 'allow') ||
      card.options?.model !== route.model ||
      (model !== undefined && model !== route.model) ||
      this.callerPermissionLevel(targetId ?? owner) !== card.effectiveMode
    )
      throw new Error(
        'Live child session differs from Pi instruction approval',
      );
    if (targetId) {
      const child = this.registry
        .childrenOf(this.ownerIds(owner))
        .find((row) => this.activeIdOf(row) === targetId);
      if (!child) throw new Error('Missing owned Pi child record');
      this.checkRecordedChildPolicy(
        child,
        route,
        card.effectiveMode,
        allowedLevel,
      );
    }
  }

  async send(
    request: SessionChildSendRequest,
  ): Promise<SessionChildSendResult> {
    AgentSpawnEnvironment.rejectPiAuthorityFields(request);
    const pi = AgentSpawnEnvironment.piCall;
    if (pi) {
      piInstruction(pi, 'send');
      this.requirePiIdleSend(request.mode);
      if (request.callerSessionId !== pi.ownerId)
        throw new Error('Pi child owner changed');
    }
    const owned = this.resolveOwned(
      request.callerSessionId,
      request.childSessionId,
    );
    if (!owned.ok) {
      return {
        delivered: false,
        reason: owned.refusal.reason,
        detail: owned.refusal.detail,
      };
    }
    const { child, caller } = owned;
    // The successor has no session in the adapter until its start finished.
    const predecessor = child.succeededBy
      ? child
      : this.registry.get(child.succeeds);
    if (
      predecessor?.succeededBy &&
      this.runtimes.get(predecessor.childSessionId)?.succeeding &&
      !this.runtimes.get(predecessor.childSessionId)?.replayQueued
    ) {
      return {
        delivered: false,
        reason: 'session-ended',
        detail: `child ${predecessor.childSessionId} is handing off to ${predecessor.succeededBy}; send again when the successor has started`,
      };
    }
    const runtime = this.runtimes.get(child.childSessionId);
    if (runtime?.returningHeld) {
      // A new message must not get ahead of the older ones.
      return {
        delivered: false,
        reason: 'busy',
        detail: `child ${child.childSessionId} is taking back its held messages after a failed handoff; send again`,
      };
    }
    const target = this.activeIdOf(child);
    if (
      (child.sdkSessionId && this.unsavedLimitIds.has(child.sdkSessionId)) ||
      (target && this.unsavedLimitIds.has(target))
    ) {
      return {
        delivered: false,
        reason: 'session-ended',
        detail: `child ${child.childSessionId} was stopped because its limit was not saved; start a new child`,
      };
    }
    if (child.terminalStatus || runtime?.stopping || !target || !this.adapter) {
      return {
        delivered: false,
        reason: 'session-ended',
        detail:
          `child ${child.childSessionId} is not running` +
          (child.endReason ? ` (${child.endReason})` : '') +
          '; the user can resume it from its tab',
      };
    }
    const adapter = this.adapter;
    if (pi) {
      const message = request.message;
      // A later change of the level is refused by the live level in `check`.
      const allowedLevel = await this.levelFollower.allowedLevelOf(
        child.childSessionId,
      );
      const check = () => {
        const live = this.registry.get(child.childSessionId);
        if (
          !live ||
          this.registry.childGeneration(live.childSessionId) !==
            pi.card?.childGeneration ||
          live.parentSessionId !== caller ||
          live.terminalStatus ||
          this.activeIdOf(live) !== target
        )
          throw new Error('Pi child delivery target changed');
        this.checkPiSession(
          pi,
          caller,
          'send',
          live.worktreePath,
          message,
          allowedLevel,
          live.model,
          target,
        );
      };
      check();
      AgentSpawnEnvironment.consumePiInstruction(pi);
      return this.runWithResumeProbe(child, runtime, () =>
        this.sendApprovedChild(adapter, target, caller, child, message, check),
      );
    }
    return this.runWithResumeProbe(child, runtime, () =>
      this.deliverMessage(request, child, caller, target, adapter),
    );
  }

  private beginResumeProbe(
    child: SessionChildRecord,
    runtime: ChildRuntime | undefined,
  ): ResumeProbe | undefined {
    let probe = runtime?.resumeProbe;
    if (runtime && !runtime.stopping && child.paused) {
      probe = {
        notice: child.notice,
        escalationPublished: runtime.escalationPublished,
        inflight: 0,
        accepted: false,
      };
      runtime.resumeProbe = probe;
      this.resumeChild(child, runtime);
    }
    if (probe) probe.inflight += 1;
    return probe;
  }

  private async runWithResumeProbe(
    child: SessionChildRecord,
    runtime: ChildRuntime | undefined,
    deliver: () => Promise<SessionChildSendResult>,
  ): Promise<SessionChildSendResult> {
    const probe = this.beginResumeProbe(child, runtime);
    let delivered = false;
    try {
      const result = await deliver();
      delivered = result.delivered;
      return result;
    } finally {
      if (probe && runtime) {
        this.settleResumeProbe(child.childSessionId, runtime, probe, delivered);
      }
    }
  }

  /** Keep the pause when no send that resumed the child was accepted. */
  private settleResumeProbe(
    childSessionId: string,
    runtime: ChildRuntime,
    probe: ResumeProbe,
    delivered: boolean,
  ): void {
    probe.inflight -= 1;
    if (delivered) probe.accepted = true;
    if (probe.inflight > 0) return;
    if (runtime.resumeProbe === probe) runtime.resumeProbe = undefined;
    const child = this.registry.get(childSessionId);
    if (probe.accepted || !child || child.terminalStatus || runtime.stopping)
      return;
    if (runtime.runtimeTimer) clearTimeout(runtime.runtimeTimer);
    if (runtime.warnTimer) clearTimeout(runtime.warnTimer);
    runtime.runtimeTimer = undefined;
    runtime.warnTimer = undefined;
    runtime.escalationPublished = probe.escalationPublished;
    if (probe.notice) {
      if (this.registry.markPaused(childSessionId, probe.notice)) {
        this.toolDisposition()?.set(
          { tabId: childSessionId, sdkSessionId: child.sdkSessionId },
          { phase: 'paused', notice: probe.notice },
        );
      }
    }
    this.log(`${childSessionId} stays paused: the send was not accepted`);
  }

  private async sendApprovedChild(
    adapter: IAgentAdapter,
    target: SessionId,
    caller: SessionId,
    child: SessionChildRecord,
    message: string,
    check: () => void,
  ): Promise<SessionChildSendResult> {
    try {
      check();
      await adapter.sendMessageToSession(target, message, {
        origin: {
          kind: 'peer',
          from: `ptah-session:${caller}`,
          name: 'parent session',
        },
        admission: 'require-idle',
        checkBeforeDispatch: check,
        resolveContent: () => {
          check();
          return message;
        },
      });
      return this.sent(child, 'if-idle', 'started-turn');
    } catch (error: unknown) {
      return sendFailure(error);
    }
  }

  private async deliverMessage(
    request: SessionChildSendRequest,
    child: SessionChildRecord,
    caller: SessionId,
    target: SessionId,
    adapter: IAgentAdapter,
  ): Promise<SessionChildSendResult> {
    const origin: AIMessageOrigin = {
      kind: 'peer',
      from: `ptah-session:${caller}`,
      name: 'parent session',
    };
    const record = this.lifecycle.find(target);
    const busy =
      this.phaseOf(child) === 'generating' || !!(record && isRootBusy(record));

    try {
      if (request.mode === 'if-idle') {
        await adapter.sendMessageToSession(target, request.message, {
          origin,
          admission: 'require-idle',
        });
        return this.sent(child, request.mode, 'started-turn');
      }
      const held = await this.sendUntilHeld(
        adapter,
        target,
        request.message,
        origin,
        child,
      );
      if (busy && request.mode === 'steer')
        this.logAutomaticAction(
          'parent-steer',
          child.childSessionId,
          'queued-next-turn',
        );
      return this.sent(
        child,
        request.mode,
        busy || held ? 'held-until-turn-end' : 'started-turn',
      );
    } catch (error: unknown) {
      // degradation-audit: reported - every send failure is returned to the
      // parent as a closed refusal reason with the error text.
      this.log(
        `send to ${child.childSessionId} failed: ${errorMessage(error)}`,
      );
      return sendFailure(error);
    }
  }

  /**
   * Resolves `true` once the adapter holds the message in the child's FIFO, or
   * `false` when the send settles without holding it. A held message that is
   * lost later is logged; the parent gets a notice only if it is live.
   */
  private sendUntilHeld(
    adapter: IAgentAdapter,
    target: SessionId,
    message: string,
    origin: AIMessageOrigin,
    child: SessionChildRecord,
  ): Promise<boolean> {
    return new Promise<boolean>((resolve, reject) => {
      let held = false;
      const send = async (): Promise<void> => {
        try {
          await adapter.sendMessageToSession(target, message, {
            origin,
            onQueued: () => {
              held = true;
              resolve(true);
            },
          });
          resolve(held);
        } catch (error: unknown) {
          // degradation-audit: reported - a failure before the hold rejects to the caller; a later one is logged and sent to the parent.
          if (!held) {
            reject(error);
            return;
          }
          const lost = `to child session ${child.childSessionId} was held but not delivered: ${errorMessage(error)}. Send it again if it is still needed.`;
          this.log(`A message ${lost}`);
          // On shutdown every held message rejects at once; the parent is not told about each.
          if (!this.disposed)
            await this.sendParentNotice(
              child,
              // The preview tells the parent which of its messages was lost.
              `The message "${previewOf(message)}" ${lost}`,
            );
        }
      };
      void send();
    });
  }

  status(
    query: SessionChildQuery,
  ):
    | { readonly ok: true; readonly children: readonly SessionChildSnapshot[] }
    | SessionChildLookupRefusal {
    const pi = AgentSpawnEnvironment.piCall;
    pi?.check();
    if (pi && query.callerSessionId !== pi.ownerId) return unattributed();
    if (query.childSessionId !== undefined) {
      const pending = this.ownedPending(
        query.callerSessionId,
        query.childSessionId,
      );
      if (pending) return { ok: true, children: [this.snapshotOf(pending)] };
      const owned = this.resolveOwned(
        query.callerSessionId,
        query.childSessionId,
      );
      if (!owned.ok) return owned.refusal;
      return { ok: true, children: [this.snapshotOf(owned.child)] };
    }
    const caller = SessionId.safeParse(query.callerSessionId?.trim());
    if (!caller) return unattributed();
    const callerIds = this.ownerIds(caller);
    const children = [
      ...this.registry.childrenOf(callerIds),
      ...this.registry.pendingOf(callerIds),
    ].map((child) => this.snapshotOf(child));
    return { ok: true, children };
  }

  async read(
    query: SessionChildQuery & {
      readonly childSessionId: string;
      readonly tailKiB?: number;
    },
  ): Promise<
    | { readonly ok: true; readonly result: SessionChildReadResult }
    | SessionChildLookupRefusal
  > {
    const pi = AgentSpawnEnvironment.piCall;
    pi?.check();
    if (pi && query.callerSessionId !== pi.ownerId) return unattributed();
    const owned = this.resolveOwned(
      query.callerSessionId,
      query.childSessionId,
    );
    if (!owned.ok) return owned.refusal;
    const { child } = owned;
    const snapshot = this.snapshotOf(child);
    const tailKiB = clampTail(query.tailKiB);

    if (!child.sdkSessionId) {
      return {
        ok: true,
        result: {
          child: snapshot,
          transcript:
            'No transcript yet: the child has not been assigned its SDK session id.',
          truncated: false,
          available: false,
        },
      };
    }
    if (await this.backgroundUse?.isBackgroundUseOff(child.sdkSessionId)) {
      return {
        ok: true,
        result: {
          child: snapshot,
          transcript: 'this session is private',
          truncated: false,
          available: false,
        },
      };
    }
    let text = '';
    try {
      text = await this.transcripts.read(
        child.sdkSessionId,
        child.worktreePath,
        {
          tailBytes: tailKiB * TRANSCRIPT_BYTES_PER_OUTPUT_KIB,
        },
      );
    } catch (error: unknown) {
      // degradation-audit: reported - the result says `available: false`.
      this.log(
        `transcript read for ${child.childSessionId} failed: ${errorMessage(error)}`,
      );
    }
    if (!text) {
      return {
        ok: true,
        result: {
          child: snapshot,
          transcript: 'The transcript could not be read yet.',
          truncated: false,
          available: false,
        },
      };
    }
    const limit = tailKiB * 1024;
    const truncated = text.length > limit;
    return {
      ok: true,
      result: {
        child: snapshot,
        transcript: truncated ? text.slice(-limit) : text,
        truncated,
        available: true,
      },
    };
  }

  private startingStopRefusal(
    pending: SessionChildRecord,
    stopRecorded = false,
  ): SessionChildStopResult {
    const next = stopRecorded
      ? 'The stop is recorded and is applied when the start settles. Call ptah_session_status to confirm.'
      : 'nothing was stopped. Call ptah_session_status until it is live, then stop it.';
    return {
      ok: false,
      reason: 'starting',
      detail: `session ${pending.childSessionId} is still starting (branch ${pending.branch}); ${next}`,
    };
  }

  async stop(query: SessionChildStopQuery): Promise<SessionChildStopResult> {
    this.checkPiControl('stop', query);
    const pending = this.ownedPending(
      query.callerSessionId,
      query.childSessionId,
    );
    if (pending) {
      const id = pending.childSessionId;
      const admission = this.admissions.get(id);
      if (
        !admission ||
        (!admission.returnedQueued && pending.startup?.kind !== 'queued')
      )
        return this.startingStopRefusal(pending);
      this.cancelAdmission(admission, 'cancelled before start');
      if (!(await waitForChildStart(this.pendingStarts.get(id))))
        return this.startingStopRefusal(pending, true);
      const ended = this.registry.get(id) ?? admission.terminal;
      if (ended?.terminalStatus) {
        return {
          ok: true,
          child: this.snapshotOf(ended),
          requestedSessionId: id,
          followed: false,
          alreadyEnded: false,
        };
      }
      if (!ended) return this.startingStopRefusal(pending, true);
    }
    const owned = this.resolveOwned(
      query.callerSessionId,
      query.childSessionId,
      false,
    );
    if (!owned.ok) return owned.refusal;
    const requested = owned.child;
    const requestedSessionId = requested.childSessionId;
    let target = requested;
    let followed = false;
    if (requested.terminalStatus && requested.succeededBy) {
      const latest = this.registry.resolveLatest(requestedSessionId);
      const successorId =
        latest && latest.childSessionId !== requestedSessionId
          ? latest.childSessionId
          : requested.succeededBy;
      const successorStatus =
        latest && latest.childSessionId !== requestedSessionId
          ? this.statusOf(latest)
          : 'ended';
      if (!query.followHandoff) {
        return {
          ok: false,
          reason: 'handed-off',
          requestedSessionId,
          successorId,
          successorStatus,
          detail: `session ${requestedSessionId} already handed off to ${successorId} (status ${successorStatus}); nothing was stopped. Call again with followHandoff: true to stop ${successorId}.`,
        };
      }
      if (latest && latest.childSessionId !== requestedSessionId) {
        target = latest;
        followed = true;
      }
    }
    const id = target.childSessionId;
    if (target.terminalStatus) {
      if (target.terminalStatus === 'stopped')
        await this.stopChildLanes(target);
      return {
        ok: true,
        child: this.snapshotOf(target),
        requestedSessionId,
        followed,
        alreadyEnded: true,
      };
    }
    const runtime = this.runtimes.get(id);
    const admission = this.admissions.get(id);
    if (admission && !admission.providerInvoked && runtime)
      this.cancelAdmission(
        admission,
        'cancelled before start: stopped by parent',
      );
    if (runtime) {
      runtime.stopping = true;
      this.watchdogRecovery.cancel(this.firstInputKey(target, runtime));
    }

    let reason = 'stopped-by-parent';
    let stop: Awaited<ReturnType<typeof this.verifyAndHardStop>>;
    try {
      stop = await this.verifyAndHardStop(
        id,
        target.sdkSessionId,
        'ptah_session_stop',
      );
    } catch (error) {
      if (runtime) runtime.stopping = false;
      throw error;
    }
    if (stop.interruptError) {
      // The interrupt error is recorded in the end reason when the hard path
      // still ended the session.
      reason = `stopped-by-parent (interrupt failed: ${stop.interruptError})`;
    }
    if (!stop.stopped) {
      if (runtime) runtime.stopping = false;
      if (!stop.refusal) {
        this.log(
          `stop of ${id} refused: adapter session still active after hard end`,
        );
      }
      return {
        ok: false,
        reason: 'still-active',
        detail:
          stop.refusal ??
          `session ${id} is still active after interrupt and hard end; it was NOT marked stopped. Try again or end it from its tab.`,
      };
    }
    if (admission && this.pendingStarts.has(id))
      this.cancelAdmission(
        admission,
        'cancelled during start: stopped by parent',
      );
    this.registry.markEnded(id, 'stopped', reason, undefined, 'parent-stop');
    this.releaseResources(id);
    // After the awaited interrupt: the run is over, so no late result can
    // bring the entry back.
    this.releaseBudget(id);
    // Lane completion notices must see the child as stopped.
    await this.stopChildLanes(target);
    this.log(
      `stopped ${id} (${target.label}): ${reason}; tab, worktree and branch kept`,
    );
    return {
      ok: true,
      child: this.snapshotOf(this.registry.get(id) ?? target),
      requestedSessionId,
      followed,
      alreadyEnded: false,
    };
  }

  /**
   * Soft interrupt, then hard end when the adapter still reports the session
   * (under its tab id or SDK id) active. `stopped` is true only when the
   * adapter confirms the session inactive. Without an adapter or a parseable
   * id there is nothing live to verify, so it counts as stopped.
   */
  private async verifyAndHardStop(
    childSessionId: string,
    sdkSessionId?: string,
    origin?: string,
  ): Promise<{ stopped: boolean; interruptError?: string; refusal?: string }> {
    if (origin) {
      const record = this.findRoot(childSessionId, sdkSessionId);
      if (record) {
        const token = record.token;
        let deferred = false;
        while (
          this.findRoot(childSessionId, sdkSessionId) === record &&
          record.token === token &&
          !record.retired &&
          !record.abortController.signal.aborted
        ) {
          if (!isRootBusy(record)) {
            const work = readHandoffSdkWork(record);
            if (work?.length || (origin === 'handoff-retirement' && !work))
              return this.refuseAutomaticStop(
                origin,
                childSessionId,
                'live work or unknown work state',
              );
            const stopped = await this.lifecycle.endSessionIfTokenMatches(
              SessionId.from(record.tabId),
              token,
              'parent-stop',
              true,
            );
            return stopped
              ? { stopped }
              : this.refuseAutomaticStop(
                  origin,
                  childSessionId,
                  'query ownership changed',
                );
          }
          if (!deferred)
            this.logAutomaticAction(origin, childSessionId, 'queued-for-quiet');
          deferred = true;
          await whenRootQuiet(record, token);
        }
        if (!this.findRoot(childSessionId, sdkSessionId))
          return { stopped: true };
        return this.refuseAutomaticStop(
          origin,
          childSessionId,
          'query ownership changed',
        );
      }
    }
    this.log(`${childSessionId} hard stop requested (host-stop)`);
    const adapter = this.adapter;
    const tabId = SessionId.safeParse(childSessionId);
    if (!adapter || !tabId) return { stopped: true };
    const ids = [tabId];
    const sdkId = SessionId.safeParse(sdkSessionId);
    if (sdkId && sdkId !== tabId) ids.push(sdkId);
    const anyActive = (): boolean =>
      ids.some((candidate) => adapter.isSessionActive(candidate));
    let interruptError: string | undefined;
    const fallbackBusy = () =>
      origin &&
      (this.findRoot(childSessionId, sdkSessionId) ||
        ids.some(
          (id) =>
            adapter.isSessionActive(id) &&
            this.turnState.get(id)?.phase !== 'idle',
        ));
    for (const candidate of ids) {
      if (fallbackBusy())
        return this.refuseAutomaticStop(
          origin,
          childSessionId,
          'session is busy or its phase is unknown',
        );
      try {
        const turnInterrupt = adapter.isSessionActive(candidate)
          ? adapter.interruptCurrentTurn(candidate, 'host-stop')
          : Promise.resolve(false);
        await Promise.all([
          turnInterrupt,
          adapter.interruptSession(candidate, 'parent-stop'),
        ]);
      } catch (error: unknown) {
        // degradation-audit: reported - returned with the stop outcome.
        interruptError = errorMessage(error);
      }
    }
    if (!anyActive()) return { stopped: true, interruptError };
    for (const candidate of ids) {
      if (fallbackBusy())
        return this.refuseAutomaticStop(
          origin,
          childSessionId,
          'session is busy or its phase is unknown',
        );
      if (!adapter.isSessionActive(candidate)) continue;
      try {
        adapter.endSession(candidate);
      } catch (error: unknown) {
        // degradation-audit: reported - returned with the stop outcome.
        interruptError ??= `hard end failed: ${errorMessage(error)}`;
      }
    }
    return { stopped: !anyActive(), interruptError };
  }
  private findRoot(tabId: string, sdkId?: string) {
    return (
      this.lifecycle.find(tabId) ??
      (sdkId ? this.lifecycle.find(sdkId) : undefined)
    );
  }

  private logAutomaticAction(
    origin: string,
    sessionId: string,
    disposition: string,
  ): void {
    this.log(
      JSON.stringify({
        event: 'automatic-session-action',
        origin,
        sessionId,
        disposition,
      }),
    );
  }

  private refuseAutomaticStop(
    origin: string | undefined,
    sessionId: string,
    reason: string,
  ) {
    if (origin) this.logAutomaticAction(origin, sessionId, 'refused');
    return {
      stopped: false,
      refusal:
        'Automatic stop refused (' +
        reason +
        '). Retry when the session is quiet.',
    };
  }

  clearFinished(query: SessionChildClearQuery): SessionChildClearResult {
    const caller = SessionId.safeParse(query.callerSessionId?.trim());
    if (!caller) return unattributed();
    const callerIds = new Set(this.ownerIds(caller));
    const ownChildren = this.registry.childrenOf(this.ownerIds(caller));
    const startOrder = new Map(
      ownChildren.map((child, index) => [child.childSessionId, index]),
    );
    const rawTargets =
      query.childSessionIds && query.childSessionIds.length > 0
        ? query.childSessionIds
        : ownChildren.map((child) => child.childSessionId);
    const seen = new Set<string>();
    const toClear = new Set<string>();
    const skipped: {
      readonly childSessionId: string;
      readonly reason: SessionChildClearSkipReason;
    }[] = [];

    for (const rawId of rawTargets) {
      const id = rawId.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const child = this.registry.get(id) ?? this.startupRecords.get(id);
      if (!child) {
        skipped.push({ childSessionId: id, reason: 'unknown-child' });
        continue;
      }
      const owned =
        callerIds.has(child.parentSessionId) ||
        (!!child.parentSdkSessionId && callerIds.has(child.parentSdkSessionId));
      if (!owned) {
        skipped.push({ childSessionId: id, reason: 'not-a-child-of-caller' });
        continue;
      }
      // A runtime or a retire window means a succession can still be in
      // flight: its revert needs this record (TASK_2026_932 review M2).
      const startup = this.startupRows.get(child.childSessionId)?.state;
      if (
        !child.terminalStatus ||
        (startup !== undefined && startup.kind !== 'failed') ||
        this.runtimes.has(child.childSessionId) ||
        this.retiring.has(child.childSessionId)
      ) {
        skipped.push({
          childSessionId: child.childSessionId,
          reason: 'live',
        });
        continue;
      }
      // An undelivered completion goes to the parent first (review M1). A quiet
      // note does not wait: `clearEndedChild` keeps it for the next collection.
      if (hasUndeliveredWakingCompletion(child)) {
        skipped.push({
          childSessionId: child.childSessionId,
          reason: 'held-completion',
        });
        continue;
      }
      seen.add(child.childSessionId);
      toClear.add(child.childSessionId);
    }

    const orderedToClear = [...toClear].sort(
      (a, b) => (startOrder.get(a) ?? 0) - (startOrder.get(b) ?? 0),
    );
    const cleared: string[] = [];
    for (const childSessionId of orderedToClear) {
      if (this.clearEndedChild(childSessionId)) cleared.push(childSessionId);
    }
    this.log(
      `cleared ${cleared.length} finished child session(s) for ${caller} (skipped ${skipped.length})`,
    );
    return { ok: true, cleared, skipped };
  }

  /**
   * Remove an ended child. A child with an undelivered quiet note counts as
   * cleared too, but its record stays until the parent collected the note.
   */
  private clearEndedChild(childSessionId: string): boolean {
    const child = this.registry.get(childSessionId);
    if (child?.terminalStatus && hasUndeliveredQuietNote(child)) {
      this.registry.update(childSessionId, { clearWhenCollected: true });
      return true;
    }
    if (child?.clearWhenCollected) {
      if (this.clearedQuietTargets.size >= 64) {
        const oldest = this.clearedQuietTargets.keys().next().value;
        if (oldest !== undefined) this.clearedQuietTargets.delete(oldest);
      }
      this.clearedQuietTargets.set(childSessionId, {
        ...child,
        quietCarry: undefined,
        heldCompletion: undefined,
      });
    }
    const durable = this.startupRecords.has(childSessionId);
    const removed = this.registry.removeEnded(childSessionId);
    if (removed && durable)
      this.startStore?.saveAfterClear([...this.startupRecords.values()]);
    return removed;
  }

  async clearFinishedAndCloseTabs(
    query: SessionChildClearQuery,
  ): Promise<SessionChildClearResult> {
    if (!query.closeTabs) return this.clearFinished(query);

    // Snapshot identity before removeEnded drops the registry record.
    const caller = SessionId.safeParse(query.callerSessionId?.trim());
    const children = caller
      ? this.registry.childrenOf(this.ownerIds(caller))
      : [];
    const sdkIds = new Map(
      children.map((child) => [child.childSessionId, child.sdkSessionId]),
    );
    const result = this.clearFinished(query);
    if (!result.ok) return result;

    const targets = result.cleared.map((tabId) => ({
      tabId,
      sessionId: sdkIds.get(tabId) ?? null,
    }));
    const replies = await this.closeClearedTabs(targets);
    const byId = new Map(replies.map((reply) => [reply.tabId, reply]));
    const tabs = result.cleared.map((childSessionId) => {
      const reply = byId.get(childSessionId);
      return reply?.outcome === 'skipped'
        ? { childSessionId, outcome: reply.outcome, reason: reply.reason }
        : {
            childSessionId,
            outcome: reply?.outcome ?? ('unavailable' as const),
          };
    });
    return { ...result, tabs };
  }

  private readonly deliveriesByChild = new Map<string, number>();
  private sessionCloser?: SessionChildCloseController;

  async close(query: SessionChildCloseQuery): Promise<SessionChildCloseResult> {
    this.checkPiControl('close', query);
    return this.getSessionCloser().close(query);
  }

  async closeForTask(
    query: SessionChildCloseForTaskQuery,
  ): Promise<SessionChildCloseForTaskResult> {
    return this.getSessionCloser().closeForTask(query);
  }

  matchForTask(query: SessionChildCloseForTaskQuery): readonly string[] {
    return this.getSessionCloser()
      .matchingChildren(query)
      .map((child) => child.childSessionId);
  }

  private getSessionCloser(): SessionChildCloseController {
    this.sessionCloser ??= new SessionChildCloseController({
      isDisposed: () => this.disposed,
      ownedPending: (callerSessionId, childSessionId) =>
        this.ownedPending(callerSessionId, childSessionId),
      resolveOwned: (callerSessionId, childSessionId) =>
        this.resolveOwned(callerSessionId, childSessionId, false),
      getRecord: (childSessionId) => this.registry.get(childSessionId),
      listAllRecords: () => this.registry.all(),
      isStartupInProgress: (childSessionId) => {
        const startup = this.startupRows.get(childSessionId)?.state;
        return (
          this.pendingStarts.has(childSessionId) ||
          this.recoveringStarts.has(childSessionId) ||
          (startup !== undefined && startup.kind !== 'failed')
        );
      },
      hasPendingHandoff: (childSessionId) => {
        const runtime = this.runtimes.get(childSessionId);
        return Boolean(
          runtime?.succeeding ||
          runtime?.handoffOwner ||
          runtime?.stopping ||
          this.retiring.has(childSessionId),
        );
      },
      hasPendingDelivery: (id) => this.deliveriesByChild.has(id),
      hasPendingPermission: (child) =>
        Boolean(
          child.pendingPermission ||
          this.runtimes.get(child.childSessionId)?.pendingRequestId,
        ),
      hasQueuedMessages: (child) => {
        for (const raw of [child.childSessionId, child.sdkSessionId]) {
          const target = SessionId.safeParse(raw);
          if (target && this.adapter?.listQueuedFollowUps?.(target)?.length) {
            return true;
          }
        }
        return false;
      },
      hasLiveTurn: (child) => {
        if (child.terminalStatus && this.activeIdOf(child)) return true;
        if (this.hasRunningLane(child)) return true;
        const phase = this.phaseOf(child);
        if (phase === 'generating') return true;
        const root = this.findRoot(child.childSessionId, child.sdkSessionId);
        if (!root) return false;
        const work = readHandoffSdkWork(root);
        return isRootBusy(root) || (work !== undefined && work.length > 0);
      },
      reserveCloseOwnership: (id) => this.registry.reserveCloseOwnership(id),
      endQuietChild: async (childSessionId, sdkSessionId) => {
        const runtime = this.runtimes.get(childSessionId);
        if (runtime) runtime.stopping = true;
        try {
          const stop = await this.verifyAndHardStop(
            childSessionId,
            sdkSessionId,
            'ptah_session_close',
          );
          if (!stop.stopped && runtime) runtime.stopping = false;
          return { stopped: stop.stopped, detail: stop.refusal };
        } catch (error: unknown) {
          if (runtime) runtime.stopping = false;
          throw error;
        }
      },
      finalizeEndedChild: (childSessionId) => {
        this.registry.markEnded(
          childSessionId,
          'ended',
          'closed-by-parent',
          undefined,
          'parent-stop',
        );
        this.releaseResources(childSessionId);
        this.releaseBudget(childSessionId);
      },
      removeEndedChild: (childSessionId) =>
        this.clearEndedChild(childSessionId),
      closeTabs: (targets) => this.closeClearedTabs(targets),
      watchTurnEnd: (childSessionId, sdkSessionId, onQuiet) => {
        const record = this.findRoot(childSessionId, sdkSessionId ?? undefined);
        if (
          !record ||
          !isRootBusy(record) ||
          record.retired ||
          record.abortController.signal.aborted
        ) {
          return false;
        }
        void whenRootQuiet(record, record.token).then(() => onQuiet());
        return true;
      },
      log: (message) => this.log(message),
    });
    return this.sessionCloser;
  }

  private async closeClearedTabs(
    targets: readonly AgentSessionCloseTabTarget[],
  ): Promise<readonly ChildTabCloseOutcome[]> {
    if (!targets.length) return [];
    const token = CLI_AGENT_RUNTIME_TOKENS.CHILD_TAB_CLOSER;
    try {
      if (!this.container?.isRegistered(token, true)) {
        this.log('Child tab close unavailable: closer absent');
        return [];
      }
      const replies = await this.container
        .resolve<ChildTabCloser>(token)
        .closeTabs(targets);
      this.log(
        `Child tab close: ${replies.filter((r) => r.outcome === 'not-open').length} not open`,
      );
      return replies;
    } catch (error: unknown) {
      // degradation-audit: reported - clearing succeeded, missing replies are reported as unavailable.
      this.log(`Child tab close failed: ${String(error)}`);
      return [];
    }
  }

  listUiDescriptors(
    workspaceRoot?: string,
  ): readonly AgentSessionOpenedPayload[] {
    const key =
      workspaceRoot === undefined
        ? undefined
        : normalizeWorkspaceRoot(workspaceRoot);
    return this.registry
      .live()
      .filter(
        (child) =>
          !this.startupRows.has(child.childSessionId) &&
          this.canStillShowTab(child) &&
          (key === undefined ||
            normalizeWorkspaceRoot(child.workspaceRoot) === key),
      )
      .map((child) => this.descriptorOf(child));
  }

  /**
   * A reload opens a missing tab of each listed child. A child whose session is
   * gone is listed only while its start or a paused resume can bring it back;
   * otherwise a tab that the user closed would open again.
   */
  private canStillShowTab(child: SessionChildRecord): boolean {
    if (this.activeIdOf(child)) return true;
    const runtime = this.runtimes.get(child.childSessionId);
    if (runtime?.endCause === 'tab-close') return false;
    if (child.paused === true) return true;
    // A turn that ended with work still running is observed, not yet settled.
    return child.turnsSettled === 0 && !runtime?.observedTurnResult;
  }

  takeHeldCompletions(
    callerSessionId: string | undefined,
  ): readonly SessionChildCompletionEnvelope[] {
    const caller = SessionId.safeParse(callerSessionId?.trim());
    if (!caller) return [];
    const envelopes: SessionChildCompletionEnvelope[] = [];
    for (const child of this.registry.childrenOf(this.ownerIds(caller))) {
      const held = child.heldCompletion;
      if (!held && !child.quietCarry) {
        if (child.clearWhenCollected)
          this.clearEndedChild(child.childSessionId);
        continue;
      }
      // A held envelope is built once, at signal time. The child may have
      // stopped since then; read that from the live record now, at hand-off
      // time, the same way `deliverSettle`'s `endState` closure does.
      const stopped =
        child.terminalStatus === 'stopped'
          ? {
              endedAt: child.endedAt ?? 'unknown time',
              reason: child.endReason ?? 'unknown',
            }
          : undefined;
      const kept = held?.envelope ?? quietNoteEnvelope(child);
      let envelope = stopped ? markEnvelopeStale(kept, stopped) : kept;
      if (child.quietCarry) {
        const existingNote = extractQuietCarriedText(envelope.text);
        const combinedNote = existingNote
          ? combineQuietCarriedTexts(existingNote, child.quietCarry)
          : child.quietCarry;
        envelope = replaceQuietCarriedText(envelope, combinedNote);
      }
      envelopes.push(envelope);
      this.clearedQuietTargets.delete(child.childSessionId);
      this.registry.update(child.childSessionId, {
        heldCompletion: undefined,
        quietCarry: undefined,
        ...(held
          ? { lastCompletion: afterHandOver(child.lastCompletion, held) }
          : {}),
      });
      this.log(
        `held completion of ${child.childSessionId} (turn ${envelope.turn}) handed to ${caller}` +
          (stopped ? ' (marked stale: child already stopped)' : ''),
      );
      if (child.clearWhenCollected) this.clearEndedChild(child.childSessionId);
    }
    return envelopes;
  }

  takeQuietCarried(parentSessionId: string): readonly SessionChildQuietNote[] {
    const caller = SessionId.safeParse(parentSessionId?.trim());
    if (!caller) return [];
    const carried: SessionChildQuietNote[] = [];
    for (const child of this.registry.childrenOf(this.ownerIds(caller))) {
      const held = child.heldCompletion?.quiet
        ? child.heldCompletion
        : undefined;
      const text = undeliveredQuietText(child);
      if (!held && !text) continue;
      if (text) {
        carried.push({
          childSessionId: child.childSessionId,
          childLabel: child.label,
          text,
        });
      }
      this.clearedQuietTargets.delete(child.childSessionId);
      this.registry.update(child.childSessionId, {
        quietCarry: undefined,
        ...(held
          ? {
              heldCompletion: undefined,
              lastCompletion: afterHandOver(child.lastCompletion, held),
            }
          : {}),
      });
      this.log(
        `quiet carried completion of ${child.childSessionId} handed to ${caller}`,
      );
    }
    return carried;
  }

  restoreQuietCarried(
    parentSessionId: string,
    items: readonly SessionChildQuietNote[],
  ): void {
    const caller = SessionId.safeParse(parentSessionId?.trim());
    if (!caller || items.length === 0) return;
    const callerIds = this.ownerIds(caller);
    const callerIdSet = new Set(callerIds);
    const children = this.registry.childrenOf(callerIds);
    for (const item of items) {
      const text = item.text.trim();
      if (!text) continue;
      const target = children.find(
        (child) => child.childSessionId === item.childSessionId,
      );
      if (target) {
        this.clearedQuietTargets.delete(target.childSessionId);
        this.restorePriorQuietState(target.childSessionId, undefined, text);
        this.log(
          `quiet carried completion of ${target.childSessionId} restored for ${caller}`,
        );
        continue;
      }
      const cleared = this.clearedQuietTargets.get(item.childSessionId);
      const ownedCleared =
        cleared &&
        (callerIdSet.has(cleared.parentSessionId) ||
          (!!cleared.parentSdkSessionId &&
            callerIdSet.has(cleared.parentSdkSessionId)));
      if (ownedCleared && !this.registry.get(item.childSessionId)) {
        this.clearedQuietTargets.delete(item.childSessionId);
        const reservation = this.registry.reserveSlot(0);
        if (reservation) {
          this.registry.add(
            { ...cleared, quietCarry: text, clearWhenCollected: true },
            reservation,
          );
          this.log(
            `quiet carried completion of ${cleared.childSessionId} restored for ${caller}`,
          );
          continue;
        }
      }
      this.log(
        `quiet note of ${item.childSessionId} not restored: ${caller} no longer owns that child`,
      );
    }
  }

  /** Await any durable held-report flush started during `dispose()`. */
  async flushPendingNotices(): Promise<void> {
    await (this.shutdownFlush ?? Promise.resolve());
  }

  /**
   * Sync and idempotent. Live children end as `stopped (host-shutdown)` with
   * no completion push; their sessions are interrupted without awaiting.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.shutdownFlush = (this.notifier.dispose?.() ?? Promise.resolve()).catch(
      (error: unknown) => {
        this.log(`held report flush failed: ${errorMessage(error)}`);
      },
    );
    this.sessionCloser?.dispose();
    if (this.retirementTimer) clearTimeout(this.retirementTimer);
    for (const controller of this.recoveryControllers) controller.abort();
    for (const admission of this.admissions.values())
      this.cancelAdmission(admission, 'cancelled before start: host disposed');
    this.startupListeners.clear();
    for (const release of this.disposers.splice(0)) release();
    for (const child of this.registry.live()) {
      const runtime = this.runtimes.get(child.childSessionId);
      if (runtime) runtime.stopping = true;
      this.registry.markEnded(
        child.childSessionId,
        'stopped',
        'host-shutdown',
        undefined,
        'host-shutdown',
      );
      this.releaseResources(child.childSessionId);
      this.interruptInBackground(child.childSessionId);
    }
    for (const childSessionId of this.runtimes.keys())
      this.releaseResources(childSessionId);
    this.retiring.clear();
    this.log('disposed');
  }

  /* ------------------------------------------------------------------------
   * Event handlers (host-wide, subscribed once)
   * ---------------------------------------------------------------------- */

  private onTurnEnded(event: SdkAdapterTurnEndedEvent): void {
    this.sessionCloser?.onTurnSettled(event.sessionId);
    if (this.retireForEvent(event.sessionId)) return;
    const child = this.liveChildForEvent(event.sessionId, event.cwd);
    if (!child) return;
    const runtime = this.runtimes.get(child.childSessionId);
    if (!runtime) return;
    // A real correlation id always wins over the timestamp guard: a second
    // event for the SAME turn id must reach `settle()`'s own dedupe even
    // when both events land in the same millisecond (TASK_2026_2378 D11,
    // review-codex-3.md finding 2). Only an event with no id at all (never
    // observed any open turn) still relies on the timestamp.
    if (!event.turnRevision && runtime.lastSettleTimestamp === event.timestamp)
      return;
    runtime.observedTurnResult = true;
    const previous = runtime.deferredSettle;
    if (event.backgroundTasks.length > 0) {
      this.clearDeferredSettle(runtime);
      this.log(
        `${child.childSessionId} turn ended with ${event.backgroundTasks.length} background task(s); waiting, no push`,
      );
      return;
    }
    if (this.hasRunningLane(child)) {
      this.clearDeferredSettle(runtime);
      this.log(
        `${child.childSessionId} turn ended while its CLI lanes run; waiting, no push`,
      );
      return;
    }
    const activeId =
      this.activeIdOf(child) ?? SessionId.safeParse(event.sessionId);
    const queued = activeId
      ? (this.adapter?.queuedInputCount?.(activeId) ?? 0)
      : 0;
    if (queued > 0) {
      this.log(
        `${child.childSessionId} turn ended with ${queued} queued input message(s); waiting, no push`,
      );
      // Short turns must not push back the first deadline.
      if (previous) {
        previous.event = event;
      } else {
        runtime.deferredSettle = {
          event,
          timer: this.armDeferredSettle(child.childSessionId),
        };
      }
      return;
    }
    this.clearDeferredSettle(runtime);
    this.settleCompletedTurn(child, runtime, event);
  }

  private armDeferredSettle(
    childSessionId: string,
  ): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      const current = this.runtimes.get(childSessionId);
      const deferred = current?.deferredSettle;
      if (!current || deferred?.timer !== timer) return;
      const record = this.registry.get(childSessionId);
      if (!record || record.terminalStatus) {
        current.deferredSettle = undefined;
        return;
      }
      if (
        current.stopping ||
        this.phaseOf(record) === 'generating' ||
        this.hasRunningLane(record) ||
        this.hasLiveBackgroundTasks(record)
      ) {
        deferred.timer = this.armDeferredSettle(childSessionId);
        return;
      }
      current.deferredSettle = undefined;
      this.settleCompletedTurn(record, current, deferred.event);
    }, QUEUED_INPUT_SETTLE_FALLBACK_MS);
    timer.unref?.();
    return timer;
  }

  private settleCompletedTurn(
    child: SessionChildRecord,
    runtime: ChildRuntime,
    event: SdkAdapterTurnEndedEvent,
  ): void {
    runtime.lastSettleTimestamp = event.timestamp;
    void this.settle(
      child.childSessionId,
      'completed',
      event.lastAssistantMessage,
      event.timestamp,
      { turnRevision: event.turnRevision },
    );
  }

  private onTurnFailed(event: SdkAdapterTurnFailedEvent): void {
    this.sessionCloser?.onTurnSettled(event.sessionId);
    if (this.retireForEvent(event.sessionId)) return;
    const child = this.liveChildForEvent(event.sessionId, event.cwd);
    if (!child) return;
    const runtime = this.runtimes.get(child.childSessionId);
    if (!runtime) return;
    // See the matching comment in `onTurnEnded` (TASK_2026_2378 D11,
    // review-codex-3.md finding 2).
    if (!event.turnRevision && runtime.lastSettleTimestamp === event.timestamp)
      return;
    const providerEnd: unknown = this.lifecycle.find(event.sessionId)
      ?.abortController?.signal.reason;
    if (
      (providerEnd instanceof ProviderTurnEndError &&
        isProviderNoResponse(providerEnd.endCause)) ||
      this.watchdogRecovery.owns(this.firstInputKey(child, runtime))
    ) {
      // Swallowed: this failure event carries no new information for the
      // parent. A queued turn's deferred settle is unrelated and must
      // survive, or its completion signal is lost for good.
      if (event.lastAssistantMessage) runtime.observedTurnResult = true;
      return;
    }
    this.clearDeferredSettle(runtime);
    runtime.observedTurnResult = true;
    runtime.lastSettleTimestamp = event.timestamp;
    void this.settle(
      child.childSessionId,
      'failed',
      event.lastAssistantMessage,
      event.timestamp,
      {
        turnRevision: event.turnRevision,
        cause:
          event.terminalReason === 'max_turns' ? 'max-turns' : 'provider-error',
        // A `turnFailed` without a source predates D10; it is a hook's.
        source: event.source ?? 'hook',
      },
    );
  }

  private onSessionIdResolved(payload: SessionIdResolvedPayload): void {
    const tabId = payload.tabId;
    this.levelFollower.forgetAnnounced(tabId, payload.realSessionId);
    if (!tabId) return;
    const child = this.registry.get(tabId);
    if (child?.childSessionId !== tabId) return;
    this.registry.bindSdkSessionId(tabId, payload.realSessionId);
    const runtime = this.runtimes.get(tabId);
    if (
      runtime &&
      child.sdkSessionId &&
      !child.terminalStatus &&
      !runtime.stopping &&
      child.paused &&
      !payload.isNewSession
    ) {
      if (child.sdkSessionId !== payload.realSessionId) {
        this.toolDisposition()?.clear({ sdkSessionId: child.sdkSessionId });
      }
      this.resumeChild(
        { ...child, sdkSessionId: payload.realSessionId },
        runtime,
      );
    } else if (child.paused && child.notice) {
      const disposition = this.toolDisposition();
      disposition?.clear({ sdkSessionId: child.sdkSessionId });
      disposition?.set(
        { tabId, sdkSessionId: payload.realSessionId },
        { phase: 'paused', notice: child.notice },
      );
    }
    this.log(`${tabId} bound to SDK session ${payload.realSessionId}`);
    if (runtime) {
      // A resume at yolo has no limit: the policy of the start goes away. A
      // child with no saved limit keeps it, or it would pass as top-level.
      if (
        runtime.releasePolicy &&
        !this.unsavedLimitIds.has(payload.realSessionId) &&
        this.callerPermissionLevel(tabId) === 'yolo'
      ) {
        runtime.releasePolicy();
        runtime.releasePolicy = undefined;
      }
      void this.persistChildLimit(
        tabId,
        runtime,
        payload.realSessionId,
        child.workspaceRoot,
        child.worktreePath,
      );
      // The parent can change its level while a start or a resume runs.
      this.levelFollower.reconcile(tabId, 'resumed');
    }
    this.recordOrganization(child, payload.realSessionId);
    if (
      runtime?.graceTimer &&
      !this.watchdogRecovery.owns(this.firstInputKey(child, runtime))
    ) {
      clearTimeout(runtime.graceTimer);
      runtime.graceTimer = undefined;
      this.log(`${tabId} re-registered; grace cancelled`);
    }
  }

  /** The stored form of the limit of one child. */
  private limitRecordOf(
    runtime: ChildRuntime,
    userLevel = runtime.userLevel,
  ): SessionChildLimit {
    const level = runtime.permissionLevel ?? 'ask';
    return {
      version: CHILD_LIMIT_RECORD_VERSION,
      level: level === 'yolo' ? 'unlimited' : level,
      writableRoot: runtime.policy.writableRoot,
      ...(runtime.policy.parentRoutingId
        ? { parentRoutingId: runtime.policy.parentRoutingId }
        : {}),
      childLabel: runtime.policy.childLabel,
      bashAllowlist: runtime.policy.bashAllowlist,
      denyWindowMs: runtime.policy.denyWindowMs,
      ...(userLevel ? { userLevel } : {}),
    };
  }

  /**
   * The runtime can write the first record of a successor before the spawner
   * does, without the level that the user set in the predecessor. A level that
   * the user already set in the successor itself is newer and stays.
   */
  private async keepUserLevel(
    sessionId: string,
    limit: SessionChildLimit,
  ): Promise<void> {
    if (!this.metadataStore || !limit.userLevel) return;
    const read = readChildLimit(
      (await this.metadataStore.get(sessionId))?.childLimit,
    );
    if (read.status !== 'valid' || read.limit.userLevel) return;
    await this.metadataStore.setChildUserLevel(sessionId, limit.userLevel);
  }

  /**
   * The level a successor starts at. The shared rule decides it from the
   * stored record of the child. With no stored record the limit of this run
   * stands in, and a live level that neither the start nor the parent explains
   * is a change by the user.
   */
  private async successorLevelOf(
    child: SessionChildRecord,
    runtime: ChildRuntime,
  ): Promise<SuccessorLevel> {
    const parentLevel = this.policies.parentLevelOf(child.parentSessionId);
    let read: ChildLimitRead;
    try {
      const stored = child.sdkSessionId
        ? await this.metadataStore?.get(child.sdkSessionId)
        : undefined;
      read = readChildLimit(stored?.childLimit);
    } catch (error: unknown) {
      // degradation-audit: reported - an unreadable record limits the successor at ask.
      this.log(
        `the limit of ${child.childSessionId} could not be read: ${errorMessage(error)}`,
      );
      read = { status: 'damaged' };
    }
    if (read.status === 'absent') {
      const live = this.callerPermissionLevel(child.childSessionId);
      const userLevel =
        live !== (runtime.permissionLevel ?? 'ask') && live !== parentLevel
          ? live
          : undefined;
      read = {
        status: 'valid',
        limit: this.limitRecordOf(runtime, userLevel ?? runtime.userLevel),
      };
    }
    const userLevel =
      read.status === 'valid' ? read.limit.userLevel : undefined;
    return {
      level: levelOfChildLimit(read, parentLevel) ?? 'ask',
      ...(userLevel ? { userLevel } : {}),
      ...(read.status === 'damaged' || runtime.narrowOnly
        ? { narrowOnly: true }
        : {}),
    };
  }

  /**
   * Writes the limit of the child to the session record once the real
   * session id is known. Every new child gets a record, also an unlimited
   * one, so a later restart can tell it from a session that is older than
   * the record. The store creates the record in the same write when the chat
   * flow has not created it yet, and the chat flow keeps the limit when it
   * creates the same record later. A retry is only for a thrown error.
   *
   * A limited child with no saved record would look like an older session
   * after a restart, and the user's own mode would apply. So the child
   * stops (fail closed) when the write fails, and the spawner does not
   * deliver messages to it again in this process.
   */
  private async persistChildLimit(
    tabId: string,
    runtime: ChildRuntime,
    sessionId: string,
    workspaceRoot: string,
    worktreePath: string,
  ): Promise<void> {
    const store = this.metadataStore;
    if (!store) return;
    const limit = this.limitRecordOf(runtime);
    let failure = 'the session record was not written';
    for (let attempt = 0; attempt < CHILD_LIMIT_WRITE_ATTEMPTS; attempt += 1) {
      try {
        const outcome = await store.setChildLimit(sessionId, limit, {
          workspaceId: workspaceRoot,
          name: runtime.policy.childLabel,
          workingDirectory: worktreePath,
        });
        if (outcome === 'kept') await this.keepUserLevel(sessionId, limit);
        if (outcome !== 'missing') return;
        // The store creates the record when it is missing, so this is a
        // fault, not a race. No retry.
        break;
      } catch (error: unknown) {
        failure = errorMessage(error);
      }
      await new Promise<void>((resolve) =>
        this.armTimer(CHILD_LIMIT_WRITE_RETRY_MS, resolve),
      );
    }
    this.log(`the limit of ${tabId} was not saved: ${failure}`);
    if (limit.level !== 'unlimited') {
      this.unsavedLimitIds.add(sessionId);
      // No origin: an automatic stop waits for a quiet child or refuses a busy
      // one, and a child with an unsaved limit would keep running. A restart
      // would resume it without its limit, so it stops now.
      void this.interruptInBackground(tabId, undefined, true).then(
        (stopped) => {
          if (!stopped) {
            this.log(
              `the child ${tabId} could not be stopped after its limit was not saved`,
            );
          }
        },
      );
    }
  }

  /**
   * Hands the child's organization to the recorder. The store upserts, so a
   * second resolve for the same child rewrites the same row. The parent is
   * stored by its SDK id only: the one captured at start, else the parent
   * tab's live SDK id, else none — never the parent's tab id.
   */
  private recordOrganization(
    child: SessionChildRecord,
    realSessionId: string,
  ): void {
    const recorder = this.organizationRecorder;
    if (!recorder) return;
    const parentSessionId =
      child.parentSdkSessionId ?? this.sdkIdOf(child.parentSessionId);
    try {
      recorder.recordAgentStartedSession({
        sessionId: realSessionId,
        workspaceRoot: child.workspaceRoot,
        ...(parentSessionId ? { parentSessionId } : {}),
        worktreePath: child.worktreePath,
        branch: child.branch,
        ...(child.taskId ? { taskId: child.taskId } : {}),
      });
    } catch (error: unknown) {
      // The recorder's contract is never-throw; this only keeps a faulty
      // implementation from breaking the child's bind and grace handling.
      this.log(
        `${child.childSessionId} organization not recorded: ${errorMessage(error)}`,
      );
    }
  }

  private onSessionEnd(payload: SessionEndPayload): void {
    this.levelFollower.forgetAnnounced(payload.sessionId);
    this.sessionCloser?.onTurnSettled(payload.sessionId);
    for (const [id, admission] of this.admissions) {
      const record = this.startupRecords.get(id);
      if (
        record &&
        (admission.returnedQueued || record.startup?.kind === 'queued') &&
        (record.parentSessionId === payload.sessionId ||
          record.parentSdkSessionId === payload.sessionId)
      )
        this.cancelAdmission(
          admission,
          'cancelled before start: parent session ended',
        );
    }
    const child = this.registry.get(payload.sessionId);
    if (!child) return;
    const runtime = this.runtimes.get(child.childSessionId);
    if (!runtime || runtime.stopping) return;
    this.clearChildPause(child);
    if (child.terminalStatus) {
      // A succession in flight marks the record handed-off before its start
      // settles. Keep the cause: a failed start routes this end afterwards.
      if (runtime.succeeding) {
        runtime.endCause = parseSessionEndCause(payload.cause);
      } else if (this.retiring.delete(child.childSessionId)) {
        this.releaseResources(child.childSessionId);
        void this.closeRetiredPredecessor(child.childSessionId, child);
      }
      return;
    }
    runtime.endCause = parseSessionEndCause(payload.cause);
    runtime.turnsSettledAtEnd = child.turnsSettled;
    // A deferred settle waits for the queue to empty, not for the session to
    // end. Settle it now instead of leaving it to the 30s fallback, which
    // would send a stale completion well after this session already ended.
    const deferred = runtime.deferredSettle;
    if (deferred) {
      this.clearDeferredSettle(runtime);
      this.settleCompletedTurn(child, runtime, deferred.event);
    }
    const key = this.firstInputKey(child, runtime);
    if (isProviderNoResponse(runtime.endCause) && child.turnsSettled === 0) {
      this.reserveChildRetry(child, runtime, key, payload);
    } else {
      this.watchdogRecovery.cancel(key);
      runtime.watchdogFailure = undefined;
    }
    // The watchdog ends only an open turn, and the turn-state phase can move to
    // `failed` before this end arrives: a later turn still owes the parent a
    // result. A first turn is owned by the watchdog recovery above.
    const wasWorking =
      this.phaseOf(child) === 'generating' ||
      (child.turnsSettled > 0 && isProviderNoResponse(runtime.endCause));
    this.armGrace(runtime, child.childSessionId, wasWorking);
    this.log(
      `${child.childSessionId} session ended (${runtime.endCause}); ${SESSION_CHILD_GRACE_MS / 1000}s grace armed`,
    );
  }

  private firstInputKey(
    child: SessionChildRecord,
    runtime: ChildRuntime,
  ): string {
    // A new startup generation always gets a new tab/input ID. The retry reuses it.
    return JSON.stringify([
      runtime.lineageId,
      child.successionCount ?? 0,
      child.childSessionId,
    ]);
  }

  private reserveChildRetry(
    child: SessionChildRecord,
    runtime: ChildRuntime,
    key: string,
    payload: SessionEndPayload,
  ): void {
    const id = child.childSessionId;
    const firstInput = runtime.firstInput;
    const host = this.lookupHost();
    const ownsChild = (): boolean => {
      const current = this.registry.get(id);
      return (
        this.runtimes.get(id) === runtime &&
        !!current &&
        !current.terminalStatus &&
        !runtime.stopping &&
        !runtime.succeeding &&
        !runtime.observedTurnResult &&
        current.turnsSettled === 0 &&
        !current.pendingPermission &&
        current.parentSessionId === child.parentSessionId &&
        current.parentSdkSessionId === child.parentSdkSessionId &&
        current.sdkSessionId === child.sdkSessionId
      );
    };
    this.watchdogRecovery.reserve({
      key,
      ended: payload,
      eligible:
        !('piInstruction' in child) &&
        !!firstInput &&
        !!host &&
        !runtime.observedTurnResult &&
        !child.pendingPermission &&
        (!child.sdkSessionId || !!host.recoverAfterWatchdogStop),
      isCurrent: () =>
        ownsChild() &&
        !this.activeIdOf(child) &&
        !this.lifecycle.find(id) &&
        !this.lifecycle.find(payload.sessionId),
      recover: async (endedAt) => {
        if (!host || !firstInput)
          return { recovered: false, reason: 'resume-failed' };
        const outcome = await this.replayChildInput(
          host,
          child,
          firstInput,
          endedAt,
        );
        if (
          outcome.recovered &&
          this.watchdogRecovery.owns(key) &&
          !runtime.watchdogFailure &&
          runtime.endCause &&
          isProviderNoResponse(runtime.endCause)
        ) {
          if (runtime.graceTimer) clearTimeout(runtime.graceTimer);
          runtime.graceTimer = undefined;
          runtime.endCause = undefined;
          this.armFirstTurnWatchdog(runtime, id);
        }
        return outcome;
      },
      fail: (retried) => {
        if (this.runtimes.get(id) !== runtime || runtime.stopping) return;
        runtime.watchdogFailure = retried
          ? formatWatchdogFinalFailure(id)
          : formatWatchdogNoSafeRetry(id);
        if (!runtime.graceTimer) this.armGrace(runtime, id, false);
      },
    });
  }

  private async replayChildInput(
    host: IChildChatSessionHost,
    child: SessionChildRecord,
    input: ChildChatSessionStartInput,
    endedAt: number,
  ): Promise<WatchdogRecoveryOutcome> {
    const prompt = watchdogReplayPrompt(input.prompt);
    if (child.sdkSessionId) {
      return (
        host.recoverAfterWatchdogStop?.({
          sessionId: child.sdkSessionId,
          tabId: child.childSessionId,
          prompt,
          senderName: WATCHDOG_RECOVERY_SENDER,
          endedAt,
        }) ?? { recovered: false, reason: 'resume-failed' }
      );
    }
    // The host can record a stop after SDK teardown has removed the record.
    if (host.wasStoppedSince?.(child.childSessionId, endedAt)) {
      return { recovered: false, reason: 'stopped' };
    }
    const outcome = await this.startOnHost(host, { ...input, prompt });
    if (outcome.started) return { recovered: true };
    return { recovered: false, reason: 'resume-failed' };
  }

  private async onGraceExpired(
    childSessionId: string,
    wasWorking: boolean,
  ): Promise<void> {
    const runtime = this.runtimes.get(childSessionId);
    if (runtime) runtime.graceTimer = undefined;
    const child = this.registry.get(childSessionId);
    if (!child || child.terminalStatus || runtime?.stopping) return;
    if (
      runtime &&
      this.watchdogRecovery.owns(this.firstInputKey(child, runtime))
    ) {
      this.armGrace(runtime, childSessionId, wasWorking);
      return;
    }
    if (this.activeIdOf(child)) {
      if (runtime?.watchdogFailure) {
        void this.sendParentNotice(child, runtime.watchdogFailure);
        runtime.watchdogFailure = undefined;
      }
      // The end was harmless: its cause must not route a later, different end.
      if (runtime) {
        runtime.endCause = undefined;
      }
      this.log(
        `${childSessionId} is live again after its session end; grace expired harmlessly`,
      );
      return;
    }
    const cause = runtime?.endCause ?? 'unknown';
    if (cause === 'unknown')
      this.log(`${childSessionId} session ended with unknown cause`);
    if (runtime?.watchdogFailure && child.turnsSettled === 0) {
      this.failFirstTurn(child, runtime.watchdogFailure, cause);
      return;
    }
    const probe = this.firstTurnProbe(child);
    if (
      routeSessionEndCause(cause) === 'succeed' &&
      firstTurnNotStarted(probe)
    ) {
      // A child that never ran is a failed start, never a succession. A
      // deliberate stop (user, parent, workspace, host) stays a stop.
      this.failFirstTurn(
        child,
        firstTurnFailureText(probe, `session ended: ${cause}`),
      );
      return;
    }
    if (routeSessionEndCause(cause) === 'succeed') {
      const result = await this.succeedChild(
        child,
        'session-ended',
        undefined,
        undefined,
        cause,
      );
      // A succession that already runs, or a child that became terminal while
      // this one waited, owns the outcome: do not end the record under it.
      if (
        result.ok ||
        result.refusal === 'succession-in-progress' ||
        child.terminalStatus
      )
        return;
      this.endOutside(
        child,
        cause,
        wasWorking,
        `automatic successor failed: ${result.detail}`,
      );
      return;
    }
    this.endOutside(child, cause, wasWorking);
  }

  private endOutside(
    child: SessionChildRecord,
    cause: SessionEndCause,
    wasWorking: boolean,
    failure?: string,
  ): void {
    const childSessionId = child.childSessionId;
    const endRuntime = this.runtimes.get(childSessionId);
    // A turn event that settled during the grace already told the parent.
    const turnUnsettled =
      endRuntime?.turnsSettledAtEnd === undefined ||
      endRuntime.turnsSettledAtEnd ===
        (this.registry.get(childSessionId)?.turnsSettled ?? child.turnsSettled);
    if (wasWorking && turnUnsettled) {
      // The turn in flight never settles on its own once the session is gone:
      // push its terminal completion, so the parent does not wait for a child
      // that no longer works. It names the true cause of the end.
      void this.settle(
        childSessionId,
        'failed',
        (isProviderNoResponse(cause)
          ? formatProviderHang(undefined)
          : cause === 'provider-input-closed'
            ? formatProviderInputClosed()
            : `session ended while it worked (${cause})`) +
          (failure ? `; ${failure}` : ''),
        Date.now(),
      );
    }
    const runtime = this.runtimes.get(childSessionId);
    if (runtime) runtime.stopping = true;
    const lanes = this.adoptToParent(child);
    this.registry.markEnded(
      childSessionId,
      'ended',
      `ended outside the spawner (${cause}); uncommitted work is kept in ${child.worktreePath}` +
        (failure ? `; ${failure}` : '') +
        (lanes.length
          ? `; ${lanes.length} running lane(s) moved to the parent session`
          : ''),
      undefined,
      cause,
    );
    if (routeSessionEndCause(cause) === 'stop') {
      this.logger?.info(
        `${LOG_PREFIX} child ${childSessionId} ended outside spawner; worktree ${child.worktreePath}; branch ${child.branch}`,
      );
    }
    this.releaseResources(childSessionId);
    this.releaseBudget(childSessionId);
    this.log(
      `${childSessionId} ended (grace expired); slot, policy, MCP root and budget released`,
    );
  }

  /* ------------------------------------------------------------------------
   * First-turn watchdog (TASK_2026_932 E)
   * ---------------------------------------------------------------------- */

  private firstTurnProbe(child: SessionChildRecord): FirstTurnProbe {
    return {
      ...(child.sdkSessionId ? { sdkSessionId: child.sdkSessionId } : {}),
      turnsSettled: child.turnsSettled,
      phase: this.phaseOf(child),
      awaitingPermission: !!child.pendingPermission,
      lifecycleRecordPresent:
        this.lifecycle.find(child.childSessionId) !== undefined,
    };
  }

  private armFirstTurnWatchdog(
    runtime: ChildRuntime,
    childSessionId: string,
  ): void {
    if (runtime.firstTurnTimer) clearTimeout(runtime.firstTurnTimer);
    runtime.firstTurnTimer = this.armTimer(
      SESSION_CHILD_FIRST_TURN_TIMEOUT_MS,
      () => this.onFirstTurnTimeout(childSessionId),
    );
  }

  private onFirstTurnTimeout(childSessionId: string): void {
    const runtime = this.runtimes.get(childSessionId);
    if (!runtime || runtime.stopping) return;
    runtime.firstTurnTimer = undefined;
    const child = this.registry.get(childSessionId);
    if (!child || child.terminalStatus) return;
    if (
      runtime.graceTimer ||
      this.watchdogRecovery.owns(this.firstInputKey(child, runtime))
    )
      return;
    const probe = this.firstTurnProbe(child);
    if (firstTurnNotStarted(probe) && !probe.awaitingPermission) {
      const seconds = SESSION_CHILD_FIRST_TURN_TIMEOUT_MS / 1000;
      const evidence = firstTurnFailureText(
        probe,
        `no first turn after ${seconds}s`,
      );
      if (probe.phase !== 'generating' && !probe.lifecycleRecordPresent) {
        this.failFirstTurn(child, evidence);
      } else {
        this.log(
          `${childSessionId} ${evidence}; awaiting a confirmed provider end`,
        );
      }
    }
  }

  /** Settle a failed first turn without interrupting the provider. */
  private failFirstTurn(
    child: SessionChildRecord,
    evidence: string,
    cause:
      SessionEndCause | 'first-turn-not-started' = 'first-turn-not-started',
  ): void {
    const childSessionId = child.childSessionId;
    const runtime = this.runtimes.get(childSessionId);
    if (!runtime || child.terminalStatus) return;
    runtime.stopping = true;
    const reason = `${evidence}; worktree kept in ${child.worktreePath}`;
    this.logger?.warn(`${LOG_PREFIX} child ${childSessionId} failed to start`, {
      evidence,
    });
    void this.settle(childSessionId, 'failed', reason, Date.now());
    this.registry.markEnded(childSessionId, 'failed', reason, undefined, cause);
    this.releaseResources(childSessionId);
    this.releaseBudget(childSessionId);
  }

  private onPromptLifecycle(event: PermissionPromptLifecycleEvent): void {
    const child = this.registry.get(event.routingHint);
    if (!child || child.terminalStatus) return;
    const runtime = this.runtimes.get(child.childSessionId);
    if (!runtime) return;
    if (event.phase === 'requested') {
      runtime.pendingRequestId = event.requestId;
      this.clearedQuietTargets.delete(child.childSessionId);
      this.registry.update(child.childSessionId, {
        pendingPermission: {
          toolName: event.toolName,
          description: event.description,
          deniesAt:
            event.timeoutMs === undefined
              ? 'unbounded'
              : new Date(Date.now() + event.timeoutMs).toISOString(),
        },
      });
      this.log(`${child.childSessionId} asks permission for ${event.toolName}`);
      return;
    }
    if (runtime.pendingRequestId !== event.requestId) return;
    runtime.pendingRequestId = undefined;
    this.registry.update(child.childSessionId, {
      pendingPermission: undefined,
    });
    this.log(
      `${child.childSessionId} permission for ${event.toolName}: ${event.outcome}`,
    );
  }

  /* ------------------------------------------------------------------------
   * Settle → completion push or hold
   * ---------------------------------------------------------------------- */

  private async settle(
    childSessionId: string,
    status: SessionChildSettle['status'],
    recap: string | null | undefined,
    timestampMs: number,
    options?: {
      turnRevision?: number;
      cause?: SessionEndCause;
      source?: SettleSource;
    },
  ): Promise<void> {
    const source = options?.source ?? 'hook';
    const cause = options?.cause;
    const runtime = this.runtimes.get(childSessionId);
    // Scan this runtime's small, pruned turn map for the entry a matching
    // `turnRevision` belongs to (TASK_2026_2378 D11, review-codex-3.md
    // finding 1/3: the revision is now a stable per-turn id allocated by
    // `SessionTurnStateRegistry.openTurn`, not a snapshot of raw revision
    // state, so at most 2-3 entries are ever live — a linear scan is
    // intentional, not a missing index).
    let matchedTurn: number | undefined;
    let settled: SettledTurn | undefined;
    if (runtime && options?.turnRevision !== undefined) {
      for (const [t, st] of runtime.settledTurns) {
        if (st.revision === options.turnRevision) {
          matchedTurn = t;
          settled = st;
          break;
        }
      }
    }
    // Synchronous, before any await (TASK_2026_2378 D9/D10): the other
    // source settling the same turn is a dedupe-hit, never a new turn.
    if (
      runtime &&
      settled &&
      matchedTurn !== undefined &&
      !settled.seen[source]
    ) {
      const seen = { ...settled.seen, [source]: true };
      if (source === 'hook' && settled.finalizedBy === 'result') {
        // The authoritative result already settled this turn; a slower hook
        // must not override it.
        runtime.settledTurns.set(matchedTurn, { ...settled, seen });
        return;
      }
      if (source === 'result' && status !== settled.status) {
        // A real status flip (a plain `Stop` settled 'completed', then the
        // query's `result` says `error_max_turns`): re-deliver the SAME turn
        // as a correction, chained after the original delivery, so the
        // parent and `lastCompletion` both end on the authoritative outcome.
        const previous = settled.delivery;
        const delivery = (async () => {
          await previous;
          await this.deliverSettle(
            childSessionId,
            settled.turn,
            status,
            recap,
            timestampMs,
            cause,
            'result',
            true,
          );
        })();
        const entry: SettledTurn = {
          ...settled,
          seen,
          finalizedBy: 'result',
          status,
          ...(cause ? { cause } : {}),
          delivery,
        };
        runtime.settledTurns.set(matchedTurn, entry);
        this.trackDelivery(delivery);
        await delivery;
        return;
      }
      // Same status: at most a cause refinement (e.g. `provider-error` ->
      // `max-turns` while already 'failed'), patched in place.
      runtime.settledTurns.set(matchedTurn, {
        ...settled,
        seen,
        ...(source === 'result' ? { finalizedBy: 'result' as const } : {}),
        ...(cause ? { cause } : {}),
      });
      if (cause) this.correctSettledCause(childSessionId, settled.turn, cause);
      return;
    }
    const current = this.registry.get(childSessionId);
    if (!current) return;
    const turn = current.turnsSettled + 1;
    this.registry.update(childSessionId, { turnsSettled: turn });
    const delivery = this.deliverSettle(
      childSessionId,
      turn,
      status,
      recap,
      timestampMs,
      cause,
      source,
      false,
    );
    if (runtime && options?.turnRevision !== undefined) {
      // Same tick as the `turnsSettled` write, before the notifier resolves,
      // so a racing second source already sees this turn as settled.
      const entry: SettledTurn = {
        revision: options.turnRevision,
        turn,
        finalizedBy: source,
        seen: { hook: source === 'hook', result: source === 'result' },
        status,
        ...(cause ? { cause } : {}),
        delivery,
      };
      runtime.settledTurns.set(turn, entry);
      this.trackDelivery(delivery);
      // Keep the current turn and the immediately-previous one, and never
      // evict an entry whose delivery has not resolved yet (TASK_2026_2378
      // D13): its pending correction still needs the entry. Pending state is
      // read from the promise, so an entry replaced by spread while its
      // delivery ran is still reclaimed once that delivery resolves (D15).
      for (const [key, st] of runtime.settledTurns) {
        if (
          key < turn - 1 &&
          !(st.delivery && this.pendingDeliveries.has(st.delivery))
        ) {
          runtime.settledTurns.delete(key);
        }
      }
    }
    await delivery;
  }

  /**
   * Build the subject, signal the parent and record the delivery for one
   * settled `turn`. `correction` re-signals a turn the parent already heard
   * about with a different outcome (TASK_2026_2378 D10).
   */
  private trackDelivery(delivery: Promise<void>): void {
    this.pendingDeliveries.add(delivery);
    // Both outcomes clear the mark; `settle` awaits `delivery` and owns any
    // rejection.
    void delivery.then(
      () => this.pendingDeliveries.delete(delivery),
      () => this.pendingDeliveries.delete(delivery),
    );
  }

  private async deliverSettle(
    childSessionId: string,
    turn: number,
    status: SessionChildSettle['status'],
    recap: string | null | undefined,
    timestampMs: number,
    cause: SessionEndCause | undefined,
    source: SettleSource,
    correction: boolean,
  ): Promise<void> {
    const turnRecap = (recap && stripSpokenBlock(recap).trim()) || undefined;
    const settleIso = new Date(timestampMs).toISOString();
    const child = turnRecap
      ? this.registry.update(childSessionId, {
          lastRecap: turnRecap,
          lastRecapAt: settleIso,
        })
      : this.registry.get(childSessionId);
    if (!child) return;
    this.deliveriesByChild.set(
      childSessionId,
      (this.deliveriesByChild.get(childSessionId) ?? 0) + 1,
    );
    const pendingInput =
      Boolean(child.pendingPermission) || this.hasPendingQuestion(child);
    const hasNotice = Boolean(child.paused && child.notice);
    const priorQuietHeld = child.heldCompletion?.quiet
      ? child.heldCompletion
      : undefined;
    const priorQuietCarry = child.quietCarry;
    const carriedQuietNote = undeliveredQuietText(child);
    if (priorQuietHeld || priorQuietCarry !== undefined) {
      this.registry.update(childSessionId, {
        ...(priorQuietHeld ? { heldCompletion: undefined } : {}),
        ...(priorQuietCarry !== undefined ? { quietCarry: undefined } : {}),
      });
    }
    try {
      let delivery: SessionChildCompletionDelivery;
      try {
        delivery = await this.notifier.signalSessionChild(
          {
            childSessionId,
            endState: () => {
              const current = this.registry.get(childSessionId);
              if (current?.terminalStatus !== 'stopped') return undefined;
              return {
                status: 'stopped',
                endedAt: current.endedAt ?? 'unknown time',
                reason: current.endReason ?? 'unknown',
              };
            },
            label: child.label,
            ...(child.rollback ? { rollback: child.rollback } : {}),
            ...(!child.sdkSessionId &&
            child.endReason &&
            (child.startup?.kind === 'failed' ||
              /before start/i.test(child.endReason))
              ? { neverStartedReason: child.endReason }
              : {}),
            ...(child.succeededBy ? { succeededBy: child.succeededBy } : {}),
            ...(child.succeededBy &&
            this.registry.get(child.succeededBy)?.undeliveredHeldMessages
              ?.length
              ? {
                  undeliveredHeldMessages: this.registry.get(child.succeededBy)
                    ?.undeliveredHeldMessages,
                }
              : {}),
            parentSessionIds: [
              child.parentSessionId,
              child.parentSdkSessionId,
            ].filter((id): id is string => !!id),
            task: child.task,
            ...(child.taskFolder ? { taskFolder: child.taskFolder } : {}),
            deliverables: child.deliverables,
            worktreePath: child.worktreePath,
            branch: child.branch,
            startedAt: child.startedAt,
            reportsDelivered: child.reportsDelivered,
            ...(child.lastRecap ? { lastRecap: child.lastRecap } : {}),
            ...(child.lastRecapAt ? { lastRecapAt: child.lastRecapAt } : {}),
            ...(turnRecap ? { turnRecap } : {}),
            ...(carriedQuietNote ? { carriedQuietNote } : {}),
            ...(child.lastParentMessageAt
              ? { lastParentMessageAt: child.lastParentMessageAt }
              : {}),
            ...(pendingInput ? { pendingInput: true } : {}),
            ...(hasNotice ? { hasNotice: true } : {}),
            ...(child.phaseKind ? { phaseKind: child.phaseKind } : {}),
            ...(child.phaseDisallowedTools
              ? { phaseDisallowedTools: child.phaseDisallowedTools }
              : {}),
            ...(child.toolProfileApplied ? { toolProfileApplied: true } : {}),
          },
          {
            turn,
            status,
            completedAt: settleIso,
            ...(cause ? { cause } : {}),
            latestCause: () => {
              const settled = this.runtimes
                .get(childSessionId)
                ?.settledTurns.get(turn);
              return settled?.status === status ? settled.cause : undefined;
            },
            ...(correction ? { correction: true } : {}),
          },
        );
      } catch (error: unknown) {
        // degradation-audit: reported - the notifier result-shapes its own
        // failures; a throw here is logged and the turn stays counted.
        this.restorePriorQuietState(
          childSessionId,
          priorQuietHeld,
          priorQuietCarry,
        );
        this.log(
          `completion of ${childSessionId} turn ${turn} failed: ${errorMessage(error)}`,
        );
        return;
      }
      if (child.paused && child.notice && 'envelope' in delivery) {
        const { envelope } = delivery;
        delivery = {
          ...delivery,
          envelope: {
            ...envelope,
            notice: child.notice,
            ...(envelope.completion
              ? { completion: { ...envelope.completion, notice: child.notice } }
              : {}),
          },
        };
      }
      this.recordDelivery(
        childSessionId,
        turn,
        delivery,
        source,
        status,
        priorQuietHeld,
        priorQuietCarry,
      );
    } finally {
      const remaining = (this.deliveriesByChild.get(childSessionId) ?? 1) - 1;
      if (remaining) this.deliveriesByChild.set(childSessionId, remaining);
      else this.deliveriesByChild.delete(childSessionId);
    }
  }

  /**
   * A same-status dedupe-hit with a more specific cause than what was
   * recorded (TASK_2026_2378 D7): correct the cause of `turn` in place on
   * `lastCompletion` and on a held envelope. Never re-notifies the parent and
   * never touches `status`/`verdict` — a status FLIP is a full corrective
   * re-delivery in `settle` instead (D10). When the original delivery is
   * still in flight there is nothing to patch yet; `recordDelivery` applies
   * the corrected cause from `settledTurn` when that delivery lands.
   */
  private correctSettledCause(
    childSessionId: string,
    turn: number,
    cause: SessionEndCause,
  ): void {
    const current = this.registry.get(childSessionId);
    const last = current?.lastCompletion;
    if (!last || last.turn !== turn || last.cause === cause) return;
    const held = current?.heldCompletion;
    this.registry.update(childSessionId, {
      lastCompletion: { ...last, cause },
      ...(held && held.envelope.turn === turn
        ? {
            heldCompletion: {
              ...held,
              envelope: correctEnvelopeCause(held.envelope, cause),
            },
          }
        : {}),
    });
    this.log(`${childSessionId} turn ${turn} cause corrected to ${cause}`);
  }

  private restorePriorQuietState(
    childSessionId: string,
    priorQuietHeld: SessionChildHeldCompletion | undefined,
    priorQuietCarry: string | undefined,
  ): void {
    const current = this.registry.get(childSessionId);
    if (!current) return;
    if (
      priorQuietHeld &&
      !current.heldCompletion &&
      priorQuietCarry === undefined
    ) {
      this.registry.update(childSessionId, { heldCompletion: priorQuietHeld });
      return;
    }
    const fromHeld = priorQuietHeld
      ? extractQuietCarriedText(priorQuietHeld.envelope.text)
      : undefined;
    const priorText =
      fromHeld && priorQuietCarry
        ? combineQuietCarriedTexts(fromHeld, priorQuietCarry)
        : (priorQuietCarry ?? fromHeld);
    if (!priorText) return;
    if (!current.heldCompletion && priorQuietHeld) {
      this.registry.update(childSessionId, {
        heldCompletion: {
          ...priorQuietHeld,
          envelope: replaceQuietCarriedText(priorQuietHeld.envelope, priorText),
        },
      });
      return;
    }
    if (current.heldCompletion?.quiet) {
      const existingText = extractQuietCarriedText(
        current.heldCompletion.envelope.text,
      );
      const merged = existingText
        ? combineQuietCarriedTexts(priorText, existingText)
        : priorText;
      this.registry.update(childSessionId, {
        heldCompletion: {
          ...current.heldCompletion,
          envelope: replaceQuietCarriedText(
            current.heldCompletion.envelope,
            merged,
          ),
        },
      });
      return;
    }
    if (current.heldCompletion && !current.heldCompletion.quiet) {
      const merged = current.quietCarry
        ? combineQuietCarriedTexts(priorText, current.quietCarry)
        : priorText;
      this.registry.update(childSessionId, { quietCarry: merged });
      return;
    }
    const merged = current.quietCarry
      ? combineQuietCarriedTexts(priorText, current.quietCarry)
      : priorText;
    this.registry.update(childSessionId, { quietCarry: merged });
  }

  /**
   * Store the outcome of one delivery. A hook-sourced write landing after the
   * turn's `result` took precedence (TASK_2026_2378 D10) is skipped when it
   * carries a different status, and adopts the result's cause otherwise.
   */
  private recordDelivery(
    childSessionId: string,
    turn: number,
    delivery: SessionChildCompletionDelivery,
    source: SettleSource,
    status: SessionChildSettle['status'],
    priorQuietHeld?: SessionChildHeldCompletion,
    priorQuietCarry?: string,
  ): void {
    const isQuietDelivery =
      delivery.delivered && 'quiet' in delivery && Boolean(delivery.quiet);
    // Monotonic ownership (TASK_2026_2378 D11, review-codex-3.md finding 3):
    // a delivery for a turn OLDER than the turn already recorded on
    // `lastCompletion` is stale — it lost the race to a newer turn's own
    // delivery landing first — and must never overwrite that newer turn's
    // `lastCompletion` or held envelope. This is enforced against the
    // REGISTRY's already-written state, not runtime bookkeeping, so it
    // still holds even if the `settledTurns` map lookup below ever misses.
    const lastWrittenTurn =
      this.registry.get(childSessionId)?.lastCompletion?.turn;
    if (lastWrittenTurn !== undefined && lastWrittenTurn > turn) {
      if (!delivery.delivered || isQuietDelivery) {
        this.restorePriorQuietState(
          childSessionId,
          priorQuietHeld,
          priorQuietCarry,
        );
      }
      this.log(
        `${childSessionId} turn ${turn} delivery stale (already at turn ${lastWrittenTurn}); dropping`,
      );
      return;
    }
    const settled = this.runtimes.get(childSessionId)?.settledTurns.get(turn);
    if (
      source === 'hook' &&
      settled?.turn === turn &&
      settled.finalizedBy === 'result'
    ) {
      if (settled.status !== status) {
        if (!delivery.delivered || isQuietDelivery) {
          this.restorePriorQuietState(
            childSessionId,
            priorQuietHeld,
            priorQuietCarry,
          );
        }
        return;
      }
      if (
        settled.cause &&
        'envelope' in delivery &&
        delivery.envelope.cause !== settled.cause
      ) {
        // Rebuild the envelope with the SAME function a fresh delivery uses
        // to bake a cause into `.text`/`.completion.parentSignal`, instead of
        // patching only the `cause` field (TASK_2026_2378 D13,
        // review-codex-4.md finding 2: a held failure whose notifier call
        // returns AFTER the authoritative result corrected its cause had no
        // same-turn `lastCompletion` yet for `correctSettledCause` to patch,
        // so the parent would otherwise see rendered text for the old cause
        // next to a `cause` field already holding the new one).
        delivery = {
          ...delivery,
          envelope: correctEnvelopeCause(delivery.envelope, settled.cause),
        };
      }
    }
    if (delivery.delivered && 'quiet' in delivery && delivery.quiet) {
      const currentRecord = this.registry.get(childSessionId);
      const currentHeld = currentRecord?.heldCompletion;
      const priorText = combineOptionalQuietTexts(
        priorQuietHeld
          ? extractQuietCarriedText(priorQuietHeld.envelope.text)
          : undefined,
        priorQuietCarry,
      );
      const newerText = extractQuietCarriedText(delivery.envelope.text);
      let nextHeld: SessionChildHeldCompletion | undefined;
      let nextQuietCarry: string | undefined;
      if (currentHeld && !currentHeld.quiet) {
        nextHeld = currentHeld;
        nextQuietCarry = combineOptionalQuietTexts(
          combineOptionalQuietTexts(priorText, currentRecord?.quietCarry),
          newerText,
        );
      } else {
        const currentQuietHeld = currentHeld?.quiet ? currentHeld : undefined;
        const arrivedText = combineOptionalQuietTexts(
          currentQuietHeld
            ? extractQuietCarriedText(currentQuietHeld.envelope.text)
            : undefined,
          currentRecord?.quietCarry,
        );
        const olderText = combineOptionalQuietTexts(priorText, arrivedText);
        if (olderText && newerText) {
          nextHeld = {
            heldSince: new Date().toISOString(),
            envelope: replaceQuietCarriedText(
              delivery.envelope,
              combineQuietCarriedTexts(olderText, newerText),
            ),
            quiet: true as const,
          };
        } else if (newerText) {
          nextHeld = {
            heldSince: new Date().toISOString(),
            envelope: delivery.envelope,
            quiet: true as const,
          };
        } else if (olderText) {
          const quietBase = currentQuietHeld ?? priorQuietHeld;
          nextHeld = quietBase
            ? {
                ...quietBase,
                envelope: replaceQuietCarriedText(
                  quietBase.envelope,
                  olderText,
                ),
              }
            : {
                heldSince: new Date().toISOString(),
                envelope: replaceQuietCarriedText(delivery.envelope, olderText),
                quiet: true as const,
              };
        }
      }
      this.registry.update(childSessionId, {
        heldCompletion: nextHeld,
        quietCarry: nextQuietCarry,
        lastCompletion: {
          turn,
          verdict: delivery.envelope.verdict,
          delivered: true,
          quiet: true,
          ...(delivery.envelope.cause
            ? { cause: delivery.envelope.cause }
            : {}),
        },
      });
      this.log(
        `${childSessionId} turn ${turn} settled (${delivery.envelope.verdict}); quiet (no parent turn started)`,
      );
      return;
    }
    // The notes known at the start of this delivery travelled inside its
    // envelope. A note that is stored now arrived meanwhile and stays.
    const arrivedNote = undeliveredQuietText(
      this.registry.get(childSessionId) ?? {},
    );
    if (delivery.delivered) {
      this.registry.update(childSessionId, {
        heldCompletion: undefined,
        quietCarry: arrivedNote,
        lastCompletion: {
          turn,
          verdict: delivery.envelope.verdict,
          delivered: true,
          ...(delivery.envelope.cause
            ? { cause: delivery.envelope.cause }
            : {}),
        },
      });
      this.log(
        `${childSessionId} turn ${turn} settled (${delivery.envelope.verdict}); delivered to ${delivery.parentSessionId}`,
      );
      return;
    }
    if (delivery.reason === 'already-signalled') {
      this.restorePriorQuietState(
        childSessionId,
        priorQuietHeld,
        priorQuietCarry,
      );
      return;
    }
    const refusal = delivery.detail
      ? `${delivery.reason}: ${delivery.detail}`
      : delivery.reason;
    // Latest wins: a newer settle replaces an older held completion.
    this.registry.update(childSessionId, {
      heldCompletion: {
        heldSince: new Date().toISOString(),
        envelope: delivery.envelope,
      },
      quietCarry: arrivedNote,
      lastCompletion: {
        turn,
        verdict: delivery.envelope.verdict,
        delivered: false,
        refusal,
        ...(delivery.envelope.cause ? { cause: delivery.envelope.cause } : {}),
      },
    });
    this.log(
      `${childSessionId} turn ${turn} settled (${delivery.envelope.verdict}); held for the parent (${refusal})`,
    );
  }

  /* ------------------------------------------------------------------------
   * Helpers
   * ---------------------------------------------------------------------- */

  private hasPendingQuestion(child: SessionChildRecord): boolean {
    try {
      const list = this.permissions.listPendingQuestions?.bind(
        this.permissions,
      );
      if (!list) return false;
      if (list(child.childSessionId).length > 0) return true;
      if (child.sdkSessionId && list(child.sdkSessionId).length > 0) {
        return true;
      }
      return false;
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn; defaults to false so completion settle is not blocked.
      this.logger?.warn(`${LOG_PREFIX} failed to query pending questions`, {
        childSessionId: child.childSessionId,
        error: errorMessage(error),
      });
      return false;
    }
  }

  /** A pending start (status `starting`) of this caller with this id. */
  private ownedPending(
    callerSessionId: string | undefined,
    childSessionId: string,
  ): SessionChildRecord | undefined {
    const caller = SessionId.safeParse(callerSessionId?.trim());
    if (!caller) return undefined;
    const id = childSessionId.trim();
    return this.registry
      .pendingOf(this.ownerIds(caller))
      .find((record) => record.childSessionId === id);
  }

  private resolveOwned(
    callerSessionId: string | undefined,
    childSessionId: string,
    follow = true,
  ): OwnedLookup {
    const caller = SessionId.safeParse(callerSessionId?.trim());
    if (!caller) return { ok: false, refusal: unattributed() };
    const pi = AgentSpawnEnvironment.piCall;
    const child = this.registry.get(childSessionId);
    if (!child || (pi && child.parentSessionId !== caller)) {
      return {
        ok: false,
        refusal: {
          ok: false,
          reason: 'unknown-child',
          detail: `no child session ${childSessionId} is known to this host`,
        },
      };
    }
    if (!this.isParentOf(caller, child)) {
      return {
        ok: false,
        refusal: {
          ok: false,
          reason: 'not-a-child-of-caller',
          detail: `child session ${childSessionId} was started by another session`,
        },
      };
    }
    return {
      ok: true,
      child:
        follow && !pi && child.succeededBy
          ? (this.registry.resolveLatest(childSessionId) ?? child)
          : child,
      caller,
    };
  }

  /** A live child an SDK turn event belongs to; binds the SDK id when found by cwd. */
  private liveChildForEvent(
    sessionId: string,
    cwd: string,
  ): SessionChildRecord | undefined {
    let child = this.registry.get(sessionId);
    if (!child) {
      const byCwd = this.registry.findUniqueUnboundByCwd(cwd);
      if (!byCwd) return undefined;
      child = byCwd;
      if (!byCwd.sdkSessionId && sessionId) {
        child =
          this.registry.bindSdkSessionId(byCwd.childSessionId, sessionId, {
            inferred: true,
          }) ?? byCwd;
        this.log(
          `${byCwd.childSessionId} bound to SDK session ${sessionId} by cwd`,
        );
      }
    }
    if (child.terminalStatus) return undefined;
    const runtime = this.runtimes.get(child.childSessionId);
    if (!runtime || runtime.stopping) return undefined;
    return child;
  }

  private statusOf(child: SessionChildRecord): SessionChildStatus {
    if (child.terminalStatus) return child.terminalStatus;
    const startup = this.startupRecords.get(child.childSessionId)?.startup;
    if (
      startup?.kind === 'queued' ||
      startup?.kind === 'reconciliation-required'
    )
      return startup.kind;
    if (startup?.kind === 'provisioning') return 'starting';
    if (child.paused) return 'paused';
    if (child.pendingPermission) return 'awaiting-permission';
    const phase = this.phaseOf(child);
    switch (phase) {
      case 'generating':
        return 'working';
      case 'awaiting-background':
      case 'sleeping':
        return 'waiting';
      case 'idle':
      case 'failed':
        return this.hasRunningLane(child) ? 'waiting' : 'idle';
      default:
        // Between turns the broadcaster clears the turn-state record when the
        // turn's stream exits, so a child that already settled a turn has no
        // phase left to read. It is idle and ready for another turn, not
        // starting again. A child with no settled turn is still in its
        // first-turn window: the presentation layer labels it
        // "starting (first turn not started)".
        if (child.turnsSettled > 0)
          return this.hasRunningLane(child) ? 'waiting' : 'idle';
        return 'starting';
    }
  }

  listStartup(workspaceRoot: string): SessionChildStartupSnapshot {
    const key = normalizeWorkspaceRoot(workspaceRoot);
    return {
      revision: this.startupRevision,
      rows: [...this.startupRows.values()].filter(
        (row) => normalizeWorkspaceRoot(row.workspaceRoot) === key,
      ),
    };
  }

  onStartupChanged(
    listener: (update: SessionChildStartupUpdate) => void,
  ): () => void {
    this.startupListeners.add(listener);
    return () => {
      this.startupListeners.delete(listener);
    };
  }

  async cancelQueuedStart(
    workspaceRoot: string,
    childSessionId: string,
  ): Promise<SessionChildStartupCancelResult> {
    const row = this.startupRows.get(childSessionId);
    if (
      this.disposed ||
      !SessionId.safeParse(childSessionId) ||
      !workspaceRoot ||
      !isPathWithinRoots(workspaceRoot, this.workspace.getWorkspaceFolders())
    )
      return { kind: 'unavailable' };
    const record = row ?? this.registry.get(childSessionId);
    if (
      !record ||
      normalizeWorkspaceRoot(record.workspaceRoot) !==
        normalizeWorkspaceRoot(workspaceRoot)
    )
      return { kind: 'unavailable' };
    const admission = this.admissions.get(childSessionId);
    if (!admission || admission.cancelled || row?.state.kind !== 'queued')
      return { kind: 'already-advanced' };
    this.cancelAdmission(admission, 'cancelled before start');
    return { kind: 'cancelled' };
  }

  async dismissFailedStart(
    workspaceRoot: string,
    childSessionId: string,
  ): Promise<SessionChildStartupDismissResult> {
    if (
      this.disposed ||
      !SessionId.safeParse(childSessionId) ||
      !workspaceRoot ||
      !isPathWithinRoots(workspaceRoot, this.workspace.getWorkspaceFolders())
    )
      return { kind: 'unavailable' };
    const row = this.startupRows.get(childSessionId);
    if (
      !row ||
      normalizeWorkspaceRoot(row.workspaceRoot) !==
        normalizeWorkspaceRoot(workspaceRoot)
    )
      return { kind: 'unavailable' };
    // Same guards as clearFinished: a runtime or a retire window means a
    // succession can still need the record, and a held completion goes to
    // the parent first.
    const record =
      this.registry.get(childSessionId) ??
      this.startupRecords.get(childSessionId);
    // A failed rollback step can leave a worktree or branch behind. The row
    // is then the only on-screen record of it, so it stays.
    if (
      row.state.kind !== 'failed' ||
      row.state.rollback?.some(
        (step) => !step.ok || step.status === 'failed',
      ) ||
      !record?.terminalStatus ||
      record.heldCompletion ||
      record.quietCarry ||
      this.admissions.has(childSessionId) ||
      this.runtimes.has(childSessionId) ||
      this.retiring.has(childSessionId)
    )
      return { kind: 'not-dismissable' };
    // removeEnded fires onRemoved, which removes the startup row and
    // publishes the removal. A record that is only in the startup history
    // is removed directly.
    if (!this.registry.removeEnded(childSessionId))
      await this.removeStartup(childSessionId);
    this.startStore?.saveAfterClear([...this.startupRecords.values()]);
    this.log(`dismissed failed start ${childSessionId}`);
    return { kind: 'dismissed' };
  }

  private cancelAdmission(admission: StartAdmission, reason: string): void {
    if (admission.cancelled) return;
    admission.cancelled = reason;
    admission.controller.abort();
    this.slotAdmission.cancel(admission.slot);
    this.memoryAdmission.cancel(admission.memory);
  }

  private restoreStartupHistory(): void {
    const records = this.startStore?.load() ?? [];
    let changed = false;
    for (const record of records) {
      if (!record.startup) continue;
      const state: SessionChildStartupState =
        record.terminalStatus ||
        record.startup.kind === 'reconciliation-required'
          ? record.startup
          : {
              kind: 'reconciliation-required',
              detail:
                'The host shut down before this start settled. Verify the worktree and branch before retrying.',
            };
      changed ||= state !== record.startup;
      const restored = { ...record, startup: state };
      this.registry.restoreStartup(restored);
      this.startupRecords.set(record.childSessionId, restored);
      this.startupRows.set(
        record.childSessionId,
        this.startupRow(restored, state),
      );
    }
    if (changed) void this.saveStartup();
  }

  private startupRow(
    record: SessionChildRecord,
    state: SessionChildStartupState,
  ): SessionChildStartupRow {
    const { childSessionId, workspaceRoot, label, branch, startedAt } = record;
    return {
      revision: ++this.startupRevision,
      childSessionId,
      workspaceRoot,
      label,
      branch,
      startedAt,
      state,
    };
  }

  private saveStartup(): Promise<boolean> {
    return (
      this.startStore?.save([...this.startupRecords.values()]) ??
      Promise.resolve(true)
    );
  }

  private setStartup(
    record: SessionChildRecord,
    state: SessionChildStartupState,
  ): Promise<boolean> {
    const updated = { ...record, startup: state };
    const row = this.startupRow(updated, state);
    // Reload terminal records in completion order so pruning retains the same history.
    if (record.terminalStatus)
      this.startupRecords.delete(record.childSessionId);
    this.startupRecords.set(record.childSessionId, updated);
    this.startupRows.set(record.childSessionId, row);
    this.registry.updatePending(updated);
    const saved = this.saveStartup();
    this.publishStartup({ kind: 'changed', row });
    return saved;
  }

  private removeStartup(childSessionId: string): Promise<void> {
    const row = this.startupRows.get(childSessionId);
    if (!row) return Promise.resolve();
    this.startupRows.delete(childSessionId);
    this.startupRecords.delete(childSessionId);
    const saved = this.saveStartup();
    this.publishStartup({
      kind: 'removed',
      revision: ++this.startupRevision,
      workspaceRoot: row.workspaceRoot,
      childSessionId,
    });
    return saved.then(() => undefined);
  }

  private publishStartup(update: SessionChildStartupUpdate): void {
    for (const listener of this.startupListeners) {
      try {
        listener(update);
      } catch (error: unknown) {
        // degradation-audit: reported - observers cannot interfere with startup.
        this.log(`child-start observer failed: ${errorMessage(error)}`);
      }
    }
  }

  private phaseOf(child: SessionChildRecord): SessionTurnPhase | undefined {
    return (
      (child.sdkSessionId
        ? this.turnState.get(child.sdkSessionId)?.phase
        : undefined) ?? this.turnState.get(child.childSessionId)?.phase
    );
  }

  /**
   * Reads the child's CURRENT background tasks from live turn state, with the
   * same identity resolution as `phaseOf`. A `background_tasks_changed`
   * message updates turn state without a new turn-ended event, so a
   * turn-ended snapshot can be stale by the time a deferred settle fires.
   */
  private hasLiveBackgroundTasks(child: SessionChildRecord): boolean {
    const tasks =
      (child.sdkSessionId
        ? this.turnState.get(child.sdkSessionId)?.backgroundTasks
        : undefined) ??
      this.turnState.get(child.childSessionId)?.backgroundTasks;
    return (tasks?.length ?? 0) > 0;
  }

  private isIdleWithoutPendingWork(child: SessionChildRecord): boolean {
    const target = this.activeIdOf(child);
    return (
      this.statusOf(child) === 'idle' &&
      !this.hasRunningLane(child) &&
      (!target ||
        (this.adapter?.listQueuedFollowUps?.(target)?.length ?? 0) === 0)
    );
  }

  /**
   * The child's session is live and its turn runs, its phase is unknown, or a
   * queued follow-up will start its next turn. A retirement waits for that turn.
   */
  private turnRuns(child: SessionChildRecord): boolean {
    const target = this.activeIdOf(child);
    if (!target) return false;
    const phase = this.phaseOf(child);
    return (
      phase === undefined ||
      phase === 'generating' ||
      (this.adapter?.listQueuedFollowUps?.(target)?.length ?? 0) > 0
    );
  }

  /** A Ptah CLI lane the child spawned is still running. */
  private hasRunningLane(child: SessionChildRecord): boolean {
    return this.liveLaneIds(child).length > 0;
  }

  private async stopChildLanes(target: SessionChildRecord): Promise<void> {
    const id = target.childSessionId;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // A lane whose stop() call itself rejected is stamped `stopped` before the
      // kill it never finished (AgentProcessManager.stop), so liveLaneIds no
      // longer finds it. Keep it so a repeated stop still retries the kill.
      const unresolved = this.unresolvedLaneStops.get(id);
      const lanes = [
        ...new Set([
          ...this.liveLaneIds(this.registry.get(id) ?? target),
          ...(unresolved ?? []),
        ]),
      ];
      if (!lanes.length) return;
      let stopped = 0;
      const stops = Promise.allSettled(
        lanes.map(async (agentId) => {
          try {
            await this.agents.stop(agentId);
            stopped++;
            unresolved?.delete(agentId);
          } catch (err: unknown) {
            this.log(`lane ${agentId} stop failed: ${errorMessage(err)}`);
            (
              this.unresolvedLaneStops.get(id) ??
              this.unresolvedLaneStops.set(id, new Set()).get(id)!
            ).add(agentId);
          }
        }),
      );
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          this.log(`lane stop wait timed out for ${id}`);
          resolve();
        }, LANE_STOP_WAIT_MS);
        timer.unref?.();
      });
      await Promise.race([stops, timeout]);
      if (stopped > 0) this.log(`stopped ${stopped} lane(s) of ${id}`);
    } catch (err: unknown) {
      this.log(`lane cleanup failed for ${id}: ${errorMessage(err)}`);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private liveLaneIds(child: SessionChildRecord): string[] {
    const ids = new Set(
      [child.childSessionId, child.sdkSessionId].filter(
        (id): id is string => !!id,
      ),
    );
    return this.agents
      .listTrackedAgents()
      .filter(
        (agent) =>
          isLiveAgentStatus(agent.status) &&
          !!agent.parentSessionId &&
          ids.has(agent.parentSessionId),
      )
      .map((agent) => agent.agentId);
  }

  /** The id the adapter knows the child's live session by, or null when it is not live. */
  private activeIdOf(child: SessionChildRecord): SessionId | null {
    if (!this.adapter) return null;
    for (const raw of [child.childSessionId, child.sdkSessionId]) {
      const id = SessionId.safeParse(raw);
      if (id && this.adapter.isSessionActive(id)) return id;
    }
    return null;
  }

  private sdkIdOf(sessionId: string): string | undefined {
    const record = this.lifecycle.find(sessionId);
    if (record) return record.realSessionId ?? undefined;
    const id = SessionId.safeParse(sessionId);
    // Native opens are keyed by tab id until published. Only the native
    // adapter can confirm that the input itself is a published thread id.
    if (
      id &&
      this.adapter?.isSessionActive(id) &&
      'resolveLiveSessionId' in this.adapter &&
      typeof this.adapter.resolveLiveSessionId === 'function' &&
      this.adapter.resolveLiveSessionId(id) === id
    )
      return id;
    return undefined;
  }

  /**
   * The caller's live permission level. A Codex or provider-session chat is
   * not in the SDK lifecycle, so its level comes from the routing adapter;
   * without this, a Full Auto parent started its child at `ask`.
   */
  private callerPermissionLevel(caller: string): PermissionLevel | undefined {
    const recorded = this.lifecycle.find(caller)?.permissionLevel;
    if (recorded) return recorded;
    const adapter = this.adapter;
    if (
      !adapter ||
      !('getPermissionLevel' in adapter) ||
      typeof adapter.getPermissionLevel !== 'function'
    )
      return undefined;
    const level: unknown = adapter.getPermissionLevel(caller);
    return isPermissionLevel(level) ? level : undefined;
  }

  private isParentOf(sessionId: string, child: SessionChildRecord): boolean {
    const ids = new Set(this.ownerIds(sessionId));
    return (
      ids.has(child.parentSessionId) ||
      (!!child.parentSdkSessionId && ids.has(child.parentSdkSessionId))
    );
  }

  private ownerIds(caller: string): string[] {
    const record = this.lifecycle.find(caller);
    return [
      ...new Set(
        [
          caller,
          record?.tabId,
          record?.realSessionId,
          this.sdkIdOf(caller),
        ].filter((id): id is string => !!id),
      ),
    ];
  }

  private sent(
    child: SessionChildRecord,
    mode: SessionChildSendRequest['mode'],
    effect: Extract<SessionChildSendResult, { delivered: true }>['effect'],
  ): SessionChildSendResult {
    this.registry.update(child.childSessionId, {
      lastParentMessageAt: new Date().toISOString(),
    });
    this.log(`message to ${child.childSessionId} (${mode}): ${effect}`);
    return { delivered: true, effect };
  }

  private snapshotOf(record: SessionChildRecord): SessionChildSnapshot {
    const snapshot: Record<string, unknown> = { ...record };
    delete snapshot['task'];
    delete snapshot['piInstruction'];
    delete snapshot['terminalStatus'];
    delete snapshot['paused'];
    delete snapshot['endCause'];
    delete snapshot['heldCompletion'];
    delete snapshot['quietCarry'];
    delete snapshot['clearWhenCollected'];
    delete snapshot['sdkSessionIdInferred'];
    delete snapshot['phaseKind'];
    delete snapshot['phaseDisallowedTools'];
    delete snapshot['toolProfileApplied'];
    delete snapshot['rollback'];
    const held = record.heldCompletion;
    const latest =
      record.terminalStatus === 'handed-off'
        ? this.registry.resolveLatest(record.childSessionId)
        : undefined;
    const latestSuccessorId =
      latest && latest.childSessionId !== record.childSessionId
        ? latest.childSessionId
        : record.succeededBy;
    const outcome = childOutcomeOf(record, latestSuccessorId);
    const startup =
      this.startupRecords.get(record.childSessionId)?.startup ?? record.startup;
    return {
      ...(snapshot as Omit<
        SessionChildSnapshot,
        'status' | 'heldCompletion' | 'outcome'
      >),
      status: this.statusOf(record),
      ...(startup ? { startup } : {}),
      ...(startup?.kind === 'queued' && startup.reason === 'memory'
        ? { waitingForMemory: true }
        : {}),
      ...(held
        ? {
            heldCompletion: {
              turn: held.envelope.turn,
              verdict: held.envelope.verdict,
              heldSince: held.heldSince,
              ...(held.quiet ? { quiet: true } : {}),
            },
          }
        : {}),
      ...(outcome ? { outcome } : {}),
    };
  }

  private descriptorOf(child: SessionChildRecord): AgentSessionOpenedPayload {
    return {
      tabId: child.childSessionId,
      sessionId: child.sdkSessionId ?? null,
      parentTabId: child.parentSessionId,
      parentSessionId:
        child.parentSdkSessionId ?? this.sdkIdOf(child.parentSessionId) ?? null,
      workspaceRoot: child.workspaceRoot,
      worktreePath: child.worktreePath,
      branch: child.branch,
      label: child.label,
      ...(child.model ? { model: child.model } : {}),
      ...(child.effort ? { effort: child.effort } : {}),
      ...childSettingSources(child),
      ...(child.taskId ? { taskId: child.taskId } : {}),
      displayPrompt: child.task,
      startedAt: Date.parse(child.startedAt),
    };
  }

  /** Clear timers and release the policy and MCP root of an ended child. */
  private releaseResources(childSessionId: string): void {
    const runtime = this.runtimes.get(childSessionId);
    if (!runtime) return;
    const child = this.registry.get(childSessionId);
    if (child) {
      this.clearChildPause(child);
      this.watchdogRecovery.forget(this.firstInputKey(child, runtime));
    }
    this.runtimes.delete(childSessionId);
    this.unresolvedLaneStops.delete(childSessionId);
    this.clearTimers(runtime);
    runtime.releasePolicy?.();
    runtime.releasePolicy = undefined;
    if (runtime.mcpRoot) {
      void this.releaseMcpRoot(runtime.mcpRoot);
      runtime.mcpRoot = undefined;
    }
  }

  private async releaseMcpRoot(
    root: string,
  ): Promise<SessionChildRollbackStep> {
    if (!this.rootRegistrar) return { step: 'release-mcp-root', ok: true };
    try {
      await this.rootRegistrar.releaseRoot(root);
      return { step: 'release-mcp-root', ok: true };
    } catch (error: unknown) {
      // degradation-audit: reported - a release failure never blocks an end
      // or a rollback; it is logged and reported in the rollback table.
      const detail = errorMessage(error);
      this.log(`MCP root release for ${root} failed: ${detail}`);
      return { step: 'release-mcp-root', ok: false, detail };
    }
  }

  /**
   * Interrupt an ended child without awaiting; its budget entry is released
   * once the interrupt settles, so a result the run emits meanwhile cannot
   * bring the entry back. A stop that fails releases the entry when it has no
   * origin, unless `keepBudgetOnFailure` is set: a child that keeps running
   * after a failed stop still holds its slot.
   */
  private interruptInBackground(
    childSessionId: string,
    origin?: string,
    keepBudgetOnFailure = false,
  ): Promise<boolean> {
    const id = SessionId.safeParse(childSessionId);
    if (!this.adapter || !id) {
      this.releaseBudget(childSessionId);
      return Promise.resolve(false);
    }
    return this.verifyAndHardStop(
      childSessionId,
      this.registry.get(childSessionId)?.sdkSessionId,
      origin,
    )
      .then((result) => {
        if (!result.stopped) {
          this.log(
            `interrupt of ${childSessionId} ended the child but its adapter session is still alive (hard end did not stop it)`,
          );
        }
        if (result.stopped || (!origin && !keepBudgetOnFailure))
          this.releaseBudget(childSessionId);
        return result.stopped;
      })
      .catch((error: unknown) => {
        // degradation-audit: reported - caller receives a failed stop and diagnostics.
        this.log(
          `interrupt of ${childSessionId} failed: ${errorMessage(error)}`,
        );
        if (!origin && !keepBudgetOnFailure) this.releaseBudget(childSessionId);
        return false;
      });
  }

  /**
   * Release the session budget entry of a child that truly ended, under each
   * key it may be held under (its tab id and its SDK id once bound).
   */
  private releaseBudget(childSessionId: string): void {
    const budget = this.sessionBudget;
    if (!budget) return;
    const sdkSessionId = this.registry.get(childSessionId)?.sdkSessionId;
    const keys = new Set([childSessionId]);
    if (sdkSessionId) keys.add(sdkSessionId);
    for (const key of keys) {
      try {
        budget.release(key);
      } catch (error: unknown) {
        // degradation-audit: reported - a budget release failure never blocks
        // a child's end; it is logged.
        this.log(
          `budget release for ${childSessionId} failed: ${errorMessage(error)}`,
        );
      }
    }
  }

  private clearDeferredSettle(runtime: ChildRuntime): void {
    if (!runtime.deferredSettle) return;
    clearTimeout(runtime.deferredSettle.timer);
    runtime.deferredSettle = undefined;
  }

  private clearTimers(runtime: ChildRuntime): void {
    this.clearDeferredSettle(runtime);
    if (runtime.runtimeTimer) clearTimeout(runtime.runtimeTimer);
    if (runtime.warnTimer) clearTimeout(runtime.warnTimer);
    if (runtime.retireTimer) clearTimeout(runtime.retireTimer);
    if (runtime.graceTimer) clearTimeout(runtime.graceTimer);
    if (runtime.firstTurnTimer) clearTimeout(runtime.firstTurnTimer);
    runtime.runtimeTimer = undefined;
    runtime.firstTurnTimer = undefined;
    runtime.warnTimer = undefined;
    runtime.retireTimer = undefined;
    runtime.graceTimer = undefined;
  }

  /** A yolo child has no limit, so it has no policy. */
  private registerPolicy(
    childSessionId: string,
    runtime: ChildRuntime,
  ): (() => void) | undefined {
    return runtime.permissionLevel === 'yolo'
      ? undefined
      : this.policies.register(childSessionId, runtime.policy);
  }

  private policyFor(
    settings: SessionChildSettings,
    label: string,
    worktreePath: string,
    parentRoutingId: string,
    branch: string,
    permissionLevel: PermissionLevel | undefined,
  ): UnattendedSessionPolicy {
    return {
      bashAllowlist: settings.bashAllowlist,
      writableRoot: worktreePath,
      denyWindowMs: settings.permissionDenyWindowMs,
      ownerLabel: `child session ${label}`,
      parentRoutingId,
      childLabel: `${label} (${branch})`,
      // Same rule as the start guard: only a yolo child has no limit. The
      // adapter reads this mark to store the limit in the first record.
      ...(permissionLevel === 'yolo' ? {} : { limitedByChild: true }),
    };
  }

  private armRuntimeCap(runtime: ChildRuntime, childSessionId: string): void {
    if (runtime.runtimeTimer) clearTimeout(runtime.runtimeTimer);
    if (runtime.warnTimer) clearTimeout(runtime.warnTimer);
    runtime.warnTimer = this.armTimer(
      runtimeWarnDelayMs(runtime.settings),
      () => {
        void this.onRuntimeWarning(childSessionId);
      },
    );
    runtime.runtimeStartedAt ??= Date.now();
    runtime.runtimeTimer = this.armTimer(
      runtime.settings.maxRuntimeMinutes * 60_000,
      () => {
        runtime.runtimeTimer = undefined;
        const child = this.registry.get(childSessionId);
        if (child && !child.terminalStatus && !runtime.stopping) {
          this.armRuntimeCap(runtime, childSessionId);
        }
      },
    );
  }

  private async onRuntimeWarning(childSessionId: string): Promise<void> {
    const child = this.registry.get(childSessionId);
    const runtime = this.runtimes.get(childSessionId);
    if (
      !child ||
      child.terminalStatus ||
      child.paused ||
      !runtime ||
      runtime.stopping
    )
      return;
    runtime.warnTimer = undefined;
    if (this.isIdleWithoutPendingWork(child)) {
      this.log(
        `${childSessionId} runtime warning skipped: idle without pending work`,
      );
      return;
    }
    const target = this.activeIdOf(child);
    if (!target || !this.adapter) {
      this.log(`${childSessionId} runtime warning skipped: no live session`);
      return;
    }
    try {
      await this.adapter.sendMessageToSession(
        target,
        renderRuntimeCapWarning({
          capMinutes: runtime.settings.maxRuntimeMinutes,
          elapsedMinutes:
            (Date.now() - (runtime.runtimeStartedAt ?? Date.now())) / 60_000,
          handoffPath: relative(
            child.worktreePath,
            sessionChildHandoffPath(child),
          ),
        }),
        { origin: { kind: 'peer', from: 'ptah-host', name: 'Ptah host' } },
      );
    } catch (error: unknown) {
      // degradation-audit: reported - warning delivery failure leaves the session running.
      this.log(
        `${childSessionId} runtime warning failed: ${errorMessage(error)}`,
      );
    }
  }

  private toolDisposition(): SessionToolDispositionRegistry | undefined {
    const token = SDK_TOKENS.SDK_SESSION_TOOL_DISPOSITION;
    return this.container?.isRegistered(token, true)
      ? this.container.resolve<SessionToolDispositionRegistry>(token)
      : undefined;
  }

  private clearChildPause(child: SessionChildRecord): void {
    this.toolDisposition()?.clear({
      tabId: child.childSessionId,
      sdkSessionId: child.sdkSessionId,
    });
    this.registry.clearPause(child.childSessionId);
  }

  private resumeChild(child: SessionChildRecord, runtime: ChildRuntime): void {
    this.clearChildPause(child);
    runtime.escalationPublished = false;
    this.armRuntimeCap(runtime, child.childSessionId);
  }

  private pauseChild(
    child: SessionChildRecord,
    runtime: ChildRuntime,
    reason: 'succession-limit' | 'successor-start-failed',
  ): void {
    const disposition = this.toolDisposition();
    const notice: AgentActionNotice = {
      actor: 'ptah-budget',
      action: 'paused',
      reason,
      nextStep: 'review-live-agent',
      ...(reason === 'succession-limit'
        ? {
            measured: child.successionCount ?? 0,
            limit: runtime.settings.maxSuccessions,
          }
        : {}),
    };
    if (!this.registry.markPaused(child.childSessionId, notice)) return;
    disposition?.set(
      { tabId: child.childSessionId, sdkSessionId: child.sdkSessionId },
      { phase: 'paused', notice },
    );
    if (runtime.escalationPublished) return;
    runtime.escalationPublished = true;
    const text = `${formatChildPauseNotice(notice, child.childSessionId)} Send a message with ptah_session_send to resume work in the live child.`;
    void this.sendParentNotice(
      child,
      disposition
        ? text
        : `${text} This host has no verified tool gate and the child may still be running tools.`,
    );
  }

  /** Ends a child that would keep a wider level than its parent. */
  private async endChildAboveParent(
    child: SessionChildRecord,
    reason: string,
  ): Promise<void> {
    // No origin: an automatic stop would wait for a quiet child.
    const stopped = await this.interruptInBackground(
      child.childSessionId,
      undefined,
      true,
    );
    const outcome = stopped
      ? 'was stopped'
      : 'could not be stopped and may still run; stop it from its tab';
    const text = `Child session ${child.childSessionId} ${outcome}, because ${reason}. Its worktree and branch are kept.`;
    this.log(text);
    void this.sendParentNotice(child, text);
  }

  private onHeldPeerMessagesDropped(event: HeldPeerMessagesDropped): void {
    const child = event.sessionIds
      .map((id) => this.registry.get(id))
      .find((record) => record !== undefined);
    if (!child) return;
    this.log(
      `${child.childSessionId} ended with ${event.messages.length} held message(s) not delivered`,
    );
    this.reportLostHeld(
      child,
      event.messages,
      'the session ended before they ran',
    );
  }

  /**
   * Sends the parent one notice for its own lost messages. Messages of other
   * senders (lane notices, agent reports, the host) are only logged: the
   * parent did not write them and cannot send them again.
   */
  private reportLostHeld(
    child: SessionChildRecord,
    messages: readonly HeldPeerMessage[],
    reason: string,
  ): void {
    const owner = this.registry.get(child.childSessionId) ?? child;
    const senderOf = ({ origin }: HeldPeerMessage): string | undefined =>
      origin.kind === 'peer' && origin.from.startsWith(SESSION_ORIGIN_PREFIX)
        ? origin.from.slice(SESSION_ORIGIN_PREFIX.length)
        : undefined;
    const direct = messages.filter((message) => {
      const sender = senderOf(message);
      return sender !== undefined && this.isParentOf(sender, owner);
    });
    const handoffs = this.handoffStore();
    const unmatched = messages.filter(
      (message) => !direct.includes(message) && senderOf(message) !== undefined,
    );
    if (!handoffs || unmatched.length === 0) {
      this.finishLostHeld(child, messages, direct, reason);
      return;
    }
    // A parent that handed off after it sent the message is no longer the child's parent id,
    // but its handoff lineage still leads to the current parent.
    void (async () => {
      let records: Awaited<ReturnType<SessionHandoffAckStore['records']>> = [];
      try {
        records = await handoffs.records();
      } catch (error: unknown) {
        this.log(`held message lineage lookup failed: ${errorMessage(error)}`);
      }
      const parentNow = latestDeliveryTarget(records, owner.parentSessionId);
      const successors = unmatched.filter(
        (message) =>
          latestDeliveryTarget(records, senderOf(message) as string) ===
          parentNow,
      );
      // The host is shutting down: a notice now would go to a parent that is not told of every loss.
      if (this.disposed) {
        this.log(
          `${child.childSessionId} lost ${messages.length} held message(s) at shutdown, because ${reason}`,
        );
        return;
      }
      this.finishLostHeld(
        child,
        messages,
        messages.filter(
          (message) => direct.includes(message) || successors.includes(message),
        ),
        reason,
      );
    })().catch((error: unknown) =>
      this.log(
        `${child.childSessionId} lost-message report failed: ${errorMessage(error)}`,
      ),
    );
  }

  private finishLostHeld(
    child: SessionChildRecord,
    messages: readonly HeldPeerMessage[],
    fromParent: readonly HeldPeerMessage[],
    reason: string,
  ): void {
    const others = messages.length - fromParent.length;
    if (others > 0) {
      this.log(
        `${child.childSessionId} lost ${others} held message(s) that its parent did not send, because ${reason}`,
      );
    }
    if (fromParent.length === 0) return;
    void this.sendParentNotice(
      child,
      lostHeldMessagesNotice(child.childSessionId, fromParent, reason),
    );
  }

  private handoffStore(): SessionHandoffAckStore | null {
    const token = CLI_AGENT_RUNTIME_TOKENS.SESSION_HANDOFF_ACK_STORE;
    return this.container?.isRegistered(token, true)
      ? this.container.resolve<SessionHandoffAckStore>(token)
      : null;
  }

  private async sendParentNotice(
    child: SessionChildRecord,
    message: string,
  ): Promise<void> {
    try {
      const handoffs = this.handoffStore();
      // The record can be cleared before the notice; the given one still names the parent.
      const { parentSessionId } =
        this.registry.get(child.childSessionId) ?? child;
      const forwarded = await deliveryTarget(
        handoffs,
        parentSessionId,
        (error) =>
          this.log(
            `parent notice lineage lookup failed: ${errorMessage(error)}`,
          ),
      );
      const target = SessionId.safeParse(forwarded);
      const current = this.registry.get(child.childSessionId);
      if (current && current.parentSessionId !== parentSessionId) {
        this.log(
          `${child.childSessionId} parent notice dropped: child ownership changed during lookup`,
        );
        return;
      }
      if (!target || !this.adapter?.isSessionActive(target)) {
        this.log(
          `${child.childSessionId} parent notice dropped: verified parent is inactive`,
        );
        return;
      }
      await this.adapter.sendMessageToSession(target, message, {
        origin: { kind: 'peer', from: 'ptah-host', name: 'Ptah host' },
      });
    } catch (error: unknown) {
      this.log(
        `${child.childSessionId} parent notice delivery failed: ${errorMessage(error)}`,
      );
    }
  }

  private adoptToParent(child: SessionChildRecord): string[] {
    const adopted = this.agents.adoptLanes(
      [child.childSessionId, child.sdkSessionId].filter(
        (id): id is string => !!id,
      ),
      child.parentSessionId,
    );
    this.agents.settleLaneAdoption(adopted, 'kept');
    return adopted;
  }

  /** Called by the child itself from its handoff tool. */
  async succeed(
    request: SessionChildSuccessionRequest,
  ): Promise<SessionChildSuccessionResult> {
    const child = this.registry.get(request.callerSessionId);
    if (!child || child.terminalStatus) {
      // After an app restart the registry is empty, but a resumed limited
      // child still has its stored policy. It cannot hand off yet, and it must
      // not open an unrestricted top-level session instead.
      const restored = !child && this.isChildSession(request.callerSessionId);
      return {
        ok: false,
        refusal: 'not-a-live-child',
        detail: restored
          ? 'this limited child session was resumed after an app restart, so it cannot hand off to a new session. Report your result to the parent session, which can start a new child session.'
          : 'caller is not a live child',
      };
    }
    const result = await this.succeedChild(
      child,
      'child-handoff',
      request.prompt,
      request.label,
      undefined,
      request.handoffPath,
    );
    if (
      !result.ok &&
      (result.refusal === 'session-start-failed' ||
        result.refusal === 'max-successions-reached')
    ) {
      const current = this.registry.get(child.childSessionId);
      const runtime = this.runtimes.get(child.childSessionId);
      if (current && runtime && !runtime.endCause) {
        this.pauseChild(
          current,
          runtime,
          result.refusal === 'max-successions-reached'
            ? 'succession-limit'
            : 'successor-start-failed',
        );
      } else if (result.refusal === 'session-start-failed') {
        this.recoverDeadCaller(child.childSessionId);
      }
    } else if (!result.ok && result.refusal === 'live-work') {
      // The session can end while the stored limit is read.
      this.recoverDeadCaller(child.childSessionId);
    }
    return result;
  }

  /**
   * A failed tool-driven succession returns its refusal to the child. A child
   * whose session ended while that succession ran cannot act on the refusal,
   * and its session end was not routed. Route it now through the end-grace.
   */
  private recoverDeadCaller(childSessionId: string): void {
    const child = this.registry.get(childSessionId);
    const runtime = this.runtimes.get(childSessionId);
    if (!child || child.terminalStatus || !runtime || runtime.stopping) return;
    if (this.activeIdOf(child)) return;
    this.armGrace(runtime, childSessionId, false);
    this.log(
      `${childSessionId} session ended during a failed handoff (${runtime.endCause ?? 'unknown'}); ${SESSION_CHILD_GRACE_MS / 1000}s grace armed`,
    );
  }

  private async succeedChild(
    child: SessionChildRecord,
    cause: 'child-handoff' | 'session-ended',
    prompt?: string,
    label?: string,
    endCause?: string,
    /** The file the child itself wrote; without it the default location is used. */
    writtenHandoffPath?: string,
  ): Promise<SessionChildSuccessionResult> {
    const runtime = this.runtimes.get(child.childSessionId);
    if (this.disposed || child.terminalStatus || !runtime || runtime.stopping)
      return {
        ok: false,
        refusal: 'not-a-live-child',
        detail: 'child is no longer live',
      };
    if (runtime.succeeding)
      return {
        ok: false,
        refusal: 'succession-in-progress',
        detail: 'succession is already running',
      };
    if ('piInstruction' in child)
      return {
        ok: false,
        refusal: 'session-start-failed',
        detail: 'Starting a successor for a Pi child requires new approval.',
      };
    if ((child.successionCount ?? 0) >= runtime.settings.maxSuccessions)
      return {
        ok: false,
        refusal: 'max-successions-reached',
        detail: 'max successions reached',
      };
    const host = this.lookupHost();
    if (!host || !this.adapter)
      return {
        ok: false,
        refusal: 'chat-runtime-unavailable',
        detail: 'chat runtime unavailable',
      };
    const settings = readSessionChildSettings(this.workspace);
    // Held during the read, so a second succession cannot start meanwhile.
    runtime.succeeding = true;
    let resolved: SuccessorLevel;
    try {
      resolved = await this.successorLevelOf(child, runtime);
    } finally {
      runtime.succeeding = false;
    }
    // The child can end or change while its record is read.
    child = this.registry.get(child.childSessionId) ?? child;
    if (
      this.disposed ||
      child.terminalStatus ||
      runtime.stopping ||
      this.runtimes.get(child.childSessionId) !== runtime
    )
      return {
        ok: false,
        refusal: 'not-a-live-child',
        detail: 'child is no longer live',
      };
    const successorLevel = resolved.level;
    // A limit that cannot be saved would give a restart the user's mode, so
    // a level below yolo without a store is refused, as at the start.
    if (!this.metadataStore && successorLevel !== 'yolo') {
      const detail =
        'this host cannot save the limit of a limited child session';
      this.log(`succession refused (session-start-failed): ${detail}`);
      return { ok: false, refusal: 'session-start-failed', detail };
    }
    const successorId = SessionId.create();
    if (cause === 'child-handoff') {
      const caller = this.readChildHandoff(child.childSessionId);
      if (!caller?.work || caller.work.length) {
        return {
          ok: false,
          refusal: 'live-work',
          detail: handoffLiveWorkDetail(caller?.work),
        };
      }
      runtime.handoffOwner = caller.owner;
    }
    const parentSdkSessionId =
      child.parentSdkSessionId ?? this.sdkIdOf(child.parentSessionId);
    const successor: SessionChildRecord = {
      childSessionId: successorId,
      parentSessionId: child.parentSessionId,
      ...(parentSdkSessionId ? { parentSdkSessionId } : {}),
      label: label?.trim() || child.label,
      ...(child.model ? { model: child.model } : {}),
      ...(child.effort ? { effort: child.effort } : {}),
      ...childSettingSources(child),
      ...(child.settingReason ? { settingReason: child.settingReason } : {}),
      ...(child.taskId ? { taskId: child.taskId } : {}),
      branch: child.branch,
      baseRef: child.baseRef,
      workspaceRoot: child.workspaceRoot,
      worktreePath: child.worktreePath,
      ...(child.taskFolder ? { taskFolder: child.taskFolder } : {}),
      deliverables: child.deliverables,
      subagentPtahTools: child.subagentPtahTools,
      startedAt: child.startedAt,
      turnsSettled: 0,
      reportsDelivered: 0,
      reportsRefused: 0,
      task: child.task,
      ...(child.phaseKind ? { phaseKind: child.phaseKind } : {}),
      ...(child.phaseDisallowedTools
        ? { phaseDisallowedTools: child.phaseDisallowedTools }
        : {}),
      ...(child.toolProfileApplied ? { toolProfileApplied: true } : {}),
    };
    const nextRuntime: ChildRuntime = {
      lineageId: runtime.lineageId,
      worktree: runtime.worktree,
      settings,
      permissionLevel: successorLevel,
      ...(resolved.userLevel ? { userLevel: resolved.userLevel } : {}),
      ...(resolved.narrowOnly ? { narrowOnly: true } : {}),
      model: runtime.model,
      effort: runtime.effort,
      policy: this.policyFor(
        settings,
        successor.label,
        successor.worktreePath,
        successor.parentSessionId,
        successor.branch,
        successorLevel,
      ),
      stopping: false,
      succeeding: false,
      settledTurns: new Map(),
    };
    runtime.succeeding = true;
    runtime.replayQueued = false;
    let adopted: string[] = [];
    let stoppedMidSuccession = false;
    let blockedDetail: string | undefined;
    let claimed: readonly HeldPeerMessage[] = [];
    try {
      this.registry.succeed(
        child.childSessionId,
        successor,
        successionEndReason(successorId, cause),
      );
      // Claim before any wait: a turn end of the predecessor during the waits
      // below would run a held message on the session that is being retired.
      claimed = this.adapter.claimHeldPeerMessages(
        child.childSessionId as SessionId,
      );
      this.runtimes.set(successorId, nextRuntime);
      nextRuntime.releasePolicy = this.registerPolicy(successorId, nextRuntime);
      await this.retainMcpRoot(
        successorId,
        nextRuntime,
        successor.worktreePath,
      );
      // A parent stop can run during the awaited retain. It ends the successor
      // and releases its runtime, so the host must not start it afterwards.
      if (
        nextRuntime.stopping ||
        this.runtimes.get(successorId) !== nextRuntime
      ) {
        stoppedMidSuccession = true;
        throw new Error('successor was stopped before it started');
      }
      adopted = this.agents.adoptLanes(
        [child.childSessionId, child.sdkSessionId].filter(
          (id): id is string => !!id,
        ),
        successorId,
      );
      const handoffPath =
        writtenHandoffPath?.trim() || sessionChildHandoffPath(child);
      let handoffExists = false;
      try {
        await access(handoffPath);
        handoffExists = true;
      } catch {
        // degradation-audit: reported - missing handoff is explicitly described in successor prompt.
        this.log(`${child.childSessionId} handoff file absent: ${handoffPath}`);
      }
      // The parent can go lower during the waits above. A level that the user
      // set stays. No wait from here to the start on the host.
      const startLevel = resolved.userLevel
        ? successorLevel
        : (narrowerChildLevel(
            successorLevel,
            this.policies.parentLevelOf(child.parentSessionId),
          ) ?? successorLevel);
      if (startLevel !== successorLevel) {
        if (!this.metadataStore)
          throw new Error(
            'this host cannot save the limit of a limited child session',
          );
        nextRuntime.permissionLevel = startLevel;
        if (!nextRuntime.policy.limitedByChild) {
          nextRuntime.policy = { ...nextRuntime.policy, limitedByChild: true };
          nextRuntime.releasePolicy = this.registerPolicy(
            successorId,
            nextRuntime,
          );
        }
      }
      const contract = renderSessionChildContract({
        parentLabel: `session ${child.parentSessionId}`,
        label: successor.label,
        branch: child.branch,
        worktreePath: child.worktreePath,
        bashAllowlist: settings.bashAllowlist,
        denyWindowMs: settings.permissionDenyWindowMs,
        permissionLevel: startLevel,
        ...(child.taskFolder ? { taskFolder: child.taskFolder } : {}),
        deliverables: child.deliverables,
      });
      if (runtime.handoffOwner) {
        const current = this.readChildHandoff(child.childSessionId);
        const work =
          current?.owner.id === runtime.handoffOwner.id &&
          current.owner.runtime === runtime.handoffOwner.runtime
            ? current.work
            : undefined;
        if (!work || work.length) {
          blockedDetail = handoffLiveWorkDetail(work);
          throw new Error('handoff live work');
        }
      }
      const outcome = await this.startOnHost(host, {
        tabId: successorId,
        workspaceRoot: child.workspaceRoot,
        worktreePath: child.worktreePath,
        prompt: composeSessionChildPrompt(
          contract,
          renderSuccessorTask({
            predecessorId: child.childSessionId,
            cause,
            originalTask: child.task,
            handoffPath,
            handoffExists,
            adoptedLanes: adopted,
            ...(prompt ? { prompt } : {}),
            ...(endCause ? { endCause } : {}),
          }),
        ),
        descriptor: this.descriptorOf(successor),
        sessionName: successor.label,
        permissionLevel: startLevel,
        ...(runtime.model ? { model: runtime.model } : {}),
        ...(runtime.effort ? { effort: runtime.effort } : {}),
      });
      if (!outcome.started) throw new Error(outcome.error);
      this.levelFollower.reconcile(successorId, 'new');
      // The successor runs from here. The transfer below waits for the turns of
      // the replayed messages, so the timers must not wait for it.
      this.armRuntimeCap(nextRuntime, successorId);
      this.armFirstTurnWatchdog(nextRuntime, successorId);
      const claimedEarly = claimed;
      // From here the successor owns them; a later failure must not resend them.
      // The transfer never throws: it returns what it could not deliver.
      claimed = [];
      const undelivered = await transferHeldPeerMessages(
        this.adapter,
        child.childSessionId as SessionId,
        successorId,
        (message) => this.log(message),
        claimedEarly,
        () => {
          runtime.replayQueued = true;
        },
      );
      if (undelivered.length > 0) {
        this.registry.update(successorId, {
          undeliveredHeldMessages: undelivered,
        });
      }
      this.agents.settleLaneAdoption(adopted, 'kept');
      this.releaseBudget(child.childSessionId);
      void this.settle(
        child.childSessionId,
        'handed-off',
        undefined,
        Date.now(),
      );
      if (cause === 'child-handoff') {
        this.retiring.add(child.childSessionId);
        if (!child.paused) {
          runtime.retireTimer = this.armTimer(60_000, () =>
            this.retirePredecessor(child.childSessionId),
          );
        } else if (this.turnRuns(child)) {
          this.log(
            `${child.childSessionId} is paused; retires at its turn end`,
          );
        } else {
          // Its turn already ended (the handoff tool returned late): it is idle.
          this.retirePredecessor(child.childSessionId);
        }
      } else {
        runtime.stopping = true;
        this.releaseResources(child.childSessionId);
        void this.closeRetiredPredecessor(child.childSessionId, child);
      }
      this.log(`${child.childSessionId} handed off to ${successorId}`);
      return {
        ok: true,
        successor: this.snapshotOf(this.registry.get(successorId) ?? successor),
        adoptedLanes: adopted,
        tabOpened: outcome.uiAnnounced,
      };
    } catch (error: unknown) {
      // degradation-audit: reported - failed successor start reverts adoption and link; shared worktree is kept.
      try {
        this.agents.settleLaneAdoption(adopted, 'reverted');
        nextRuntime.releasePolicy?.();
        // Clear before release: retention is counted, so a second release by a
        // later teardown would drop the predecessor's hold on the shared root.
        const successorRoot = nextRuntime.mcpRoot;
        nextRuntime.mcpRoot = undefined;
        if (successorRoot) await this.releaseMcpRoot(successorRoot);
        if (stoppedMidSuccession) {
          // The parent stopped the successor: keep that stop. The predecessor
          // stays handed off and is retired, never made live again.
          this.retirePredecessor(child.childSessionId);
        } else {
          this.runtimes.delete(successorId);
          this.registry.revertSuccession(child.childSessionId, successorId);
          runtime.handoffOwner = undefined;
        }
      } finally {
        // Also when the cleanup throws: the claimed messages exist only here.
        // No wait since the revert, so no send gets ahead of them.
        await this.returnClaimedHeld(
          child,
          runtime,
          this.adapter,
          claimed,
          successorId,
          stoppedMidSuccession,
        );
      }
      if (blockedDetail)
        return { ok: false, refusal: 'live-work', detail: blockedDetail };
      this.log(
        `${child.childSessionId} successor start failed: ${errorMessage(error)}`,
      );
      return {
        ok: false,
        refusal: 'session-start-failed',
        detail: errorMessage(error),
      };
    } finally {
      runtime.succeeding = false;
      runtime.replayQueued = false;
    }
  }

  /** Gives claimed messages back to a child whose handoff failed. */
  private async returnClaimedHeld(
    child: SessionChildRecord,
    runtime: ChildRuntime,
    adapter: IAgentAdapter,
    claimed: readonly HeldPeerMessage[],
    successorId: string,
    stopped: boolean,
  ): Promise<void> {
    if (claimed.length === 0) return;
    const reason = `the handoff to ${successorId} failed`;
    // A stopped handoff retires the predecessor, so nothing can go back to it.
    if (stopped) {
      this.reportLostHeld(child, claimed, reason);
      return;
    }
    runtime.returningHeld = true;
    try {
      // The calling turn must finish before its held messages can run. Wait
      // only for FIFO placement, then report losses once all admissions settle.
      await new Promise<void>((queued, reject) => {
        void replayHeldPeerMessages(
          adapter,
          claimed,
          child.childSessionId as SessionId,
          (message) => this.log(message),
          queued,
        )
          .then((undelivered) => {
            if (undelivered.length === 0) return;
            const lost = undelivered.map(({ index }) => claimed[index - 1]);
            this.reportLostHeld(child, lost, reason);
          })
          .catch((error: unknown) => {
            // After placement the handoff has already returned to the child.
            this.log(
              `${child.childSessionId} held message replay failed: ${errorMessage(error)}`,
            );
            reject(error);
          });
      });
    } finally {
      runtime.returningHeld = false;
    }
  }

  retireAcknowledgedPredecessor(
    successorSessionId: string,
  ): 'retired' | 'awaiting-turn-end' | 'awaiting-work' | 'none' {
    const successor = this.registry.get(successorSessionId);
    const predecessorId = successor?.succeeds;
    const predecessor = this.registry.get(predecessorId);
    if (
      !successor ||
      !predecessorId ||
      !predecessor ||
      !this.retiring.has(predecessorId)
    ) {
      return 'none';
    }
    const record = this.findRoot(predecessorId, predecessor.sdkSessionId);
    if (record && isRootBusy(record)) {
      this.retirePredecessor(predecessorId);
      return 'awaiting-turn-end';
    }
    if (this.turnRuns(predecessor)) {
      this.log(
        `${predecessorId} acknowledged by successor ${successor.childSessionId}; retires at its turn end`,
      );
      return 'awaiting-turn-end';
    }
    return this.retirePredecessor(predecessorId) ? 'retired' : 'awaiting-work';
  }

  private retireForEvent(sessionId: string): boolean {
    const child = this.registry.get(sessionId);
    if (!child || !this.retiring.has(child.childSessionId)) return false;
    this.retirePredecessor(child.childSessionId);
    return true;
  }

  private retirePredecessor(childSessionId: string): boolean {
    const runtime = this.runtimes.get(childSessionId);
    const predecessor = this.registry.get(childSessionId);
    const owner = runtime?.handoffOwner;
    if (runtime && owner) {
      const current = this.readChildHandoff(childSessionId);
      const sameOwner =
        current?.owner.id === owner.id &&
        current.owner.runtime === owner.runtime;
      const work = sameOwner ? current.work : undefined;
      const ids = [childSessionId, predecessor?.sdkSessionId];
      const workIds = [
        ...(work || []),
        ...this.agents
          .listTrackedAgents()
          .filter(
            (lane) =>
              isLiveAgentStatus(lane.status) &&
              lane.parentSessionId &&
              ids.includes(lane.parentSessionId),
          )
          .map((lane) => lane.agentId),
        ...this.registry
          .childrenOf(ids)
          .filter((child) => !child.terminalStatus)
          .map((child) => child.childSessionId),
      ].sort();
      const turnInFlight =
        current?.turnInFlight ||
        (owner.runtime !== 'claude-sdk' &&
          predecessor &&
          this.phaseOf(predecessor) === 'generating');
      if (!work || workIds.length || turnInFlight) {
        const deferred = JSON.stringify({
          event: 'retirement-deferred',
          origin: 'handoff-retirement',
          sessionId: childSessionId,
          disposition: 'deferred',
          predecessorTabId: childSessionId,
          successorTabId: predecessor?.succeededBy,
          workIds,
          reason: !work
            ? 'work-state-unknown'
            : workIds.length
              ? 'live-work'
              : 'turn-in-flight',
        });
        if (runtime.retirementDeferred !== deferred) this.log(deferred);
        runtime.retirementDeferred = deferred;
        if (runtime.retireTimer) clearTimeout(runtime.retireTimer);
        runtime.retireTimer = undefined;
        // A different query now owns the tab. Preserve it and stop retrying.
        const record = this.findRoot(childSessionId, predecessor?.sdkSessionId);
        if (
          sameOwner &&
          record &&
          record.token === owner.id &&
          isRootBusy(record) &&
          !record.retired &&
          !record.abortController.signal.aborted
        ) {
          if (!runtime.waitingForRootQuiet) {
            runtime.waitingForRootQuiet = true;
            void whenRootQuiet(record, owner.id).then(() => {
              runtime.waitingForRootQuiet = false;
              if (
                this.runtimes.get(childSessionId) === runtime &&
                this.findRoot(childSessionId, predecessor?.sdkSessionId) ===
                  record &&
                record.token === owner.id &&
                this.retiring.has(childSessionId)
              )
                this.retirePredecessor(childSessionId);
            });
          }
        } else if (!current || sameOwner) {
          runtime.recheckRetirement = true;
          this.retiring.add(childSessionId);
          this.scheduleRetirementRecheck(
            runtime.retirementRecheckDelayMs ?? 1_000,
          );
        }
        return false;
      }
      void this.closeChildHandoffRuntime(childSessionId, owner)
        .then(async (stopped) => {
          if (!stopped || predecessor?.terminalStatus !== 'handed-off') return;
          const replacement = this.readChildHandoff(childSessionId);
          if (
            replacement &&
            (replacement.owner.id !== owner.id ||
              replacement.owner.runtime !== owner.runtime)
          )
            return;
          if (runtime.retirementDeferred)
            this.log(
              JSON.stringify({
                event: 'retired',
                predecessorTabId: childSessionId,
                successorTabId: predecessor.succeededBy,
              }),
            );
          await this.closeRetiredPredecessor(childSessionId, predecessor);
        })
        .catch((error: unknown) => {
          // degradation-audit: reported - a failed runtime close leaves the predecessor open.
          this.log(
            `handoff predecessor runtime close failed (${childSessionId}): ${safeErrorKind(error)}`,
          );
        });
    }
    this.retiring.delete(childSessionId);
    if (!runtime) return true;
    runtime.stopping = true;
    if (owner) this.releaseResources(childSessionId);
    // The registry retains the predecessor binding after its slot moves to the successor.
    if (!owner) {
      void this.interruptInBackground(
        childSessionId,
        'handoff-retirement',
      ).then(async (stopped) => {
        if (!stopped) {
          runtime.stopping = false;
          // The stop was refused (live work). Keep the predecessor running and
          // re-arm retirement while this runtime still owns the slot.
          if (
            this.runtimes.get(childSessionId) === runtime &&
            predecessor?.terminalStatus === 'handed-off'
          ) {
            runtime.recheckRetirement = true;
            this.retiring.add(childSessionId);
            this.scheduleRetirementRecheck(
              runtime.retirementRecheckDelayMs ?? 1_000,
            );
          }
          return;
        }
        this.releaseResources(childSessionId);
        if (predecessor?.terminalStatus !== 'handed-off') return;
        await this.closeRetiredPredecessor(childSessionId, predecessor);
      });
    }
    return true;
  }

  private readChildHandoff(childSessionId: string):
    | {
        owner: ChildHandoffOwner;
        work: readonly string[] | undefined;
        turnInFlight?: boolean;
      }
    | undefined {
    try {
      const token = PLATFORM_TOKENS.LIVE_CHAT_SESSION_RESOLVER;
      if (this.container?.isRegistered(token, true)) {
        const current = this.container
          .resolve<LiveChatSessionResolver>(token)
          .resolve(childSessionId);
        if (current.kind === 'ambiguous') return undefined;
        if (
          current.kind === 'resolved' &&
          current.session.runtime !== 'claude-sdk'
        ) {
          return {
            owner: {
              runtime: current.session.runtime,
              id: current.session.sessionId,
            },
            work: [],
          };
        }
      }
      const query = this.lifecycle.find(childSessionId);
      if (!query?.token) return undefined;
      return {
        owner: { runtime: 'claude-sdk', id: query.token },
        work: readHandoffSdkWork(query),
        turnInFlight: isRootBusy(query),
      };
    } catch {
      // degradation-audit: optional-capability - an unreadable work state is
      // `undefined`, which the retirement check treats as "work may be
      // live": the child stays open and the deferral is logged.
      return undefined;
    }
  }

  private async closeChildHandoffRuntime(
    childSessionId: string,
    owner: ChildHandoffOwner,
  ): Promise<boolean> {
    if (owner.runtime === 'claude-sdk') {
      return this.lifecycle.endSessionIfTokenMatches(
        SessionId.from(childSessionId),
        owner.id,
        'parent-stop',
        true,
      );
    }
    const token =
      owner.runtime === 'codex-app-server'
        ? SDK_TOKENS.CODEX_CHAT_ADAPTER
        : SDK_TOKENS.PROVIDER_SESSION_CHAT_ADAPTER;
    const adapter = this.container?.resolve<
      CodexChatAdapter | ProviderSessionChatAdapter
    >(token);
    if (!adapter) throw new Error('Handoff predecessor runtime is unavailable');
    await adapter.closeSession(SessionId.from(owner.id));
    return true;
  }

  private scheduleRetirementRecheck(delayMs: number): void {
    if (this.retirementTimer) return;
    this.retirementTimer = this.armTimer(delayMs, () => {
      this.retirementTimer = undefined;
      for (const childSessionId of this.retiring) {
        const runtime = this.runtimes.get(childSessionId);
        if (!runtime?.recheckRetirement) continue;
        runtime.recheckRetirement = false;
        runtime.retirementRecheckDelayMs = Math.min(
          2 * (runtime.retirementRecheckDelayMs ?? 1_000),
          30_000,
        );
        this.retirePredecessor(childSessionId);
      }
    });
  }

  private async closeRetiredPredecessor(
    childSessionId: string,
    predecessor: SessionChildRecord,
  ): Promise<void> {
    const token = CLI_AGENT_RUNTIME_TOKENS.HANDOFF_PREDECESSOR_CLOSER;
    const ids = `tabId=${childSessionId} sdkId=${predecessor.sdkSessionId ?? 'none'}`;
    if (!this.container?.isRegistered(token, true)) {
      this.log(`predecessor close unavailable: closer absent (${ids})`);
      return;
    }
    try {
      const result = await this.container
        .resolve<HandoffPredecessorCloser>(token)
        .close(childSessionId, predecessor.sdkSessionId ?? null);
      if (result.kind !== 'closed') {
        this.log(
          `predecessor close: ${result.kind}${result.kind === 'blocked' ? ` (${result.code})` : ''} (${ids})`,
        );
      }
    } catch (error: unknown) {
      // degradation-audit: reported - closing is best effort after retirement.
      this.log(`predecessor close failed: ${errorMessage(error)} (${ids})`);
    }
  }

  private armGrace(
    runtime: ChildRuntime,
    childSessionId: string,
    wasWorking: boolean,
  ): void {
    if (runtime.graceTimer) clearTimeout(runtime.graceTimer);
    runtime.graceTimer = this.armTimer(SESSION_CHILD_GRACE_MS, () =>
      this.onGraceExpired(childSessionId, wasWorking),
    );
  }

  /** A timer that never keeps the host process alive on its own. */
  private armTimer(
    ms: number,
    fire: () => void,
  ): ReturnType<typeof setTimeout> {
    const timer = setTimeout(fire, ms);
    timer.unref?.();
    return timer;
  }

  /**
   * The chat host port as registered NOW (Task 6.6). `null` when there is no
   * container, nothing is registered yet, or construction throws; the caller
   * refuses `chat-runtime-unavailable` in every one of those cases.
   */
  private lookupHost(): IChildChatSessionHost | null {
    const token = CLI_AGENT_RUNTIME_TOKENS.CHILD_CHAT_SESSION_HOST;
    if (this.container === null || !this.container.isRegistered(token, true)) {
      return null;
    }
    try {
      return this.container.resolve<IChildChatSessionHost>(token);
    } catch (error: unknown) {
      // degradation-audit: reported - logged below; the start is refused as
      // `chat-runtime-unavailable`, which the parent reads as a closed reason.
      this.log(`chat host could not be resolved: ${errorMessage(error)}`);
      return null;
    }
  }

  /**
   * The child setting router as available NOW. The constructor parameter is
   * an override (direct unit tests). The token is bound in a later phase than
   * this singleton resolves, so the real lookup is lazy at start() time.
   * `null` when there is no router or its resolution throws.
   */
  private lookupChildSettingRouter(): IChildSettingRouter | null {
    if (this.childSettingRouter !== null) return this.childSettingRouter;
    const token = CLI_AGENT_RUNTIME_TOKENS.CHILD_SETTING_ROUTER;
    if (this.container === null || !this.container.isRegistered(token, true)) {
      return null;
    }
    try {
      return this.container.resolve<IChildSettingRouter | null>(token);
    } catch (error: unknown) {
      // degradation-audit: reported - logged below; routing is skipped and the child starts with the default model.
      this.log(
        `child setting router could not be resolved: ${errorMessage(error)}`,
      );
      return null;
    }
  }

  private refuseStart(
    refusal: SessionSpawnRefusalCode,
    detail: string,
  ): StartRefusal {
    this.log(`start refused (${refusal}): ${detail}`);
    return { ok: false, refusal, detail };
  }

  private log(message: string): void {
    this.output.appendLine(`${LOG_PREFIX} ${message}`);
  }
}

/* --------------------------------------------------------------------------
 * Pure helpers
 * ------------------------------------------------------------------------ */

type ChildPaths =
  | {
      readonly ok: true;
      readonly taskFolder?: string;
      readonly deliverables: readonly string[];
    }
  | { readonly ok: false; readonly detail: string };

async function childTaskError(
  root: string,
  request: Pick<SessionChildStartRequest, 'taskFolder' | 'taskId'>,
): Promise<string | undefined> {
  const folder = request.taskFolder && resolve(root, request.taskFolder.trim());
  const byId = request.taskId && join(root, '.ptah', 'specs', request.taskId);
  if (folder && byId && folder !== byId) {
    return 'taskFolder must identify the same task as taskId';
  }
  const target = folder || byId;
  return target
    ? taskCarrierError(root, target, request.taskId ?? basename(target))
    : undefined;
}

/**
 * The folder of a new Pi child as the approval names it. The created worktree
 * is recorded by its real path, so a linked or differently spelled workspace
 * root must be resolved first.
 */
async function plannedPiFolder(root: string, branch: string): Promise<string> {
  return resolveWorktreePath(await realpath(root), branch);
}

/**
 * Resolve the task folder and every deliverable inside the child's future
 * worktree. A relative deliverable resolves against the task folder when one
 * is given (where the contract tells the child to write), else the worktree.
 */
export function resolveChildPaths(
  worktreePath: string,
  request: Pick<SessionChildStartRequest, 'taskFolder' | 'deliverables'>,
): ChildPaths {
  let taskFolder: string | undefined;
  if (request.taskFolder !== undefined) {
    const folder = request.taskFolder.trim();
    if (!folder || isAbsolute(folder)) {
      return {
        ok: false,
        detail: 'taskFolder must be a relative path inside the worktree',
      };
    }
    taskFolder = resolve(worktreePath, folder);
    if (!isPathWithinRoots(taskFolder, [worktreePath])) {
      return {
        ok: false,
        detail: `taskFolder "${folder}" escapes the worktree`,
      };
    }
  }
  const deliverables: string[] = [];
  for (const entry of request.deliverables ?? []) {
    const value = entry.trim();
    if (!value) return { ok: false, detail: 'a deliverable path is empty' };
    const absolute = isAbsolute(value)
      ? resolve(value)
      : resolve(taskFolder ?? worktreePath, value);
    if (!isPathWithinRoots(absolute, [worktreePath])) {
      return {
        ok: false,
        detail: `deliverable "${value}" is outside the worktree`,
      };
    }
    deliverables.push(absolute);
  }
  return { ok: true, ...(taskFolder ? { taskFolder } : {}), deliverables };
}

function clampTail(tailKiB: number | undefined): number {
  if (tailKiB === undefined || !Number.isFinite(tailKiB)) {
    return SESSION_READ_DEFAULT_TAIL_KIB;
  }
  return Math.max(1, Math.min(SESSION_READ_MAX_TAIL_KIB, Math.floor(tailKiB)));
}

function unattributed(): {
  readonly ok: false;
  readonly reason: 'unattributed-caller';
  readonly detail: string;
} {
  return {
    ok: false,
    reason: 'unattributed-caller',
    detail: 'this call carries no live chat session id',
  };
}

const ATTACH_REFUSAL_TEXT: Readonly<Record<SessionChildAttachRefusal, string>> =
  {
    'not-registered':
      'the target session is not a registered child of this host; it may be pruned or the host restarted',
    'other-parent': 'the target child belongs to another parent session',
    'branch-differs': 'the target child works on another branch',
    'worktree-differs': 'the target child works in another worktree',
    'task-differs': 'the target child is linked to another task',
  };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** `ok`, or `FAILED` with the step's detail in parentheses when it has one. */
function rollbackStepOutcome(step: SessionChildRollbackStep): string {
  if (step.ok) return 'ok';
  return step.detail ? `FAILED (${step.detail})` : 'FAILED';
}

/** The closed refusal a failed send is reported to the parent as. */
function sendFailure(error: unknown): SessionChildSendResult {
  if (
    error instanceof SessionAdmissionRefusedError &&
    error.reason !== 'bot-run-required'
  ) {
    return {
      delivered: false,
      reason: error.reason,
      detail:
        error.reason === 'busy'
          ? 'the child is mid-turn or has a message queued; nothing was queued (use mode "queue" to wait)'
          : error.message,
    };
  }
  return {
    delivered: false,
    reason: 'delivery-failed',
    detail: errorMessage(error),
  };
}

const QUIET_CARRIED_PREFIX = '\nNot new, written after the report: ';
const QUIET_CARRIED_CLOSING = '\n</agent-lane-completed>';

export function extractQuietCarriedText(
  envelopeText: string,
): string | undefined {
  const start = envelopeText.lastIndexOf(QUIET_CARRIED_PREFIX);
  if (start !== -1 && envelopeText.endsWith(QUIET_CARRIED_CLOSING)) {
    const extracted = envelopeText
      .slice(
        start + QUIET_CARRIED_PREFIX.length,
        envelopeText.length - QUIET_CARRIED_CLOSING.length,
      )
      .trim();
    if (extracted.length > 0) return extracted;
  }
  return undefined;
}

/** The quiet text of `child` that the parent did not get yet, oldest first. */
function undeliveredQuietText(
  child: Pick<SessionChildRecord, 'heldCompletion' | 'quietCarry'>,
): string | undefined {
  const held = child.heldCompletion?.quiet
    ? extractQuietCarriedText(child.heldCompletion.envelope.text)
    : undefined;
  const carry = child.quietCarry?.trim() || undefined;
  return held && carry
    ? combineQuietCarriedTexts(held, carry)
    : (carry ?? held);
}

/** The last completion after `held` was handed over; it never goes back to an older turn. */
function afterHandOver(
  last: SessionChildLastCompletion | undefined,
  held: SessionChildHeldCompletion,
): SessionChildLastCompletion {
  if (last && last.turn > held.envelope.turn) return last;
  return {
    turn: held.envelope.turn,
    verdict: held.envelope.verdict,
    delivered: true,
    ...(held.quiet ? { quiet: true } : {}),
    ...(held.envelope.cause ? { cause: held.envelope.cause } : {}),
  };
}

/** An envelope for a quiet note whose own completion envelope is gone. */
function quietNoteEnvelope(
  child: SessionChildRecord,
): SessionChildCompletionEnvelope {
  const turn = child.lastCompletion?.turn ?? child.turnsSettled;
  const verdict = child.lastCompletion?.verdict ?? 'unverified';
  const attrs = [
    `agent-id="${escapeAttribute(child.childSessionId)}"`,
    `agent="${escapeAttribute(child.label)}"`,
    'cli="ptah-session"',
    'status="completed"',
    `verdict="${verdict}"`,
    `turn="${turn}"`,
  ].join(' ');
  return {
    childSessionId: child.childSessionId,
    turn,
    verdict,
    text:
      `<agent-lane-completed ${attrs}>\n` +
      `Child session ${child.label} settled earlier (turn ${turn}); its note did not reach you then.` +
      QUIET_CARRIED_CLOSING,
  };
}

function combineQuietCarriedTexts(older: string, newer: string): string {
  if (older === newer) return newer;
  const olderLines = older.split('\n').map((line) => line.trim());
  if (olderLines[olderLines.length - 1] === newer) return older;
  return `${older}\n${newer}`;
}

function combineOptionalQuietTexts(
  older: string | undefined,
  newer: string | undefined,
): string | undefined {
  return older && newer
    ? combineQuietCarriedTexts(older, newer)
    : (newer ?? older);
}

function replaceQuietCarriedText(
  envelope: SessionChildCompletionEnvelope,
  carriedText: string,
): SessionChildCompletionEnvelope {
  const trimmed = carriedText.trim();
  if (!trimmed) {
    return envelope;
  }
  const existingStart = envelope.text.lastIndexOf(QUIET_CARRIED_PREFIX);
  const appendLine = (raw: string): string => {
    const cleaned =
      existingStart !== -1 && raw.endsWith(QUIET_CARRIED_CLOSING)
        ? raw.slice(0, raw.lastIndexOf(QUIET_CARRIED_PREFIX)) +
          QUIET_CARRIED_CLOSING
        : existingStart !== -1
          ? raw.slice(0, raw.lastIndexOf(QUIET_CARRIED_PREFIX))
          : raw;
    if (cleaned.endsWith(QUIET_CARRIED_CLOSING)) {
      const closing = '</agent-lane-completed>';
      return (
        cleaned.slice(0, -closing.length) +
        `\nNot new, written after the report: ${trimmed}\n` +
        closing
      );
    }
    return `${cleaned}\nNot new, written after the report: ${trimmed}`;
  };
  const text = appendLine(envelope.text);
  return {
    ...envelope,
    text,
    ...(envelope.completion
      ? {
          completion: {
            ...envelope.completion,
            parentSignal: appendLine(envelope.completion.parentSignal),
          },
        }
      : {}),
  };
}
