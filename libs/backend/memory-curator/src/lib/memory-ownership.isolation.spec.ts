/**
 * End-to-end ownership isolation (bots phase 2a, B3b part 10). Real migrated
 * SQLite, real `BotMemoryAdmission`, `BotMemoryAccess`, `MemorySearchService`,
 * `MemoryStore`, `MemoryWriterAdapter` and `MemoryOwnerLiveness`.
 *
 * Partitions at W1: A (private, user scope), B (private, workspace scope),
 * C and D (workspace memory W1, shared with the ordinary W1 rows). Ordinary
 * W1 and unowned W2 are the non-bot readers. Every probe goes through the
 * public seams (the access port and the ordinary service/store methods).
 */
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  MemoryOwnershipError,
  type AdmittedBotAccess,
  type MemoryOwnershipErrorCode,
} from '@ptah-extension/memory-contracts';
import {
  SqliteBotRepository,
  type IEmbedder,
} from '@ptah-extension/persistence-sqlite';
import type { MemoryWriteRequest } from '@ptah-extension/platform-core';
import type {
  BotDefinitionV2,
  BotMemoryScope,
  BotScope,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import { BotMemoryAccess } from './bot-memory-access';
import { BotMemoryAdmission } from './bot-memory-admission';
import { MemorySearchService } from './memory-search.service';
import { MemoryStore } from './memory.store';
import { memoryId } from './memory.types';
import { MemoryWriterAdapter } from './memory-writer.adapter';
import { ObservationQueueStore } from './observation-queue.store';
import {
  FIXTURE_NOW,
  FIXTURE_ROOT_W1 as W1,
  FIXTURE_ROOT_W2 as W2,
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
} from './testing/memory-ownership.fixture';

const TERM = 'zebraisolation';
const FP = 'abcdef0123456789';

function makeLogger() {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
}

const embedder = {
  embed: jest.fn(async () => []),
  dim: 384,
} as unknown as IEmbedder;

const vecOff = {
  available: false,
  getStatus: () => ({ available: false }),
  on: () => ({ dispose: () => undefined }),
  refresh: () => undefined,
};

function definition(
  scope: BotScope,
  memoryScope: BotMemoryScope,
): BotDefinitionV2 {
  return {
    schemaVersion: 2,
    id: randomUUID(),
    revision: 1,
    name: 'Bot',
    description: '',
    instructions: 'Help',
    scope,
    runtime: { kind: 'default' },
    memoryScope,
    skills: [],
    toolRequirements: { allow: [], deny: [] },
    triggers: [],
    approvalRules: { mode: 'ask' },
    enabled: false,
    createdAt: 1000,
    updatedAt: 1000,
    archivedAt: null,
    origin: { kind: 'manual' },
  };
}

function write(
  subject: string,
  content: string,
  root: string = W1,
): MemoryWriteRequest {
  return {
    workspaceFingerprint: FP,
    workspaceRoot: root,
    subject,
    content,
    tier: 'recall',
    kind: 'fact',
    pinned: false,
  };
}

async function code(
  fn: () => unknown,
): Promise<MemoryOwnershipErrorCode | 'none'> {
  try {
    await fn();
  } catch (error: unknown) {
    if (error instanceof MemoryOwnershipError) return error.code;
    throw error;
  }
  return 'none';
}

describe('memory ownership isolation (real SQLite, end to end)', () => {
  let fixture: MemoryOwnershipFixture;
  let store: MemoryStore;
  let search: MemorySearchService;
  let writer: MemoryWriterAdapter;
  let admission: BotMemoryAdmission;
  let port: BotMemoryAccess;
  let botA: string;
  let botB: string;
  let botC: string;
  let botD: string;
  let accA1: AdmittedBotAccess;
  let accA2: AdmittedBotAccess;
  let accB: AdmittedBotAccess;
  let accC: AdmittedBotAccess;
  let accD: AdmittedBotAccess;
  /** Ids written through the real seams. */
  let idA1: string;
  let idA2: string;
  let idB: string;
  let idW1: string;
  let idW2: string;
  let idNull: string;

  const snapshot = (id: string): string =>
    JSON.stringify([
      fixture.db.prepare('SELECT * FROM memories WHERE id = ?').get(id),
      fixture.db
        .prepare('SELECT * FROM memory_chunks WHERE memory_id = ? ORDER BY id')
        .all(id),
    ]);

  const admit = (botId: string, root: string): AdmittedBotAccess =>
    admission.admit({ botId, runRoot: root, requested: { root } });

  const hitIds = async (
    p: Promise<{ hits: readonly { memoryId: string }[] }>,
  ) => [...new Set((await p).hits.map((h) => h.memoryId))].sort();

  const indexIds = async (
    p: Promise<{ rows: readonly { id: string }[] }>,
  ): Promise<string[]> => (await p).rows.map((r) => r.id).sort();

  beforeEach(async () => {
    jest.spyOn(Date, 'now').mockReturnValue(FIXTURE_NOW + 1_000);
    const logger = makeLogger();
    fixture = await createMemoryOwnershipFixture({
      logger: logger as unknown as Logger,
      prefix: 'ptah-memory-isolation-',
    });
    const repo = new SqliteBotRepository(fixture.connection, logger);
    const save = (bot: BotDefinitionV2): string => {
      repo.save(bot, null);
      return bot.id;
    };
    botA = save(definition({ kind: 'user' }, { kind: 'private' }));
    botB = save(
      definition({ kind: 'workspace', workspaceRoot: W1 }, { kind: 'private' }),
    );
    botC = save(
      definition(
        { kind: 'workspace', workspaceRoot: W1 },
        { kind: 'workspace', workspaceRoot: W1 },
      ),
    );
    botD = save(
      definition({ kind: 'user' }, { kind: 'workspace', workspaceRoot: W1 }),
    );
    store = new MemoryStore(
      logger as unknown as Logger,
      fixture.connection,
      embedder,
      vecOff as never,
      null,
      fixture.liveness,
    );
    const queue = new ObservationQueueStore(
      logger as unknown as Logger,
      fixture.connection,
    );
    search = new MemorySearchService(
      logger as never,
      fixture.connection as never,
      embedder,
      store,
      queue,
      vecOff as never,
    );
    writer = new MemoryWriterAdapter(store, logger as unknown as Logger);
    admission = new BotMemoryAdmission(
      repo,
      fixture.liveness,
      logger as unknown as Logger,
    );
    port = new BotMemoryAccess(search, store, writer, fixture.liveness);
    accA1 = admit(botA, W1);
    accA2 = admit(botA, W2);
    accB = admit(botB, W1);
    accC = admit(botC, W1);
    accD = admit(botD, W1);

    // Writes through the real seams. Every row shares TERM.
    idA1 = (
      await port.upsertOwned(accA1, write('a1', `${TERM} alpha owned by A`))
    ).id;
    idA2 = (
      await port.upsertOwned(accA2, write('a2', `${TERM} alpha owned by A`, W2))
    ).id;
    idB = (await port.upsertOwned(accB, write('b1', `${TERM} beta owned by B`)))
      .id;
    idW1 = (await writer.upsert(write('w1', `${TERM} ordinary in W1`))).id;
    idW2 = (await writer.upsert(write('w2', `${TERM} ordinary in W2`, W2))).id;
    idNull = fixture.seedMemory({
      id: 'null-root',
      workspaceRoot: null,
      content: `${TERM} no root`,
    });
    fixture.seedChunk({
      id: 'null-root-c',
      memoryId: idNull,
      text: `${TERM} no root`,
    });
    // Chunks for the ones written without chunking, appended through the port.
    await port.appendChunks(accA1, idA1, [
      { text: `${TERM} chunk of A`, ord: 9, tokenCount: 3 },
    ]);
    await port.appendChunks(accB, idB, [
      { text: `${TERM} chunk of B`, ord: 9, tokenCount: 3 },
    ]);
  });

  afterEach(() => {
    fixture.close();
    jest.restoreAllMocks();
  });

  describe('recall: search and searchIndex', () => {
    it('A@W1 sees only its own rows', async () => {
      expect(await hitIds(port.search(accA1, TERM, 20))).toEqual([idA1]);
      expect(
        await indexIds(port.searchIndex(accA1, { query: TERM, topK: 20 })),
      ).toEqual([idA1]);
    });

    it('A@W2 sees only A rows at W2 and never A@W1', async () => {
      expect(await hitIds(port.search(accA2, TERM, 20))).toEqual([idA2]);
    });

    it('B@W1 sees only B rows', async () => {
      expect(await hitIds(port.search(accB, TERM, 20))).toEqual([idB]);
      expect(
        await indexIds(port.searchIndex(accB, { query: TERM, topK: 20 })),
      ).toEqual([idB]);
    });

    it('a request-side workspaceRoot cannot widen the partition', async () => {
      const idx = await port.searchIndex(accA1, {
        query: TERM,
        topK: 20,
        workspaceRoot: W2,
      });
      expect(idx.rows.map((r) => r.id)).toEqual([idA1]);
    });

    it('ordinary W1 and unowned W2 never see any owned row', async () => {
      const w1 = await hitIds(
        search.search(TERM, 20, { kind: 'workspace', root: W1 }),
      );
      const w2 = await hitIds(
        search.search(TERM, 20, { kind: 'workspace', root: W2 }),
      );
      const w1Index = await indexIds(
        search.searchIndex({ query: TERM, topK: 20, workspaceRoot: W1 }),
      );
      const any = await hitIds(
        search.search(TERM, 20, { kind: 'all-workspaces' }),
      );
      const all = JSON.stringify([w1, w2, w1Index, any]);
      for (const owned of [idA1, idA2, idB]) {
        expect(all).not.toContain(owned);
      }
      expect(w1).toContain(idW1);
      expect(w2).toContain(idW2);
    });

    it('workspace-memory bots C and D read the shared W1 rows, not owned ones nor W2', async () => {
      const c = await hitIds(port.search(accC, TERM, 20));
      const d = await hitIds(port.search(accD, TERM, 20));
      expect(c).toEqual([idW1]);
      expect(d).toEqual(c);
      expect(c).not.toContain(idW2);
      expect(c).not.toContain(idNull);
    });

    it('A@W1 -> B@W1 -> A@W1 alternation gives no cross-owner cache hit', async () => {
      const aFirst = await hitIds(port.search(accA1, TERM, 10));
      const bPage = await hitIds(port.search(accB, TERM, 10));
      const aSecond = await hitIds(port.search(accA1, TERM, 10));
      const ordinary = await hitIds(
        search.search(TERM, 10, { kind: 'workspace', root: W1 }),
      );
      const cPage = await hitIds(port.search(accC, TERM, 10));
      expect(aFirst).toEqual([idA1]);
      expect(bPage).toEqual([idB]);
      expect(aSecond).toEqual(aFirst);
      expect(ordinary).toEqual([idW1]);
      expect(cPage).toEqual([idW1]);

      const idxA = await indexIds(port.searchIndex(accA1, { query: TERM }));
      const idxB = await indexIds(port.searchIndex(accB, { query: TERM }));
      const idxA2 = await indexIds(port.searchIndex(accA1, { query: TERM }));
      expect([idxA, idxB, idxA2]).toEqual([[idA1], [idB], [idA1]]);
    });

    it('a write by A is visible to A at once and does not change B or ordinary pages', async () => {
      await port.search(accA1, TERM, 10);
      await port.search(accB, TERM, 10);
      const bBefore = JSON.stringify(await port.search(accB, TERM, 10));
      const wBefore = JSON.stringify(
        await search.search(TERM, 10, { kind: 'workspace', root: W1 }),
      );
      const idNew = (
        await port.upsertOwned(accA1, write('a-new', `${TERM} fresh from A`))
      ).id;
      expect(await hitIds(port.search(accA1, TERM, 10))).toEqual(
        [idA1, idNew].sort(),
      );
      expect(JSON.stringify(await port.search(accB, TERM, 10))).toBe(bBefore);
      expect(
        JSON.stringify(
          await search.search(TERM, 10, { kind: 'workspace', root: W1 }),
        ),
      ).toBe(wBefore);
    });

    it('B write is invisible to A, ordinary and W2 (and vice versa)', async () => {
      const idNew = (
        await port.upsertOwned(accB, write('b-new', `${TERM} fresh from B`))
      ).id;
      expect(await hitIds(port.search(accA1, TERM, 20))).not.toContain(idNew);
      expect(await hitIds(port.search(accA2, TERM, 20))).not.toContain(idNew);
      for (const scope of [
        { kind: 'workspace', root: W1 },
        { kind: 'workspace', root: W2 },
        { kind: 'all-workspaces' },
      ] as const) {
        expect(
          JSON.stringify(await search.search(TERM, 20, scope)),
        ).not.toContain(idNew);
      }
      expect(await hitIds(port.search(accB, TERM, 20))).toContain(idNew);
    });
  });

  describe('id-addressed reads: timeline, getObservations, getById, getChunks', () => {
    it('timeline anchors only inside the partition', async () => {
      expect((await port.timeline(accA1, { anchorId: idA1 })).rows.length).toBe(
        1,
      );
      for (const [acc, foreign] of [
        [accA1, idB],
        [accA1, idA2],
        [accA1, idW1],
        [accB, idA1],
        [accC, idA1],
        [accC, idW2],
        [accC, idNull],
      ] as const) {
        expect(await port.timeline(acc, { anchorId: foreign })).toEqual({
          rows: [],
          anchorIndex: 0,
        });
      }
      for (const owned of [idA1, idA2, idB]) {
        expect(search.timeline({ anchorId: owned })).toEqual(
          search.timeline({ anchorId: 'missing-id' }),
        );
      }
    });

    it('getObservations returns only partition rows for the same ids', async () => {
      const ids = [idA1, idA2, idB, idW1, idW2, idNull, 'missing'];
      const seen = async (acc: AdmittedBotAccess): Promise<string[]> =>
        (await port.getObservations(acc, { ids })).memories
          .map((m) => m.id)
          .sort();
      expect(await seen(accA1)).toEqual([idA1]);
      expect(await seen(accA2)).toEqual([idA2]);
      expect(await seen(accB)).toEqual([idB]);
      expect(await seen(accC)).toEqual([idW1]);
      expect(await seen(accD)).toEqual([idW1]);
      const ordinary = search
        .getObservations({ ids })
        .memories.map((m) => m.id)
        .sort();
      expect(ordinary).toEqual([idW1, idW2, idNull].sort());
    });

    it('a session registered to A is invisible to B and the ordinary path', async () => {
      fixture.seedMemory({
        id: 'sess-a',
        ownerBotId: botA,
        workspaceRoot: W1,
        sessionId: 'session-of-a',
        content: `${TERM} session`,
      });
      fixture.seedQueueRow({
        sessionId: 'session-of-a',
        workspaceRoot: W1,
        ownerBotId: botA,
        actingBotId: botA,
      });
      const req = { ids: ['sess-a'], includeQueueRows: true };
      const a = await port.getObservations(accA1, req);
      expect(a.memories.map((m) => m.id)).toEqual(['sess-a']);
      expect(Object.keys(a.observationsBySession)).toContain('session-of-a');
      for (const other of [
        await port.getObservations(accB, req),
        await port.getObservations(accC, req),
        search.getObservations(req),
      ]) {
        expect(other.memories).toEqual([]);
        expect(JSON.stringify(other.observationsBySession)).not.toContain(
          'session-of-a',
        );
      }
    });

    it('getById and getChunks are partition-bound for every actor', async () => {
      expect(port.getById(accA1, idA1)?.id).toBe(idA1);
      const chunksA = await port.getChunks(accA1, idA1);
      expect(chunksA.length).toBeGreaterThan(0);
      for (const [acc, foreign] of [
        [accB, idA1],
        [accA1, idB],
        [accA1, idA2],
        [accA2, idA1],
        [accC, idA1],
        [accD, idB],
        [accC, idW2],
        [accC, idNull],
        [accA1, idW1],
      ] as const) {
        expect(port.getById(acc, foreign)).toBeNull();
        expect(await port.getChunks(acc, foreign)).toEqual([]);
      }
      expect(await port.getChunks(accA1, 'missing')).toEqual(
        await port.getChunks(accA1, idB),
      );
      // Ordinary path: owned ids are indistinguishable from missing ones.
      for (const owned of [idA1, idA2, idB]) {
        expect(store.getById(memoryId(owned))).toBeNull();
        expect(store.getChunks(memoryId(owned))).toEqual([]);
        expect(await store.getChunksAsync(memoryId(owned))).toEqual([]);
      }
      expect(store.getById(memoryId(idW2))?.id).toBe(idW2);
    });
  });

  describe('mutations never cross partitions', () => {
    it('setPinned, forget and appendChunks on a foreign id change nothing', async () => {
      const before = [idA1, idB, idW1, idW2, idNull].map(snapshot);
      const foreign: Array<[AdmittedBotAccess, string]> = [
        [accB, idA1],
        [accA1, idB],
        [accA1, idA2],
        [accC, idA1],
        [accC, idW2],
        [accC, idNull],
        [accA1, idW1],
      ];
      for (const [acc, id] of foreign) {
        expect(port.setPinned(acc, id, true)).toBe(false);
        port.forget(acc, id);
        expect(
          await port.appendChunks(acc, id, [
            { text: 'x', ord: 99, tokenCount: 3 },
          ]),
        ).toBe('ineligible');
      }
      expect([idA1, idB, idW1, idW2, idNull].map(snapshot)).toEqual(before);
    });

    it('forget of an owned id by the ordinary store changes nothing', () => {
      const before = [idA1, idB].map(snapshot);
      store.forget(memoryId(idA1));
      store.forget(memoryId(idB));
      expect(store.setPinned(memoryId(idA1), true)).toBe(false);
      expect([idA1, idB].map(snapshot)).toEqual(before);
    });

    it('restoreQuarantined of A leaves B, ordinary and workspace quarantine untouched', () => {
      const seedQ = (id: string, owner: string | null, root: string) => {
        fixture.seedMemory({
          id,
          ownerBotId: owner,
          workspaceRoot: root,
          content: `${TERM} q`,
          quarantineReason: 'r',
        });
      };
      seedQ('q-a', botA, W1);
      seedQ('q-b', botB, W1);
      seedQ('q-w', null, W1);
      const bBefore = snapshot('q-b');
      const wBefore = snapshot('q-w');
      const out = port.restoreQuarantined(accA1, { kind: 'all' } as never);
      expect(out.restored).toBe(1);
      expect(snapshot('q-b')).toBe(bBefore);
      expect(snapshot('q-w')).toBe(wBefore);
    });
  });

  describe('upsertOwned collision set (2a.3)', () => {
    it('identical content by A, B and ordinary yields three ids and untouched rows', async () => {
      const req = write('shared-subject', `${TERM} identical content`);
      const a = await port.upsertOwned(accA1, req);
      const snapA = snapshot(a.id);
      const b = await port.upsertOwned(accB, req);
      const snapAfterB = snapshot(a.id);
      const o = await writer.upsert(req);
      expect(new Set([a.id, b.id, o.id]).size).toBe(3);
      expect(snapshot(a.id)).toBe(snapA);
      expect(snapAfterB).toBe(snapA);
      const snapB = snapshot(b.id);
      const snapO = snapshot(o.id);
      const ownerOf = (id: string): unknown =>
        (
          fixture.db
            .prepare('SELECT owner_bot_id AS o FROM memories WHERE id = ?')
            .get(id) as { o: string | null }
        ).o;
      expect(ownerOf(a.id)).toBe(botA);
      expect(ownerOf(b.id)).toBe(botB);
      expect(ownerOf(o.id)).toBeNull();

      // Re-upserting the same request: each is unchanged, with its own id.
      expect(await port.upsertOwned(accA1, req)).toEqual({
        status: 'unchanged',
        id: a.id,
      });
      expect(await port.upsertOwned(accB, req)).toEqual({
        status: 'unchanged',
        id: b.id,
      });
      expect((await writer.upsert(req)).status).toBe('unchanged');
      // Changing A's content replaces only A's row.
      const changed = await port.upsertOwned(
        accA1,
        write('shared-subject', `${TERM} A changed it`),
      );
      expect(changed.status).toBe('replaced');
      expect(snapshot(b.id)).toBe(snapB);
      expect(snapshot(o.id)).toBe(snapO);
      // An ordinary change replaces only the ordinary row.
      await writer.upsert(write('shared-subject', `${TERM} ordinary changed`));
      expect(snapshot(b.id)).toBe(snapB);
      expect(ownerOf(changed.id)).toBe(botA);
    });

    it('same subject at another root and by a workspace bot stays separate', async () => {
      const req = write('shared-subject-2', `${TERM} identical content`);
      const a1 = await port.upsertOwned(accA1, req);
      const a2 = await port.upsertOwned(
        accA2,
        write('shared-subject-2', `${TERM} identical content`, W2),
      );
      const c = await port.upsertOwned(accC, req);
      const o = await writer.upsert(req);
      expect(new Set([a1.id, a2.id, c.id]).size).toBe(3);
      // C writes workspace memory: the same rows the ordinary W1 path matches.
      const snapA1 = snapshot(a1.id);
      const snapA2 = snapshot(a2.id);
      await writer.upsert(write('shared-subject-2', `${TERM} ordinary v2`));
      expect(snapshot(a1.id)).toBe(snapA1);
      expect(snapshot(a2.id)).toBe(snapA2);
      expect(o.id).toBeDefined();
    });
  });

  describe('recordUse', () => {
    const hits = (id: string): unknown =>
      fixture.db
        .prepare('SELECT hits, last_used_at FROM memories WHERE id = ?')
        .get(id);

    it('with foreign ids changes nothing; with own ids it records', () => {
      const before = [idB, idA2, idW1, idW2, idNull].map(snapshot);
      port.recordUse(accA1, [idB, idA2, idW1, idW2, idNull, 'missing']);
      expect([idB, idA2, idW1, idW2, idNull].map(snapshot)).toEqual(before);

      const own = snapshot(idA1);
      port.recordUse(accA1, [idA1]);
      expect(snapshot(idA1)).not.toBe(own);
    });

    it('ordinary recordUse on owned ids changes nothing', () => {
      const before = [idA1, idA2, idB].map(snapshot);
      store.recordUse([idA1, idA2, idB]);
      expect([idA1, idA2, idB].map(snapshot)).toEqual(before);
      expect(hits(idA1)).toBeDefined();
    });

    it('workspace bot C cannot touch W2, NULL-root or owned ids', () => {
      const ids = [idW2, idNull, idA1, idB];
      const before = ids.map(snapshot);
      port.recordUse(accC, ids);
      expect(ids.map(snapshot)).toEqual(before);
    });
  });

  describe('liveness: tombstoned owner', () => {
    it('serves nothing from a warm cache and refuses every method', async () => {
      // Warm the caches of A.
      await port.search(accA1, TERM, 10);
      await port.searchIndex(accA1, { query: TERM });
      await port.listSnapshot(accA1, 10);
      expect(port.getById(accA1, idA1)?.id).toBe(idA1);

      fixture.tombstoneOnSecondConnection(botA, 'keep');

      const calls: Array<() => unknown> = [
        () => port.search(accA1, TERM, 10),
        () => port.searchIndex(accA1, { query: TERM }),
        () => port.timeline(accA1, { anchorId: idA1 }),
        () => port.getObservations(accA1, { ids: [idA1] }),
        () => port.listSnapshot(accA1, 10),
        () => port.listAll(accA1),
        () => port.getRevision(accA1),
        () => port.getById(accA1, idA1),
        () => port.getChunks(accA1, idA1),
        () => port.setPinned(accA1, idA1, true),
        () => port.forget(accA1, idA1),
        () =>
          port.appendChunks(accA1, idA1, [
            { text: 'x', ord: 1, tokenCount: 3 },
          ]),
        () => port.recordUse(accA1, [idA1]),
        () => port.upsertOwned(accA1, write('late', `${TERM} late`)),
      ];
      for (const call of calls) {
        expect(await code(call)).toBe('OWNER_NOT_LIVE');
      }
      expect(await code(() => admit(botA, W1))).toBe('OWNER_NOT_LIVE');
      // The other partitions keep working.
      expect(await hitIds(port.search(accB, TERM, 10))).toEqual([idB]);
      expect(
        await hitIds(search.search(TERM, 10, { kind: 'workspace', root: W1 })),
      ).toEqual([idW1]);
    });
  });
});
