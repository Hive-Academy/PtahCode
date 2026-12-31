import type { DependencyContainer } from 'tsyringe';
import {
  BOTS_BOT_CHANGED_EVENT,
  type BotsBotChangedEvent,
} from '@ptah-extension/shared';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';

/** The renderer push channel, as the webview manager exposes it. */
export interface BotChangeSink {
  broadcastMessage(
    type: typeof BOTS_BOT_CHANGED_EVENT,
    payload: BotsBotChangedEvent,
  ): Promise<unknown>;
}

/**
 * `onBotChanged` for the bots RPC handlers: pushes the new state of a bot
 * record to the host renderer as `bots:bot-changed`. Same channel, lazy
 * resolution and desktop-only class as `createBotConversationChangedBroadcaster`.
 */
export function createBotChangedBroadcaster(
  container: DependencyContainer,
): (event: BotsBotChangedEvent) => void {
  return (event) => {
    if (!container.isRegistered(TOKENS.WEBVIEW_MANAGER, true)) return;
    const logger = container.isRegistered(TOKENS.LOGGER, true)
      ? container.resolve<Pick<Logger, 'warn'>>(TOKENS.LOGGER)
      : undefined;
    try {
      const sink = container.resolve<BotChangeSink>(TOKENS.WEBVIEW_MANAGER);
      void sink
        .broadcastMessage(BOTS_BOT_CHANGED_EVENT, event)
        .catch((error: unknown) => {
          // degradation-audit: reported - a lost push is repaired by the next change or a bots:status read
          logger?.warn('Bot change push was not delivered', {
            error: error instanceof Error ? error.name : 'UnknownError',
          });
        });
    } catch (error: unknown) {
      // degradation-audit: reported - the bot record is stored; only the push failed
      logger?.warn('Bot change push could not start', {
        error: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  };
}
