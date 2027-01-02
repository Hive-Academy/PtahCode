import type { RpcUserErrorCode } from '@ptah-extension/shared';

export type BotDomainCode = Extract<
  RpcUserErrorCode,
  | `BOT_${string}`
  | 'PERSISTENCE_UNAVAILABLE'
  | 'INVALID_PARAMS'
  | 'UNAUTHORIZED_WORKSPACE'
  | 'TURN_IN_FLIGHT'
>;
const BOT_MESSAGES = {
  BOT_NOT_FOUND: 'This bot no longer exists. Refresh the list.',
  BOT_REVISION_CONFLICT:
    'A newer revision exists. Compare it with your changes.',
  BOT_ARCHIVED: 'Restore this archived bot before editing it.',
  BOT_SCHEMA_UNSUPPORTED: 'This bot uses an unsupported format. Update Ptah.',
  BOT_SOURCE_INVALID:
    'The source is unavailable or invalid. Choose another source.',
  BOT_RETENTION_UNAVAILABLE:
    'Retention services are unavailable. Retry later or archive the bot.',
  BOT_ACTIVE_WORK: 'This bot has active work. Wait for it to finish.',
  BOT_DELEGATION_CALLER_UNSUPPORTED:
    'This session cannot delegate work to the bot. Try a chat in the same workspace.',
  BOT_DELEGATION_LIMIT:
    'Too many delegated tasks are active. Wait for one to finish and try again.',
  BOT_DISABLED: 'This bot is disabled. Enable it before talking to it.',
  BOT_RUNTIME_UNSUPPORTED:
    'Bots on a second main provider or on a lane runtime are not supported in this release. Use Default or the workspace active provider.',
  BOT_RESOURCE_MISSING:
    'A required skill, provider, or model for this bot is unavailable. Check the bot configuration.',
  BOT_POLICY_UNAVAILABLE:
    'Bot policy could not be verified for this session. Retry or start a new conversation.',
  BOT_ROLLOVER_IN_PROGRESS:
    'A session rollover is already in progress. Wait for it to finish.',
  BOT_SESSION_OWNED:
    'This bot session is currently driven elsewhere. Wait for the active turn or stop it first.',
  BOT_RUN_REQUIRED:
    'This bot session accepts input only through its bot conversation. Send the message from the bot chat.',
  PERSISTENCE_UNAVAILABLE:
    'Bot storage is unavailable. Retry when storage is ready.',
  INVALID_PARAMS: 'Check the request and try again.',
  UNAUTHORIZED_WORKSPACE:
    'Choose an open workspace for the bot and its memory. Bot scope cannot be moved.',
  TURN_IN_FLIGHT:
    'A turn is already in progress. Queue or steer your message instead.',
} satisfies Record<BotDomainCode, string>;
export function botErrorMessage(code?: string): string {
  return code && Object.hasOwn(BOT_MESSAGES, code)
    ? BOT_MESSAGES[code as BotDomainCode]
    : 'The bot request failed. Your changes are still here. Retry the request.';
}
export interface BotFailure {
  readonly code?: string;
  readonly message: string;
}
export function avatarErrorMessage(
  code: string | undefined,
  operation: 'upload' | 'load',
): string {
  if (code === 'INVALID_PARAMS' && operation === 'upload')
    return 'Choose a PNG, JPEG or WebP up to 2 MB and retry the upload.';
  if (code === 'BOT_NOT_FOUND')
    return 'The avatar image is missing. Choose a replacement image.';
  const message =
    code && Object.hasOwn(BOT_MESSAGES, code)
      ? botErrorMessage(code)
      : 'The avatar request failed.';
  return `${message} Retry the avatar ${operation} or choose a replacement image.`;
}

export function listErrorMessage(code?: string): string {
  return code && Object.hasOwn(BOT_MESSAGES, code)
    ? botErrorMessage(code)
    : 'Could not refresh the bot list. Retry loading bots.';
}

/** Run failures the host records, keyed by code. The text is never shown raw. */
const RUN_FAILURE_MESSAGES: Readonly<Record<string, string>> = {
  HOST_RESTARTED: 'Host restarted while this turn was running.',
  SESSION_ENDED:
    'The session ended before this turn finished. Retry the message.',
  SEND_TIMEOUT: 'The request timed out. Retry the message.',
  AUTH_REQUIRED:
    'Check your provider credentials and account access, then retry the message.',
  MODEL_NOT_AVAILABLE:
    'The requested model is unavailable. Choose another model for this bot.',
  PROVIDER_MISMATCH:
    "The bot's provider does not match the workspace's active provider. Change the bot's provider, then retry.",
  PROVIDER_SESSION_UNAVAILABLE:
    'The provider session is unavailable. Retry the message.',
  PROVIDER_SESSION_BUSY: 'The provider session is busy. Retry the message.',
  PROVIDER_SESSION_RUNTIME_FAILED:
    'The provider session failed. Retry the message.',
  PROVIDER_SESSION_RESUME_FAILED:
    'The provider session could not be resumed. Start a new conversation.',
  PROVIDER_SESSION_LIMIT:
    'The provider session limit was reached. Try again later.',
  PROVIDER_SESSION_UNSUPPORTED_OPTION:
    'A provider session option is not supported.',
  TURN_SETTLE_MISSED:
    'The turn did not report completion. Check the transcript before retrying.',
};

/**
 * Message for a recorded run failure. The host stores `CODE: description`,
 * so only the code is read; unknown codes and free text get the generic line.
 */
export function botRunErrorMessage(
  error: string | null | undefined,
): string | null {
  if (!error) return null;
  const code = error.split(':', 1)[0].trim();
  if (Object.hasOwn(BOT_MESSAGES, code)) {
    return botErrorMessage(code);
  }
  if (Object.hasOwn(RUN_FAILURE_MESSAGES, code)) {
    return RUN_FAILURE_MESSAGES[code];
  }
  return 'The bot run failed. Retry the request.';
}
