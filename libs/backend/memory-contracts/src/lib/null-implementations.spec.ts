import { createAdmittedBotAccess, MemoryOwnershipError } from './memory-owner';
import type { AdmittedBotAccess } from './memory-owner';
import {
  NullBotMemoryAccess,
  NullMemoryLister,
  NullMemoryReader,
  NullMemoryUsageRecorder,
} from './null-implementations';

const W1 = '/work/w1';

async function codeOf(fn: () => unknown): Promise<string | undefined> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof MemoryOwnershipError) return err.code;
    throw err;
  }
  return undefined;
}

type Call = (access: AdmittedBotAccess) => unknown;
const calls: ReadonlyArray<[string, Call]> = [
  ['search', (a) => NullBotMemoryAccess.search(a, 'q', 5)],
  ['searchIndex', (a) => NullBotMemoryAccess.searchIndex(a, {})],
  ['timeline', (a) => NullBotMemoryAccess.timeline(a, {})],
  ['getObservations', (a) => NullBotMemoryAccess.getObservations(a, {})],
  ['listSnapshot', (a) => NullBotMemoryAccess.listSnapshot(a, 10)],
  ['listAll', (a) => NullBotMemoryAccess.listAll(a)],
  ['getRevision', (a) => NullBotMemoryAccess.getRevision(a)],
  ['getById', (a) => NullBotMemoryAccess.getById(a, 'm1')],
  ['getChunks', (a) => NullBotMemoryAccess.getChunks(a, 'm1')],
  ['setPinned', (a) => NullBotMemoryAccess.setPinned(a, 'm1', true)],
  ['forget', (a) => NullBotMemoryAccess.forget(a, 'm1')],
  [
    'restoreQuarantined',
    (a) => NullBotMemoryAccess.restoreQuarantined(a, { all: true }),
  ],
  ['appendChunks', (a) => NullBotMemoryAccess.appendChunks(a, 'm1', [])],
  ['recordUse', (a) => NullBotMemoryAccess.recordUse(a, ['m1'])],
  [
    'upsertOwned',
    (a) =>
      NullBotMemoryAccess.upsertOwned(a, {
        workspaceFingerprint: 'fp',
        workspaceRoot: W1,
        subject: 's',
        content: 'c',
        tier: 'core',
        kind: 'fact',
        pinned: true,
      }),
  ],
];

describe('NullBotMemoryAccess', () => {
  const access = createAdmittedBotAccess({
    principalBotId: 'bot-a',
    partition: { kind: 'owned', ownerBotId: 'bot-a', root: W1 },
    runRoot: W1,
  });

  it('covers every port method', () => {
    expect(Object.keys(NullBotMemoryAccess).sort()).toEqual(
      calls.map(([name]) => name).sort(),
    );
  });

  it.each(calls)(
    '%s refuses admitted access with MEMORY_UNAVAILABLE',
    async (_name, call) => {
      await expect(codeOf(() => call(access))).resolves.toBe(
        'MEMORY_UNAVAILABLE',
      );
    },
  );

  it.each(calls)(
    '%s refuses undefined access with OWNER_CONTEXT_MISSING first',
    async (_name, call) => {
      await expect(
        codeOf(() => call(undefined as unknown as AdmittedBotAccess)),
      ).resolves.toBe('OWNER_CONTEXT_MISSING');
    },
  );
});

describe('ordinary null implementations', () => {
  it('are unchanged: empty results, no refusal', async () => {
    await expect(
      NullMemoryReader.search('q', 5, { kind: 'all-workspaces' }),
    ).resolves.toEqual({
      hits: [],
      bm25Only: true,
    });
    expect(NullMemoryLister.listAll()).toEqual({ memories: [], total: 0 });
    expect(NullMemoryUsageRecorder.recordUse(['m1'])).toBeUndefined();
  });
});
