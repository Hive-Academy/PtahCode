import type { EnqueueBotRunBusyReason } from '@ptah-extension/persistence-sqlite';
import {
  parseRpcUserErrorCode,
  type RpcUserErrorCode,
} from '@ptah-extension/shared';
import type { BotSessionHostPort } from './bot-ports';
import { BotDomainError } from './bot-schema-upgrades';

export interface BotDiagnosticLogger {
  debug(message: string): void;
}

const SAFE_ROLLOVER_REASONS = new Set<string>([
  'Rollover timed out.',
  'Rollover summary timed out.',
  'Rollover summary was empty.',
  'Stopped by user.',
  'Bot conversation service disposed.',
  'Candidate session did not bind an SDK session id.',
  'Candidate session ended before rollover completed.',
  'Host restarted while rollover was in progress.',
  'No active session to roll over.',
]);

const SAFE_DESCRIPTION_BY_CODE: Readonly<Record<string, string>> = {
  BOT_NOT_FOUND: 'Bot not found.',
  BOT_REVISION_CONFLICT: 'Bot definition changed while processing the request.',
  BOT_ARCHIVED: 'Archived bots cannot run.',
  BOT_DISABLED: 'Bot is disabled.',
  BOT_RUNTIME_UNSUPPORTED: 'Bot runtime is not supported.',
  BOT_RESOURCE_MISSING: 'Required bot resource is unavailable.',
  BOT_POLICY_UNAVAILABLE: 'Bot runtime configuration is unavailable.',
  BOT_ACTIVE_WORK: 'Bot conversation has active work.',
  BOT_ROLLOVER_IN_PROGRESS: 'Bot conversation rollover is in progress.',
  BOT_SESSION_OWNED: 'Bot session is owned by another host.',
  BOT_RUN_REQUIRED: 'Bot session input requires an admitted run.',
  BOT_DELEGATION_CALLER_UNSUPPORTED:
    'This caller cannot delegate a task to a bot.',
  BOT_DELEGATION_LIMIT: 'Too many bot tasks are running.',
  PERSISTENCE_UNAVAILABLE: 'Bot storage is unavailable.',
  UNAUTHORIZED_WORKSPACE: 'Workspace is not authorized.',
  INVALID_PARAMS: 'Invalid bot parameters.',
  DESKTOP_GRANT_ACTIVE:
    'Desktop control is active. Bots cannot act until it ends.',
  TURN_IN_FLIGHT: 'Bot conversation already has active or queued work.',
  SESSION_ENDED: 'Bot session ended.',
  PROVIDER_SESSION_UNAVAILABLE: 'Provider session is unavailable.',
  PROVIDER_SESSION_BUSY: 'Provider session is busy.',
  PROVIDER_SESSION_RUNTIME_FAILED: 'Provider session failed.',
  PROVIDER_SESSION_RESUME_FAILED: 'Provider session could not be resumed.',
  PROVIDER_SESSION_LIMIT: 'Provider session limit reached.',
  PROVIDER_SESSION_UNSUPPORTED_OPTION: 'Unsupported provider session option.',
};

const MAX_FAILURE_REASON_CHARS = 180;

/** Formats a public failure code into a bounded, path-free description. */
export function describePublicFailureCode(
  code: RpcUserErrorCode,
  fallback = 'Bot operation failed.',
): string {
  const description = SAFE_DESCRIPTION_BY_CODE[code] ?? fallback;
  return `${code}: ${description}`.slice(0, MAX_FAILURE_REASON_CHARS);
}

/**
 * Produces a bounded public failure description suitable for persistence and
 * RPC/status responses without ever leaking raw exception text or local paths.
 */
export function sanitizePublicFailureReason(input: {
  readonly code?: unknown;
  readonly message?: unknown;
  readonly fallbackCode?: RpcUserErrorCode;
  readonly fallbackMessage?: string;
}): string {
  const messageCode =
    typeof input.message === 'string'
      ? parseRpcUserErrorCode(input.message.split(':')[0]?.trim())
      : undefined;
  const parsedCode =
    parseRpcUserErrorCode(input.code) ??
    parseRpcUserErrorCode(input.message) ??
    messageCode;
  if (parsedCode !== undefined) {
    return describePublicFailureCode(parsedCode, input.fallbackMessage);
  }
  if (
    typeof input.message === 'string' &&
    SAFE_ROLLOVER_REASONS.has(input.message.trim())
  ) {
    return input.message.trim();
  }
  if (input.fallbackCode !== undefined) {
    return describePublicFailureCode(input.fallbackCode, input.fallbackMessage);
  }
  return (input.fallbackMessage ?? 'Rollover failed.').slice(
    0,
    MAX_FAILURE_REASON_CHARS,
  );
}

/**
 * Normalizes a persisted `bot_runs.error_code` value to an explicit
 * {@link RpcUserErrorCode} or fallback code, never storing raw exception text.
 */
export function sanitizeRunErrorCode(input: {
  readonly errorCode?: unknown;
  readonly error?: unknown;
  readonly fallbackCode: RpcUserErrorCode;
}): RpcUserErrorCode {
  return (
    parseRpcUserErrorCode(input.errorCode) ??
    parseRpcUserErrorCode(input.error) ??
    input.fallbackCode
  );
}

/** Logs an internal error or raw host reason strictly through the host logger. */
export function logInternalBotFailure(
  logger: BotDiagnosticLogger | undefined,
  context: string,
  cause: unknown,
): void {
  if (!logger) return;
  if (cause instanceof Error) {
    const detail = cause.message.trim();
    logger.debug(
      detail.length > 0
        ? `${context} (${cause.name}): ${detail}`
        : `${context} (${cause.name})`,
    );
    return;
  }
  if (typeof cause === 'string' && cause.trim().length > 0) {
    logger.debug(`${context}: ${cause.trim()}`);
    return;
  }
  logger.debug(context);
}

/** Maps `enqueue({ mode: 'if-idle' })` busy reasons to public domain errors. */
export function mapBusyReasonToDomainError(
  reason: EnqueueBotRunBusyReason,
): BotDomainError {
  if (reason === 'rollover-in-progress') {
    return new BotDomainError(
      'BOT_ROLLOVER_IN_PROGRESS',
      'Bot conversation rollover is in progress.',
    );
  }
  return new BotDomainError(
    'TURN_IN_FLIGHT',
    'Bot conversation already has active or queued work.',
  );
}

/** Invokes `sessionHost.start` with sanitized error/code mapping and internal logging. */
export async function safeStartBotSession(
  sessionHost: Pick<BotSessionHostPort, 'start'>,
  input: Parameters<BotSessionHostPort['start']>[0],
  logger?: BotDiagnosticLogger,
): Promise<Awaited<ReturnType<BotSessionHostPort['start']>>> {
  try {
    return await sessionHost.start(input);
  } catch (error: unknown) {
    logInternalBotFailure(logger, 'Bot session start failed', error);
    const code =
      error instanceof BotDomainError
        ? error.code
        : 'PROVIDER_SESSION_RUNTIME_FAILED';
    return {
      started: false,
      code,
      reason: sanitizePublicFailureReason({
        code,
        fallbackCode: code,
        fallbackMessage: 'Failed to start bot session.',
      }),
    };
  }
}

/** Invokes `sessionHost.send` with sanitized error/code mapping and internal logging. */
export async function safeSendBotTurn(
  sessionHost: Pick<BotSessionHostPort, 'send'>,
  input: Parameters<BotSessionHostPort['send']>[0],
  logger?: BotDiagnosticLogger,
): Promise<Awaited<ReturnType<BotSessionHostPort['send']>>> {
  try {
    return await sessionHost.send(input);
  } catch (error: unknown) {
    logInternalBotFailure(logger, 'Bot message send failed', error);
    const code =
      error instanceof BotDomainError
        ? error.code
        : 'PROVIDER_SESSION_RUNTIME_FAILED';
    return {
      sent: false,
      code,
      reason: sanitizePublicFailureReason({
        code,
        fallbackCode: code,
        fallbackMessage: 'Failed to send bot message.',
      }),
    };
  }
}
