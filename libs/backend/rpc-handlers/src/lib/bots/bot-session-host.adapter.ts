import {
  ProcessStartTimeProbe,
  type SessionEndCallbackRegistry,
  type SessionHistoryRouter,
  type SessionIdResolvedCallbackRegistry,
  type SessionLifecycleManager,
  type SessionTurnStateRegistry,
  type StopCallbackRegistry,
  type BotTurnDispatch,
} from '@ptah-extension/agent-sdk';
import type {
  ActiveProviderResolver,
  WorkspaceProviderProfileResolver,
} from '@ptah-extension/auth-providers';
import type {
  BotCatalogPort,
  BotHostEvent,
  BotHostIdentity,
  BotHostResolution,
  BotHostResolveInput,
  BotHostSendInput,
  BotHostSendResult,
  BotHostStartInput,
  BotHostStartResult,
  BotHostSummarizeInput,
  BotHostSummarizeResult,
  BotSessionHostPort,
} from '@ptah-extension/bots';
import type { IHarnessSourceResolver } from '@ptah-extension/harness-sync';
import type { BotRunRepository } from '@ptah-extension/persistence-sqlite';
import type { ModelSettings } from '@ptah-extension/settings-core';
import {
  isTerminalTurnPhase,
  stripSpokenBlock,
  type BotRolloverPrompt,
  type IAgentAdapter,
  type SessionId,
  type SessionTurnState,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  BotSessionLaunchResult,
  ChatSessionService,
} from '../chat/session/chat-session.service';
import type { ChatStreamBroadcaster } from '../chat/streaming/chat-stream-broadcaster.service';
import {
  botTurnAttachments,
  checkBotHostProcessAlive,
  classifyTurnOutcome,
  mapHostErrorToCode,
  mapSessionEndCauseToErrorCode,
  parseClaudeEffort,
  safeErrorDetail,
  safePublicHostReason,
  sanitizeSessionEndReason,
} from './bot-session-host-helpers';
import { resolveBotHostExecution } from './bot-session-host-resolution';
import type { BotRunAttendanceRegistry } from './bot-run-attendance.registry';
import {
  turnUsageBetween,
  type BotHostSessionStats,
  type BotHostSessionStatsReader,
} from './bot-turn-usage';
import { runBotHostRolloverSummary } from './bot-session-host-summary';

export interface BotHostContextUsageReader {
  getLast(sessionId: string):
    | {
        readonly totalTokens: number;
        readonly maxTokens: number;
        readonly autoCompactThreshold?: number;
      }
    | undefined;
}

export interface BotSessionHostDependencies {
  readonly logger: Pick<Logger, 'debug' | 'warn' | 'info' | 'error'>;
  readonly chatSession: Pick<
    ChatSessionService,
    'startBotSession' | 'continueBotSession'
  >;
  readonly sdkAdapter: Pick<
    IAgentAdapter,
    'isSessionActive' | 'interruptSession' | 'interruptCurrentTurn'
  >;
  readonly activeProvider?: Pick<
    ActiveProviderResolver,
    'resolveActiveAuthForPath'
  >;
  readonly workspaceProviderProfileResolver: Pick<
    WorkspaceProviderProfileResolver,
    'resolveStoredModel' | 'resolveProviderProfileForWorkspace'
  >;
  readonly modelSettings: Pick<ModelSettings, 'selectedModel'>;
  readonly catalog?: Pick<BotCatalogPort, 'read'>;
  readonly harnessSources?: Pick<IHarnessSourceResolver, 'resolve'>;
  readonly streamBroadcaster?: Pick<ChatStreamBroadcaster, 'onTurnState'>;
  readonly sessionIdResolvedEvents?: Pick<
    SessionIdResolvedCallbackRegistry,
    'register'
  >;
  readonly sessionEndEvents?: Pick<SessionEndCallbackRegistry, 'register'>;
  /** Required: a dispatched run settles only on an end the registry recorded. */
  readonly turnStateRegistry: Pick<
    SessionTurnStateRegistry,
    'get' | 'generatingSessions' | 'onGeneratingChange' | 'lastTurnEnd'
  >;
  /**
   * `onBotTurnDispatched` is optional: without it no turn is bound to a run,
   * so every settle carries no run id and settles nothing.
   */
  readonly sessionLifecycle?: Pick<SessionLifecycleManager, 'find'> &
    Partial<Pick<SessionLifecycleManager, 'onBotTurnDispatched'>>;
  readonly contextUsagePort?: BotHostContextUsageReader;
  /**
   * Session totals. The stream adds each accepted SDK result to them before it
   * publishes the terminal state of the turn. Absent: settles carry no usage.
   */
  readonly sessionStats?: BotHostSessionStatsReader;
  /** Full final text of each turn. Absent: settles carry no result text. */
  readonly stopEvents?: Pick<StopCallbackRegistry, 'register'>;
  readonly historyRouter?: Pick<SessionHistoryRouter, 'readSessionHistory'>;
  readonly runRepository?: Pick<BotRunRepository, 'listActiveRollovers'>;
  readonly processStartTimeProbe?: Pick<
    ProcessStartTimeProbe,
    'supported' | 'toleranceMs' | 'probe'
  >;
  /**
   * Binds each started or continued run to its tab so the permission handler
   * can tell whether a person attends it. Absent: every run is unattended.
   */
  readonly attendance?: Pick<
    BotRunAttendanceRegistry,
    'bindRun' | 'releaseRun'
  >;
}

const EMITTED_REVISION_CAP = 512;
const PENDING_RETIREMENT_CAP = 256;
const RUN_TRACKING_CAP = 512;
const RESULT_TEXT_MAX_LENGTH = 100_000;

function setCapped<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (!map.has(key) && map.size >= RUN_TRACKING_CAP) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) {
      map.delete(oldest);
    }
  }
  map.set(key, value);
}

/** The run whose turn the stream dispatched, shared by every key of its session. */
interface TurnRunBinding {
  readonly runId: string;
  /** Turn-end sequence at dispatch; the run's own turn end is newer. */
  turnEndFloor: number;
  /**
   * Prompt id of the interrupted previous turn whose retirement the stream
   * reported as still to be drained at dispatch. The end that retires that
   * prompt is the previous turn's and does not settle this run; any other end
   * does, so a retirement that is abandoned instead of drained cannot strand
   * the run. Cleared by that end.
   */
  previousRetirementId: string | null;
  /**
   * Session totals before this turn; `null` for a session with no earlier turn
   * and `undefined` while they are unknown.
   */
  statsBefore: BotHostSessionStats | null | undefined;
  resultText?: string;
}

type TurnEndMark = NonNullable<
  ReturnType<SessionTurnStateRegistry['lastTurnEnd']>
>;

interface PendingRetirementEntry {
  readonly retirementId: string;
  readonly keys: readonly string[];
}

/**
 * Adapts {@link BotSessionHostPort} onto {@link ChatSessionService} and the
 * SDK lifecycle registries, keeping `bots` decoupled from `agent-sdk` and
 * `rpc-handlers`.
 */
export class BotSessionHostAdapter implements BotSessionHostPort {
  private readonly startedAt = Math.max(
    0,
    Math.trunc(Date.now() - process.uptime() * 1000),
  );
  private readonly processProbe: Pick<
    ProcessStartTimeProbe,
    'supported' | 'toleranceMs' | 'probe'
  >;
  private readonly listeners = new Set<(event: BotHostEvent) => void>();
  private readonly upstreamUnsubscribers: Array<() => void> = [];
  private readonly emittedTerminalRevisions = new Map<string, number>();
  private readonly pendingRetirements = new Map<
    string,
    PendingRetirementEntry
  >();
  private readonly activeRolloverSummaries = new Map<string, number>();
  private readonly summaryCancelHandlers = new Map<string, Set<() => void>>();
  private readonly knownGeneratingIds = new Set<string>();
  /**
   * Run whose admitted turn the stream handed to the SDK, keyed by every id
   * of that session (stream key, tab id, SDK session id). Bound at dispatch;
   * only a real turn end after it, and not a pending end of the previous
   * turn, settles it.
   */
  private readonly turnRunBySession = new Map<string, TurnRunBinding>();

  constructor(private readonly deps: BotSessionHostDependencies) {
    this.processProbe =
      deps.processStartTimeProbe ?? new ProcessStartTimeProbe();
  }

  resolve(input: BotHostResolveInput): Promise<BotHostResolution> {
    return resolveBotHostExecution(this.deps, input);
  }

  async start(input: BotHostStartInput): Promise<BotHostStartResult> {
    if (input.signal?.aborted) {
      return {
        started: false,
        code: 'SESSION_ENDED',
        reason: safePublicHostReason(
          'SESSION_ENDED',
          'Bot session start was cancelled.',
        ),
        confirmedNotDelivered: true,
      };
    }
    const parsedEffort = parseClaudeEffort(input.config.effort);
    if (!parsedEffort.ok) {
      return {
        started: false,
        code: parsedEffort.code,
        reason: parsedEffort.reason,
        confirmedNotDelivered: true,
      };
    }

    this.dropStaleTurnRun([input.tabId]);
    // Bound before the launch: the run's first tool call can prompt while
    // the launch is still in flight.
    this.deps.attendance?.bindRun(input.runId, input.tabId);
    let result: BotSessionLaunchResult;
    try {
      result = await this.deps.chatSession.startBotSession({
        botId: input.botId,
        tabId: input.tabId,
        workspacePath: input.workspaceRoot,
        prompt: input.prompt,
        ...botTurnAttachments(input),
        systemPrompt: input.systemPrompt,
        model: input.config.model,
        ...(parsedEffort.effort !== undefined
          ? { effort: parsedEffort.effort }
          : {}),
        name: input.botName,
        clientMessageId: input.runId,
        permissionLevel: input.config.policy.initialLevel,
        ...(input.signal
          ? { isCancelled: () => input.signal?.aborted === true }
          : {}),
      });
    } catch (error: unknown) {
      this.deps.attendance?.releaseRun(input.runId);
      const code = mapHostErrorToCode(error);
      this.deps.logger.warn('[BotSessionHostAdapter] Bot session start threw', {
        botId: input.botId,
        tabId: input.tabId,
        code,
        error: safeErrorDetail(error),
      });
      return {
        started: false,
        code,
        reason: safePublicHostReason(code, 'Failed to start bot session.'),
      };
    }

    if (!result.success) {
      this.deps.attendance?.releaseRun(input.runId);
      const code = result.errorCode ?? 'PROVIDER_SESSION_RUNTIME_FAILED';
      this.deps.logger.warn(
        '[BotSessionHostAdapter] Bot session start failed',
        {
          botId: input.botId,
          tabId: input.tabId,
          code,
          error: result.error,
        },
      );
      return {
        started: false,
        code,
        reason: safePublicHostReason(code, 'Failed to start bot session.'),
        ...(result.confirmedNotDelivered === true
          ? { confirmedNotDelivered: true }
          : {}),
      };
    }
    const resolvedSessionId = this.deps.sessionLifecycle?.find(
      input.tabId,
    )?.realSessionId;
    return {
      started: true,
      ...(resolvedSessionId ? { sessionId: resolvedSessionId } : {}),
    };
  }

  async send(input: BotHostSendInput): Promise<BotHostSendResult> {
    if (input.signal?.aborted) {
      return {
        sent: false,
        code: 'SESSION_ENDED',
        reason: safePublicHostReason(
          'SESSION_ENDED',
          'Bot session continuation was cancelled.',
        ),
        confirmedNotDelivered: true,
      };
    }
    const parsedEffort = parseClaudeEffort(input.config.effort);
    if (!parsedEffort.ok) {
      return {
        sent: false,
        code: parsedEffort.code,
        reason: parsedEffort.reason,
        confirmedNotDelivered: true,
      };
    }

    this.dropStaleTurnRun([input.sessionId, input.tabId]);
    this.deps.attendance?.bindRun(input.runId, input.tabId);
    let result: BotSessionLaunchResult;
    try {
      result = await this.deps.chatSession.continueBotSession({
        botId: input.botId,
        sessionId: input.sessionId as SessionId,
        tabId: input.tabId,
        workspacePath: input.workspaceRoot,
        prompt: input.prompt,
        ...botTurnAttachments(input),
        systemPrompt: input.systemPrompt,
        model: input.config.model,
        ...(parsedEffort.effort !== undefined
          ? { effort: parsedEffort.effort }
          : {}),
        clientMessageId: input.runId,
        botRunId: input.runId,
        permissionLevel: input.config.policy.initialLevel,
        ...(input.signal
          ? { isCancelled: () => input.signal?.aborted === true }
          : {}),
      });
    } catch (error: unknown) {
      this.deps.attendance?.releaseRun(input.runId);
      const code = mapHostErrorToCode(error);
      this.deps.logger.warn('[BotSessionHostAdapter] Bot message send threw', {
        botId: input.botId,
        sessionId: input.sessionId,
        code,
        error: safeErrorDetail(error),
      });
      return {
        sent: false,
        code,
        reason: safePublicHostReason(code, 'Failed to send bot message.'),
      };
    }

    if (!result.success) {
      this.deps.attendance?.releaseRun(input.runId);
      const code = result.errorCode ?? 'PROVIDER_SESSION_RUNTIME_FAILED';
      this.deps.logger.warn('[BotSessionHostAdapter] Bot message send failed', {
        botId: input.botId,
        sessionId: input.sessionId,
        code,
        error: result.error,
      });
      return {
        sent: false,
        code,
        reason: safePublicHostReason(code, 'Failed to send bot message.'),
        ...(result.confirmedNotDelivered === true
          ? { confirmedNotDelivered: true }
          : {}),
      };
    }
    return { sent: true };
  }

  async retireForRevision(
    tabId: string,
    sessionId: string,
    retirementId?: string,
  ): Promise<void> {
    this.cancelActiveSummariesForSession(sessionId);
    if (!this.deps.sdkAdapter.isSessionActive(sessionId as SessionId)) {
      return;
    }
    if (retirementId !== undefined) {
      this.recordPendingRetirement(sessionId, tabId, retirementId);
    }
    try {
      await this.deps.sdkAdapter.interruptSession(
        sessionId as SessionId,
        'config-reinit',
      );
    } catch (error: unknown) {
      if (retirementId !== undefined) {
        this.clearPendingRetirement(sessionId, tabId, retirementId);
      }
      throw error;
    }
  }

  async retireUnboundSession(tabId: string, mode?: 'idle'): Promise<boolean> {
    try {
      const record = this.deps.sessionLifecycle?.find(tabId);
      const activeId = record?.realSessionId ?? tabId;
      const isActive =
        this.deps.sdkAdapter.isSessionActive(activeId as SessionId) ||
        (activeId !== tabId &&
          this.deps.sdkAdapter.isSessionActive(tabId as SessionId));
      if (!isActive) return mode === 'idle';
      await this.deps.sdkAdapter.interruptSession(
        activeId as SessionId,
        'user-stop',
      );
      return true;
    } catch (error: unknown) {
      // degradation-audit: reported — logged; false tells the caller the retirement failed
      this.deps.logger.warn(
        '[BotSessionHostAdapter] Failed to retire unbound bot session',
        {
          tabId,
          error: safeErrorDetail(error),
        },
      );
      return false;
    }
  }

  async interruptTurn(sessionId: string): Promise<boolean> {
    this.cancelActiveSummariesForSession(sessionId);
    return this.deps.sdkAdapter.interruptCurrentTurn(
      sessionId as SessionId,
      'user-stop',
    );
  }

  async end(sessionId: string): Promise<void> {
    this.cancelActiveSummariesForSession(sessionId);
    await this.deps.sdkAdapter.interruptSession(
      sessionId as SessionId,
      'parent-stop',
    );
  }

  contextUsage(sessionId: string): BotRolloverPrompt | null {
    const reading = this.deps.contextUsagePort?.getLast(sessionId);
    if (
      !reading ||
      !Number.isFinite(reading.totalTokens) ||
      !Number.isFinite(reading.maxTokens) ||
      reading.maxTokens <= 0
    ) {
      return null;
    }
    const limit =
      reading.autoCompactThreshold !== undefined &&
      Number.isFinite(reading.autoCompactThreshold) &&
      reading.autoCompactThreshold > 0
        ? Math.min(reading.autoCompactThreshold, reading.maxTokens)
        : reading.maxTokens;
    return {
      usedTokens: Math.max(0, Math.trunc(reading.totalTokens)),
      limitTokens: Math.max(1, Math.trunc(limit)),
    };
  }

  async summarize(
    input: BotHostSummarizeInput,
  ): Promise<BotHostSummarizeResult> {
    if (input.runId) {
      this.dropStaleTurnRun([input.sessionId, input.tabId]);
    }
    this.incrementActiveRolloverSummary(input.conversationId);
    let cancelled = false;
    const cancel = (): void => {
      cancelled = true;
    };
    const unregisterCancel = this.registerSummaryCancel(
      input.sessionId,
      cancel,
    );
    try {
      return await runBotHostRolloverSummary(
        {
          logger: this.deps.logger,
          chatSession: this.deps.chatSession,
          historyRouter: this.deps.historyRouter,
          turnStateRegistry: this.deps.turnStateRegistry,
          subscribe: (listener) => this.subscribe(listener),
          interruptTurn: (sessionId) => this.interruptTurn(sessionId),
          endSession: (sessionId) => this.end(sessionId),
          isCancelled: () => cancelled,
        },
        input,
      );
    } finally {
      unregisterCancel();
      this.decrementActiveRolloverSummary(input.conversationId);
    }
  }

  subscribe(listener: (event: BotHostEvent) => void): () => void {
    this.listeners.add(listener);
    this.ensureUpstreamSubscriptions();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.teardownUpstreamSubscriptions();
      }
    };
  }

  isTurnActive(sessionId: string): boolean {
    if (this.deps.turnStateRegistry.get(sessionId)?.phase === 'generating') {
      return true;
    }
    const record = this.deps.sessionLifecycle?.find(sessionId);
    return Boolean(record && (record.turnInFlight || record.nativeTurnActive));
  }

  isProcessAlive(pid: number, startedAt: number | null): Promise<boolean> {
    return checkBotHostProcessAlive({
      pid,
      startedAt,
      ownPid: process.pid,
      ownStartedAt: this.startedAt,
      probe: this.processProbe,
    });
  }

  async isRolloverOwnerAlive(
    conversationId: string,
    token: string,
  ): Promise<boolean> {
    if ((this.activeRolloverSummaries.get(conversationId) ?? 0) > 0) {
      return true;
    }
    if (!this.deps.runRepository) {
      return false;
    }
    try {
      const conv = this.deps.runRepository
        .listActiveRollovers()
        .find(
          (entry) =>
            entry.id === conversationId && entry.rolloverToken === token,
        );
      if (!conv || conv.rolloverOwnerPid === null) {
        return false;
      }
      return await this.isProcessAlive(
        conv.rolloverOwnerPid,
        conv.rolloverOwnerStartedAt,
      );
    } catch (error: unknown) {
      // degradation-audit: reported — logged; false tells the caller the owner liveness is unknown
      this.deps.logger.warn(
        '[BotSessionHostAdapter] Failed to probe rollover owner liveness',
        {
          conversationId,
          error: safeErrorDetail(error),
        },
      );
      return false;
    }
  }

  hostIdentity(): BotHostIdentity {
    return { pid: process.pid, startedAt: this.startedAt };
  }

  private incrementActiveRolloverSummary(conversationId: string): void {
    const prev = this.activeRolloverSummaries.get(conversationId) ?? 0;
    this.activeRolloverSummaries.set(conversationId, prev + 1);
  }

  private registerSummaryCancel(
    sessionId: string,
    cancel: () => void,
  ): () => void {
    let handlers = this.summaryCancelHandlers.get(sessionId);
    if (!handlers) {
      handlers = new Set();
      this.summaryCancelHandlers.set(sessionId, handlers);
    }
    handlers.add(cancel);
    return () => {
      const current = this.summaryCancelHandlers.get(sessionId);
      if (!current) return;
      current.delete(cancel);
      if (current.size === 0) {
        this.summaryCancelHandlers.delete(sessionId);
      }
    };
  }

  private cancelActiveSummariesForSession(sessionId: string): void {
    const handlers = this.summaryCancelHandlers.get(sessionId);
    if (!handlers) return;
    for (const cancel of [...handlers]) {
      cancel();
    }
  }

  private decrementActiveRolloverSummary(conversationId: string): void {
    const current = this.activeRolloverSummaries.get(conversationId) ?? 0;
    if (current <= 1) {
      this.activeRolloverSummaries.delete(conversationId);
    } else {
      this.activeRolloverSummaries.set(conversationId, current - 1);
    }
  }

  private recordPendingRetirement(
    sessionId: string,
    tabId: string,
    retirementId: string,
  ): void {
    if (this.pendingRetirements.size >= PENDING_RETIREMENT_CAP) {
      const oldest = this.pendingRetirements.keys().next().value;
      if (oldest !== undefined) {
        this.pendingRetirements.delete(oldest);
      }
    }
    const keys =
      tabId && tabId !== sessionId ? [sessionId, tabId] : [sessionId];
    const entry: PendingRetirementEntry = { retirementId, keys };
    for (const key of keys) {
      this.pendingRetirements.set(key, entry);
    }
  }

  private clearPendingRetirement(
    sessionId: string,
    tabId: string,
    retirementId: string,
  ): void {
    for (const key of [sessionId, tabId]) {
      const current = this.pendingRetirements.get(key);
      if (current?.retirementId === retirementId) {
        this.pendingRetirements.delete(key);
      }
    }
  }

  private consumePendingRetirement(sessionId: string): string | undefined {
    const entry = this.pendingRetirements.get(sessionId);
    if (!entry) return undefined;
    for (const key of entry.keys) {
      if (this.pendingRetirements.get(key) === entry) {
        this.pendingRetirements.delete(key);
      }
    }
    return entry.retirementId;
  }

  private ensureUpstreamSubscriptions(): void {
    if (this.upstreamUnsubscribers.length > 0) return;

    if (this.deps.sessionIdResolvedEvents) {
      const unsub = this.deps.sessionIdResolvedEvents.register(
        ({ tabId, realSessionId }) => {
          if (!tabId) return;
          const binding = this.turnRunBySession.get(tabId);
          if (binding !== undefined) {
            setCapped(this.turnRunBySession, realSessionId, binding);
          }
          this.emit({
            type: 'session-bound',
            tabId,
            sessionId: realSessionId,
          });
        },
      );
      this.upstreamUnsubscribers.push(unsub);
    }

    if (this.deps.streamBroadcaster) {
      const unsub = this.deps.streamBroadcaster.onTurnState(
        ({ tabId, sessionId, event }) => {
          const targetSessionId = sessionId ?? tabId;
          if (!targetSessionId) return;
          if (!isTerminalTurnPhase(event.phase)) {
            this.noteStatsBefore(targetSessionId, tabId);
            return;
          }
          this.emitTerminalTurnState(targetSessionId, tabId, event);
        },
      );
      this.upstreamUnsubscribers.push(unsub);
    }

    for (const entry of this.deps.turnStateRegistry.generatingSessions()) {
      this.knownGeneratingIds.add(entry.sessionId);
    }
    const unsubGenerating = this.deps.turnStateRegistry.onGeneratingChange(
      () => {
        const registry = this.deps.turnStateRegistry;
        const currentGenerating = new Set(
          registry.generatingSessions().map((s) => s.sessionId),
        );
        for (const previousId of [...this.knownGeneratingIds]) {
          if (currentGenerating.has(previousId)) continue;
          this.knownGeneratingIds.delete(previousId);
          const state = registry.get(previousId);
          if (state && isTerminalTurnPhase(state.phase)) {
            this.emitTerminalTurnState(previousId, undefined, state);
          }
        }
        for (const id of currentGenerating) {
          this.knownGeneratingIds.add(id);
        }
      },
    );
    this.upstreamUnsubscribers.push(unsubGenerating);

    if (this.deps.stopEvents) {
      const unsub = this.deps.stopEvents.register((stop) => {
        const binding = this.turnRunBySession.get(stop.sessionId);
        if (binding === undefined || stop.lastAssistantMessage === null) return;
        binding.resultText = stripSpokenBlock(stop.lastAssistantMessage).slice(
          0,
          RESULT_TEXT_MAX_LENGTH,
        );
      });
      this.upstreamUnsubscribers.push(unsub);
    }

    const lifecycle = this.deps.sessionLifecycle;
    if (lifecycle?.onBotTurnDispatched) {
      const unsub = lifecycle.onBotTurnDispatched((dispatch) =>
        this.bindDispatchedRun(dispatch),
      );
      this.upstreamUnsubscribers.push(unsub);
    }

    if (this.deps.sessionEndEvents) {
      const unsub = this.deps.sessionEndEvents.register(
        ({ sessionId, cause }) => {
          const reason = sanitizeSessionEndReason(cause);
          if (reason !== cause) {
            this.deps.logger.warn(
              '[BotSessionHostAdapter] Sanitized unexpected session end cause',
              {
                sessionId,
                cause: typeof cause === 'string' ? cause : typeof cause,
              },
            );
          }
          const retirementId =
            reason === 'config-reinit'
              ? this.consumePendingRetirement(sessionId)
              : undefined;
          if (reason !== 'config-reinit') {
            // A planned retirement can end the old query after the next run
            // was dispatched; any other end settles the active run, so the
            // run tracking of this session is over.
            this.forgetSessionRuns(sessionId);
          }
          this.emit({
            type: 'session-ended',
            sessionId,
            reason,
            errorCode: mapSessionEndCauseToErrorCode(reason),
            ...(retirementId !== undefined ? { retirementId } : {}),
          });
        },
      );
      this.upstreamUnsubscribers.push(unsub);
    }
  }

  private teardownUpstreamSubscriptions(): void {
    while (this.upstreamUnsubscribers.length > 0) {
      const unsub = this.upstreamUnsubscribers.pop();
      unsub?.();
    }
    this.knownGeneratingIds.clear();
  }

  private emitTerminalTurnState(
    sessionId: string,
    tabId: string | undefined,
    state: SessionTurnState,
  ): void {
    const lastEmitted = this.emittedTerminalRevisions.get(sessionId);
    if (lastEmitted !== undefined && lastEmitted >= state.revision) {
      return;
    }
    if (this.emittedTerminalRevisions.size >= EMITTED_REVISION_CAP) {
      const oldest = this.emittedTerminalRevisions.keys().next().value;
      if (oldest !== undefined) {
        this.emittedTerminalRevisions.delete(oldest);
      }
    }
    this.emittedTerminalRevisions.set(sessionId, state.revision);

    const { outcome, errorCode, error, promptTooLong, unexpectedError } =
      classifyTurnOutcome(state);
    if (unexpectedError !== undefined) {
      this.deps.logger.warn(
        '[BotSessionHostAdapter] Suppressed unvalidated turn error payload',
        {
          sessionId,
          error: unexpectedError,
        },
      );
    }
    const contextUsage = this.contextUsage(sessionId) ?? undefined;
    const run = this.takeTurnRun(sessionId, tabId);
    const usage = run && this.turnUsage(run, sessionId, [sessionId, tabId]);
    this.emit({
      type: 'turn-settled',
      ...(tabId ? { tabId } : {}),
      sessionId,
      ...(run ? { runId: run.runId } : {}),
      outcome,
      ...(errorCode !== undefined ? { errorCode } : {}),
      ...(error !== undefined ? { error } : {}),
      ...(promptTooLong ? { promptTooLong: true } : {}),
      ...(contextUsage ? { contextUsage } : {}),
      ...(usage ? { usage } : {}),
      ...(run?.resultText !== undefined ? { resultText: run.resultText } : {}),
    });
  }

  private readStats(
    keys: readonly (string | null | undefined)[],
  ): BotHostSessionStats | undefined {
    for (const key of keys) {
      const stats = key ? this.deps.sessionStats?.snapshot(key) : null;
      if (stats) return stats;
    }
    return undefined;
  }

  /** Totals that were not readable at dispatch are read when the turn streams. */
  private noteStatsBefore(sessionId: string, tabId: string | undefined): void {
    const binding = this.turnRunBySession.get(sessionId);
    if (binding === undefined || binding.statsBefore !== undefined) return;
    binding.statsBefore = this.readStats([sessionId, tabId]);
  }

  private turnUsage(
    run: TurnRunBinding,
    sessionId: string,
    keys: readonly (string | undefined)[],
  ): ReturnType<typeof turnUsageBetween> {
    const after = this.readStats(keys);
    if (run.statsBefore === undefined || after === undefined) return undefined;
    const record = this.deps.sessionLifecycle?.find(sessionId);
    return turnUsageBetween(
      run.statsBefore,
      after,
      record?.usageCostSource === 'reported',
    );
  }

  /**
   * Binds the run of an admitted bot turn to its session at the moment the
   * stream hands the turn to the SDK. A binding left by a turn that ended
   * without a terminal state is replaced, so it cannot take this turn's settle.
   * The binding records the turn-end sequence at dispatch, and the prompt id
   * of a previous turn whose retirement is still to be drained, so only this
   * turn's own end settles the run.
   */
  private bindDispatchedRun(dispatch: BotTurnDispatch): void {
    const keys = [
      ...new Set(
        [dispatch.sessionId, dispatch.tabId, dispatch.realSessionId].filter(
          (key): key is string => typeof key === 'string' && key.length > 0,
        ),
      ),
    ];
    for (const key of keys) {
      const previous = this.turnRunBySession.get(key);
      if (previous !== undefined) {
        this.forgetTurnRun(previous.runId);
      }
    }
    const binding: TurnRunBinding = {
      runId: dispatch.botRunId,
      turnEndFloor: this.lastTurnEnd(keys)?.sequence ?? 0,
      previousRetirementId: dispatch.previousEndRetirementId,
      statsBefore:
        dispatch.realSessionId === null ? null : this.readStats(keys),
    };
    for (const key of keys) {
      setCapped(this.turnRunBySession, key, binding);
    }
  }

  /**
   * Before a new run's prompt is handed over: drops a bound run of these
   * sessions whose turn is no longer active. Such a binding is left by a turn
   * whose query was retired without a terminal state, and it must not take a
   * terminal state that arrives before the new run is dispatched.
   */
  private dropStaleTurnRun(keys: readonly (string | undefined)[]): void {
    const ids = keys.filter((key): key is string => Boolean(key));
    // One binding sits under the tab id and the session id; the turn is
    // active when either id reports it.
    if (ids.some((key) => this.isTurnActive(key))) return;
    for (const key of ids) {
      const bound = this.turnRunBySession.get(key);
      if (bound !== undefined) {
        this.forgetTurnRun(bound.runId);
      }
    }
  }

  /**
   * Returns the run that owns the settling turn: the run bound when its turn
   * was dispatched, and only for that turn's own end.
   *
   * - A terminal state with no newer turn end since dispatch is a snapshot
   *   re-commit of the previous phase; it carries no run id.
   * - The end that retires the previous turn's prompt, pending at dispatch,
   *   is that turn's; it carries no run id and keeps the binding.
   * - An end the stream could not attribute (a result without a message id
   *   while the interrupted turn's result was owed) carries no run id and
   *   keeps the binding until the run's own end or the session end.
   * - A settle with no bound run carries no run id.
   */
  private takeTurnRun(
    sessionId: string,
    tabId: string | undefined,
  ): TurnRunBinding | undefined {
    const binding = this.turnRunBySession.get(sessionId);
    if (binding === undefined) return undefined;
    const turnEnd = this.lastTurnEnd([sessionId, tabId]);
    if (turnEnd === undefined || turnEnd.sequence <= binding.turnEndFloor) {
      return undefined;
    }
    const retiresPrevious =
      binding.previousRetirementId !== null &&
      turnEnd.clientMessageId === binding.previousRetirementId;
    if (retiresPrevious || turnEnd.unattributed) {
      if (retiresPrevious) binding.previousRetirementId = null;
      binding.turnEndFloor = Math.max(binding.turnEndFloor, turnEnd.sequence);
      // This end belongs to another turn, and so do its usage and text.
      binding.statsBefore = this.readStats([sessionId, tabId]);
      binding.resultText = undefined;
      this.deps.logger.debug(
        retiresPrevious
          ? '[BotSessionHostAdapter] Turn end of the previous turn skipped for the dispatched run'
          : '[BotSessionHostAdapter] Unattributed turn end keeps the dispatched run bound',
        { sessionId, runId: binding.runId },
      );
      return undefined;
    }
    this.forgetTurnRun(binding.runId);
    return binding;
  }

  /** The newest real turn end the registry reports for any of `keys`. */
  private lastTurnEnd(
    keys: readonly (string | undefined)[],
  ): TurnEndMark | undefined {
    const registry = this.deps.turnStateRegistry;
    let newest: TurnEndMark | undefined;
    for (const key of keys) {
      const mark = key ? registry.lastTurnEnd(key) : undefined;
      if (mark && mark.sequence > (newest?.sequence ?? 0)) newest = mark;
    }
    return newest;
  }

  /** Drops the bound run of a session that ended. */
  private forgetSessionRuns(sessionId: string): void {
    const bound = this.turnRunBySession.get(sessionId);
    if (bound !== undefined) {
      this.forgetTurnRun(bound.runId);
    }
  }

  /**
   * Drops every key (stream key, tab id, SDK session id) that still points at
   * `runId`, and the run's attendance: its turn is over.
   */
  private forgetTurnRun(runId: string): void {
    this.deps.attendance?.releaseRun(runId);
    for (const [key, value] of [...this.turnRunBySession]) {
      if (value.runId === runId) {
        this.turnRunBySession.delete(key);
      }
    }
  }

  private emit(event: BotHostEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (error: unknown) {
        this.deps.logger.error(
          '[BotSessionHostAdapter] Host event listener failed',
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    }
  }
}
