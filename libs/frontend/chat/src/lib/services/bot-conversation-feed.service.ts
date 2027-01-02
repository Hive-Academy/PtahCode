import { Injectable, inject } from '@angular/core';
import type { MessageHandler } from '@ptah-extension/core';
import {
  BOTS_BOT_CHANGED_EVENT,
  BOTS_CONVERSATION_CHANGED_EVENT,
  BotsBotChangedEventSchema,
  BotsConversationChangedEventSchema,
} from '@ptah-extension/shared';
import { BotTabSyncService } from './bot-tab-sync.service';

/**
 * Receives the bot pushes for the bot tabs of the chat and validates them. A
 * malformed push is dropped. Register it in `MESSAGE_HANDLERS` with
 * `useExisting`.
 */
@Injectable({ providedIn: 'root' })
export class BotConversationFeed implements MessageHandler {
  readonly handledMessageTypes = [
    BOTS_CONVERSATION_CHANGED_EVENT,
    BOTS_BOT_CHANGED_EVENT,
  ] as const;

  private readonly sync = inject(BotTabSyncService);

  handleMessage(message: { type: string; payload?: unknown }): void {
    if (message.type === BOTS_CONVERSATION_CHANGED_EVENT) {
      const parsed = BotsConversationChangedEventSchema.safeParse(
        message.payload,
      );
      if (parsed.success) this.sync.apply(parsed.data.conversation);
    } else if (message.type === BOTS_BOT_CHANGED_EVENT) {
      const parsed = BotsBotChangedEventSchema.safeParse(message.payload);
      if (parsed.success) this.sync.applyBotChange(parsed.data);
    }
  }
}
