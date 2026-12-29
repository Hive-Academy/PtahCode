/**
 * Durable `botId` marker in `SessionMetadataStore` (Bots phase 2b, B3b).
 *
 * Verifies round-trip persistence across store restarts, preservation across
 * updates/touches/renames/saves, immutability against conflicting botId writes,
 * malformed marker handling, and zero impact on ordinary sessions.
 */
import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  createMockSessionRecordRepository,
  createMockStateStorage,
} from '@ptah-extension/platform-core/testing';
import { createMockLogger } from '@ptah-extension/shared/testing';
import {
  SessionMetadataStore,
  flushSessionMetadataStores,
  sessionBotId,
  type SessionMetadata,
} from './session-metadata-store';

const WORKSPACE = '/workspace/bot-project';
const SESSION_ID = '11111111-2222-4333-8444-555555555555';
const BOT_ID = 'bot-reviewer-1';

describe('SessionMetadataStore durable botId marker', () => {
  const logger = createMockLogger() as unknown as Logger;
  let storage: ReturnType<typeof createMockStateStorage>;
  let store: SessionMetadataStore;

  beforeEach(() => {
    storage = createMockStateStorage();
    store = new SessionMetadataStore(storage, logger);
  });

  afterEach(async () => {
    await flushSessionMetadataStores();
  });

  it('omits botId completely on ordinary sessions', async () => {
    const plain = await store.create('ordinary-1', WORKSPACE, 'Ordinary Chat');
    const read = await store.get('ordinary-1');
    expect(read).toEqual(plain);
    expect(read).not.toHaveProperty('botId');
    expect(sessionBotId(read)).toBeUndefined();
  });

  it('persists botId on create and round-trips across store restart', async () => {
    const created = await store.create(
      SESSION_ID,
      WORKSPACE,
      'Bot Conversation',
      'created',
      undefined,
      'anthropic',
      undefined,
      undefined,
      undefined,
      undefined,
      BOT_ID,
    );
    expect(created.botId).toBe(BOT_ID);
    await store.flush();

    const restarted = new SessionMetadataStore(storage, logger);
    const read = await restarted.get(SESSION_ID);
    expect(read?.botId).toBe(BOT_ID);
    expect(sessionBotId(read)).toBe(BOT_ID);
    expect((await restarted.getAll()).map((m) => m.sessionId)).toContain(
      SESSION_ID,
    );
    expect((await restarted.getForWorkspace(WORKSPACE))[0]?.botId).toBe(BOT_ID);
  });

  it('round-trips botId through a session record repository across restarts', async () => {
    const records = createMockSessionRecordRepository();
    const first = new SessionMetadataStore(storage, logger, records);
    await first.create(
      SESSION_ID,
      WORKSPACE,
      'Bot Repo',
      'created',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      BOT_ID,
    );
    await first.flush();

    const restarted = new SessionMetadataStore(storage, logger, records);
    const read = await restarted.get(SESSION_ID);
    expect(sessionBotId(read)).toBe(BOT_ID);
  });

  it('preserves botId across touch, rename, updateProvider, saveResumeState, and saves omitting botId', async () => {
    await store.create(
      SESSION_ID,
      WORKSPACE,
      'Bot Session',
      'created',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      BOT_ID,
    );

    await store.touch(SESSION_ID);
    await store.rename(SESSION_ID, 'Bot Renamed');
    await store.updateProvider(SESSION_ID, 'openrouter');
    await store.saveResumeState(SESSION_ID, {
      resumableSdkSubagents: [],
    });

    const current = (await store.get(SESSION_ID)) as SessionMetadata;
    await store.save({ ...current, botId: undefined, name: 'Bot Saved' });

    const after = await store.get(SESSION_ID);
    expect(after?.name).toBe('Bot Saved');
    expect(after?.providerId).toBe('openrouter');
    expect(sessionBotId(after)).toBe(BOT_ID);
  });

  it('preserves botId when create() is called again without botId and rejects changing botId', async () => {
    await store.create(
      SESSION_ID,
      WORKSPACE,
      'Bot Session',
      'created',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      BOT_ID,
    );

    await store.create(SESSION_ID, WORKSPACE, 'Bot Session');
    expect(sessionBotId(await store.get(SESSION_ID))).toBe(BOT_ID);

    await expect(
      store.create(
        SESSION_ID,
        WORKSPACE,
        'Bot Session',
        'created',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        'bot-other-2',
      ),
    ).rejects.toThrow('Cannot change botId on an existing session');

    const current = (await store.get(SESSION_ID)) as SessionMetadata;
    await expect(
      store.save({ ...current, botId: 'bot-other-2' }),
    ).rejects.toThrow('Cannot change botId on an existing session');

    expect(sessionBotId(await store.get(SESSION_ID))).toBe(BOT_ID);
  });

  it('drops blank or malformed botId values without breaking ordinary records', async () => {
    await store.create(
      'blank-bot',
      WORKSPACE,
      'Blank',
      'created',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      '   ',
    );
    expect(await store.get('blank-bot')).not.toHaveProperty('botId');

    const damaged = await store.create('damaged-bot', WORKSPACE, 'Damaged');
    await store.save({ ...damaged, botId: 123 as unknown as string });
    const read = await store.get('damaged-bot');
    expect(read?.name).toBe('Damaged');
    expect(read).not.toHaveProperty('botId');
    expect(sessionBotId(read)).toBeUndefined();
  });

  it('adds only the botId key compared to a plain record', async () => {
    const plain = (await store.create(
      'plain-1',
      WORKSPACE,
      'Plain',
    )) as unknown as Record<string, unknown>;
    const bot = (await store.create(
      SESSION_ID,
      WORKSPACE,
      'Bot',
      'created',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      BOT_ID,
    )) as unknown as Record<string, unknown>;
    expect(Object.keys(bot).sort()).toEqual(
      [...Object.keys(plain), 'botId'].sort(),
    );
  });
});
