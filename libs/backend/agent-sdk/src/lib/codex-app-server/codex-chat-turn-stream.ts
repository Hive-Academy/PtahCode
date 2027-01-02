import { randomUUID } from 'node:crypto';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  CodexContext,
  CodexExecutionProfile,
  CodexReportedUsage,
  CodexRuntimeEvent,
  CodexTurnInput,
  CodexTurnReceipt,
} from '@ptah-extension/codex-runtime';
import {
  CodexTurnTooLargeError,
  CodexUnsupportedMethodError,
  isCodexSpawnRefusal,
} from '@ptah-extension/codex-runtime';
import type {
  FlatStreamEventUnion,
  IAgentAdapter,
  SessionId,
  SessionStatsEntry,
} from '@ptah-extension/shared';
import {
  calculateExactMessageCost,
  resolveContextCapacity,
} from '@ptah-extension/shared';
import {
  codexTurnDurationTotal,
  type CodexSessionUsageOwner,
  type CodexTurnDuration,
  type CodexUsageCheckpoint,
} from './codex-session-usage-owner';
import type {
  CodexChatAdapterPorts,
  CodexChatScope,
} from './codex-chat-adapter';
import {
  CodexChatAdapterError,
  isCodexChatAdapterError,
} from './codex-chat-adapter-error';
import type { CodexChatApprovalSink } from './codex-chat-approval-sink';
import type { CodexChatAdmission } from './codex-chat-admission';
import {
  CODEX_FAILURE_NOTICE,
  CodexChatEvents,
  tokenUsage,
  type CodexChatResult,
} from './codex-chat-events';
import {
  toTurnStateEvent,
  type SessionTurnStateRegistry,
} from '../helpers/session-turn-state.registry';
import type {
  SdkAdapterTurnEndedEvent,
  SdkAdapterTurnFailedEvent,
} from '../helpers/sdk-adapter-events.service';

export interface CodexChatSession {
  readonly id: SessionId;
  readonly token: string;
  readonly consumer?: 'chat' | 'gateway';
  /** Chat tab that opened the session, when it has one. */
  readonly tabId?: string;
  context: CodexContext;
  readonly profile: CodexExecutionProfile;
  readonly usageOwner: CodexSessionUsageOwner;
  readonly billingMode: 'subscription' | 'api-key' | 'unknown';
  /** Owner key of an API-key home (issue #1583); absent otherwise. */
  readonly ownerKey?: string;
  messageCount: number;
  readonly sink: CodexChatApprovalSink;
  readonly scope: CodexChatScope;
  readonly abort: AbortController;
  usage?: CodexReportedUsage;
  /**
   * The adapter's tracked settings (TrackedSession.settings); the turn's
   * stats row reads the effective model from here. The adapter keeps the
   * object current across setSessionModel, so read it per turn.
   */
  settings?: { model?: string };
  busy: boolean;
  turnId?: string;
  blocked: boolean;
  pendingInterrupt?: boolean;
  stopRequested?: boolean;
  closing?: Promise<void>;
  compacting?: Promise<void>;
  /** The last session snapshot a stats publish sent; a time-only update reuses it. */
  lastSessionStats?: SessionStatsEntry;
}

function failureNotice(
  session: CodexChatSession,
  turnId: string | undefined,
  notice = CODEX_FAILURE_NOTICE,
): FlatStreamEventUnion[] {
  if (session.consumer === 'gateway') return [];
  // Restored sessions keep finalized message IDs across host restarts.
  // Give each refusal before turn admission a fresh ID across restarts too.
  const messageId = `codex-error:${session.id}:${turnId ?? `start-${randomUUID()}`}`;
  const base = {
    timestamp: Date.now(),
    sessionId: session.id,
    source: 'complete' as const,
    messageId,
  };
  return [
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
      delta: notice,
      blockIndex: 0,
    },
  ];
}

/**
 * The provider-neutral turn lifecycle a native Codex turn publishes when it
 * settles. `SdkAdapterEvents` is its production implementation; the bus is what
 * `SessionSpawnerService` subscribes to so a child turn is counted and its
 * completion delivered.
 */
interface CodexTurnLifecycle {
  turnEnded(event: SdkAdapterTurnEndedEvent): void;
  turnFailed(event: SdkAdapterTurnFailedEvent): void;
}

interface CodexChatTurnDependencies {
  readonly turnState: Pick<
    SessionTurnStateRegistry,
    'markGenerating' | 'settleTurn' | 'recordFailure' | 'forceIdle' | 'openTurn'
  >;
  /**
   * Where the native terminal is published. Absent in hosts that compose no
   * adapter bus (the turn still settles its own turn state).
   */
  readonly turnLifecycle?: CodexTurnLifecycle;
  readonly logger: Logger;
  markUnsupported(context: CodexContext, method: string): boolean;
  completedTurn(id: SessionId): Promise<void>;
  callbacks: CodexChatAdapterPorts['callbacks'];
  stats: Parameters<IAgentAdapter['setResultStatsCallback']>[0];
  persistUsage(
    id: SessionId,
    checkpoint: CodexUsageCheckpoint,
    duration?: CodexTurnDuration,
  ): Promise<void>;
  /**
   * Store only the turn-time record beside the checkpoint (max wins). Used
   * when a turn exits without a stats publish; never touches the checkpoint,
   * its revision or the usage sink.
   */
  persistDuration(id: SessionId, duration: CodexTurnDuration): Promise<void>;
  interrupt(id: SessionId): Promise<boolean>;
  close(session: CodexChatSession): Promise<void>;
  notifyCompaction(session: CodexChatSession, trigger: 'auto'): void;
  error(
    code: CodexChatAdapterError['code'],
    operation: string,
  ): CodexChatAdapterError;
  failure(error: unknown, operation: string): CodexChatAdapterError;
  onIdle(session: CodexChatSession): void;
  readonly admission?: CodexChatAdmission;
  readonly answerCancellation?: AbortSignal;
}

/** Record a native turn's price once; a failed write remains retryable. */
export function recordTurnPriceOnce(
  turnId: string,
  pricedTurnIds: Set<string>,
  record: () => void,
): boolean {
  if (pricedTurnIds.has(turnId)) return false;
  record();
  pricedTurnIds.add(turnId);
  return true;
}

export async function* streamCodexChatTurn(
  session: CodexChatSession,
  input: CodexTurnInput,
  deps: CodexChatTurnDependencies,
  clientMessageId?: string,
  inboundPeer?: { readonly label: string },
): AsyncGenerator<FlatStreamEventUnion> {
  if (session.busy) throw deps.error('busy', 'turn');
  if (session.blocked || session.closing)
    throw deps.error('unavailable', 'turn');
  session.busy = true;
  const subscription = new AbortController();
  const abort = () => subscription.abort();
  session.abort.signal.addEventListener('abort', abort, { once: true });
  let terminal = false;
  let backgroundTimer: ReturnType<typeof setTimeout> | undefined;
  let terminalStatus: CodexChatResult['status'] | undefined;
  /** The terminal's own summary; it carries the turn's final assistant text. */
  let lastResult: CodexChatResult | undefined;
  let countedCompletedTurn = false;
  let turnSettled = false;
  let pendingTurnEnded: SdkAdapterTurnEndedEvent | undefined;
  let pendingTurnFailed: SdkAdapterTurnFailedEvent | undefined;
  const settleTurn = (status = terminalStatus) => {
    if (turnSettled || status === undefined) return;
    turnSettled = true;
    // The turn's stable correlation id, read while the turn is still open so a
    // second source of the same turn can dedupe on it (TASK_2026_2378 D11).
    // `0` when a host fake supplies no registry method.
    const turnRevision = deps.turnState.openTurn?.(session.id) ?? 0;
    const terminalReason =
      status === 'completed' ? 'completed' : 'aborted_streaming';
    const lastAssistantMessage =
      lastResult?.text ?? (projection?.currentText || null);
    if (status === 'failed') {
      deps.turnState.recordFailure(session.id, {
        error: 'unknown',
        terminalReason: null,
      });
      const settled = deps.turnState.settleTurn(session.id);
      if (deps.turnLifecycle) {
        pendingTurnFailed = {
          sessionId: session.id,
          cwd: session.profile.cwd,
          lastAssistantMessage,
          error: 'unknown',
          errorDetails: lastResult?.error ?? null,
          terminalReason: null,
          turnRevision,
          source: 'result',
          timestamp: Date.now(),
        };
      }
      return settled;
    }
    const settled = deps.turnState.settleTurn(session.id, terminalReason);
    if (!deps.turnLifecycle) return settled;
    pendingTurnEnded = {
      sessionId: session.id,
      cwd: session.profile.cwd,
      lastAssistantMessage,
      // Published after the turn releases its latch (and any native child drain).
      // Codex has no session crons.
      backgroundTasks: [],
      sessionCrons: [],
      terminalReason,
      turnRevision,
      timestamp: Date.now(),
    };
    return settled;
  };
  let exhausted = false;
  const started = Date.now();
  const startTokens = session.usageOwner.snapshot().tokens;
  let turnUsageObserved = false;
  let turnTerminalObserved = false;
  let events: AsyncIterator<CodexRuntimeEvent> | undefined;
  let projection: CodexChatEvents | undefined;
  let errorPresented = false;
  let failureNoticeEmitted = false;
  let terminalStateEmitted = false;
  let compactionActive = false;
  let admitted = false;
  /** Turn-time total the last successful usage persist stored. */
  let persistedDurationTotal: number | undefined;
  let admittedTurnId: string | undefined;
  /** Whether this turn sent its own `session:stats` result already. */
  let statsPublished = false;
  /**
   * Record this turn's wall time and, when no usage persist stored that
   * total yet, write it on its own (bounded, never throws). Safe to call on
   * every exit path: one value per turn (max wins) and the stored-total
   * check skip a repeat write.
   *
   * With `final`, a turn that sent no `session:stats` result sends one
   * time-only result, once. A detached exit passes `final: false`: its
   * drain still owns the turn and may publish the terminal's real stats.
   */
  const storeTurnTime = async (final: boolean): Promise<void> => {
    if (!admittedTurnId) return;
    session.usageOwner.recordTurnDuration(admittedTurnId, Date.now() - started);
    const duration = session.usageOwner.serializeDuration();
    const total = codexTurnDurationTotal(duration);
    if (total === 0) return;
    // After a stats publish stored this turn, only a real gain (a drain or a
    // slow exit) is worth a second write; a few ms of cleanup is not.
    if (
      persistedDurationTotal === undefined ||
      total - persistedDurationTotal >= TURN_TIME_MIN_GAIN_MS
    ) {
      // Marked stored only on success, so a failed or timed-out write is
      // retried once by the turn's final store.
      if (await persistTurnDuration(session.id, duration, deps))
        persistedDurationTotal = total;
    }
    if (final && !statsPublished) {
      statsPublished = true;
      publishTurnTime(session, startTokens, Date.now() - started, deps);
    }
  };
  let finishCompaction: (() => void) | undefined;
  let drainUsage:
    | {
        readonly publishStats: (result: CodexChatResult) => Promise<void>;
        readonly observeUsage: (event: CodexRuntimeEvent) => void;
      }
    | undefined;
  try {
    if (deps.answerCancellation?.aborted) {
      deps.admission?.ended();
      return;
    }
    if (session.abort.signal.aborted) throw deps.error('cancelled', 'turn');
    const eventStream = session.context.events(subscription.signal);
    events = eventStream[Symbol.asyncIterator]();
    const receipt: CodexTurnReceipt = await session.context.startTurn({
      ...input,
      signal: subscription.signal,
    });
    // startTurn only returns a receipt after revalidating the bound home and
    // payer. Freeze that evidence before callbacks, early results or drains.
    const { billingMode } = session;
    session.usageOwner.recordDispatchBillingMode(billingMode);
    session.turnId = receipt.turnId;
    admittedTurnId = receipt.turnId;
    admitted = true;
    deps.admission?.accepted();
    const turn = { ...session.context.identity, turnId: receipt.turnId };
    const callbacks = deps.callbacks(session.id, turn, billingMode);
    finishCompaction = () => {
      if (!compactionActive) return;
      compactionActive = false;
      callbacks.compaction('failed');
    };
    const pricedTurnIds = new Set<string>();
    const publishStats = async (result: CodexChatResult): Promise<void> => {
      const usage = result.usage;
      if (turnTerminalObserved && !turnUsageObserved)
        session.usageOwner.markMissingEvidence();
      // Codex Time is wall time per turn (approval waits included).
      const elapsed = Date.now() - started;
      session.usageOwner.recordTurnDuration(receipt.turnId, elapsed);
      const lifetime = session.usageOwner.snapshot(session.messageCount);
      const checkpoint = session.usageOwner.serialize();
      const turnTokens = {
        input: lifetime.tokens.input - startTokens.input,
        output: lifetime.tokens.output - startTokens.output,
        cacheRead: lifetime.tokens.cacheRead - startTokens.cacheRead,
        cacheCreation:
          lifetime.tokens.cacheCreation - startTokens.cacheCreation,
      };
      const tokens =
        usage?.inputTokens !== undefined && usage.outputTokens !== undefined
          ? tokenUsage(usage)
          : turnTokens;
      const evidenceModel = checkpoint.threads.find(
        (thread) =>
          thread.threadId === session.context.identity.threadId &&
          thread.turnId === session.turnId,
      )?.modelId;
      const model = evidenceModel ?? session.settings?.model;
      const pricingOptions = {
        billingMode,
        cacheSemantics: checkpoint.cacheSemanticsAmbiguous
          ? ('ambiguous' as const)
          : ('disjoint' as const),
        usageObserved: turnUsageObserved,
      };
      const turnPrice = calculateExactMessageCost(
        evidenceModel ?? '',
        {
          input: turnTokens.input,
          output: turnTokens.output,
          cacheHit: turnTokens.cacheRead,
          cacheCreation: turnTokens.cacheCreation,
        },
        pricingOptions,
      );
      // An early result can precede the terminal's fuller usage. Leave it
      // unpriced until that terminal arrives, while publishing latest stats.
      if (turnTerminalObserved && turnUsageObserved) {
        recordTurnPriceOnce(receipt.turnId, pricedTurnIds, () =>
          session.usageOwner.recordTurnPrice(turnPrice),
        );
      }
      const lifetimePrice = session.usageOwner.lifetimePrice();
      try {
        const duration = session.usageOwner.serializeDuration();
        await deps.persistUsage(
          session.id,
          session.usageOwner.serialize(),
          duration,
        );
        persistedDurationTotal = codexTurnDurationTotal(duration);
      } catch (error) {
        deps.logger.error(
          '[CodexChatAdapter] Native usage checkpoint persistence failed.',
          error instanceof Error ? error : new Error(String(error)),
        );
      }
      const usageReported =
        usage?.inputTokens !== undefined && usage.outputTokens !== undefined;
      // No usage and no observed terminal: publish nothing rather than
      // invented zeros. An observed terminal without usage still publishes
      // the lifetime stats, which the checkpoint marks as partial coverage.
      if (!usageReported && !turnUsageObserved && !turnTerminalObserved) return;
      const contextCapacity = model
        ? resolveContextCapacity({
            route: { kind: 'native', providerId: null },
            model,
            sdkContextWindow: usage?.modelContextWindow,
          })
        : undefined;
      const sessionStats: SessionStatsEntry = {
        ...lifetime,
        totalCost: lifetimePrice.totalCost,
        costBasis: lifetimePrice.costBasis,
        pricingCoverage: lifetimePrice.pricingCoverage,
        ...(lifetimePrice.priceProvenance
          ? { priceProvenance: lifetimePrice.priceProvenance }
          : {}),
        // The session reason is published only when nothing in the session
        // was priced AND this turn's own unpriced cause is a missing rate,
        // so "not priced" never mislabels an unknown billing mode or
        // unusable usage. Lifetime usage coverage must also be complete: an
        // earlier turn without usage evidence keeps "cost unavailable". Any
        // other null-cost cause omits the field and the UI keeps that label.
        ...(lifetimePrice.totalCost === null &&
        lifetimePrice.pricingCoverage === 'none' &&
        lifetime.coverage === 'complete' &&
        turnPrice.totalCost === null &&
        turnPrice.costUnavailableReason === 'rate-missing'
          ? { costUnavailableReason: 'rate-missing' as const }
          : {}),
      };
      session.lastSessionStats = sessionStats;
      statsPublished = true;
      deps.stats({
        sessionId: session.id,
        turnCost: turnUsageObserved ? turnPrice.totalCost : null,
        costBasis: turnPrice.costBasis,
        pricingCoverage: turnPrice.pricingCoverage,
        ...(turnPrice.priceProvenance
          ? { priceProvenance: [turnPrice.priceProvenance] }
          : {}),
        sessionStats,
        tokens,
        duration: elapsed,
        ...(model && contextCapacity
          ? {
              // The same per-model row the Claude path sends, from native
              // data only. An unavailable rate keeps cost null, and
              // an unknown window reads 0 while contextCapacity says
              // 'unknown', so the header renders an explicit unknown
              // context, never a wrong percentage.
              modelUsage: [
                {
                  model,
                  inputTokens: tokens.input,
                  outputTokens: tokens.output,
                  contextWindow: contextCapacity.tokens ?? 0,
                  contextCapacity,
                  costUSD: turnUsageObserved ? turnPrice.totalCost : null,
                  cacheReadInputTokens: tokens.cacheRead ?? 0,
                  ...(usage?.lastRequestTotalTokens !== undefined
                    ? {
                        lastTurnContextTokens: usage.lastRequestTotalTokens,
                      }
                    : {}),
                },
              ],
            }
          : {}),
      });
    };
    const observeUsage = (event: CodexRuntimeEvent): void => {
      if (
        event.contextId !== session.context.identity.contextId ||
        event.processGeneration !==
          session.context.identity.processGeneration ||
        (event.type !== 'usage' && event.type !== 'terminal')
      )
        return;
      if (
        event.type === 'terminal' &&
        event.threadId === session.id &&
        event.turnId === receipt.turnId
      )
        turnTerminalObserved = true;
      if (!event.evidence) return;
      turnUsageObserved =
        session.usageOwner.accept(event.evidence) || turnUsageObserved;
    };
    drainUsage = { publishStats, observeUsage };
    projection = new CodexChatEvents(session.id, turn, {
      ...callbacks,
      error: (message) => {
        errorPresented = true;
        return callbacks.error(message, session.context.identity.workspaceId);
      },
      compaction: (phase) => {
        if (phase === 'started') {
          if (!compactionActive) {
            compactionActive = true;
            deps.notifyCompaction(session, 'auto');
          }
        } else {
          compactionActive = false;
          callbacks.compaction(phase);
        }
      },
      result: async (result) => {
        terminal = true;
        terminalStatus = result.status;
        lastResult = result;
        if (
          result.status === 'completed' &&
          !result.error &&
          !countedCompletedTurn
        ) {
          countedCompletedTurn = true;
          // The sessions-rail count is metadata; a failed write must never
          // block or fail the turn result itself.
          try {
            await deps.completedTurn(session.id);
            session.messageCount += 2;
          } catch (error) {
            deps.logger.warn(
              '[CodexChatAdapter] message-count-write-failed: completed turn not counted.',
              { error: error instanceof Error ? error.message : String(error) },
            );
          }
        }
        try {
          await callbacks.result(result);
        } finally {
          await publishStats(result);
        }
      },
    });
    if (inboundPeer) {
      const messageId = 'codex-peer:' + session.id + ':' + receipt.turnId;
      const timestamp = Date.now();
      yield {
        id: messageId + ':start',
        eventType: 'message_start',
        timestamp,
        sessionId: session.id,
        source: 'complete',
        messageId,
        role: 'user',
        inboundPeer,
      };
      yield {
        id: messageId + ':text',
        eventType: 'text_delta',
        timestamp,
        sessionId: session.id,
        source: 'complete',
        messageId,
        delta: input.text,
        blockIndex: 0,
      };
      yield {
        id: messageId + ':complete',
        eventType: 'message_complete',
        timestamp,
        sessionId: session.id,
        source: 'complete',
        messageId,
      };
    } else if (clientMessageId !== undefined) {
      yield {
        id: `codex-user:${session.id}:${receipt.turnId}`,
        eventType: 'message_start',
        timestamp: Date.now(),
        sessionId: session.id,
        source: 'complete',
        messageId: clientMessageId,
        role: 'user',
        clientMessageId,
        ...(deps.admission?.queuedFollowUp
          ? { promptBoundary: 'delivered' as const }
          : {}),
      };
    }
    if (session.pendingInterrupt) {
      session.pendingInterrupt = false;
      const accepted = await deps.interrupt(session.id);
      if (!accepted) throw deps.error('runtime-failed', 'interrupt');
      if (session.stopRequested)
        session.sink.endTurn(session.id, receipt.turnId);
    }
    while (true) {
      const next = await events.next();
      if (next.done) {
        exhausted = true;
        break;
      }
      const event = next.value;
      if (subscription.signal.aborted) break;
      observeUsage(event);
      if (session.stopRequested) {
        if (
          event.type === 'terminal' &&
          event.contextId === session.context.identity.contextId &&
          event.processGeneration ===
            session.context.identity.processGeneration &&
          event.threadId === session.id &&
          event.turnId === receipt.turnId
        ) {
          terminal = true;
          await publishStats({
            status: event.status,
            text: '',
            ...(event.usage ? { usage: event.usage } : {}),
          });
          // The runtime synthesizes a failed terminal when its 30 s
          // interrupt timer closes a context that never answered.
          if (event.status === 'failed' && !session.closing)
            await deps.close(session);
          throw deps.error('cancelled', 'turn');
        }
        continue;
      }
      const mappedEvents = projection.map(event);
      if (
        event.contextId === session.context.identity.contextId &&
        event.processGeneration ===
          session.context.identity.processGeneration &&
        event.threadId === session.id &&
        event.turnId === receipt.turnId
      ) {
        if (event.type === 'usage') session.usage = event.usage;
        if (event.type === 'terminal' && event.usage)
          session.usage = event.usage;
      }
      let terminalError: CodexChatAdapterError | undefined;
      try {
        await projection.settled();
      } catch (error) {
        if (event.type !== 'terminal' || !isCodexChatAdapterError(error))
          throw error;
        terminalError = error;
      }
      if (
        terminalError &&
        terminalError.code !== 'cancelled' &&
        !failureNoticeEmitted
      ) {
        failureNoticeEmitted = true;
        yield* failureNotice(session, receipt.turnId);
      }
      for (const mapped of mappedEvents) {
        // message_complete makes the broadcaster publish a successful chat:complete.
        // Failed and interrupted terminals settle through turn_state instead.
        if (terminalError && mapped.eventType === 'message_complete') {
          const settled = settleTurn();
          if (settled) {
            terminalStateEmitted = true;
            yield {
              ...toTurnStateEvent(session.id, settled),
              ...(clientMessageId === undefined
                ? {}
                : { consumedClientMessageId: clientMessageId }),
            };
          }
          continue;
        }
        if (
          mapped.eventType === 'message_start' &&
          mapped.role === 'assistant' &&
          !mapped.parentToolUseId
        ) {
          const generating = deps.turnState.markGenerating(session.id);
          if (generating) yield toTurnStateEvent(session.id, generating);
        }
        yield mapped;
        if (mapped.eventType === 'message_complete') {
          const settled = settleTurn();
          if (settled) {
            terminalStateEmitted = true;
            yield {
              ...toTurnStateEvent(session.id, settled),
              ...(clientMessageId === undefined
                ? {}
                : { consumedClientMessageId: clientMessageId }),
            };
          }
        }
      }
      if (terminalError) throw terminalError;
      if (terminal && projection.hasPendingChildren && !backgroundTimer)
        backgroundTimer = setTimeout(() => subscription.abort(), 30_000);
      if (terminal && !projection.hasPendingChildren) return;
    }
    if (terminal && projection.hasPendingChildren) {
      for (const unresolved of projection.finishBackground()) yield unresolved;
      return;
    }
    throw deps.error('runtime-failed', 'stream');
  } catch (error) {
    if (!admitted && 'checkBeforeDispatch' in input) {
      deps.admission?.rejected(error);
      throw error;
    }
    const bundledNextSession =
      !admitted &&
      error instanceof CodexUnsupportedMethodError &&
      error.method === 'turn/start' &&
      error.source === 'installed'
        ? deps.markUnsupported(session.context, error.method)
        : false;
    // Refused before any write: the session is fine, so show the reason.
    const tooLarge =
      !admitted && error instanceof CodexTurnTooLargeError ? error : undefined;
    // A host spawn-gate refusal (DESKTOP_GRANT_ACTIVE) from the dispatch
    // check also ran nothing. It passes unchanged so callers keep its code.
    const refusal = !admitted && isCodexSpawnRefusal(error) ? error : undefined;
    const notice = tooLarge
      ? tooLarge.message
      : refusal
        ? refusal.message
        : error instanceof CodexUnsupportedMethodError &&
            error.method === 'turn/start'
          ? `${error.message}${bundledNextSession ? ' The next session will use bundled Codex.' : ''}`
          : CODEX_FAILURE_NOTICE;
    const interrupted =
      session.abort.signal.aborted ||
      session.stopRequested ||
      (isCodexChatAdapterError(error) && error.code === 'cancelled');
    // A refusal is not a runtime failure: it is neither wrapped nor logged.
    const failure =
      interrupted || refusal ? undefined : deps.failure(error, 'turn');
    if (!interrupted && !failureNoticeEmitted) {
      failureNoticeEmitted = true;
      yield* failureNotice(session, session.turnId, notice);
    }
    // Store the turn time before the terminal turn_state: a consumer that
    // stops pulling after the settle must not lose it.
    await storeTurnTime(true);
    if (!terminalStateEmitted) {
      terminalStatus = interrupted ? 'interrupted' : 'failed';
      const settled = settleTurn();
      if (settled)
        yield {
          ...toTurnStateEvent(session.id, settled),
          ...(clientMessageId === undefined
            ? {}
            : { consumedClientMessageId: clientMessageId }),
        };
    }
    if (!interrupted) {
      // The broadcaster publishes the thrown refusal with its own message.
      if (!errorPresented && !refusal) {
        void Promise.resolve()
          .then(() =>
            deps
              .callbacks(session.id, undefined)
              .error(notice, session.context.identity.workspaceId),
          )
          .catch((publicationError: unknown) => {
            deps.logger.error(
              '[CodexChatAdapter] Failed to publish turn error.',
              publicationError instanceof Error
                ? publicationError
                : new Error(String(publicationError)),
            );
          });
      }
      if (!session.closing && !tooLarge && !refusal) await deps.close(session);
    } else if (session.stopRequested && !terminal && !session.closing) {
      await deps.close(session);
    }
    const reported: Error = interrupted
      ? deps.error('cancelled', 'turn')
      : (refusal ??
        new CodexChatAdapterError(
          failure?.code ?? 'runtime-failed',
          failure?.operation ?? 'turn',
          { cause: failure, webviewReported: true },
        ));
    if (!admitted) {
      // The queue treats a settled publisher as delivery, even when the
      // broadcaster swallowed a reported refusal before the first write.
      const refusedQueued =
        (tooLarge || refusal) &&
        (deps.admission?.queuedFollowUp || inboundPeer);
      if (interrupted || refusedQueued || session.consumer !== 'chat')
        deps.admission?.rejected(reported);
      // Direct chat RPCs wait for the broadcaster to detach after the notice.
      else deps.admission?.ended();
    }
    throw reported;
  } finally {
    clearTimeout(backgroundTimer);
    finishCompaction?.();
    // A detached consumer leaves the turn to a drain that may still publish
    // the terminal's stats; that drain then sends the final time.
    const drains = Boolean(
      !terminal &&
      !exhausted &&
      session.turnId &&
      events &&
      projection &&
      drainUsage &&
      !session.closing &&
      !session.abort.signal.aborted,
    );
    // Every other admitted exit stores its wall time here, before the turn
    // settles (a no-op when the catch path or a stats publish stored it).
    await storeTurnTime(!drains);
    // A consumer can detach between message_complete and its settlement event.
    if (terminal) settleTurn();
    if (session.turnId) session.sink.endTurn(session.id, session.turnId);
    const release = () => {
      subscription.abort();
      session.abort.signal.removeEventListener('abort', abort);
      session.busy = false;
      session.turnId = undefined;
      session.blocked = false;
      session.pendingInterrupt = false;
      session.stopRequested = false;
      if (pendingTurnFailed) {
        const failed = pendingTurnFailed;
        pendingTurnFailed = undefined;
        deps.turnLifecycle?.turnFailed(failed);
      }
      if (pendingTurnEnded) {
        const ended = pendingTurnEnded;
        pendingTurnEnded = undefined;
        deps.turnLifecycle?.turnEnded(ended);
      }
      deps.onIdle(session);
    };
    // Re-checked: the session can start closing during the time write.
    if (
      drains &&
      events &&
      projection &&
      drainUsage &&
      !session.closing &&
      !session.abort.signal.aborted
    ) {
      // A detached consumer must not release the latch before the server terminal.
      void drainInterruptedTurn(
        session,
        events,
        projection,
        deps,
        settleTurn,
        drainUsage.publishStats,
        drainUsage.observeUsage,
      ).finally(async () => {
        // The drain ran after the time above: record it for the same turn,
        // whether a terminal arrived or not, before the session is released.
        // A terminal the drain published counts as this turn's one result.
        await storeTurnTime(true);
        release();
      });
    } else {
      // No drain after all: this exit is the turn's last, so it sends the time.
      if (drains) await storeTurnTime(true);
      release();
      try {
        await events?.return?.();
      } catch (error) {
        deps.logger.error(
          '[CodexChatAdapter] runtime-failed: event subscription cleanup.',
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    }
  }
}
/**
 * The one `session:stats` result of a turn that ended without one (a failure
 * or cancel before its terminal), so the renderer's Time is current.
 * Nothing is counted twice: `sessionStats` is the last published snapshot
 * (installed as-is, never summed) with only `durationMs` updated, `turnCost`
 * is unknown and `tokens` are the turn's own observed delta. No price is
 * recorded and the checkpoint revision does not move.
 */
function publishTurnTime(
  session: CodexChatSession,
  startTokens: SessionStatsEntry['tokens'],
  elapsed: number,
  deps: Pick<CodexChatTurnDependencies, 'stats' | 'logger'>,
): void {
  const owner = session.usageOwner.snapshot(session.messageCount);
  try {
    deps.stats({
      sessionId: session.id,
      turnCost: null,
      tokens: {
        input: owner.tokens.input - startTokens.input,
        output: owner.tokens.output - startTokens.output,
        cacheRead: owner.tokens.cacheRead - startTokens.cacheRead,
        cacheCreation: owner.tokens.cacheCreation - startTokens.cacheCreation,
      },
      duration: elapsed,
      sessionStats: {
        ...(session.lastSessionStats ?? owner),
        durationMs: owner.durationMs,
      },
    });
  } catch (error) {
    deps.logger.warn('[CodexChatAdapter] Native turn time publish failed.', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Smallest turn-time gain that earns a write after one was already stored. */
export const TURN_TIME_MIN_GAIN_MS = 1_000;

/** Upper bound on how long a turn's settle waits for its turn-time write. */
export const TURN_DURATION_PERSIST_WAIT_MS = 2_000;

/**
 * Write the turn-time record and wait for it, at most
 * {@link TURN_DURATION_PERSIST_WAIT_MS}. Never rejects: a failure is logged;
 * a write still running at the bound finishes (and is logged) on its own.
 * Resolves `true` only when the write completed inside the bound.
 */
export async function persistTurnDuration(
  id: SessionId,
  duration: CodexTurnDuration,
  deps: Pick<CodexChatTurnDependencies, 'persistDuration' | 'logger'>,
): Promise<boolean> {
  const write = Promise.resolve()
    .then(() => deps.persistDuration(id, duration))
    .then(
      () => true,
      (error: unknown) => {
        deps.logger.warn(
          '[CodexChatAdapter] Native turn time persistence failed.',
          { error: error instanceof Error ? error.message : String(error) },
        );
        return false;
      },
    );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bound = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), TURN_DURATION_PERSIST_WAIT_MS);
  });
  try {
    const outcome = await Promise.race([write, bound]);
    if (outcome === 'timeout') {
      deps.logger.warn(
        '[CodexChatAdapter] Native turn time persistence is slow; the turn settles without waiting.',
        { sessionId: id },
      );
      return false;
    }
    return outcome;
  } finally {
    clearTimeout(timer);
  }
}

const REFUSED_INTERRUPT_DRAIN_MS = 5_000;

/** The next event, or undefined when none arrives within `ms` (or `ms` <= 0). */
async function nextWithin(
  events: AsyncIterator<CodexRuntimeEvent>,
  ms: number,
): Promise<IteratorResult<CodexRuntimeEvent> | undefined> {
  if (ms <= 0) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      events.next(),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function drainInterruptedTurn(
  session: CodexChatSession,
  events: AsyncIterator<CodexRuntimeEvent>,
  projection: CodexChatEvents,
  deps: CodexChatTurnDependencies,
  settleTurn: (
    status?: CodexChatResult['status'],
  ) => ReturnType<SessionTurnStateRegistry['settleTurn']> | undefined,
  publishStats: (result: CodexChatResult) => Promise<void>,
  observeUsage: (event: CodexRuntimeEvent) => void,
): Promise<void> {
  let terminal = false;
  try {
    // interrupt() returns false both when the turn already ended (its terminal
    // is queued) and when the interrupt was refused or is unsupported (no
    // watchdog is armed). Keep draining, but under one overall deadline so a
    // missing terminal (or a stream that never ends) cannot keep the session
    // busy forever.
    const unguarded =
      !session.stopRequested && !(await deps.interrupt(session.id));
    const deadline = Date.now() + REFUSED_INTERRUPT_DRAIN_MS;
    while (!session.abort.signal.aborted) {
      const next = unguarded
        ? await nextWithin(events, deadline - Date.now())
        : await events.next();
      if (next === undefined) break;
      if (next.done) break;
      observeUsage(next.value);
      if (session.stopRequested) {
        if (
          next.value.type === 'terminal' &&
          next.value.contextId === session.context.identity.contextId &&
          next.value.processGeneration ===
            session.context.identity.processGeneration &&
          next.value.threadId === session.id &&
          next.value.turnId === session.turnId
        ) {
          terminal = true;
          await publishStats({
            status: next.value.status,
            text: '',
            ...(next.value.usage ? { usage: next.value.usage } : {}),
          });
          settleTurn('interrupted');
          if (next.value.status === 'failed') await deps.close(session);
          return;
        }
        continue;
      }
      const mapped = projection.map(next.value);
      try {
        await projection.settled();
      } catch (error) {
        // The terminal itself rejects settlement (interrupted -> cancelled,
        // failed -> runtime-failed). Both are an expected end of the drained
        // turn: settle it as before. Any other error takes the cleanup path.
        if (
          next.value.type === 'terminal' &&
          isCodexChatAdapterError(error) &&
          (error.code === 'cancelled' || error.code === 'runtime-failed')
        ) {
          settleTurn();
          if (error.code === 'runtime-failed') await deps.close(session);
          terminal = true;
          return;
        }
        throw error;
      }
      if (mapped.some((event) => event.eventType === 'message_complete')) {
        settleTurn();
        terminal = true;
        return;
      }
    }
    // Without a terminal, close the context before permitting another turn.
    await deps.close(session);
  } catch (error) {
    deps.logger.error(
      '[CodexChatAdapter] runtime-failed: detached turn cleanup.',
      error instanceof Error ? error : new Error(String(error)),
    );
    try {
      await deps.close(session);
    } catch (error) {
      deps.logger.error(
        '[CodexChatAdapter] runtime-failed: detached context cleanup.',
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  } finally {
    if (!terminal) deps.turnState.forceIdle(session.id, 'aborted_streaming');
    if (session.turnId) session.sink.endTurn(session.id, session.turnId);
    try {
      await events.return?.();
    } catch (error) {
      deps.logger.error(
        '[CodexChatAdapter] runtime-failed: event subscription cleanup.',
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }
}
