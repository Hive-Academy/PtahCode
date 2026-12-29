import {
  ProcessStartTimeProbe,
  type SessionEndCallbackRegistry,
  type SessionHistoryRouter,
  type SessionIdResolvedCallbackRegistry,
  type SessionLifecycleManager,
  type SessionTurnStateRegistry,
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
  readonly turnStateRegistry?: Pick<
    SessionTurnStateRegistry,
    'get' | 'generatingSessions' | 'onGeneratingChange'
  >;
  readonly sessionLifecycle?: Pick<SessionLifecycleManager, 'find'>;
  readonly contextUsagePort?: BotHostContextUsageReader;
  readonly historyRouter?: Pick<SessionHistoryRouter, 'readSessionHistory'>;
  readonly runRepository?: Pick<BotRunRepository, 'listActiveRollovers'>;
  readonly processStartTimeProbe?: Pick<
    ProcessStartTimeProbe,
    'supported' | 'toleranceMs' | 'probe'
  >;
}

const EMITTED_REVISION_CAP = 512;
const PENDING_RETIREMENT_CAP = 256;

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

    let result: BotSessionLaunchResult;
    try {
      result = await this.deps.chatSession.startBotSession({
        botId: input.botId,
        tabId: input.tabId,
        workspacePath: input.workspaceRoot,
        prompt: input.prompt,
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

    let result: BotSessionLaunchResult;
    try {
      result = await this.deps.chatSession.continueBotSession({
        botId: input.botId,
        sessionId: input.sessionId as SessionId,
        tabId: input.tabId,
        workspacePath: input.workspaceRoot,
        prompt: input.prompt,
        systemPrompt: input.systemPrompt,
        model: input.config.model,
        ...(parsedEffort.effort !== undefined
          ? { effort: parsedEffort.effort }
          : {}),
        clientMessageId: input.runId,
        permissionLevel: input.config.policy.initialLevel,
        ...(input.signal
          ? { isCancelled: () => input.signal?.aborted === true }
          : {}),
      });
    } catch (error: unknown) {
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

  async retireUnboundSession(tabId: string): Promise<boolean> {
    const record = this.deps.sessionLifecycle?.find(tabId);
    const activeId = record?.realSessionId ?? tabId;
    const isActive =
      this.deps.sdkAdapter.isSessionActive(activeId as SessionId) ||
      (activeId !== tabId &&
        this.deps.sdkAdapter.isSessionActive(tabId as SessionId));
    if (!isActive) {
      return false;
    }
    try {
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
    if (this.deps.turnStateRegistry?.get(sessionId)?.phase === 'generating') {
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
          if (!targetSessionId || !isTerminalTurnPhase(event.phase)) return;
          this.emitTerminalTurnState(targetSessionId, tabId, event);
        },
      );
      this.upstreamUnsubscribers.push(unsub);
    }

    if (this.deps.turnStateRegistry) {
      for (const entry of this.deps.turnStateRegistry.generatingSessions()) {
        this.knownGeneratingIds.add(entry.sessionId);
      }
      const unsub = this.deps.turnStateRegistry.onGeneratingChange(() => {
        const registry = this.deps.turnStateRegistry;
        if (!registry) return;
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
      });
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
    this.emit({
      type: 'turn-settled',
      ...(tabId ? { tabId } : {}),
      sessionId,
      outcome,
      ...(errorCode !== undefined ? { errorCode } : {}),
      ...(error !== undefined ? { error } : {}),
      ...(promptTooLong ? { promptTooLong: true } : {}),
      ...(contextUsage ? { contextUsage } : {}),
    });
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
