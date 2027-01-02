/** The sticky background-use mark of a session record. */
import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  createMockSessionRecordRepository,
  createMockStateStorage,
} from '@ptah-extension/platform-core/testing';
import { createMockLogger } from '@ptah-extension/shared/testing';
import {
  SessionMetadataStore,
  type SessionMetadata,
} from './session-metadata-store';

const WORKSPACE = '/workspace/project';
const ID = 'sess-private';

describe('SessionMetadataStore background-use mark', () => {
  const logger = createMockLogger() as unknown as Logger;

  it.each(['state storage', 'record repository'])(
    'a mark set before the record is in the first write and survives a restart (%s)',
    async (kind) => {
      const storage = createMockStateStorage();
      const records =
        kind === 'record repository'
          ? createMockSessionRecordRepository()
          : undefined;
      const store = new SessionMetadataStore(storage, logger, records);
      await store.markBackgroundUseOff(ID);
      await store.create(ID, WORKSPACE, 'Private');
      await store.create('open', WORKSPACE, 'Open');

      const restarted = new SessionMetadataStore(storage, logger, records);
      expect((await restarted.get(ID))?.backgroundUse).toBe('off');
      expect(restarted.isKnownBackgroundUseOff(ID)).toBe(false);
      expect(await restarted.isBackgroundUseOff(ID)).toBe(true);
      expect(restarted.isKnownBackgroundUseOff(ID)).toBe(true);
      expect(await restarted.get('open')).not.toHaveProperty('backgroundUse');
      expect(await restarted.isBackgroundUseOff('open')).toBe(false);
      expect(await restarted.isBackgroundUseOff('unknown')).toBe(false);
    },
  );

  it('marks an existing record, and later saves do not clear it', async () => {
    const storage = createMockStateStorage();
    const store = new SessionMetadataStore(storage, logger);
    await store.create(ID, WORKSPACE, 'Private');
    await store.markBackgroundUseOff(ID);
    await store.markBackgroundUseOff(ID);

    // A new instance, so only the stored record can keep the mark.
    const restarted = new SessionMetadataStore(storage, logger);
    const current = (await restarted.get(ID)) as SessionMetadata;
    await restarted.save({
      ...current,
      backgroundUse: undefined,
      name: 'Renamed',
    });
    expect(await restarted.get(ID)).toMatchObject({
      name: 'Renamed',
      backgroundUse: 'off',
    });
  });

  it('a deleted session stays marked in this process', async () => {
    const store = new SessionMetadataStore(createMockStateStorage(), logger);
    await store.create(ID, WORKSPACE, 'Private');
    await store.markBackgroundUseOff(ID);
    await store.delete(ID);
    expect(await store.isBackgroundUseOff(ID)).toBe(true);
  });
});
