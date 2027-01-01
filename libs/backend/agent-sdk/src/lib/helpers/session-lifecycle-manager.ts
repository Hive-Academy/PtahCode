/**
 * Session Lifecycle Manager - Handles SDK session runtime management
 *
 * Responsibilities:
 * - Active session tracking (runtime only)
 * - Message queue management for streaming input
 * - Abort controller lifecycle
 * - Session cleanup
 * - SDK query execution orchestration
 * - Subagent interruption tracking on session abort
 *
 * NOTE: This manager does NOT handle session persistence.
 * The SDK handles message persistence natively to ~/.claude/projects/
 * UI metadata (names, timestamps, costs) is managed by SessionMetadataStore.
 */

import { injectable, inject } from 'tsyringe';
import { randomUUID } from 'node:crypto';
import { Logger, TOKENS } from '@ptah-extension/vscode-core';
import type { ConfigManager } from '@ptah-extension/vscode-core';
import type { SubagentRegistryService } from '@ptah-extension/vscode-core';
import type { WebviewManager } from '@ptah-extension/vscode-core';
import type { SubagentToolStartCallbackRegistry } from './subagent-tool-start-callback-registry';
import {
  SessionId,
  AISessionConfig,
  ISdkPermissionHandler,
  InlineImageAttachment,
  MESSAGE_TYPES,
  type AIMessageOptions,
  type HeldPeerMessage,
  type HeldPeerMessagesDropped,
  type QueuedFollowUpSnapshot,
  type QueuedFollowUpStateChange,
  type SteerQueuedFollowUpResult,
  type AuthEnv,
  type ContextCapacityRoute,
  type EffortLevel,
  type FlagEffortLevel,
  type ICapabilityResolver,
  type McpHttpServerOverride,
  type PhaseDispatchV1,
  type PhaseSkillV1,
  type PermissionLevel,
  type SessionBudgetWindow,
  type TurnStopCause,
} from '@ptah-extension/shared';
import { SDK_TOKENS } from '../di/tokens';
import {
  AUTH_PROVIDERS_TOKENS,
  type ActiveAuthEnvView,
} from '@ptah-extension/auth-providers-tokens';
import {
  SDKUserMessage,
  SDKMessage,
  ContentBlock,
  type SDKMessageOrigin,
} from '../types/sdk-types/claude-sdk.types';
import type { SdkModuleLoader } from './sdk-module-loader';
import type { SdkQueryOptionsBuilder } from './sdk-query-options-builder';
import type { SdkMessageFactory } from './sdk-message-factory';
import type { CompactionStartCallback } from './compaction-hook-handler';
import type {
  WorktreeCreatedCallback,
  WorktreeRemovedCallback,
} from './worktree-hook-handler';
import type { IModelResolver } from '../auth-env.port';
import { narrowerChildLevel } from '../permission/child-limit-record';
import {
  SessionRegistry,
  type SessionRecord,
  type BindRealSessionIdOutcome,
  type SessionEvictionListener,
  type SessionRecordRemovedListener,
  type SessionRealSessionIdBoundListener,
  type SessionRealSessionIdReboundListener,
} from './session-lifecycle/session-registry.service';
import { recordAbortSafely } from './session-lifecycle/false-cancellation-guard';
import {
  classifyInterruptedResult,
  type ResultUserMessageIdentity,
} from './session-lifecycle/interrupted-result';
import {
  SessionStreamPump,
  type BotTurnDispatchListener,
} from './session-lifecycle/session-stream-pump.service';
import {
  SessionQueryExecutor,
  type CompactionCoordinatorSink,
  type SubagentBudgetSink,
} from './session-lifecycle/session-query-executor.service';
import type {
  ContextUsageReading,
  IContextUsagePort,
} from './compaction/context-usage.port';
import {
  SessionControl,
  type EndSessionOutcome,
} from './session-lifecycle/session-control.service';
import { isRootBusy } from './session-lifecycle/root-quiet';
import { SessionBudgetService } from './session-budget/session-budget.service';
import type { AgentNoticeCallbackRegistry } from './agent-notice-callback-registry';
import type { SessionEndCallbackRegistry } from './session-end-callback-registry';
import type { SessionEndCause } from './session-end-callback-registry';
import type { SdkAdapterEvents } from './sdk-adapter-events.service';
import type { SdkQueryRunner } from './sdk-query-runner.service';
import type { NoActivityWatchdog } from './no-activity-watchdog';
import {
  SESSION_USAGE_SINK,
  type SessionUsageSink,
} from '../session-stats/session-usage-sink';
import type { UsageCostSource } from '../session-stats/session-stats-owner.service';
import { isLimitedChildPolicy } from '../permission/sdk-permission-mode';
import type { UnattendedSessionPolicyRegistry } from '../permission/unattended-session-policy.registry';
import type {
  BotRunPolicyLookupIds,
  BotRunPolicyProvider,
} from '../permission/bot-run-policy.provider';
import {
  sessionBotId,
  type SessionMetadataStore,
} from '../session-metadata-store';
import { SessionAdmissionRefusedError } from '../errors';
import {
  assertBotSendAdmission,
  getSessionBotMarker,
  probeUnmarkedBotPolicy,
} from './session-lifecycle/bot-send-admission';
import type { HarnessPolicySync } from '../harness/harness-policy-sync';
import type { CompactionConfigProvider } from './compaction-config-provider';
import {
  IDLE_COMPACT_ORIGIN,
  type IdleBoundaryNotice,
  type IdleCompactionFacadePort,
} from './compaction/idle/idle-compaction.types';
export type { SDKUserMessage, ContentBlock };
export type {
  SessionRecord,
  BindRealSessionIdOutcome,
} from './session-lifecycle/session-registry.service';

/**
 * The part of the SDK's `SDKControlGetContextUsageResponse` Ptah reads.
 * `autoCompactThreshold` is optional in the SDK type as well. `totalTokens`
 * and `maxTokens` feed the per-turn `ContextUsagePort`.
 */
export interface ContextUsageReadBack {
  readonly totalTokens: number;
  readonly maxTokens: number;
  readonly autoCompactThreshold?: number;
  readonly isAutoCompactEnabled: boolean;
}

/**
 * Query interface - matches SDK's Query runtime structure
 * Properly typed with SDKMessage instead of any
 */
export interface Query {
  [Symbol.asyncIterator](): AsyncIterator<SDKMessage, void>;
  next(): Promise<IteratorResult<SDKMessage, void>>;
  return?(value?: void): Promise<IteratorResult<SDKMessage, void>>;
  throw?(e?: unknown): Promise<IteratorResult<SDKMessage, void>>;
  // SDK 0.3.278 changed this from `Promise<void>` to
  // `Promise<SDKControlInterruptResponse | undefined>`. This interface is a
  // structural mirror kept deliberately free of SDK imports, so it widens to
  // `unknown` rather than naming the SDK type. Callers here ignore the value.
  interrupt(): Promise<unknown>;
  setPermissionMode(mode: string): Promise<void>;
  setModel(model?: string): Promise<void>;
  /**
   * Session-scoped flag-layer change. `null` clears a key. `autoCompactWindow`
   * carries a live `compaction.threshold` change (see
   * `SessionControl.applyAutoCompactConfig`).
   */
  applyFlagSettings(settings: {
    effortLevel?: FlagEffortLevel;
    autoCompactWindow?: number | null;
  }): Promise<void>;
  /**
   * Current context usage, as the runtime computes it. Mirrors the SDK's
   * `Query.getContextUsage` (`sdk.d.ts:2852`) narrowed to the fields Ptah
   * reads from `SDKControlGetContextUsageResponse` (`sdk.d.ts:3739-3808`).
   * `autoCompactThreshold` is the read-back that proves a per-session window
   * change took effect (see `SessionControl.applySessionAutoCompactWindow`).
   *
   * OPTIONAL so query fakes without it keep compiling; a caller treats a
   * query without it as unable to verify.
   */
  getContextUsage?(opts?: {
    detail?: 'summary' | 'full';
  }): Promise<ContextUsageReadBack>;
  /** Stream input messages to the query */
  streamInput(stream: AsyncIterable<SDKUserMessage>): Promise<void>;
  /**
   * Stop a specific running subagent by its SDK task_id.
   * The subagent's output is written to its output_file and a
   * task_notification with status='stopped' is emitted.
   */
  stopTask(taskId: string): Promise<void>;
  /**
   * Move in-flight foreground task(s) to the background (Ctrl+B parity).
   * With no argument, all foreground tasks are backgrounded. With a
   * `toolUseId`, only that task is targeted — resolving to `false` when the
   * id matched no foreground task.
   */
  backgroundTasks(toolUseId?: string): Promise<boolean>;
  /**
   * Rewind tracked files to their state at a specific user message.
   * Requires the session to have been started with `enableFileCheckpointing: true`.
   * Throws if checkpointing is disabled.
   */
  rewindFiles(
    userMessageId: string,
    options?: { dryRun?: boolean },
  ): Promise<{
    canRewind: boolean;
    error?: string;
    filesChanged?: string[];
    insertions?: number;
    deletions?: number;
  }>;
}

/**
 * Configuration for executeQuery method
 */
export interface ExecuteQueryConfig {
  /** Host-resolved phase and skills delivered to the SDK query. */
  phase?: PhaseDispatchV1;
  skills?: readonly PhaseSkillV1[];
  /** Session ID to use (tabId for new sessions, real UUID for resume) */
  sessionId: SessionId;
  /** Session configuration (model, workspace, etc.) */
  sessionConfig?: AISessionConfig;
  /** If set, resume this session instead of creating new */
  resumeSessionId?: string;
  /**
   * The desktop main chat started or resumed this query. Only such a query
   * may be resumed by the host to redeliver an automatic continuation.
   */
  continuationRedelivery?: boolean;
  /** Initial prompt to queue before starting query */
  initialPrompt?: {
    content: string;
    files?: string[];
    images?: InlineImageAttachment[];
    /** Reported as `consumedClientMessageId` when its turn ends. */
    clientMessageId?: string;
    /**
     * Bot run the caller was admitted for. The queued turn keeps it, so the
     * dispatch check compares that run and not the run active at build time.
     */
    botRunId?: string;
  };
  /**
   * Callback for compaction start events.
   * Called when SDK begins compacting conversation history.
   */
  onCompactionStart?: CompactionStartCallback;
  /** Callback when SDK creates a worktree */
  onWorktreeCreated?: WorktreeCreatedCallback;
  /** Callback when SDK removes a worktree */
  onWorktreeRemoved?: WorktreeRemovedCallback;
  /**
   * Whether the MCP server is currently running.
   * When false, MCP config will not be included.
   * This prevents configuring Claude with a dead MCP endpoint.
   * Defaults to true for backward compatibility.
   */
  mcpServerRunning?: boolean;
  /**
   * Enhanced prompt content to use as system prompt.
   * When provided, this AI-generated guidance is appended to the system prompt
   * instead of the default PTAH_CORE_SYSTEM_PROMPT.
   * Resolved by the caller (ChatRpcHandlers) from EnhancedPromptsService.
   */
  enhancedPromptsContent?: string;
  /**
   * Initial per-session permission level. When provided, seeds this session's
   * `rec.permissionLevel` instead of the global `permissionHandler` default so
   * the first tool call already runs at the caller-supplied level. A FRONTEND
   * level (e.g. `'yolo'`) — mapped to the SDK mode via `PERMISSION_MODE_MAP`,
   * never passed to the SDK as `'bypassPermissions'`.
   */
  permissionLevel?: PermissionLevel;
  /** See `AgentSessionResumeConfig.resolvePermissionLevel`. Wins over `permissionLevel`. */
  resolvePermissionLevel?: () => PermissionLevel | undefined;
  /**
   * Explicit path to Claude Code CLI executable (cli.js).
   * Passed through to SdkQueryOptionsBuilder to override the default
   * import.meta.url-based resolution baked at bundle time.
   */
  pathToClaudeCodeExecutable?: string;
  /**
   * When true, resume + forkSession together create a NEW session ID instead
   * of mutating the resumed transcript. Has no effect unless `resumeSessionId`
   * is also set. Forwarded to `SdkQueryOptionsBuilder.build()`.
   */
  forkSession?: boolean;
  /**
   * Toggle SDK file checkpointing for this session. Defaults to ON when
   * unspecified — file checkpointing is required by `Query.rewindFiles()`,
   * which is the underlying mechanism for the rewind feature. Pass `false`
   * explicitly to opt out (e.g., performance-sensitive contexts).
   */
  enableFileCheckpointing?: boolean;
  /**
   * When true, the SDK emits `SDKPartialAssistantMessage` events
   * (`subtype: 'stream_event'`) for finer-grained streaming deltas.
   * Forwarded to `SdkQueryOptionsBuilder.build()`. Defaults to ON when
   * unspecified to preserve historical Ptah streaming behavior.
   */
  includePartialMessages?: boolean;
  /**
   * Caller-supplied MCP HTTP server overrides — merged OVER the registry-
   * built map by the options builder (caller wins on key collision).
   * Reserved for the Anthropic-compatible HTTP proxy. When `undefined` or
   * empty, the SDK's `mcpServers` is identity-preserved.
   */
  mcpServersOverride?: Record<string, McpHttpServerOverride>;
  /**
   * The user's initial message text for this turn.
   * Used by SdkQueryOptionsBuilder to drive a memory recall search so the
   * top-K hits are attached to the first user turn. Only used when non-empty.
   */
  initialUserQuery?: string;
  /**
   * Per-call AuthEnv override (from a ProviderProfile). Forwarded verbatim to
   * the options builder so third-party-provider sessions use the profile's
   * auth env instead of the DI-singleton AuthEnv.
   */
  authEnvOverride?: AuthEnv;
  /**
   * Absolute end (epoch ms) of the RPC operation that started this query, set
   * at handler entry. A named account admission refuses once it passes and
   * never admits after it (D73). Ignored by the ambient path.
   */
  admissionDeadline?: number;
}

/**
 * Configuration for slash command execution.
 * Shared between SessionLifecycleManager and SdkAgentAdapter.
 */
export interface SlashCommandConfig {
  phase?: PhaseDispatchV1;
  /** Level of a limited child. Absent: the relaunch keeps the level of the chat. */
  permissionLevel?: PermissionLevel;
  /**
   * See `AgentSessionResumeConfig.resolvePermissionLevel`. Also read right
   * before the old query is retired. Ignored for a limited child and for a bot.
   */
  resolvePermissionLevel?: () => PermissionLevel | undefined;
  /** Synchronous refusal message read immediately before replacing the query. */
  readQueryReplacementBlocker?: () => string | undefined;
  sessionConfig?: AISessionConfig;
  mcpServerRunning?: boolean;
  enhancedPromptsContent?: string;
  onCompactionStart?: CompactionStartCallback;
  onWorktreeCreated?: WorktreeCreatedCallback;
  onWorktreeRemoved?: WorktreeRemovedCallback;
  /** Explicit path to cli.js */
  pathToClaudeCodeExecutable?: string;
  /**
   * Runs after the previous query has ended and BEFORE the re-query starts —
   * the one moment the transcript holds what the previous process saved and
   * the new process has not yet restored it. Session accounting reads the
   * restore candidate here (TASK_2026_533). A rejection aborts the re-query.
   */
  beforeRelaunch?: () => Promise<void>;
  /**
   * Mirrors `ExecuteQueryConfig.forkSession`. Only meaningful in combination
   * with `resumeSessionId` (always set internally for slash commands since
   * they resume the existing session). Forwarded to the options builder.
   */
  forkSession?: boolean;
  /**
   * Mirrors `ExecuteQueryConfig.enableFileCheckpointing`. Defaults to ON in
   * the builder when unspecified.
   */
  enableFileCheckpointing?: boolean;
  /**
   * Mirrors `ExecuteQueryConfig.includePartialMessages`. Defaults to ON in
   * the builder when unspecified.
   */
  includePartialMessages?: boolean;
  /** Mirrors `ExecuteQueryConfig.authEnvOverride` (from a ProviderProfile). */
  authEnvOverride?: AuthEnv;
  /** Mirrors `ExecuteQueryConfig.continuationRedelivery` (desktop main chat only). */
  continuationRedelivery?: boolean;
  /** Admitted bot run id required when executing a slash command on a bot session. */
  botRunId?: string;
}

/**
 * Result of executeQuery method
 */
export interface ExecuteQueryResult {
  /** Phase denials merged into the built options (builder evidence). */
  readonly toolProfileApplied?: true;
  /** The SDK query instance */
  sdkQuery: Query;
  /** The model being used */
  initialModel: string;
  /** Abort controller for this session */
  abortController: AbortController;
  /**
   * No-stream-activity watchdog for this turn. The StreamTransformer must
   * `start()` it before consuming the stream, `kick()` it on every SDK message
   * (any event resets the inactivity window), and `stop()` it in a `finally`
   * so it can neither leak nor fire after the turn ends. On timeout it resolves
   * pending permissions and aborts `abortController` with a descriptive error.
   */
  activityWatchdog: NoActivityWatchdog;
  /**
   * The run's compaction tap, message half. Pass it to
   * `StreamTransformer.transform` as `onMessage`: every stream message must
   * reach it (the coordinator, context-usage port and subagent budget monitor
   * are fed from it). Never throws.
   */
  onMessage: (message: SDKMessage) => void | Promise<void>;
  /**
   * The run's compaction tap, teardown half. Pass it to
   * `StreamTransformer.transform` as `onStreamEnd`: it releases what the run
   * tracked on any teardown (TASK_2026_614 D.11). Never throws.
   */
  onStreamEnd: () => void;
  /** Release the idle tap before the live stats publisher is disposed. */
  beforeLiveStatsDispose?: () => void;
  /**
   * `token` of the registry record this query owns.
   *
   * Hand it back to `bindRealSessionId` so the registry can tell the record's
   * OWN process ("this session forked, follow the new id") from a displaced
   * process still emitting against the same tab ("refuse it"). Without the
   * token those two cases are the same observation.
   *
   * It is also the identity of this query RUN for session accounting: the
   * stats owner keeps the latest cumulative result per token (TASK_2026_533).
   * A backend-only capability — never sent to the renderer or a log.
   */
  sessionToken: string;
  /** Cost authority frozen on the record at query creation (TASK_2026_533). */
  usageCostSource: UsageCostSource;
  /** Effective auth env frozen with it; pricing alias resolution uses it. */
  accountingAuthEnv: Readonly<AuthEnv>;
  capacityRoute?: ContextCapacityRoute;
}

/**
 * Manages SDK session lifecycle (runtime only)
 *
 * Sessions are pre-registered with the frontend tab ID (e.g., `tab_xxx`)
 * before the SDK query starts. Once the SDK returns the real session UUID
 * from the system 'init' message, resolveRealSessionId() records the mapping.
 * getActiveSessionIds() then returns the real UUIDs so that spawned CLI
 * agents receive the correct parentSessionId for session persistence.
 */
@injectable()
export class SessionLifecycleManager {
  private readonly _registry: SessionRegistry;
  private readonly _streamPump: SessionStreamPump;
  private readonly _queryExecutor: SessionQueryExecutor;
  private readonly _control: SessionControl;
  /** The `compaction.threshold` subscription; released in `dispose()`. */
  private compactionThresholdWatch: { dispose(): void } | null = null;
  /**
   * One `${sessionId}\n${clientMessageId}` entry per open pending-admission
   * hold (a multiset): user turns a caller has committed to sending that have
   * not yet reached the record (P2-D63, recheck B). Kept outside the record,
   * which may not exist yet.
   */
  private readonly pendingAdmissions: string[] = [];
  /**
   * Records whose last result named no turn while an interrupted turn's
   * result was still owed (see {@link wasLastResultUnattributed}).
   */
  private readonly unattributedResults = new WeakSet<SessionRecord>();

  constructor(
    @inject(TOKENS.LOGGER) private logger: Logger,
    @inject(SDK_TOKENS.SDK_PERMISSION_HANDLER)
    private permissionHandler: ISdkPermissionHandler,
    @inject(SDK_TOKENS.SDK_MODULE_LOADER)
    private moduleLoader: SdkModuleLoader,
    @inject(SDK_TOKENS.SDK_QUERY_OPTIONS_BUILDER)
    private queryOptionsBuilder: SdkQueryOptionsBuilder,
    @inject(SDK_TOKENS.SDK_MESSAGE_FACTORY)
    private messageFactory: SdkMessageFactory,
    @inject(TOKENS.SUBAGENT_REGISTRY_SERVICE)
    private subagentRegistry: SubagentRegistryService,
    /**
     * The active provider's published auth env (U-1). Read synchronously by
     * the executor at registration for the cost label and capacity route.
     */
    @inject(AUTH_PROVIDERS_TOKENS.SDK_ACTIVE_AUTH_ENV_VIEW)
    private readonly activeAuthEnvView: ActiveAuthEnvView,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_MODEL_RESOLVER)
    private readonly modelResolver: IModelResolver,
    @inject(SDK_TOKENS.SDK_SESSION_END_CALLBACK_REGISTRY)
    private readonly sessionEndRegistry: SessionEndCallbackRegistry,
    @inject(SDK_TOKENS.SDK_QUERY_RUNNER)
    private readonly queryRunner: SdkQueryRunner,
    /**
     * The capability policy every session is built under (TASK_2026_560, C5),
     * registered by `cli-agent-runtime`. Optional so a container without it —
     * every unit test, and any embedder that only wants the SDK adapter — still
     * constructs; its sessions then run fail-closed.
     */
    @inject(SDK_TOKENS.SDK_CAPABILITY_RESOLVER, { isOptional: true })
    private readonly capabilityResolver: ICapabilityResolver | null = null,
    /**
     * Runs the harness preflight (`HARNESS_PREFLIGHT_TOKEN`, bound by each host
     * to `HARNESS_SYNC_TOKENS.PREFLIGHT`) until a pass acknowledges the
     * session's policy fingerprint. Registered by `registerSdkServices`.
     */
    @inject(SDK_TOKENS.SDK_HARNESS_POLICY_SYNC, { isOptional: true })
    private readonly harnessPolicySync: HarnessPolicySync | null = null,
    /**
     * Source of the live `compaction.threshold` change. Both are optional so a
     * container without them (unit tests, SDK-only embedders) still
     * constructs; a threshold change then applies from the next session start.
     */
    @inject(TOKENS.CONFIG_MANAGER, { isOptional: true })
    private readonly configManager: ConfigManager | null = null,
    @inject(SDK_TOKENS.SDK_COMPACTION_CONFIG_PROVIDER, { isOptional: true })
    private readonly compactionConfigProvider: CompactionConfigProvider | null = null,
    /** A8 coordinator and per-turn context reader, handed to the executor. */
    @inject(SDK_TOKENS.SDK_COMPACTION_COORDINATOR, { isOptional: true })
    private readonly compactionCoordinator: CompactionCoordinatorSink | null = null,
    @inject(SDK_TOKENS.SDK_CONTEXT_USAGE_PORT, { isOptional: true })
    private readonly contextUsagePort: IContextUsagePort | null = null,
    @inject(SDK_TOKENS.SDK_SUBAGENT_BUDGET_MONITOR, { isOptional: true })
    private readonly subagentBudgetMonitor: SubagentBudgetSink | null = null,
    @inject(SDK_TOKENS.SDK_SESSION_BUDGET, { isOptional: true })
    private readonly sessionBudget: SessionBudgetService | null = null,
    @inject(SDK_TOKENS.SDK_IDLE_COMPACTION, { isOptional: true })
    private readonly idleCompaction: IdleCompactionFacadePort | null = null,
    @inject(SDK_TOKENS.SDK_ADAPTER_EVENTS, { isOptional: true })
    private readonly adapterEvents: SdkAdapterEvents | null = null,
    @inject(SDK_TOKENS.SDK_AGENT_NOTICE_CALLBACK_REGISTRY, { isOptional: true })
    private readonly agentNotices: AgentNoticeCallbackRegistry | null = null,
    @inject(SDK_TOKENS.SDK_SUBAGENT_TOOL_START_CALLBACK_REGISTRY, {
      isOptional: true,
    })
    private readonly subagentStarts: SubagentToolStartCallbackRegistry | null = null,
    @inject(TOKENS.WEBVIEW_MANAGER, { isOptional: true })
    private readonly noticeWebview: Pick<
      WebviewManager,
      'broadcastMessage'
    > | null = null,
    @inject(SESSION_USAGE_SINK, { isOptional: true })
    usageSink: SessionUsageSink | null = null,
    @inject(SDK_TOKENS.SDK_UNATTENDED_SESSION_POLICY_REGISTRY, {
      isOptional: true,
    })
    private readonly unattendedPolicies: UnattendedSessionPolicyRegistry | null = null,
    @inject(SDK_TOKENS.BOT_RUN_POLICY_PROVIDER, { isOptional: true })
    private readonly botRunPolicies: BotRunPolicyProvider | null = null,
    @inject(SDK_TOKENS.SDK_SESSION_METADATA_STORE, { isOptional: true })
    private readonly metadataStore: Pick<
      SessionMetadataStore,
      'get'
    > | null = null,
  ) {
    this._registry = new SessionRegistry(this.logger, (id) =>
      this.adapterEvents?.clearStopCause(id),
    );
    this._streamPump = new SessionStreamPump(
      this.logger,
      this._registry,
      this.messageFactory,
      this.botRunPolicies,
      (sessionId, token) => {
        void this.endSessionIfTokenMatches(
          sessionId,
          token,
          'internal-abort',
        ).catch((error: unknown) => {
          // degradation-audit: reported - logged; the run stays open to the bot service's missed-settle reconcile.
          this.logger.error(
            '[SessionLifecycle] Failed to end bot session after a refused turn',
            error instanceof Error ? error : new Error(String(error)),
          );
        });
      },
    );
    this._queryExecutor = new SessionQueryExecutor(
      this.logger,
      this._registry,
      this._streamPump,
      this.permissionHandler,
      this.moduleLoader,
      this.queryOptionsBuilder,
      this.messageFactory,
      // The CONFIGURED provider's entry, not the stored setting's: a setting
      // persisted ahead of its configure, or a failed configure, must not
      // key a lookup that misses the live provider (review finding 2).
      () => this.activeAuthEnvView.active(),
      this.queryRunner,
      this.capabilityResolver,
      this.harnessPolicySync,
      this.compactionCoordinator,
      this.contextUsagePort,
      this.subagentBudgetMonitor,
      this.idleCompaction,
      this.agentNotices,
      this.subagentStarts,
      (tabId, sessionId, text) => {
        void this.publishCancellationBackstop(tabId, sessionId, text);
      },
      usageSink,
    );
    const compactionProvider = this.compactionConfigProvider;
    this._control = new SessionControl(
      this.logger,
      this._registry,
      this.permissionHandler,
      this.subagentRegistry,
      this.modelResolver,
      this.sessionEndRegistry,
      compactionProvider ? () => compactionProvider.getConfig() : null,
      (sessionId, preserveStopCause) =>
        this.onTurnTerminal(sessionId, preserveStopCause),
      (tabId) => this.queryOptionsBuilder.revokeMcpSubject(tabId),
      this.adapterEvents,
      (tabId, sessionId) =>
        isLimitedChildPolicy(
          this.unattendedPolicies?.get(tabId) ?? undefined,
        ) ||
        isLimitedChildPolicy(
          this.unattendedPolicies?.get(sessionId) ?? undefined,
        ),
    );
    this._registry.startEvictionSweep();
    this.watchCompactionThreshold();
  }

  private async publishCancellationBackstop(
    tabId: string,
    sessionId: string,
    text: string,
  ): Promise<void> {
    if (!this.noticeWebview) return;
    const messageId = `cancellation-backstop:${randomUUID()}`;
    const base = {
      sessionId,
      messageId,
      timestamp: Date.now(),
      source: 'complete' as const,
    };
    const events = [
      {
        ...base,
        id: `${messageId}:start`,
        eventType: 'message_start',
        role: 'assistant',
      },
      {
        ...base,
        id: `${messageId}:text`,
        eventType: 'text_delta',
        delta: text,
        blockIndex: 0,
      },
      { ...base, id: `${messageId}:complete`, eventType: 'message_complete' },
    ];
    try {
      for (const event of events) {
        await this.noticeWebview.broadcastMessage(MESSAGE_TYPES.CHAT_CHUNK, {
          tabId,
          sessionId,
          event,
        });
      }
    } catch {
      this.logger.warn(
        '[SessionLifecycle] Cancellation recovery notice could not be delivered',
        { tabId, sessionId },
      );
    }
  }

  /** Capture synchronously before releasing the pump or awaiting result work. */
  takeResultClientMessageId(
    sessionId: SessionId,
    result?: ResultUserMessageIdentity,
  ): string | null {
    const rec = this._registry.find(sessionId as string);
    if (!rec) return null;
    rec.resultCount = (rec.resultCount ?? 0) + 1;
    rec.lastResultWasInterruptedLate = false;
    this.unattributedResults.delete(rec);
    const interruptedYield = rec.interruptAwaitingResultYieldSequence;
    const { isInterruptedResult, namesCurrent } = classifyInterruptedResult(
      rec,
      result,
    );
    if (isInterruptedResult) {
      rec.interruptAwaitingResultYieldSequence = null;
      rec.interruptedTurnUserMessageUuid = null;
      rec.lastResultWasInterruptedLate = true;
      return null;
    }
    if (interruptedYield !== null) {
      rec.interruptAwaitingResultYieldSequence = null;
      rec.interruptedTurnUserMessageUuid = null;
      // A result without identity after Q was yielded could belong to either
      // turn. Release the pump, but leave Q's id for later echo or teardown.
      if (!namesCurrent) {
        // Q's echo means the SDK began Q, so P's result already passed.
        const currentEchoed =
          rec.echoesUserMessages === true && rec.awaitingEcho === null;
        if (!currentEchoed) this.unattributedResults.add(rec);
        return null;
      }
    }
    // An expected echo may lag its result. Retire through the out-of-stream
    // channel if the pump will idle; otherwise the next yield displaces it.
    if (rec.echoesUserMessages === true && rec.awaitingEcho !== null) {
      rec.resultYieldSequence = rec.yieldSequence ?? 0;
      if (
        rec.messageQueue.length === 0 &&
        rec.currentTurnClientMessageId !== null
      ) {
        (rec.displacedRetirements ??= []).push(rec.currentTurnClientMessageId);
        rec.currentTurnClientMessageId = null;
        rec.retirementWake?.();
      }
      return null;
    }
    const id = rec.currentTurnClientMessageId;
    rec.currentTurnClientMessageId = null;
    return id;
  }

  /**
   * True while the live record still holds `clientMessageId` anywhere a turn
   * can consume or retire it, or while it is a pending admission
   * ({@link holdPendingAdmission}). `currentTurnUserMessageUuid` holds the SDK
   * message uuid, not a client id: the same turn's client id is read from
   * `currentTurnClientMessageId` and `awaitingEcho`.
   */
  hasLiveClientMessage(sessionId: SessionId, clientMessageId: string): boolean {
    const rec = this._registry.find(sessionId as string);
    return (
      this.pendingAdmissions.includes(`${sessionId}\n${clientMessageId}`) ||
      rec?.currentTurnClientMessageId === clientMessageId ||
      rec?.awaitingEcho?.clientMessageId === clientMessageId ||
      rec?.interruptRetirement === clientMessageId ||
      rec?.displacedRetirements?.includes(clientMessageId) === true ||
      rec?.messageQueue.some(
        (turn) => turn.clientMessageId === clientMessageId,
      ) === true
    );
  }

  /**
   * The sixth live state of {@link hasLiveClientMessage}: `clientMessageId`
   * is accepted for `sessionId` but still being built or dispatched, so none
   * of the record's five slots holds it yet. Each hold must be released once,
   * by {@link releasePendingAdmission}, when the send has resolved (the turn
   * then sits in one of those slots) or has failed. Holds count, so
   * concurrent retries of one id each keep it live until their own release.
   */
  holdPendingAdmission(sessionId: SessionId, clientMessageId: string): void {
    this.pendingAdmissions.push(`${sessionId}\n${clientMessageId}`);
  }

  /** Ends one {@link holdPendingAdmission} hold; a hold never taken is a no-op. */
  releasePendingAdmission(sessionId: SessionId, clientMessageId: string): void {
    const at = this.pendingAdmissions.indexOf(
      `${sessionId}\n${clientMessageId}`,
    );
    if (at >= 0) this.pendingAdmissions.splice(at, 1);
  }

  /**
   * True when the last result taken by {@link takeResultClientMessageId}
   * named no turn while the interrupted turn's result was still owed, and the
   * current turn was not yet echoed, so its turn end may close either turn. It still settles the session's turn
   * state; a consumer that binds work to a turn must not settle that work on
   * it. Reset by the next result.
   */
  wasLastResultUnattributed(sessionId: string): boolean {
    const rec = this._registry.find(sessionId);
    return rec !== undefined && this.unattributedResults.has(rec);
  }

  wasLastResultInterruptedLate(sessionId: SessionId): boolean {
    return (
      this._registry.find(sessionId as string)?.lastResultWasInterruptedLate ===
      true
    );
  }

  /** Drain the interrupted turn independently of the next yielded turn. */
  takeInterruptRetirement(sessionId: SessionId): string | null {
    const rec = this._registry.find(sessionId as string);
    if (!rec) return null;
    const id = rec.interruptRetirement;
    rec.interruptRetirement = null;
    return id;
  }

  takeDisplacedRetirement(sessionId: SessionId): string | null {
    return (
      this._registry.find(sessionId as string)?.displacedRetirements?.shift() ??
      null
    );
  }

  subscribeRetirement(sessionId: SessionId, wake: () => void): () => void {
    const rec = this._registry.find(sessionId as string);
    if (!rec) return () => undefined;
    rec.retirementWake = wake;
    if (rec.interruptRetirement || rec.displacedRetirements?.length) wake();
    return () => {
      if (rec.retirementWake === wake) rec.retirementWake = null;
    };
  }

  /**
   * At a turn's end, before waking a held queue: the turn's budget estimate
   * must not outlive the turn, nor may its pending notices reach the next one.
   */
  onTurnTerminal(
    sessionId: SessionId,
    preserveStopCause = false,
    token?: string,
  ): void {
    const rec = this._registry.find(sessionId as string);
    if (token !== undefined && rec?.token !== token) return;
    const budgetSessionId = rec?.realSessionId ?? (sessionId as string);
    this.sessionBudget?.onTurnTerminal(budgetSessionId);
    // A human interrupt acknowledgement also releases the pump, but only the
    // owning stream reports a root result here.
    this._registry.markTurnEnded(sessionId as string, token !== undefined);
    if (!preserveStopCause)
      this.adapterEvents?.clearStopCause(sessionId as string);
  }

  /**
   * Subscribe to the idle sweep's evictions: each evicted record's keys (tab
   * id, real SDK id once bound). Returns the disposer.
   */
  onSessionEvicted(listener: SessionEvictionListener): () => void {
    return this._registry.onEvicted(listener);
  }

  onRecordRemoved(listener: SessionRecordRemovedListener): () => void {
    return this._registry.onRecordRemoved(listener);
  }

  /**
   * Observe each admitted bot turn handed to the SDK, so a host can bind the
   * turn's settle to the run that sent it. Returns the disposer.
   */
  onBotTurnDispatched(listener: BotTurnDispatchListener): () => void {
    return this._streamPump.onBotTurnDispatched(listener);
  }

  onRealSessionIdBound(
    listener: SessionRealSessionIdBoundListener,
  ): () => void {
    return this._registry.onRealSessionIdBound(listener);
  }

  onRealSessionIdRebound(
    listener: SessionRealSessionIdReboundListener,
  ): () => void {
    return this._registry.onRealSessionIdRebound(listener);
  }

  dispose(): void {
    this.idleCompaction?.dispose();
    this._registry.stopEvictionSweep();
    this.compactionThresholdWatch?.dispose();
    this.compactionThresholdWatch = null;
    this.pendingAdmissions.length = 0;
  }

  /**
   * Re-apply the auto-compact window to live sessions when
   * `compaction.threshold` changes. `ConfigManager.watch` also calls back once
   * with the current value on registration; with no live session that call
   * does nothing.
   */
  private watchCompactionThreshold(): void {
    const config = this.configManager;
    const provider = this.compactionConfigProvider;
    if (!config || !provider) return;
    this.compactionThresholdWatch = config.watch('compaction.threshold', () => {
      if (this._registry.getActiveSessionCount() === 0) return;
      // Off the caller's stack: a failure here must not reject the settings
      // write that triggered the watch.
      void Promise.resolve()
        .then(() => this._control.applyAutoCompactConfig(provider.getConfig()))
        .catch((error: unknown) => {
          this.logger.warn(
            '[SessionLifecycle] Live auto-compact window change failed',
            error instanceof Error ? error : new Error(String(error)),
          );
        });
    });
  }

  /**
   * Register a new session into the registry.
   * Delegates to SessionRegistry.register().
   * Returns the SessionRecord so callers can hold the object reference.
   */
  register(
    tabId: string,
    config: AISessionConfig,
    abortController: AbortController,
  ): SessionRecord {
    return this._registry.register(tabId, config, abortController);
  }

  /**
   * Bind the real SDK session UUID to a registered session record.
   * Delegates to SessionRegistry.bindRealSessionId().
   *
   * The outcome is RETURNED, not swallowed: a caller that announces the
   * resolution downstream must not announce an id the registry refused.
   */
  bindRealSessionId(
    tabId: string,
    realSessionId: string,
    ownerToken?: string,
  ): BindRealSessionIdOutcome {
    return this._registry.bindRealSessionId(tabId, realSessionId, ownerToken);
  }

  /**
   * Find a session record by either tabId or realSessionId.
   * Delegates to SessionRegistry.find().
   */
  findMatches(idOrTabId: string): SessionRecord[] {
    return this._registry.findMatches(idOrTabId);
  }

  find(idOrTabId: string): SessionRecord | undefined {
    return this._registry.find(idOrTabId);
  }

  recordSubagentStop(record: SessionRecord): void {
    this._registry.recordAbort(record, 'subagent.stop-task', 'user-stop');
  }

  recordSubagentSteering(record: SessionRecord): void {
    this._registry.falseCancellation.recordHumanInput(
      record,
      record.turnInFlight,
    );
  }

  /**
   * Get all active session IDs, most recently active first.
   * Returns real SDK UUIDs when resolved, tab IDs otherwise.
   * This ordering serves user-facing active-session selection. MCP tools
   * must use the caller identity from their request instead.
   *
   * Delegates directly to the registry — single storage means the registry
   * owns all ordering and resolution logic.
   */
  getActiveSessionIds(): SessionId[] {
    return this._registry.getActiveSessionIds();
  }

  /**
   * Get the workspace root (projectPath) for the most recently active session.
   * Used by MCP tools to resolve workspace per-session instead of globally.
   * In multi-workspace scenarios (e.g., Electron with multiple folders open),
   * this ensures CLI agents and subagents inherit the correct workspace
   * from the session that spawned them, not whichever workspace is globally active.
   */
  getActiveSessionWorkspace(): string | undefined {
    return this._registry.getActiveSessionWorkspace();
  }

  /**
   * Get the workspace root (projectPath) for a specific session, by tabId or
   * realSessionId. Returns undefined when the session is unknown or carries no
   * projectPath. Lets MCP tools resolve a call against the exact session that
   * issued it (concurrency-safe), not the most-recently-active one.
   */
  getSessionWorkspace(idOrTabId: string): string | undefined {
    return this._registry.getSessionWorkspace(idOrTabId);
  }

  /** Distinct auth workspaces of the live sessions (workspaceId, else projectPath). */
  getLiveWorkspaceRoots(): string[] {
    return this._control.getLiveWorkspaceRoots();
  }

  /**
   * Interrupt the current assistant turn without ending the session.
   *
   * Unlike endSession(), this does NOT abort the session or clean up resources.
   * The session remains active for continued use — the user's follow-up message
   * will start a new turn.
   *
   * Used when the user sends a message during autopilot (yolo/auto-edit) execution.
   * In these modes, tool calls are auto-approved, so the user has no checkpoint to
   * stop the agent. Calling interrupt() forces the SDK to stop the current turn,
   * ensuring the user's message is processed in a new turn.
   *
   * @param sessionId - Session whose current turn should be interrupted
   * @returns true if interrupt was called, false if session/query not found
   */
  async interruptCurrentTurn(
    sessionId: SessionId,
    cause?: TurnStopCause,
  ): Promise<boolean> {
    return this._control.interruptCurrentTurn(sessionId, cause);
  }

  /**
   * Release the turn claimed by the streaming pump, and wake it so a message
   * held while the turn was generating is sent now (TASK_2026_294).
   *
   * Called by `SdkAgentAdapter` on every `result` message.
   */
  markTurnEnded(sessionId: SessionId): boolean {
    return this._registry.markTurnEnded(sessionId as string);
  }

  /**
   * End session and cleanup.
   * Calls cleanupPendingPermissions to prevent unhandled promise rejections,
   * and marks all running subagents as interrupted before session removal.
   *
   * CRITICAL RISK MITIGATION: SubagentStop hook doesn't fire when a session is aborted.
   * This method is the ONLY reliable way to detect interrupted subagents. All running
   * subagents for this session are marked as 'interrupted' to enable resumption.
   */
  async endSession(
    sessionId: SessionId,
    cause: SessionEndCause = 'unknown',
  ): Promise<EndSessionOutcome> {
    return this._control.endSession(sessionId, cause);
  }

  /**
   * Token of the record currently registered under this id, or null.
   * Delegates to SessionRegistry.getToken().
   */
  getSessionToken(sessionId: SessionId): string | null {
    return this._registry.getToken(sessionId as string);
  }

  /**
   * End the session only if `token` still identifies the registered record.
   * Delegates to SessionControl.endSessionIfTokenMatches().
   */
  async endSessionIfTokenMatches(
    sessionId: SessionId,
    token: string,
    cause: SessionEndCause = 'unknown',
    requireQuiet?: boolean,
  ): Promise<boolean> {
    return this._control.endSessionIfTokenMatches(
      sessionId,
      token,
      cause,
      requireQuiet,
    );
  }

  /**
   * Cleanup all active sessions.
   * Calls cleanupPendingPermissions to prevent unhandled promise rejections,
   * and marks all running subagents as interrupted for each session.
   */
  async disposeAllSessions(cause: SessionEndCause = 'unknown'): Promise<void> {
    return this._control.disposeAllSessions(cause);
  }

  /**
   * Host shutdown: end every active session AND wait for each named Claude
   * account run lease to be released, so the release write lands before the
   * host closes its database. The ordinary {@link disposeAllSessions} (config
   * re-init) does not wait for lease settlement.
   *
   * Both run side by side: the named flows close their own children, so a lease
   * release does not queue behind the session interrupts. Rejects only when the
   * session teardown itself rejects, after the lease settlement has finished.
   *
   * The settlement starts first: it closes named admission synchronously, so a
   * session started while the interrupts are awaited is refused before it can
   * reserve, and the drain's snapshot holds every flow that may own a lease.
   */
  async disposeAllSessionsForShutdown(): Promise<void> {
    const settled = this._queryExecutor.settleNamedAccountReservations();
    const [ended] = await Promise.allSettled([
      this._control.disposeAllSessions('host-shutdown'),
      settled,
    ]);
    if (ended.status === 'rejected') {
      const reason: unknown = ended.reason;
      throw reason instanceof Error ? reason : new Error(String(reason));
    }
  }

  recordHostShutdown(): void {
    for (const [, record] of this._registry.entries()) {
      recordAbortSafely(this.logger, () =>
        this._registry.recordAbort(record, 'host.shutdown', 'host-shutdown'),
      );
    }
  }

  /** Tab ids of the live sessions of one workspace (normalized path match). */
  getSessionIdsForWorkspace(workspacePath: string): string[] {
    return this._control.getSessionIdsForWorkspace(workspacePath);
  }

  getLiveSessionIds(): string[] {
    return this._control.getLiveSessionIds();
  }

  /** End only the sessions of one workspace; other workspaces keep running. */
  async disposeSessionsForWorkspace(
    workspacePath: string,
    cause: SessionEndCause = 'unknown',
  ): Promise<void> {
    return this._control.disposeSessionsForWorkspace(workspacePath, cause);
  }

  /**
   * Get session count
   */
  getActiveSessionCount(): number {
    return this._registry.getActiveSessionCount();
  }

  /**
   * Execute an SDK query with all the orchestration steps
   * Consolidates the common flow between startChatSession and resumeSession
   *
   * @param config - Query execution configuration
   * @returns Query instance, model, and abort controller
   *
   * @example
   * ```typescript
   * const result = await sessionLifecycle.executeQuery({
   *   sessionId: trackingId,
   *   sessionConfig: config,
   *   initialPrompt: { content: 'Hello', files: [] },
   * });
   * return streamTransformer.transform({ sdkQuery: result.sdkQuery, ... });
   * ```
   */
  async executeQuery(config: ExecuteQueryConfig): Promise<ExecuteQueryResult> {
    return this._queryExecutor.executeQuery(config);
  }

  /**
   * Send a message to an active session
   * Extracted from SdkAgentAdapter to consolidate session operations
   *
   * @param sessionId - Session to send message to
   * @param content - Message content
   * @param files - Optional file attachments
   * @param images - Optional inline images (pasted/dropped)
   * @param options - Provenance of the turn (absent means an interactive human
   *   turn) and its admission rule (absent means a mid-turn message is held).
   *   Forwarded verbatim; see `SessionStreamPump.sendMessage`.
   */
  claimHeldPeerMessages(sessionId: SessionId): readonly HeldPeerMessage[] {
    return this._streamPump.claimHeldPeerMessages(sessionId);
  }

  isBotSession(sessionId: string): boolean {
    const record = this._registry.find(sessionId);
    return record !== undefined && getSessionBotMarker(record) !== undefined;
  }

  async sendMessage(
    sessionId: SessionId,
    content: string,
    files?: string[],
    images?: InlineImageAttachment[],
    options?: {
      origin?: SDKMessageOrigin;
      admission?: AIMessageOptions['admission'];
      clientMessageId?: string;
      queueIntent?: AIMessageOptions['queueIntent'];
      resolveContent?: AIMessageOptions['resolveContent'];
      checkBeforeDispatch?: AIMessageOptions['checkBeforeDispatch'];
      renderAtDelivery?: AIMessageOptions['renderAtDelivery'];
      botRunId?: AIMessageOptions['botRunId'];
    },
  ): Promise<void> {
    const record = this._registry.find(sessionId as string);
    if (!record || getSessionBotMarker(record) === undefined) {
      this.idleCompaction?.input(
        record?.realSessionId ?? (sessionId as string),
      );
    }
    return this._streamPump.sendMessage(
      sessionId,
      content,
      files,
      images,
      options,
    );
  }

  onHeldPeerMessagesDropped(
    listener: (event: HeldPeerMessagesDropped) => void,
  ): () => void {
    return this._streamPump.onHeldPeerMessagesDropped(listener);
  }

  queuedInputCount(sessionId: SessionId): number {
    return this._streamPump.queuedInputCount(sessionId);
  }

  onQueuedFollowUpState(
    listener: (change: QueuedFollowUpStateChange) => void,
  ): () => void {
    return this._streamPump.onQueuedFollowUpState(listener);
  }

  withdrawQueuedFollowUp(
    sessionId: SessionId,
    clientMessageId: string,
  ): Promise<boolean> {
    return Promise.resolve(
      this._streamPump.withdrawQueuedFollowUp(sessionId, clientMessageId),
    );
  }

  listQueuedFollowUps(sessionId: SessionId): readonly QueuedFollowUpSnapshot[] {
    return this._streamPump.listQueuedFollowUps(sessionId);
  }

  steerQueuedFollowUp(
    sessionId: SessionId,
    clientMessageId: string,
  ): Promise<SteerQueuedFollowUpResult> {
    return this._streamPump.steerQueuedFollowUp(
      sessionId,
      clientMessageId,
      () => this._control.interruptForQueuedFollowUp(sessionId),
    );
  }

  sendIdleCompact(sessionId: string, beforeEnqueue: () => void): Promise<void> {
    return this._streamPump.sendMessage(
      sessionId as SessionId,
      '/compact',
      undefined,
      undefined,
      {
        origin: IDLE_COMPACT_ORIGIN,
        admission: 'require-idle',
        beforeEnqueue,
        background: true,
      },
    );
  }

  idleCompactionNoticeFor(
    sessionId: SessionId,
  ): IdleBoundaryNotice | undefined {
    return this.idleCompaction?.boundaryNoticeFor(sessionId as string);
  }

  /**
   * Execute a slash command as a new query within an existing session.
   * Used when follow-up messages contain slash commands (e.g., /compact, /orchestrate).
   * The command is delivered through the resumed session's persistent input
   * stream as an ordinary SDKUserMessage, so the input stays open after the
   * command's `result` and a background subagent keeps its tools
   * (TASK_2026_472). A new query with resume is still started so the command
   * reaches a fresh SDK query with the conversation context restored.
   */
  async executeSlashCommandQuery(
    sessionId: SessionId,
    command: string,
    config: SlashCommandConfig,
  ): Promise<ExecuteQueryResult> {
    const initialRec = this._registry.find(sessionId as string);
    const initialRealSessionId =
      initialRec?.realSessionId ?? (sessionId as string);
    const existingMarker = initialRec
      ? getSessionBotMarker(initialRec)
      : undefined;
    if (
      config.sessionConfig?.botId !== undefined &&
      sessionBotId(config.sessionConfig) === undefined
    ) {
      throw new SessionAdmissionRefusedError(
        'bot-run-required',
        sessionId as string,
      );
    }
    const configBotId = sessionBotId(config.sessionConfig);
    const storedMetadata =
      !existingMarker && !configBotId && this.metadataStore
        ? await this.metadataStore.get(initialRealSessionId)
        : null;
    const storedBotId = sessionBotId(storedMetadata);
    let effectiveBotId = existingMarker?.botId ?? configBotId ?? storedBotId;
    const buildLookupIds = (liveRec?: SessionRecord): BotRunPolicyLookupIds =>
      existingMarker
        ? existingMarker.getLookupIds()
        : {
            routingId:
              config.sessionConfig?.tabId ??
              liveRec?.tabId ??
              (sessionId as string),
            sessionId: liveRec?.realSessionId ?? initialRealSessionId,
          };
    if (!effectiveBotId) {
      const probed = probeUnmarkedBotPolicy(
        buildLookupIds(initialRec),
        this.botRunPolicies,
      );
      if (probed?.kind === 'refused') {
        throw new SessionAdmissionRefusedError(
          'bot-run-required',
          sessionId as string,
        );
      }
      if (probed?.kind === 'active') {
        effectiveBotId = probed.botId;
      }
    }
    const botMarker = effectiveBotId
      ? (existingMarker ?? {
          botId: effectiveBotId,
          getLookupIds: () => buildLookupIds(initialRec),
        })
      : undefined;
    if (botMarker) {
      assertBotSendAdmission(
        sessionId as string,
        botMarker,
        config.botRunId,
        this.botRunPolicies,
      );
    }

    const rec = this._registry.find(sessionId as string);
    const realSessionId = rec?.realSessionId ?? (sessionId as string);
    // Keep the work read and the start of teardown in the same synchronous step.
    const blocker = config.readQueryReplacementBlocker?.();
    if (blocker !== undefined) throw new Error(blocker);
    // A limited child brings its own level, and a bot takes the policy level.
    const keepsOwnLevel = !config.permissionLevel && !effectiveBotId;
    const levelBefore = keepsOwnLevel
      ? (config.resolvePermissionLevel?.() ?? rec?.permissionLevel)
      : undefined;
    if (rec) {
      if (
        !isRootBusy(rec) &&
        (await this._control.endSessionIfTokenMatches(
          sessionId,
          rec.token,
          'parent-stop',
          true,
        ))
      ) {
        this.logger.info('[SessionLifecycle] Automatic action', {
          origin: 'slash-relaunch',
          sessionId,
          outcome: 'retired',
        });
      } else {
        this.logger.debug('[SessionLifecycle] Automatic action', {
          origin: 'slash-relaunch',
          sessionId,
          outcome: 'refused-busy',
        });
        throw new Error(
          'The session is busy. Retry the slash command after the current turn finishes.',
        );
      }
    }
    await config.beforeRelaunch?.();
    if (this._registry.find(sessionId as string)) {
      this.logger.debug('[SessionLifecycle] Automatic action', {
        origin: 'slash-relaunch',
        sessionId,
        outcome: 'refused-busy',
      });
      throw new Error(
        'The session was reopened. Retry the slash command from the active session.',
      );
    }
    if (botMarker) {
      assertBotSendAdmission(
        sessionId as string,
        botMarker,
        config.botRunId,
        this.botRunPolicies,
      );
    }
    const effectiveSessionConfig =
      effectiveBotId && !config.sessionConfig?.botId
        ? { ...config.sessionConfig, botId: effectiveBotId }
        : config.sessionConfig;
    // A change made while the old query ended can only make the level stricter.
    const permissionLevel = keepsOwnLevel
      ? narrowerChildLevel(levelBefore, rec?.permissionLevel)
      : config.permissionLevel;
    return this._queryExecutor.executeQuery({
      phase: config.phase,
      sessionId,
      sessionConfig: effectiveSessionConfig,
      resumeSessionId: realSessionId,
      ...(permissionLevel ? { permissionLevel } : {}),
      ...(keepsOwnLevel && config.resolvePermissionLevel
        ? { resolvePermissionLevel: config.resolvePermissionLevel }
        : {}),
      initialPrompt: {
        content: command,
        files: [],
        images: [],
        ...(config.botRunId !== undefined ? { botRunId: config.botRunId } : {}),
      },
      onCompactionStart: config.onCompactionStart,
      onWorktreeCreated: config.onWorktreeCreated,
      onWorktreeRemoved: config.onWorktreeRemoved,
      mcpServerRunning: config.mcpServerRunning,
      enhancedPromptsContent: config.enhancedPromptsContent,
      pathToClaudeCodeExecutable: config.pathToClaudeCodeExecutable,
      forkSession: config.forkSession,
      enableFileCheckpointing: config.enableFileCheckpointing,
      includePartialMessages: config.includePartialMessages,
      authEnvOverride: config.authEnvOverride,
      continuationRedelivery: config.continuationRedelivery === true,
    });
  }

  /**
   * Set session permission level
   * Extracted from SdkAgentAdapter to consolidate session control
   *
   * @param sessionId - Session to update
   * @param level - Permission level (frontend or SDK name)
   */
  async setSessionPermissionLevel(
    sessionId: SessionId,
    level:
      | 'ask'
      | 'auto-edit'
      | 'yolo'
      | 'plan'
      | 'default'
      | 'acceptEdits'
      | 'bypassPermissions',
  ): Promise<void> {
    return this._control.setSessionPermissionLevel(sessionId, level);
  }

  /**
   * Set session model
   * Extracted from SdkAgentAdapter to consolidate session control
   *
   * Resolves bare tier names ('opus', 'sonnet', 'haiku') to full model IDs
   * before passing to the SDK. The SDK's setModel() requires full model IDs
   * like 'claude-opus-4-6' — bare tier names cause "can't access model" errors.
   *
   * @param sessionId - Session to update
   * @param model - Model ID or bare tier name to set
   */
  async setSessionModel(sessionId: SessionId, model: string): Promise<void> {
    const record = this._registry.find(sessionId as string);
    const previousModel = record?.currentModel;
    this.idleCompaction?.promptPrefixChanged(
      record?.realSessionId ?? (sessionId as string),
    );
    await this._control.setSessionModel(sessionId, model);
    if (record && record.currentModel !== previousModel) {
      for (const key of new Set([
        sessionId,
        record.realSessionId,
        record.tabId,
      ])) {
        if (key) this.contextUsagePort?.release(key);
      }
    }
  }

  async setSessionEffort(
    sessionId: SessionId,
    effort: EffortLevel | undefined,
  ): Promise<void> {
    return this._control.setSessionEffort(sessionId, effort);
  }

  getLastContextUsage(sessionId: string): ContextUsageReading | undefined {
    const record = this.find(sessionId);
    for (const key of [sessionId, record?.realSessionId, record?.tabId]) {
      if (!key) continue;
      const reading = this.contextUsagePort?.getLast(key);
      if (reading) return reading;
    }
    return undefined;
  }

  /**
   * Lower one session's auto-compact window to `target` and report whether
   * the runtime honoured it. See `SessionControl.applySessionAutoCompactWindow`.
   */
  async applySessionAutoCompactWindow(
    sessionId: SessionId,
    target: number,
  ): Promise<SessionBudgetWindow> {
    return this._control.applySessionAutoCompactWindow(sessionId, target);
  }
}
