import type { ManualCompactAdmission } from '../helpers/compaction/manual-compact-admission.types';
import { randomUUID } from 'node:crypto';
import { RpcUserError, type Logger } from '@ptah-extension/vscode-core';
import {
  createFlatStreamProjector,
  providerMessageTokenUsage,
  type FlatStreamProjector,
  type ProviderBackgroundTask,
  type ProviderSession,
  type ProviderSessionEvent,
  type ProviderSessionPermission,
  type ProviderTurnImage,
  type ProviderTurnInput,
  type ProviderUsage,
} from '@ptah-extension/provider-session-contracts';
import {
  resolveContextCapacity,
  type BackgroundTaskSnapshotEntry,
  type ChatQuestionCards,
  type EffortLevel,
  type FlatStreamEventUnion,
  type LiveStatsCallback,
  type ResultStatsPayload,
  type SessionId,
  type TurnStallNotice,
} from '@ptah-extension/shared';
import {
  toTurnStateEvent,
  type SessionTurnStateRegistry,
} from '../helpers/session-turn-state.registry';
import { AntigravityCompaction } from './antigravity-compaction';
import type { ProviderSessionApprovalSink } from './provider-session-approval-sink';
import type { ProviderSessionChatPrepared } from './provider-session-chat-ports';
import { ProviderSessionChatAdapterError } from './provider-session-chat-adapter-error';
import { providerSessionRuntimeErrorCode } from './provider-session-error-mapping';
import {
  ProviderSessionUsageLedger,
  providerSessionBillingMode,
  modelUsageDetails,
  withContext,
  type ProviderSessionTurnUsage,
  type ProviderSessionUsageSeed,
} from './provider-session-usage-ledger';
import type { ProviderSessionUsagePersistence } from './provider-session-usage-capture';
import {
  confineTurnFiles,
  type ProviderSessionRealpath,
} from './provider-session-turn-files';

/** The adapter's record of one chat session; outlives a broken process. */
export interface ProviderSessionChatSession {
  readonly id: SessionId;
  /** Opaque identity of this record (`getSessionToken`). */
  readonly token: string;
  tabId?: string;
  readonly prepared: ProviderSessionChatPrepared;
  readonly approvals: ProviderSessionApprovalSink;
  readonly projector: FlatStreamProjector;
  /** Aborted when the session closes; cancels a re-acquire in flight. */
  readonly abort: AbortController;
  readonly title?: string;
  /** `page`: a question tool refuses and points to the project page. */
  questionCards?: ChatQuestionCards;
  /** Stable across re-acquires: a re-acquire attaches to the same native id. */
  nativeSessionId: string;
  /** Absent after a broken process; the next turn re-acquires. */
  live?: ProviderSession;
  /** Changes on each acquire, so an approval reply to an older process is refused. */
  contextId: string;
  /** Changes the user made in this session; re-applied after a re-acquire. */
  settings: {
    model?: string;
    effort?: EffortLevel;
    permission?: ProviderSessionPermission;
  };
  /** Last applied workspace default, when the session has no explicit choice. */
  inheritedPermission?: ProviderSessionPermission;
  lastRequestTokens?: number;
  compaction?: AntigravityCompaction;
  preAdmissionAbort?: AbortController;
  busy: boolean;
  turnId?: string;
  /** Stop arrived before the prompt receipt; interrupt as soon as it lands. */
  pendingInterrupt: boolean;
  stopRequested: boolean;
  closing?: Promise<void>;
  /** Gives back the child limit this session registered; called once on close. */
  releaseChildLimit?: () => void;
  /** Session-lifetime usage; created at the first turn with usage. */
  usage?: ProviderSessionUsageLedger;
}

/** A successful no-op. No provider turn exists to stream. */
export class CompactCoalesced extends Error {}

function admissionFailure(
  error: unknown,
  preflight: AbortController | undefined,
  deps: ProviderSessionTurnDependencies,
) {
  if (preflight?.signal.aborted)
    return new ProviderSessionChatAdapterError('cancelled', 'slash');
  if (error instanceof CompactCoalesced || error instanceof RpcUserError)
    return error;
  // The ACP package also runs in headless lanes. Keep RPC types in the chat host.
  if (
    preflight &&
    error instanceof Error &&
    'errorCode' in error &&
    error.errorCode === 'PROVIDER_SESSION_UNSUPPORTED_OPTION'
  )
    return new RpcUserError(error.message, error.errorCode);
  return deps.failure(error, 'prompt');
}

async function prepareCommand(
  live: ProviderSession,
  input: ProviderTurnInput,
  signal: AbortSignal,
) {
  if (!live.prepareSlashTurn)
    throw new ProviderSessionChatAdapterError('unsupported-option', 'slash');
  signal.throwIfAborted();
  // Stop must settle admission even when the mode RPC has not answered.
  let cancel!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    cancel = () =>
      reject(new ProviderSessionChatAdapterError('cancelled', 'slash'));
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    const turn = await Promise.race([
      live.prepareSlashTurn(input, signal),
      stopped,
    ]);
    if (!turn)
      throw new ProviderSessionChatAdapterError('unsupported-option', 'slash');
    return turn;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

export interface ProviderSessionTurnInput {
  readonly userTypedSlash?: true;
  /** Retained with a queued turn. Never forwarded to the provider. */
  readonly tabId?: string;
  readonly text: string;
  readonly images?: readonly ProviderTurnImage[];
  /** As the caller sent them; resolved against the session's workspace. */
  readonly files?: readonly string[];
}

/**
 * The runtime's prompt input: file references become absolute paths inside
 * the session's workspace; any other reference is refused
 * (`unsupported-option`, option `files`) before anything is sent.
 */
export async function providerTurnInput(
  session: ProviderSessionChatSession,
  input: ProviderSessionTurnInput,
  realpath: ProviderSessionRealpath,
): Promise<ProviderTurnInput> {
  const files = await confineTurnFiles(
    input.files ?? [],
    session.prepared.open?.piCwd ?? session.prepared.seed.workspacePath,
    realpath,
  );
  return {
    text: input.text,
    ...(input.userTypedSlash ? { userTypedSlash: true } : {}),
    ...(input.images?.length ? { images: input.images } : {}),
    ...(files.length ? { files } : {}),
  };
}

/** The prompt receipt is the boundary between admission and stream delivery. */
export interface ProviderSessionTurnAdmission {
  accepted(): void;
  rejected(error: unknown): void;
}

export interface ProviderSessionTurnOptions {
  readonly checkBeforeDispatch?: () => void;
  readonly clientMessageId?: string;
  readonly inboundPeer?: { readonly label: string };
  readonly admission?: ProviderSessionTurnAdmission;
  /** The caller already marked the session busy (follow-up publication). */
  readonly reserved?: boolean;
  readonly refreshInheritedPermission?: boolean;
}

export interface ProviderSessionTurnDependencies {
  readonly manualCompactAdmission?: ManualCompactAdmission;
  current(session: ProviderSessionChatSession): ProviderSession | undefined;
  readonly turnState: Pick<
    SessionTurnStateRegistry,
    | 'markGenerating'
    | 'updateGeneratingActivity'
    | 'settleTurn'
    | 'recordFailure'
    | 'forceIdle'
  >;
  readonly logger: Logger;
  /** Canonical path of a file reference (`fs.promises.realpath` in production). */
  readonly realpath: ProviderSessionRealpath;
  /** The live process, re-acquired (respawn + attach) when it broke. */
  live(
    session: ProviderSessionChatSession,
    refreshInheritedPermission?: boolean,
    tabId?: string,
  ): Promise<ProviderSession>;
  /** Resolves when no lower permission level is pending; rejects if refused. */
  waitForLowerPermission(session: ProviderSessionChatSession): Promise<void>;
  stats(payload: ResultStatsPayload): void;
  readonly liveStats?: LiveStatsCallback;
  /** Durable usage; absent on a host without a usage sink. */
  readonly usage?: Pick<ProviderSessionUsagePersistence, 'record'>;
  /**
   * Resolves once the runtime price table may be read (the OpenRouter
   * catalog warmup settled, or a bounded wait elapsed). Never rejects.
   */
  pricingReady?(): Promise<void>;
  failure(error: unknown, operation: string): ProviderSessionChatAdapterError;
  /** The process is gone: release it, publish one notice, keep the session. */
  broken(session: ProviderSessionChatSession): void;
  bindTab(session: ProviderSessionChatSession, tabId: string): void;
  /** Give the host route back to the session's own tab. */
  restoreTab(session: ProviderSessionChatSession): void;
  /**
   * The turn released the session; start the next queued turn. `activity` is
   * true for an admitted turn that is not a manual compaction.
   */
  onIdle(session: ProviderSessionChatSession, activity: boolean): void;
}

/** Shown in the projector's failure row when the events end without a terminal. */
const STREAM_ENDED_MESSAGE = 'The provider session stopped responding.';

/**
 * One chat turn of a provider session as flat stream events: the session's
 * events go through the shared FlatStream projector, with turn state around
 * them. Admission (the prompt receipt) is reported before the first event.
 * A failure before admission throws a coded error; after admission it ends
 * the stream with a failed row and turn state instead.
 */
export async function* streamProviderSessionTurn(
  session: ProviderSessionChatSession,
  input: ProviderSessionTurnInput,
  deps: ProviderSessionTurnDependencies,
  options: ProviderSessionTurnOptions = {},
): AsyncGenerator<FlatStreamEventUnion> {
  if (!options.reserved) {
    if (session.closing)
      throw new ProviderSessionChatAdapterError('unavailable', 'turn');
    if (session.busy) throw new ProviderSessionChatAdapterError('busy', 'turn');
    session.busy = true;
  }
  const subscription = new AbortController();
  const started = Date.now();
  let events: AsyncIterator<ProviderSessionEvent> | undefined;
  let live: ProviderSession | undefined;
  let admitted = false;
  let terminal = false;
  let turnId: string | undefined;
  let usage: ProviderUsage | undefined;
  const antigravity = session.prepared.seed.profile === 'antigravity';
  const preflight =
    antigravity && input.userTypedSlash ? new AbortController() : undefined;
  session.preAdmissionAbort = preflight;
  let reservationId: string | undefined;
  let nativeCompact = false;
  let detachCommands: (() => void) | undefined;
  let commandsChanged = false;
  let progress: ProviderUsage | undefined;
  let context:
    | Pick<ProviderUsage, 'contextTokens' | 'contextWindow' | 'model'>
    | undefined;
  let pendingPreview = false;
  let lastEvent: ProviderSessionEvent | undefined;
  let hasLiveTiles = false;
  let lastEmittedTasksKey = '[]';
  const consumed =
    options.clientMessageId === undefined
      ? {}
      : { consumedClientMessageId: options.clientMessageId };
  try {
    try {
      live = await deps.live(
        session,
        options.refreshInheritedPermission,
        input.tabId,
      );
      if (session.closing)
        throw new ProviderSessionChatAdapterError('cancelled', 'turn');
      // Subscribe before the prompt so no event of this turn is missed.
      // Refused before the prompt: an image is never dropped silently.
      if (input.images?.length && !live.capabilities().images)
        throw new ProviderSessionChatAdapterError(
          'unsupported-option',
          'images',
          {
            option: 'images',
          },
        );
      const prompt: ProviderTurnInput = {
        ...(await providerTurnInput(session, input, deps.realpath)),
        ...(options.clientMessageId && {
          clientMessageId: options.clientMessageId,
        }),
        ...(options.inboundPeer && { inboundPeer: options.inboundPeer }),
      };
      // A coalesced compact never reaches prompt's version guard. Reject stale
      // decisions here too, including changes during the final permission wait.
      if (preflight && deps.manualCompactAdmission) {
        detachCommands = live.onCommandsUpdated?.(() => {
          commandsChanged = true;
        });
      }
      const preparedSlash = preflight
        ? await prepareCommand(live, prompt, preflight.signal)
        : undefined;
      // Last wait before the prompt: the level can change during those above.
      await deps.waitForLowerPermission(session);
      if (
        session.closing ||
        session.stopRequested ||
        session.pendingInterrupt ||
        (preflight &&
          (preflight.signal.aborted ||
            session.live !== live ||
            deps.current(session) !== live))
      )
        throw new ProviderSessionChatAdapterError('cancelled', 'turn');
      events = live.events(subscription.signal)[Symbol.asyncIterator]();
      if (
        options.checkBeforeDispatch &&
        session.prepared.seed.profile === 'pi' &&
        !live.guardedPrompt
      )
        throw new ProviderSessionChatAdapterError(
          'unsupported-option',
          'guarded dispatch',
        );
      // ACP has no guardedPrompt. All host admission, attach, permission and
      // attachment checks have succeeded; publish the snapshot before prompt
      // can issue its first MCP call. Pi retains its native atomic guard.
      if (!live.guardedPrompt) options.checkBeforeDispatch?.();
      if (
        preparedSlash?.kind === 'native-compact' &&
        deps.manualCompactAdmission
      ) {
        if (commandsChanged)
          throw new RpcUserError(
            'Available commands changed. Try the command again.',
            'PROVIDER_SESSION_UNSUPPORTED_OPTION',
          );
        const admission = deps.manualCompactAdmission.admitManualCompact(
          session.id,
        );
        reservationId = admission.reservationId;
        if (admission.decision.action !== 'send') throw new CompactCoalesced();
      }
      const receipt =
        options.checkBeforeDispatch && live.guardedPrompt
          ? await live.guardedPrompt(prompt, options.checkBeforeDispatch)
          : await live.prompt(
              preparedSlash ? { ...prompt, preparedSlash } : prompt,
            );
      nativeCompact = receipt.slashCommandKind === 'native-compact';
      turnId = receipt.turnId;
      session.turnId = turnId;
    } catch (error) {
      const failure = admissionFailure(error, preflight, deps);
      // The acquire used the sending tab. A refused send does not move the chat.
      if (input.tabId && input.tabId !== session.tabId)
        deps.restoreTab(session);
      // A prompt refused because the process died: the next send re-acquires.
      if (live && providerSessionRuntimeErrorCode(error) === 'process-exited')
        deps.broken(session);
      options.admission?.rejected(failure);
      throw failure;
    } finally {
      detachCommands?.();
    }
    admitted = true;
    if (input.tabId) deps.bindTab(session, input.tabId);
    options.admission?.accepted();
    if (session.pendingInterrupt) {
      session.pendingInterrupt = false;
      await interruptQuietly(live, turnId, deps.logger);
    }
    yield* userEcho(session.id, turnId, input.text, options);
    if (antigravity) {
      const generating = deps.turnState.markGenerating(session.id, {
        generatingTasks: [],
      });
      if (generating) yield toTurnStateEvent(session.id, generating);
    }
    while (!terminal) {
      let next: IteratorResult<ProviderSessionEvent>;
      try {
        next = await events.next();
      } catch (error) {
        deps.failure(error, 'events');
        next = { done: true, value: undefined };
      }
      const event: ProviderSessionEvent = next.done
        ? endedWithoutTerminal(session, lastEvent, turnId)
        : next.value;
      if (!next.done) lastEvent = event;
      if (event.turnId !== undefined && event.turnId !== turnId) continue;
      if (
        antigravity &&
        (event.type === 'sessionUsage' || event.type === 'usageProgress')
      ) {
        const u = event.usage;
        const model =
          u.model ??
          context?.model ??
          session.settings.model ??
          session.prepared.seed.model;
        if (context && context.model !== model) {
          context = undefined;
          progress = undefined;
        }
        const used = u.contextTokens ?? context?.contextTokens;
        const window = u.contextWindow ?? context?.contextWindow;
        if (event.type === 'sessionUsage' && u.contextTokens !== undefined) {
          session.compaction ??= new AntigravityCompaction();
          session.compaction.observe(model, u.contextTokens, window);
        }
        // The runtime sends progress and session context for the same frame.
        // Publish one estimate, even when only the context was reported.
        if (
          event.type === 'usageProgress' ||
          !context ||
          context.model !== model ||
          context.contextTokens !== used ||
          context.contextWindow !== window
        ) {
          context = { model, contextTokens: used, contextWindow: window };
          if (event.type === 'usageProgress') progress = event.usage;
          session.usage ??= createProviderSessionUsageLedger(session);
          const snapshot = session.usage.preview(
            { ...progress, ...context },
            capacityFor(session, context),
          );
          pendingPreview = true;
          deps.liveStats?.({
            sessionId: session.id,
            sessionStats: snapshot,
            ...(model &&
              used !== undefined && {
                context: { model, contextTokens: used },
              }),
          });
        }
      } else if (event.type === 'usageProgress') {
        const u = event.usage;
        session.lastRequestTokens =
          u.contextTokens ??
          u.inputTokens +
            u.outputTokens +
            (u.cacheReadTokens ?? 0) +
            (u.cacheWriteTokens ?? 0);
      }
      if (event.type === 'usage' && event.usage) usage = event.usage;
      if (event.type === 'terminal') {
        terminal = true;
        usage ??= event.usage;
      }
      if (antigravity && event.type === 'backgroundActivity') {
        const generatingTasks = toBackgroundSnapshotEntries(event.tasks);
        const tasksKey = JSON.stringify(generatingTasks);
        if (tasksKey !== lastEmittedTasksKey) {
          lastEmittedTasksKey = tasksKey;
          hasLiveTiles = generatingTasks.length > 0;
          yield backgroundTasksSnapshotEvent(session.id, generatingTasks);
        }
        const updated = deps.turnState.updateGeneratingActivity(session.id, {
          backgroundWorking: event.active,
          generatingTasks,
        });
        if (updated) yield toTurnStateEvent(session.id, updated);
      }
      if (antigravity && event.type === 'turnStalled') {
        const stallNotice: TurnStallNotice | null =
          event.active && event.reason !== undefined
            ? {
                reason: event.reason,
                silentMs: Math.max(0, Math.round(event.silentMs ?? 0)),
              }
            : null;
        const updated = deps.turnState.updateGeneratingActivity(session.id, {
          stallNotice,
        });
        if (updated) yield toTurnStateEvent(session.id, updated);
      }
      // A failed prompt can end before its response carries usage. The latest
      // observation belongs only on the display, never in recordProviderUsage.
      const observed =
        event.type === 'terminal' && event.status !== 'completed' && !usage
          ? progress
          : undefined;
      // FlatStream rows carry the Ptah session id, never the native one.
      for (const mapped of session.projector.project({
        ...event,
        ...(observed && { usage: observed }),
        sessionId: session.id,
      })) {
        if (
          mapped.eventType === 'message_start' &&
          mapped.role === 'assistant'
        ) {
          const generating = deps.turnState.markGenerating(session.id);
          if (generating) yield toTurnStateEvent(session.id, generating);
        }
        yield mapped;
      }
      if (event.type !== 'terminal') continue;
      if (antigravity) {
        session.compaction ??= new AntigravityCompaction();
        yield* session.compaction.finish(
          session.id,
          turnId,
          nativeCompact,
          event.status === 'completed',
          usage?.model,
        );
      }
      if (usage) {
        await recordProviderUsage(
          session,
          live,
          turnId,
          withContext(usage, context),
          started,
          deps,
        );
        pendingPreview = false;
      } else if (observed && session.usage) {
        deps.stats({
          sessionId: session.id,
          duration: Date.now() - started,
          turnCost: null,
          sessionStats: session.usage.settlePreview(),
          tokens: providerMessageTokenUsage(observed),
          ...modelUsageDetails(
            withContext(observed, context),
            capacityFor(session, context ?? observed),
            null,
          ),
        });
        pendingPreview = false;
      }
      if (antigravity && hasLiveTiles) {
        hasLiveTiles = false;
        lastEmittedTasksKey = '[]';
        yield backgroundTasksSnapshotEvent(session.id, []);
      }
      yield {
        ...toTurnStateEvent(session.id, settle(session.id, event, deps)),
        ...consumed,
      };
      if (event.disposition === 'broken') deps.broken(session);
    }
  } finally {
    session.preAdmissionAbort = undefined;
    if (reservationId !== undefined) {
      try {
        deps.manualCompactAdmission?.releaseManualReservation(
          session.id,
          reservationId,
        );
      } catch (error) {
        deps.failure(error, 'release compact reservation');
      }
    }
    subscription.abort();
    if (pendingPreview && session.usage) {
      deps.liveStats?.({
        sessionId: session.id,
        sessionStats: session.usage.settlePreview(),
      });
    }
    try {
      await events?.return?.();
    } catch (error) {
      deps.failure(error, 'event subscription cleanup');
    }
    if (admitted && !terminal) {
      if (antigravity) session.compaction = undefined;
      // The consumer detached mid-turn: stop the turn rather than leave the
      // provider running with nobody reading it.
      if (live && turnId && !session.closing)
        await interruptQuietly(live, turnId, deps.logger);
      deps.turnState.forceIdle(session.id, 'aborted_streaming');
    }
    session.approvals.cancelAll('turn-ended');
    session.busy = false;
    session.turnId = undefined;
    session.pendingInterrupt = false;
    session.stopRequested = false;
    deps.onIdle(session, admitted && !nativeCompact);
  }
}

function settle(
  sessionId: SessionId,
  event: Extract<ProviderSessionEvent, { type: 'terminal' }>,
  deps: Pick<ProviderSessionTurnDependencies, 'turnState'>,
) {
  if (event.status === 'failed') {
    deps.turnState.recordFailure(sessionId, {
      error: 'unknown',
      terminalReason: null,
    });
    return deps.turnState.settleTurn(sessionId);
  }
  return deps.turnState.settleTurn(
    sessionId,
    event.status === 'completed' ? 'completed' : 'aborted_streaming',
  );
}

function toBackgroundSnapshotEntries(
  tasks: readonly ProviderBackgroundTask[],
): BackgroundTaskSnapshotEntry[] {
  return tasks.map((task) => ({
    taskId: task.taskId,
    taskType: task.taskType,
    description: task.description,
    ...(task.command !== undefined ? { command: task.command } : {}),
    status: 'running',
  }));
}

function backgroundTasksSnapshotEvent(
  sessionId: SessionId,
  tasks: readonly BackgroundTaskSnapshotEntry[],
): FlatStreamEventUnion {
  return {
    id: randomUUID(),
    eventType: 'background_tasks_snapshot',
    timestamp: Date.now(),
    sessionId,
    source: 'stream',
    messageId: `bg-tasks-${sessionId}`,
    tasks,
  };
}

/** A failed, broken terminal for a stream that ended before its terminal. */
function endedWithoutTerminal(
  session: ProviderSessionChatSession,
  last: ProviderSessionEvent | undefined,
  turnId: string,
): ProviderSessionEvent {
  return {
    contextId: last?.contextId ?? session.id,
    processGeneration:
      last?.processGeneration ?? session.live?.processGeneration ?? 0,
    sessionId: session.id,
    turnId,
    sequence: (last?.sequence ?? 0) + 1,
    type: 'terminal',
    status: 'failed',
    disposition: 'broken',
    error: { code: 'process-exited', message: STREAM_ENDED_MESSAGE },
  };
}

async function interruptQuietly(
  live: ProviderSession,
  turnId: string,
  logger: Logger,
): Promise<void> {
  try {
    await live.interrupt(turnId);
  } catch (error) {
    // degradation-audit: reported - the turn is ending anyway; a failed
    // interrupt only means the provider finishes the turn on its own.
    logger.warn('[ProviderSessionChatAdapter] turn interrupt failed', {
      error: error instanceof Error ? error.message : 'unknown',
    });
  }
}

function* userEcho(
  sessionId: SessionId,
  turnId: string,
  text: string,
  options: ProviderSessionTurnOptions,
): Generator<FlatStreamEventUnion> {
  const timestamp = Date.now();
  if (options.inboundPeer) {
    const messageId = `provider-session-peer:${sessionId}:${turnId}`;
    const base = {
      timestamp,
      sessionId,
      source: 'complete' as const,
      messageId,
    };
    yield {
      ...base,
      id: `${messageId}:start`,
      eventType: 'message_start',
      role: 'user',
      inboundPeer: options.inboundPeer,
    };
    yield {
      ...base,
      id: `${messageId}:text`,
      eventType: 'text_delta',
      delta: text,
      blockIndex: 0,
    };
    yield {
      ...base,
      id: `${messageId}:complete`,
      eventType: 'message_complete',
    };
    return;
  }
  if (options.clientMessageId === undefined) return;
  yield {
    id: `provider-session-user:${sessionId}:${turnId}`,
    eventType: 'message_start',
    timestamp,
    sessionId,
    source: 'complete',
    messageId: options.clientMessageId,
    role: 'user',
    clientMessageId: options.clientMessageId,
  };
}

/**
 * One turn's result stats plus the session-lifetime snapshot the side panel
 * shows (`sessionStats`, issue #1459). The context window is the one the
 * agent reported (ACP `usage_update.size`) when it sent one, else the
 * provider catalog's; an unknown window reads 0 with `contextCapacity`
 * 'unknown', never a wrong percentage. Cost comes from the shared rate table
 * (`ProviderSessionUsageLedger`): an unpriced model is `null`, never 0.
 */
export function resultStats(
  session: ProviderSessionChatSession,
  usage: ProviderUsage,
  duration: number,
): ResultStatsPayload {
  return recordTurnUsage(session, usage, duration).payload;
}

/**
 * The session's usage ledger. A restored session is seeded with its
 * persisted totals (`seed`); without one its snapshot stays partial.
 */
export function createProviderSessionUsageLedger(
  session: ProviderSessionChatSession,
  seed?: ProviderSessionUsageSeed | null,
): ProviderSessionUsageLedger {
  const { profile, billingBasis } = session.prepared.seed;
  return new ProviderSessionUsageLedger(
    session.id,
    providerSessionBillingMode(
      profile,
      billingBasis,
      session.prepared.seed.providerId,
    ),
    session.prepared.resume !== undefined,
    { profile, seed },
  );
}

export async function recordProviderUsage(
  session: ProviderSessionChatSession,
  live: ProviderSession,
  turnId: string,
  usage: ProviderUsage,
  started: number,
  deps: ProviderSessionTurnDependencies,
) {
  // Timestamps first: the catalog wait is not part of the turn.
  const ended = Date.now();
  await deps.pricingReady?.();
  const turn = recordTurnUsage(session, usage, ended - started);
  deps.stats(turn.payload);
  deps.usage?.record({
    sessionId: session.id,
    nativeThreadId: session.nativeSessionId,
    providerId: session.prepared.seed.providerId,
    ownerKey: live.ownerKey,
    workspacePath: session.prepared.seed.workspacePath,
    turnId,
    model: turn.model,
    usage,
    recorded: turn.recorded,
    startedAtMs: started,
    endedAtMs: ended,
  });
}

function capacityFor(
  session: ProviderSessionChatSession,
  usage: Partial<ProviderUsage>,
) {
  const model =
    usage.model ?? session.settings.model ?? session.prepared.seed.model;
  return model
    ? resolveContextCapacity({
        route: { kind: 'native', providerId: session.prepared.seed.providerId },
        model,
        ...(usage.contextWindow === undefined
          ? {}
          : { sdkContextWindow: usage.contextWindow }),
      })
    : undefined;
}

/** Count one turn in the session ledger: the payload plus what to persist. */
function recordTurnUsage(
  session: ProviderSessionChatSession,
  usage: ProviderUsage,
  duration: number,
): {
  payload: ResultStatsPayload;
  recorded: ProviderSessionTurnUsage;
  model: string | undefined;
} {
  const model =
    usage.model ?? session.settings.model ?? session.prepared.seed.model;
  const contextCapacity = capacityFor(session, usage);
  session.usage ??= createProviderSessionUsageLedger(session);
  const recorded = session.usage.record(
    model,
    usage,
    duration,
    contextCapacity,
  );
  const { turnPrice } = recorded;
  const snapshot =
    session.prepared.seed.profile === 'pi'
      ? {
          ...recorded.snapshot,
          piSetEffort: session.live?.capabilities().setEffort === true,
        }
      : recorded.snapshot;
  const pricing = {
    turnCost: turnPrice.totalCost,
    costBasis: turnPrice.costBasis,
    pricingCoverage: turnPrice.pricingCoverage,
    ...(turnPrice.priceProvenance
      ? { priceProvenance: [turnPrice.priceProvenance] }
      : {}),
  };
  const payload: ResultStatsPayload = {
    sessionId: session.id,
    ...pricing,
    sessionStats: snapshot,
    tokens: providerMessageTokenUsage(usage),
    ...modelUsageDetails(usage, contextCapacity, turnPrice.totalCost),
    duration,
  };
  return { model, recorded, payload };
}

/** One projector per chat session (turn state lives in it). */
export function createSessionProjector(
  sessionId: SessionId,
): FlatStreamProjector {
  return createFlatStreamProjector({ sessionId });
}

const BROKEN_NOTICE =
  'The provider session stopped. Your next message reconnects to this conversation.';

/** The one notice of a broken process: a complete message outside any turn. */
export function brokenSessionNotice(
  sessionId: SessionId,
): FlatStreamEventUnion[] {
  return providerSessionNotice(sessionId, 'broken', BROKEN_NOTICE);
}

export function providerSessionNotice(
  sessionId: SessionId,
  kind: string,
  text: string,
): FlatStreamEventUnion[] {
  const messageId = `provider-session-${kind}:${sessionId}:${randomUUID()}`;
  const base = {
    timestamp: Date.now(),
    sessionId,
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
      delta: text,
      blockIndex: 0,
    },
    // No turn follows this notice, so the message is closed here.
    { ...base, id: `${messageId}:complete`, eventType: 'message_complete' },
  ];
}

/**
 * Publish a turn through the host channel. Reserves the session at once, so
 * a concurrent send queues instead of racing. Resolves when the provider
 * accepted the prompt; rejects when it was refused before admission.
 */
export function publishProviderSessionTurn(
  session: ProviderSessionChatSession,
  input: ProviderSessionTurnInput,
  options: Omit<ProviderSessionTurnOptions, 'admission' | 'reserved'>,
  deps: ProviderSessionTurnDependencies,
  host: {
    publish(
      sessionId: SessionId,
      stream: AsyncIterable<FlatStreamEventUnion>,
    ): Promise<void>;
    /** The host never iterated the stream: release the reservation. */
    unreserve(): void;
  },
): Promise<void> {
  session.busy = true;
  return new Promise<void>((resolve, reject) => {
    let decided = false;
    let started = false;
    const admission: ProviderSessionTurnAdmission = {
      accepted: () => {
        if (decided) return;
        decided = true;
        resolve();
      },
      rejected: (error) => {
        if (decided) return;
        decided = true;
        reject(error);
      },
    };
    const stream = (async function* () {
      started = true;
      yield* streamProviderSessionTurn(session, input, deps, {
        ...options,
        admission,
        reserved: true,
      });
    })();
    const settleUnstarted = () => {
      if (!started) host.unreserve();
    };
    void host.publish(session.id, stream).then(
      () => {
        settleUnstarted();
        admission.rejected(
          new ProviderSessionChatAdapterError('runtime-failed', 'publish'),
        );
      },
      (error: unknown) => {
        settleUnstarted();
        if (!decided) {
          admission.rejected(deps.failure(error, 'publish'));
          return;
        }
        if (
          session.prepared.seed.profile === 'pi' &&
          error instanceof RpcUserError
        )
          return;
        deps.logger.error(
          '[ProviderSessionChatAdapter] turn publication failed after admission.',
          error instanceof Error ? error : new Error(String(error)),
        );
      },
    );
  });
}
