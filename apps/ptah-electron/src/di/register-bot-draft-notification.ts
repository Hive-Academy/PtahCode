import type { DependencyContainer } from 'tsyringe';
import { BOT_DRAFT_TOKENS } from '@ptah-extension/bots';
import { BOT_DRAFT_CHANGED_MESSAGE } from '@ptah-extension/shared';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import type { ElectronWebviewManagerAdapter } from '../ipc/webview-manager-adapter';

/**
 * Pushes `bots:draft-changed` to the renderer when a draft changes. The
 * payload carries the draft id only. The renderer then asks the host for the
 * draft with `bots:draft-get`, which only a desktop window may call.
 *
 * The renderer is resolved at send time, because this registration comes
 * before the window exists. A failed push never fails the draft change: the
 * service logs it and the card still loads the draft when it is shown.
 */
export function registerBotDraftNotification(
  container: DependencyContainer,
): void {
  container.register(BOT_DRAFT_TOKENS.CHANGE_NOTIFIER, {
    useFactory: (c) => (draftId: string) => {
      if (!c.isRegistered(TOKENS.WEBVIEW_MANAGER)) return;
      const host = c.resolve<ElectronWebviewManagerAdapter>(
        TOKENS.WEBVIEW_MANAGER,
      );
      const logger = c.isRegistered(TOKENS.LOGGER, true)
        ? c.resolve<Logger>(TOKENS.LOGGER)
        : undefined;
      for (const viewType of host.getActiveWebviews()) {
        host
          .sendMessage(viewType, BOT_DRAFT_CHANGED_MESSAGE, { draftId })
          .catch((error: unknown) => {
            logger?.warn('[BotDrafts] Could not push a draft change', {
              error: error instanceof Error ? error.name : 'UnknownError',
            });
          });
      }
    },
  });
}
