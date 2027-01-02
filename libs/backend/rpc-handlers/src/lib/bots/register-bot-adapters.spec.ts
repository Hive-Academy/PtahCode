import 'reflect-metadata';
import { container as root } from 'tsyringe';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import { BOTS_TOKENS } from '@ptah-extension/bots';
import { PERSISTENCE_TOKENS } from '@ptah-extension/persistence-sqlite';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { TOKENS } from '@ptah-extension/vscode-core';
import { BotDelegationCallerAdapter } from './bot-delegation-caller.adapter';
import { ChatSessionCallerCapProvider } from './chat-session-caller-cap.provider';
import { registerBotAdapters } from './register-bot-adapters';

// Its parser loads an ES module that Jest cannot require.
jest.mock('@ptah-extension/workspace-intelligence', () => ({
  Framework: {},
  ProjectType: {},
  MonorepoType: {},
  FileType: {},
}));

describe('registerBotAdapters — callers of a delegated run', () => {
  function setup() {
    const container = root.createChildContainer();
    const onRecordRemoved = jest.fn(() => () => undefined);
    const onRealSessionIdRebound = jest.fn(() => () => undefined);
    const createLifecycle = jest.fn(() => ({
      onRecordRemoved,
      onRealSessionIdRebound,
    }));
    container.register(TOKENS.LOGGER, { useValue: createMockLogger() });
    container.register(SDK_TOKENS.SDK_SESSION_TURN_STATE_REGISTRY, {
      useValue: { onGeneratingChange: jest.fn() },
    });
    container.register(SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER, {
      useFactory: createLifecycle,
    });
    container.register(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY, {
      useValue: {},
    });
    registerBotAdapters(container);
    return { container, createLifecycle, onRecordRemoved };
  }

  it('builds the cap provider without the lifecycle manager, which depends on it', () => {
    const { container, createLifecycle } = setup();
    expect(container.resolve(SDK_TOKENS.CALLER_CAP_PROVIDER)).toBeInstanceOf(
      ChatSessionCallerCapProvider,
    );
    expect(createLifecycle).not.toHaveBeenCalled();
  });

  it('watches the end of callers once the caller port exists', () => {
    const { container, onRecordRemoved } = setup();
    const port = container.resolve(BOTS_TOKENS.DELEGATION_CALLER);
    expect(port).toBeInstanceOf(BotDelegationCallerAdapter);
    expect(container.resolve(BOTS_TOKENS.DELEGATION_CALLER)).toBe(port);
    expect(onRecordRemoved).toHaveBeenCalledTimes(1);
  });
});
