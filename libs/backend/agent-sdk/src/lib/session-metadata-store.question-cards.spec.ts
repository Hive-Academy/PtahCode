/**
 * The project-page question mode in the session metadata: an optional field
 * written only for `page` sessions, read back after a restart, and harmless to
 * older records and older readers.
 */
import 'reflect-metadata';
import {
  SessionMetadataStore,
  sessionQuestionCards,
  flushSessionMetadataStores,
  type SessionMetadata,
} from './session-metadata-store';
import type { SessionChildLimit } from './permission/child-limit-record';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  createMockSessionRecordRepository,
  createMockStateStorage,
} from '@ptah-extension/platform-core/testing';
import { createMockLogger } from '@ptah-extension/shared/testing';

const WORKSPACE = '/workspace/project';
const ID = 'sess-wizard';

/** The fields every reader of the record needs, with or without the new one. */
const REQUIRED = ['sessionId', 'name', 'workspaceId', 'createdAt', 'lastActiveAt'];

describe('SessionMetadataStore question cards', () => {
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

  it('keeps a record that has no field readable and unchanged', async () => {
    const created = await store.create('old', WORKSPACE, 'Old chat');
    const read = await store.get('old');
    expect(read).toEqual(created);
    expect(read).not.toHaveProperty('questionCards');
    expect(sessionQuestionCards(read)).toBeUndefined();
  });

  it('stores page mode on a record, and a new store instance reads it (restart)', async () => {
    await store.create(ID, WORKSPACE, 'Wizard', 'created', undefined, undefined, undefined, undefined, undefined, 'page');
    await store.flush();

    const restarted = new SessionMetadataStore(storage, logger);
    const read = await restarted.get(ID);
    expect(sessionQuestionCards(read)).toBe('page');
    expect((await restarted.getAll()).map((m) => m.sessionId)).toContain(ID);
    expect((await restarted.getForWorkspace(WORKSPACE))[0].name).toBe('Wizard');
  });

  it('reads it back from a session record repository too', async () => {
    const records = createMockSessionRecordRepository();
    const first = new SessionMetadataStore(storage, logger, records);
    await first.create(ID, WORKSPACE, 'Wizard', 'created', undefined, undefined, undefined, undefined, undefined, 'page');

    const restarted = new SessionMetadataStore(storage, logger, records);
    expect(sessionQuestionCards(await restarted.get(ID))).toBe('page');
  });

  it('is written only when asked: a normal chat never gets the field', async () => {
    await store.create('normal', WORKSPACE, 'Normal');
    await store.touch('normal');
    await store.rename('normal', 'Renamed');
    expect(await store.get('normal')).not.toHaveProperty('questionCards');
  });

  it('marks an existing record when it is created again with the mode', async () => {
    await store.create(ID, WORKSPACE, 'Wizard');
    await store.create(ID, WORKSPACE, 'Wizard', 'created', undefined, undefined, undefined, undefined, undefined, 'page');
    expect(sessionQuestionCards(await store.get(ID))).toBe('page');
  });

  it('keeps the mode when the record is created again without it', async () => {
    await store.create(ID, WORKSPACE, 'Wizard', 'created', undefined, undefined, undefined, undefined, undefined, 'page');
    await store.create(ID, WORKSPACE, 'Wizard');
    expect(sessionQuestionCards(await store.get(ID))).toBe('page');
  });

  it('keeps the child limit and the mode together through later writes', async () => {
    const limit: SessionChildLimit = {
      version: 1,
      level: 'ask',
      writableRoot: '/work/tree',
      childLabel: 'child',
      bashAllowlist: [],
      denyWindowMs: 0,
    };
    const created = await store.create(ID, WORKSPACE, 'Wizard', 'created', undefined, undefined, undefined, undefined, limit, 'page');
    expect(created).toMatchObject({ childLimit: limit, questionCards: 'page' });

    await store.create(ID, WORKSPACE, 'Wizard', 'created', undefined, undefined, undefined, undefined, { ...limit, level: 'auto-edit' });
    await store.save({ ...created, childLimit: undefined, questionCards: undefined });
    expect(await store.get(ID)).toMatchObject({ childLimit: limit, questionCards: 'page' });
  });

  it('ignores any mode other than page', async () => {
    await store.create(ID, WORKSPACE, 'Chat', 'created', undefined, undefined, undefined, undefined, undefined, 'sidebar' as never);
    expect(await store.get(ID)).not.toHaveProperty('questionCards');
  });

  it('survives later saves that omit it', async () => {
    await store.create(ID, WORKSPACE, 'Wizard', 'created', undefined, undefined, undefined, undefined, undefined, 'page');
    const current = (await store.get(ID)) as SessionMetadata;
    await store.save({ ...current, questionCards: undefined, name: 'Renamed' });
    const after = await store.get(ID);
    expect(after?.name).toBe('Renamed');
    expect(sessionQuestionCards(after)).toBe('page');
  });

  it('drops an unknown value without making the record unreadable', async () => {
    const created = await store.create(ID, WORKSPACE, 'Damaged');
    await store.save({
      ...created,
      questionCards: 'sidebar' as never,
    });
    const read = await store.get(ID);
    expect(read?.name).toBe('Damaged');
    expect(sessionQuestionCards(read)).toBeUndefined();
    // Other writes still work, and a valid value replaces the damaged one.
    await store.rename(ID, 'Still fine');
    await store.create(ID, WORKSPACE, 'Still fine', 'created', undefined, undefined, undefined, undefined, undefined, 'page');
    expect(sessionQuestionCards(await store.get(ID))).toBe('page');
    expect((await store.get(ID))?.name).toBe('Still fine');
  });

  it('adds exactly one key to a record: every other key matches a plain record', async () => {
    const plain = (await store.create('plain', WORKSPACE, 'Wizard')) as unknown as Record<string, unknown>;
    const page = (await store.create(ID, WORKSPACE, 'Wizard', 'created', undefined, undefined, undefined, undefined, undefined, 'page')) as unknown as Record<string, unknown>;
    // The record as an older build would see it after a JSON round trip:
    // the same keys as a plain record, plus one it does not know and ignores.
    const stored = JSON.parse(JSON.stringify(await store.get(ID))) as Record<string, unknown>;
    expect(Object.keys(page).sort()).toEqual([...Object.keys(plain), 'questionCards'].sort());
    expect(Object.keys(stored).sort()).toEqual(Object.keys(page).sort());
    for (const key of REQUIRED) expect(stored).toHaveProperty(key);
    expect(stored['phaseState']).toBe(plain['phaseState']);
  });
});
