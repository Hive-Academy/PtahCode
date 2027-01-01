import 'reflect-metadata';
import { createMockStateStorage } from '@ptah-extension/platform-core/testing';
import { SessionId } from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import { CodexSessionUsageOwner } from './codex-app-server/codex-session-usage-owner';
import {
  SessionMetadataStore,
  flushSessionMetadataStores,
} from './session-metadata-store';

const SESSION_ID = SessionId.from('99999999-9999-4999-8999-999999999999');
const win = process.platform === 'win32';

describe('SessionMetadataStore Codex activity', () => {
  afterEach(() => flushSessionMetadataStores());

  it.each<[string, (store: SessionMetadataStore) => Promise<void>]>([
    [
      'a completed turn',
      (store) => store.incrementCodexMessageCount(SESSION_ID),
    ],
    [
      'the usage of a turn that ended in any way',
      (store) =>
        store.updateCodexUsageCheckpoint(
          SESSION_ID,
          CodexSessionUsageOwner.restore(
            SESSION_ID,
            SESSION_ID,
            undefined,
          ).serialize(),
        ),
    ],
    [
      'the time of a turn that ended without usage',
      (store) => store.updateCodexTurnDuration(SESSION_ID, turnDuration()),
    ],
  ])('records %s as activity of the chat', async (_label, write) => {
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
      await write(store);
    } finally {
      now.mockRestore();
    }
    expect((await store.get(SESSION_ID))?.lastActiveAt).toBe(later);
  });
});

function turnDuration() {
  const owner = CodexSessionUsageOwner.restore(
    SESSION_ID,
    SESSION_ID,
    undefined,
  );
  owner.recordTurnDuration('turn-1', 5_000);
  return owner.serializeDuration();
}
