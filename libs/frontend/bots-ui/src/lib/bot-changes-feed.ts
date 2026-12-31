import { Injectable } from '@angular/core';
import type { MessageHandler } from '@ptah-extension/core';
import {
  BOTS_BOT_CHANGED_EVENT,
  BotsBotChangedEventSchema,
  type BotsBotChangedEvent,
} from '@ptah-extension/shared';

export type BotChangeListener = (event: BotsBotChangedEvent) => void;

/**
 * Receives the `bots:bot-changed` push, validates it and relays it to its
 * listeners in delivery order. A malformed push is dropped.
 *
 * Register it in `MESSAGE_HANDLERS` with `useExisting`, so that the router and
 * the conversation store of the lazy Bots page share the root instance.
 */
@Injectable({ providedIn: 'root' })
export class BotChangesFeed implements MessageHandler {
  public readonly handledMessageTypes = [BOTS_BOT_CHANGED_EVENT] as const;

  private readonly listeners = new Set<BotChangeListener>();

  /** Receive every valid push. Returns the unsubscribe. */
  public onChange(listener: BotChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public handleMessage(message: { type: string; payload?: unknown }): void {
    if (message.type !== BOTS_BOT_CHANGED_EVENT) return;
    const parsed = BotsBotChangedEventSchema.safeParse(message.payload);
    if (!parsed.success) return;
    for (const listener of [...this.listeners]) listener(parsed.data);
  }
}
