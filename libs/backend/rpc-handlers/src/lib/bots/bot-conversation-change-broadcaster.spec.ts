import 'reflect-metadata';
import { container as rootContainer } from 'tsyringe';
import {
  BOTS_CONVERSATION_CHANGED_EVENT,
  isDesktopOnlyMessageType,
  type BotConversation,
} from '@ptah-extension/shared';
import { TOKENS } from '@ptah-extension/vscode-core';
import { createBotConversationChangedBroadcaster } from './bot-conversation-change-broadcaster';

const SNAPSHOT = { id: 'conv-1' } as unknown as BotConversation;

describe('createBotConversationChangedBroadcaster', () => {
  it('pushes a type that remote pushes and replay filter out', () => {
    const container = rootContainer.createChildContainer();
    const sink = { broadcastMessage: jest.fn(async () => undefined) };
    container.registerInstance(TOKENS.WEBVIEW_MANAGER, sink);

    createBotConversationChangedBroadcaster(container)(SNAPSHOT);

    expect(sink.broadcastMessage).toHaveBeenCalledWith(
      BOTS_CONVERSATION_CHANGED_EVENT,
      { conversation: SNAPSHOT },
    );
    const [[type]] = sink.broadcastMessage.mock.calls as unknown as [
      [string, unknown],
    ];
    expect(isDesktopOnlyMessageType(type)).toBe(true);
  });

  it('sends nothing on a host without a renderer', () => {
    const container = rootContainer.createChildContainer();
    expect(() =>
      createBotConversationChangedBroadcaster(container)(SNAPSHOT),
    ).not.toThrow();
  });
});
