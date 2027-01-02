/**
 * SessionQueryExecutor — owner of the SDK-query orchestration body.
 *
 * Extracted `executeQuery` (originally lines 725–961, ~300 LOC) out of
 * `SessionLifecycleManager` into this stateless coordinator. The executor:
 *   - creates the AbortController (the load-bearing identity preserved end-to-
 *     end through registration, queryFn options, and the returned result),
 *   - pre-registers the session via Registry,
 *   - seeds the message queue with the initial prompt,
 *   - calls SdkModuleLoader → SdkQueryOptionsBuilder → SDK queryFn,
 *   - connects streamInput when `isResume`,
 *   - records the resulting SDK Query on the Registry,
 *   - rolls back the orphan registration on init failure (Registry.removeSessionOnly).
 *
 * Plain class — NOT @injectable, NOT registered with tsyringe. Constructed
 * eagerly by the facade.
 *
 * Note: `executeSlashCommandQuery` lives on the facade (NOT here) to avoid a
 * `QueryExecutor → Control` forward dependency. The facade orchestrates the
 * end-then-execute sequence directly.
 */

import type { Logger } from '@ptah-extension/vscode-core';
import { NamedAdmissionSettlements } from './named-admission-settlements';
import { randomUUID } from 'node:crypto';
import type {
  ClaudeAccountNamedRoute,
  ClaudeAccountNamedResolvedResourceContext,
  ClaudeAccountRunReservation,
  ClaudeCertifiedLaunchContext,
  ClaudeLaunchBoundary,
  ClaudeLaunchBoundaryOutcome,
  ProviderAccountAdmissionPort,
  ProviderAccountPortRefusal,
} from '@ptah-extension/auth-providers-tokens';
import type {
  ProviderAccountBinding,
  ProviderAccountIdentityEvidence,
  ProviderAccountSelection,
} from '@ptah-extension/shared';
import type {
  AccountInfo,
  QueryFunction,
} from '../../types/sdk-types/claude-sdk.types';
import type { SessionMetadata } from '../../session-metadata-store';
import { getSessionBotMarker } from './bot-send-admission';
import type { NamedAccountQueryHandle } from '../sdk-query-runner.service';
import type { SubagentToolStartCallbackRegistry } from '../subagent-tool-start-callback-registry';
import { SubagentStartTap } from './subagent-start-tap';
import {
  buildNamedAccountBootstrapOptions,
  namedActualLaunch,
} from '../sdk-query-options-builder';
import {
  ClaudeCertifiedLaunchRefusal,
  assertCertifiedLaunch,
  claudePersonalLoginCheck,
  claudePersonalLoginPassed,
  claudeVersionIdentity,
} from '../claude-certified-launch';
import { claudeIdentityReference } from '../claude-identity-reference';
import { withNamedAccountToolGate } from '../named-account-prompt-gate';
import type {
  ISdkPermissionHandler,
  AuthEnv,
  EffectiveCapabilitySet,
  ICapabilityResolver,
} from '@ptah-extension/shared';
import {
  ANTHROPIC_DIRECT_PROVIDER_ID,
  CLAUDE_CLI_PROVIDER_ID,
  isDirectAnthropic,
  getAllAnthropicProviders,
  OPENROUTER_PROXY_TOKEN_PLACEHOLDER,
  NAMED_ACCOUNT_ADMISSION_BUDGET_MS,
  formatActivityOverdue,
  formatSessionOverdue,
  type ContextCapacityRoute,
} from '@ptah-extension/shared';
import type { UsageCostSource } from '../../session-stats/session-stats-owner.service';

import {
  SDKUserMessage,
  Options,
  type SDKMessage,
} from '../../types/sdk-types/claude-sdk.types';
import type { CompactionCoordinator } from '../compaction/compaction-coordinator';
import type { CompactionSessionClass } from '../compaction/compaction-state.types';
import type {
  ContextUsageReading,
  IContextUsagePort,
} from '../compaction/context-usage.port';
import type { SubagentBudgetMonitor } from '../compaction/subagent-budget-monitor';
import { MainRequestTracker } from '../compaction/idle/idle-request-tracker';
import type { IdleCompactionSignals } from '../compaction/idle/idle-compaction.types';
import type { AgentNoticeCallbackRegistry } from '../agent-notice-callback-registry';
import type { SdkModuleLoader } from '../sdk-module-loader';
import {
  hasApiCredential,
  resolveSessionCapabilityPolicy,
  type SdkQueryOptionsBuilder,
} from '../sdk-query-options-builder';
import type { SdkMessageFactory } from '../sdk-message-factory';
import type {
  ExecuteQueryConfig,
  ExecuteQueryResult,
  Query,
} from '../session-lifecycle-manager';
import type {
  SessionRecord,
  SessionRegistry,
} from './session-registry.service';
import type { SessionUsageSink } from '@ptah-extension/platform-core';
import { FirstCallMetricsTap } from './first-call-metrics';
import { isSubagentMessage, notifyRootBoundary } from './root-quiet';
import {
  classifyInterruptedResult,
  type ResultUserMessageIdentity,
} from './interrupted-result';
import type { SessionStreamPump } from './session-stream-pump.service';
import { resolveSdkPermissionMode } from '../../permission/sdk-permission-mode';
import type { SdkQueryRunner } from '../sdk-query-runner.service';
import {
  NoActivityWatchdog,
  ProviderTurnEndError,
  noActivityWindowMs,
} from '../no-activity-watchdog';
import {
  SDK_DEFAULT_FIRST_BYTE_TIMEOUT_MS,
  sdkFirstByteTimeoutMs,
} from '../build-safe-env';
import type { HarnessPolicySync } from '../../harness/harness-policy-sync';
import {
  buildHostPermissionDenyMessage,
  type PermissionDecisionOrigin,
} from '../../system-abort-permission-message';
import {
  CRON_APPROVAL_FAILED_MESSAGE,
  CRON_APPROVAL_HOOK_MATCHER,
  CRON_APPROVAL_TIMEOUT_MESSAGE,
} from '../../permission/cron-approval-gate';
import {
  GATEWAY_APPROVAL_FAILED_MESSAGE,
  GATEWAY_APPROVAL_HOOK_MATCHER,
  GATEWAY_APPROVAL_TIMEOUT_MESSAGE,
} from '../../permission/gateway-approval-gate';
import {
  recordAbortSafely,
  type PermissionDisposition,
} from './false-cancellation-guard';
import { resolveCliDebugFile } from './cli-debug-file';
import { bindRemoteQuery, readRemoteQuery } from '../../remote-admission';
import { SdkError } from '../../errors';

const HOST_PERMISSION_ORIGINS: readonly PermissionDecisionOrigin[] = [
  'host-timeout',
  'host-teardown',
  'host-disposal',
  'host-delivery-failed',
];

function permissionDenial(
  toolName: string,
  decision: { message: string; interrupt?: boolean; origin?: unknown },
): { disposition: PermissionDisposition; origin: string } | undefined {
  // The SDK's legacy return value carries host origin in the formatted message.
  // Compare the templates without recording the message or any user text.
  const origin =
    HOST_PERMISSION_ORIGINS.find((value) => decision.origin === value) ??
    HOST_PERMISSION_ORIGINS.find(
      (value) =>
        decision.message === buildHostPermissionDenyMessage(toolName, value),
    );
  if (origin) return { disposition: 'host-cancel', origin };

  if (
    decision.interrupt ||
    decision.message.startsWith(
      `Permission denied by user for tool "${toolName}". The user reviewed this tool call and explicitly chose to deny it.`,
    )
  )
    return { disposition: 'user-deny', origin: 'user-response' };

  if (
    toolName === 'AskUserQuestion' &&
    decision.message === 'Question request was aborted'
  ) {
    return { disposition: 'host-cancel', origin: 'question-aborted' };
  }
  if (
    decision.message === CRON_APPROVAL_TIMEOUT_MESSAGE ||
    decision.message === GATEWAY_APPROVAL_TIMEOUT_MESSAGE
  ) {
    return { disposition: 'host-cancel', origin: 'approval-hook-timeout' };
  }
  if (
    decision.message === CRON_APPROVAL_FAILED_MESSAGE ||
    decision.message === GATEWAY_APPROVAL_FAILED_MESSAGE
  ) {
    return { disposition: 'host-cancel', origin: 'approval-hook-failed' };
  }
  return undefined;
}

/**
 * Classify who is authoritative for a query's dollars from its effective
 * auth route (TASK_2026_533).
 *
 * The SDK's `total_cost_usd` / `modelUsage[].costUSD` are priced by the CLI
 * for the endpoint it believes it is calling. On the native SDK-priced route
 * (no base URL, or the first-party API host) those figures are the provider's
 * own: `'reported'`. On a translated or custom endpoint the CLI prices a model
 * it does not bill, so its dollars are not authoritative: `'unreported'`, and
 * every model is priced from the rate card by its own id. This classifies
 * cost authority from the route; it never branches on a provider or model
 * name.
 */
export function classifyUsageCostSource(authEnv: AuthEnv): UsageCostSource {
  return isDirectAnthropic(authEnv) ? 'reported' : 'unreported';
}

/** Capacity identity only: never infer authority from a hostname substring. */
export function resolveCapacityRoute(authEnv: AuthEnv): ContextCapacityRoute {
  if (isDirectAnthropic(authEnv)) {
    return Object.freeze({
      kind: 'native',
      providerId: hasApiCredential(authEnv)
        ? ANTHROPIC_DIRECT_PROVIDER_ID
        : CLAUDE_CLI_PROVIDER_ID,
    });
  }
  let providerId: string | null = null;
  try {
    const route = new URL(authEnv.ANTHROPIC_BASE_URL?.trim() ?? '');
    if (
      (route.protocol === 'http:' || route.protocol === 'https:') &&
      !route.username &&
      !route.password
    ) {
      const local = ['127.0.0.1', 'localhost', '[::1]'].includes(
        route.hostname,
      );
      if (local && !route.search && !route.hash && route.pathname === '/') {
        switch (authEnv.ANTHROPIC_AUTH_TOKEN) {
          case OPENROUTER_PROXY_TOKEN_PLACEHOLDER:
            providerId = 'openrouter';
            break;
        }
      }
      if (!providerId) {
        const matches = getAllAnthropicProviders().filter((provider) => {
          if (!provider.baseUrl) return false;
          try {
            return new URL(provider.baseUrl).href === route.href;
          } catch {
            // degradation-audit: optional-capability - an invalid user-defined
            // endpoint supplies no capacity evidence.
            return false;
          }
        });
        if (matches.length === 1) providerId = matches[0].id;
      }
    }
  } catch {
    // degradation-audit: optional-capability - an invalid/custom route stays
    // usable by the query; it only leaves capacity unknown.
  }
  return Object.freeze({ kind: 'proxy', providerId });
}

/** The coordinator surface the executor drives (TASK_2026_597 A8). */
export type CompactionCoordinatorSink = Pick<
  CompactionCoordinator,
  | 'register'
  | 'unregister'
  | 'getState'
  | 'onStatusCompacting'
  | 'onCompactBoundary'
  | 'onTurnEnd'
  | 'onContextUsage'
>;

/** The subagent budget monitor surface the executor drives (TASK_2026_597 28b). */
export type SubagentBudgetSink = Pick<
  SubagentBudgetMonitor,
  | 'observe'
  | 'recordTaskStarted'
  | 'recordTaskTerminal'
  | 'release'
  | 'currentSessionId'
  | 'getAgentBudgetState'
>;

/** True when a message's content carries at least one block of `blockType`. */
function hasContentBlock(
  message: SDKMessage & { type: 'assistant' | 'user' },
  blockType: 'tool_use' | 'tool_result',
): boolean {
  const content: unknown = message.message?.content;
  const blocks: unknown[] = Array.isArray(content) ? content : [];
  return blocks.some(
    (b) => (b as { type?: unknown } | null)?.type === blockType,
  );
}

/**
 * Compaction bookkeeping for one query run (TASK_2026_597 A8).
 *
 * Keyed on the real SDK session id, read from the main-loop messages: that is
 * the id the PreCompact/PostCompact hooks forward to the coordinator and the
 * id `endSession` hands to the session-end registry. It registers the session
 * on the first id it sees, feeds `status:'compacting'` and `compact_boundary`
 * to the coordinator, and at each main-loop `result` closes the turn and asks
 * the context-usage port for one reading. Every call is fail-open: a
 * coordinator or port failure writes one warn line and the turn goes on.
 */
class CompactionSessionTap {
  private sessionId: string | null = null;
  private readonly trackedIds = new Set<string>();
  private query: Query | null = null;
  private turn = 0;
  private capacityRoute?: ContextCapacityRoute;
  private readonly subagentIds = new Set<string>();
  private released = false;
  private readonly requestTracker = new MainRequestTracker(Date.now());
  constructor(
    private readonly logger: Logger,
    private readonly coordinator: CompactionCoordinatorSink | null,
    private readonly port: IContextUsagePort | null,
    private readonly sessionClass: CompactionSessionClass,
    /** Unique per query run, so a resumed run never reuses a cached turn read. */
    private readonly runToken: string,
    private readonly runOrder: number,
    /**
     * Session id → creation order of the run that bound it last, shared by
     * every run of the executor. `release` skips an id a newer run has bound.
     */
    private readonly runOwners: Map<string, number>,
    private readonly subagentMonitor: SubagentBudgetSink | null = null,
    private readonly idle: IdleCompactionSignals | null = null,
    private readonly nativeAnthropic = false,
    private readonly isBotSession: () => boolean = () => false,
  ) {}

  attachQuery(query: Query): void {
    this.query = query;
  }
  observe(
    message: SDKMessage,
    route?: ContextCapacityRoute,
  ): void | Promise<void> {
    this.capacityRoute = route;
    if (this.released) return;
    try {
      return this.handle(message);
    } catch (error: unknown) {
      // A malformed message must not break the stream loop that called us.
      this.warn('Compaction tap failed on a stream message', 'observe', error);
    }
  }

  private handle(message: SDKMessage): void | Promise<void> {
    // Child assistant reports can be text-only. Forward them before filtering
    // the parent stream for tool-use and tool-result blocks.
    if ('parent_tool_use_id' in message && message.parent_tool_use_id) {
      return this.feedSubagentMonitor(message);
    }
    const id =
      'session_id' in message && typeof message.session_id === 'string'
        ? message.session_id
        : '';
    if (id && id !== this.sessionId) this.bind(id);
    const sessionId = this.sessionId;
    if (sessionId === null) return;
    if (
      this.requestTracker.observe(message, Date.now()) === 'request-started'
    ) {
      this.guardIdle('request-started', (idle) =>
        idle.requestStarted(sessionId),
      );
    }
    if (message.type === 'rate_limit_event') {
      const status = message.rate_limit_info?.status;
      if (
        status === 'allowed' ||
        status === 'allowed_warning' ||
        status === 'rejected'
      ) {
        this.guardIdle('rate-limit', (idle) =>
          idle.rateLimit(sessionId, status),
        );
      }
    }
    if (message.type === 'system') {
      if (message.subtype === 'status' && message.status === 'compacting') {
        this.guard('status-compacting', (c) => c.onStatusCompacting(sessionId));
      } else if (message.subtype === 'compact_boundary') {
        const { pre_tokens, post_tokens } = message.compact_metadata;
        this.guard('compact-boundary', (c) =>
          c.onCompactBoundary(sessionId, {
            preTokens: pre_tokens,
            postTokens: post_tokens,
          }),
        );
        this.guardIdle('compact-boundary', (idle) =>
          idle.compactBoundary(
            sessionId,
            Number.isFinite(pre_tokens) ? pre_tokens : null,
          ),
        );
      } else if (message.subtype === 'task_started') {
        // A resumed run can start without a tool_use_id; the monitor resolves it from the task id.
        this.recordTaskStarted(
          message,
          message.tool_use_id,
          message.task_id,
          message.subagent_type,
          message.run_id,
          message.is_backgrounded,
        );
      } else if (message.subtype === 'task_notification') {
        // The SDK runtime can send 'killed' even though its types list 'stopped'.
        const status: string = message.status;
        const outcome = status === 'killed' ? 'stopped' : status;
        if (
          outcome === 'completed' ||
          outcome === 'stopped' ||
          outcome === 'failed'
        ) {
          const monitor = this.subagentMonitor;
          const id = monitor && this.monitorSessionId(message);
          if (monitor && id) {
            return monitor
              .recordTaskTerminal(
                id,
                message.task_id,
                outcome,
                message.run_id,
                message.tool_use_id,
                message.skip_transcript ? undefined : message.output_file,
              )
              .catch((error: unknown) =>
                this.warn(
                  'Subagent budget monitor failed to record a task outcome',
                  'subagent-task-terminal',
                  error,
                ),
              );
          }
        }
      }
    } else if (message.type === 'result') {
      this.feedSubagentMonitor(message);
      this.onTurnEnd(sessionId);
    } else if (
      (message.type === 'assistant' && hasContentBlock(message, 'tool_use')) ||
      (message.type === 'user' && hasContentBlock(message, 'tool_result'))
    ) {
      // The monitor reads a subagent's task from its spawning tool_use and
      // whether that call already returned (background) from the tool_result.
      this.feedSubagentMonitor(message);
    }
  }

  /**
   * A subagent message (or a main-loop message that may spawn one) goes to
   * the budget monitor under the session id the dispatcher and registry use,
   */
  private feedSubagentMonitor(message: SDKMessage): Promise<void> | undefined {
    const monitor = this.subagentMonitor;
    if (!monitor) return;
    const id = this.monitorSessionId(message);
    if (!id) return;
    return new Promise<void>((resolve) =>
      resolve(monitor.observe(id, message, this.capacityRoute)),
    ).catch((error: unknown) =>
      this.warn('Subagent budget monitor failed', 'subagent-budget', error),
    );
  }

  /**
   * The SDK's `task_started` gives the task id a subagent stop needs, keyed
   * by the spawning tool_use id. Recorded under the same session id as the
   * subagent's messages. Non-agent tasks go through too; the monitor never
   * matches their tool_use id to a subagent.
   */
  private recordTaskStarted(
    message: SDKMessage,
    toolUseId: string | undefined,
    taskId: string,
    subagentType: string | undefined,
    runId: string | undefined,
    background: boolean | undefined,
  ): void {
    const monitor = this.subagentMonitor;
    if (!monitor) return;
    const id = this.monitorSessionId(message);
    if (!id) return;
    try {
      monitor.recordTaskStarted(
        id,
        toolUseId,
        taskId,
        subagentType,
        runId,
        background,
      );
    } catch (error: unknown) {
      this.warn(
        'Subagent budget monitor failed to record a task start',
        'subagent-task-started',
        error,
      );
    }
  }

  /**
   * The session id the dispatcher and registry use for a message: its own
   * `session_id`, else the run's bound id. Tracked for release at session end.
   */
  private monitorSessionId(message: SDKMessage): string | null {
    const id =
      'session_id' in message && typeof message.session_id === 'string'
        ? message.session_id
        : this.sessionId;
    if (!id) return null;
    this.subagentIds.add(id);
    return id;
  }

  /**
   * Session end: drop every id this run tracked, plus the id a PostCompact
   * rekey moved each one to (FM-5: the stream can end before any message
   * carries the new id). An id a newer run has bound since is left to that
   * run (FM-9). Idempotent: the abort listener and the stream's `onStreamEnd`
   * (every stream teardown, normal end included — TASK_2026_614 D.2) both
   * call it.
   */
  release(reason: 'abort' | 'stream-end' = 'stream-end'): void {
    if (this.released) return;
    this.released = true;
    // Resolve before releasing: the monitor drops its aliases on release.
    const ids = new Set<string>();
    for (const id of [...this.trackedIds, ...this.subagentIds]) {
      ids.add(id);
      ids.add(this.currentId(id));
    }
    this.trackedIds.clear();
    this.subagentIds.clear();
    try {
      this.logger.debug(
        '[SessionQueryExecutor] Releasing idle query ownership',
        {
          reason,
          sessionIds: [...ids],
          runToken: this.runToken,
        },
      );
    } catch {
      // degradation-audit: optional-capability - logging failure must not skip release callbacks.
    }
    for (const id of ids) {
      const owner = this.runOwners.get(id);
      if (owner !== undefined && owner !== this.runOrder) continue;
      this.runOwners.delete(id);
      try {
        this.subagentMonitor?.release(id);
      } catch (error: unknown) {
        this.warn(
          'Subagent budget monitor failed on release',
          'release',
          error,
        );
      }
      this.guard('release', (c) => c.unregister(id));
      this.guardIdle('release', (idle) => idle.sessionReleased(id));
      try {
        this.port?.release(id);
      } catch (error: unknown) {
        this.warn('Context-usage port failed on release', 'release', error);
      }
    }
  }

  /**
   * The id `id` lives on as after the PostCompact rekeys so far. The monitor
   * records every rekey the hook handler reports; without a monitor, or when
   * it fails, the id is taken as current.
   */
  private currentId(id: string): string {
    const monitor = this.subagentMonitor;
    if (!monitor) return id;
    try {
      return monitor.currentSessionId(id);
    } catch (error: unknown) {
      this.warn('Subagent budget monitor failed on id lookup', 'rekey', error);
      return id;
    }
  }

  /**
   * A new id (first `init`, a fork, or a PostCompact rebind). When the hook
   * already moved the record to this id the coordinator knows it and the tap
   * only follows. The previous id stays tracked until release, so a rebind
   * that lands after this message still finds its source record.
   */
  private bind(id: string): void {
    this.sessionId = id;
    this.trackedIds.add(id);
    const owner = this.runOwners.get(id);
    if (owner === undefined || owner <= this.runOrder) {
      this.runOwners.set(id, this.runOrder);
    }
    this.guard('register', (c) => {
      if (c.getState(id) !== undefined) return;
      const state = c.register(id, this.sessionClass);
      this.logger.info(
        '[SessionLifecycle] Compaction coordinator tracking session',
        { sessionId: id, state },
      );
    });
    const isBot = this.isBotSession();
    this.guardIdle('session-bound', (idle) =>
      isBot
        ? idle.sessionBound(id, this.runToken, this.nativeAnthropic, true)
        : idle.sessionBound(id, this.runToken, this.nativeAnthropic),
    );
  }

  private onTurnEnd(sessionId: string): void {
    this.guard('turn-end', (c) => c.onTurnEnd(sessionId));
    this.turn += 1;
    const turnId = `${this.runToken}:${this.turn}`;
    this.guardIdle('turn-end', (idle) =>
      idle.turnEnded(
        sessionId,
        turnId,
        this.requestTracker.endTurn(Date.now()),
      ),
    );
    const port = this.port;
    const query = this.query;
    if (!port || !query) return;
    // The executor reads now; a synchronous throw becomes a rejection.
    new Promise<ContextUsageReading | undefined>((resolve) =>
      resolve(port.readAtTurnEnd(sessionId, turnId, query)),
    )
      .then((reading) => {
        const current = this.currentId(this.sessionId ?? sessionId);
        this.guardIdle('turn-context', (idle) =>
          idle.turnContext(current, turnId, reading?.totalTokens ?? null),
        );
        if (!reading || this.released) return;
        // A PostCompact during the read moved the record (and the port's
        // reading) to a new id: feed the id the session has now (FM-4).
        this.guard('context-usage', (c) => c.onContextUsage(current, reading));
      })
      .catch((error: unknown) =>
        this.warn('Context-usage port failed at turn end', 'turn-end', error),
      );
  }

  private guard(
    event: string,
    fn: (coordinator: CompactionCoordinatorSink) => unknown,
  ): void {
    if (!this.coordinator) return;
    try {
      fn(this.coordinator);
    } catch (error: unknown) {
      this.warn('Compaction coordinator failed', event, error);
    }
  }

  private guardIdle(
    event: string,
    fn: (idle: IdleCompactionSignals) => void,
  ): void {
    if (!this.idle) return;
    try {
      fn(this.idle);
    } catch (error: unknown) {
      this.warn('Idle compaction signal failed', event, error);
    }
  }

  private warn(text: string, event: string, error: unknown): void {
    this.logger.warn(`[SessionLifecycle] ${text}; the turn continues`, {
      event,
      sessionId: this.sessionId,
      error: error instanceof Error ? error.name : typeof error,
    });
  }
}

/** Token-only host boundary. No auth-providers implementation may be imported here.
 * resolveAccountBinding must require BOTH the authoritative SDK link and matching
 * metadata for a named session; an incomplete checkpoint is never resumable.
 */
export interface NamedAccountPersistencePort {
  resolveAccountBinding(
    sdkSessionId: string,
  ): Promise<ProviderAccountBinding | null>;
  commitRunBinding(
    route: ClaudeAccountNamedRoute,
    reservation: ClaudeAccountRunReservation,
    identity: ProviderAccountIdentityEvidence,
  ): Promise<ProviderAccountBinding>;
  attachSdkSession(request: {
    provider: string;
    sdkSessionId: string;
    runId: string;
    attachedAt: number;
  }): Promise<{
    status:
      | 'attached'
      | 'binding-absent'
      | 'session-linked-elsewhere'
      | 'run-linked-elsewhere';
  }>;
  saveAccountBound(
    metadata: SessionMetadata,
    binding: ProviderAccountBinding,
  ): Promise<void>;
  assertRouteCurrent(route: ClaudeAccountNamedRoute): Promise<void>;
  onAuthEpochChanged(
    listener: (route: ClaudeAccountNamedRoute) => void,
  ): () => void;
  /** Route revalidation and policy re-scan right before one SDK child starts. */
  checkLaunchBoundary(
    route: ClaudeAccountNamedRoute,
    launch: ClaudeCertifiedLaunchContext,
    boundary: ClaudeLaunchBoundary,
    signal: AbortSignal,
  ): Promise<ClaudeLaunchBoundaryOutcome>;
}

const NAMED_REFUSAL_SUMMARY = 'Named account admission could not be completed.';
/**
 * The fixed, log-safe step that refused a named admission (D76). It is held
 * beside the refusal, never on it, so the refusal the renderer receives keeps
 * exactly its `code` and `summary`.
 */
export type NamedRefusalReason =
  | 'expired'
  | 'step-timeout'
  | 'aborted'
  | 'resume-unproven'
  | 'admission-refused'
  | 'not-named'
  | 'launch-missing'
  | 'launch-cwd-mismatch'
  | 'launch-refused'
  | 'boundary-refused'
  | 'binding-mismatch'
  | 'identity-unproved'
  | 'identity-mismatch'
  | 'stream-ended'
  | 'init-unproven'
  | 'buffer-overflow'
  | 'state-missing'
  | 'route-conflict'
  | 'session-mismatch'
  | 'attach-conflict'
  | 'wrong-provider'
  | 'storage-unavailable'
  | 'project-path-invalid'
  | 'shutting-down'
  | 'remote-unsupported'
  | 'step-failed'
  | 'unclassified';

const refusalReasons = new WeakMap<object, NamedRefusalReason>();

/**
 * User-facing copy for the refusals the user can fix. Every other reason
 * keeps the fixed `NAMED_REFUSAL_SUMMARY`.
 */
const NAMED_REFUSAL_REASON_SUMMARIES: Partial<
  Record<NamedRefusalReason, string>
> = {
  'remote-unsupported':
    'Remote chat cannot use a named Claude account yet. Choose Existing Claude login.',
};

/** Fixed, path-free typed refusal. A refusal with no stated code is `identity-unproved`. */
export function namedAccountRefusal(
  code: ProviderAccountPortRefusal['code'] = 'identity-unproved',
  reason: NamedRefusalReason = 'unclassified',
): ProviderAccountPortRefusal {
  const refusal: ProviderAccountPortRefusal = {
    code,
    summary: NAMED_REFUSAL_REASON_SUMMARIES[reason] ?? NAMED_REFUSAL_SUMMARY,
  };
  refusalReasons.set(refusal, reason);
  return refusal;
}

function isNamedRefusal(error: unknown): error is ProviderAccountPortRefusal {
  return (
    typeof error === 'object' && error !== null && refusalReasons.has(error)
  );
}

/**
 * The reason a named refusal carries; a certified-launch refusal is
 * `launch-refused` and any other error a failed step (`step-failed`).
 */
export function namedRefusalReason(error: unknown): NamedRefusalReason {
  const reason =
    typeof error === 'object' && error !== null
      ? refusalReasons.get(error)
      : undefined;
  if (reason) return reason;
  return error instanceof ClaudeCertifiedLaunchRefusal
    ? 'launch-refused'
    : 'step-failed';
}

/** A fresh named refusal with the code and reason of the error it replaces. */
function rewrapNamedRefusal(error: unknown): ProviderAccountPortRefusal {
  return namedAccountRefusal(
    namedRefusalCode(error),
    namedRefusalReason(error),
  );
}

/**
 * The refusal code an error carries: a named refusal's or a certified-launch
 * refusal's own code. Any other error is an unclassified named-run failure,
 * `identity-unproved` (the `namedAccountRefusal` default), so no foreign
 * error field reaches a caller.
 */
function namedRefusalCode(error: unknown): ProviderAccountPortRefusal['code'] {
  if (isNamedRefusal(error) || error instanceof ClaudeCertifiedLaunchRefusal)
    return error.code;
  return 'identity-unproved';
}

/** Init key sources a certified named child may report. */
const CERTIFIED_INIT_KEY_SOURCES: ReadonlySet<string> = new Set([
  'none',
  'oauth',
]);

/**
 * Post-init tripwire and identity: the running child must use a personal
 * claude.ai login (`claudePersonalLoginCheck`: no API key source, first-party
 * provider, a personal subscription in the raw or the display vocabulary, or
 * none recorded yet) and be the account its launch was certified for. Any
 * mismatch, an unknown identity included, refuses `identity-unproved`.
 */
function namedIdentity(
  account: AccountInfo,
  launch: ClaudeCertifiedLaunchContext,
): ProviderAccountIdentityEvidence {
  if (!claudePersonalLoginPassed(claudePersonalLoginCheck(account)))
    throw namedAccountRefusal('identity-unproved', 'identity-unproved');
  const ownerKey = claudeIdentityReference(account.email, account.organization);
  if (ownerKey === null || ownerKey !== launch.identityReference)
    throw namedAccountRefusal('identity-unproved', 'identity-mismatch');
  return { kind: 'known', ownerKey };
}

function sameNamedIdentity(
  left: ProviderAccountIdentityEvidence,
  right: ProviderAccountIdentityEvidence,
): boolean {
  return left.kind === 'known' && right.kind === 'known'
    ? left.ownerKey === right.ownerKey
    : left.kind === right.kind;
}

/**
 * Holds caller-owned conversation. Nothing is pulled until `releaseFirst`,
 * which hands over only the first caller turn: CLI 2.1.278 in streaming-input
 * mode builds `system/init` after that turn (D68, D69). No later turn is pulled
 * until `commit`, and each later turn passes `approve` first. The first turn
 * skips `approve`: the same child proved the account right before the release.
 */
class NamedQueryGate {
  private released = false;
  private open = false;
  private closed = false;
  private wakeRelease!: () => void;
  private wakeCommit!: () => void;
  private readonly releasedFirst = new Promise<void>((resolve) => {
    this.wakeRelease = resolve;
  });
  private readonly committed = new Promise<void>((resolve) => {
    this.wakeCommit = resolve;
  });
  releaseFirst(): void {
    if (!this.closed) {
      this.released = true;
      this.wakeRelease();
    }
  }
  commit(): void {
    if (this.closed) return;
    this.released = true;
    this.open = true;
    this.wakeRelease();
    this.wakeCommit();
  }
  close(): void {
    this.closed = true;
    this.wakeRelease();
    this.wakeCommit();
  }
  async *stream(
    source?: AsyncIterable<SDKUserMessage>,
    approve?: () => Promise<void>,
  ): AsyncIterable<SDKUserMessage> {
    await this.releasedFirst;
    if (!this.released || this.closed || !source) return;
    let first = true;
    for await (const message of source) {
      if (this.closed) return;
      if (!first) {
        await approve?.();
        if (this.closed) return;
      }
      yield message;
      if (first) {
        first = false;
        // Pull no later turn before the run is admitted.
        await this.committed;
        if (!this.open || this.closed) return;
      }
    }
  }
}

/** Named-only lifecycle. The ambient executor never constructs this object. */
export class NamedAccountQueryAdmission {
  route!: ClaudeAccountNamedRoute;
  resources?: ClaudeAccountNamedResolvedResourceContext;
  certifiedLaunch?: ClaudeCertifiedLaunchContext;
  /** True while a boundary check's own children are not proved closed. */
  private boundaryUnproved = false;
  private reservation?: ClaudeAccountRunReservation;
  private baseline?: ProviderAccountIdentityEvidence;
  private storedBinding?: ProviderAccountBinding;
  private resumeSdkSessionId?: string;
  private child?: NamedAccountQueryHandle;
  private termination?: Promise<void>;
  private readonly gates: NamedQueryGate[] = [];
  private stopEpoch?: () => void;
  private settlement?: Promise<void>;
  /** True while the admission port call is in flight and may still return a reservation. */
  private admitting = false;
  private resolveTerminal!: () => void;
  /**
   * Resolves once the flow is disposed and holds no lease it has not settled:
   * released, retained, or never reserved. A dispose that runs while the
   * admission call is in flight resolves it only after that call returns and
   * any late reservation is settled. Never rejects; the settlement's own
   * failure is reported by whoever awaits `dispose()`.
   */
  readonly terminal: Promise<void> = new Promise<void>((resolve) => {
    this.resolveTerminal = resolve;
  });
  /** Terminal: once set, no step admits the run, returns the query or delegates a tool. */
  private disposed = false;
  /** True once the admitted child ended on its own; dispose then leaves the session controller alone. */
  private childEnded = false;
  private settleAdmission?: (admitted: boolean) => void;
  /**
   * Wall-clock end of the whole admission: the earlier of this flow's own
   * budget and the caller's operation deadline (D73). Until the run is
   * admitted, `wait` never outlasts it and an expired end never admits.
   */
  private readonly admissionEndsAt: number;
  /** Set when the binding commits; later waits (per-turn identity checks) keep only the per-step deadline. */
  private admitted = false;
  private readonly onAbort = (): void => {
    for (const gate of this.gates) gate.close();
    this.closeChild();
    void this.dispose().catch(() =>
      this.logger.warn(
        '[SessionLifecycle] Account reservation settlement failed.',
      ),
    );
  };

  constructor(
    private readonly runner: Pick<SdkQueryRunner, 'invokeNamedQuery'>,
    private readonly admission: ProviderAccountAdmissionPort,
    private readonly persistence: NamedAccountPersistencePort,
    private readonly registry: Pick<
      SessionRegistry,
      'bindAccountRoute' | 'invalidateAccountRoute'
    >,
    private readonly logger: Pick<Logger, 'warn' | 'debug'>,
    private readonly abortController: AbortController,
    private readonly deadlineMs = 15_000,
    admissionBudgetMs = NAMED_ACCOUNT_ADMISSION_BUDGET_MS,
    /** Absolute end (epoch ms) of the whole RPC operation, set at handler entry. */
    operationDeadline: number | undefined,
    private readonly recordAbort: (origin: string) => void,
  ) {
    // The renderer's admission RPC timeout is derived from this same budget,
    // so the host always answers before the renderer gives up (D72). The
    // handler's deadline already counts the work done before admission (D73).
    this.admissionEndsAt = Math.min(
      Date.now() + admissionBudgetMs,
      operationDeadline ?? Number.POSITIVE_INFINITY,
    );
    abortController.signal.addEventListener('abort', this.onAbort, {
      once: true,
    });
    if (abortController.signal.aborted) this.onAbort();
  }

  /**
   * An expired admission refuses the same way the budget timer does: abort
   * (which disposes the flow) and throw the deadline refusal. Checked before
   * each race and after it, so an already-settled step cannot win a
   * zero-length race and admit after the end (D73).
   */
  private refuseIfExpired(): void {
    if (this.admitted || Date.now() < this.admissionEndsAt) return;
    recordAbortSafely(this.logger, () =>
      this.recordAbort('query.named-admission-expired'),
    );
    this.abortController.abort();
    throw namedAccountRefusal('identity-unproved', 'expired');
  }

  /**
   * Every admission await is cancellable; late resolutions never advance the flow.
   * A `step` is bounded by the per-step deadline and the admission end. The
   * CLI's `first-messages` (it emits `system/init` only after its MCP servers
   * connect, slow under start-up load) are bounded by the admission end only.
   */
  async wait<T>(
    pending: Promise<T>,
    bound: 'step' | 'first-messages' = 'step',
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancel: (() => void) | undefined;
    try {
      this.refuseIfExpired();
    } catch (refusal: unknown) {
      // The caller's step is already running and is abandoned by this refusal;
      // observe its late rejection so it never surfaces as an unhandled rejection.
      void pending.catch(() =>
        this.logger.warn(
          '[SessionLifecycle] Abandoned admission step rejected after the deadline.',
        ),
      );
      throw refusal;
    }
    const remainingMs = Math.max(0, this.admissionEndsAt - Date.now());
    const limitMs = this.admitted
      ? this.deadlineMs
      : bound === 'first-messages'
        ? remainingMs
        : Math.min(this.deadlineMs, remainingMs);
    try {
      const value = await Promise.race([
        pending,
        new Promise<never>((_resolve, reject) => {
          cancel = () =>
            reject(namedAccountRefusal('identity-unproved', 'aborted'));
          this.abortController.signal.addEventListener('abort', cancel, {
            once: true,
          });
          if (this.abortController.signal.aborted) cancel();
        }),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            const expired =
              !this.admitted && Date.now() >= this.admissionEndsAt;
            // Reject before the abort, so the timeout reason wins the race over the abort listener's.
            reject(
              namedAccountRefusal(
                'identity-unproved',
                expired ? 'expired' : 'step-timeout',
              ),
            );
            recordAbortSafely(this.logger, () =>
              this.recordAbort('query.named-admission-timeout'),
            );
            this.abortController.abort();
          }, limitMs);
        }),
      ]);
      if (this.disposed || this.abortController.signal.aborted)
        throw namedAccountRefusal('identity-unproved', 'aborted');
      this.refuseIfExpired();
      return value;
    } finally {
      clearTimeout(timer);
      if (cancel)
        this.abortController.signal.removeEventListener('abort', cancel);
    }
  }

  /**
   * `workingDirectory` is the session's project directory. Admission certifies
   * that directory's settings, so the certified launch and the final query run
   * there, never in the account's own directory.
   */
  async bootstrap(
    queryFn: QueryFunction,
    selection: ProviderAccountSelection,
    workingDirectory: string,
    resumeSessionId?: string,
    forkSession = false,
  ): Promise<void> {
    try {
      // Time used up before admission (handler preparation included) refuses before any reservation.
      this.refuseIfExpired();
      // Resolve authoritative evidence before constructing ANY conversation options.
      const stored = resumeSessionId
        ? await this.wait(
            this.persistence.resolveAccountBinding(resumeSessionId),
          )
        : null;
      if (resumeSessionId && (!stored || stored.identity.kind === 'unknown'))
        throw namedAccountRefusal('identity-unproved', 'resume-unproven');
      this.storedBinding = forkSession ? undefined : (stored ?? undefined);
      this.resumeSdkSessionId = forkSession ? undefined : resumeSessionId;
      // A flow disposed between steps (host shutdown) never asks for a reservation.
      if (this.disposed)
        throw namedAccountRefusal('identity-unproved', 'aborted');
      this.admitting = true;
      // A flow disposed while the call is in flight settles here: a late
      // reservation is released, and `terminal` resolves only after that.
      const pending = this.admission
        .admitClaudeRoute({
          provider: 'claude',
          scope: 'main',
          selection,
          operationId: randomUUID(),
          runId: this.storedBinding?.runId ?? randomUUID(),
          workingDirectory,
        })
        .then(
          async (result) => {
            this.admitting = false;
            if (result.code === 'ok') this.reservation = result.reservation;
            if (this.disposed || this.abortController.signal.aborted)
              await this.dispose();
            return result;
          },
          async (error: unknown) => {
            this.admitting = false;
            if (this.disposed || this.abortController.signal.aborted)
              await this.dispose();
            throw error;
          },
        );
      const admitted = await this.wait(pending);
      if (admitted.code !== 'ok')
        throw namedAccountRefusal(admitted.code, 'admission-refused');
      if (admitted.resources.kind !== 'named')
        throw namedAccountRefusal('identity-unproved', 'not-named');
      this.route = admitted.resources.route;
      this.resources = admitted.resources;
      // No certified launch: refuse before any bootstrap options or child exist.
      const launch = admitted.resources.launch;
      if (!launch)
        throw namedAccountRefusal('identity-unproved', 'launch-missing');
      // A launch certified for any other directory proves nothing about this project's settings.
      if (launch.cwd !== workingDirectory)
        throw namedAccountRefusal('identity-unproved', 'launch-cwd-mismatch');
      this.certifiedLaunch = launch;
      if (
        stored &&
        (stored.provider !== this.route.provider ||
          stored.profileId !== this.route.profileId ||
          stored.routeFingerprint !== this.route.routeFingerprint ||
          stored.routeRevision !== this.route.routeRevision)
      ) {
        throw namedAccountRefusal('identity-unproved', 'binding-mismatch');
      }
      this.stopEpoch = this.persistence.onAuthEpochChanged((changed) => {
        this.registry.invalidateAccountRoute(changed);
        if (
          changed.routeFingerprint === this.route.routeFingerprint &&
          changed.authEpoch > this.route.authEpoch
        ) {
          recordAbortSafely(this.logger, () =>
            this.recordAbort('query.named-auth-epoch-changed'),
          );
          this.abortController.abort();
          void this.dispose().catch(() =>
            this.logger.warn(
              '[SessionLifecycle] Account reservation settlement failed.',
            ),
          );
        }
      });
      await this.wait(this.persistence.assertRouteCurrent(this.route));
      const bootstrapOptions = buildNamedAccountBootstrapOptions(
        this.route,
        new AbortController(),
        launch,
      );
      await this.checkBoundary(bootstrapOptions, 'bootstrap');
      const gate = new NamedQueryGate();
      this.gates.push(gate);
      this.child = this.runner.invokeNamedQuery(
        queryFn,
        gate.stream(),
        bootstrapOptions,
        (termination) => {
          this.termination = termination;
        },
      );
      this.recordChild(this.child.childPid);
      const identity = namedIdentity(
        await this.wait(this.child.sdkQuery.accountInfo()),
        launch,
      );
      if (stored && !sameNamedIdentity(stored.identity, identity))
        throw namedAccountRefusal('identity-unproved', 'identity-mismatch');
      this.baseline = stored?.identity ?? identity;
      gate.close();
      this.child.sdkQuery.close();
      await this.wait(this.child.terminated);
      this.child = undefined;
      this.termination = undefined;
    } catch (error: unknown) {
      await this.dispose();
      throw rewrapNamedRefusal(error);
    }
  }

  /**
   * Both checks that must pass right before one SDK child starts: the options
   * against the certified launch (no I/O), then the host boundary check (route
   * revalidation and policy re-scan). The query factory is never reached on a
   * refusal.
   */
  private async checkBoundary(
    options: Options,
    boundary: ClaudeLaunchBoundary,
  ): Promise<void> {
    const launch = this.certifiedLaunch;
    if (!launch)
      throw namedAccountRefusal('identity-unproved', 'launch-missing');
    assertCertifiedLaunch(launch, namedActualLaunch(options), boundary);
    // Unproved until an outcome proves the check's children closed: an abort
    // or deadline during the check settles by retaining the reservation.
    this.boundaryUnproved = true;
    const outcome = await this.wait(
      this.persistence.checkLaunchBoundary(
        this.route,
        launch,
        boundary,
        this.abortController.signal,
      ),
    );
    if (outcome.ok) {
      this.boundaryUnproved = false;
      return;
    }
    this.boundaryUnproved = !outcome.terminated;
    throw namedAccountRefusal(outcome.code, 'boundary-refused');
  }

  async launch(
    queryFn: QueryFunction,
    source: AsyncIterable<SDKUserMessage>,
    options: Options,
    registerKey: string,
    metadata: Omit<SessionMetadata, 'sessionId'>,
    startLevel?: {
      /** Reads the level into `options`. Runs with no await before the SDK call. */
      readonly refresh: () => void;
      /** Applies a later change and registers the query. Tools stay held until it resolves. */
      readonly reconcile: (query: Query) => Promise<void>;
    },
  ): Promise<Query> {
    const gate = new NamedQueryGate();
    this.gates.push(gate);
    // One admission check for `canUseTool` and the `PreToolUse` hook: a tool call
    // is denied until `system/init` is verified. After that it waits for the
    // admission outcome: allowed once the binding is committed, denied on any
    // refusal, abort or dispose (the catch below and `dispose` settle it false).
    let initVerified = false;
    const admission = new Promise<boolean>((resolve) => {
      this.settleAdmission = resolve;
    });
    const toolAdmitted = async (): Promise<boolean> =>
      initVerified &&
      (await admission) &&
      !this.disposed &&
      !this.abortController.signal.aborted;
    try {
      if (this.disposed)
        throw namedAccountRefusal('identity-unproved', 'aborted');
      if (this.abortController.signal.aborted)
        throw namedAccountRefusal('identity-unproved', 'aborted');
      const launch = this.certifiedLaunch;
      if (!launch)
        throw namedAccountRefusal('identity-unproved', 'launch-missing');
      await this.checkBoundary(options, 'final');
      startLevel?.refresh();
      this.child = this.runner.invokeNamedQuery(
        queryFn,
        gate.stream(source, async () => {
          try {
            await this.verifyIdentity();
          } catch (error: unknown) {
            await this.dispose();
            throw rewrapNamedRefusal(error);
          }
        }),
        withNamedAccountToolGate(options, toolAdmitted),
        (termination) => {
          this.termination = termination;
        },
      );
      this.recordChild(this.child.childPid);
      await this.verifyIdentity();
      // The same child proved the account: hand over the first caller turn only.
      gate.releaseFirst();
      const query = this.child.sdkQuery;
      const buffered: SDKMessage[] = [];
      let sdkSessionId: string | undefined;
      while (!sdkSessionId) {
        const next = await this.wait(query.next(), 'first-messages');
        if (next.done)
          throw namedAccountRefusal('identity-unproved', 'stream-ended');
        buffered.push(next.value);
        if (next.value.type === 'system' && next.value.subtype === 'init') {
          // The running CLI must be the certified version on a login key source.
          const initVersion = claudeVersionIdentity(
            next.value.claude_code_version,
          );
          const certifiedVersion = claudeVersionIdentity(
            launch.executable.version,
          );
          if (
            initVersion === null ||
            certifiedVersion === null ||
            initVersion !== certifiedVersion ||
            !CERTIFIED_INIT_KEY_SOURCES.has(next.value.apiKeySource)
          )
            throw namedAccountRefusal('identity-unproved', 'init-unproven');
          sdkSessionId = next.value.session_id;
          initVerified = true;
        }
        if (buffered.length > 64)
          throw namedAccountRefusal('identity-unproved', 'buffer-overflow');
      }
      if (!this.reservation || !this.baseline)
        throw namedAccountRefusal('identity-unproved', 'state-missing');
      // No registry record, or the session is bound to another route: a conflict.
      if (!this.registry.bindAccountRoute(registerKey, this.route))
        throw namedAccountRefusal('conflict', 'route-conflict');
      if (this.resumeSdkSessionId && this.resumeSdkSessionId !== sdkSessionId)
        throw namedAccountRefusal('conflict', 'session-mismatch');
      // An ordinary resume keeps the immutable SDK attachment and binding.
      // Forks create a new run/link, while checking the original owner's baseline.
      const binding =
        this.storedBinding ??
        (await this.wait(
          this.persistence.commitRunBinding(
            this.route,
            this.reservation,
            this.baseline,
          ),
        ));
      if (
        binding.provider !== this.route.provider ||
        binding.profileId !== this.route.profileId ||
        binding.runId !== this.route.runId ||
        binding.routeFingerprint !== this.route.routeFingerprint ||
        binding.routeRevision !== this.route.routeRevision ||
        (this.storedBinding
          ? binding.authEpoch > this.route.authEpoch
          : binding.authEpoch !== this.route.authEpoch) ||
        !sameNamedIdentity(binding.identity, this.baseline)
      )
        throw namedAccountRefusal('identity-unproved', 'binding-mismatch');
      const attached = await this.wait(
        this.persistence.attachSdkSession({
          provider: 'claude',
          sdkSessionId,
          runId: binding.runId,
          attachedAt: Date.now(),
        }),
      );
      if (attached.status !== 'attached')
        throw namedAccountRefusal('conflict', 'attach-conflict');
      await this.wait(
        this.persistence.saveAccountBound(
          { ...metadata, sessionId: sdkSessionId },
          binding,
        ),
      );
      await this.verifyIdentity();
      if (startLevel) await this.wait(startLevel.reconcile(query));
      // A dispose during the last read is terminal: never admit after it.
      if (this.disposed || this.abortController.signal.aborted)
        throw namedAccountRefusal('identity-unproved', 'aborted');
      this.refuseIfExpired();
      this.admitted = true;
      this.settleAdmission?.(true);
      gate.commit();
      void this.child.terminated
        .then(() => {
          this.childEnded = true;
          return this.dispose();
        })
        .catch(() =>
          this.logger.warn(
            '[SessionLifecycle] Account reservation settlement failed.',
          ),
        );
      // Replay init exactly once to the normal transformer; it remains the owner
      // of stats/session-id callbacks. No control-stage message escapes on failure.
      const next = async (): Promise<IteratorResult<SDKMessage, void>> => {
        const value = buffered.shift();
        return value ? { done: false, value } : query.next();
      };
      return new Proxy(query, {
        get(target, key) {
          if (key === 'next') return next;
          if (key === Symbol.asyncIterator) return () => ({ next });
          const value = Reflect.get(target, key, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    } catch (error: unknown) {
      this.settleAdmission?.(false);
      await this.dispose();
      throw rewrapNamedRefusal(error);
    }
  }

  private async verifyIdentity(): Promise<void> {
    const launch = this.certifiedLaunch;
    if (!this.child || !this.baseline || !launch)
      throw namedAccountRefusal('identity-unproved', 'state-missing');
    await this.wait(this.persistence.assertRouteCurrent(this.route));
    const identity = namedIdentity(
      await this.wait(this.child.sdkQuery.accountInfo()),
      launch,
    );
    if (!sameNamedIdentity(this.baseline, identity))
      throw namedAccountRefusal('identity-unproved', 'identity-mismatch');
  }

  /**
   * Records the child's pid on the reservation so a later process reclaims a
   * lease this host leaves behind only once the child is gone too. Fire and
   * forget: a failed record keeps the lease reclaimable on host death alone,
   * which is logged, and never changes this run's own admission.
   */
  private recordChild(childPid: Promise<number | null>): void {
    const reservation = this.reservation;
    if (!reservation || !this.admission.recordRunChild) return;
    const message =
      '[SessionLifecycle] Named account child was not recorded on its reservation.';
    void childPid
      .then(async (pid) => {
        if (pid === null) return;
        const result = await this.admission.recordRunChild?.({
          reservationId: reservation.reservationId,
          operationId: reservation.operationId,
          authEpoch: reservation.authEpoch,
          pid,
        });
        if (result && result.code !== 'ok') this.logger.warn(message);
      })
      .catch(() => this.logger.warn(message));
  }

  private closeChild(): void {
    try {
      this.child?.sdkQuery.close();
    } catch {
      this.logger.warn(
        '[SessionLifecycle] Named account child close was not confirmed.',
      );
    }
  }

  /**
   * Terminal, like the lane's dispose: marks the flow disposed, settles admission
   * false (held and later tool calls are denied), aborts every pending admission
   * await, then closes the gates and the child. The session controller is left
   * alone only when the admitted child already ended on its own.
   */
  async dispose(): Promise<void> {
    this.disposed = true;
    this.settleAdmission?.(false);
    for (const gate of this.gates) gate.close();
    this.closeChild();
    this.stopEpoch?.();
    this.abortController.signal.removeEventListener('abort', this.onAbort);
    if (!this.childEnded) {
      recordAbortSafely(this.logger, () =>
        this.recordAbort('query.named-dispose'),
      );
      this.abortController.abort();
    }
    if (!this.reservation) {
      // An admission call still in flight may return a reservation; its handler disposes again.
      if (!this.admitting) this.resolveTerminal();
      return;
    }
    if (this.settlement) return this.settlement;
    const reservation = this.reservation;
    this.settlement = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let terminated = !this.termination;
      try {
        if (this.termination)
          terminated = await Promise.race([
            this.termination.then(() => true),
            new Promise<boolean>((resolve) => {
              timer = setTimeout(() => resolve(false), this.deadlineMs);
            }),
          ]);
      } finally {
        clearTimeout(timer);
      }
      const command = {
        reservationId: reservation.reservationId,
        operationId: reservation.operationId,
        authEpoch: reservation.authEpoch,
      };
      // Release only when every owned child, boundary probes included, is proved closed.
      const result =
        terminated && !this.boundaryUnproved
          ? await this.admission.releaseReservation({
              ...command,
              reason: 'child-closed',
            })
          : await this.admission.retainUnresolvedReservation(command);
      if (result.code !== 'ok')
        this.logger.warn(
          '[SessionLifecycle] Named account reservation remains held.',
        );
    })();
    // Every completion path ends here or above: natural child exit, abort, refusal and shutdown.
    this.settlement.then(this.resolveTerminal, this.resolveTerminal);
    return this.settlement;
  }
}

export class SessionQueryExecutor {
  /** Latest run order for each real session id; see `CompactionSessionTap.release`. */
  private readonly runOwners = new Map<string, number>();
  private nextRunOrder = 0;

  constructor(
    private readonly logger: Logger,
    private readonly registry: SessionRegistry,
    private readonly streamPump: SessionStreamPump,
    private readonly permissionHandler: ISdkPermissionHandler,
    private readonly moduleLoader: SdkModuleLoader,
    private readonly queryOptionsBuilder: SdkQueryOptionsBuilder,
    private readonly messageFactory: SdkMessageFactory,
    /**
     * The ACTIVE provider's published auth env, or `null` when it has none
     * (U-1: cost label and capacity route follow the active provider). A
     * synchronous read, so registration stays in the caller's tick. The
     * executor never calls the per-scope resolver; the builder owns that.
     */
    private readonly readActiveAuthEnv: () => Readonly<AuthEnv> | null,
    private readonly queryRunner: SdkQueryRunner,
    /**
     * The capability policy (TASK_2026_560, C5). Missing means unverified: the
     * session runs fail-closed — strict MCP with ptah only, no skills, and no
     * harness sync.
     */
    private readonly capabilityResolver: ICapabilityResolver | null = null,
    /**
     * Brings the harness in line with the policy fingerprint before the query
     * is built. Optional: a host with no harness has nothing to sync.
     */
    private readonly harnessPolicySync: Pick<
      HarnessPolicySync,
      'apply'
    > | null = null,
    /**
     * A8 compaction coordinator and per-turn context reader (TASK_2026_597).
     * Optional: without them the run keeps no compaction bookkeeping.
     */
    private readonly compactionCoordinator: CompactionCoordinatorSink | null = null,
    private readonly contextUsagePort: IContextUsagePort | null = null,
    private readonly subagentBudgetMonitor: SubagentBudgetSink | null = null,
    private readonly idle: IdleCompactionSignals | null = null,
    /** Carries the overdue notice to the host UI (TASK_2026_2310). Informs only. */
    private readonly agentNotices: Pick<
      AgentNoticeCallbackRegistry,
      'notifyAll'
    > | null = null,
    private readonly subagentStarts: SubagentToolStartCallbackRegistry | null = null,
    private readonly reportCancellationBackstop?: (
      tabId: string,
      sessionId: string,
      text: string,
    ) => void,
    private readonly usageSink: Pick<
      SessionUsageSink,
      'recordFirstCall'
    > | null = null,
  ) {
    this.namedSettlements = new NamedAdmissionSettlements(logger);
  }

  /**
   * Tell the host UI that a live session still waits on open work after its overdue window, or
   * (empty `operations`) that it shows activity again. A failing subscriber never affects the run.
   */
  private announceOverdue(
    rec: { readonly tabId: string; readonly realSessionId: string | null },
    sessionId: string,
    operations: readonly string[],
  ): void {
    if (!this.agentNotices) return;
    const overdue = operations.length > 0;
    try {
      this.agentNotices.notifyAll({
        kind: 'session-overdue',
        sessionId: rec.realSessionId ?? sessionId,
        tabId: rec.tabId,
        overdue,
        operations,
        text: overdue ? formatSessionOverdue(operations) : '',
      });
    } catch (error) {
      this.logger.warn(
        '[SessionLifecycle] Overdue notice failed; the session continues',
        {
          sessionId,
          error: error instanceof Error ? error.name : typeof error,
        },
      );
    }
  }

  /** Named-account flows whose run lease may still be unsettled. */
  private readonly namedSettlements: NamedAdmissionSettlements;

  /**
   * Host shutdown: close named admission (a later named session is refused
   * `cancelled` before it reserves), dispose every live named-account flow and
   * wait for its reservation release (or retain) to be written, including a
   * reservation an in-flight admission still returns. Never rejects.
   */
  settleNamedAccountReservations(): Promise<void> {
    return this.namedSettlements.settleAll();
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
  async executeQuery(
    config: ExecuteQueryConfig & { checkBeforeDispatch?: () => void },
  ): Promise<ExecuteQueryResult> {
    const {
      phase,
      skills,
      sessionId,
      sessionConfig,
      resumeSessionId,
      initialPrompt,
      onCompactionStart,
      onWorktreeCreated,
      onWorktreeRemoved,
      mcpServerRunning = true,
      enhancedPromptsContent,
      permissionLevel,
      pathToClaudeCodeExecutable,
      forkSession,
      enableFileCheckpointing,
      includePartialMessages,
      mcpServersOverride,
      initialUserQuery,
      authEnvOverride,
      admissionDeadline,
      continuationRedelivery,
      resolvePermissionLevel,
    } = config;

    this.logger.info(
      `[SessionLifecycle] Executing query for session: ${sessionId}`,
      {
        isResume: !!resumeSessionId,
        hasInitialPrompt: !!initialPrompt,
      },
    );

    // The exact effort can only be proved on a running query, so a remote query
    // starts without input.
    if (readRemoteQuery(sessionConfig) && initialPrompt)
      throw new SdkError('A remote query must start without an initial prompt');

    const abortController = new AbortController();

    // Cost authority, pricing env and context-capacity route (U-1): a
    // per-session provider profile, else the ACTIVE provider's published
    // entry, read synchronously and frozen on the record at registration.
    // Deviation from the plan's pricing guard ("`null` means unknown, label
    // it `unreported`"), by user decision U-1 "keep today's behaviour": no
    // published entry (cold start before the first configure, a provider
    // change mid-configure, a failed configure) classifies against an EMPTY
    // env, exactly as the wiped shared carrier did before this change
    // (`isDirectAnthropic({})`). A resumed session at startup therefore keeps
    // its direct-Anthropic label instead of freezing `unreported` for life.
    // The session's launch decisions and child env come from the builder's
    // own resolution.
    const effectiveAuthEnv: Readonly<AuthEnv> = Object.freeze({
      ...(authEnvOverride ?? this.readActiveAuthEnv() ?? {}),
    });
    const registerKey = sessionConfig?.tabId ?? (sessionId as string);
    const knownRealSessionId = resumeSessionId
      ? (sessionId as string)
      : undefined;
    const rec = this.registry.register(
      registerKey,
      sessionConfig || {},
      abortController,
      knownRealSessionId,
      {
        usageCostSource: classifyUsageCostSource(effectiveAuthEnv),
        authEnv: effectiveAuthEnv,
      },
      resolveCapacityRoute(effectiveAuthEnv),
    );
    rec.echoesUserMessages = enableFileCheckpointing ?? true;
    const selection = (
      sessionConfig as
        { accountSelection?: ProviderAccountSelection } | undefined
    )?.accountSelection;
    const check:
      | ((actual: {
          target?: string;
          model?: string;
          cwd?: string;
          permission?: string;
          network: boolean;
        }) => void)
      | undefined = config.checkBeforeDispatch;
    const guardedQuery = (query: QueryFunction): QueryFunction =>
      check
        ? (params) => {
            const profile =
              sessionConfig && 'providerProfile' in sessionConfig
                ? sessionConfig.providerProfile
                : undefined;
            check({
              target:
                profile &&
                typeof profile === 'object' &&
                'providerId' in profile &&
                typeof profile.providerId === 'string'
                  ? profile.providerId
                  : undefined,
              model: params?.options?.model,
              cwd: params?.options?.cwd,
              permission: rec.permissionLevel ?? permissionLevel,
              network: true,
            });
            return query(params);
          }
        : query;
    let named: NamedAccountQueryAdmission | undefined;
    let namedQueryFn: QueryFunction | undefined;
    if (selection?.kind === 'named') {
      try {
        // A remote query starts without input, but named admission waits for
        // `system/init`, which the CLI sends only after the first turn. Refuse
        // before anything is reserved or spawned instead of timing out.
        if (readRemoteQuery(sessionConfig))
          throw namedAccountRefusal('named-unavailable', 'remote-unsupported');
        if (
          authEnvOverride &&
          (authEnvOverride.ANTHROPIC_API_KEY ||
            authEnvOverride.ANTHROPIC_AUTH_TOKEN ||
            authEnvOverride.ANTHROPIC_BASE_URL)
        )
          throw namedAccountRefusal('wrong-provider', 'wrong-provider');
        const admission = this.queryRunner.accountAdmission;
        const persistence = this.queryRunner.accountPersistence;
        // A host without account admission or persistence has no storage for a
        // named run; nothing was reserved, so there is nothing held to release.
        if (!admission || !persistence)
          throw namedAccountRefusal(
            'unavailable-storage',
            'storage-unavailable',
          );
        // Admission certifies the project directory; without one there is no
        // valid request (the admission port refuses a malformed request `conflict`).
        const projectPath = sessionConfig?.projectPath;
        if (typeof projectPath !== 'string' || projectPath.trim() === '')
          throw namedAccountRefusal('conflict', 'project-path-invalid');
        named = new NamedAccountQueryAdmission(
          this.queryRunner,
          admission,
          persistence,
          this.registry,
          this.logger,
          abortController,
          undefined,
          undefined,
          admissionDeadline,
          (origin) => this.registry.recordAbort(rec, origin),
        );
        // Host shutdown has closed admission: refuse before any reservation is asked for.
        if (!this.namedSettlements.track(named))
          throw namedAccountRefusal('cancelled', 'shutting-down');
        namedQueryFn = guardedQuery(
          await named.wait(this.moduleLoader.getQueryFunction()),
        );
        await named.bootstrap(
          namedQueryFn,
          selection,
          projectPath,
          resumeSessionId,
          forkSession,
        );
      } catch (error) {
        await named?.dispose();
        this.registry.remove(rec);
        recordAbortSafely(this.logger, () =>
          this.registry.recordAbort(rec, 'query.named-bootstrap-failed'),
        );
        abortController.abort();
        // Fixed fields only: the reason literal and the step, never ids, paths or messages.
        this.logger.warn('[SessionLifecycle] Named admission refused', {
          reason: namedRefusalReason(error),
          step: 'bootstrap',
        });
        throw error;
      }
    }
    const initialContent = initialPrompt?.content.trim() || '';
    // Every prompt is queued the same way — a slash command is NOT special-
    // cased, and attachments ride this same queue. A raw string prompt is what
    // sets the SDK's `isSingleUserTurn` and closes the input on the first
    // `result`; see the `slash-command-interceptor.ts` header for why that was
    // believed to be required and why it is not (TASK_2026_472).
    if (initialContent) {
      const createMessage = this.messageFactory.createUserMessage({
        content: initialPrompt!.content, // eslint-disable-line @typescript-eslint/no-non-null-assertion
        sessionId,
        files: initialPrompt!.files, // eslint-disable-line @typescript-eslint/no-non-null-assertion
        images: initialPrompt!.images, // eslint-disable-line @typescript-eslint/no-non-null-assertion
      });
      let sdkUserMessage: SDKUserMessage;
      try {
        sdkUserMessage = await (named
          ? named.wait(createMessage)
          : createMessage);
      } catch (error) {
        if (named) {
          await named.dispose();
          this.registry.remove(rec);
          recordAbortSafely(this.logger, () =>
            this.registry.recordAbort(
              rec,
              'query.named-initial-message-failed',
            ),
          );
          abortController.abort();
        }
        throw error;
      }
      const initialClientMessageId = initialPrompt?.clientMessageId;
      const initialBotRunId = initialPrompt?.botRunId;
      rec.messageQueue.push({
        message: sdkUserMessage,
        ...(initialClientMessageId
          ? { clientMessageId: initialClientMessageId }
          : {}),
        ...(initialBotRunId ? { botRunId: initialBotRunId } : {}),
      });
      this.logger.info(
        `[SessionLifecycle] Queued initial prompt for session ${sessionId}`,
      );
    }
    const providerBaseUrl =
      effectiveAuthEnv.ANTHROPIC_BASE_URL?.trim() || 'default';
    const providerModel = sessionConfig?.model ?? 'unknown';
    // Every class whose E2 has not passed (`e2Passed` is null) registers
    // OBSERVE_ONLY.
    const compactionTap = new CompactionSessionTap(
      this.logger,
      this.compactionCoordinator,
      this.contextUsagePort,
      {
        e2Passed: null,
      },
      rec.token,
      ++this.nextRunOrder,
      this.runOwners,
      this.subagentBudgetMonitor,
      this.idle,
      rec.capacityRoute?.kind === 'native',
      () => getSessionBotMarker(rec) !== undefined,
    );
    const firstCall = new FirstCallMetricsTap(this.usageSink);
    let subagentStartTap: SubagentStartTap | null = null;
    abortController.signal.addEventListener(
      'abort',
      () => {
        subagentStartTap?.clear();
        firstCall.release();
        compactionTap.release('abort');
      },
      { once: true },
    );
    // The guard waits longer than the SDK's own first-byte wait, so the SDK
    // announces its retry before the guard can end the turn. A named run's
    // certified env drops the key, so the SDK default applies there.
    const watchdogWindowMs = noActivityWindowMs(
      named
        ? SDK_DEFAULT_FIRST_BYTE_TIMEOUT_MS
        : sdkFirstByteTimeoutMs({ ...process.env, ...effectiveAuthEnv }),
    );
    const activityWatchdog = new NoActivityWatchdog(
      watchdogWindowMs,
      (cause, measuredSilenceMs) => {
        if (abortController.signal.aborted) return;
        // The measured silence, not one window: the guard grants one grace
        // window before it stops, so a stop is reported as the true total.
        const error = new ProviderTurnEndError(cause, measuredSilenceMs);
        if (!this.registry.recordProviderTurnEnd(rec, error)) return;
        this.logger.error(`[SessionLifecycle] ${error.message}`, {
          sessionId,
          providerBaseUrl,
          providerModel,
          resolvedModel: rec.currentModel,
        });
        this.endBrokenProviderTurn(rec, error);
      },
      (operations) => {
        for (const operation of operations) {
          this.logger.warn(formatActivityOverdue(operation), { sessionId });
        }
        // Ambient and Monitor tasks count as open work, so a provider hang behind them only
        // reaches the log. Show it to the person; the session is never stopped for this.
        this.announceOverdue(rec, sessionId as string, operations);
      },
      () => this.announceOverdue(rec, sessionId as string, []),
      (phase, detail) => {
        // Counts and durations only: never prompt, message or tool content.
        // The configured base URL stays out of these two logs. A grace starts on
        // many turns that then recover, and `ANTHROPIC_BASE_URL` can carry a
        // token in its path or query. Only the accepted stop above logs it.
        const context = { sessionId, providerModel, ...detail };
        if (phase === 'grace-started') {
          this.logger.info(
            '[SessionLifecycle] Provider silent for one window; granting the guard grace window before a stop',
            context,
          );
          return;
        }
        this.logger.warn(
          detail.graceUsed
            ? '[SessionLifecycle] Provider stayed silent through the guard grace window; ending the turn'
            : '[SessionLifecycle] Provider silence ran out the time an announced retry accounted for; ending the turn',
          context,
        );
      },
    );
    abortController.signal.addEventListener(
      'abort',
      () => activityWatchdog.stop(),
      {
        once: true,
      },
    );
    rec.activityHold = activityWatchdog;
    // Startup with a queued host prompt is a confirmed turn even before the
    // SDK pulls the initial input. An empty resume waits for provider evidence.
    if (initialContent) activityWatchdog.beginTurn();
    try {
      // ONE policy snapshot for both the harness sync and the options build,
      // so the skill copies the harness writes and the flags the builder emits
      // describe the same decisions (TASK_2026_560, C5).
      const resolvePolicy = this.resolveCapabilityPolicy(
        sessionConfig?.projectPath,
        sessionConfig?.pluginConfigAncestorRoots,
      );
      const capabilityPolicy = await (named
        ? named.wait(resolvePolicy)
        : resolvePolicy);
      // Before the SDK is even loaded: this is the one funnel every
      // interactive, gateway and resumed session passes through, and it is the
      // last moment at which a missing `.claude/skills` can still be repaired
      // without the model having already been told it has none. Bounded and
      // non-throwing, so nothing here can delay or fail a session for long
      // (TASK_2026_278 Batch 3).
      const syncPolicy = this.syncHarnessToPolicy(capabilityPolicy);
      await (named ? named.wait(syncPolicy) : syncPolicy);
      const queryFn =
        namedQueryFn ??
        guardedQuery(await this.moduleLoader.getQueryFunction());
      const userMessageStream = this.streamPump.createUserMessageStream(
        sessionId,
        abortController,
      );
      const resolvedBotLevel =
        permissionLevel === undefined
          ? await this.queryOptionsBuilder.resolveBotInitialLevel?.({
              sessionConfig,
              resumeSessionId,
              sessionId: sessionId as string,
              sessionIdResolver: () => rec.realSessionId ?? undefined,
            })
          : undefined;
      const readStartLevel = () =>
        resolvePermissionLevel?.() ??
        permissionLevel ??
        resolvedBotLevel ??
        this.permissionHandler.getPermissionLevel();
      const currentLevel = readStartLevel();
      // Seed this session's level on its record and bind the canUseTool
      // resolver to it. A caller-supplied `permissionLevel` (e.g. the gateway
      // bridge passing `'yolo'`) wins over the global default so the first tool
      // call already runs at the right level. Bot sessions without an explicit
      // level take their policy initial level, never the global default. Reading
      // `rec.permissionLevel` live keeps mid-session toggles working while
      // scoping the level per session — a tool call here never sees the level
      // of a session running in another workspace.
      rec.permissionLevel = currentLevel;
      const permissionLevelResolver = () => rec.permissionLevel;
      // YOLO maps to 'default' (not 'bypassPermissions') so the canUseTool
      // callback always runs — it auto-approves every tool for yolo while still
      // routing AskUserQuestion/ExitPlanMode to the UI. The only SDK modes the
      // interactive path can produce are 'default' | 'acceptEdits' | 'plan'.
      const initialPermissionMode = resolveSdkPermissionMode(currentLevel) as
        'default' | 'acceptEdits' | 'plan';
      const buildOptions = this.queryOptionsBuilder.build({
        phase,
        skills,
        ...(named
          ? {
              accountRoute: named.route,
              accountLaunch: named.certifiedLaunch,
              accountResources: named.resources,
            }
          : {}),
        userMessageStream,
        abortController,
        sessionConfig,
        resumeSessionId,
        sessionId: sessionId as string,
        onCompactionStart,
        onWorktreeCreated,
        onWorktreeRemoved,
        mcpServerRunning,
        enhancedPromptsContent,
        permissionMode: initialPermissionMode,
        permissionLevelResolver,
        pathToClaudeCodeExecutable,
        forkSession,
        enableFileCheckpointing: enableFileCheckpointing ?? true,
        includePartialMessages,
        mcpServersOverride,
        initialUserQuery: initialUserQuery ?? initialPrompt?.content,
        // Only a real per-session profile override. Without one the builder
        // decides the launch from the session's own resolution (B14b), not
        // from the active-provider snapshot that labels cost and capacity.
        authEnvOverride,
        // A turn parked on a permission prompt or an AskUserQuestion card emits
        // no stream events by construction. Without this the watchdog below
        // reads the user's own deliberation as a wedged provider and aborts the
        // session — which is what killed New Project runs mid-question, three
        // minutes into a prompt the UI advertises as untimed (TASK_2026_317).
        activityHold: activityWatchdog,
        // The routing ids the builder computes are pinned at build time, when a
        // new session has no SDK UUID yet — so they fall back to the caller's
        // tabId, which for a surface workflow is a correlation id no frontend
        // registry knows. Reading the record live means a prompt raised after
        // the SDK `init` message carries the id the UI actually routes on.
        sessionIdResolver: () => rec.realSessionId ?? undefined,
        capabilityPolicy,
      });
      const queryOptions = await (named
        ? named.wait(buildOptions)
        : buildOptions);
      if (queryOptions.botSession) {
        rec.bot = {
          botId: queryOptions.botSession.botId,
          getLookupIds: queryOptions.botSession.getBotLookupIds,
        };
        for (const turn of rec.messageQueue) {
          if (turn.botRunId === undefined) {
            (turn as { botRunId?: string }).botRunId =
              queryOptions.botSession.runId;
          }
        }
      }
      if (permissionLevel === undefined && queryOptions.botInitialLevel) {
        rec.permissionLevel = queryOptions.botInitialLevel;
      }
      const { firstCallSections } = queryOptions;
      const sdkOptions: Options = {
        ...(queryOptions.options as Options),
        includeHookEvents: true,
      };
      rec.launchDisallowedTools = [...(sdkOptions.disallowedTools ?? [])];
      // A change the user made during an await of this start found no query to
      // apply it to, so read the level again. True when it changed.
      const refreshStartLevel = (): boolean => {
        if (!resolvePermissionLevel || queryOptions.botInitialLevel)
          return false;
        const latest = readStartLevel();
        if (latest === rec.permissionLevel) return false;
        rec.permissionLevel = latest;
        // `limited` keeps `acceptEdits` out for a child; the permission
        // callback approves the edits of an ordinary chat at this level.
        sdkOptions.permissionMode = resolveSdkPermissionMode(latest, {
          limited: true,
        });
        return true;
      };
      const cancellationGuard = this.registry.falseCancellation;
      // Claude Code emits the cancellation text locally for every API route.
      const canUseTool = sdkOptions.canUseTool;
      if (canUseTool) {
        sdkOptions.canUseTool = async (toolName, input, options) => {
          const answer = cancellationGuard.trackPermission(
            rec,
            options.toolUseID,
            options.requestId,
          );
          const wasStopped = cancellationGuard.trackPermissionStop(rec);
          let decision;
          try {
            decision = await canUseTool(toolName, input, options);
          } catch (error) {
            answer('host-cancel', 'callback-threw');
            throw error;
          }

          const denial =
            decision?.behavior === 'deny'
              ? permissionDenial(toolName, decision)
              : undefined;
          if (
            denial?.disposition === 'host-cancel' &&
            wasStopped() &&
            decision?.behavior === 'deny'
          ) {
            answer('host-cancel', denial.origin);
            return {
              ...decision,
              message:
                'Ptah closed the permission request because the turn was stopped.',
            };
          }
          if (
            options.signal.aborted &&
            (!denial || denial.origin === 'host-teardown')
          ) {
            answer('unknown', 'callback-signal-aborted');
          } else if (denial) answer(denial.disposition, denial.origin);
          else if (!decision) answer('unknown', 'callback-no-decision');
          else if (decision.behavior === 'deny')
            answer('policy-deny', 'permission-policy');
          else answer('allow', 'permission-callback');
          return decision;
        };
      }
      if (sdkOptions.hooks?.PreToolUse) {
        sdkOptions.hooks = {
          ...sdkOptions.hooks,
          PreToolUse: sdkOptions.hooks.PreToolUse.map((matcher) => ({
            ...matcher,
            hooks: matcher.hooks.map(
              (hook) => async (input, toolUseId, options) => {
                if (input.hook_event_name !== 'PreToolUse')
                  return hook(input, toolUseId, options);
                const answer = cancellationGuard.trackPermission(
                  rec,
                  input.tool_use_id ?? toolUseId ?? '',
                  undefined,
                  'pre-tool-use',
                );
                let output;
                try {
                  output = await hook(input, toolUseId, options);
                } catch (error) {
                  answer('host-cancel', 'permission-hook-threw');
                  throw error;
                }
                const specific =
                  'hookSpecificOutput' in output
                    ? output.hookSpecificOutput
                    : undefined;
                const permission =
                  specific?.hookEventName === 'PreToolUse'
                    ? specific
                    : undefined;
                if (
                  permission?.permissionDecision === 'deny' ||
                  ('decision' in output && output.decision === 'block')
                ) {
                  const message =
                    permission?.permissionDecisionReason ??
                    ('reason' in output ? output.reason : undefined);
                  const denial = message
                    ? permissionDenial(input.tool_name, { message })
                    : undefined;
                  if (denial) answer(denial.disposition, denial.origin);
                  else if (options.signal.aborted)
                    answer('host-cancel', 'permission-hook-signal-aborted');
                  else if (
                    matcher.matcher === GATEWAY_APPROVAL_HOOK_MATCHER ||
                    matcher.matcher === CRON_APPROVAL_HOOK_MATCHER
                  ) {
                    // The gate only exposes a message for a hard deny. Keep the
                    // wrapper's source without guessing who supplied the answer.
                    answer('hook-deny', 'approval-hook');
                  } else answer('policy-deny', 'pre-tool-use');
                } else if (permission?.permissionDecision === 'allow') {
                  answer('allow', 'pre-tool-use');
                }
                return output;
              },
            ),
          })),
        };
      }
      const { remoteQuery } = rec;
      if (remoteQuery) bindRemoteQuery(sdkOptions, remoteQuery);
      // Evidence for a cancellation Ptah did not cause (phantom "doesn't want
      // to take this action"). A named account's stderr is never kept: it can
      // carry account details.
      // Explicit opt-in from the desktop main chat; the named check is a
      // second line of defence for a caller that sets it by mistake. An
      // explicit level does not opt out: a restarted main chat passes its own
      // level, and the redelivery resume starts no looser than the level the
      // session ended at.
      rec.redeliversContinuation =
        continuationRedelivery === true && !named && !remoteQuery;
      if (!named) {
        const stderr = sdkOptions.stderr;
        sdkOptions.stderr = (data: string) => {
          cancellationGuard.recordCliStderr(rec, data);
          stderr?.(data);
        };
        const debugFile = resolveCliDebugFile(
          process.env,
          rec.tabId,
          Date.now(),
        );
        if (debugFile) {
          sdkOptions.debugFile = debugFile;
          this.logger.info('[SessionLifecycle] Claude Code debug log enabled', {
            tabId: rec.tabId,
            debugFile,
          });
        }
      }
      const isResume = !!resumeSessionId;
      // Never a raw string. A string prompt is what sets the SDK's
      // `isSingleUserTurn`, and that flag closes the transport input on the
      // first `result` — see the TASK_2026_472 note above.
      const effectivePrompt: AsyncIterable<SDKUserMessage> = isResume
        ? this.streamPump.createIdlePromptStream(abortController)
        : queryOptions.prompt;
      const promptMode = isResume ? 'idle+streamInput' : 'iterable';

      // No await between this read and `setSessionQuery` for an ambient run.
      refreshStartLevel();
      this.logger.info('[SessionLifecycle] Starting SDK query with options', {
        model: queryOptions.options.model,
        cwd: queryOptions.options.cwd,
        permissionMode: sdkOptions.permissionMode,
        maxTurns: queryOptions.options.maxTurns,
        isResume,
        promptMode,
      });
      const runResult = named
        ? {
            sdkQuery: await named.launch(
              queryFn,
              queryOptions.prompt,
              sdkOptions,
              registerKey,
              {
                name: sessionConfig?.sessionName ?? 'Session',
                workspaceId: sessionConfig?.projectPath ?? '',
                createdAt: Date.now(),
                lastActiveAt: Date.now(),
                totalCost: 0,
                totalTokens: { input: 0, output: 0 },
              },
              {
                refresh: refreshStartLevel,
                reconcile: async (query) => {
                  while (refreshStartLevel() && sdkOptions.permissionMode) {
                    await query.setPermissionMode(sdkOptions.permissionMode);
                    abortController.signal.throwIfAborted();
                  }
                  // From here a change applies to the live query directly.
                  this.registry.setSessionQuery(sessionId, query);
                },
              },
            ),
          }
        : this.queryRunner.invokeWithLoadedQuery(
            queryFn,
            effectivePrompt,
            sdkOptions,
          );
      const sdkQuery: Query = runResult.sdkQuery;
      remoteQuery?.attachQuery(sdkQuery);
      compactionTap.attachQuery(sdkQuery);
      const initialModel = queryOptions.options.model ?? '';
      rec.currentModel = initialModel;
      if (isResume && !named) {
        sdkQuery.streamInput(queryOptions.prompt).catch((err: unknown) => {
          if (abortController.signal.aborted) return;
          const error = new ProviderTurnEndError('provider-input-closed');
          if (!this.registry.recordProviderTurnEnd(rec, error)) return;
          this.logger.error(
            `[SessionLifecycle] Session ${sessionId} lost its SDK input channel`,
            err instanceof Error ? err : new Error(String(err)),
          );
          this.endBrokenProviderTurn(rec, error);
        });
        this.logger.info(
          `[SessionLifecycle] Connected streamInput for session: ${sessionId} (${promptMode})`,
        );
      }
      // Also replaces the inner query that a named launch registered.
      this.registry.setSessionQuery(sessionId, sdkQuery);

      this.logger.info(
        `[SessionLifecycle] Query started for session: ${sessionId}`,
      );

      const startRegistry = this.subagentStarts;
      subagentStartTap =
        startRegistry &&
        new SubagentStartTap(queryOptions.options.cwd, (payload) =>
          startRegistry.notifyAll(payload),
        );
      const releaseStreamTaps = (): void => {
        subagentStartTap?.clear();
        firstCall.release();
        compactionTap.release('stream-end');
      };
      return {
        sdkQuery,
        ...(queryOptions.toolProfileApplied
          ? { toolProfileApplied: true as const }
          : {}),
        initialModel,
        abortController,
        activityWatchdog,
        // The stream feeds the tap explicitly (TASK_2026_614 D.11). The abort
        // listener above stays for a run whose stream never reached the
        // transformer; release() is idempotent, so both paths are safe.
        onMessage: (message: SDKMessage) => {
          remoteQuery?.observe(message);
          if (message.type === 'assistant') {
            if (
              abortController.signal.aborted ||
              rec.ending ||
              rec.query !== sdkQuery ||
              this.registry.find(registerKey) !== rec
            )
              firstCall.release();
            else firstCall.observe(message, firstCallSections);
          }
          if (
            message.type === 'system' &&
            message.subtype === 'session_state_changed' &&
            !isSubagentMessage(message)
          ) {
            rec.rootSessionState = message.state;
            if (message.state === 'idle') notifyRootBoundary(rec);
          }
          if (message.type === 'result' && isSubagentMessage(message)) return;
          if (!abortController.signal.aborted)
            subagentStartTap?.observe(message);
          const lateInterruptResult =
            message.type === 'result' &&
            rec.interruptAwaitingResultYieldSequence !==
              (rec.yieldSequence ?? 0) &&
            classifyInterruptedResult(
              rec,
              message as typeof message & ResultUserMessageIdentity,
            ).isInterruptedResult;
          const isBotSession = getSessionBotMarker(rec) !== undefined;
          const automaticContinuation =
            !lateInterruptResult && !isBotSession && !remoteQuery
              ? cancellationGuard.observe(rec, message, (text) =>
                  this.reportCancellationBackstop?.(
                    rec.tabId,
                    message.session_id ?? rec.realSessionId ?? rec.tabId,
                    text,
                  ),
                )
              : undefined;
          if (lateInterruptResult) {
            cancellationGuard.recordLateResult(
              rec,
              message.session_id,
              rec.interruptAwaitingResultYieldSequence,
            );
          }
          if (
            message.type === 'result' &&
            rec.interruptAwaitingResultYieldSequence ===
              (rec.yieldSequence ?? 0)
          ) {
            // The human interrupt released the pump. This result closes its
            // original root turn without settling a successor prompt. The turn
            // has ended, so clear its state; a queued successor's own
            // `running` frame arrives after this result.
            rec.rootSessionState = 'idle';
            notifyRootBoundary(rec);
          }
          const compaction = compactionTap.observe(message, rec.capacityRoute);
          if (
            !automaticContinuation ||
            isBotSession ||
            rec.ending ||
            rec.query !== sdkQuery ||
            this.registry.find(registerKey) !== rec ||
            abortController.signal.aborted
          ) {
            automaticContinuation?.veto('record');
            return compaction;
          }
          return Promise.all([
            compaction,
            this.streamPump.sendMessage(
              sessionId,
              automaticContinuation.text,
              undefined,
              undefined,
              {
                automaticContinuation,
                origin: { kind: 'auto-continuation' },
                background: true,
              },
            ),
          ]).then(() => undefined);
        },
        beforeLiveStatsDispose: releaseStreamTaps,
        onStreamEnd: () => {
          releaseStreamTaps();
          remoteQuery?.streamEnded();
        },
        sessionToken: rec.token,
        usageCostSource: rec.usageCostSource,
        accountingAuthEnv: rec.accountingAuthEnv,
        capacityRoute: rec.capacityRoute,
      };
    } catch (err) {
      await named?.dispose();
      if (rec) {
        this.registry.remove(rec);
      }

      // The watchdog is only armed once StreamTransformer calls start(); it is
      // never started on this init-failure path, but stop() defensively
      // guarantees the timer can never fire after rollback.
      activityWatchdog.stop();
      recordAbortSafely(this.logger, () =>
        this.registry.recordAbort(rec, 'query.initialization-failed'),
      );
      abortController.abort();
      this.logger.error(
        `[SessionLifecycle] Query init failed for session ${sessionId}; rolling back pre-registration`,
        named
          ? new Error(
              `Named account query initialization refused (reason: ${namedRefusalReason(err)}).`,
            )
          : err instanceof Error
            ? err
            : new Error(String(err)),
      );
      throw named ? rewrapNamedRefusal(err) : err;
    }
  }

  /** Resolve pending permissions before closing the SDK transport. */
  private endBrokenProviderTurn(
    rec: SessionRecord,
    error: ProviderTurnEndError,
  ): void {
    try {
      this.permissionHandler.cleanupPendingPermissions(rec.tabId);
    } catch (cleanupErr: unknown) {
      this.logger.warn(
        '[SessionLifecycle] Failed to clean up pending permissions after a provider failure',
        cleanupErr instanceof Error
          ? cleanupErr
          : new Error(String(cleanupErr)),
      );
    }
    recordAbortSafely(this.logger, () =>
      this.registry.recordAbort(rec, 'query.provider-turn-failed'),
    );
    rec.abortController.abort(error);
  }

  /**
   * The capability policy for this session's own cwd. `undefined` only when
   * no workspace path is known — the builder rejects that session anyway.
   * Never throws: a missing or failing resolver yields an unverified policy.
   */
  private async resolveCapabilityPolicy(
    projectPath: string | undefined,
    pluginConfigAncestorRoots?: readonly string[],
  ): Promise<EffectiveCapabilitySet | undefined> {
    if (typeof projectPath !== 'string' || projectPath.trim() === '') {
      return undefined;
    }
    return resolveSessionCapabilityPolicy(
      this.capabilityResolver,
      projectPath,
      this.logger,
      pluginConfigAncestorRoots,
    );
  }

  /**
   * Bring the harness in line with `policy`, bounded, before the query starts.
   *
   * Skipped for an unverified policy: the reconciler freezes on an unknown
   * policy, and the session already runs with `skills: []`, so a pass could
   * only write or remove copies against a policy nobody could read.
   *
   * An unacknowledged pass is logged and the session continues. For a Claude
   * session that is safe, because `skillOverrides` already denies every
   * disabled skill natively whatever the copies on disk say.
   *
   * The catch is belt-and-braces. `HarnessPolicySync.apply` is built on a port
   * that never throws, but this call sits INSIDE `executeQuery`'s try block,
   * whose catch tears the session registration down and rethrows — so a broken
   * contract would turn a harness hiccup into a failed chat message.
   */
  private async syncHarnessToPolicy(
    policy: EffectiveCapabilitySet | undefined,
  ): Promise<void> {
    if (policy === undefined || this.harnessPolicySync === null) return;
    if (policy.status !== 'verified') {
      this.logger.warn(
        '[SessionLifecycle] Capability policy is unverified — harness sync skipped',
        { physicalRoot: policy.physicalRoot, reasons: policy.reasons },
      );
      return;
    }
    try {
      const { acknowledged } = await this.harnessPolicySync.apply(
        policy.physicalRoot,
        policy.harnessFingerprint,
      );
      if (!acknowledged) {
        this.logger.warn(
          '[SessionLifecycle] Harness did not acknowledge the capability policy (session continues; skillOverrides still denies disabled skills)',
          {
            physicalRoot: policy.physicalRoot,
            fingerprint: policy.harnessFingerprint,
          },
        );
      }
    } catch (error: unknown) {
      this.logger.warn(
        '[SessionLifecycle] Harness policy sync threw (ignored; session continues)',
        {
          error: error instanceof Error ? error.message : String(error),
        },
      );
    }
  }
}
