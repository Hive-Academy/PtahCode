import {
  BotRunRepositoryError,
  type BotConversationSnapshot,
  type BotRunRepository,
} from '@ptah-extension/persistence-sqlite';
import type {
  BotConversation,
  BotRecord,
  RpcUserErrorCode,
} from '@ptah-extension/shared';
import {
  logInternalBotFailure,
  sanitizePublicFailureReason,
  type BotDiagnosticLogger,
} from './bot-error-sanitization';
import type {
  BotHostEvent,
  BotHostIdentity,
  BotSessionHostPort,
} from './bot-ports';
import type { BotRunConfigResolver } from './bot-run-config';
import { BotDomainError } from './bot-schema-upgrades';

export const ROLLOVER_SUMMARY_TIMEOUT_MS = 120_000;
export const ROLLOVER_TIMEOUT_MS = 180_000;
export const ROLLOVER_SUMMARY_MAX_CHARS = 8_000;

export const ROLLOVER_SUMMARY_PROMPT =
  'Summarize the current conversation state, key decisions, open tasks, and relevant context concisely for continuation in a fresh session. Use no tools.';
export const ROLLOVER_KICKOFF_PROMPT =
  'Acknowledge the handoff summary and confirm readiness to continue.';

export interface BotRolloverDependencies {
  readonly runRepository: BotRunRepository;
  readonly configResolver: BotRunConfigResolver;
  readonly sessionHost: BotSessionHostPort;
  readonly newId: () => string;
  readonly hostIdentity: () => BotHostIdentity;
  readonly summarizeTimeoutMs?: number;
  readonly rolloverTimeoutMs?: number;
  readonly maxSummaryChars?: number;
  readonly onQueueReady: (
    conversationId: string,
    botId: string,
    workspaceRoot: string,
  ) => Promise<void>;
  readonly toConversation: (
    snapshot: BotConversationSnapshot,
    bot: Pick<BotRecord, 'id' | 'name' | 'revision'>,
  ) => BotConversation;
  readonly logger?: BotDiagnosticLogger;
}

export class RolloverFailureError extends Error {
  constructor(
    readonly code: RpcUserErrorCode | undefined,
    readonly safeReason: string,
    cause?: unknown,
  ) {
    super(safeReason);
    this.name = 'RolloverFailureError';
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}

export interface PendingRolloverPreparation {
  readonly botId: string;
  readonly workspaceRoot: string;
  readonly conversationId: string | null;
  abortReason: string | null;
  readonly abortListeners: Set<(reason: string) => void>;
}

export interface PendingRolloverCleanup {
  readonly conversationId: string;
  readonly botId: string;
  readonly workspaceRoot: string;
  readonly token: string;
  readonly oldSessionId: string;
  readonly oldTabId: string;
  readonly summaryRunId: string | null;
  readonly kickoffRunId: string | null;
  reason: string;
  stopRequested: boolean;
  acknowledgedByEvent: boolean;
  lastErrorCode: string | null;
  inProgress: Promise<boolean> | null;
}

export interface AbortableRolloverOperation {
  readonly abortReason: string | null;
  readonly abortListeners: Set<(reason: string) => void>;
}

export interface ActiveRolloverFlight {
  readonly conversationId: string;
  readonly token: string;
  readonly oldSessionId: string;
  readonly oldTabId: string;
  readonly launchAbort: AbortController;
  summaryRunId: string | null;
  kickoffRunId: string | null;
  candidateId: string | null;
  candidateTabId: string | null;
  candidateSessionId: string | null;
  summaryPromise: Promise<unknown> | null;
  summaryInterruptPromise: Promise<boolean> | null;
  summaryStarted: boolean;
  summarySettled: boolean;
  summaryTerminallyAcknowledged: boolean;
  resolveSummaryAck: (() => void) | null;
  readonly summaryAckPromise: Promise<void>;
  turnSettled: boolean;
  skipPumpOnStop: boolean;
  finished: boolean;
  abortReason: string | null;
  readonly abortListeners: Set<(reason: string) => void>;
  resolveTurn: (() => void) | null;
  rejectTurn: ((reason: string) => void) | null;
  resolveDone: (() => void) | null;
  readonly donePromise: Promise<void>;
  rolloverTimer: ReturnType<typeof setTimeout> | null;
}

export function createRolloverFlight(
  conversationId: string,
  token: string,
  oldSessionId: string,
  oldTabId: string,
  rolloverTimeoutMs: number,
  onTimeout: (flight: ActiveRolloverFlight) => void,
): ActiveRolloverFlight {
  let resolveDone: (() => void) | null = null;
  const donePromise = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  let resolveSummaryAck: (() => void) | null = null;
  const summaryAckPromise = new Promise<void>((resolve) => {
    resolveSummaryAck = resolve;
  });
  const flight: ActiveRolloverFlight = {
    conversationId,
    token,
    oldSessionId,
    oldTabId,
    launchAbort: new AbortController(),
    summaryRunId: null,
    kickoffRunId: null,
    candidateId: null,
    candidateTabId: null,
    candidateSessionId: null,
    summaryPromise: null,
    summaryInterruptPromise: null,
    summaryStarted: false,
    summarySettled: false,
    summaryTerminallyAcknowledged: false,
    resolveSummaryAck,
    summaryAckPromise,
    turnSettled: false,
    skipPumpOnStop: false,
    finished: false,
    abortReason: null,
    abortListeners: new Set(),
    resolveTurn: null,
    rejectTurn: null,
    resolveDone,
    donePromise,
    rolloverTimer: null,
  };
  flight.rolloverTimer = setTimeout(() => {
    onTimeout(flight);
  }, rolloverTimeoutMs);
  flight.rolloverTimer.unref?.();
  return flight;
}

export function raceAbortSignal<T>(
  op: AbortableRolloverOperation,
  promise: Promise<T>,
): Promise<T> {
  if (op.abortReason !== null) {
    return Promise.reject(new RolloverFailureError(undefined, op.abortReason));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (reason: string) => {
      op.abortListeners.delete(onAbort);
      reject(new RolloverFailureError(undefined, reason));
    };
    op.abortListeners.add(onAbort);
    promise.then(
      (value) => {
        op.abortListeners.delete(onAbort);
        resolve(value);
      },
      (err: unknown) => {
        op.abortListeners.delete(onAbort);
        reject(err);
      },
    );
  });
}

export function toSafeRolloverFailureReason(
  flight: ActiveRolloverFlight,
  error: unknown,
): string {
  if (flight.abortReason !== null) {
    return flight.abortReason;
  }
  if (error instanceof RolloverFailureError) {
    return error.safeReason;
  }
  if (error instanceof BotDomainError) {
    return sanitizePublicFailureReason({
      code: error.code,
      fallbackCode: error.code,
    });
  }
  if (error instanceof BotRunRepositoryError) {
    const repoCodes = {
      conflict: 'BOT_REVISION_CONFLICT',
      'not-found': 'BOT_NOT_FOUND',
      invalid: 'INVALID_PARAMS',
      'active-work': 'BOT_ACTIVE_WORK',
      'rollover-in-progress': 'BOT_ROLLOVER_IN_PROGRESS',
    } as const;
    const mapped = repoCodes[error.code];
    return sanitizePublicFailureReason({
      code: mapped,
      fallbackCode: mapped,
    });
  }
  return sanitizePublicFailureReason({
    fallbackCode: 'PROVIDER_SESSION_RUNTIME_FAILED',
    fallbackMessage: 'Rollover failed.',
  });
}

export async function awaitWithTimeout(
  promise: Promise<unknown>,
  timeoutMs: number,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise.then(
        () => true,
        () => true,
      ),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export function matchesSummaryHostEvent(
  event: Exclude<BotHostEvent, { readonly type: 'session-bound' }>,
  target: {
    readonly oldSessionId: string;
    readonly oldTabId: string;
    readonly summaryRunId: string | null;
  },
): boolean {
  if (event.type === 'session-ended') {
    return (
      event.sessionId === target.oldSessionId ||
      (event.tabId !== undefined && event.tabId === target.oldTabId)
    );
  }
  if (event.runId !== undefined) {
    return event.runId === target.summaryRunId;
  }
  return (
    event.sessionId === target.oldSessionId ||
    (event.tabId !== undefined && event.tabId === target.oldTabId)
  );
}

export function routeRolloverHostEvent(
  event: BotHostEvent,
  flights: Iterable<ActiveRolloverFlight>,
  actions: {
    readonly bindCandidateSession: (
      flight: ActiveRolloverFlight,
      sessionId: string,
    ) => void;
    readonly acknowledgeSummaryTerminal: (flight: ActiveRolloverFlight) => void;
    readonly abortFlight: (
      flight: ActiveRolloverFlight,
      reason: string,
    ) => void;
    readonly settleRunSafely: (
      runId: string,
      state: 'completed' | 'failed' | 'stopped' | 'interrupted',
      error?: string | null,
    ) => void;
    readonly logger?: BotDiagnosticLogger;
  },
): boolean {
  for (const flight of flights) {
    if (flight.finished) continue;
    if (event.type === 'session-bound') {
      if (flight.candidateTabId === event.tabId) {
        try {
          actions.bindCandidateSession(flight, event.sessionId);
          if (flight.turnSettled) {
            flight.resolveTurn?.();
          }
        } catch (error: unknown) {
          logInternalBotFailure(
            actions.logger,
            'Failed to bind rollover candidate session',
            error,
          );
          actions.abortFlight(
            flight,
            sanitizePublicFailureReason({
              fallbackCode: 'PERSISTENCE_UNAVAILABLE',
              fallbackMessage: 'Failed to bind candidate session.',
            }),
          );
        }
        return true;
      }
      continue;
    }
    const matchesCandidate =
      (event.tabId !== undefined && event.tabId === flight.candidateTabId) ||
      (flight.candidateSessionId !== null &&
        event.sessionId === flight.candidateSessionId);
    if (matchesCandidate) {
      if (event.type === 'turn-settled') {
        if (event.outcome === 'completed') {
          flight.turnSettled = true;
          if (flight.candidateSessionId !== null) {
            flight.resolveTurn?.();
          }
        } else {
          logInternalBotFailure(
            actions.logger,
            `Candidate kickoff turn ${event.outcome}`,
            event.error ?? event.errorCode,
          );
          if (flight.kickoffRunId !== null) {
            actions.settleRunSafely(
              flight.kickoffRunId,
              event.outcome,
              event.errorCode ?? 'PROVIDER_SESSION_RUNTIME_FAILED',
            );
          }
          actions.abortFlight(
            flight,
            sanitizePublicFailureReason({
              code: event.errorCode,
              message: event.error,
              fallbackCode:
                event.errorCode ?? 'PROVIDER_SESSION_RUNTIME_FAILED',
              fallbackMessage: `Candidate kickoff turn ${event.outcome}.`,
            }),
          );
        }
      } else if (event.type === 'session-ended') {
        if (!flight.turnSettled || flight.candidateSessionId === null) {
          logInternalBotFailure(
            actions.logger,
            'Candidate session ended before rollover completed',
            event.reason ?? event.errorCode,
          );
          actions.abortFlight(
            flight,
            sanitizePublicFailureReason({
              code: event.errorCode,
              message: event.reason,
              fallbackMessage:
                'Candidate session ended before rollover completed.',
            }),
          );
        }
      }
      return true;
    }
    if (flight.summaryStarted && matchesSummaryHostEvent(event, flight)) {
      actions.acknowledgeSummaryTerminal(flight);
      return true;
    }
  }
  return false;
}
