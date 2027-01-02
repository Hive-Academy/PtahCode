/** The sticky background-use mark of a session record. */
import 'reflect-metadata';
import type { SessionId } from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  createMockSessionRecordRepository,
  createMockStateStorage,
} from '@ptah-extension/platform-core/testing';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type { CustomAcpBackgroundUse } from './privacy/background-use';
import {
  SessionMetadataStore,
  type SessionMetadata,
} from './session-metadata-store';

const WORKSPACE = '/workspace/project';
const ID = 'sess-private';

describe('SessionMetadataStore background-use mark', () => {
  beforeEach(() => jest.mocked(logger.warn).mockClear());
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

  describe('sessions of custom agents', () => {
    const CUSTOM = '8f14e45f-ceea-467f-a9f8-2d7c3b1a0001' as SessionId;
    const save = (store: SessionMetadataStore, providerId = 'acp-my-agent') =>
      store.updateProviderSessionExecution(
        CUSTOM,
        (current) =>
          current ?? {
            version: 1,
            runtime: 'provider-session',
            sessionId: CUSTOM,
            providerId,
            workspaceId: WORKSPACE,
            providerSession: { profile: 'custom-acp' },
          },
      );

    it('stores `on` at creation, and a later save keeps it', async () => {
      const storage = createMockStateStorage();
      const store = new SessionMetadataStore(storage, logger);
      store.declareCustomSession(CUSTOM, 'on');
      expect(await store.isBackgroundUseOff(CUSTOM)).toBe(true);
      await save(store);
      expect(await store.isBackgroundUseOff(CUSTOM)).toBe(false);

      const restarted = new SessionMetadataStore(storage, logger);
      await restarted.rename(CUSTOM, 'Renamed');
      const row = (await restarted.get(CUSTOM)) as SessionMetadata;
      await restarted.save({ ...row, backgroundUse: undefined });
      expect((await restarted.get(CUSTOM))?.backgroundUse).toBe('on');
      expect(await restarted.isBackgroundUseOff(CUSTOM)).toBe(false);
    });

    it('a mark wins over `on`, and `on` never clears it', async () => {
      const storage = createMockStateStorage();
      const store = new SessionMetadataStore(storage, logger);
      store.declareCustomSession(CUSTOM, 'on');
      await save(store);
      await store.markBackgroundUseOff(CUSTOM);
      expect((await store.get(CUSTOM))?.backgroundUse).toBe('off');

      const restarted = new SessionMetadataStore(storage, logger);
      restarted.declareCustomSession(CUSTOM, 'on');
      const row = (await restarted.get(CUSTOM)) as SessionMetadata;
      await restarted.save({ ...row, backgroundUse: 'on' });
      expect((await restarted.get(CUSTOM))?.backgroundUse).toBe('off');
    });

    it('a record without the field counts as marked, and marking stores it', async () => {
      const storage = createMockStateStorage();
      await save(new SessionMetadataStore(storage, logger));
      const store = new SessionMetadataStore(storage, logger);
      expect(await store.get(CUSTOM)).not.toHaveProperty('backgroundUse');
      expect(await store.isBackgroundUseOff(CUSTOM)).toBe(true);
      await store.markBackgroundUseOff(CUSTOM);
      expect((await store.get(CUSTOM))?.backgroundUse).toBe('off');
    });

    /** A stored `on` session, read by a new process that runs no turn. */
    const idleWith = async (
      switchOf?: CustomAcpBackgroundUse,
      providerId?: string,
    ) => {
      const storage = createMockStateStorage();
      const opened = new SessionMetadataStore(storage, logger);
      opened.declareCustomSession(CUSTOM, 'on');
      await save(opened, providerId);
      return new SessionMetadataStore(
        storage,
        logger,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        switchOf,
      );
    };

    it('the next read closes an idle `on` session after the switch is off', async () => {
      let current: 'on' | 'off' = 'on';
      const readSwitch = jest.fn(() => current);
      const store = await idleWith(readSwitch);
      expect(await store.isBackgroundUseOff(CUSTOM)).toBe(false);
      expect(readSwitch).toHaveBeenCalledWith('acp-my-agent');

      current = 'off';
      expect(await store.isBackgroundUseOff(CUSTOM)).toBe(true);
      expect(store.isKnownBackgroundUseOff(CUSTOM)).toBe(true);
      expect((await store.get(CUSTOM))?.backgroundUse).toBe('off');

      current = 'on';
      expect(await store.isBackgroundUseOff(CUSTOM)).toBe(true);
    });

    it('without the switch port a stored `on` stays open', async () => {
      const store = await idleWith();
      expect(await store.isBackgroundUseOff(CUSTOM)).toBe(false);
      expect((await store.get(CUSTOM))?.backgroundUse).toBe('on');
    });

    it('asks no switch for the session of another provider', async () => {
      const readSwitch = jest.fn(() => 'off' as const);
      const store = await idleWith(readSwitch, 'copilot-cli');
      expect(await store.isBackgroundUseOff(CUSTOM)).toBe(false);
      expect(readSwitch).not.toHaveBeenCalled();
    });

    it('an unreadable switch answers marked and stores nothing', async () => {
      const store = await idleWith(() => {
        throw new Error('settings');
      });
      expect(await store.isBackgroundUseOff(CUSTOM)).toBe(true);
      expect(store.isKnownBackgroundUseOff(CUSTOM)).toBe(false);
      expect((await store.get(CUSTOM))?.backgroundUse).toBe('on');
    });

    it('a missing record counts as marked only for a declared session', async () => {
      const store = new SessionMetadataStore(createMockStateStorage(), logger);
      store.declareCustomSession(CUSTOM);
      expect(await store.isBackgroundUseOff(CUSTOM)).toBe(true);
      expect(await store.isBackgroundUseOff('ordinary')).toBe(false);
    });

    it('a failed read closes a declared session and no other', async () => {
      const records = createMockSessionRecordRepository();
      const store = new SessionMetadataStore(
        createMockStateStorage(),
        logger,
        records,
      );
      store.declareCustomSession(CUSTOM);
      jest.spyOn(records, 'get').mockRejectedValue(new Error('io'));
      expect(await store.isBackgroundUseOff(CUSTOM)).toBe(true);
      expect(await store.isBackgroundUseOff('ordinary')).toBe(false);
      expect(logger.warn).toHaveBeenCalledTimes(2);
      // Nothing is remembered from a failed read.
      expect(store.isKnownBackgroundUseOff(CUSTOM)).toBe(false);

      // The mark holds in memory even when it cannot be stored.
      await expect(store.markBackgroundUseOff(CUSTOM)).rejects.toThrow('io');
      expect(store.isKnownBackgroundUseOff(CUSTOM)).toBe(true);
    });
  });
});
