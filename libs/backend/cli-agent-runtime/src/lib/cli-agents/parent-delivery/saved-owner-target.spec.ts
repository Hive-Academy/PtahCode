import type { IStateStorage } from '@ptah-extension/platform-core';
import { FakeStateStorage } from './__fixtures__/fake-state-storage';
import {
  HANDOFF_ACK_STORAGE_KEY,
  type HandoffAckRecord,
} from '../../session-children/session-handoff-ack.store';
import {
  readCompleteHandoffRecords,
  savedOwnerTarget,
} from './saved-owner-target';

const TAB_A = '11111111-2222-4333-8444-555555555555';
const SDK_A = '22222222-2222-4333-8444-555555555555';
const TAB_B = '33333333-2222-4333-8444-555555555555';
const SDK_B = '44444444-2222-4333-8444-555555555555';

function makeRecord(
  overrides: Partial<HandoffAckRecord> = {},
): HandoffAckRecord {
  return {
    predecessorTabId: TAB_A,
    predecessorSdkId: SDK_A,
    successorTabId: TAB_B,
    successorSdkId: SDK_B,
    workspaceRoot: '/ws-a',
    handoffPath: '/ws-a/HANDOFF.md',
    state: 'recorded',
    ...overrides,
  };
}

describe('savedOwnerTarget', () => {
  it('resolves the terminal owner or successor when lineage is complete', () => {
    expect(savedOwnerTarget([], { tab: TAB_A, sdk: SDK_A }, false, true)).toBe(
      SDK_A,
    );
    expect(
      savedOwnerTarget([makeRecord()], { tab: TAB_A, sdk: SDK_A }, false, true),
    ).toBe(SDK_B);
  });

  it('does not treat a missing edge as proof of a terminal owner when lineage is incomplete', () => {
    expect(
      savedOwnerTarget([], { tab: TAB_A, sdk: SDK_A }, true, false),
    ).toBeUndefined();
    expect(
      savedOwnerTarget(
        [makeRecord()],
        { tab: TAB_A, sdk: SDK_A },
        false,
        false,
      ),
    ).toBeUndefined();
  });
});

describe('readCompleteHandoffRecords', () => {
  function scopedStorage(
    shards: Record<string, IStateStorage | undefined>,
    fallback = new FakeStateStorage(),
  ) {
    return {
      get: <T>(key: string) => fallback.get<T>(key),
      update: (key: string, value: unknown) => fallback.update(key, value),
      keys: () => fallback.keys(),
      getAllWorkspacePaths: () => Object.keys(shards),
      getStorageForWorkspace: (root: string) => shards[root],
      getDefaultStorage: () => fallback,
    };
  }

  it('reads and deduplicates records when every workspace shard is readable and valid', async () => {
    const shardA = new FakeStateStorage();
    const shardB = new FakeStateStorage();
    await shardA.update(HANDOFF_ACK_STORAGE_KEY, {
      schemaVersion: 1,
      records: [makeRecord()],
    });
    const records = await readCompleteHandoffRecords(
      scopedStorage({ '/ws-a': shardA, '/ws-b': shardB }),
    );
    expect(records).toEqual([makeRecord()]);
  });

  it('rejects when a workspace shard is unavailable', async () => {
    const shardA = new FakeStateStorage();
    const failingB = {
      get: () => undefined,
      update: async () => undefined,
      keys: () => [],
      getReadinessState: () => ({ status: 'not-ready' as const }),
      whenReady: async () => {
        throw new Error('shard B unavailable');
      },
    };
    await expect(
      readCompleteHandoffRecords(
        scopedStorage({ '/ws-a': shardA, '/ws-b': failingB }),
      ),
    ).rejects.toThrow('shard B unavailable');
  });

  it('rejects when a registered workspace path has no shard delegate', async () => {
    const shardA = new FakeStateStorage();
    await expect(
      readCompleteHandoffRecords(
        scopedStorage({ '/ws-a': shardA, '/ws-b': undefined }),
      ),
    ).rejects.toThrow('unavailable for /ws-b');
  });

  it('rejects when a shard document or record fails validation', async () => {
    const shardA = new FakeStateStorage();
    const shardB = new FakeStateStorage();
    await shardB.update(HANDOFF_ACK_STORAGE_KEY, {
      schemaVersion: 1,
      records: [{ invalid: true }],
    });
    await expect(
      readCompleteHandoffRecords(
        scopedStorage({ '/ws-a': shardA, '/ws-b': shardB }),
      ),
    ).rejects.toThrow('Invalid handoff acknowledgement record');
  });
});
