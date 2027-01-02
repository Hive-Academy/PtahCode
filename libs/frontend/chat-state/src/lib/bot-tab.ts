import type { BotTabBinding, TabState } from '@ptah-extension/chat-types';
import { SessionId } from '@ptah-extension/shared';
import { TabId } from './identity/ids';

export interface OpenBotTabRequest {
  /** The active link's tab id, minted by the host. */
  readonly tabId: string;
  /** Null until the link has run its first turn. */
  readonly sessionId: string | null;
  readonly bot: BotTabBinding;
  readonly title: string;
}

export interface OpenBotTabResult {
  /**
   * The tab that shows the bot. Differs from the requested id when a tab for
   * the same bot and workspace was already open.
   */
  readonly tabId: string;
  readonly status: 'created' | 'exists';
}

export interface RebindBotTabRequest {
  readonly conversationId: string;
  readonly newTabId: string;
  readonly newSessionId: string | null;
}

/** An empty, idle bot tab. Throws when the host sent an id that is not a UUID. */
export function buildBotTab(
  request: OpenBotTabRequest,
  order: number,
): TabState {
  const { botId, botName, workspaceRoot, conversationId } = request.bot;
  return {
    id: TabId.from(request.tabId),
    claudeSessionId:
      request.sessionId === null ? null : SessionId.from(request.sessionId),
    name: request.title,
    title: request.title,
    // The bot names the tab; auto-titling must not overwrite that.
    titleOrigin: 'user',
    order,
    status: 'loaded',
    isDirty: false,
    lastActivityAt: Date.now(),
    messages: [],
    streamingState: null,
    bot: { botId, botName, workspaceRoot, conversationId },
  };
}
