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
    await store.create(ID, WORKSPACE, 'Wizard');
    await store.setQuestionCards(ID, 'page');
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
    await first.create(ID, WORKSPACE, 'Wizard');
    await first.setQuestionCards(ID, 'page');

    const restarted = new SessionMetadataStore(storage, logger, records);
    expect(sessionQuestionCards(await restarted.get(ID))).toBe('page');
  });

  it('is written only when asked: a normal chat never gets the field', async () => {
    await store.create('normal', WORKSPACE, 'Normal');
    await store.touch('normal');
    await store.rename('normal', 'Renamed');
    expect(await store.get('normal')).not.toHaveProperty('questionCards');
  });

  it('does nothing for a session without a record', async () => {
    await store.setQuestionCards('missing', 'page');
    expect(await store.get('missing')).toBeNull();
  });

  it('survives later saves that omit it', async () => {
    await store.create(ID, WORKSPACE, 'Wizard');
    await store.setQuestionCards(ID, 'page');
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
    await store.setQuestionCards(ID, 'page');
    expect(sessionQuestionCards(await store.get(ID))).toBe('page');
    expect((await store.get(ID))?.name).toBe('Still fine');
  });

  it('keeps every field an older reader needs, so it can read a record with the new field', async () => {
    await store.create(ID, WORKSPACE, 'Wizard');
    await store.setQuestionCards(ID, 'page');
    const read = (await store.get(ID)) as unknown as Record<string, unknown>;
    // An older reader looks at the old keys and ignores unknown ones.
    for (const key of REQUIRED) expect(read).toHaveProperty(key);
    const { questionCards: _unknown, ...asOlderReaderSees } = read;
    expect(Object.keys(asOlderReaderSees).sort()).toEqual(
      Object.keys(read)
        .filter((key) => key !== 'questionCards')
        .sort(),
    );
    // Nothing else in the record depends on the new key.
    expect(asOlderReaderSees['phaseState']).toBe('none');
  });
});
