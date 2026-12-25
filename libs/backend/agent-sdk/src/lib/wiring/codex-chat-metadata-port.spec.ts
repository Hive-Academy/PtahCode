import 'reflect-metadata';
import { SessionId } from '@ptah-extension/shared';
import { Logger } from '@ptah-extension/vscode-core';
import { createMockStateStorage } from '@ptah-extension/platform-core/testing';
import { createMockLogger } from '@ptah-extension/shared/testing';
import {
  SessionMetadataStore,
  flushSessionMetadataStores,
  sessionQuestionCards,
} from '../session-metadata-store';
import { createCodexChatMetadataPort } from './codex-chat-metadata-port';
const workspace = process.platform === 'win32' ? 'D:/workspace' : '/workspace';
const home = process.platform === 'win32' ? 'd:\\home' : '/home';
describe('native metadata port', () => {
  it('maps native identity through the sole metadata writer and rejects mismatched IDs', async () => {
    const updateCodexExecution = jest
      .fn<
        ReturnType<SessionMetadataStore['updateCodexExecution']>,
        Parameters<SessionMetadataStore['updateCodexExecution']>
      >()
      .mockResolvedValue(undefined);
    const incrementCodexMessageCount = jest.fn(async () => undefined);
    const port = createCodexChatMetadataPort({ updateCodexExecution, incrementCodexMessageCount });
    const sessionId = SessionId.from('33333333-3333-4333-8333-333333333333');
    const identity = {
      threadId: sessionId,
      contextId: 'context',
      processGeneration: 1,
      normalizedHome: home,
      workspaceId: workspace,
      providerId: 'openai-codex',
      profileFingerprint: 'profile',
    };
    await port.save(sessionId, identity, '  Native chat  ');
    expect(updateCodexExecution).toHaveBeenCalledTimes(1);
    await port.completedTurn?.(sessionId);
    expect(incrementCodexMessageCount).toHaveBeenCalledTimes(1);
    expect(incrementCodexMessageCount).toHaveBeenCalledWith(sessionId);
    expect(updateCodexExecution.mock.calls[0][2]).toBeUndefined();
    expect(updateCodexExecution.mock.calls[0][3]).toBe('  Native chat  ');
    expect(updateCodexExecution.mock.calls[0][1](undefined)).toEqual({
      version: 1,
      sessionId,
      runtime: 'codex-app-server',
      providerId: 'openai-codex',
      workspaceId: workspace,
      codex: { normalizedHome: home },
    });
    await expect(
      port.save(sessionId, { ...identity, threadId: 'other' }),
    ).rejects.toThrow('Codex session/thread identity mismatch');
    expect(updateCodexExecution).toHaveBeenCalledTimes(1);
  });

  it('sends a duration-only write to the store and reads the stored time', async () => {
    const sessionId = SessionId.from('44444444-4444-4444-8444-444444444444');
    const duration = { completedMs: 3_000, turnId: 'turn-2', turnMs: 500 };
    const usageStore = {
      get: jest.fn(async () => ({ codexTurnDuration: duration, codexMessageCount: 2 })),
      updateCodexUsageCheckpoint: jest.fn(async () => undefined),
      updateCodexTurnDuration: jest.fn(async () => undefined),
    } as unknown as Parameters<typeof createCodexChatMetadataPort>[1];
    const port = createCodexChatMetadataPort(
      { updateCodexExecution: jest.fn(), incrementCodexMessageCount: jest.fn() },
      usageStore,
    );
    await port.persistDuration?.(sessionId, duration);
    expect(usageStore?.updateCodexTurnDuration).toHaveBeenCalledWith(sessionId, duration);
    expect(usageStore?.updateCodexUsageCheckpoint).not.toHaveBeenCalled();
    await expect(port.readUsage?.(sessionId)).resolves.toMatchObject({ duration });
  });

  it('forwards the session billing attribution with each usage write (issue #1583)', async () => {
    const sessionId = SessionId.from('55555555-5555-4555-8555-555555555555');
    const usageStore = {
      get: jest.fn(),
      updateCodexUsageCheckpoint: jest.fn(async () => undefined),
      updateCodexTurnDuration: jest.fn(),
    } as unknown as Parameters<typeof createCodexChatMetadataPort>[1];
    const port = createCodexChatMetadataPort(
      { updateCodexExecution: jest.fn(), incrementCodexMessageCount: jest.fn() },
      usageStore,
    );
    const checkpoint = {} as Parameters<NonNullable<typeof port.persistUsage>>[1];
    const attribution = { billingMode: 'api-key' as const, ownerKey: 'openai-codex#unknown:0123456789abcdef' };
    await port.persistUsage?.(sessionId, checkpoint, undefined, attribution);
    expect(usageStore?.updateCodexUsageCheckpoint).toHaveBeenCalledWith(
      sessionId, checkpoint, undefined, attribution,
    );
  });

  it('stores the page mode in the single identity write, with no second read or save', async () => {
    const sessionId = SessionId.from('88888888-8888-4888-8888-888888888888');
    const updateCodexExecution = jest
      .fn<
        ReturnType<SessionMetadataStore['updateCodexExecution']>,
        Parameters<SessionMetadataStore['updateCodexExecution']>
      >()
      .mockResolvedValue(undefined);
    const usageStore = {
      get: jest.fn(),
      save: jest.fn(),
      updateCodexUsageCheckpoint: jest.fn(),
      updateCodexTurnDuration: jest.fn(),
    } as unknown as Parameters<typeof createCodexChatMetadataPort>[1];
    const port = createCodexChatMetadataPort(
      { updateCodexExecution, incrementCodexMessageCount: jest.fn() },
      usageStore,
    );

    await port.save(
      sessionId,
      {
        threadId: sessionId,
        contextId: 'context',
        processGeneration: 1,
        normalizedHome: home,
        workspaceId: workspace,
        providerId: 'openai-codex',
        profileFingerprint: 'profile',
      },
      'Wizard',
      'page',
    );

    expect(updateCodexExecution).toHaveBeenCalledTimes(1);
    expect(updateCodexExecution.mock.calls[0][4]).toBe('page');
    expect(usageStore?.get).not.toHaveBeenCalled();
    expect(
      (usageStore as unknown as { save: jest.Mock }).save,
    ).not.toHaveBeenCalled();
  });

  it('keeps a concurrent metadata update when it stores the page mode', async () => {
    const storage = createMockStateStorage();
    const store = new SessionMetadataStore(
      storage,
      createMockLogger() as unknown as Logger,
    );
    const port = createCodexChatMetadataPort(store, store);
    const sessionId = SessionId.from('99999999-9999-4999-8999-999999999999');
    const identity = {
      threadId: sessionId,
      contextId: 'context',
      processGeneration: 1,
      normalizedHome: home,
      workspaceId: workspace,
      providerId: 'openai-codex',
      profileFingerprint: 'profile',
    };
    try {
      await port.save(sessionId, identity, 'First');
      await Promise.all([
        port.save(sessionId, identity, 'First', 'page'),
        store.incrementCodexMessageCount(sessionId),
        store.incrementCodexMessageCount(sessionId),
      ]);
      const row = await store.get(sessionId);
      expect(sessionQuestionCards(row)).toBe('page');
      // Each completed turn adds two messages; neither increment may be lost.
      expect(row?.codexMessageCount).toBe(4);
    } finally {
      await flushSessionMetadataStores();
    }
  });

  it('persists questionCards: "page" on the Codex metadata record and reads it back', async () => {
    const storage = createMockStateStorage();
    const logger = createMockLogger() as unknown as Logger;
    const store = new SessionMetadataStore(storage, logger);
    const port = createCodexChatMetadataPort(store, store);
    const sessionId = SessionId.from('66666666-6666-4666-8666-666666666666');
    const identity = {
      threadId: sessionId,
      contextId: 'context',
      processGeneration: 1,
      normalizedHome: home,
      workspaceId: workspace,
      providerId: 'openai-codex',
      profileFingerprint: 'profile',
    };
    try {
      await port.save(sessionId, identity, 'Wizard', 'page');
      expect(sessionQuestionCards(await store.get(sessionId))).toBe('page');
      await expect(port.readQuestionCards?.(sessionId)).resolves.toBe('page');

      const ordinaryId = SessionId.from('77777777-7777-4777-8777-777777777777');
      await port.save(ordinaryId, { ...identity, threadId: ordinaryId }, 'Normal');
      expect(sessionQuestionCards(await store.get(ordinaryId))).toBeUndefined();
      await expect(port.readQuestionCards?.(ordinaryId)).resolves.toBeUndefined();
    } finally {
      await flushSessionMetadataStores();
    }
  });
});
