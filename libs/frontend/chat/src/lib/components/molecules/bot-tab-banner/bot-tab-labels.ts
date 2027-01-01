import type { BotUnavailableReason } from '@ptah-extension/chat-state';
import type { TabState } from '@ptah-extension/chat-types';
import type {
  BotConversation,
  BotResolvedConfig,
  RpcUserErrorCode,
} from '@ptah-extension/shared';

/**
 * The name a bot tab shows, or null on an ordinary tab. The snapshot follows a
 * rename; the binding keeps the name at open.
 */
export function botDisplayName(
  tab: Pick<TabState, 'bot'> | null | undefined,
  snapshot: BotConversation | null,
): string | null {
  return tab?.bot ? (snapshot?.botName ?? tab.bot.botName) : null;
}

/** Why the composer's model, effort and approval pickers are read-only. */
export const BOT_MANAGED_SETTING_REASON = 'Set in the bot editor';

/*
 * Why a session control is off in a bot tab. The host refuses each of these
 * calls for a session that a bot owns (`BOT_SESSION_OWNED`).
 */
export const BOT_RENAME_REASON = 'A bot chat has the name of its bot.';
export const BOT_PEER_SEND_REASON =
  'A bot chat cannot send messages to other sessions.';
/** Follows "Hand off unavailable — ", so it starts in lower case. */
export const BOT_HANDOFF_REASON = 'bot chats stay in Ptah';

type BotApprovalMode = BotResolvedConfig['policy']['mode'];

const APPROVAL_LABELS: Record<BotApprovalMode, string> = {
  ask: 'Ask',
  auto: 'Allow automatically',
  deny: 'Deny',
};

export function botApprovalLabel(mode: BotApprovalMode): string {
  return APPROVAL_LABELS[mode];
}

const UNAVAILABLE_LABELS: Record<BotUnavailableReason, string> = {
  disabled: 'Disabled',
  archived: 'Archived',
  deleted: 'Deleted',
};

const UNAVAILABLE_TEXTS: Record<BotUnavailableReason, string> = {
  disabled: 'This bot is disabled. Enable it on the Bots page.',
  archived: 'This bot is archived. Restore it on the Bots page.',
  deleted: 'This bot was deleted. It takes no more messages.',
};

/** Why the composer of a bot tab is read-only. */
export function botUnavailableText(reason: BotUnavailableReason): string {
  return UNAVAILABLE_TEXTS[reason];
}

/** Why "New session" is disabled. */
export function botRolloverBlockedText(
  reason: 'pending' | 'no-session' | BotUnavailableReason,
): string {
  if (reason === 'pending') return 'A new session is already being started.';
  if (reason === 'no-session') return 'Send a message first';
  return UNAVAILABLE_TEXTS[reason];
}

/** The state a bot tab shows; null while nothing is known. */
export function botStateLabel(
  snapshot: BotConversation | null,
  rollingOver: boolean,
  unavailable: BotUnavailableReason | null,
): string | null {
  if (unavailable) return UNAVAILABLE_LABELS[unavailable];
  if (rollingOver || snapshot?.phase === 'rolling-over') return 'Rolling over';
  if (!snapshot) return null;
  const waiting = snapshot.queued.length;
  if (snapshot.phase === 'working') {
    return waiting > 0 ? `Working, ${waiting} queued` : 'Working';
  }
  return waiting > 0 ? `${waiting} queued` : 'Idle';
}

const ROLLOVER_ERRORS: Partial<Record<RpcUserErrorCode, string>> = {
  BOT_ARCHIVED: 'This bot is archived. Restore it first.',
  BOT_DISABLED: 'This bot is disabled. Enable it first.',
  BOT_NOT_FOUND: 'This bot no longer exists.',
  BOT_ACTIVE_WORK: 'The bot is still working. Wait for it to finish.',
  TURN_IN_FLIGHT: 'The bot is still working. Wait for it to finish.',
  BOT_ROLLOVER_IN_PROGRESS: 'A new session is already being started.',
};

export function botRolloverErrorMessage(code?: RpcUserErrorCode): string {
  return (
    (code && ROLLOVER_ERRORS[code]) ??
    'Could not start a new session. Try again.'
  );
}
