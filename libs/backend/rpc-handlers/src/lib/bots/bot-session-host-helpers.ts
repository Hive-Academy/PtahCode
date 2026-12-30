import {
  SessionAdmissionRefusedError,
  AuthRequiredError,
  ProcessStartTimeProbe,
  SessionEndCauseSchema,
  type SessionEndCause,
} from '@ptah-extension/agent-sdk';
import type { BotHostTurnOutcome } from '@ptah-extension/bots';
import {
  EFFORT_LEVELS,
  parseRpcUserErrorCode,
  type EffortLevel,
  type FlatStreamEventUnion,
  type InlineImageAttachment,
  type RpcUserErrorCode,
  type SdkAssistantMessageError,
  type SessionTurnState,
} from '@ptah-extension/shared';
import { RpcUserError } from '@ptah-extension/vscode-core';

/** Files and images of a bot turn for the chat session; empty lists are left out. */
export function botTurnAttachments(input: {
  readonly files?: readonly string[];
  readonly images?: readonly InlineImageAttachment[];
}): { files?: string[]; images?: InlineImageAttachment[] } {
  return {
    ...(input.files?.length ? { files: [...input.files] } : {}),
    ...(input.images?.length
      ? { images: input.images.map((image) => ({ ...image })) }
      : {}),
  };
}

const SAFE_HOST_DESCRIPTION_BY_CODE: Readonly<Record<string, string>> = {
  UNAUTHORIZED_WORKSPACE: 'Workspace is not authorized.',
  BOT_NOT_FOUND: 'Bot not found.',
  BOT_RUNTIME_UNSUPPORTED: 'Bot runtime is not supported.',
  BOT_POLICY_UNAVAILABLE: 'Bot runtime policy is unavailable.',
  BOT_RESOURCE_MISSING: 'Required bot resource is unavailable.',
  MODEL_NOT_AVAILABLE: 'Requested model is unavailable.',
  AUTH_REQUIRED: 'Authentication is required.',
  PROVIDER_MISMATCH: 'Provider does not match the workspace active provider.',
  PERSISTENCE_UNAVAILABLE: 'Bot storage is unavailable.',
  TURN_IN_FLIGHT: 'Session already has a turn in flight.',
  SESSION_ENDED: 'Bot session ended.',
  SEND_TIMEOUT: 'Bot turn timed out.',
  PROVIDER_SESSION_LIMIT: 'Provider session limit reached.',
  PROVIDER_SESSION_UNSUPPORTED_OPTION: 'Unsupported session option.',
  PROVIDER_SESSION_RESUME_FAILED: 'Bot session could not be resumed.',
  PROVIDER_SESSION_RUNTIME_FAILED: 'Provider session failed.',
};

const VALID_SDK_ASSISTANT_ERROR_MAP: Readonly<
  Record<SdkAssistantMessageError, true>
> = {
  authentication_failed: true,
  oauth_org_not_allowed: true,
  account_on_hold: true,
  verification_required: true,
  billing_error: true,
  rate_limit: true,
  overloaded: true,
  invalid_request: true,
  model_not_found: true,
  server_error: true,
  unknown: true,
  max_output_tokens: true,
  cloud_credential_error: true,
};

function parseSdkAssistantMessageError(
  value: unknown,
): SdkAssistantMessageError | undefined {
  if (
    typeof value === 'string' &&
    Object.hasOwn(VALID_SDK_ASSISTANT_ERROR_MAP, value)
  ) {
    return value as SdkAssistantMessageError;
  }
  return undefined;
}

const START_TIME_TOLERANCE_FALLBACK_MS = 2_000;

/** Extracts the final assistant message text from session history events. */
export function extractLastAssistantText(
  events: readonly FlatStreamEventUnion[],
): string {
  let latestMessageId: string | null = null;
  const textByMessage = new Map<string, string[]>();

  for (const event of events) {
    if (
      event.eventType === 'message_start' &&
      event.role === 'assistant' &&
      !event.parentToolUseId
    ) {
      latestMessageId = event.messageId;
      if (!textByMessage.has(event.messageId)) {
        textByMessage.set(event.messageId, []);
      }
      continue;
    }
    if (
      event.eventType === 'text_delta' &&
      !('parentToolUseId' in event && event.parentToolUseId)
    ) {
      const bucket = textByMessage.get(event.messageId);
      if (bucket) {
        bucket.push(event.delta);
      }
    }
  }

  if (latestMessageId === null) return '';
  return (textByMessage.get(latestMessageId) ?? []).join('');
}

/**
 * Narrows a provider-neutral optional effort string once at the Claude SDK
 * boundary using {@link EFFORT_LEVELS}, returning an explicit refusal on
 * unsupported values instead of casting.
 */
export function parseClaudeEffort(effort: string | undefined):
  | { readonly ok: true; readonly effort: EffortLevel | undefined }
  | {
      readonly ok: false;
      readonly code: 'PROVIDER_SESSION_UNSUPPORTED_OPTION';
      readonly reason: string;
    } {
  if (effort === undefined) {
    return { ok: true, effort: undefined };
  }
  const trimmed = effort.trim();
  if (trimmed.length === 0) {
    return { ok: true, effort: undefined };
  }
  const matched = EFFORT_LEVELS.find((level) => level === trimmed);
  if (matched === undefined) {
    return {
      ok: false,
      code: 'PROVIDER_SESSION_UNSUPPORTED_OPTION',
      reason: 'Unsupported effort level for claude-sdk.',
    };
  }
  return { ok: true, effort: matched };
}

/** Maps a typed SDK turn error union onto a public {@link RpcUserErrorCode}. */
export function mapSdkTurnErrorCode(
  error: SdkAssistantMessageError | undefined,
): RpcUserErrorCode {
  switch (error) {
    case 'authentication_failed':
    case 'oauth_org_not_allowed':
    case 'account_on_hold':
    case 'verification_required':
    case 'cloud_credential_error':
      return 'AUTH_REQUIRED';
    case 'model_not_found':
      return 'MODEL_NOT_AVAILABLE';
    case 'billing_error':
    case 'rate_limit':
    case 'overloaded':
    case 'max_output_tokens':
      return 'PROVIDER_SESSION_LIMIT';
    default:
      return 'PROVIDER_SESSION_RUNTIME_FAILED';
  }
}

/** Classifies a terminal {@link SessionTurnState} without leaking raw text. */
export function classifyTurnOutcome(state: SessionTurnState): {
  readonly outcome: BotHostTurnOutcome;
  readonly errorCode?: RpcUserErrorCode;
  readonly error?: SdkAssistantMessageError;
  readonly promptTooLong: boolean;
  readonly unexpectedError?: string;
} {
  const promptTooLong = state.terminalReason === 'prompt_too_long';
  if (state.phase === 'failed') {
    const safeError = parseSdkAssistantMessageError(state.error);
    return {
      outcome: 'failed',
      errorCode: mapSdkTurnErrorCode(safeError),
      ...(safeError !== undefined ? { error: safeError } : {}),
      promptTooLong,
      ...(state.error !== undefined && safeError === undefined
        ? { unexpectedError: String(state.error) }
        : {}),
    };
  }
  if (state.stopCause === 'user-stop') {
    return { outcome: 'stopped', promptTooLong };
  }
  if (
    state.terminalReason === 'aborted_streaming' ||
    state.terminalReason === 'aborted_tools' ||
    state.stopCause !== undefined
  ) {
    return {
      outcome: 'interrupted',
      errorCode: 'SESSION_ENDED',
      promptTooLong,
    };
  }
  return { outcome: 'completed', promptTooLong };
}

/** Validates a session-end cause against the closed {@link SessionEndCauseSchema}. */
export function sanitizeSessionEndReason(cause: unknown): SessionEndCause {
  const parsed = SessionEndCauseSchema.safeParse(cause);
  return parsed.success ? parsed.data : 'unknown';
}

/** Maps a {@link SessionEndCause} onto a public {@link RpcUserErrorCode}. */
export function mapSessionEndCauseToErrorCode(
  cause: SessionEndCause,
): RpcUserErrorCode {
  switch (cause) {
    case 'provider-error':
    case 'provider-no-response':
    case 'provider-input-closed':
      return 'PROVIDER_SESSION_RUNTIME_FAILED';
    case 'no-activity-timeout':
      return 'SEND_TIMEOUT';
    case 'max-turns':
      return 'PROVIDER_SESSION_LIMIT';
    default:
      return 'SESSION_ENDED';
  }
}

/** Returns a bounded, path-free public reason for a {@link RpcUserErrorCode}. */
export function safePublicHostReason(
  code: RpcUserErrorCode,
  fallback: string,
): string {
  return SAFE_HOST_DESCRIPTION_BY_CODE[code] ?? fallback;
}

/** Maps an internal error thrown at the host boundary to a {@link RpcUserErrorCode}. */
export function mapHostErrorToCode(
  error: unknown,
  fallback: RpcUserErrorCode = 'PROVIDER_SESSION_RUNTIME_FAILED',
): RpcUserErrorCode {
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
  return parseRpcUserErrorCode(rawCode) ?? fallback;
}

/** Formats an internal error for host-side diagnostic logging only. */
export function safeErrorDetail(error: unknown): string {
  if (error instanceof Error) {
    return error.message ? `${error.name}: ${error.message}` : error.name;
  }
  return typeof error === 'string' ? error : 'Unknown error';
}

/** Short sanitized error kind with no message/path content. */
export function safeErrorKind(error: unknown): string {
  if (error instanceof Error && error.name.trim().length > 0) {
    return error.name;
  }
  return typeof error;
}

/** Returns true when a diagnostic string looks like it carries a filesystem path. */
export function containsPathLikeSegment(text: string): boolean {
  return /[/\\]/.test(text);
}

/**
 * Checks whether a process `(pid, startedAt)` is alive using `process.kill(pid, 0)`
 * plus start-time comparison via {@link ProcessStartTimeProbe} when available.
 */
export async function checkBotHostProcessAlive(input: {
  readonly pid: number;
  readonly startedAt: number | null;
  readonly ownPid: number;
  readonly ownStartedAt: number;
  readonly probe: Pick<
    ProcessStartTimeProbe,
    'supported' | 'toleranceMs' | 'probe'
  >;
}): Promise<boolean> {
  const { pid, startedAt, ownPid, ownStartedAt, probe } = input;
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }

  if (pid === ownPid) {
    if (
      startedAt !== null &&
      Math.abs(startedAt - ownStartedAt) > START_TIME_TOLERANCE_FALLBACK_MS
    ) {
      return false;
    }
    return true;
  }

  try {
    process.kill(pid, 0);
  } catch (error: unknown) {
    // degradation-audit: reported — only ESRCH means the process is gone; other errors fall to the next probe
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') {
      return false;
    }
  }

  if (startedAt === null || !Number.isFinite(startedAt) || !probe.supported) {
    return true;
  }

  const times = await probe.probe([pid]);
  if (times.size === 0) {
    return true;
  }
  const observedStart = times.get(pid);
  if (observedStart === null || observedStart === undefined) {
    return false;
  }
  return Math.abs(observedStart - startedAt) <= probe.toleranceMs;
}
