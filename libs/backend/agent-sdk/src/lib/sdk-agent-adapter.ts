import type {
  ChatQuestionCards,
  ProviderAccountSelection,
  PhaseDispatchV1,
  PhaseSkillV1,
  TurnStopCause,
} from '@ptah-extension/shared';
import { authWorkspaceOf } from './helpers/auth-workspace';
import { namedAccountRefusal } from './helpers/session-lifecycle/session-query-executor.service';
import * as path from 'path';
import * as os from 'os';
import { existsSync } from 'fs';
import { PhaseDispatchSchema } from '@ptah-extension/shared/schemas';
import { z } from 'zod';
import { injectable, inject } from 'tsyringe';
import {
  PLATFORM_TOKENS,
  authProviderIdOfSecretKey,
} from '@ptah-extension/platform-core';
import type {
  IPlatformInfo,
  IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  IAgentAdapter,
  MESSAGE_TYPES,
  ProviderId,
  ProviderInfo,
  ProviderHealth,
  ProviderStatus,
  ProviderCapabilities,
  AISessionConfig,
  AIMessageOptions,
  type HeldPeerMessage,
  type HeldPeerMessagesDropped,
  type QueuedFollowUpSnapshot,
  type QueuedFollowUpStateChange,
  type SteerQueuedFollowUpResult,
  EffortLevel,
  SessionId,
  FlatStreamEventUnion,
  type McpHttpServerOverride,
  type ProviderProfile,
  type MessageAnchorHint,
  type PermissionChangeSource,
  type PermissionLevel,
  type SessionBudgetState,
  type SessionStatsEntry,
  type LiveStatsCallback,
  type AgentNoticeCallback,
  type SessionStatsLivePayload,
  type AuthEnv,
  type QuotaOwnerRef,
  ANTHROPIC_DIRECT_PROVIDER_ID,
  isClaudeConnectionProviderId,
  blankToUndefined,
  isDirectAnthropic,
  isSubscriptionCoveredProvider,
  providerRuntimeFor,
} from '@ptah-extension/shared';
import type { SdkRuntimeStateService } from './helpers/sdk-runtime-state.service';
import type { SdkAdapterEvents } from './helpers/sdk-adapter-events.service';
import type { SessionActivityRegistry } from './helpers/session-activity-registry';
import {
  Logger,
  ConfigManager,
  TOKENS,
  type WebviewManager,
} from '@ptah-extension/vscode-core';
import type { SentryService } from '@ptah-extension/vscode-core';
import { SDK_TOKENS } from './di/tokens';
import {
  CHILD_LIMIT_RECORD_VERSION,
  narrowerChildLevel,
  type SessionChildLimit,
} from './permission/child-limit-record';
import { resolveChildResume } from './permission/restore-child-limit';
import type {
  UnattendedSessionPolicy,
  UnattendedSessionPolicyRegistry,
} from './permission/unattended-session-policy.registry';
import {
  AUTH_PROVIDERS_TOKENS,
  type ActiveAuthEnvView,
} from '@ptah-extension/auth-providers-tokens';
import { AuthRequiredError, SdkError } from './errors';
import { assertNotProviderSession } from './errors/auth-required.error';
import { getActiveProviderId } from './helpers';
import { BotPolicyUnavailableError } from './helpers/sdk-query-options-builder';
import {
  botPolicyInitialLevel,
  type BotRunPolicyLookup,
  type BotRunPolicyProvider,
} from './permission/bot-run-policy.provider';
import type { SessionEndCause } from './helpers/session-end-callback-registry';
import {
  isRootBusy,
  whenRootQuiet,
} from './helpers/session-lifecycle/root-quiet';
import { LEVEL_FROM_SDK_MODE } from './helpers/session-lifecycle/permission-mode-map';
import type { EndSessionOutcome } from './helpers/session-lifecycle/session-control.service';
import type { SessionRecord } from './helpers/session-lifecycle/session-registry.service';
import { hasParentToolUse } from './helpers/live-session-stats-publisher';
import {
  SessionMetadataStore,
  isSessionPluginConfigAncestorRoots,
  nativeExecutionOf,
  readSessionPluginConfigAncestorRoots,
  sessionBotId,
} from './session-metadata-store';
import type { SessionMetadata } from './session-metadata-store';
import type { SessionHistoryReaderService } from './session-history-reader.service';
import type {
  OwnerLease,
  RunPreparation,
  SessionStatsOwnerService,
  SessionStatsPrefix,
} from './session-stats/session-stats-owner.service';
import type { SessionBudgetService } from './helpers/session-budget/session-budget.service';
import type { CompactionConfigProvider } from './helpers/compaction-config-provider';
import { resolveAutoCompactControl } from './helpers/auto-compact-control';
import { isCompactBoundary } from './types/sdk-types/claude-sdk.types';
import {
  ModelInfo,
  type ForkSessionResult,
  type RewindFilesResult,
} from './types/sdk-types/claude-sdk.types';
import type { AuthOperationContext, IAuthEnvProvider } from './auth-env.port';

import {
  SessionLifecycleManager,
  StreamTransformer,
  SdkModuleLoader,
  SdkModelService,
  type ApiModelsRead,
  SessionForkService,
  SdkAdapterCallbackRegistry,
  SessionIdResolvedCallbackRegistry,
  AgentNoticeCallbackRegistry,
  type SessionIdResolvedCallback,
  type ResultStatsCallback,
  type CompactionStartCallback,
  type WorktreeCreatedCallback,
  type WorktreeRemovedCallback,
  type SlashCommandConfig,
  type ExecuteQueryResult,
} from './helpers';
import {
  ClaudeCliDetector,
  ClaudeInstallation,
} from './detector/claude-cli-detector';

export class BotRuntimeUnsupportedError extends SdkError {
  readonly code = 'BOT_RUNTIME_UNSUPPORTED' as const;

  constructor(
    message = 'Bot sessions require the claude-sdk runtime.',
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'BotRuntimeUnsupportedError';
  }
}

export type {
  SessionIdResolvedCallback,
  ResultStatsCallback,
  CompactionStartCallback,
  WorktreeCreatedCallback,
  WorktreeRemovedCallback,
} from './helpers';

/** The stream callbacks of one run's compaction tap. */
type StreamTap = Pick<
  ExecuteQueryResult,
  'onMessage' | 'onStreamEnd' | 'beforeLiveStatsDispose'
>;

const storedPhaseStateSchema = z.enum(['none', 'present']);

const SDK_CAPABILITIES: ProviderCapabilities = {
  streaming: true,
  fileAttachments: true,
  contextManagement: true,
  sessionPersistence: true,
  multiTurn: true,
  codeGeneration: true,
  imageAnalysis: true,
  functionCalling: true,
};

/**
 * A user activity reported before the session's SDK id was known. Held only
 * between `startChatSession` and the system `init` message — see
 * `SdkAgentAdapter.recordPendingUserActivity`.
 */
interface PendingUserActivity {
  readonly workspaceRoot: string;
  readonly timestamp: number;
}

const SDK_PROVIDER_INFO: ProviderInfo = {
  id: 'claude-cli' as ProviderId,
  name: 'Claude Agent SDK',
  version: '1.0.0',
  description: 'Official Claude Agent SDK integration (in-process)',
  vendor: 'Anthropic',
  capabilities: SDK_CAPABILITIES,
  maxContextTokens: 1_000_000,
  supportedModels: [],
};

/** Bound on the once-per-run owner lookup of an API-key run (a secret read). */
const RUN_OWNER_RESOLVE_TIMEOUT_MS = 2_000;

/**
 * Only direct Claude connections share invalidation: saving the Anthropic key
 * can flip an unconfigured default between the CLI login and the key.
 * Native connections share model catalogues but have separate credentials.
 */
function keyOwnerMatches(changed: string, active: string): boolean {
  return (
    changed === active ||
    (isClaudeConnectionProviderId(changed) &&
      isClaudeConnectionProviderId(active))
  );
}

/** What a start of a child asks for, read before anything is registered. */
interface RestoredLimitPlan {
  /** `undefined` for a session that is not a child. */
  readonly level: PermissionLevel | undefined;
  readonly policy: UnattendedSessionPolicy | undefined;
}

/** One registration this adapter made on restore (see `restoredLeases`). */
interface RestoredLease {
  readonly routingId: string;
  readonly sessionId: string;
  readonly policy: UnattendedSessionPolicy;
  /** The registry's copy, to tell this registration from a spawner's. */
  registered: UnattendedSessionPolicy | undefined;
  /** Replaced when a failed start gives this lease back its registration. */
  dispose: () => void;
  /** The lease this one replaced; it returns if this start fails. */
  prior: RestoredLease | undefined;
  /** Set once the session of this lease has ended; it never returns as a prior. */
  ended?: boolean;
}

/** Filled by a start once its lease is installed, read by its failure path. */
interface LeaseHolder {
  lease?: RestoredLease;
}

@injectable()
export class SdkAgentAdapter implements IAgentAdapter {
  readonly providerId: ProviderId = 'claude-cli' as ProviderId;
  readonly info: ProviderInfo = SDK_PROVIDER_INFO;

  private initialized = false;
  /** Set by {@link recordHostShutdown}; never cleared (the host is quitting). */
  private hostShuttingDown = false;

  /**
   * The in-flight `initialize()` pass, or `null` when none is running.
   *
   * `initialized` is a LATCH, not a flight marker: it is only assigned after
   * `configureAuthentication` and `findExecutable()` have both returned, so
   * the whole expensive window used to be re-entrant. Four call sites can
   * re-enter it: the config-change and auth-file watchers, `reset()`, and
   * host activation.
   *
   * Same shape as `AuthManager.configureAuthentication`: hold the promise,
   * hand it to the second caller, clear it in a `finally` so a FAILED init
   * does not latch permanently.
   *
   * The `finally` clears the slot ONLY when it still holds its own pass
   * (TASK_2026_308 F3-2). Without that identity check the invariant "a pass
   * only ever clears itself" is not local to `initialize` — it holds only
   * because promise reactions run FIFO, so no later writer can have replaced
   * the slot before this pass's `finally` runs. That is a true statement about
   * the JS scheduler, not about this class, and it stops being load-bearing
   * the moment any other code path writes the slot. Checking identity costs
   * one comparison and makes the invariant provable from this method alone.
   */
  private initInFlight: Promise<boolean> | null = null;

  /**
   * The tail of the reset chain, or `null` when no reset is running.
   *
   * Each reset queues a refresh behind the previous pass (TASK_2026_308 F3-3).
   */
  private resetChain: Promise<void> | null = null;
  private sharedProxyRefresh: Promise<void> | null = null;

  /**
   * Workspace-scoped auth changes in flight ({@link applyWorkspaceAuthChange}).
   * While above zero the `configChanged` handler stands down: the change it
   * would react to (a saved key fires the `ptah.auth.*` secret watcher) is
   * already being applied to the one workspace it belongs to, and the
   * handler's `disposeAllSessions()` would end every other workspace's chats.
   */
  private workspaceAuthChanges = 0;

  /**
   * The config-change re-initialization that is queued but not yet started.
   * A burst of changes (a settings import writes many keys) joins it, so the
   * burst runs one pass, plus one more for a change during a running pass —
   * never one overlapping pass per change.
   */
  private configReinitQueued: Promise<void> | null = null;

  private cliInstallation: ClaudeInstallation | null = null;

  private lastConfiguredAuth: {
    authMethod: string;
    providerId: string;
  } | null = null;

  private readonly callbacks: SdkAdapterCallbackRegistry;

  /**
   * First-turn user activity awaiting a canonical session id, keyed by tabId
   * (the adapter's `trackingId`). Empty except during the window between a new
   * session's first prompt and its system `init` message.
   */
  private readonly pendingUserActivity = new Map<string, PendingUserActivity>();
  /** Phase inherited by later turns of a child session in this host process. */
  private readonly phaseBySession = new Map<string, PhaseDispatchV1>();
  /** User levels set before the SDK id of the tab was known, by tab id. */
  private readonly pendingUserLevels = new Map<string, PermissionLevel>();

  /** An `observe` throw is WARNed once per adapter, never per result. */
  private budgetObserveWarned = false;

  /** An `observeLive` throw is WARNed once per adapter, never per estimate. */
  private budgetObserveLiveWarned = false;

  /** Disposer of the idle-eviction budget release; called in `dispose()`. */
  private readonly stopEvictionRelease: () => void;
  private readonly stopBudgetCleanup: () => void;

  /**
   * Each run's stream-tap callbacks, keyed by its SDK query, so the "already
   * active" resume path passes the same tap as the stream that started the
   * run (TASK_2026_614 G.8). Weak: an ended query drops its entry.
   */
  private readonly streamTaps = new WeakMap<
    ExecuteQueryResult['sdkQuery'],
    StreamTap
  >();
  private readonly pendingBudgetCompactions = new Map<
    string,
    {
      postCompactionContextTokens: number | null;
      effectiveAutoCompactWindowTokens: number | null;
    }
  >();

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.CONFIG_MANAGER) private readonly config: ConfigManager,
    @inject(SDK_TOKENS.SDK_RUNTIME_STATE)
    private readonly runtimeState: SdkRuntimeStateService,
    @inject(SDK_TOKENS.SDK_SESSION_METADATA_STORE)
    private readonly metadataStore: SessionMetadataStore,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_AUTH_MANAGER)
    private readonly authManager: IAuthEnvProvider,
    @inject(SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER)
    private readonly sessionLifecycle: SessionLifecycleManager,
    @inject(SDK_TOKENS.SDK_CLI_DETECTOR)
    private readonly cliDetector: ClaudeCliDetector,
    @inject(SDK_TOKENS.SDK_STREAM_TRANSFORMER)
    private readonly streamTransformer: StreamTransformer,
    @inject(SDK_TOKENS.SDK_MODULE_LOADER)
    private readonly moduleLoader: SdkModuleLoader,
    @inject(SDK_TOKENS.SDK_MODEL_SERVICE)
    private readonly modelService: SdkModelService,
    @inject(PLATFORM_TOKENS.PLATFORM_INFO)
    private readonly platformInfo: IPlatformInfo,
    @inject(SDK_TOKENS.SDK_SESSION_FORK_SERVICE)
    private readonly forkService: SessionForkService,
    @inject(TOKENS.SENTRY_SERVICE)
    private readonly sentryService: SentryService,
    @inject(SDK_TOKENS.SDK_ADAPTER_EVENTS)
    private readonly events: SdkAdapterEvents,
    @inject(SDK_TOKENS.SDK_SESSION_ACTIVITY_REGISTRY)
    private readonly activityRegistry: SessionActivityRegistry,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspaceProvider: IWorkspaceProvider,
    /**
     * Fan-out fired ALONGSIDE `this.callbacks.emitSessionIdResolved(...)`,
     * never instead of it. The single-slot setter is part of the shared
     * `IAgentAdapter` port and stays exactly as it was; this registry lets the
     * memory / skill trigger services reconcile state that a residual
     * tabId-bearing path armed before the UUID existed (TASK_2026_296).
     */
    @inject(SDK_TOKENS.SDK_SESSION_ID_RESOLVED_CALLBACK_REGISTRY)
    private readonly sessionIdResolvedRegistry: SessionIdResolvedCallbackRegistry,
    /**
     * The single authority for session stats (TASK_2026_533). The adapter
     * owns its lifecycle: a fixed history prefix before a run launches, the
     * provisional → canonical id move, and release on deliberate end.
     */
    @inject(SDK_TOKENS.SDK_SESSION_STATS_OWNER)
    private readonly statsOwner: SessionStatsOwnerService,
    /** Reads a session's fixed history prefix and its last saved cost-state. */
    @inject(SDK_TOKENS.SDK_SESSION_HISTORY_READER)
    private readonly historyReader: Pick<
      SessionHistoryReaderService,
      'readSessionUsagePrefix' | 'readLastSavedCostState'
    >,
    /**
     * The session budget stage machine (TASK_2026_597 N7): fed every result
     * snapshot, told of every main-loop compaction, released on session end.
     */
    @inject(SDK_TOKENS.SDK_SESSION_BUDGET)
    private readonly sessionBudget: Pick<
      SessionBudgetService,
      | 'observe'
      | 'observeLive'
      | 'observeInTurn'
      | 'observeToolUses'
      | 'onBudgetStreamEnd'
      | 'recordCompaction'
      | 'release'
      | 'clearAll'
      | 'setBoundaryPublisher'
    >,
    /**
     * The env the last successful configure published (#1715). Read for the
     * not-ready error's provider id and the shared proxy URL on a refresh;
     * `null` means nothing is configured.
     */
    @inject(AUTH_PROVIDERS_TOKENS.SDK_ACTIVE_AUTH_ENV_VIEW)
    private readonly activeAuthView: Pick<ActiveAuthEnvView, 'active'>,
    @inject(SDK_TOKENS.SDK_COMPACTION_CONFIG_PROVIDER, { isOptional: true })
    private readonly compactionConfigProvider: {
      getConfig(): Pick<
        ReturnType<CompactionConfigProvider['getConfig']>,
        'enabled' | 'contextTokenThreshold' | 'envWindow'
      >;
    } | null = null,
    /** Carries subagent and overdue notices to the host UI (TASK_2026_2310). */
    @inject(SDK_TOKENS.SDK_AGENT_NOTICE_CALLBACK_REGISTRY, { isOptional: true })
    private readonly agentNoticeRegistry: AgentNoticeCallbackRegistry | null = null,
    /**
     * Resolves the owner an API-key run bills to, once per run, so its usage
     * reaches the lane spend ledger (issue #1583). Absent: no owner, no rows.
     * `ownerForCredential` is the fallback for a run with no named account
     * (issue #1727): the run's own captured key's owner, never the key itself.
     */
    @inject(AUTH_PROVIDERS_TOKENS.PROVIDER_OWNER_RESOLVER, { isOptional: true })
    private readonly ownerResolver: {
      ownerForSession(sessionId: string): Promise<QuotaOwnerRef>;
      ownerForCredential?(
        providerId: string,
        rawCredential: string,
      ): QuotaOwnerRef;
    } | null = null,
    @inject(TOKENS.WEBVIEW_MANAGER, { isOptional: true })
    budgetWebview: Pick<WebviewManager, 'broadcastMessage'> | null = null,
    /** Policies of limited children; a resumed child registers its own here. */
    @inject(SDK_TOKENS.SDK_UNATTENDED_SESSION_POLICY_REGISTRY, {
      isOptional: true,
    })
    private readonly unattendedPolicies?: UnattendedSessionPolicyRegistry,
    @inject(SDK_TOKENS.BOT_RUN_POLICY_PROVIDER, { isOptional: true })
    private readonly botRunPolicies?: BotRunPolicyProvider,
  ) {
    this.callbacks = new SdkAdapterCallbackRegistry();
    if (budgetWebview) {
      // A snapshot-only broadcast updates the budget without creating a
      // result, rewriting the turn footer or reporting activity.
      this.sessionBudget.setBoundaryPublisher((sessionStats, budget) =>
        budgetWebview.broadcastMessage(MESSAGE_TYPES.SESSION_STATS, {
          sessionId: sessionStats.sessionId,
          sessionStats,
          budget,
        }),
      );
    }
    this.statsOwner.setLiveSessionIdsProvider(() =>
      this.sessionLifecycle
        .getLiveSessionIds()
        .flatMap((id) => this.sessionKeys(id as SessionId)),
    );
    // An idle-evicted record never reaches `endSession`; its budget entry is
    // released here so it does not outlive the record.
    this.stopEvictionRelease = this.sessionLifecycle.onSessionEvicted((keys) =>
      this.releaseBudget(keys),
    );
    // A failed turn interrupt can retire the record before the stream's
    // finally block can resolve its SDK id. Never settle a replacement.
    this.stopBudgetCleanup = this.sessionLifecycle.onRecordRemoved((record) => {
      const keys = [record.tabId, record.realSessionId ?? record.tabId];
      this.settleBudgetTurn(this.exclusiveSessionKeys(keys, record));
      this.pendingUserLevels.delete(record.tabId);
    });
    this.workspaceProvider.onDidChangeWorkspaceFolders(() => {
      this.handleWorkspaceChanged();
    });
    this.events.onConfigChanged((event) => {
      if (this.workspaceAuthChanges > 0) {
        this.logger.info(
          '[SdkAgentAdapter] Config change during a workspace-scoped auth save — applied to that workspace only',
          { key: event?.key },
        );
        return;
      }
      // A provider key change re-initializes everything only when it belongs
      // to the active provider. Otherwise only the live sessions of workspaces
      // that use that provider end — another provider's key, or a save in a
      // different VS Code window, must not end every live chat.
      const changedProvider = event?.key
        ? authProviderIdOfSecretKey(event.key)
        : null;
      if (changedProvider !== null && !this.usesProvider(changedProvider)) {
        void this.queueAdapterPass(() =>
          this.markSessionsUsingProviderStale(changedProvider),
        ).catch((error: unknown) => {
          // degradation-audit: reported - log the scoped refresh failure
          this.logger.error(
            '[SdkAgentAdapter] Refresh after a provider key change failed',
            error instanceof Error ? error : new Error(String(error)),
          );
        });
        return;
      }
      void this.requestConfigReinit();
    });
    this.events.onAuthFileChanged(async (event) => {
      // Only recover when the adapter is unusable. A healthy adapter reads
      // refreshed OAuth tokens per-request through the translation proxy, so a
      // token refresh needs no reset — re-initializing here would loop.
      const health = this.runtimeState.getHealth();
      if (this.initialized && health.status !== 'error') {
        return;
      }
      this.logger.info(
        `[SdkAgentAdapter] Auth file changed for ${event.providerId} while adapter unhealthy — re-initializing...`,
      );
      await this.initialize();
    });
  }

  /**
   * True when `providerId` is the provider the active auth resolves to, or the
   * one the auth env is configured for now (they differ until a pending
   * reconfigure runs).
   */
  private usesProvider(providerId: string): boolean {
    if (
      this.lastConfiguredAuth &&
      keyOwnerMatches(providerId, this.lastConfiguredAuth.providerId)
    )
      return true;
    try {
      return keyOwnerMatches(
        providerId,
        this.authManager.resolveActiveAuth().providerId,
      );
    } catch {
      // degradation-audit: optional-capability - when the active auth cannot
      // be read, re-initializing is the safe answer, as before this gate.
      return true;
    }
  }

  /**
   * Refresh the live sessions of every workspace whose own auth resolves to
   * `providerId` (a workspace can use a provider other than the active one).
   * A session is grouped by the workspace its provider was resolved for, so a
   * child session running in a worktree goes with its parent workspace.
   * Their running queries hold the old key; a new session reads the new one.
   */
  private async markSessionsUsingProviderStale(
    providerId: string,
  ): Promise<void> {
    const roots = this.sessionLifecycle
      .getLiveWorkspaceRoots()
      .filter((root) => this.workspaceUsesProvider(root, providerId));
    if (roots.length === 0) {
      this.logger.info(
        '[SdkAgentAdapter] Key change for a provider no session uses — sessions kept',
        { providerId },
      );
      return;
    }
    this.logger.info('[SdkAgentAdapter] Key change for a workspace provider', {
      providerId,
      workspaces: roots.length,
    });
    for (const root of roots) {
      this.markSessionsStale(
        this.sessionLifecycle.getSessionIdsForWorkspace(root),
        'provider-key-change',
      );
    }
  }

  private workspaceUsesProvider(root: string, providerId: string): boolean {
    try {
      return keyOwnerMatches(
        providerId,
        this.authManager.resolveActiveAuthForPath(root).providerId,
      );
    } catch {
      // degradation-audit: optional-capability - an unreadable workspace auth
      // is treated as affected: ending its sessions is the pre-gate behaviour.
      return true;
    }
  }

  /**
   * Coalesced re-initialization after a config change, queued on the
   * same chain as {@link reset} so the two never interleave. Changes that
   * arrive while a pass is queued but not started join it (it starts after
   * them); a change during a running pass queues exactly one more.
   */
  private requestConfigReinit(): Promise<void> {
    if (this.configReinitQueued !== null) return this.configReinitQueued;
    const pass = this.queueAdapterPass(async () => {
      this.configReinitQueued = null;
      this.logger.info(
        '[SdkAgentAdapter] Config change detected, re-initializing...',
      );
      await this.refreshConfig();
    }).catch((error: unknown) => {
      // degradation-audit: reported - log the refresh failure in the config listener
      this.logger.error(
        '[SdkAgentAdapter] Re-initialization after config change failed',
        error instanceof Error ? error : new Error(String(error)),
      );
    });
    this.configReinitQueued = pass;
    return pass;
  }

  /**
   * Run `work` after every pass queued before it (resets, config
   * re-initializations, provider-scoped session ends). `work` never starts
   * synchronously, so a caller can record the returned pass first.
   */
  private queueAdapterPass(work: () => Promise<void>): Promise<void> {
    const previous = this.resetChain;
    const pass: Promise<void> = (async () => {
      // degradation-audit: reported - a failed pass must not wedge the chain
      // shut for the ones behind it; its own caller already received that
      // rejection.
      await (previous ?? Promise.resolve()).catch(() => undefined);
      await work();
    })();
    this.resetChain = pass;
    const release = (): void => {
      // Clear only when still the tail: a pass queued behind owns the slot.
      if (this.resetChain === pass) this.resetChain = null;
    };
    pass.then(release, release);
    return pass;
  }

  /**
   * Build the auth-required error thrown when an operation runs before the
   * adapter is usable. Surfaces the active provider and the last health
   * `errorMessage` so the UI can render an actionable re-auth banner.
   */
  private notInitializedError(): AuthRequiredError {
    let providerId: string | null = null;
    try {
      providerId = getActiveProviderId(this.activeAuthView.active() ?? {});
    } catch {
      providerId = null;
    }
    const recoveryHint = this.runtimeState.getHealth().errorMessage ?? null;
    return new AuthRequiredError(
      recoveryHint ??
        'Provider is not ready. Check authentication in Settings.',
      { providerId, recoveryHint },
    );
  }

  public async preloadSdk(): Promise<void> {
    return this.moduleLoader.preload();
  }

  /**
   * On workspace switch, re-resolve authentication if the active provider /
   * auth method changed so the next session uses the correct credentials.
   */
  private handleWorkspaceChanged(): void {
    if (!this.initialized) {
      this.retryInitializeForWorkspace();
      return;
    }

    // TASK_2026_315 (A1) — ZERO FOLDERS OPEN IS NOT A PROVIDER CHANGE.
    //
    // `resolveActiveAuth()` reads the workspace scope. With no folder open
    // there is no scope to read, so it falls through to the GLOBAL default
    // provider — a value nobody chose for this moment. That fallback differs
    // from the workspace-scoped provider that was active, which defeats the
    // equality early-return in `reconfigureAuthIfChanged`, runs a full
    // reconfigure, burns an OAuth token refresh, and binds a translation proxy
    // on 127.0.0.1 that no session can ever reach. What binds it is the
    // process-global `OAuthProxyStrategy` singleton, which is a DIFFERENT
    // registry from `ProviderProxyPool` — so the `disposeForScope(path)` that
    // `workspace:removeFolder` runs alongside this was never wired to reach it
    // under any key, and the socket outlives the workspace for the session.
    //
    // CHOSEN: freeze. Skip the reconfigure and leave `lastConfiguredAuth`
    // exactly where it is. That field records WHICH PROVIDER THE AUTH ENV IS
    // CURRENTLY CONFIGURED FOR, not which workspace is open — and freezing is
    // what keeps that invariant true, because closing a folder changes nothing
    // about the env. Consequences, deliberately:
    //   (a) Re-adding a folder fires this handler again with a real scope. Same
    //       provider → the equality early-return is CORRECT, the env already
    //       holds those credentials. Different provider → a reconfigure runs,
    //       identical to any other switch. Nothing is deferred or lost.
    //   (b) The `cliDetector` / `modelService` caches are deliberately NOT
    //       cleared here. They are keyed to the provider the env still holds,
    //       so on the way to zero folders they are still accurate; the re-add
    //       path clears them itself, below, whenever the provider actually
    //       changes.
    //   (c) Same rule in shape as the sibling subscriber in the Electron host's
    //       `wire-runtime.ts` (`const active = ...; if (active) { ... }`):
    //       workspace-derived work is skipped when there is no workspace. It
    //       asks for a ROOT because it needs a path to boot services for; this
    //       asks for a COUNT because it only needs "is there any scope at all".
    //
    // REJECTED: tear the previous auth down (`clearAuthentication()` plus
    // `lastConfiguredAuth = null`). It buys nothing and costs three things.
    // It makes `lastConfiguredAuth` lie in the other direction — null while the
    // env still holds live credentials — so re-adding the SAME folder would
    // force a pointless reconfigure and the very OAuth refresh this guard
    // exists to avoid, merely deferred. It leaves the adapter unauthenticated
    // while sessions started under the closed folder are still resumable, which
    // is exactly the unhealthy state the `onAuthFileChanged` recovery above
    // exists to climb out of. And it would be a HALF teardown: the leaked
    // socket belongs to the `OAuthProxyStrategy` singleton behind the
    // `IAuthEnvProvider` port, which exposes no proxy-teardown call and must
    // not grow one for this lib's benefit (hexagonal — `agent-sdk` gets ports
    // only). The fix is to never start one here, not to chase it afterwards.
    if (this.workspaceProvider.getWorkspaceFolders().length === 0) {
      this.logger.debug(
        '[SdkAgentAdapter] Workspace change with no folders open — keeping the current auth configuration',
      );
      return;
    }

    this.reconfigureAuthIfChanged().catch((err) => {
      this.logger.warn(
        '[SdkAgentAdapter] Auth reconfigure after workspace change failed',
        err instanceof Error ? err : new Error(String(err)),
      );
    });
  }

  /**
   * A set-up that failed for the previous workspace (for example an API-key
   * route with no key stored) leaves the adapter not initialized. Without this
   * retry a switch to a workspace whose route is usable kept every chat start
   * failing with `AuthRequiredError` until a restart.
   *
   * The zero-folders rule above holds here too: with no folder open the
   * resolver falls through to the global default, so nothing is attempted.
   * The retry runs through `queueAdapterPass`, behind any reset or config
   * re-initialization. A pass already in flight captured the PREVIOUS
   * workspace's auth route, so the retry never joins it: it drains it first,
   * then acts for the route that is current now. If that pass succeeded, the
   * route change is reconciled through `reconfigureAuthIfChanged()` like any
   * initialized switch; otherwise exactly one fresh pass runs. The folder
   * count is checked again right before that, because the last folder can
   * close while the retry waits in the queue. A failed retry leaves the
   * adapter not initialized with the health error the failed pass recorded,
   * which `notInitializedError()` surfaces.
   */
  private retryInitializeForWorkspace(): void {
    if (this.workspaceProvider.getWorkspaceFolders().length === 0) {
      return;
    }
    void this.queueAdapterPass(async () => {
      // Each awaited pass is one that something else started; this drains
      // them, it never starts one. It ends once no pass is in flight.
      while (this.initInFlight !== null) {
        // degradation-audit: reported - the drained pass belongs to its own
        // caller, which receives its result or rejection; this retry only
        // waits for it to settle.
        await this.initInFlight.catch(() => false);
      }
      if (this.workspaceProvider.getWorkspaceFolders().length === 0) {
        this.logger.debug(
          '[SdkAgentAdapter] Last folder closed before the set-up retry ran — keeping the current auth configuration',
        );
        return;
      }
      if (this.initialized) {
        await this.reconfigureAuthIfChanged();
        return;
      }
      this.logger.info(
        '[SdkAgentAdapter] Workspace changed while not initialized — retrying set-up for the new workspace',
      );
      const ok = await this.initialize();
      if (!ok) {
        this.logger.warn(
          '[SdkAgentAdapter] Set-up retry after workspace change did not initialize the adapter',
        );
      }
    }).catch((error: unknown) => {
      this.logger.warn(
        '[SdkAgentAdapter] Set-up retry after workspace change failed',
        error instanceof Error ? error : new Error(String(error)),
      );
    });
  }

  private async reconfigureAuthIfChanged(): Promise<void> {
    // The probe-based read: a startup that found a configured `authMethod`
    // never ran the credential default, so the synchronous reader can still
    // hold `'apiKey'` for a workspace without one.
    const active = await this.authManager.resolveActiveAuthWithDefault();
    if (
      this.lastConfiguredAuth &&
      this.lastConfiguredAuth.authMethod === active.authMethod &&
      this.lastConfiguredAuth.providerId === active.providerId
    ) {
      return;
    }
    this.logger.info(
      `[SdkAgentAdapter] Active auth changed on workspace switch → ${active.authMethod}/${active.providerId}, reconfiguring`,
    );
    // CLI detection is provider-specific and cached under nothing, so it is
    // dropped wholesale.
    //
    // The model service is NOT. Its catalogs are keyed per auth identity
    // (`authMethod` + `providerId` + the AuthEnv keys that change the answer),
    // which is a strictly stronger guarantee than clearing: the new provider
    // cannot read the old one's list because it cannot reach that key. Calling
    // the blanket `clearCache()` here bought nothing and cost a full
    // multi-second SDK-bridge spawn on every switch BACK to a provider whose
    // catalog was still cached — alternating A/B/A paid three spawns for two
    // providers (judge round 1, TASK_2026_353). `invalidateForAuthChange()`
    // drops only the genuinely auth-scoped part, the unkeyed `/v1/models`
    // response.
    this.cliDetector.clearCache();
    this.modelService.invalidateForAuthChange();
    const result = await this.authManager.configureAuthentication(
      active.authMethod,
    );
    if (result.configured) {
      this.lastConfiguredAuth = {
        authMethod: active.authMethod,
        providerId: active.providerId,
      };
    }
  }

  async initialize(context?: AuthOperationContext): Promise<boolean> {
    if (this.initInFlight !== null) {
      this.logger.debug(
        '[SdkAgentAdapter] initialize already in progress, awaiting existing call',
      );
      return this.initInFlight;
    }

    const pass = (this.initInFlight = this.doInitialize(context));
    try {
      return await pass;
    } finally {
      // Clear only OUR pass. See the field's note: without this the "a pass
      // only clears itself" invariant is a property of microtask ordering
      // rather than of this method.
      if (this.initInFlight === pass) {
        this.initInFlight = null;
      }
    }
  }

  /**
   * The real initialization pass, guarded by the in-flight mutex above.
   *
   * The guard de-duplicates CONCURRENT callers only; it never memoizes a
   * result, so every sequential call runs a real pass. `reset()` additionally
   * drains any in-flight pass before refreshing, so it can never be answered by
   * the guard.
   */
  private async doInitialize(context?: AuthOperationContext): Promise<boolean> {
    let authResult:
      | Awaited<ReturnType<IAuthEnvProvider['configureAuthentication']>>
      | undefined;
    try {
      this.logger.info('[SdkAgentAdapter] Initializing SDK adapter...');

      // No argument: the auth manager resolves the active auth with its
      // credential-aware default (a missing `authMethod` uses the connected
      // Claude CLI login when no API key exists). `resolveActiveAuth()` then
      // reports that same resolved method.
      authResult =
        context === undefined
          ? await this.authManager.configureAuthentication()
          : await this.authManager.configureAuthentication(undefined, context);
      const active = this.authManager.resolveActiveAuth();
      this.lastConfiguredAuth = {
        authMethod: active.authMethod,
        providerId: active.providerId,
      };

      // Explicit-auth one-shots share CLI discovery even if main-chat auth fails.
      this.logger.info(
        '[SdkAgentAdapter] Detecting Claude CLI installation...',
      );
      const configuredPath = this.config.get<string>('claudeCliPath');
      if (configuredPath) {
        this.cliDetector.configure({ configuredPath });
      }

      this.cliInstallation = await this.cliDetector.findExecutable();

      if (this.cliInstallation) {
        this.runtimeState.setCliJsPath(
          this.cliInstallation.cliJsPath ?? null,
          this.cliInstallation.version,
        );
        this.logger.info('[SdkAgentAdapter] Claude CLI found', {
          path: this.cliInstallation.path,
          source: this.cliInstallation.source,
          cliJsPath: this.cliInstallation.cliJsPath,
          useDirectExecution: this.cliInstallation.useDirectExecution,
        });
      } else {
        const bundledCliPath = path.join(
          this.platformInfo.extensionPath,
          'cli.js',
        );
        if (existsSync(bundledCliPath)) {
          this.runtimeState.setCliJsPath(bundledCliPath);
          this.logger.info(
            '[SdkAgentAdapter] Claude CLI not found - using bundled cli.js fallback',
            { bundledCliPath },
          );
        } else {
          this.runtimeState.setCliJsPath(null);
          this.logger.error(
            '[SdkAgentAdapter] Bundled cli.js not found at expected path',
            new Error(`cli.js missing at ${bundledCliPath}`),
          );
        }
      }

      if (!authResult.configured) {
        // A config refresh no longer disposes the adapter first, so clear
        // the flag here: no session may start under unconfigured auth.
        this.initialized = false;
        this.runtimeState.setHealth({
          status: 'error' as ProviderStatus,
          lastCheck: Date.now(),
          errorMessage: authResult.errorMessage,
        });
        this.events.emitInitialized({
          success: false,
          timestamp: Date.now(),
        });
        return false;
      }

      this.initialized = true;
      this.runtimeState.setHealth({
        status: 'available' as ProviderStatus,
        lastCheck: Date.now(),
        responseTime: 0,
        uptime: Date.now(),
      });

      try {
        const savedModel = this.config.get<string>('model.selected');
        if (!savedModel) {
          const defaultModel = await this.getDefaultModel();
          await this.config.set('model.selected', defaultModel);
          this.logger.info('[SdkAgentAdapter] Set default model from SDK', {
            model: defaultModel,
          });
        } else if (
          !savedModel.startsWith('claude-') &&
          savedModel !== 'default'
        ) {
          const resolved = this.modelService.resolveModelId(savedModel);
          if (resolved !== savedModel) {
            await this.config.set('model.selected', resolved);
            this.logger.info(
              '[SdkAgentAdapter] Migrated legacy model name in config',
              { from: savedModel, to: resolved },
            );
          }
        }
      } catch (modelError) {
        this.sentryService.captureException(
          modelError instanceof Error
            ? modelError
            : new Error(String(modelError)),
          { errorSource: 'SdkAgentAdapter.initialize' },
        );
        this.logger.warn(
          '[SdkAgentAdapter] Failed to set default model',
          modelError instanceof Error
            ? modelError
            : new Error(String(modelError)),
        );
      }

      this.logger.info('[SdkAgentAdapter] Initialized successfully');
      this.events.emitInitialized({ success: true, timestamp: Date.now() });
      return true;
    } catch (error) {
      const errorObj =
        error instanceof Error ? error : new Error(String(error));
      this.sentryService.captureException(errorObj, {
        errorSource: 'SdkAgentAdapter.initialize',
      });
      this.logger.error('[SdkAgentAdapter] Initialization failed', errorObj);
      this.runtimeState.setHealth({
        status: 'error' as ProviderStatus,
        lastCheck: Date.now(),
        errorMessage:
          authResult?.configured === false
            ? authResult.errorMessage
            : errorObj.message,
      });
      this.events.emitInitialized({ success: false, timestamp: Date.now() });
      return false;
    }
  }

  dispose(cause: SessionEndCause = 'host-shutdown'): Promise<void> {
    this.logger.info('[SdkAgentAdapter] Disposing adapter...');
    this.sharedProxyRefresh = null;
    this.events.emitDisposed({ timestamp: Date.now() });
    this.flushAllPendingUserActivity();
    this.phaseBySession.clear();
    this.pendingUserLevels.clear();
    // The leases stay until the queries have stopped (disposal settled or
    // failed), so a tool call during teardown still runs under its policy.
    const disposeLeases = [...this.restoredLeases.values()];
    const endedIds = this.sessionLifecycle
      .getLiveSessionIds()
      .flatMap((id) => this.sessionKeys(id as SessionId));
    for (const id of endedIds) this.statsOwner.requestFinalization(id);
    const sessionDisposal = this.sessionLifecycle
      .disposeAllSessions(cause)
      .catch((err) => {
        this.logger.warn(
          '[SdkAgentAdapter] Error during session disposal',
          err instanceof Error ? err : new Error(String(err)),
        );
      })
      .finally(() => {
        this.releaseLeases(disposeLeases);
        this.sessionLifecycle.dispose();
      });
    this.authManager.clearAuthentication();
    this.modelService.clearCache();
    // Backend disposal ends every session; nothing may outlive it.
    this.statsOwner.clearAll();
    this.stopEvictionRelease();
    this.stopBudgetCleanup();
    this.sessionBudget.setBoundaryPublisher(undefined);
    this.pendingBudgetCompactions.clear();
    this.sessionBudget.clearAll();
    this.initialized = false;
    this.runtimeState.reset();
    this.logger.info('[SdkAgentAdapter] Disposed successfully');
    return sessionDisposal;
  }

  clearModelCache(): void {
    this.modelService.clearCache();
  }

  async verifyInstallation(): Promise<boolean> {
    return true;
  }

  getHealth(): ProviderHealth {
    return this.runtimeState.getHealth();
  }

  getCliJsPath(): string | null {
    return this.runtimeState.getCliJsPath();
  }

  async getSupportedModels(): Promise<ModelInfo[]> {
    return this.modelService.getSupportedModels();
  }

  /**
   * Models available under the host's ambient Claude login, regardless of which
   * provider is currently active. Used by `nativeAuth` providers whose agents
   * always spawn against that login.
   */
  async getNativeClaudeModels(): Promise<ModelInfo[]> {
    return this.modelService.getNativeClaudeModels();
  }

  /**
   * {@link getSupportedModels} from a live fetch only, never a catalog
   * restored from the cross-boot store. For the provider model-list chain,
   * which saves what it is given as live.
   */
  async getLiveSupportedModels(): Promise<ModelInfo[]> {
    return this.modelService.getLiveSupportedModels();
  }

  /** {@link getNativeClaudeModels} from a live fetch only (see above). */
  async getLiveNativeClaudeModels(): Promise<ModelInfo[]> {
    return this.modelService.getLiveNativeClaudeModels();
  }

  async getDefaultModel(): Promise<string> {
    return this.modelService.getDefaultModel();
  }

  async getApiModels(): Promise<ModelInfo[]> {
    return this.modelService.getApiModelsNormalized();
  }

  /**
   * /v1/models for the active API key, with the failure reason kept, for the
   * provider model-list chain (see `SdkModelService.getLiveApiModels`).
   */
  async getLiveApiModels(): Promise<ApiModelsRead<ModelInfo>> {
    return this.modelService.getLiveApiModels();
  }

  /**
   * Refresh detection and auth for new queries. Each reset gets its own
   * serialized initialization pass, including when another pass is in flight.
   */
  async reset(): Promise<void> {
    await this.queueAdapterPass(() => this.refreshConfig());
  }

  private async refreshConfig(): Promise<void> {
    this.markSessionsStale(
      this.sessionLifecycle.getLiveSessionIds(),
      'config-reinit',
    );
    this.modelService.clearCache();
    this.cliInstallation = null;
    await this.refreshInitialization();
  }

  private async initializeFresh(): Promise<void> {
    // An in-flight pass may have read the previous configuration.
    const running = this.initInFlight;
    if (running !== null) {
      // degradation-audit: optional-capability - a fresh initialization follows either outcome
      await running.catch(() => false);
    }
    this.cliDetector.clearCache();
    await this.initialize();
  }

  private async refreshInitialization(): Promise<void> {
    if (this.sharedProxyRefresh) return;
    // AuthManager can stop the legacy translation proxy when configuring a
    // strategy. Isolated workspace profiles use separate pooled endpoints.
    const sharedUrl = this.activeAuthView.active()?.ANTHROPIC_BASE_URL;
    const hasLocalProxy =
      sharedUrl &&
      /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?=[:/]|$)/i.test(
        sharedUrl,
      );
    const owners = hasLocalProxy
      ? this.sessionLifecycle
          .getLiveSessionIds()
          .map((id) => this.sessionLifecycle.find(id))
          .filter(
            (record): record is SessionRecord =>
              record !== undefined &&
              record.accountingAuthEnv?.ANTHROPIC_BASE_URL === sharedUrl,
          )
      : [];
    if (owners.length === 0) {
      await this.initializeFresh();
      return;
    }

    // A stale owner must retire before the proxy restarts. An owner the
    // change did not mark (another workspace) only needs a quiet root: the
    // restart must not cut its running turn, but it need not close.
    const gone = new Set<SessionRecord>();
    const removals = new Map<SessionRecord, () => void>();
    const removed = new Map(
      owners.map((record) => [
        record,
        new Promise<void>((resolve) => removals.set(record, resolve)),
      ]),
    );
    const unsubscribe = this.sessionLifecycle.onRecordRemoved((record) => {
      gone.add(record);
      removals.get(record)?.();
    });
    const settleOwner = async (record: SessionRecord): Promise<void> => {
      const removal = removed.get(record) ?? Promise.resolve();
      while (!gone.has(record) && !record.staleConfig) {
        if (
          record.ending ||
          record.retired ||
          record.abortController.signal.aborted
        )
          break;
        if (!isRootBusy(record)) return;
        await Promise.race([removal, whenRootQuiet(record, record.token)]);
      }
      await removal;
    };
    const ownersSettled = async (): Promise<void> => {
      try {
        do {
          await Promise.all(owners.map(settleOwner));
        } while (
          owners.some(
            (record) =>
              !gone.has(record) && !record.staleConfig && isRootBusy(record),
          )
        );
      } finally {
        unsubscribe();
      }
    };
    for (const record of owners) {
      this.logger.info('[SessionLifecycle] Automatic action', {
        origin: 'shared-proxy-refresh',
        sessionId: record.tabId,
        outcome: 'queued-for-quiet',
      });
    }
    const refresh = ownersSettled()
      .then(() =>
        this.queueAdapterPass(async () => {
          if (this.sharedProxyRefresh === refresh) await this.initializeFresh();
        }),
      )
      .catch((error: unknown) => {
        // degradation-audit: reported - report deferred shared auth refresh failure
        this.logger.error(
          '[SdkAgentAdapter] Deferred auth refresh failed',
          error instanceof Error ? error : new Error(String(error)),
        );
      })
      .finally(() => {
        if (this.sharedProxyRefresh === refresh) this.sharedProxyRefresh = null;
      });
    this.sharedProxyRefresh = refresh;
  }

  private assertSharedAuthReady(
    profile?: ProviderProfile,
    selection?: ProviderAccountSelection,
  ): void {
    if (profile?.providerId) assertNotProviderSession(profile.providerId);
    if (this.sharedProxyRefresh && !profile && selection?.kind !== 'named') {
      throw new SdkError(
        'Shared authentication is refreshing. Retry after sessions using the previous connection finish.',
      );
    }
  }

  /**
   * Apply an auth change saved for one workspace. Only that workspace's
   * queries retire at a turn boundary.
   *
   * `write` performs the settings and secret writes. It runs inside the
   * window in which the `configChanged` handler stands down, so a secret
   * change it fires cannot tear down every other workspace's sessions.
   */
  async applyWorkspaceAuthChange(
    workspacePath: string,
    write: () => Promise<void>,
  ): Promise<void> {
    this.workspaceAuthChanges += 1;
    try {
      await write();
      this.markSessionsStale(
        this.sessionLifecycle.getSessionIdsForWorkspace(workspacePath),
        'workspace-auth-change',
      );
      this.modelService.invalidateForAuthChange();
      await this.queueAdapterPass(() => this.refreshInitialization());
    } finally {
      this.workspaceAuthChanges -= 1;
    }
  }

  private markSessionsStale(ids: readonly string[], origin: string): void {
    for (const id of ids) {
      const record = this.sessionLifecycle.find(id);
      if (!record || record.staleConfig || record.ending) continue;
      record.staleConfig = true;
      void this.retireStaleConfig(record, id as SessionId, origin).catch(
        (error: unknown) => {
          // degradation-audit: reported - log retirement failure without rejecting the config refresh
          this.logger.warn('[SessionLifecycle] Automatic retirement failed', {
            origin,
            sessionId: id,
            errorName: error instanceof Error ? error.name : 'Unknown',
            errorMessage:
              error instanceof Error ? error.message : String(error),
          });
        },
      );
    }
  }

  private async retireStaleConfig(
    record: SessionRecord,
    sessionId: SessionId,
    origin: string,
  ): Promise<void> {
    const { token } = record;
    if (isRootBusy(record)) {
      this.logger.info('[SessionLifecycle] Automatic action', {
        origin,
        sessionId,
        outcome: 'queued-for-quiet',
      });
    }
    // Waits without a deadline on purpose: a forced retirement would interrupt
    // a running tool call.
    do {
      await whenRootQuiet(record, token);
      if (
        this.sessionLifecycle.getSessionToken(sessionId) !== token ||
        record.retired ||
        record.ending ||
        record.abortController.signal.aborted
      ) {
        this.logger.info('[SessionLifecycle] Automatic action', {
          origin,
          sessionId,
          outcome: 'superseded',
        });
        return;
      }
    } while (isRootBusy(record));
    const retired = await this.endSessionIfTokenMatches(
      sessionId,
      token,
      'config-reinit',
    );
    if (!retired) {
      // Let the next config change mark this record again.
      record.staleConfig = false;
    }
    this.logger.info('[SessionLifecycle] Automatic action', {
      origin,
      sessionId,
      outcome: retired ? 'retired' : 'not-retired',
    });
  }

  private assertBotClaudeSdkRuntime(input: {
    readonly runtime?: string;
    readonly providerProfile?: ProviderProfile;
    readonly storedMetadata?: SessionMetadata | null;
    readonly workspaceId?: string;
    readonly projectPath?: string;
  }): void {
    if (input.runtime !== undefined && input.runtime !== 'claude-sdk') {
      throw new BotRuntimeUnsupportedError(
        `Bot session runtime '${input.runtime}' is unsupported; only 'claude-sdk' is supported.`,
      );
    }
    if (
      input.providerProfile?.providerId &&
      providerRuntimeFor(input.providerProfile.providerId) !== 'claude-sdk'
    ) {
      throw new BotRuntimeUnsupportedError(
        `Bot session provider '${input.providerProfile.providerId}' uses runtime '${providerRuntimeFor(input.providerProfile.providerId)}'; only 'claude-sdk' is supported.`,
      );
    }
    const nativeExecution = input.storedMetadata
      ? nativeExecutionOf(input.storedMetadata)
      : undefined;
    if (nativeExecution) {
      throw new BotRuntimeUnsupportedError(
        `Bot session stored runtime '${nativeExecution.runtime}' is unsupported; only 'claude-sdk' is supported.`,
      );
    }
    // The same workspace as the query, or the check and the run can disagree.
    const authWorkspace = authWorkspaceOf({
      workspaceId:
        blankToUndefined(input.workspaceId) ??
        blankToUndefined(input.storedMetadata?.workspaceId),
      projectPath: input.projectPath,
    });
    if (!input.providerProfile && authWorkspace) {
      const activeAuth =
        this.authManager.resolveActiveAuthForPath(authWorkspace);
      const activeProviderId = blankToUndefined(activeAuth?.providerId);
      if (
        activeProviderId &&
        providerRuntimeFor(activeProviderId) !== 'claude-sdk'
      ) {
        throw new BotRuntimeUnsupportedError(
          `Bot session active provider '${activeProviderId}' uses runtime '${providerRuntimeFor(activeProviderId)}'; only 'claude-sdk' is supported.`,
        );
      }
    }
  }

  private admitBotSession(input: {
    readonly configBotId?: string;
    readonly hasExplicitBotId: boolean;
    readonly storedMetadata?: SessionMetadata | null;
    readonly runtime?: string;
    readonly providerProfile?: ProviderProfile;
    readonly workspaceId?: string;
    readonly projectPath?: string;
    readonly routingId?: string;
    readonly sessionId?: string;
  }): {
    readonly isBot: boolean;
    readonly botId?: string;
    readonly policyInitialLevel?: 'ask' | 'yolo';
  } {
    if (input.hasExplicitBotId && !input.configBotId) {
      throw new BotPolicyUnavailableError('Invalid botId in sessionConfig');
    }
    const storedBotId = sessionBotId(input.storedMetadata);
    if (input.configBotId && storedBotId && input.configBotId !== storedBotId) {
      throw new BotPolicyUnavailableError(
        'Session botId disagrees with stored botId marker',
      );
    }
    const resolvedBotId = input.configBotId ?? storedBotId;
    if (resolvedBotId) {
      this.assertBotClaudeSdkRuntime(input);
    }

    if (!this.botRunPolicies) {
      if (resolvedBotId) {
        throw new BotPolicyUnavailableError(
          'Bot run policy provider is unavailable for bot session',
        );
      }
      return { isBot: false };
    }

    let lookup: BotRunPolicyLookup;
    try {
      lookup = this.botRunPolicies.lookup({
        routingId: input.routingId,
        sessionId: input.sessionId,
      });
    } catch (error: unknown) {
      lookup = {
        kind: 'unavailable',
        reason: error instanceof Error ? error.message : String(error),
      };
    }
    if (
      !lookup ||
      typeof lookup !== 'object' ||
      typeof lookup.kind !== 'string'
    ) {
      lookup = {
        kind: 'unavailable',
        reason: 'Bot run policy provider returned an invalid lookup result',
      };
    }

    switch (lookup.kind) {
      case 'active': {
        this.assertBotClaudeSdkRuntime(input);
        if (resolvedBotId && lookup.botId !== resolvedBotId) {
          throw new BotPolicyUnavailableError(
            'Active bot run policy botId does not match session botId',
          );
        }
        return {
          isBot: true,
          botId: lookup.botId,
          policyInitialLevel: botPolicyInitialLevel(lookup.policy),
        };
      }
      case 'refused': {
        throw new BotPolicyUnavailableError(
          lookup.reason?.trim()
            ? `Bot run policy refused: ${lookup.reason}`
            : 'Bot run policy refused',
        );
      }
      case 'none': {
        if (resolvedBotId) {
          throw new BotPolicyUnavailableError(
            'Bot run policy is missing for bot session',
          );
        }
        return { isBot: false };
      }
      case 'unavailable': {
        if (resolvedBotId) {
          throw new BotPolicyUnavailableError(
            lookup.reason?.trim()
              ? `Bot run policy unavailable: ${lookup.reason}`
              : 'Bot run policy store is unavailable',
          );
        }
        this.logger.warn(
          '[SdkAgentAdapter] Bot run policy store unavailable; continuing ordinary session',
          { reason: lookup.reason },
        );
        return { isBot: false };
      }
      default: {
        if (resolvedBotId) {
          throw new BotPolicyUnavailableError(
            'Bot run policy lookup returned an unknown status',
          );
        }
        this.logger.warn(
          '[SdkAgentAdapter] Unknown bot run policy lookup status; continuing ordinary session',
        );
        return { isBot: false };
      }
    }
  }

  async startChatSession(
    config: AISessionConfig & {
      runtime?: 'claude-sdk' | 'codex-app-server' | 'provider-session';
      phase?: PhaseDispatchV1;
      skills?: readonly PhaseSkillV1[];
      accountSelection?: ProviderAccountSelection;
      tabId: string;
      name?: string;
      prompt?: string;
      /** See `AgentSessionStartConfig.clientMessageId`. */
      clientMessageId?: string;
      files?: string[];
      images?: { data: string; mediaType: string }[];
      mcpServerRunning?: boolean;
      enhancedPromptsContent?: string;
      permissionLevel?: PermissionLevel;
      includePartialMessages?: boolean;
      mcpServersOverride?: Record<string, McpHttpServerOverride>;
      providerProfile?: ProviderProfile;
      /** See `ExecuteQueryConfig.admissionDeadline` (named admission only). */
      admissionDeadline?: number;
      /** See `ExecuteQueryConfig.continuationRedelivery`. */
      continuationRedelivery?: boolean;
    },
  ): Promise<
    AsyncIterable<FlatStreamEventUnion> & {
      readonly toolProfileApplied?: true;
      readonly createdSessionToken?: string;
    }
  > {
    if (!this.initialized) {
      throw this.notInitializedError();
    }
    if (
      config.pluginConfigAncestorRoots !== undefined &&
      !isSessionPluginConfigAncestorRoots(config.pluginConfigAncestorRoots)
    ) {
      throw new SdkError(
        'Cannot start session with malformed plugin configuration lineage',
      );
    }

    const {
      tabId,
      mcpServerRunning = true,
      enhancedPromptsContent,
      permissionLevel,
      includePartialMessages,
      mcpServersOverride,
      providerProfile,
    } = config;
    const trackingId = tabId as SessionId;
    const configBotId = blankToUndefined(config.botId);
    const botAdmission = this.admitBotSession({
      configBotId,
      hasExplicitBotId: config.botId !== undefined,
      runtime: config.runtime,
      providerProfile,
      workspaceId: config.workspaceId,
      projectPath: config.projectPath,
      routingId: tabId,
      sessionId: tabId,
    });
    const effectiveBotId = botAdmission.botId ?? configBotId;
    this.assertSharedAuthReady(providerProfile, config.accountSelection);
    const currentCliJsPath = this.runtimeState.getCliJsPath();
    const effectiveCliJsPath = providerProfile?.cliJsPath ?? currentCliJsPath;
    const effectiveAuthEnv = providerProfile?.authEnv;
    // Metadata/registry naming and the SDK title are deliberately separate:
    // providing Options.title disables the SDK's automatic title generation.
    const callerSuppliedSessionName = config.sessionName?.trim()
      ? config.sessionName
      : config.name?.trim()
        ? config.name
        : undefined;
    const callerSuppliedSessionTitle = config.sessionTitle?.trim()
      ? config.sessionTitle
      : config.name?.trim()
        ? config.name
        : undefined;
    const resolvedSessionName =
      callerSuppliedSessionName ?? `Session ${new Date().toLocaleDateString()}`;
    const {
      sessionTitle: _ignoredSessionTitle,
      checkBeforeDispatch,
      ...configWithoutSessionTitle
    } = config;
    const sessionConfigWithProfileModel: typeof config = {
      ...configWithoutSessionTitle,
      ...(effectiveBotId ? { botId: effectiveBotId } : {}),
      ...(providerProfile ? { model: providerProfile.model } : {}),
      ...(providerProfile?.reasoningEffort
        ? { effort: providerProfile.reasoningEffort }
        : {}),
      sessionName: resolvedSessionName,
      ...(callerSuppliedSessionTitle
        ? { sessionTitle: callerSuppliedSessionTitle }
        : {}),
    };

    this.logger.info(
      `[SdkAgentAdapter] Starting NEW chat session for tab: ${tabId}`,
      { mcpServerRunning, providerId: providerProfile?.providerId },
    );

    // A new ordinary start has no child limit record: a lease an earlier
    // restored child left on this tab must not reach it. A policy the spawner
    // registered for a child it starts here has no lease and stays.
    const staleLease = this.restoredLeases.get(tabId);
    if (staleLease) this.releaseLease(staleLease);

    const {
      sdkQuery,
      initialModel,
      activityWatchdog,
      onMessage,
      onStreamEnd,
      beforeLiveStatsDispose,
      sessionToken,
      usageCostSource,
      accountingAuthEnv,
      capacityRoute,
      toolProfileApplied,
    } = await this.sessionLifecycle.executeQuery({
      ...(checkBeforeDispatch && { checkBeforeDispatch }),
      phase: config.phase,
      skills: config.skills,
      sessionId: trackingId,
      sessionConfig: sessionConfigWithProfileModel,
      initialPrompt: config.prompt
        ? {
            content: config.prompt,
            files: config.files,
            images: config.images as
              { data: string; mediaType: string }[] | undefined,
            ...(config.clientMessageId
              ? { clientMessageId: config.clientMessageId }
              : {}),
          }
        : undefined,
      continuationRedelivery: config.continuationRedelivery === true,
      onCompactionStart: this.callbacks.getCompactionStart(),
      onWorktreeCreated: this.callbacks.getWorktreeCreated(),
      onWorktreeRemoved: this.callbacks.getWorktreeRemoved(),
      mcpServerRunning,
      enhancedPromptsContent,
      permissionLevel,
      pathToClaudeCodeExecutable: effectiveCliJsPath || undefined,
      includePartialMessages,
      mcpServersOverride,
      authEnvOverride: effectiveAuthEnv,
      admissionDeadline: config.admissionDeadline,
    });
    if (config.phase) this.phaseBySession.set(tabId, config.phase);
    // A brand-new session has a known-empty history and nothing saved to
    // restore. It is keyed by the tab id until the SDK reports the canonical
    // id (see createSessionIdCallback).
    const statsLease = this.statsOwner.startNew(trackingId as string);
    const usageProviderId =
      providerProfile?.providerId ?? capacityRoute?.providerId ?? undefined;
    const runBilling = await this.runBillingMetadata(
      trackingId as string,
      accountingAuthEnv,
      usageProviderId,
    );
    this.statsOwner.beginRun(
      trackingId as string,
      statsLease.generation,
      sessionToken,
      null,
      {
        phaseKind: config.phase?.kind,
        executorType: 'session',
        providerId: usageProviderId,
        ...runBilling,
      },
    );

    const resolvedProjectPath = config?.projectPath || os.homedir();
    // The workspace a session is LISTED under can differ from the directory
    // it RUNS in: an agent child session runs in a worktree of its parent's
    // workspace (TASK_2026_584). Callers that omit `workspaceId` get today's
    // record, where both are the project path.
    const sessionIdCallback = this.createSessionIdCallback(
      blankToUndefined(config.workspaceId) ?? resolvedProjectPath,
      resolvedProjectPath,
      resolvedSessionName,
      sessionToken,
      statsLease.generation,
      config?.tabId,
      usageProviderId,
      config.pluginConfigAncestorRoots,
      config.phase,
      config.questionCards,
      effectiveBotId,
    );

    if (config.prompt) {
      this.recordPendingUserActivity(trackingId, resolvedProjectPath);
    }

    return Object.assign(
      this.streamTransformer.transform({
        sdkQuery,
        sessionId: trackingId,
        initialModel,
        runToken: sessionToken,
        usageCostSource,
        accountingAuthEnv,
        capacityRoute,
        statsGeneration: statsLease.generation,
        onSessionIdResolved: sessionIdCallback,
        onResultStats: this.wrapResultStatsForActivity(
          trackingId,
          sessionToken,
          this.callbacks.getResultStats(),
        ),
        onLiveStats: this.wrapLiveStatsForBudget(this.callbacks.getLiveStats()),
        onTurnEnd: this.releaseTurnOnResult(trackingId, sessionToken),
        turnIdentity: {
          takeAtResult: (result) =>
            this.sessionLifecycle.takeResultClientMessageId(trackingId, result),
          wasLastResultInterruptedLate: () =>
            this.sessionLifecycle.wasLastResultInterruptedLate(trackingId),
          takeInterruptRetirement: () =>
            this.sessionLifecycle.takeInterruptRetirement(trackingId),
          takeDisplacedRetirement: () =>
            this.sessionLifecycle.takeDisplacedRetirement(trackingId),
          subscribeRetirement: (wake) =>
            this.sessionLifecycle.subscribeRetirement(trackingId, wake),
        },
        ...this.budgetStreamCallbacks(trackingId, sessionToken),
        tabId: config?.tabId,
        activityWatchdog,
        ...this.rememberStreamTap(
          sdkQuery,
          trackingId,
          {
            onMessage,
            onStreamEnd,
            beforeLiveStatsDispose,
          },
          capacityRoute?.kind === 'native',
        ),
      }),
      toolProfileApplied ? { toolProfileApplied: true as const } : {},
      botAdmission.isBot ? { createdSessionToken: sessionToken } : {},
    );
  }

  endSession(sessionId: SessionId, cause: SessionEndCause = 'unknown'): void {
    this.flushPendingUserActivityFor(sessionId);
    const budgetKeys = this.sessionKeys(sessionId);
    // Captured now, released once the query has stopped: a start that races
    // this end holds a newer lease, which the release then leaves alone.
    const restoredLeases = this.leasesFor(budgetKeys);
    const statsLeases = this.captureStatsLeases(budgetKeys);
    for (const key of budgetKeys) this.clearPendingBudgetCompaction(key);
    // Only a teardown this call ran stops a query. With no record, or a
    // teardown that another call runs, a start may be in flight and its lease
    // stays with it. A rejected teardown still aborts and deregisters the
    // record, so the lease goes in that case too.
    let releaseLeasesAfter = true;
    this.sessionLifecycle
      .endSession(sessionId, cause)
      .then((outcome) => {
        releaseLeasesAfter = outcome !== 'already-ended';
        for (const id of budgetKeys) this.statsOwner.requestFinalization(id);
        this.releaseStatsOwners(statsLeases);
        this.releaseBudget(budgetKeys);
      })
      .catch((err) => {
        this.logger.warn(
          '[SdkAgentAdapter] Error ending session',
          err instanceof Error ? err : new Error(String(err)),
        );
      })
      .finally(() => {
        if (releaseLeasesAfter) this.releaseLeases(restoredLeases);
      });
  }

  /**
   * The stats owner(s) this teardown is ending, captured BEFORE it awaits:
   * the owner under any key it may be held under now (the id the caller used,
   * the record's tab id and canonical id), as an owner lease.
   */
  private captureStatsLeases(keys: readonly string[]): OwnerLease[] {
    const leases = new Map<number, OwnerLease>();
    for (const key of keys) {
      const lease = this.statsOwner.leaseOf(key);
      if (lease) leases.set(lease.generation, lease);
    }
    return [...leases.values()];
  }

  /**
   * Every key a session may be held under now: the id the caller used, the
   * record's tab id and its canonical id. Captured BEFORE a teardown awaits,
   * while the record still exists.
   */
  private sessionKeys(sessionId: SessionId): string[] {
    const rec = this.sessionLifecycle.find(sessionId as string);
    return [sessionId as string, rec?.tabId, rec?.realSessionId].filter(
      (key): key is string => typeof key === 'string' && key.length > 0,
    );
  }

  /** The direct SDK id index can disappear while a second tab still owns it. */
  private exclusiveSessionKeys(
    keys: readonly string[],
    self: SessionRecord | undefined,
  ): string[] {
    return [...new Set(keys)].filter((key) => {
      const direct = this.sessionLifecycle.find(key);
      if (direct && direct !== self) return false;
      return this.sessionLifecycle
        .findMatches(key)
        .every((other) => other === self);
    });
  }

  private settleBudgetTurn(keys: readonly string[]): void {
    for (const key of keys) {
      this.pendingBudgetCompactions.delete(key);
      this.sessionBudget.onBudgetStreamEnd(key);
    }
  }

  /**
   * Drop the budget state of an ended session. The budget keys by the real
   * SDK id (F1), which a caller holding only the tab id reaches through the
   * record captured before teardown.
   */
  private releaseBudget(keys: readonly string[]): void {
    for (const key of keys) {
      this.clearPendingBudgetCompaction(key);
      this.sessionBudget.release(key);
      this.phaseBySession.delete(key);
    }
  }

  /**
   * Release the owners a teardown captured — those exact owners, wherever
   * they are keyed now: an init that rebound the provisional tab key to the
   * canonical id while the teardown awaited does not let the owner escape.
   * A replacement owner, or a newer run prepared on the same owner meanwhile,
   * survives. A later resume rebuilds from the transcript.
   */
  private releaseStatsOwners(leases: readonly OwnerLease[]): void {
    for (const lease of leases) {
      this.statsOwner.release(lease);
    }
  }

  /**
   * Prepare session accounting for a run on an existing transcript, BEFORE
   * the query starts: the owner's fixed prefix (read at most once) and the
   * raw `cost-state` on disk now, which is what the new process can restore.
   */
  private async prepareStatsForRun(
    sessionId: SessionId,
    workspacePath: string | undefined,
  ): Promise<RunPreparation> {
    // The caller's folder, else the session's own project. Never the active
    // folder: it may be another project's, whose transcript this is not
    // (PTAH-37).
    const root = async (): Promise<string | null> => {
      const found =
        workspacePath ||
        (await this.metadataStore.get(sessionId))?.workspaceId?.trim();
      if (!found) {
        this.logger.warn(
          '[SdkAgentAdapter] No workspace to read session history from — session stats will report partial coverage',
          { sessionId },
        );
      }
      return found || null;
    };
    return this.statsOwner.prepareRun(sessionId as string, {
      loadPrefix: async (): Promise<SessionStatsPrefix | null> => {
        const dir = await root();
        return dir
          ? this.historyReader.readSessionUsagePrefix(sessionId as string, dir)
          : null;
      },
      loadSavedCostState: async () => {
        const dir = await root();
        return dir
          ? this.historyReader.readLastSavedCostState(sessionId as string, dir)
          : null;
      },
    });
  }

  /** Remember `tap` for `sdkQuery` (see {@link streamTaps}) and return it. */
  private rememberStreamTap(
    sdkQuery: ExecuteQueryResult['sdkQuery'],
    ownerId: SessionId,
    tap: StreamTap,
    nativeAnthropic: boolean,
  ): StreamTap {
    const observed: StreamTap = {
      ...tap,
      onMessage: (message) => {
        if (isCompactBoundary(message) && !hasParentToolUse(message)) {
          const post = message.compact_metadata.post_tokens;
          const config = this.compactionConfigProvider?.getConfig();
          const configuredWindow = config
            ? resolveAutoCompactControl({
                enabled: config.enabled,
                windowTokens: config.contextTokenThreshold,
                envWindow: config.envWindow,
                modelClass: nativeAnthropic ? 'claude' : 'proxied',
              }).effectiveWindow
            : null;
          const override = this.sessionLifecycle.find(
            ownerId as string,
          )?.autoCompactOverride;
          const sample = {
            postCompactionContextTokens:
              typeof post === 'number' && Number.isFinite(post) && post >= 0
                ? post
                : null,
            effectiveAutoCompactWindowTokens:
              override ??
              configuredWindow ??
              this.sessionLifecycle.getLastContextUsage(message.session_id)
                ?.autoCompactThreshold ??
              this.sessionLifecycle.getLastContextUsage(ownerId as string)
                ?.autoCompactThreshold ??
              null,
          };
          this.pendingBudgetCompactions.set(ownerId as string, sample);
          this.pendingBudgetCompactions.set(message.session_id, sample);
        }
        return tap.onMessage?.(message);
      },
    };
    this.streamTaps.set(sdkQuery, observed);
    return observed;
  }

  /**
   * Account precedence for a live continuation. Omitted (or the bound profile
   * itself) continues on the owner's lease; the owner re-checks its route and
   * identity before every turn it admits. Anything else would need a second
   * route on a running child, so it refuses `conflict` and keeps the session.
   */
  private async assertLiveAccountSelection(
    sessionId: SessionId,
    live:
      | { readonly provider: string; readonly routeFingerprint: string }
      | undefined,
    selection: ProviderAccountSelection | undefined,
  ): Promise<void> {
    if (!live) {
      if (selection?.kind === 'named') throw namedAccountRefusal('conflict');
      return;
    }
    if (selection === undefined || selection.kind === 'omitted') return;
    if (selection.kind === 'ambient') throw namedAccountRefusal('conflict');
    const stored = (await this.metadataStore.get(sessionId))?.accountBinding;
    if (
      !stored ||
      stored.provider !== live.provider ||
      stored.routeFingerprint !== live.routeFingerprint
    ) {
      throw namedAccountRefusal('invalid-bound');
    }
    if (stored.profileId !== selection.profileId)
      throw namedAccountRefusal('conflict');
  }

  private async resolveStoredPluginConfigAncestorRoots(
    sessionId: SessionId,
    callerRoots: readonly string[] | undefined,
  ): Promise<readonly string[] | undefined> {
    const stored = readSessionPluginConfigAncestorRoots(
      await this.metadataStore.get(sessionId),
    );
    if (stored.status === 'malformed') {
      throw new SdkError(
        'Cannot resume session with malformed stored plugin configuration lineage',
      );
    }
    if (stored.status === 'valid') return stored.roots;
    if (
      callerRoots !== undefined &&
      !isSessionPluginConfigAncestorRoots(callerRoots)
    ) {
      throw new SdkError(
        'Cannot resume session with malformed plugin configuration lineage',
      );
    }
    return callerRoots;
  }

  async resumeSession(
    sessionId: SessionId,
    config?: AISessionConfig & {
      runtime?: 'claude-sdk' | 'codex-app-server' | 'provider-session';
      phase?: PhaseDispatchV1;
      skills?: readonly PhaseSkillV1[];
      accountSelection?: ProviderAccountSelection;
      mcpServerRunning?: boolean;
      enhancedPromptsContent?: string;
      tabId?: string;
      permissionLevel?: PermissionLevel;
      includePartialMessages?: boolean;
      providerProfile?: ProviderProfile;
      /** See `ExecuteQueryConfig.admissionDeadline` (named admission only). */
      admissionDeadline?: number;
      knownSessionChild?: boolean;
      /** See `ExecuteQueryConfig.continuationRedelivery`. */
      continuationRedelivery?: boolean;
      /** See `AgentSessionResumeConfig.resolvePermissionLevel`. */
      resolvePermissionLevel?: () => PermissionLevel | undefined;
    },
  ): Promise<
    AsyncIterable<FlatStreamEventUnion> & {
      readonly toolProfileApplied?: true;
      readonly createdSessionToken?: string;
      readonly reusedExistingStream?: true;
    }
  > {
    const started: LeaseHolder = {};
    try {
      return await this.resumeSessionStarting(sessionId, config, started);
    } catch (error) {
      // Only the lease this start installed; a refusal before that touches
      // nothing.
      this.failLease(started.lease);
      throw error;
    }
  }

  private async resumeSessionStarting(
    sessionId: SessionId,
    config?: AISessionConfig & {
      runtime?: 'claude-sdk' | 'codex-app-server' | 'provider-session';
      phase?: PhaseDispatchV1;
      skills?: readonly PhaseSkillV1[];
      accountSelection?: ProviderAccountSelection;
      mcpServerRunning?: boolean;
      enhancedPromptsContent?: string;
      tabId?: string;
      permissionLevel?: PermissionLevel;
      includePartialMessages?: boolean;
      providerProfile?: ProviderProfile;
      /** See `ExecuteQueryConfig.admissionDeadline` (named admission only). */
      admissionDeadline?: number;
      knownSessionChild?: boolean;
      /** See `ExecuteQueryConfig.continuationRedelivery`. */
      continuationRedelivery?: boolean;
      /** See `AgentSessionResumeConfig.resolvePermissionLevel`. */
      resolvePermissionLevel?: () => PermissionLevel | undefined;
    },
    started: LeaseHolder = {},
  ): Promise<
    AsyncIterable<FlatStreamEventUnion> & {
      readonly toolProfileApplied?: true;
      readonly createdSessionToken?: string;
      readonly reusedExistingStream?: true;
    }
  > {
    if (!this.initialized) {
      throw this.notInitializedError();
    }

    const existingSession = this.sessionLifecycle.find(sessionId as string);
    if (existingSession && existingSession.query) {
      const existingBotAdmission = this.admitBotSession({
        configBotId: blankToUndefined(config?.botId),
        hasExplicitBotId: config?.botId !== undefined,
        runtime: config?.runtime,
        providerProfile: config?.providerProfile,
        // The live query already runs in the workspace of its own record.
        workspaceId:
          (existingSession.config && authWorkspaceOf(existingSession.config)) ??
          config?.workspaceId,
        projectPath: config?.projectPath,
        routingId: config?.tabId ?? (sessionId as string),
        sessionId: sessionId as string,
      });
      // The live owner keeps its lease; this call never admits a second one.
      await this.assertLiveAccountSelection(
        sessionId,
        existingSession.accountBinding,
        config?.accountSelection,
      );
      this.logger.info(
        `[SdkAgentAdapter] Session ${sessionId} already active, returning existing stream`,
      );
      // Same query, same run: the record's token and frozen accounting. The
      // owner already holds this run, so nothing is reseeded; with no owner
      // (released), the stream publishes nothing rather than recreating one.
      return Object.assign(
        this.streamTransformer.transform({
          sdkQuery: existingSession.query,
          sessionId,
          initialModel: existingSession.currentModel,
          runToken: existingSession.token,
          usageCostSource: existingSession.usageCostSource,
          accountingAuthEnv: existingSession.accountingAuthEnv,
          capacityRoute: existingSession.capacityRoute,
          statsGeneration:
            this.statsOwner.leaseOf(sessionId as string)?.generation ?? null,
          onSessionIdResolved: this.callbacks.getSessionIdResolved(),
          onResultStats: this.wrapResultStatsForActivity(
            sessionId,
            existingSession.token,
            this.callbacks.getResultStats(),
          ),
          onLiveStats: this.wrapLiveStatsForBudget(
            this.callbacks.getLiveStats(),
          ),
          onTurnEnd: this.releaseTurnOnResult(sessionId, existingSession.token),
          turnIdentity: {
            takeAtResult: (result) =>
              this.sessionLifecycle.takeResultClientMessageId(
                sessionId,
                result,
              ),
            wasLastResultInterruptedLate: () =>
              this.sessionLifecycle.wasLastResultInterruptedLate(sessionId),
            takeInterruptRetirement: () =>
              this.sessionLifecycle.takeInterruptRetirement(sessionId),
            takeDisplacedRetirement: () =>
              this.sessionLifecycle.takeDisplacedRetirement(sessionId),
            subscribeRetirement: (wake) =>
              this.sessionLifecycle.subscribeRetirement(sessionId, wake),
          },
          ...this.budgetStreamCallbacks(sessionId, existingSession.token),
          tabId: config?.tabId,
          // The run's compaction tap, as the stream that started it passes it.
          ...this.streamTaps.get(existingSession.query),
        }),
        existingBotAdmission.isBot
          ? { reusedExistingStream: true as const }
          : {},
      );
    }

    const mcpServerRunning = config?.mcpServerRunning ?? true;
    const storedMetadata = await this.metadataStore.get(sessionId);
    const botAdmission = this.admitBotSession({
      configBotId: blankToUndefined(config?.botId),
      hasExplicitBotId: config?.botId !== undefined,
      storedMetadata,
      runtime: config?.runtime,
      providerProfile: config?.providerProfile,
      workspaceId: config?.workspaceId,
      projectPath: config?.projectPath,
      routingId: config?.tabId ?? (sessionId as string),
      sessionId: sessionId as string,
    });
    const storedPhase = storedMetadata?.phase;
    const restoredPhase =
      storedPhase === undefined
        ? undefined
        : PhaseDispatchSchema.safeParse(storedPhase);
    if (restoredPhase && !restoredPhase.success) {
      this.logger.warn(
        '[SdkAgentAdapter] Stored session phase is malformed; refusing resume',
        { sessionId },
      );
      throw new SdkError(
        'Cannot resume a session with malformed phase metadata',
      );
    }
    const storedPhaseState = storedMetadata?.phaseState;
    if (
      storedPhaseState !== undefined &&
      !storedPhaseStateSchema.safeParse(storedPhaseState).success
    ) {
      this.logger.warn(
        '[SdkAgentAdapter] Stored session phase state is malformed; refusing resume',
        { sessionId },
      );
      throw new SdkError('Cannot resume a session with malformed phase state');
    }
    if (config?.knownSessionChild && !storedMetadata && !config.phase) {
      this.logger.warn(
        '[SdkAgentAdapter] Child metadata is absent; refusing resume',
        { sessionId },
      );
      throw new SdkError('Cannot resume a child without phase metadata');
    }
    if (
      (config?.knownSessionChild || storedMetadata?.isChildSession === true) &&
      storedPhaseState === undefined &&
      !config?.phase &&
      !this.phaseBySession.has(sessionId as string)
    ) {
      this.logger.warn(
        '[SdkAgentAdapter] Legacy child phase cannot be proven; refusing resume',
        { sessionId },
      );
      throw new SdkError('Cannot resume a legacy child without phase evidence');
    }
    if (storedPhaseState === 'present' && !storedPhase && !config?.phase) {
      this.logger.warn(
        '[SdkAgentAdapter] Child phase metadata is missing; refusing resume',
        { sessionId },
      );
      throw new SdkError('Cannot resume a child with missing phase metadata');
    }
    const phase =
      config?.phase ??
      (restoredPhase?.success ? restoredPhase.data : undefined) ??
      this.phaseBySession.get(sessionId as string) ??
      (config?.tabId ? this.phaseBySession.get(config.tabId) : undefined);
    const enhancedPromptsContent = config?.enhancedPromptsContent;
    const includePartialMessages = config?.includePartialMessages;
    const providerProfile = config?.providerProfile;
    const effectiveCliJsPath =
      providerProfile?.cliJsPath ?? this.runtimeState.getCliJsPath();
    const effectiveAuthEnv = providerProfile?.authEnv;
    // The resume caller does not carry the session's name — `resumeSession`'s
    // config has no name field and no call site sets one — so without this read
    // every RESUMED session would register as `ptah-<ws>-chat-<suffix>` and a
    // peer browsing the registry would see `chat` for all of them. That is the
    // common case, not the edge one: most sessions a user returns to are
    // resumed. The stored metadata already holds the name, so this is a read,
    // not a new source of truth.
    //
    // It reaches the TITLE surface only. The registry `--name` is fixed when
    // the process spawns, and a resume spawns a new process, so the name does
    // travel — but `Options.title` is a no-op on resume by SDK contract
    // (`sdk.d.ts:1871-1877`: the persisted title wins), which is correct here
    // because the persisted title is the same name.
    let resumedName: string | undefined;
    try {
      resumedName = (await this.metadataStore.get(sessionId))?.name;
    } catch (error: unknown) {
      // A naming problem must never cost a session (Requirement 2, criterion
      // 3). Fall through to the `chat` role.
      this.logger.warn(
        '[SdkAgentAdapter] Could not read the stored session name for resume — ' +
          'the session resumes with the default role in its registry name',
        { sessionId, error: error instanceof Error ? error.message : error },
      );
    }
    const resolvedSessionName = config?.sessionName ?? resumedName;
    const pluginConfigAncestorRoots =
      await this.resolveStoredPluginConfigAncestorRoots(
        sessionId,
        config?.pluginConfigAncestorRoots,
      );
    const { checkBeforeDispatch, ...configWithoutCheck } = config ?? {};
    // The caller names the folder the session runs in. Its provider belongs to
    // the workspace it is stored under, as at the start.
    const workspaceId =
      blankToUndefined(config?.workspaceId) ??
      blankToUndefined(storedMetadata?.workspaceId);
    const sessionConfigWithProfileModel = {
      ...configWithoutCheck,
      ...(workspaceId ? { workspaceId } : {}),
      ...(botAdmission.botId ? { botId: botAdmission.botId } : {}),
      pluginConfigAncestorRoots,
      ...(providerProfile ? { model: providerProfile.model } : {}),
      ...(providerProfile?.reasoningEffort
        ? { effort: providerProfile.reasoningEffort }
        : {}),
      ...(resolvedSessionName ? { sessionName: resolvedSessionName } : {}),
    } as typeof config;

    this.logger.info(`[SdkAgentAdapter] Resuming session: ${sessionId}`, {
      mcpServerRunning,
      providerId: providerProfile?.providerId,
      hasSessionName: !!resolvedSessionName,
    });

    const statsRun = await this.prepareStatsForRun(
      sessionId,
      config?.projectPath,
    );
    this.assertSharedAuthReady(providerProfile, config?.accountSelection);
    // Last step before the start: no check after this point refuses it. The
    // plan and the install run with no await between them, so a policy that
    // the spawner releases meanwhile cannot leave the child without a limit.
    const routingId = (config?.tabId ?? sessionId) as string;
    const restoredPlan = this.planRestoredLimit(
      sessionId as string,
      storedMetadata,
      routingId,
      config?.resolvePermissionLevel?.() ?? config?.permissionLevel,
    );
    const permissionLevel =
      restoredPlan.level ??
      config?.permissionLevel ??
      (botAdmission.isBot ? botAdmission.policyInitialLevel : undefined);
    // A later change can narrow the level of a child, never widen it.
    const latestLevel = config?.resolvePermissionLevel;
    const resolvePermissionLevel =
      latestLevel &&
      (() => {
        const level = narrowerChildLevel(restoredPlan.level, latestLevel());
        // A child at yolo starts with no limit policy and with project
        // settings and hooks. A lower level needs a new preparation.
        if (restoredPlan.level === 'yolo' && level !== 'yolo') {
          throw new SdkError(
            'The permission level of this child session changed while it started. Try again.',
          );
        }
        return level;
      });
    started.lease = this.installRestoredLease(
      routingId,
      sessionId as string,
      restoredPlan,
    );

    const {
      sdkQuery,
      initialModel,
      activityWatchdog,
      onMessage,
      onStreamEnd,
      beforeLiveStatsDispose,
      sessionToken,
      usageCostSource,
      accountingAuthEnv,
      capacityRoute,
      toolProfileApplied,
    } = await this.sessionLifecycle.executeQuery({
      ...(checkBeforeDispatch && { checkBeforeDispatch }),
      phase,
      skills: config?.skills,
      sessionId,
      sessionConfig: sessionConfigWithProfileModel,
      resumeSessionId: sessionId as string,
      continuationRedelivery: config?.continuationRedelivery === true,
      onCompactionStart: this.callbacks.getCompactionStart(),
      onWorktreeCreated: this.callbacks.getWorktreeCreated(),
      onWorktreeRemoved: this.callbacks.getWorktreeRemoved(),
      mcpServerRunning,
      enhancedPromptsContent,
      permissionLevel,
      ...(resolvePermissionLevel ? { resolvePermissionLevel } : {}),
      pathToClaudeCodeExecutable: effectiveCliJsPath || undefined,
      includePartialMessages,
      authEnvOverride: effectiveAuthEnv,
      admissionDeadline: config?.admissionDeadline,
    });
    if (config?.phase)
      this.phaseBySession.set(sessionId as string, config.phase);
    const usageProviderId =
      providerProfile?.providerId ?? capacityRoute?.providerId ?? undefined;
    const runBilling = await this.runBillingMetadata(
      sessionId as string,
      accountingAuthEnv,
      usageProviderId,
    );
    this.statsOwner.beginRun(
      sessionId as string,
      statsRun.generation,
      sessionToken,
      statsRun.candidate,
      {
        phaseKind: phase?.kind,
        executorType: 'session',
        providerId: usageProviderId,
        ...runBilling,
      },
    );

    // The registry keeps the tab key when a fork replaces the resumed SDK ID.
    const trackingId = (config?.tabId ?? sessionId) as SessionId;
    const resumeCallback = async (
      tabId: string | undefined,
      realSessionId: string,
    ) => {
      // Same rule as `createSessionIdCallback`: `StreamTransformer` forwards
      // `sdkMessage.session_id` verbatim, and a resume without a tabId reaches
      // neither `bindRefused` nor any other check, so a blank id would touch
      // the metadata store under '' and resolve the webview to ''.
      if (blankToUndefined(realSessionId) === undefined) {
        this.logger.warn(
          `[SdkAgentAdapter] Resume reported an empty session id — skipping metadata touch and resolve notification (tabId: ${tabId})`,
        );
        return;
      }

      if (tabId && this.bindRefused(tabId, realSessionId, sessionToken)) {
        return;
      }
      // A fork reports a new id for the same run; the owner follows it.
      this.statsOwner.rebind(
        sessionId as string,
        realSessionId,
        statsRun.generation,
      );

      await this.metadataStore.touch(realSessionId);
      const launchedProviderId = blankToUndefined(usageProviderId);
      if (launchedProviderId) {
        try {
          await this.metadataStore.updateProvider(
            realSessionId,
            launchedProviderId,
          );
        } catch (error) {
          // degradation-audit: reported — provider metadata is best effort during resume.
          this.logger.error(
            '[SdkAgentAdapter] Failed to update resumed session provider',
            error instanceof Error ? error : new Error(String(error)),
          );
        }
      }

      this.callbacks.emitSessionIdResolved(tabId, realSessionId);
      // ALONGSIDE the single-slot setter above, never instead of it. Fired on
      // the resume path too: a resume registers under `registerKey = tabId`,
      // so a residual tabId-keyed consumer here needs the same reconciliation
      // signal the new-session path gets (TASK_2026_296).
      this.sessionIdResolvedRegistry.notifyAll({
        tabId,
        realSessionId,
        timestamp: Date.now(),
      });
    };

    return Object.assign(
      this.streamTransformer.transform({
        sdkQuery,
        sessionId,
        initialModel,
        runToken: sessionToken,
        usageCostSource,
        accountingAuthEnv,
        capacityRoute,
        statsGeneration: statsRun.generation,
        onSessionIdResolved: resumeCallback,
        onResultStats: this.wrapResultStatsForActivity(
          trackingId,
          sessionToken,
          this.callbacks.getResultStats(),
        ),
        onLiveStats: this.wrapLiveStatsForBudget(this.callbacks.getLiveStats()),
        onTurnEnd: this.releaseTurnOnResult(trackingId, sessionToken),
        turnIdentity: {
          takeAtResult: (result) =>
            this.sessionLifecycle.takeResultClientMessageId(trackingId, result),
          wasLastResultInterruptedLate: () =>
            this.sessionLifecycle.wasLastResultInterruptedLate(trackingId),
          takeInterruptRetirement: () =>
            this.sessionLifecycle.takeInterruptRetirement(trackingId),
          takeDisplacedRetirement: () =>
            this.sessionLifecycle.takeDisplacedRetirement(trackingId),
          subscribeRetirement: (wake) =>
            this.sessionLifecycle.subscribeRetirement(trackingId, wake),
        },
        ...this.budgetStreamCallbacks(trackingId, sessionToken),
        tabId: config?.tabId,
        activityWatchdog,
        ...this.rememberStreamTap(
          sdkQuery,
          sessionId,
          {
            onMessage,
            onStreamEnd,
            beforeLiveStatsDispose,
          },
          capacityRoute?.kind === 'native',
        ),
      }),
      toolProfileApplied ? { toolProfileApplied: true as const } : {},
      botAdmission.isBot ? { createdSessionToken: sessionToken } : {},
    );
  }

  isSessionActive(sessionId: SessionId): boolean {
    return this.sessionLifecycle.find(sessionId as string) !== undefined;
  }

  recordHostShutdown(): void {
    this.hostShuttingDown = true;
    this.sessionLifecycle.recordHostShutdown();
  }

  isHostShuttingDown(): boolean {
    return this.hostShuttingDown;
  }

  getLiveSessionUsageIds(): string[] {
    return this.sessionLifecycle
      .getLiveSessionIds()
      .flatMap((id) => this.sessionKeys(id as SessionId));
  }

  /**
   * Opaque identity of the record currently registered under this id, or null.
   * A re-registration under the same id (slash-command re-query) mints a new
   * token, which is what lets a holder of the old one detect the swap.
   */
  getSessionToken(sessionId: SessionId): string | null {
    return this.sessionLifecycle.getSessionToken(sessionId);
  }

  /**
   * End the session only if `token` still identifies the registered record.
   * Atomic inside the lifecycle layer — see
   * `SessionControl.endSessionIfTokenMatches`.
   */
  async endSessionIfTokenMatches(
    sessionId: SessionId,
    token: string,
    cause: SessionEndCause = 'unknown',
  ): Promise<boolean> {
    // Same pre-teardown flush `endSession` does, gated on the same token so a
    // losing caller does not publish activity for a session that stays alive.
    // This read is NOT the compare that matters — the decision to tear down is
    // re-made atomically inside SessionControl, so a token that flips in
    // between costs at most one early activity flush and never a teardown.
    if (this.sessionLifecycle.getSessionToken(sessionId) === token) {
      this.flushPendingUserActivityFor(sessionId);
    }
    const budgetKeys = this.sessionKeys(sessionId);
    const statsLeases = this.captureStatsLeases(budgetKeys);
    const restoredLeases = this.leasesFor(budgetKeys);
    let ended: boolean;
    try {
      ended = await this.sessionLifecycle.endSessionIfTokenMatches(
        sessionId,
        token,
        cause,
      );
    } catch (err) {
      // A rejected teardown still aborts and deregisters the record.
      this.releaseLeases(restoredLeases);
      throw err;
    }
    if (ended) {
      this.releaseLeases(restoredLeases);
      for (const id of budgetKeys) this.statsOwner.requestFinalization(id);
      this.releaseStatsOwners(statsLeases);
      this.releaseBudget(budgetKeys);
    }
    return ended;
  }

  private createSessionIdCallback(
    workspaceId: string,
    workingDirectory: string,
    sessionName: string,
    sessionToken: string,
    statsGeneration: number,
    tabId?: string,
    providerId?: string,
    pluginConfigAncestorRoots?: readonly string[],
    phase?: PhaseDispatchV1,
    questionCards?: ChatQuestionCards,
    botId?: string,
  ): (tabId: string | undefined, realSessionId: string) => void {
    return async (
      _tabIdFromCallback: string | undefined,
      realSessionId: string,
    ) => {
      // StreamTransformer forwards `sdkMessage.session_id` from the system
      // 'init' message verbatim. A blank one must stop here: it is not a
      // session id, and letting it through would poison the metadata store,
      // be rejected by bindRealSessionId anyway, and tell the webview that a
      // session resolved to '' (TASK_2026_295). This callback is invoked
      // un-awaited, so a rejection here would surface as an unhandled one.
      if (blankToUndefined(realSessionId) === undefined) {
        this.logger.warn(
          `[SdkAgentAdapter] SDK init reported an empty session id — skipping metadata create, bind and resolve notification (tabId: ${tabId})`,
        );
        return;
      }

      this.logger.info(
        `[SdkAgentAdapter] Saving session metadata for ${realSessionId} (tabId: ${tabId})`,
      );

      // Read BEFORE the bind below: a `'rebound'` outcome overwrites the
      // record's id, so a later read would see `realSessionId` itself. When the
      // bind is then accepted, a defined value can only mean `'rebound'` —
      // `'bound'` needs a null prior id and `'already-bound'` the same id.
      const previousSessionId = tabId
        ? this.readReboundSource(tabId, realSessionId)
        : undefined;

      if (tabId && this.bindRefused(tabId, realSessionId, sessionToken)) {
        return;
      }
      if (tabId) {
        // Synchronously, before the first await: the SDK reports `init`
        // before any `result`, so the run's first result finds its owner
        // under the canonical id.
        this.statsOwner.rebind(tabId, realSessionId, statsGeneration);
        const phase = this.phaseBySession.get(tabId);
        if (phase) this.phaseBySession.set(realSessionId, phase);
      }

      const metadataArgs = [
        realSessionId,
        workspaceId,
        sessionName,
        'created',
        workingDirectory === workspaceId ? undefined : workingDirectory,
        blankToUndefined(providerId),
      ] as const;
      // A limited child's limit goes into the first write of its record, so
      // a crash or a failed second write cannot leave it unlimited on disk.
      const userLevel = tabId ? this.pendingUserLevels.get(tabId) : undefined;
      if (tabId) this.pendingUserLevels.delete(tabId);
      const childLimit = this.childLimitOf(tabId, userLevel);
      // Only a `page` session is marked, so a normal chat never carries the
      // flag. It is written with the record, not in a second write.
      const pageQuestions =
        questionCards === 'page' ? questionCards : undefined;
      const normalizedBotId = blankToUndefined(botId);
      try {
        await this.metadataStore.create(
          ...metadataArgs,
          pluginConfigAncestorRoots,
          phase,
          childLimit,
          pageQuestions,
          ...(normalizedBotId ? [normalizedBotId] : []),
        );
      } catch (error: unknown) {
        if ((!childLimit && !normalizedBotId) || !tabId) throw error;
        // Fail closed: a limited child or bot session with no saved marker
        // could lose its limits or identity on resume, so stop it here.
        this.logger.error(
          '[SdkAgentAdapter] Could not save the limit or botId marker for session; stopping it',
          error instanceof Error ? error : new Error(String(error)),
        );
        this.endSession(tabId as SessionId, 'internal-abort');
        return;
      }

      if (tabId) {
        // The bind above is what makes `resolveActivityIds` answer with the
        // SDK UUID, so the first turn's buffered activity is published here —
        // after the bind, under the canonical id.
        this.flushPendingUserActivity(tabId);
      }

      this.callbacks.emitSessionIdResolved(tabId, realSessionId);
      // ALONGSIDE the single-slot setter above, never instead of it. Placed
      // after the flush so the buffered first turn is already published under
      // the canonical id; what this signal reconciles is the RESIDUAL — state
      // armed by a hook payload that genuinely lacked `session_id` and fell
      // back to the tabId-bearing closure (TASK_2026_296).
      this.sessionIdResolvedRegistry.notifyAll({
        tabId,
        realSessionId,
        ...(previousSessionId === undefined ? {} : { previousSessionId }),
        isNewSession: true,
        timestamp: Date.now(),
      });
    };
  }

  /**
   * The limit of the limited child that runs under this tab, built from its
   * registered policy and its level. `undefined` for a session that is not a
   * limited child (also a yolo child, which keeps its plain record).
   */
  private childLimitOf(
    tabId: string | undefined,
    userLevel: PermissionLevel | undefined,
  ): SessionChildLimit | undefined {
    if (!tabId) return undefined;
    const policy = this.unattendedPolicies?.get(tabId);
    if (policy?.limitedByChild !== true) return undefined;
    const live = this.sessionLifecycle.find(tabId)?.permissionLevel;
    // An unknown level is limited at `ask`, as a damaged record is.
    const level = live === 'plan' || live === 'auto-edit' ? live : 'ask';
    return {
      version: CHILD_LIMIT_RECORD_VERSION,
      level,
      writableRoot: policy.writableRoot,
      ...(policy.parentRoutingId
        ? { parentRoutingId: policy.parentRoutingId }
        : {}),
      childLabel: policy.childLabel,
      bashAllowlist: policy.bashAllowlist,
      denyWindowMs: policy.denyWindowMs,
      ...(userLevel ? { userLevel } : {}),
    };
  }

  /**
   * The id the tab's record is bound to right now, when a bind to
   * `realSessionId` would move it: non-null and different. Read-only — it never
   * binds, so `bindRefused` stays the single place the registry is changed.
   * No record, an unbound record or the same id all answer `undefined`.
   */
  private readReboundSource(
    tabId: string,
    realSessionId: string,
  ): string | undefined {
    const priorId = this.sessionLifecycle.find(tabId)?.realSessionId;
    if (
      priorId === null ||
      priorId === undefined ||
      priorId === realSessionId
    ) {
      return undefined;
    }
    return priorId;
  }

  /**
   * Bind the tab to the session the SDK just reported, and say whether the
   * registry REFUSED to establish that identity.
   *
   * True means stop: do not flush activity, do not fire the single-slot
   * callback, do not notify the fan-out registry.
   *
   * Only three outcomes are an announcement: `bound`, `already-bound` and
   * `rebound`. Each one means the registry now holds this tab pointing at this
   * session, so telling the RPC layer and the webview is telling them the
   * truth.
   *
   * Every other outcome is a refusal, and announcing one publishes an identity
   * the registry does not hold:
   *
   *  - `stale-mismatch` — an SDK process that outlived a restart of its tab and
   *    is still emitting against it. Announcing its id told the RPC layer, the
   *    webview and the agent-process-manager remap that the tab had moved BACK
   *    to the dead session, which is how a restarted tab lost every CLI agent
   *    linked to the live one (2026-09-17, tab `03497c14-…`).
   *  - `no-record` — the tab owns no record at all, because it was ended or its
   *    record was removed. Announcing names a session nothing can resolve.
   *  - `invalid` — the id was blank. Announcing it resolves the tab to ''.
   */
  private bindRefused(
    tabId: string,
    realSessionId: string,
    ownerToken: string,
  ): boolean {
    const outcome = this.sessionLifecycle.bindRealSessionId(
      tabId,
      realSessionId,
      ownerToken,
    );
    if (
      outcome === 'bound' ||
      outcome === 'already-bound' ||
      outcome === 'rebound'
    ) {
      return false;
    }
    this.logger.warn(
      `[SdkAgentAdapter] Dropping a session-id resolution for tabId ${tabId}: ` +
        `the registry refused ${realSessionId} (${outcome}), so it must not be ` +
        'announced',
    );
    return true;
  }

  setSessionIdResolvedCallback(callback: SessionIdResolvedCallback): void {
    this.callbacks.setSessionIdResolved(callback);
  }

  setResultStatsCallback(callback: ResultStatsCallback): void {
    this.callbacks.setResultStats(callback);
  }

  /**
   * Provisional in-turn snapshots. Passed to every stream through
   * `wrapLiveStatsForBudget`, never `wrapResultStatsForActivity`: a live
   * estimate is not a result, so it must not notify activity nor reach the
   * budget's authoritative `observe`.
   */
  setLiveStatsCallback(callback: LiveStatsCallback): void {
    this.callbacks.setLiveStats(callback);
  }

  setCompactionStartCallback(callback: CompactionStartCallback): void {
    this.callbacks.setCompactionStart(callback);
  }

  /**
   * Restored-policy leases by routing id: one lease per registration this
   * adapter made itself on restore. A policy the spawner registered never has
   * a lease, so no release here touches it.
   */
  private readonly restoredLeases = new Map<string, RestoredLease>();

  /** Drops one lease. A lease that a later one replaced is left alone. */
  private releaseLease(lease: RestoredLease): void {
    // A newer lease owns the slot: this one only stops being a fallback.
    lease.ended = true;
    if (this.restoredLeases.get(lease.routingId) !== lease) return;
    this.restoredLeases.delete(lease.routingId);
    lease.dispose();
  }

  /**
   * A start that failed gives back only the lease it installed. A lease it
   * replaced comes back with its own policy, so a query that still runs under
   * it keeps the limit.
   */
  private failLease(lease: RestoredLease | undefined): void {
    if (!lease || this.restoredLeases.get(lease.routingId) !== lease) return;
    const prior = lease.prior;
    this.restoredLeases.delete(lease.routingId);
    lease.dispose();
    // The prior returns only while its session lives and the adapter runs.
    if (prior && !prior.ended && this.initialized && this.unattendedPolicies) {
      // Same object: an end that captured it before can still release it.
      prior.dispose = this.unattendedPolicies.register(
        prior.routingId,
        prior.policy,
      );
      prior.registered = this.unattendedPolicies.get(prior.routingId);
      prior.prior = undefined;
      this.restoredLeases.set(lease.routingId, prior);
    }
  }

  /** Leases tied to any key of a session, captured before an await. */
  private leasesFor(keys: readonly string[]): RestoredLease[] {
    return [...this.restoredLeases.values()].filter(
      (lease) =>
        keys.includes(lease.routingId) || keys.includes(lease.sessionId),
    );
  }

  /** Release the captured leases once the query has stopped. */
  private releaseLeases(leases: readonly RestoredLease[]): void {
    for (const lease of leases) this.releaseLease(lease);
  }

  /** Whether the live policy of this id is the one of its lease. */
  private leaseOwnsPolicy(routingId: string): boolean {
    const lease = this.restoredLeases.get(routingId);
    return (
      lease !== undefined &&
      this.unattendedPolicies?.get(routingId) === lease.registered
    );
  }

  /**
   * Reads the level and the policy that a child starts at. The shared resolver
   * decides both. Registers nothing, so a start that a later check refuses
   * leaves the live policy as it is.
   * No record on an older session: the user's own mode stays.
   */
  private planRestoredLimit(
    sessionId: string,
    storedMetadata: SessionMetadata | null | undefined,
    routingId: string,
    callerLevel: PermissionLevel | undefined,
  ): RestoredLimitPlan {
    const resolved = resolveChildResume({
      stored: storedMetadata,
      registry: this.unattendedPolicies,
      // The resolver takes a live limited policy for one of the spawner. A
      // policy of our own lease is not: the blank id never has a policy.
      routingId: this.leaseOwnsPolicy(routingId) ? '' : routingId,
      callerLevel,
    });
    if (!resolved) return { level: undefined, policy: undefined };
    if (resolved.policy && !this.unattendedPolicies) {
      throw new SdkError(
        'Cannot resume a limited child session: its policy registry is missing',
      );
    }
    if (resolved.damaged) {
      this.logger.warn(
        '[SdkAgentAdapter] Stored child limit is damaged; limited at ask',
        { sessionId },
      );
    }
    return { level: resolved.level, policy: resolved.policy };
  }

  /**
   * Installs the lease for a start. The policy is registered under the tab id
   * BEFORE the options are built, because the builder and the permission
   * handler read it by that id. Call it only once every check that can refuse
   * the start has passed. An ordinary session (no limit record) drops an old
   * lease on its tab, so a policy never reaches it.
   */
  private installRestoredLease(
    routingId: string,
    sessionId: string,
    plan: RestoredLimitPlan,
  ): RestoredLease | undefined {
    const existing = this.restoredLeases.get(routingId);
    const registry = this.unattendedPolicies;
    // A start that passed its checks before `dispose()` must not install a
    // lease that nothing releases. A refusal keeps the child limited.
    if (plan.policy && !this.initialized) {
      throw new Error('The adapter was disposed before the session started');
    }
    if (!plan.policy || !registry) {
      if (existing) this.releaseLease(existing);
      return undefined;
    }
    // The plan has no policy when the spawner owns a limited one, so a policy
    // that is replaced here is an old lease or a spawner policy with no limit.
    const dispose =
      existing?.sessionId === sessionId && this.leaseOwnsPolicy(routingId)
        ? // Same session again: keep the registration, only the lease is new.
          existing.dispose
        : registry.register(routingId, plan.policy);
    const lease: RestoredLease = {
      routingId,
      sessionId,
      policy: plan.policy,
      registered: registry.get(routingId),
      dispose,
      prior: existing,
    };
    this.restoredLeases.set(routingId, lease);
    return lease;
  }

  /** Single slot: a later call replaces the earlier subscription. */
  setAgentNoticeCallback(callback: AgentNoticeCallback): void {
    this.stopAgentNoticeSubscription?.();
    this.stopAgentNoticeSubscription =
      this.agentNoticeRegistry?.register(callback) ?? null;
  }

  private stopAgentNoticeSubscription: (() => void) | null = null;

  setWorktreeCreatedCallback(callback: WorktreeCreatedCallback): void {
    this.callbacks.setWorktreeCreated(callback);
  }

  setWorktreeRemovedCallback(callback: WorktreeRemovedCallback): void {
    this.callbacks.setWorktreeRemoved(callback);
  }

  claimHeldPeerMessages(sessionId: SessionId): readonly HeldPeerMessage[] {
    return this.sessionLifecycle.claimHeldPeerMessages(sessionId);
  }

  onHeldPeerMessagesDropped(
    listener: (event: HeldPeerMessagesDropped) => void,
  ): () => void {
    return this.sessionLifecycle.onHeldPeerMessagesDropped(listener);
  }

  queuedInputCount(sessionId: SessionId): number {
    return this.sessionLifecycle.queuedInputCount(sessionId);
  }

  batchesPeerNotices(sessionId: SessionId): boolean {
    return this.sessionLifecycle.find(sessionId as string) !== undefined;
  }

  isTurnQueued(sessionId: SessionId, hook: () => string | undefined): boolean {
    const rec = this.sessionLifecycle.find(sessionId as string);
    return (
      rec?.messageQueue.some((turn) => turn.renderAtDelivery === hook) ?? false
    );
  }

  peerNoticeKey(sessionId: SessionId): string {
    const rec = this.sessionLifecycle.find(sessionId as string);
    return rec?.realSessionId ?? rec?.tabId ?? (sessionId as string);
  }

  async sendMessageToSession(
    sessionId: SessionId,
    content: string,
    options?: AIMessageOptions,
  ): Promise<void> {
    // Runs before admission, so a `require-idle` send that is then refused
    // still counts as user activity for the activity listeners.
    this.notifyActivity(sessionId, 'user');
    return this.sessionLifecycle.sendMessage(
      sessionId,
      content,
      options?.files,
      options?.images as { data: string; mediaType: string }[] | undefined,
      // Forwarded verbatim. The factory defaults an absent origin to
      // `{ kind: 'human' }`, and an absent admission holds a mid-turn
      // message as before, so an interactive turn is unaffected.
      {
        origin: options?.origin,
        admission: options?.admission,
        clientMessageId: options?.clientMessageId,
        queueIntent: options?.queueIntent,
        resolveContent: options?.resolveContent,
        ...(options?.checkBeforeDispatch && {
          checkBeforeDispatch: options.checkBeforeDispatch,
        }),
        renderAtDelivery: options?.renderAtDelivery,
        ...(options?.botRunId !== undefined
          ? { botRunId: options.botRunId }
          : {}),
      },
    );
  }

  onQueuedFollowUpState(
    listener: (change: QueuedFollowUpStateChange) => void,
  ): () => void {
    return this.sessionLifecycle.onQueuedFollowUpState(listener);
  }

  withdrawQueuedFollowUp(
    sessionId: SessionId,
    clientMessageId: string,
  ): Promise<boolean> {
    return this.sessionLifecycle.withdrawQueuedFollowUp(
      sessionId,
      clientMessageId,
    );
  }

  listQueuedFollowUps(sessionId: SessionId): readonly QueuedFollowUpSnapshot[] {
    return this.sessionLifecycle.listQueuedFollowUps(sessionId);
  }

  hasLiveClientMessage(sessionId: SessionId, clientMessageId: string): boolean {
    return this.sessionLifecycle.hasLiveClientMessage(
      sessionId,
      clientMessageId,
    );
  }

  steerQueuedFollowUp(
    sessionId: SessionId,
    clientMessageId: string,
  ): Promise<SteerQueuedFollowUpResult> {
    return this.sessionLifecycle.steerQueuedFollowUp(
      sessionId,
      clientMessageId,
    );
  }

  async executeSlashCommand(
    sessionId: SessionId,
    command: string,
    config: SlashCommandConfig & {
      accountSelection?: ProviderAccountSelection;
      tabId?: string;
      providerProfile?: ProviderProfile;
      knownSessionChild?: boolean;
    },
  ): Promise<AsyncIterable<FlatStreamEventUnion>> {
    const started: LeaseHolder = {};
    try {
      return await this.executeSlashCommandStarting(
        sessionId,
        command,
        config,
        started,
      );
    } catch (error) {
      this.failLease(started.lease);
      throw error;
    }
  }

  private async executeSlashCommandStarting(
    sessionId: SessionId,
    command: string,
    config: SlashCommandConfig & {
      accountSelection?: ProviderAccountSelection;
      tabId?: string;
      providerProfile?: ProviderProfile;
      knownSessionChild?: boolean;
    },
    started: LeaseHolder = {},
  ): Promise<AsyncIterable<FlatStreamEventUnion>> {
    if (!this.initialized) {
      throw this.notInitializedError();
    }

    // Same per-session provider pinning as start/resume: the relaunch runs on
    // the profile's isolated auth env, model and cli.js when one is supplied.
    const { providerProfile, accountSelection } = config;
    this.assertSharedAuthReady(providerProfile, accountSelection);
    const pluginConfigAncestorRoots =
      await this.resolveStoredPluginConfigAncestorRoots(
        sessionId,
        config.sessionConfig?.pluginConfigAncestorRoots,
      );
    const baseSessionConfig = config.sessionConfig;
    const profiledConfig =
      providerProfile && baseSessionConfig
        ? {
            ...baseSessionConfig,
            ...(pluginConfigAncestorRoots !== undefined
              ? { pluginConfigAncestorRoots }
              : {}),
            model: providerProfile.model,
            ...(providerProfile.reasoningEffort
              ? { effort: providerProfile.reasoningEffort }
              : {}),
          }
        : pluginConfigAncestorRoots !== undefined
          ? { ...baseSessionConfig, pluginConfigAncestorRoots }
          : baseSessionConfig;
    // The router resolved the selection from the session's binding. A named
    // relaunch resumes through the certified named lifecycle with that stored
    // binding; ambient relaunches keep their config object unchanged.
    const sessionConfig:
      | (AISessionConfig & {
          accountSelection?: ProviderAccountSelection;
        })
      | undefined = (() => {
      // The restored child policy is registered under the tab id. The query
      // looks it up by the tab id of the session config, so carry it there.
      const withTab =
        config.tabId && !profiledConfig?.tabId
          ? { ...profiledConfig, tabId: config.tabId }
          : profiledConfig;
      return accountSelection?.kind === 'named'
        ? { ...withTab, accountSelection }
        : withTab;
    })();

    this.logger.info(
      `[SdkAgentAdapter] Executing slash command for session: ${sessionId}`,
      {
        command: command.substring(0, 50),
        providerId: providerProfile?.providerId,
      },
    );

    // The re-query resumes the same transcript: same owner, new run. Its
    // restore candidate is read AFTER the previous query has ended (what that
    // process left on disk) and before the new one starts.
    const prepared: { run: RunPreparation | null } = { run: null };
    // The record is keyed by the SDK id; a caller may pass the tab id.
    const slashCanonicalId =
      this.sessionLifecycle.find(sessionId as string)?.realSessionId ??
      (sessionId as string);
    const slashMetadata = await this.metadataStore.get(slashCanonicalId);
    const storedSlashPhase = slashMetadata?.phase;
    const slashPhase =
      storedSlashPhase === undefined
        ? undefined
        : PhaseDispatchSchema.safeParse(storedSlashPhase);
    if (slashPhase && !slashPhase.success) {
      this.logger.warn(
        '[SdkAgentAdapter] Stored session phase is malformed; refusing slash relaunch',
        { sessionId },
      );
      throw new SdkError(
        'Cannot relaunch a session with malformed phase metadata',
      );
    }
    const slashPhaseState = slashMetadata?.phaseState;
    if (
      slashPhaseState !== undefined &&
      !storedPhaseStateSchema.safeParse(slashPhaseState).success
    ) {
      this.logger.warn(
        '[SdkAgentAdapter] Stored session phase state is malformed; refusing slash relaunch',
        { sessionId },
      );
      throw new SdkError(
        'Cannot relaunch a session with malformed phase state',
      );
    }
    if (slashPhaseState === 'present' && !slashPhase?.success) {
      this.logger.warn(
        '[SdkAgentAdapter] Child phase metadata is missing; refusing slash relaunch',
        { sessionId },
      );
      throw new SdkError('Cannot relaunch a child with missing phase metadata');
    }
    if (
      config.knownSessionChild &&
      !slashMetadata &&
      !this.phaseBySession.has(sessionId as string)
    ) {
      this.logger.warn(
        '[SdkAgentAdapter] Child metadata is absent; refusing slash relaunch',
        { sessionId },
      );
      throw new SdkError('Cannot relaunch a child without phase metadata');
    }
    if (
      (config.knownSessionChild || slashMetadata?.isChildSession === true) &&
      slashPhaseState === undefined &&
      !this.phaseBySession.has(sessionId as string)
    ) {
      this.logger.warn(
        '[SdkAgentAdapter] Legacy child phase cannot be proven; refusing slash relaunch',
        { sessionId },
      );
      throw new SdkError(
        'Cannot relaunch a legacy child without phase evidence',
      );
    }
    const slashRoutingId = (config.tabId ??
      config.sessionConfig?.tabId ??
      sessionId) as string;
    // The live level of the tab is the user's change or the level the child
    // runs at now: it stays. With no live record the shared rule decides.
    const slashLive = this.sessionLifecycle.find(sessionId as string);
    const slashPlan = this.planRestoredLimit(
      slashCanonicalId,
      slashMetadata,
      slashRoutingId,
      slashLive?.permissionLevel,
    );
    started.lease = this.installRestoredLease(
      slashRoutingId,
      slashCanonicalId,
      // A child that stays at a live yolo has no limit.
      slashLive?.permissionLevel === 'yolo'
        ? { level: slashPlan.level, policy: undefined }
        : slashPlan,
    );
    // A limited policy under the tab id of the live record means a limited
    // child too, when the caller gave another routing id.
    const slashLimited =
      slashLive?.tabId !== undefined &&
      this.unattendedPolicies?.get(slashLive.tabId)?.limitedByChild === true;
    const slashLevel =
      slashPlan.level !== undefined || slashLimited
        ? (slashLive?.permissionLevel ?? slashPlan.level ?? 'ask')
        : undefined;
    const relaunchPhase = slashPhase?.success
      ? slashPhase.data
      : this.phaseBySession.get(sessionId as string);
    const slashBotId = sessionBotId(slashMetadata);
    const slashWorkspaceId = blankToUndefined(sessionConfig?.workspaceId)
      ? undefined
      : blankToUndefined(slashMetadata?.workspaceId);
    const slashSessionConfig =
      slashWorkspaceId || (slashBotId && !sessionConfig?.botId)
        ? {
            ...sessionConfig,
            ...(slashWorkspaceId ? { workspaceId: slashWorkspaceId } : {}),
            ...(slashBotId && !sessionConfig?.botId
              ? { botId: slashBotId }
              : {}),
          }
        : sessionConfig;
    const {
      sdkQuery,
      initialModel,
      activityWatchdog,
      onMessage,
      onStreamEnd,
      beforeLiveStatsDispose,
      sessionToken,
      usageCostSource,
      accountingAuthEnv,
      capacityRoute,
    } = await this.sessionLifecycle.executeSlashCommandQuery(
      sessionId,
      command,
      {
        phase: relaunchPhase,
        // A limited child keeps its level; it never takes the global one. The
        // resolver is for an ordinary chat only.
        ...(slashLevel
          ? { permissionLevel: slashLevel }
          : config.resolvePermissionLevel
            ? { resolvePermissionLevel: config.resolvePermissionLevel }
            : {}),
        // A phase (child) relaunch never redelivers, whatever the caller asked.
        continuationRedelivery:
          config.continuationRedelivery === true && relaunchPhase === undefined,
        sessionConfig: slashSessionConfig,
        ...(config.botRunId !== undefined ? { botRunId: config.botRunId } : {}),
        mcpServerRunning: config.mcpServerRunning,
        enhancedPromptsContent: config.enhancedPromptsContent,
        onCompactionStart: this.callbacks.getCompactionStart(),
        onWorktreeCreated: this.callbacks.getWorktreeCreated(),
        onWorktreeRemoved: this.callbacks.getWorktreeRemoved(),
        pathToClaudeCodeExecutable:
          (providerProfile?.cliJsPath ?? this.runtimeState.getCliJsPath()) ||
          undefined,
        authEnvOverride: providerProfile?.authEnv,
        ...(config.readQueryReplacementBlocker
          ? { readQueryReplacementBlocker: config.readQueryReplacementBlocker }
          : {}),
        beforeRelaunch: async () => {
          prepared.run = await this.prepareStatsForRun(
            sessionId,
            config.sessionConfig?.projectPath,
          );
        },
      },
    );
    const launchedProviderId = blankToUndefined(
      providerProfile?.providerId ?? capacityRoute?.providerId ?? undefined,
    );
    if (launchedProviderId) {
      try {
        await this.metadataStore.updateProvider(sessionId, launchedProviderId);
      } catch (error) {
        // degradation-audit: reported — provider metadata is best effort after relaunch.
        this.logger.error(
          '[SdkAgentAdapter] Failed to update slash-command session provider',
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    }
    const preparedRun = prepared.run;
    if (preparedRun) {
      const runBilling = await this.runBillingMetadata(
        sessionId as string,
        accountingAuthEnv,
        launchedProviderId,
      );
      this.statsOwner.beginRun(
        sessionId as string,
        preparedRun.generation,
        sessionToken,
        preparedRun.candidate,
        { providerId: launchedProviderId, ...runBilling },
      );
    }

    this.notifyActivity(sessionId, 'user');

    return this.streamTransformer.transform({
      sdkQuery,
      sessionId,
      initialModel,
      runToken: sessionToken,
      usageCostSource,
      accountingAuthEnv,
      capacityRoute,
      statsGeneration: preparedRun?.generation ?? null,
      onSessionIdResolved: this.callbacks.getSessionIdResolved(),
      onResultStats: this.wrapResultStatsForActivity(
        sessionId,
        sessionToken,
        this.callbacks.getResultStats(),
      ),
      onLiveStats: this.wrapLiveStatsForBudget(this.callbacks.getLiveStats()),
      onTurnEnd: this.releaseTurnOnResult(sessionId, sessionToken),
      turnIdentity: {
        takeAtResult: (result) =>
          this.sessionLifecycle.takeResultClientMessageId(sessionId, result),
        wasLastResultInterruptedLate: () =>
          this.sessionLifecycle.wasLastResultInterruptedLate(sessionId),
        takeInterruptRetirement: () =>
          this.sessionLifecycle.takeInterruptRetirement(sessionId),
        takeDisplacedRetirement: () =>
          this.sessionLifecycle.takeDisplacedRetirement(sessionId),
        subscribeRetirement: (wake) =>
          this.sessionLifecycle.subscribeRetirement(sessionId, wake),
      },
      ...this.budgetStreamCallbacks(sessionId, sessionToken),
      tabId: config.tabId,
      activityWatchdog,
      ...this.rememberStreamTap(
        sdkQuery,
        sessionId,
        {
          onMessage,
          onStreamEnd,
          beforeLiveStatsDispose,
        },
        capacityRoute?.kind === 'native',
      ),
    });
  }

  async interruptCurrentTurn(
    sessionId: SessionId,
    cause?: TurnStopCause,
  ): Promise<boolean> {
    this.logger.info(
      `[SdkAgentAdapter] Interrupting current turn: ${sessionId}`,
    );
    return this.sessionLifecycle.interruptCurrentTurn(sessionId, cause);
  }

  /**
   * Stop (`chat:abort`), `/clear` and the dead-record cleanups before a resume
   * or slash command. The record is torn down but the conversation goes on
   * under the same SDK id, so the session budget is NOT released here: its
   * stage and compactions must survive a Stop. Only a real end releases it (`endSession`,
   * a token-matched stream-exit end, dispose).
   */
  async interruptSession(
    sessionId: SessionId,
    cause: SessionEndCause = 'unknown',
  ): Promise<void> {
    this.logger.info(`[SdkAgentAdapter] Interrupting session: ${sessionId}`);
    this.flushPendingUserActivityFor(sessionId);
    const keys = this.exclusiveSessionKeys(
      this.sessionKeys(sessionId),
      this.sessionLifecycle.find(sessionId),
    );
    const statsLeases = this.captureStatsLeases(keys);
    const restoredLeases = this.leasesFor(keys);
    this.settleBudgetTurn(keys);
    // The lease stays when this call ran no teardown (see `endSession`).
    let outcome: EndSessionOutcome | undefined;
    try {
      outcome = await this.sessionLifecycle.endSession(sessionId, cause);
    } finally {
      if (outcome !== 'already-ended') this.releaseLeases(restoredLeases);
    }
    this.releaseStatsOwners(statsLeases);
  }

  async forkSession(
    sessionId: SessionId,
    upToMessageId?: string,
    title?: string,
    kind?: 'rewind' | 'branch',
    anchorHint?: MessageAnchorHint,
  ): Promise<ForkSessionResult> {
    if (!this.initialized) {
      throw this.notInitializedError();
    }
    return this.forkService.forkSession({
      sessionId,
      upToMessageId,
      anchorHint,
      title,
      kind,
    });
  }

  async rewindFiles(
    sessionId: SessionId,
    userMessageId: string,
    dryRun?: boolean,
    anchorHint?: MessageAnchorHint,
  ): Promise<RewindFilesResult> {
    if (!this.initialized) {
      throw this.notInitializedError();
    }
    return this.forkService.rewindFiles({
      sessionId,
      userMessageId,
      anchorHint,
      dryRun,
    });
  }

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
    source: PermissionChangeSource = 'user',
  ): Promise<void> {
    await this.sessionLifecycle.setSessionPermissionLevel(sessionId, level);
    const applied = LEVEL_FROM_SDK_MODE[level] ?? 'ask';
    this.unattendedPolicies?.notifyLevelChange(sessionId, applied, source);
    if (source !== 'user') return;
    await this.recordUserPermissionLevel(sessionId, applied);
  }

  /**
   * Stores the level that the user set in the tab of a child, so it wins on
   * each later start. The store ignores a session that is not a child. A store
   * error is logged only: the live change already applies. Call it for a user
   * change only, never for a rollback or a change by a model.
   */
  async recordUserPermissionLevel(
    sessionId: SessionId,
    level: PermissionLevel,
  ): Promise<void> {
    try {
      await this.restoreUserPermissionLevel(sessionId, level);
    } catch (error: unknown) {
      // degradation-audit: reported - the live level applies; only its persistence failed.
      this.logger.warn(
        '[SdkAgentAdapter] Could not store the permission level the user set in a child session',
        {
          sessionId: this.storedSessionId(sessionId),
          error: error instanceof Error ? error.message : String(error),
        },
      );
    }
  }

  /** The stored level that the user set in the tab of a child, if any. */
  async readUserPermissionLevel(
    sessionId: SessionId,
  ): Promise<PermissionLevel | undefined> {
    const pendingTab = this.tabWithoutSdkId(sessionId);
    return pendingTab
      ? this.pendingUserLevels.get(pendingTab)
      : this.metadataStore.getChildUserLevel(this.storedSessionId(sessionId));
  }

  /**
   * Puts back a level that `readUserPermissionLevel` returned; `undefined`
   * clears it. Rejects when the store fails.
   */
  async restoreUserPermissionLevel(
    sessionId: SessionId,
    level: PermissionLevel | undefined,
  ): Promise<void> {
    const pendingTab = this.tabWithoutSdkId(sessionId);
    if (!pendingTab) {
      await this.metadataStore.setChildUserLevel(
        this.storedSessionId(sessionId),
        level,
      );
      return;
    }
    // No SDK id yet, so no stored record: the first write carries the level.
    if (level) this.pendingUserLevels.set(pendingTab, level);
    else this.pendingUserLevels.delete(pendingTab);
  }

  private tabWithoutSdkId(sessionId: SessionId): string | undefined {
    const record = this.sessionLifecycle.find(sessionId as string);
    return record && !record.realSessionId ? record.tabId : undefined;
  }

  private storedSessionId(sessionId: SessionId): string {
    return (
      this.sessionLifecycle.find(sessionId as string)?.realSessionId ??
      (sessionId as string)
    );
  }

  /**
   * Active session IDs, most-recently-active first. Used by the autopilot
   * toggle to target the session the user is interacting with when the
   * frontend does not supply an explicit sessionId.
   */
  getActiveSessionIds(): SessionId[] {
    return this.sessionLifecycle.getActiveSessionIds();
  }

  async setSessionModel(sessionId: SessionId, model: string): Promise<void> {
    return this.sessionLifecycle.setSessionModel(sessionId, model);
  }

  async setSessionEffort(
    sessionId: SessionId,
    effort: EffortLevel | undefined,
  ): Promise<void> {
    return this.sessionLifecycle.setSessionEffort(sessionId, effort);
  }

  private resolveActivityIds(sessionId: SessionId): {
    sessionId: string;
    workspaceRoot: string;
  } {
    const rec = this.sessionLifecycle.find(sessionId as string);
    const resolvedSessionId = rec?.realSessionId ?? (sessionId as string);
    const workspaceRoot = rec?.config?.projectPath ?? '';
    return { sessionId: resolvedSessionId, workspaceRoot };
  }

  /**
   * Billing attribution of one Claude run, settled once before its first turn
   * (issue #1583), from the run's own captured auth env, never the ambient
   * login. A direct Anthropic route carrying an API key bills per token; a
   * subscription-priced provider is covered by its plan; anything else stays
   * unset, which the spend ledger ignores exactly as before. The owner is
   * resolved only for an API-key run, and never fails or stalls the launch.
   *
   * A named Claude account owns the run first; a key with no account (issue
   * #1727 — e.g. a bare `ANTHROPIC_API_KEY`) still gets a stable owner from
   * the run's own captured key itself, so its spend is not silently dropped.
   */
  private async runBillingMetadata(
    sessionId: string,
    authEnv: Readonly<AuthEnv> | undefined,
    providerId: string | undefined,
  ): Promise<{ billingMode?: 'subscription' | 'api-key'; ownerKey?: string }> {
    const apiKey = authEnv?.ANTHROPIC_API_KEY?.trim();
    if (authEnv && apiKey && isDirectAnthropic(authEnv)) {
      const ownerKey =
        (await this.resolveRunOwnerKey(sessionId)) ??
        this.resolveApiKeyOwnerKey(apiKey);
      return ownerKey === undefined
        ? { billingMode: 'api-key' }
        : { billingMode: 'api-key', ownerKey };
    }
    return isSubscriptionCoveredProvider(providerId)
      ? { billingMode: 'subscription' }
      : {};
  }

  /** The run's owner key, or `undefined` when unknown, failed or too slow. */
  private async resolveRunOwnerKey(
    sessionId: string,
  ): Promise<string | undefined> {
    if (!this.ownerResolver) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const owner = await Promise.race([
        this.ownerResolver.ownerForSession(sessionId),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), RUN_OWNER_RESOLVE_TIMEOUT_MS);
        }),
      ]);
      // An unknown owner is keyed per session; attributing spend to it would
      // only scatter rows no reader can find.
      return owner && owner.identityKind !== 'unknown' ? owner.key : undefined;
    } catch (error: unknown) {
      // degradation-audit: reported - the run still launches; only its spend
      // ledger attribution is skipped, and the failure is logged here.
      this.logger.warn(
        '[SdkAgentAdapter] Run owner unresolved; API-key spend not attributed',
        {
          kind: error instanceof Error ? error.name : 'unknown',
        },
      );
      return undefined;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /**
   * The run's own captured key's owner (issue #1727), for a run with no
   * named Claude account. Hashes the key already in hand, never a
   * secret-store re-read: an env-var-only key, or one rotated after this
   * run started, still gets the owner it actually billed with. A salted
   * fingerprint of the key, never the key itself; `undefined` when
   * unresolvable, which leaves the run unattributed exactly as before this
   * owner existed. Synchronous (no I/O), so it needs no timeout bound of
   * its own.
   */
  private resolveApiKeyOwnerKey(apiKey: string): string | undefined {
    if (!this.ownerResolver?.ownerForCredential) return undefined;
    try {
      const owner = this.ownerResolver.ownerForCredential(
        ANTHROPIC_DIRECT_PROVIDER_ID,
        apiKey,
      );
      return owner.identityKind === 'credential' ? owner.key : undefined;
    } catch (error: unknown) {
      // degradation-audit: reported - the run still launches; only its spend
      // ledger attribution is skipped, and the failure is logged here.
      this.logger.warn(
        '[SdkAgentAdapter] API-key owner unresolved; spend not attributed',
        { kind: error instanceof Error ? error.name : 'unknown' },
      );
      return undefined;
    }
  }

  private notifyActivity(
    sessionId: SessionId,
    role: 'user' | 'assistant',
    workspaceRootOverride?: string,
    timestamp: number = Date.now(),
  ): void {
    try {
      const ids = this.resolveActivityIds(sessionId);
      this.activityRegistry.notifyAll({
        sessionId: ids.sessionId,
        workspaceRoot: workspaceRootOverride ?? ids.workspaceRoot,
        role,
        timestamp,
      });
    } catch (err: unknown) {
      this.logger.warn(
        '[SdkAgentAdapter] activity notify failed',
        err instanceof Error ? err : new Error(String(err)),
      );
    }
  }

  /**
   * Hold a NEW session's first user activity instead of publishing it.
   *
   * `startChatSession` reports that activity before the SDK's system `init`
   * message has arrived, so no real session id is bound yet and
   * `resolveActivityIds` can only answer with the tabId. Publishing it there
   * armed consumer state — memory/skill trigger timers and their SQLite work
   * queues — under the tabId, while teardown always resolves
   * `realSessionId ?? tabId` (`SessionControlService.endSession`) and so cleared
   * under the SDK UUID. State was armed under one key and torn down under
   * another, on the first turn only, which is why it presented as intermittent
   * (TASK_2026_296).
   *
   * Note the two ids are shape-indistinguishable — a tabId is a UUID v4
   * (`TabId.create()`), so `SessionId.validate(tabId)` is true and no consumer
   * can detect the wrong id by inspection. Prevention at the emitter is the
   * only fix available.
   *
   * Buffering changes ONLY the id: the role, the workspace root and the
   * original timestamp are preserved, and the activity is published exactly
   * once — by `flushPendingUserActivity` when the id resolves, or by the
   * teardown flush under the tabId if it never does, which keeps both ends of
   * the lifecycle on the same key.
   */
  private recordPendingUserActivity(
    trackingId: SessionId,
    workspaceRoot: string,
  ): void {
    // A second start on the same tab without an intervening teardown would
    // otherwise drop the earlier turn's activity; publish it before the slot
    // is replaced. Nothing is buffered in the common case, so this is a no-op.
    this.flushPendingUserActivity(trackingId as string);
    this.pendingUserActivity.set(trackingId as string, {
      workspaceRoot,
      timestamp: Date.now(),
    });
  }

  /**
   * Publish the activity buffered for `tabId`, if any, under whichever id is
   * canonical now. The entry is removed BEFORE the notification so a
   * re-entrant subscriber cannot trigger a second emission — this is the
   * exactly-once guarantee the buffer exists to provide.
   */
  private flushPendingUserActivity(tabId: string): void {
    const pending = this.pendingUserActivity.get(tabId);
    if (!pending) {
      return;
    }
    this.pendingUserActivity.delete(tabId);
    this.notifyActivity(
      tabId as SessionId,
      'user',
      pending.workspaceRoot,
      pending.timestamp,
    );
  }

  /**
   * Teardown-side flush for a single session. Callers hold whichever id they
   * were given — tabId or SDK UUID — so resolve the record back to its tabId,
   * which is the key the buffer uses.
   */
  private flushPendingUserActivityFor(sessionId: SessionId): void {
    if (this.pendingUserActivity.size === 0) {
      return;
    }
    const rec = this.sessionLifecycle.find(sessionId as string);
    this.flushPendingUserActivity(rec?.tabId ?? (sessionId as string));
  }

  /**
   * Teardown-side flush for the bulk paths, which end every live session at
   * once. Runs BEFORE `disposeAllSessions` so each record is still present to
   * canonicalise against.
   */
  private flushAllPendingUserActivity(): void {
    for (const tabId of Array.from(this.pendingUserActivity.keys())) {
      this.flushPendingUserActivity(tabId);
    }
  }

  /** The publisher admits only current owner generations. A query may still
   * outlive its root turn (background agents) or be replaced on the same tab. */
  private budgetStreamCallbacks(ownerId: SessionId, token: string) {
    const current = () => {
      const record = this.sessionLifecycle.find(ownerId as string);
      return record && record.token === token ? record : undefined;
    };
    const active = () => {
      const record = current();
      return record?.turnInFlight &&
        !record.ending &&
        !record.abortController.signal.aborted
        ? record
        : undefined;
    };
    return {
      onBudgetUsage: (snapshot: SessionStatsEntry) => {
        const record = active();
        if (
          !record ||
          (record.realSessionId && record.realSessionId !== snapshot.sessionId)
        )
          return;
        this.sessionBudget.observeInTurn(snapshot);
      },
      onBudgetToolUses: (id: SessionId, ids: readonly string[]) => {
        const record = active();
        if (!record || (record.realSessionId ?? ownerId) !== id) return;
        this.sessionBudget.observeToolUses(id, ids);
      },
      onCompactBoundary: (id: SessionId) => {
        const record = active();
        if (record)
          this.recordBudgetCompaction(
            (record.realSessionId ?? id) as SessionId,
          );
      },
      onBudgetStreamEnd: () => {
        const record = current();
        if (record) {
          const key = record.realSessionId ?? ownerId;
          this.settleBudgetTurn(this.exclusiveSessionKeys([key], record));
        }
      },
    };
  }

  private wrapResultStatsForActivity(
    sessionId: SessionId,
    token: string,
    inner: ResultStatsCallback | undefined,
  ): ResultStatsCallback {
    return (stats) => {
      this.notifyActivity(sessionId, 'assistant');
      // The budget keys by `stats.sessionStats.sessionId` (the real SDK id),
      // never by this wrapper's id, which is the tracking id for a new session.
      // A late result may update accounting, but must not withdraw a notice
      // from the next turn while that turn is still running.
      const record = this.sessionLifecycle.find(sessionId as string);
      const budget =
        record &&
        (record.token !== token ||
          (record.lastResultWasInterruptedLate && record.turnInFlight))
          ? undefined
          : this.observeBudget(stats.sessionStats);
      if (inner) {
        // The payload keeps the IDENTICAL `sessionStats` reference. `undefined`
        // means a degraded/no-update observation and preserves the UI card;
        // `null` is the explicit no-state marker.
        inner(budget === undefined ? stats : { ...stats, budget });
      }
    };
  }

  /**
   * Feed each in-turn estimate to the budget's display-only stage
   * (`observeLive`, never `observe`), then the host callback with that stage
   * as `liveBudgetStage`: omitted when the budget reports no change
   * (`undefined`), set for `null` (clear) or a stage. Installed even without a
   * host callback so every host feeds the budget. A budget throw is WARNed
   * once, omits the field and never withholds the payload from the host.
   */
  private wrapLiveStatsForBudget(
    inner: LiveStatsCallback | undefined,
  ): LiveStatsCallback {
    return (payload) => {
      let liveBudgetStage: SessionStatsLivePayload['liveBudgetStage'];
      try {
        liveBudgetStage = this.sessionBudget.observeLive(payload.sessionStats);
      } catch (error: unknown) {
        if (!this.budgetObserveLiveWarned) {
          this.budgetObserveLiveWarned = true;
          this.logger.warn(
            '[SdkAgentAdapter] Session budget live observe failed; the estimate is published without it',
            error instanceof Error ? error : new Error(String(error)),
          );
        }
      }
      // Returned so the publisher still sees an async host failure.
      return inner?.(
        liveBudgetStage === undefined
          ? payload
          : { ...payload, liveBudgetStage },
      );
    };
  }

  /**
   * Feed one result snapshot to the session budget. A throw never reaches the
   * result-stats broadcast: it is WARNed once and the payload goes out as it
   * would without a budget.
   */
  private observeBudget(
    snapshot: SessionStatsEntry | undefined,
  ): SessionBudgetState | null | undefined {
    let budget: SessionBudgetState | null | undefined;
    try {
      budget = this.sessionBudget.observe(snapshot);
    } catch (error: unknown) {
      if (!this.budgetObserveWarned) {
        this.budgetObserveWarned = true;
        this.logger.warn(
          '[SdkAgentAdapter] Session budget observe failed; stats are published without a budget',
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    }
    return budget;
  }

  /**
   * `StreamTransformer.onCompactBoundary`: one main-loop compaction for the
   * session budget's handoff trigger. Never throws into the stream.
   */
  private readonly recordBudgetCompaction = (sessionId: SessionId): void => {
    try {
      const keys = this.sessionKeys(sessionId);
      const sample = keys
        .map((key) => this.pendingBudgetCompactions.get(key))
        .find((entry) => entry !== undefined) ?? {
        postCompactionContextTokens: null,
        effectiveAutoCompactWindowTokens: null,
      };
      for (const key of keys) this.clearPendingBudgetCompaction(key);
      this.sessionBudget.recordCompaction(sessionId as string, sample);
    } catch (error: unknown) {
      this.logger.warn(
        `[SdkAgentAdapter] Session budget could not record a compaction for ${sessionId}`,
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  };

  private clearPendingBudgetCompaction(key: string): void {
    const sample = this.pendingBudgetCompactions.get(key);
    if (!sample) return;
    for (const [alias, entry] of this.pendingBudgetCompactions) {
      if (entry === sample) this.pendingBudgetCompactions.delete(alias);
    }
  }

  /**
   * Release the streaming pump's turn claim on the SDK `result` message, so a
   * follow-up that arrived mid-turn — and was therefore HELD rather than handed
   * to the SDK, where it would have been dropped — is sent now (TASK_2026_294).
   */
  private releaseTurnOnResult(sessionId: SessionId, token: string): () => void {
    return () => {
      this.sessionLifecycle.onTurnTerminal(sessionId, false, token);
    };
  }
}
