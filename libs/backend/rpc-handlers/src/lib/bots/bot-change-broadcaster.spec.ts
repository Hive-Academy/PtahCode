import 'reflect-metadata';
import { container as rootContainer } from 'tsyringe';
import {
  BOTS_BOT_CHANGED_EVENT,
  type BotsBotChangedEvent,
} from '@ptah-extension/shared';
import { TOKENS } from '@ptah-extension/vscode-core';
import { createBotChangedBroadcaster } from './bot-change-broadcaster';

const EVENT: BotsBotChangedEvent = {
  botId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  state: 'disabled',
};

function setup(broadcastMessage: jest.Mock) {
  const container = rootContainer.createChildContainer();
  const logger = { warn: jest.fn() };
  container.registerInstance(TOKENS.WEBVIEW_MANAGER, { broadcastMessage });
  container.registerInstance(TOKENS.LOGGER, logger);
  return { container, logger };
}

describe('createBotChangedBroadcaster', () => {
  it('pushes the bot state to the renderer', () => {
    const broadcastMessage = jest.fn(async () => undefined);
    const { container, logger } = setup(broadcastMessage);

    createBotChangedBroadcaster(container)(EVENT);

    expect(broadcastMessage).toHaveBeenCalledWith(
      BOTS_BOT_CHANGED_EVENT,
      EVENT,
    );
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('warns when the push is rejected or cannot start', async () => {
    const rejected = setup(jest.fn(async () => Promise.reject(new Error('x'))));
    createBotChangedBroadcaster(rejected.container)(EVENT);
    await new Promise((resolve) => setImmediate(resolve));
    expect(rejected.logger.warn).toHaveBeenCalledTimes(1);

    const thrown = setup(
      jest.fn(() => {
        throw new Error('x');
      }),
    );
    expect(() =>
      createBotChangedBroadcaster(thrown.container)(EVENT),
    ).not.toThrow();
    expect(thrown.logger.warn).toHaveBeenCalledTimes(1);
  });

  it('sends nothing on a host without a renderer', () => {
    const container = rootContainer.createChildContainer();
    expect(() => createBotChangedBroadcaster(container)(EVENT)).not.toThrow();
  });
});
