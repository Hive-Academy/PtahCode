import {
  AuthRequiredError,
  SessionAdmissionRefusedError,
} from '@ptah-extension/agent-sdk';
import {
  parseRpcUserErrorCode,
  type RpcUserErrorCode,
} from '@ptah-extension/shared';
import { RpcUserError, type Logger } from '@ptah-extension/vscode-core';
import {
  safeErrorDetail,
  safePublicHostReason,
} from '../../bots/bot-session-host-helpers';

export interface BotSessionLaunchFailure {
  readonly success: false;
  readonly error: string;
  readonly errorCode?: RpcUserErrorCode;
  /**
   * True only when the host explicitly confirmed no SDK query was started and
   * no prompt was delivered (never set on unexpected exceptions).
   */
  readonly confirmedNotDelivered?: boolean;
}

/** Extracts a structured {@link RpcUserErrorCode} from bot launch/resume errors. */
export function extractBotErrorCode(
  error: unknown,
): RpcUserErrorCode | undefined {
  if (error instanceof RpcUserError) {
    return error.errorCode;
  }
  if (error instanceof AuthRequiredError) {
    return error.kind === 'provider-mismatch'
      ? 'PROVIDER_MISMATCH'
      : 'AUTH_REQUIRED';
  }
  if (error instanceof SessionAdmissionRefusedError) {
    return error.reason === 'session-ended'
      ? 'SESSION_ENDED'
      : 'TURN_IN_FLIGHT';
  }
  if (error instanceof Error && error.name === 'ModelNotAvailableError') {
    return 'MODEL_NOT_AVAILABLE';
  }
  const rawCode =
    typeof error === 'object' && error !== null && 'code' in error
      ? (error as { code?: unknown }).code
      : undefined;
  if (rawCode === 'BOT_POLICY_UNAVAILABLE') return 'BOT_POLICY_UNAVAILABLE';
  if (rawCode === 'BOT_RUNTIME_UNSUPPORTED') return 'BOT_RUNTIME_UNSUPPORTED';
  if (rawCode === 'ROOT_RULE_VIOLATION') return 'UNAUTHORIZED_WORKSPACE';
  if (rawCode === 'OWNER_NOT_LIVE') return 'BOT_NOT_FOUND';
  if (rawCode === 'MEMORY_UNAVAILABLE') return 'PERSISTENCE_UNAVAILABLE';
  if (
    rawCode === 'OWNER_CONTEXT_MISSING' ||
    rawCode === 'PROVENANCE_UNRESOLVED' ||
    rawCode === 'DELEGATE_ADMISSION_REFUSED'
  ) {
    return 'BOT_POLICY_UNAVAILABLE';
  }
  return parseRpcUserErrorCode(rawCode);
}

/**
 * Maps internal launch/resume errors for bot sessions to safe public
 * {@link BotSessionLaunchFailure} payloads without exposing raw exception text.
 */
export function mapBotSessionError(input: {
  readonly error: unknown;
  readonly accountFailure?: { readonly error?: string } | null;
  readonly nativeFailure?: {
    readonly success: boolean;
    readonly error?: string;
    readonly errorCode?: RpcUserErrorCode;
  } | null;
  readonly logger: Pick<Logger, 'warn'>;
}): BotSessionLaunchFailure {
  const { error, accountFailure, nativeFailure, logger } = input;
  const code = extractBotErrorCode(error);
  if (accountFailure) {
    const resolvedCode = code ?? 'AUTH_REQUIRED';
    return {
      success: false,
      error: accountFailure.error ?? 'Authentication required.',
      errorCode: resolvedCode,
    };
  }
  if (nativeFailure && !nativeFailure.success) {
    const resolvedCode =
      code ?? nativeFailure.errorCode ?? 'PROVIDER_SESSION_RUNTIME_FAILED';
    return {
      success: false,
      error: nativeFailure.error ?? 'Session runtime failed.',
      errorCode: resolvedCode,
    };
  }
  const resolvedCode = code ?? 'PROVIDER_SESSION_RUNTIME_FAILED';
  if (error instanceof RpcUserError) {
    return {
      success: false,
      error: error.message,
      errorCode: resolvedCode,
    };
  }
  logger.warn('[ChatSessionService] Bot session operation failed', {
    errorCode: resolvedCode,
    error: safeErrorDetail(error),
  });
  return {
    success: false,
    error: safePublicHostReason(resolvedCode, 'Provider session failed.'),
    errorCode: resolvedCode,
  };
}
