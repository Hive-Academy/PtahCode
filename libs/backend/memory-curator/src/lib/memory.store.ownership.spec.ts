/**
 * MemoryStore ownership specs (bots phase 2a, B3a): partition-scoped reads,
 * foreign-id mutations, liveness inside the write transaction, scoped
 * restore and purge, partition upsert, the split FTS rebuild and the
 * partition revision counters. Runs on the real migrated fixture database.
 */
import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  MemoryOwnershipError,
  type MemoryOwnershipErrorCode,
  type MemoryPartition,
} from '@ptah-extension/memory-contracts';
import type {
  IEmbedder,
  VecStatusService,
} from '@ptah-extension/persistence-sqlite';
import {
  MemoryStore,
  type PartitionPrincipal,
  type PreparedPartitionUpsert,
} from './memory.store';
import type { Memory, MemoryInsert } from './memory.types';
import { memoryId } from './memory.types';
import {
  FIXTURE_BOT_A,
  FIXTURE_BOT_C,
  FIXTURE_QUARANTINE_REASON,
  FIXTURE_ROOT_W1,
  FIXTURE_ROOT_W2,
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
  type OwnershipCorpus,
} from './testing/memory-ownership.fixture';

function makeLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

function makeEmbedder(): IEmbedder {
  return {
    embed: jest.fn(async () => []),
    dim: 384,
  } as unknown as IEmbedder;
}

/** Vec off: the specs cover the lexical and row paths only. */
function makeVecStatus(): VecStatusService {
  return {
    available: false,
    getStatus: () => ({ available: false }),
    on: () => ({ dispose: () => undefined }),
    refresh: () => undefined,
  } as unknown as VecStatusService;
}

function ownershipCode(fn: () => unknown): MemoryOwnershipErrorCode | 'none' {
  try {
    fn();
  } catch (error: unknown) {
    if (error instanceof MemoryOwnershipError) return error.code;
    throw error;
  }
  return 'none';
}

async function asyncOwnershipCode(
  fn: () => Promise<unknown>,
): Promise<MemoryOwnershipErrorCode | 'none'> {
  try {
    await fn();
  } catch (error: unknown) {
    if (error instanceof MemoryOwnershipError) return error.code;
    throw error;
  }
  return 'none';
}

interface RowState {
  pinned: number;
  hits: number;
  tier: string;
  quarantined_at: number | null;
}

describe('MemoryStore ownership (real fixture database)', () => {
  let fixture: MemoryOwnershipFixture;
  let corpus: OwnershipCorpus;
  let store: MemoryStore;
  let ids: OwnershipCorpus['memories'];
  let accessA: PartitionPrincipal;
  let accessAW2: PartitionPrincipal;
  let accessC: PartitionPrincipal;
  const unowned = (root: string | null | undefined): MemoryPartition => ({
    kind: 'unowned',
    root,
  });

  const rowState = (id: string): RowState | undefined =>
    fixture.db
      .prepare(
        'SELECT pinned, hits, tier, quarantined_at FROM memories WHERE id = ?',
      )
      .get(id) as RowState | undefined;

  const memoryCount = (): number =>
    (
      fixture.db.prepare('SELECT COUNT(*) AS n FROM memories').get() as {
        n: number;
      }
    ).n;

  beforeEach(async () => {
    fixture = await createMemoryOwnershipFixture({
      logger: makeLogger(),
      prefix: 'ptah-memory-store-ownership-',
    });
    corpus = fixture.seedOwnershipCorpus();
    ids = corpus.memories;
    store = new MemoryStore(
      makeLogger(),
      fixture.connection,
      makeEmbedder(),
      makeVecStatus(),
      null,
      fixture.liveness,
    );
    accessA = {
      partition: corpus.partitions.aW1,
      principalBotId: FIXTURE_BOT_A,
    };
    accessAW2 = {
      partition: corpus.partitions.aW2,
      principalBotId: FIXTURE_BOT_A,
    };
    accessC = {
      partition: corpus.partitions.cW1,
      principalBotId: FIXTURE_BOT_C,
    };
  });

  afterEach(() => fixture.close());

  // -------------------------------------------------------------------------
  // 1. Partition-scoped reads
  // -------------------------------------------------------------------------
  describe('reads', () => {
    const sorted = (values: readonly string[]): string[] => [...values].sort();

    it('list returns only the partition, and only unowned rows without one', () => {
      expect(
        store.list({}, corpus.partitions.aW1).memories.map((m) => m.id),
      ).toEqual([ids.aW1]);
      expect(
        store.list({}, corpus.partitions.aW2).memories.map((m) => m.id),
      ).toEqual([ids.aW2]);
      const ordinary = store.list({});
      expect(sorted(ordinary.memories.map((m) => m.id))).toEqual(
        sorted([
          ids.cW1,
          ids.ordinaryW2,
          ids.ordinaryNullRoot,
          ids.ordinaryEmptyRoot,
        ]),
      );
      expect(ordinary.total).toBe(4);
      expect(
        store
          .list({ workspaceRoot: FIXTURE_ROOT_W1 })
          .memories.map((m) => m.id),
      ).toEqual([ids.cW1]);
    });

    it('workspace(W1) keeps its exact root (no NULL or empty root rows)', () => {
      expect(
        store.list({}, corpus.partitions.cW1).memories.map((m) => m.id),
      ).toEqual([ids.cW1]);
      expect(
        store.getById(memoryId(ids.ordinaryNullRoot), corpus.partitions.cW1),
      ).toBeNull();
      expect(
        store.getById(memoryId(ids.ordinaryEmptyRoot), corpus.partitions.cW1),
      ).toBeNull();
      expect(
        store.getById(memoryId(ids.aW1), corpus.partitions.cW1),
      ).toBeNull();
      expect(store.getById(memoryId(ids.cW1), corpus.partitions.cW1)?.id).toBe(
        ids.cW1,
      );
    });

    it('listAll returns only the partition, and only unowned rows without one', () => {
      expect(
        store
          .listAll(undefined, undefined, 50, 0, corpus.partitions.aW1)
          .memories.map((m) => m.id),
      ).toEqual([ids.aW1]);
      const ordinary = store.listAll();
      expect(sorted(ordinary.memories.map((m) => m.id))).toEqual(
        sorted([
          ids.cW1,
          ids.ordinaryW2,
          ids.ordinaryNullRoot,
          ids.ordinaryEmptyRoot,
        ]),
      );
      expect(ordinary.total).toBe(4);
    });

    it('getChunks returns chunks only for a row of the partition', () => {
      expect(
        store
          .getChunks(memoryId(ids.aW1), corpus.partitions.aW1)
          .map((c) => c.id),
      ).toEqual([corpus.chunks.aW1]);
      expect(store.getChunks(memoryId(ids.aW1))).toEqual([]);
      expect(store.getChunks(memoryId(ids.aW1), corpus.partitions.aW2)).toEqual(
        [],
      );
      expect(store.getChunks(memoryId(ids.cW1), corpus.partitions.aW1)).toEqual(
        [],
      );
      expect(store.getChunks(memoryId(ids.cW1)).map((c) => c.id)).toEqual([
        corpus.chunks.cW1,
      ]);
    });

    it('stats counts only the partition, and only unowned rows without one', () => {
      expect(store.stats(undefined, corpus.partitions.aW1).core).toBe(1);
      expect(store.stats(undefined, corpus.partitions.cW1).core).toBe(1);
      expect(store.stats().core).toBe(4);
      expect(store.stats(FIXTURE_ROOT_W1).core).toBe(1);
      expect(store.stats(null).core).toBe(1);
    });

    it('by-id reads see only the partition; the default sees only unowned rows', () => {
      const aW1 = memoryId(ids.aW1);
      expect(store.getById(aW1, corpus.partitions.aW1)?.id).toBe(ids.aW1);
      expect(store.getById(aW1)).toBeNull();
      expect(store.getById(aW1, corpus.partitions.aW2)).toBeNull();
      expect(
        store.getById(memoryId(ids.cW1), corpus.partitions.aW1),
      ).toBeNull();
      expect(store.getById(memoryId(ids.cW1))?.id).toBe(ids.cW1);
      expect(store.getActiveById(aW1, corpus.partitions.aW1)?.id).toBe(ids.aW1);
      expect(store.getActiveById(aW1)).toBeNull();
      const quarantined = memoryId(ids.aW1Quarantined);
      expect(store.getById(quarantined, corpus.partitions.aW1)?.id).toBe(
        ids.aW1Quarantined,
      );
      expect(
        store.getActiveById(quarantined, corpus.partitions.aW1),
      ).toBeNull();
    });

    it('listQuarantined returns only the partition, and only unowned rows without one', () => {
      expect(
        store
          .listQuarantined({ workspaceRoot: undefined }, corpus.partitions.aW1)
          .rows.map((r) => r.id),
      ).toEqual([ids.aW1Quarantined]);
      expect(
        store.listQuarantined(
          { workspaceRoot: undefined },
          corpus.partitions.aW2,
        ).rows,
      ).toEqual([]);
      expect(
        store
          .listQuarantined({ workspaceRoot: undefined })
          .rows.map((r) => r.id),
      ).toEqual([ids.cW1Quarantined]);
      expect(
        store
          .listQuarantined({ workspaceRoot: undefined }, corpus.partitions.cW1)
          .rows.map((r) => r.id),
      ).toEqual([ids.cW1Quarantined]);
    });
  });

  // -------------------------------------------------------------------------
  // 2. Foreign ids
  // -------------------------------------------------------------------------
  describe('foreign ids', () => {
    it('setPinned on another partition id matches nothing', () => {
      expect(store.setPinned(memoryId(ids.cW1), true, accessA)).toBe(false);
      expect(store.setPinned(memoryId(ids.aW2), true, accessA)).toBe(false);
      expect(store.setPinned(memoryId(ids.aW1), true, accessC)).toBe(false);
      expect(store.setPinned(memoryId(ids.aW1), true)).toBe(false);
      for (const id of [ids.cW1, ids.aW2, ids.aW1]) {
        expect(rowState(id)?.pinned).toBe(0);
      }
      // The owner itself still matches.
      expect(store.setPinned(memoryId(ids.aW1), true, accessA)).toBe(true);
      expect(rowState(ids.aW1)?.pinned).toBe(1);
    });

    it('forget of another partition id deletes nothing', () => {
      const before = memoryCount();
      store.forget(memoryId(ids.cW1), accessA);
      store.forget(memoryId(ids.aW2), accessA);
      store.forget(memoryId(ids.aW1), accessC);
      store.forget(memoryId(ids.aW1));
      expect(memoryCount()).toBe(before);
      store.forget(memoryId(ids.aW1), accessA);
      expect(rowState(ids.aW1)).toBeUndefined();
      expect(memoryCount()).toBe(before - 1);
    });

    it('restoreQuarantined of another partition id restores nothing', () => {
      expect(
        store.restoreQuarantined(
          { ids: [ids.cW1Quarantined] },
          FIXTURE_ROOT_W1,
          accessA,
        ).restored,
      ).toBe(0);
      expect(
        store.restoreQuarantined(
          { ids: [ids.aW1Quarantined] },
          FIXTURE_ROOT_W1,
          accessC,
        ).restored,
      ).toBe(0);
      expect(
        store.restoreQuarantined({ ids: [ids.aW1Quarantined] }, FIXTURE_ROOT_W1)
          .restored,
      ).toBe(0);
      expect(rowState(ids.cW1Quarantined)?.quarantined_at).not.toBeNull();
      expect(rowState(ids.aW1Quarantined)?.quarantined_at).not.toBeNull();
    });

    it('recordUse on a foreign id changes nothing; ordinary recordUse skips owned ids', () => {
      fixture.db
        .prepare(`UPDATE memories SET tier = 'archival' WHERE id IN (?, ?)`)
        .run(ids.aW1, ids.cW1);
      store.recordUse([ids.cW1, ids.aW2], accessA);
      store.recordUse([ids.aW1]);
      store.recordUse([ids.aW1], accessC);
      expect(rowState(ids.cW1)).toMatchObject({ hits: 0, tier: 'archival' });
      expect(rowState(ids.aW2)).toMatchObject({ hits: 0 });
      expect(rowState(ids.aW1)).toMatchObject({ hits: 0, tier: 'archival' });
      // The owner counts its own use and restores its archival row.
      store.recordUse([ids.aW1], accessA);
      expect(rowState(ids.aW1)).toMatchObject({ hits: 1, tier: 'recall' });
    });
  });

  // -------------------------------------------------------------------------
  // 3. Liveness inside the transaction
  // -------------------------------------------------------------------------
  describe('liveness', () => {
    const prepared = (content: string): PreparedPartitionUpsert => ({
      insert: {
        tier: 'core',
        kind: 'fact',
        subject: 'liveness-subject',
        content,
      },
      chunks: [{ ord: 0, text: content, tokenCount: 1 }],
      isMatch: () => true,
      isUnchanged: (m: Memory) => m.content === content,
    });

    it('a tombstone on the second connection refuses every bot write', async () => {
      fixture.tombstoneOnSecondConnection(FIXTURE_BOT_A, 'keep');
      const before = memoryCount();

      expect(
        ownershipCode(() => store.setPinned(memoryId(ids.aW1), true, accessA)),
      ).toBe('OWNER_NOT_LIVE');
      expect(
        ownershipCode(() => store.forget(memoryId(ids.aW1), accessA)),
      ).toBe('OWNER_NOT_LIVE');
      expect(
        ownershipCode(() =>
          store.restoreQuarantined({ all: true }, FIXTURE_ROOT_W1, accessA),
        ),
      ).toBe('OWNER_NOT_LIVE');
      expect(ownershipCode(() => store.recordUse([ids.aW1], accessA))).toBe(
        'OWNER_NOT_LIVE',
      );
      expect(
        await asyncOwnershipCode(() =>
          store.upsertInPartitionTx(
            corpus.partitions.aW1,
            FIXTURE_BOT_A,
            prepared('after tombstone'),
          ),
        ),
      ).toBe('OWNER_NOT_LIVE');

      expect(memoryCount()).toBe(before);
      expect(rowState(ids.aW1)).toMatchObject({ pinned: 0, hits: 0 });
      expect(rowState(ids.aW1Quarantined)?.quarantined_at).not.toBeNull();
      expect(store.getPartitionRevision(corpus.partitions.aW1, 'exact')).toBe(
        0,
      );
    });

    it('the ordinary caller is unaffected by a bot tombstone', () => {
      fixture.tombstoneOnSecondConnection(FIXTURE_BOT_A, 'keep');
      expect(store.setPinned(memoryId(ids.cW1), true)).toBe(true);
    });

    it('without a liveness binding every bot call fails with MEMORY_UNAVAILABLE', async () => {
      const unbound = new MemoryStore(
        makeLogger(),
        fixture.connection,
        makeEmbedder(),
        makeVecStatus(),
      );
      const before = memoryCount();
      expect(
        ownershipCode(() =>
          unbound.setPinned(memoryId(ids.aW1), true, accessA),
        ),
      ).toBe('MEMORY_UNAVAILABLE');
      expect(
        ownershipCode(() => unbound.forget(memoryId(ids.aW1), accessA)),
      ).toBe('MEMORY_UNAVAILABLE');
      expect(
        ownershipCode(() =>
          unbound.restoreQuarantined({ all: true }, FIXTURE_ROOT_W1, accessA),
        ),
      ).toBe('MEMORY_UNAVAILABLE');
      expect(ownershipCode(() => unbound.recordUse([ids.aW1], accessA))).toBe(
        'MEMORY_UNAVAILABLE',
      );
      expect(
        await asyncOwnershipCode(() =>
          unbound.upsertInPartitionTx(
            corpus.partitions.aW1,
            FIXTURE_BOT_A,
            prepared('unbound'),
          ),
        ),
      ).toBe('MEMORY_UNAVAILABLE');
      expect(memoryCount()).toBe(before);
      expect(rowState(ids.aW1)).toMatchObject({ pinned: 0, hits: 0 });
      expect(rowState(ids.aW1Quarantined)?.quarantined_at).not.toBeNull();
      // The ordinary caller still works without a binding.
      expect(unbound.setPinned(memoryId(ids.cW1), true)).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 4. Restore by reason and restore-all
  // -------------------------------------------------------------------------
  describe('restore scope', () => {
    let aW2Quarantined: string;

    beforeEach(() => {
      aW2Quarantined = fixture.seedMemory({
        id: 'mem-aW2Quarantined',
        ownerBotId: FIXTURE_BOT_A,
        workspaceRoot: FIXTURE_ROOT_W2,
        quarantineReason: FIXTURE_QUARANTINE_REASON,
      });
    });

    it('restore by reason touches only the caller partition', () => {
      expect(
        store.restoreQuarantined(
          { reason: FIXTURE_QUARANTINE_REASON },
          FIXTURE_ROOT_W1,
          accessA,
        ).restored,
      ).toBe(1);
      expect(rowState(ids.aW1Quarantined)?.quarantined_at).toBeNull();
      expect(rowState(ids.cW1Quarantined)?.quarantined_at).not.toBeNull();
      expect(rowState(aW2Quarantined)?.quarantined_at).not.toBeNull();
    });

    it('restore-all touches only the caller partition', () => {
      expect(
        store.restoreQuarantined({ all: true }, FIXTURE_ROOT_W2, accessAW2)
          .restored,
      ).toBe(1);
      expect(rowState(aW2Quarantined)?.quarantined_at).toBeNull();
      expect(rowState(ids.aW1Quarantined)?.quarantined_at).not.toBeNull();
      expect(rowState(ids.cW1Quarantined)?.quarantined_at).not.toBeNull();
    });

    it('ordinary restore-all leaves owned quarantined rows quarantined', () => {
      expect(
        store.restoreQuarantined({ all: true }, FIXTURE_ROOT_W1).restored,
      ).toBe(1);
      expect(rowState(ids.cW1Quarantined)?.quarantined_at).toBeNull();
      expect(rowState(ids.aW1Quarantined)?.quarantined_at).not.toBeNull();
      expect(rowState(aW2Quarantined)?.quarantined_at).not.toBeNull();
    });

    it('a bot restore at another root than its partition is refused', () => {
      expect(
        ownershipCode(() =>
          store.restoreQuarantined({ all: true }, FIXTURE_ROOT_W2, accessA),
        ),
      ).toBe('ROOT_RULE_VIOLATION');
      expect(rowState(aW2Quarantined)?.quarantined_at).not.toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // 5. Bulk purges
  // -------------------------------------------------------------------------
  describe('bulk purges', () => {
    it('deleteBySubjectPrefix skips owned rows', () => {
      fixture.seedMemory({
        id: 'mem-owned-entity',
        ownerBotId: FIXTURE_BOT_A,
        workspaceRoot: FIXTURE_ROOT_W1,
        kind: 'entity',
        subject: 'code:src/a.ts#fn',
      });
      fixture.seedMemory({
        id: 'mem-unowned-entity',
        workspaceRoot: FIXTURE_ROOT_W1,
        kind: 'entity',
        subject: 'code:src/a.ts#fn',
      });
      expect(
        store.deleteBySubjectPrefix('code:src/a.ts', FIXTURE_ROOT_W1),
      ).toBe(1);
      expect(rowState('mem-owned-entity')).toBeDefined();
      expect(rowState('mem-unowned-entity')).toBeUndefined();
    });

    it('purgeBySubjectPattern skips owned rows, with and without a root', () => {
      for (const [id, owner, root] of [
        ['mem-owned-purge-w1', FIXTURE_BOT_A, FIXTURE_ROOT_W1],
        ['mem-owned-purge-w2', FIXTURE_BOT_A, FIXTURE_ROOT_W2],
        ['mem-unowned-purge-w1', null, FIXTURE_ROOT_W1],
        ['mem-unowned-purge-w2', null, FIXTURE_ROOT_W2],
      ] as const) {
        fixture.seedMemory({
          id,
          ownerBotId: owner,
          workspaceRoot: root,
          subject: 'purgeme topic',
        });
      }
      expect(
        store.purgeBySubjectPattern('purgeme', 'substring', FIXTURE_ROOT_W1),
      ).toBe(1);
      expect(rowState('mem-unowned-purge-w1')).toBeUndefined();
      expect(store.purgeBySubjectPattern('purgeme%', 'like')).toBe(1);
      expect(rowState('mem-unowned-purge-w2')).toBeUndefined();
      expect(rowState('mem-owned-purge-w1')).toBeDefined();
      expect(rowState('mem-owned-purge-w2')).toBeDefined();
    });

    it('restoreQuarantined covers the old worktree root and moves no row', () => {
      for (const [id, root] of [
        ['q-main', FIXTURE_ROOT_W1],
        ['q-old', '/wt-1'],
        ['q-other', '/wt-2'],
      ] as const) {
        fixture.seedMemory({ id, workspaceRoot: root });
        fixture.db
          .prepare(
            'UPDATE memories SET quarantined_at = 1, quarantine_reason = ? WHERE id = ?',
          )
          .run('worktree-test', id);
      }
      expect(
        store.restoreQuarantined(
          { reason: 'worktree-test' },
          FIXTURE_ROOT_W1,
          undefined,
          '/wt-1',
        ),
      ).toEqual({ restored: 2 });
      expect(
        fixture.db
          .prepare(
            "SELECT id, workspace_root, quarantined_at FROM memories WHERE id LIKE 'q-%' ORDER BY id",
          )
          .all(),
      ).toEqual([
        { id: 'q-main', workspace_root: FIXTURE_ROOT_W1, quarantined_at: null },
        { id: 'q-old', workspace_root: '/wt-1', quarantined_at: null },
        { id: 'q-other', workspace_root: '/wt-2', quarantined_at: 1 },
      ]);
    });

    it('purgeBySubjectPattern covers the old worktree root, counts both and leaves other rows', () => {
      for (const [id, owner, root] of [
        ['purge-main', null, FIXTURE_ROOT_W1],
        ['purge-old', null, '/wt-1'],
        ['purge-owned-old', FIXTURE_BOT_A, '/wt-1'],
        ['purge-other-worktree', null, '/wt-2'],
        ['purge-no-root', null, null],
      ] as const) {
        fixture.seedMemory({
          id,
          ownerBotId: owner,
          workspaceRoot: root,
          subject: 'purgeme topic',
        });
      }
      const scope = {
        kind: 'unowned',
        root: FIXTURE_ROOT_W1,
        legacyRoot: '/wt-1',
      } as const;
      const before = store.getPartitionRevision(scope, 'search');
      expect(
        store.purgeBySubjectPattern(
          'purgeme',
          'substring',
          FIXTURE_ROOT_W1,
          '/wt-1',
        ),
      ).toBe(2);
      expect(rowState('purge-main')).toBeUndefined();
      expect(rowState('purge-old')).toBeUndefined();
      expect(rowState('purge-owned-old')).toBeDefined();
      expect(rowState('purge-other-worktree')).toBeDefined();
      expect(rowState('purge-no-root')).toBeDefined();
      expect(store.getPartitionRevision(scope, 'search')).toBeGreaterThan(
        before,
      );
    });
  });

  // -------------------------------------------------------------------------
  // 6. upsertInPartitionTx
  // -------------------------------------------------------------------------
  describe('upsertInPartitionTx', () => {
    const SUBJECT = 'pref:editor';
    const prepared = (content: string): PreparedPartitionUpsert => {
      const insert: MemoryInsert = {
        tier: 'core',
        kind: 'preference',
        subject: SUBJECT,
        content,
      };
      return {
        insert,
        chunks: [{ ord: 0, text: content, tokenCount: 2 }],
        isMatch: () => true,
        isUnchanged: (m: Memory) => m.content === content,
      };
    };
    const subjectRows = (): Array<{
      id: string;
      owner_bot_id: string | null;
      workspace_root: string | null;
      content: string;
    }> =>
      fixture.db
        .prepare(
          'SELECT id, owner_bot_id, workspace_root, content FROM memories WHERE subject = ? ORDER BY id',
        )
        .all(SUBJECT) as Array<{
        id: string;
        owner_bot_id: string | null;
        workspace_root: string | null;
        content: string;
      }>;

    it('inserts, keeps identical content unchanged and replaces changed content, within the partition', async () => {
      // Same subject and tier outside the partition: must never be matched.
      fixture.seedMemory({
        id: 'mem-same-subject-unowned',
        workspaceRoot: FIXTURE_ROOT_W1,
        kind: 'preference',
        subject: SUBJECT,
        content: 'unowned value',
      });
      fixture.seedMemory({
        id: 'mem-same-subject-aW2',
        ownerBotId: FIXTURE_BOT_A,
        workspaceRoot: FIXTURE_ROOT_W2,
        kind: 'preference',
        subject: SUBJECT,
        content: 'aW2 value',
      });

      const first = await store.upsertInPartitionTx(
        corpus.partitions.aW1,
        FIXTURE_BOT_A,
        prepared('dark theme'),
      );
      expect(first.status).toBe('inserted');
      const inserted = store.getById(first.id, corpus.partitions.aW1);
      expect(inserted).toMatchObject({
        content: 'dark theme',
        workspaceRoot: FIXTURE_ROOT_W1,
      });
      expect(store.getById(first.id)).toBeNull();
      const chunkOwned = fixture.db
        .prepare('SELECT owned FROM memory_chunks WHERE memory_id = ?')
        .all(first.id) as Array<{ owned: number }>;
      expect(chunkOwned).toEqual([{ owned: 1 }]);
      const revisionAfterInsert = store.getPartitionRevision(
        corpus.partitions.aW1,
        'exact',
      );
      expect(revisionAfterInsert).toBe(1);

      const second = await store.upsertInPartitionTx(
        corpus.partitions.aW1,
        FIXTURE_BOT_A,
        prepared('dark theme'),
      );
      expect(second).toEqual({ status: 'unchanged', id: first.id });
      expect(store.getPartitionRevision(corpus.partitions.aW1, 'exact')).toBe(
        revisionAfterInsert,
      );

      const third = await store.upsertInPartitionTx(
        corpus.partitions.aW1,
        FIXTURE_BOT_A,
        prepared('light theme'),
      );
      expect(third.status).toBe('replaced');
      expect(third.id).not.toBe(first.id);
      expect(store.getById(first.id, corpus.partitions.aW1)).toBeNull();
      expect(store.getById(third.id, corpus.partitions.aW1)?.content).toBe(
        'light theme',
      );

      const rows = subjectRows();
      expect(rows).toHaveLength(3);
      expect(rows).toEqual(
        expect.arrayContaining([
          {
            id: 'mem-same-subject-unowned',
            owner_bot_id: null,
            workspace_root: FIXTURE_ROOT_W1,
            content: 'unowned value',
          },
          {
            id: 'mem-same-subject-aW2',
            owner_bot_id: FIXTURE_BOT_A,
            workspace_root: FIXTURE_ROOT_W2,
            content: 'aW2 value',
          },
          {
            id: third.id,
            owner_bot_id: FIXTURE_BOT_A,
            workspace_root: FIXTURE_ROOT_W1,
            content: 'light theme',
          },
        ]),
      );
    });

    it('refuses an insert root other than the partition root', async () => {
      const p = prepared('elsewhere');
      expect(
        await asyncOwnershipCode(() =>
          store.upsertInPartitionTx(corpus.partitions.aW1, FIXTURE_BOT_A, {
            ...p,
            insert: { ...p.insert, workspaceRoot: FIXTURE_ROOT_W2 },
          }),
        ),
      ).toBe('ROOT_RULE_VIOLATION');
      expect(subjectRows()).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // 7. rebuildIndex splits the lexical indexes by ownership
  // -------------------------------------------------------------------------
  describe('rebuildIndex', () => {
    const OWNED_WORD = 'zephyrowned';
    const UNOWNED_WORD = 'quokkaunowned';

    const ftsHits = (table: string, word: string): number =>
      (
        fixture.db
          .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${table} MATCH ?`)
          .get(word) as { n: number }
      ).n;

    it('indexes owned text only in the owned FTS table and unowned only in the shared one', async () => {
      fixture.seedChunk({
        id: 'chunk-owned-word',
        memoryId: ids.aW1,
        text: `${OWNED_WORD} private note`,
        ord: 1,
      });
      fixture.seedChunk({
        id: 'chunk-unowned-word',
        memoryId: ids.cW1,
        text: `${UNOWNED_WORD} shared note`,
        ord: 1,
      });
      // Empty both indexes first, so every hit below comes from the rebuild.
      fixture.db.exec(
        `INSERT INTO memory_chunks_fts(memory_chunks_fts) VALUES('delete-all');
         DELETE FROM memory_chunks_owned_fts;`,
      );
      expect(ftsHits('memory_chunks_fts', UNOWNED_WORD)).toBe(0);
      expect(ftsHits('memory_chunks_owned_fts', OWNED_WORD)).toBe(0);

      const result = await store.rebuildIndex();
      expect(result).toEqual({ rebuiltFts: true, rebuiltVec: false });

      expect(ftsHits('memory_chunks_owned_fts', OWNED_WORD)).toBe(1);
      expect(ftsHits('memory_chunks_fts', OWNED_WORD)).toBe(0);
      expect(ftsHits('memory_chunks_fts', UNOWNED_WORD)).toBe(1);
      expect(ftsHits('memory_chunks_owned_fts', UNOWNED_WORD)).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // 8. Partition revisions
  // -------------------------------------------------------------------------
  describe('partition revisions', () => {
    const revision = (p: MemoryPartition): number =>
      store.getPartitionRevision(p, 'exact');

    it('workspace(W1) shares the unowned W1 revision', () => {
      expect(revision(corpus.partitions.cW1)).toBe(
        revision(unowned(FIXTURE_ROOT_W1)),
      );
      expect(store.setPinned(memoryId(ids.cW1), true)).toBe(true);
      expect(revision(corpus.partitions.cW1)).toBe(1);
      expect(revision(corpus.partitions.cW1)).toBe(
        revision(unowned(FIXTURE_ROOT_W1)),
      );
      expect(revision(corpus.partitions.cW1)).toBe(
        store.getWriteCounter(FIXTURE_ROOT_W1),
      );
    });

    it('an owned write bumps only the owned revision', () => {
      const ordinaryBefore = store.getRevision();
      expect(store.setPinned(memoryId(ids.aW1), true, accessA)).toBe(true);
      expect(revision(corpus.partitions.aW1)).toBe(1);
      expect(revision(corpus.partitions.aW2)).toBe(0);
      expect(revision(corpus.partitions.cW1)).toBe(0);
      expect(revision(unowned(FIXTURE_ROOT_W1))).toBe(0);
      expect(store.getRevision()).toBe(ordinaryBefore);
    });

    it('an unowned write does not bump the owned A@W1 revision', () => {
      expect(store.setPinned(memoryId(ids.cW1), true)).toBe(true);
      store.forget(memoryId(ids.ordinaryW2));
      expect(revision(corpus.partitions.aW1)).toBe(0);
      expect(revision(corpus.partitions.cW1)).toBe(1);
      expect(revision(unowned(FIXTURE_ROOT_W2))).toBe(1);
      expect(store.getRevision()).toBe(2);
    });

    it('a foreign-id mutation bumps no revision', () => {
      expect(store.setPinned(memoryId(ids.cW1), true, accessA)).toBe(false);
      store.forget(memoryId(ids.aW1));
      expect(revision(corpus.partitions.aW1)).toBe(0);
      expect(revision(corpus.partitions.cW1)).toBe(0);
      expect(store.getRevision()).toBe(0);
    });
  });
});
