import type { ContextCapacity } from '../utils/pricing.utils';
import type { AgentActionNotice } from './agent-action.types';
/**
 * IAgentAdapter - Unified contract for the agent runtime.
 *
 * Implemented by SdkAgentAdapter (Claude Agent SDK, in-process).
 * Methods that fail at runtime MUST throw an Error so the RPC layer
 * can surface a user-friendly error.
 */
import type {
  IAIProvider,
  SessionEndCause,
  AISessionConfig,
  EffortLevel,
  HeldPeerMessage,
} from './ai-provider.types';
import type { SessionId } from './branded.types';
import type {
  ClientMessageLivenessProbe,
  FollowUpQueueOperations,
} from './follow-up-queue.types';
import type { FlatStreamEventUnion } from './execution';
import type { McpHttpServerOverride } from './rpc/rpc-chat.types';
import type {
  PriceProvenance,
  SessionCostBasis,
  SessionStatsEntry,
  SessionStatsPricingCoverage,
} from './rpc/rpc-session.types';
import type {
  PermissionChangeSource,
  PermissionLevel,
} from './model-autopilot.types';
import type { ProviderProfile } from './provider-profile.types';
import type { ProviderAccountSelection } from './provider-account.types';
import type { SessionBudgetState } from './session-budget.types';
import type { RuntimeConsumer } from './session-runtime.types';
import type { TurnStopCause } from './sdk-hook.types';

/**
 * Callback signatures — mirrored from agent-sdk's SdkAgentAdapter public API.
 * Defined here (in shared) so both adapters + the selector can agree on shape
 * without cross-library type imports.
 */
export type SessionIdResolvedCallback = (
  tabId: string | undefined,
  realSessionId: string,
) => void;

/**
 * One SDK `result`, as published on `session:stats`.
 *
 * `turnCost`, `tokens`, `duration` and `modelUsage` are the per-result footer
 * and context-gauge fields. `sessionStats` is the backend's authoritative
 * session-lifetime snapshot (TASK_2026_533): the stats panel installs it as-is
 * and never adds the footer fields up.
 *
 * Published once per NEW turn. A result identical to the run's accepted
 * cumulative value (a duplicate) repeats a turn that was already published
 * and is not published again, so a consumer may always apply `turnCost` to
 * the latest assistant message: every payload is a turn of its own.
 */
export interface ResultStatsPayload {
  readonly sessionId: SessionId;
  /**
   * This result's own spend in USD: the delta of the run's cumulative cost
   * since the previously accepted result, net of any restored base. Includes
   * Task-subagent spend of the turn (the SDK's cumulative `modelUsage` covers
   * subagents), while `tokens` are main-loop only. `null` means UNKNOWN,
   * never "no update": an unpriced model, a result the session owner did not
   * accept, a mid-run rate change that lowered the run's cost, or no owner.
   * Render it as unavailable, never as $0. Rounded to 1e-6. Never a session
   * or process total: that is `sessionStats.totalCost`.
   */
  readonly turnCost: number | null;
  /**
   * Optional result cost meaning; absent retains existing Claude behavior.
   * The host-to-UI wire reads the lifetime value from sessionStats.
   */
  readonly costBasis?: SessionCostBasis;
  /** Price completeness for this result, distinct from token accounting coverage. */
  readonly pricingCoverage?: SessionStatsPricingCoverage;
  /** Exact model rate evidence, when the result was valued from a catalog. */
  readonly priceProvenance?: ReadonlyArray<PriceProvenance>;
  readonly tokens: {
    readonly input: number;
    readonly output: number;
    readonly cacheRead?: number;
    readonly cacheCreation?: number;
  };
  readonly duration: number;
  readonly modelUsage?: ReadonlyArray<{
    readonly model: string;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly contextWindow: number;
    readonly contextCapacity?: ContextCapacity;
    readonly costUSD: number | null;
    readonly cacheReadInputTokens: number;
    readonly lastTurnContextTokens?: number;
  }>;
  /**
   * Session-lifetime accounting snapshot after this result was accepted.
   * Absent when the backend had no snapshot to publish.
   */
  readonly sessionStats?: SessionStatsEntry;
  /**
   * The session's budget state computed from `sessionStats`. `undefined` means
   * no budget update was available (including degraded observation), while
   * `null` explicitly means this session has no budget state and clears a
   * previously rendered card.
   */
  readonly budget?: SessionBudgetState | null;
}

export type ResultStatsCallback = (stats: ResultStatsPayload) => void;

/**
 * One in-turn update, as published on `session:stats-live`.
 *
 * Throttled and provisional: never a completion signal, never a footer
 * update. The next `session:stats` snapshot (higher revision) replaces it.
 */
export interface SessionStatsLivePayload {
  readonly sessionId: SessionId;
  /**
   * Owner snapshot: `provisional: true` while it includes an estimate;
   * no `provisional` field for an authoritative snapshot (agent-count
   * update with no estimate, or the settle at a boundary).
   */
  readonly sessionStats: SessionStatsEntry;
  /**
   * Main-loop latest request size, when the stream tracked one. Present
   * ONLY when `sessionStats.provisional === true`; an authoritative
   * snapshot (settle, release-settle, agent-count update) never carries
   * it, so it cannot replace the context the result path derived from
   * `modelUsage`.
   */
  readonly context?: {
    readonly model: string;
    readonly contextTokens: number;
  };
  /**
   * Display-only budget stage observed during the turn, following the
   * `budget` convention: `undefined` means no change, `null` clears a
   * previously shown live stage, and a value sets it. Meaningful only on a
   * provisional snapshot; the webview parser drops it otherwise.
   */
  readonly liveBudgetStage?: 'handoff' | 'limit' | null;
}

export type LiveStatsCallback = (payload: SessionStatsLivePayload) => void;

export type CompactionStartCallback = (data: {
  sessionId: string;
  trigger: 'manual' | 'auto';
  timestamp: number;
  /**
   * Cumulative pre-compaction token usage (input + output + cache_read +
   * cache_creation) sampled at PreCompact firing time. Forwarded onto the
   * `compaction_start` stream event so the frontend can freeze the
   * pre-compaction header stats during the compaction window.
   */
  preTokens: number;
  /**
   * The tab that owns the session, when the adapter knows it. The event is sent
   * with it so the renderer shows it in that tab and never binds it to another
   * tab that happens to be open and fresh.
   */
  tabId?: string;
}) => void;

/**
 * A Ptah notice about a live SDK session that has no other path to the host UI
 * (TASK_2026_2310). Nothing here stops or aborts the session: the notice only informs.
 *
 * - `subagent-notice`: an SDK subagent was asked for a handoff or paused. `notice` is `null`
 *   when the gate is released. `text` is the host-rendered sentence built from trusted values.
 * - `session-overdue`: the watchdog still counts open work (an ambient task, a monitor, a tool,
 *   a hook or a compaction) after its overdue window. `overdue: false` clears the notice.
 */
export type AgentNoticeEvent =
  | {
      readonly kind: 'subagent-notice';
      /** Parent session id: SDK agent ids repeat across parent sessions. */
      readonly sessionId: string;
      /** SDK agent id of the subagent (`SubagentRecord.agentId`). */
      readonly agentId: string;
      readonly notice: AgentActionNotice | null;
      readonly text: string;
    }
  | {
      readonly kind: 'session-overdue';
      readonly sessionId: string;
      readonly tabId?: string;
      readonly overdue: boolean;
      /** Short names of the waits that are overdue. Empty when `overdue` is false. */
      readonly operations: readonly string[];
      /** Host-rendered sentence for the person. Empty when `overdue` is false. */
      readonly text: string;
    };

export type AgentNoticeCallback = (event: AgentNoticeEvent) => void;

export type WorktreeCreatedCallback = (data: {
  sessionId: string;
  name: string;
  cwd: string;
  timestamp: number;
  /**
   * Absolute path of the created worktree, when the hook reported one.
   * Absent when only the worktree name is known.
   */
  worktreePath?: string;
}) => void;

export type WorktreeRemovedCallback = (data: {
  sessionId: string;
  worktreePath: string;
  cwd: string;
  timestamp: number;
}) => void;

/**
 * Permission levels — superset of what any runtime supports.
 * Runtimes that don't understand a given level should no-op or throw.
 */
export type AgentPermissionLevel =
  | 'ask'
  | 'auto-edit'
  | 'yolo'
  | 'plan'
  | 'default'
  | 'acceptEdits'
  | 'bypassPermissions';

/**
 * Extended session config used by startChatSession — includes the fields
 * that SdkAgentAdapter's concrete implementation already accepts.
 */
export interface AgentSessionStartConfig extends AISessionConfig {
  /**
   * Ptah surface that opened the session. Absent means 'chat'; selects the
   * native Codex gate and execution profile for that consumer. Claude adapters
   * ignore this field.
   */
  consumer?: Extract<RuntimeConsumer, 'chat' | 'gateway'>;
  /** Runtime selected by chat preparation; admission must agree when present. */
  runtime?: 'claude-sdk' | 'codex-app-server' | 'provider-session';
  /** Requested route only; admission supplies the binding in providerProfile. */
  accountSelection?: ProviderAccountSelection;
  tabId: string;
  name?: string;
  prompt?: string;
  /**
   * Id of the first prompt. Each runtime reports it as
   * `consumedClientMessageId` when the turn that consumes `prompt` ends.
   */
  clientMessageId?: string;
  files?: string[];
  images?: { data: string; mediaType: string }[];
  mcpServerRunning?: boolean;
  enhancedPromptsContent?: string;
  pluginPaths?: string[];
  /**
   * Initial per-session permission level for the interactive session-start
   * path. When provided, seeds `SessionRecord.permissionLevel` instead of the
   * global default so the very first tool call in the turn uses this level.
   * Interactive callers pass a FRONTEND level (e.g. `'yolo'`), never the SDK
   * `'bypassPermissions'` alias — the executor maps it to the SDK mode via
   * `PERMISSION_MODE_MAP` so `canUseTool` still runs.
   */
  permissionLevel?: PermissionLevel;
  /**
   * Opt-in to SDK `SDKPartialAssistantMessage` (`stream_event`) emissions
   * for finer streaming deltas. Forwarded to the Claude Agent SDK as
   * `Options.includePartialMessages`. Defaults to ON at the SDK plumbing
   * layer when omitted (preserves historical Ptah streaming behavior).
   */
  includePartialMessages?: boolean;
  /**
   * Caller-supplied MCP HTTP server overrides.
   * Keyed by MCP server name; merged OVER the registry-built map at the
   * options-builder layer (caller wins on key collision). Reserved for the
   * Anthropic-compatible HTTP proxy in P3 — non-proxy callers leave this
   * `undefined` and the merge is a no-op.
   */
  mcpServersOverride?: Record<string, McpHttpServerOverride>;
  /**
   * Per-session provider profile (isolated `authEnv` snapshot + model + optional
   * cli.js path) resolved for THIS session's workspace. When supplied, the
   * adapter runs the session against the profile's provider instead of the
   * process-global auth env — enabling concurrent workspaces to use different
   * AI providers. `undefined` preserves the global-auth behavior. Sourced by the
   * interactive-chat path from a per-workspace resolver and by the Ptah CLI path
   * from its per-agent registry.
   */
  providerProfile?: ProviderProfile;
  /**
   * Set only by the desktop main chat. Lets the host resume this session to
   * redeliver an automatic continuation the CLI never answered. Absent for
   * gateway, child, handoff, surface, Apps, Ptah CLI and named sessions.
   */
  continuationRedelivery?: boolean;
}

/**
 * Extended session config used by resumeSession.
 */
export interface AgentSessionResumeConfig extends AISessionConfig {
  /** Host-confirmed child identity, used to refuse a missing phase record. */
  knownSessionChild?: boolean;
  /**
   * Ptah surface that opened the session. Absent means 'chat'; selects the
   * native Codex gate and execution profile for that consumer. Claude adapters
   * ignore this field.
   */
  consumer?: Extract<RuntimeConsumer, 'chat' | 'gateway'>;
  /** Cannot override a persisted binding; absence preserves legacy routing. */
  accountSelection?: ProviderAccountSelection;
  mcpServerRunning?: boolean;
  enhancedPromptsContent?: string;
  pluginPaths?: string[];
  tabId?: string;
  /**
   * Initial per-session permission level for the interactive resume path.
   * When provided, seeds `SessionRecord.permissionLevel` instead of the global
   * default. Interactive callers pass a FRONTEND level (e.g. `'yolo'`), never
   * the SDK `'bypassPermissions'` alias.
   */
  permissionLevel?: PermissionLevel;
  /**
   * Reads the level again, synchronously, when the Claude query is seeded and
   * launched. A user can change it while the resume prepares. `undefined`
   * leaves the choice to {@link permissionLevel} and then the global default.
   * A child limit still caps the result.
   */
  resolvePermissionLevel?: () => PermissionLevel | undefined;
  /** New user message to send as part of this resumed turn. */
  prompt?: string;
  /**
   * Delivered with the resumed turn by runtimes that start a turn on resume.
   * Claude ignores them like `prompt`.
   */
  files?: string[];
  /**
   * Delivered with the resumed turn by runtimes that start a turn on resume.
   * Claude ignores them like `prompt`.
   */
  images?: { data: string; mediaType: string }[];
  /** See {@link AgentSessionStartConfig.includePartialMessages}. */
  includePartialMessages?: boolean;
  /** See {@link AgentSessionStartConfig.providerProfile}. */
  providerProfile?: ProviderProfile;
  /** See {@link AgentSessionStartConfig.continuationRedelivery}. */
  continuationRedelivery?: boolean;
}

/**
 * Configuration for slash command execution.
 */
export interface SlashCommandRunConfig {
  /** Cannot override a persisted binding; admission remains backend-owned. */
  accountSelection?: ProviderAccountSelection;
  sessionConfig?: AISessionConfig;
  mcpServerRunning?: boolean;
  enhancedPromptsContent?: string;
  pluginPaths?: string[];
  tabId?: string;
  /** See {@link AgentSessionStartConfig.providerProfile}. */
  providerProfile?: ProviderProfile;
}

/**
 * Model info returned by the adapter.
 */
export interface AgentModelInfo {
  readonly value: string;
  readonly displayName: string;
  readonly description?: string;
}

/** Held peer messages that were lost because their session ended. */
export interface HeldPeerMessagesDropped {
  readonly sessionIds: readonly string[];
  readonly messages: readonly HeldPeerMessage[];
}

/** What the caller of `interruptSession` knows about the views of a session. */
export interface InterruptSessionOptions {
  /** Another renderer view still shows the session. */
  readonly stillDisplayed?: boolean;
}

/**
 * Unified agent adapter contract.
 *
 * Defines the public methods of SdkAgentAdapter. Methods that fail at
 * runtime MUST throw an Error rather than silently no-op.
 */
export interface IAgentAdapter
  extends IAIProvider, FollowUpQueueOperations, ClientMessageLivenessProbe {
  /** Atomically remove undelivered peer turns from this session's queue. */
  claimHeldPeerMessages(sessionId: SessionId): readonly HeldPeerMessage[];
  /**
   * Observe held peer messages that are dropped because their session ended.
   * `sessionIds` lists every id of that session (tab id, SDK session id).
   * Claimed messages are not reported. Returns the disposer.
   */
  onHeldPeerMessagesDropped?(
    listener: (event: HeldPeerMessagesDropped) => void,
  ): () => void;
  /** Pre-warm any heavy SDK modules (no-op if nothing to pre-load). */
  preloadSdk(): Promise<void>;

  /** Runtime-resolved path to Claude cli.js, or null if not applicable. */
  getCliJsPath(): string | null;

  /** Return supported models for the currently active provider. */
  getSupportedModels(): Promise<readonly AgentModelInfo[]>;

  /** Return the default model for the currently active provider. */
  getDefaultModel(): Promise<string>;

  /** Return dynamically-fetched API models (if the provider supports it). */
  getApiModels(): Promise<readonly AgentModelInfo[]>;

  /**
   * Start a NEW chat session.
   * Returns an AsyncIterable<FlatStreamEventUnion> streaming the response.
   */
  startChatSession(
    config: AgentSessionStartConfig,
  ): Promise<
    AsyncIterable<FlatStreamEventUnion> & { readonly toolProfileApplied?: true }
  >;

  /** Resume an existing session by its real SDK UUID. */
  resumeSession(
    sessionId: SessionId,
    config?: AgentSessionResumeConfig,
  ): Promise<
    AsyncIterable<FlatStreamEventUnion> & { readonly toolProfileApplied?: true }
  >;

  /** Whether a session is currently active in memory. */
  isSessionActive(sessionId: SessionId): boolean;

  /** Counts pending input messages from all origins awaiting delivery. */
  queuedInputCount?(sessionId: SessionId): number;

  /** Whether peer notices for this session may be coalesced into one queued turn. */
  batchesPeerNotices?(sessionId: SessionId): boolean;

  /** Whether a queued turn carrying `hook` is still awaiting delivery on this session. */
  isTurnQueued?(sessionId: SessionId, hook: () => string | undefined): boolean;

  /** Canonical batch key for the live record currently registered under `sessionId`. */
  peerNoticeKey?(sessionId: SessionId): string;

  /**
   * Whether host shutdown has begun. Automatic work (such as a continuation
   * redelivery) must not start a session after this returns true.
   */
  isHostShuttingDown?(): boolean;

  /**
   * Opaque identity of the record currently registered under this id, or null.
   * Two registrations under the same id have different tokens.
   */
  getSessionToken(sessionId: SessionId): string | null;

  /**
   * End the session only if `token` still identifies the registered record.
   * Resolves false — with no side effects — when nothing is registered or a
   * newer record has taken the id. The compare and the teardown happen
   * atomically inside the adapter; do not rebuild it from `getSessionToken` +
   * `endSession`.
   */
  endSessionIfTokenMatches(
    sessionId: SessionId,
    token: string,
    cause?: SessionEndCause,
  ): Promise<boolean>;

  /** Execute a slash command in an existing session. */
  executeSlashCommand(
    sessionId: SessionId,
    command: string,
    config: SlashCommandRunConfig,
  ): Promise<AsyncIterable<FlatStreamEventUnion>>;

  /** Interrupt the current assistant turn; session stays alive. */
  interruptCurrentTurn(
    sessionId: SessionId,
    cause?: TurnStopCause,
  ): Promise<boolean>;

  /**
   * Interrupt and clean up the session entirely. With `stillDisplayed`, another
   * view still shows the session that a `tab-close` names: Codex and provider
   * sessions then interrupt only the turn. Claude ends the session either way.
   */
  interruptSession(
    sessionId: SessionId,
    cause?: SessionEndCause,
    options?: InterruptSessionOptions,
  ): Promise<void>;

  /**
   * Change the permission level mid-session. Only the source `user` (the
   * default) stores the level as the choice of the user for a child session.
   */
  setSessionPermissionLevel(
    sessionId: SessionId,
    level: AgentPermissionLevel,
    source?: PermissionChangeSource,
  ): Promise<void>;

  /** Switch models mid-session. */
  setSessionModel(sessionId: SessionId, model: string): Promise<void>;

  /**
   * Change reasoning effort mid-session. `undefined` clears the override
   * (revert to the model/provider default).
   */
  setSessionEffort(
    sessionId: SessionId,
    effort: EffortLevel | undefined,
  ): Promise<void>;
  setSessionIdResolvedCallback(cb: SessionIdResolvedCallback): void;
  setResultStatsCallback(cb: ResultStatsCallback): void;
  /**
   * Throttled, provisional in-turn snapshots (`session:stats-live`). Never a
   * completion signal: no footer, budget or activity side effects.
   */
  setLiveStatsCallback(cb: LiveStatsCallback): void;
  setCompactionStartCallback(cb: CompactionStartCallback): void;
  /**
   * Notices about a live SDK session that reach the host UI (TASK_2026_2310). Optional: an
   * adapter with no ambient tasks or SDK subagents never emits one.
   */
  setAgentNoticeCallback?(cb: AgentNoticeCallback): void;
  setWorktreeCreatedCallback(cb: WorktreeCreatedCallback): void;
  setWorktreeRemovedCallback(cb: WorktreeRemovedCallback): void;
}
