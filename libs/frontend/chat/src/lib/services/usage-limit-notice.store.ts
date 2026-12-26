import { Injectable, signal } from '@angular/core';
import type { TabState } from '@ptah-extension/chat-types';
import {
  isProviderSessionProviderId,
  type ExecutionChatMessage,
  type ExecutionNode,
  type SdkAssistantMessageError,
  type SdkTurnFailedPayload,
} from '@ptah-extension/shared';

/**
 * Failure wordings of a finished usage limit. Applied to failure text only,
 * never to model prose.
 * - Claude: "You've hit your session limit · resets 3pm", "You're out of
 *   usage credits", "Credit balance is too low" (the CLI's own wordings);
 * - Codex: "Usage limit reached. Try again after ..." (written by the host);
 * - Grok, Kimi, Copilot, OpenCode, Antigravity and gateways: quota wordings.
 *   Antigravity also says "You have exhausted your capacity on this model".
 * A bare RESOURCE_EXHAUSTED is Google's code for any 429, so it is not one.
 */
const LIMIT_TEXT =
  /\busage limit\b|\busage balance exhausted\b|\bfree[- ]usage[- ]ex(?:ceeded|hausted)\b|\bfree usage exceeded\b|\blimit reached\b[^\n]{0,60}\bresets\b|\byou['\u2019]ve (?:hit|reached) your\b[^\n]{0,60}\blimit\b|\bout of (?:extra )?usage\b|\busage allocation has been disabled\b|\bquota(?:[ _-]| has been | was )?(?:reached|exceeded|exhausted)\b|\bexhausted your capacity\b|\bexceeded your\b[^\n]{0,40}\bquota\b|\binsufficient_quota\b|QuotaExhausted|\bcredit balance is too low\b/i;

/**
 * A busy model or a short request burst, not a used-up plan. Claude words a
 * burst "Server is temporarily limiting requests (not your usage limit)".
 */
const TRANSIENT_TEXT = /MODEL_CAPACITY_EXHAUSTED|\bnot your usage limit\b/i;

/** A request-rate window, not a plan: Google also words it as a quota. */
const RATE_WINDOW_TEXT =
  /\bper[ _-]?(?:min(?:ute)?|sec(?:ond)?)\b|Per(?:Minute|Second)|\b[RT]P[MS]\b/i;

/** One error can list several quotas; a used-up day counts. */
const DAILY_QUOTA_TEXT = /\bper[ _-]?day\b|PerDay|\bdaily\b|\b[RT]PD\b/i;

/** "reset after 144h24m50s", "Please retry in 12.5s", "retryDelay": "34s". */
const RETRY_TEXT =
  /\b(?:(?:retry|try again|resets?)\s+(?:in|after)|retryDelay["']?\s*:)\s*["']?((?:\d+(?:\.\d+)?\s*[a-z]+[\s,]*)+)/i;
/** `Retry-After: 30`, always in seconds. */
const RETRY_AFTER_HEADER = /\bretry-after["']?\s*[:=]\s*["']?(\d+)\b/i;
const DURATION_PART = /(\d+(?:\.\d+)?)\s*(ms|milli|s|m|h|d|w)/gi;
const UNIT_SECONDS: Readonly<Record<string, number>> = {
  ms: 0.001,
  milli: 0.001,
  s: 1,
  m: 60,
  h: 3_600,
  d: 86_400,
  w: 604_800,
};

/** A wait up to this long is not worth a provider change. */
const SHORT_RETRY_SECONDS = 10 * 60;

function isShortBurst(text: string): boolean {
  if (DAILY_QUOTA_TEXT.test(text)) return false;
  if (RATE_WINDOW_TEXT.test(text)) return true;
  const header = RETRY_AFTER_HEADER.exec(text)?.[1];
  if (header) return Number(header) <= SHORT_RETRY_SECONDS;
  const wait = RETRY_TEXT.exec(text)?.[1];
  if (!wait) return false;
  let seconds = 0;
  for (const [, value, unit] of wait.matchAll(DURATION_PART)) {
    seconds += Number(value) * (UNIT_SECONDS[unit.toLowerCase()] ?? 0);
  }
  return seconds <= SHORT_RETRY_SECONDS;
}

/** The host writes a provider session's failed turn as this text block. */
const FAILURE_BLOCK_PREFIX = 'Error: ';

/** Newest entries kept; one entry per tab, so this is never reached in use. */
const MAX_ENTRIES = 64;

interface UsageLimitRecord {
  readonly sessionId: string;
  readonly promptId: string | null;
}

export function isUsageLimitFailure(
  text: string | null | undefined,
  code?: SdkAssistantMessageError,
): boolean {
  // No usage left to pay with. `rate_limit` alone also covers a short 429
  // burst, so it needs the text.
  if (code === 'billing_error') return true;
  return (
    !!text &&
    LIMIT_TEXT.test(text) &&
    !TRANSIENT_TEXT.test(text) &&
    !isShortBurst(text)
  );
}

/**
 * The text that says why a turn failed. Claude puts its limit message in
 * `lastAssistantMessage`; `errorDetails` holds only the raw API error. For
 * other codes that field can be model prose, so it is not read.
 */
export function turnFailureText(
  payload: Pick<
    SdkTurnFailedPayload,
    'error' | 'errorDetails' | 'lastAssistantMessage'
  >,
): string | null {
  return payload.error === 'rate_limit'
    ? [payload.errorDetails, payload.lastAssistantMessage]
        .filter((part) => !!part)
        .join('\n')
    : payload.errorDetails;
}

/** Id of the newest user message: the prompt a turn failure belongs to. */
export function lastPromptId(
  messages: readonly ExecutionChatMessage[] | undefined,
): string | null {
  for (let i = (messages?.length ?? 0) - 1; i >= 0; i--) {
    const message = messages?.[i];
    if (message?.role === 'user') return message.id;
  }
  return null;
}

/**
 * The failure text a provider session's failed turn left in the transcript.
 * A new chat keeps the old chat's messages on the tab: those do not count.
 */
function transcriptFailure(
  { messages }: Pick<TabState, 'messages'>,
  sessionId: string,
): string | null {
  const last = messages?.[messages.length - 1];
  if (last?.role !== 'assistant' || !last.streamingState) return null;
  if (last.sessionId !== sessionId) return null;
  const root: ExecutionNode = last.streamingState;
  const node = root.children?.[root.children.length - 1];
  return node?.type === 'text' && node.content?.startsWith(FAILURE_BLOCK_PREFIX)
    ? node.content
    : null;
}

/**
 * Chats whose last turn failed because the provider's usage is finished.
 *
 * A failure reaches the renderer in three shapes: a code or text on
 * `session:turnFailed` (Claude, Codex), a text on `chat:error` or a refused
 * send, and an `Error: ...` block in the transcript (provider sessions). The
 * first two are recorded here; the third is read from the tab.
 *
 * A notice belongs to the prompt that failed. The next prompt of the chat
 * ends it, so no turn-state ordering is needed.
 */
@Injectable({ providedIn: 'root' })
export class UsageLimitNoticeStore {
  private readonly records = signal<ReadonlyMap<string, UsageLimitRecord>>(
    new Map(),
  );

  /** Record a failure of the tab's chat when it is a usage limit. */
  recordFailure(
    tab: Pick<TabState, 'id' | 'claudeSessionId' | 'messages'>,
    text: string | null | undefined,
    code?: SdkAssistantMessageError,
  ): void {
    const sessionId = tab.claudeSessionId;
    if (!sessionId || !isUsageLimitFailure(text, code)) return;
    this.records.update((current) => {
      const next = new Map(current);
      next.delete(tab.id);
      next.set(tab.id, { sessionId, promptId: lastPromptId(tab.messages) });
      const oldest = next.keys().next().value;
      if (next.size > MAX_ENTRIES && oldest !== undefined) next.delete(oldest);
      return next;
    });
  }

  /**
   * Identity of the usage-limit failure the tab's chat ended with, or null.
   * It changes with the prompt, so a later failure is a new notice.
   * The transcript is read only for a provider-session chat: a Claude or Codex
   * answer can start a block with "Error: " itself.
   */
  noticeKey(
    tab: Pick<TabState, 'id' | 'claudeSessionId' | 'messages'>,
    providerId: string | null,
  ): string | null {
    const sessionId = tab.claudeSessionId;
    if (!sessionId) return null;
    const promptId = lastPromptId(tab.messages);
    const record = this.records().get(tab.id);
    const recorded =
      record?.sessionId === sessionId && record.promptId === promptId;
    const written =
      !!providerId &&
      isProviderSessionProviderId(providerId) &&
      isUsageLimitFailure(transcriptFailure(tab, sessionId));
    return recorded || written ? `${sessionId}|${promptId ?? ''}` : null;
  }
}
