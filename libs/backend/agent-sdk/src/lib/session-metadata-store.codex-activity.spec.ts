import 'reflect-metadata';
import { createMockStateStorage } from '@ptah-extension/platform-core/testing';
import { SessionId } from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  SessionMetadataStore,
  flushSessionMetadataStores,
} from './session-metadata-store';

const SESSION_ID = SessionId.from('99999999-9999-4999-8999-999999999999');
const win = process.platform === 'win32';

describe('SessionMetadataStore Codex activity', () => {
  afterEach(() => flushSessionMetadataStores());

  it('records a completed native turn as activity of the chat', async () => {
    const store = new SessionMetadataStore(
      createMockStateStorage(),
      createMockLogger() as unknown as Logger,
    );
    await store.updateCodexExecution(SESSION_ID, () => ({
      version: 1,
      runtime: 'codex-app-server',
      sessionId: SESSION_ID,
      providerId: 'openai-codex',
      workspaceId: win ? 'D:/workspace' : '/workspace',
      codex: { normalizedHome: win ? 'd:\\home' : '/home' },
    }));
    const started = (await store.get(SESSION_ID))?.lastActiveAt ?? 0;
    expect(started).toBeGreaterThan(0);

    const later = started + 90 * 60_000;
    const now = jest.spyOn(Date, 'now').mockReturnValue(later);
    try {
      await store.incrementCodexMessageCount(SESSION_ID);
    } finally {
      now.mockRestore();
    }
    expect((await store.get(SESSION_ID))?.lastActiveAt).toBe(later);
  });
});
