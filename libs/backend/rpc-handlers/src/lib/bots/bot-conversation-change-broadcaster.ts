import type { DependencyContainer } from 'tsyringe';
import {
  BOTS_CONVERSATION_CHANGED_EVENT,
  type BotConversation,
  type BotsConversationChangedEvent,
} from '@ptah-extension/shared';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';

/** The renderer push channel, as the webview manager exposes it. */
export interface BotConversationChangeSink {
  broadcastMessage(
    type: typeof BOTS_CONVERSATION_CHANGED_EVENT,
    payload: BotsConversationChangedEvent,
  ): Promise<unknown>;
}

/**
 * `onConversationChanged` for the bot conversation service: pushes the
 * snapshot to the host renderer as `bots:conversation-changed` through the
 * webview manager. That channel also feeds remote clients and the replay
 * recorder; both drop the push because `isDesktopOnlyMessageType` classes
 * the `bots:` namespace as desktop only. Resolution is per call, so the
 * composition stays lazy, and a host without a renderer (the benchmark
 * engine) sends nothing.
 */
export function createBotConversationChangedBroadcaster(
  container: DependencyContainer,
): (conversation: BotConversation) => void {
  return (conversation) => {
    if (!container.isRegistered(TOKENS.WEBVIEW_MANAGER, true)) return;
    const logger = container.isRegistered(TOKENS.LOGGER, true)
      ? container.resolve<Pick<Logger, 'warn'>>(TOKENS.LOGGER)
      : undefined;
    try {
      const sink = container.resolve<BotConversationChangeSink>(
        TOKENS.WEBVIEW_MANAGER,
      );
      void sink
        .broadcastMessage(BOTS_CONVERSATION_CHANGED_EVENT, { conversation })
        .catch((error: unknown) => {
          // degradation-audit: reported - a lost push is repaired by the next change or a bots:status read
          logger?.warn('Bot conversation push was not delivered', {
            error: error instanceof Error ? error.name : 'UnknownError',
          });
        });
    } catch (error: unknown) {
      // degradation-audit: reported - the conversation state is stored; only the push failed
      logger?.warn('Bot conversation push could not start', {
        error: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  };
}
