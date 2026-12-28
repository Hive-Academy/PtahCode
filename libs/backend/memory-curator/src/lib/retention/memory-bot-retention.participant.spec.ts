import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  IEmbedder,
  VecStatusService,
} from '@ptah-extension/persistence-sqlite';
import { SqliteBotRepository } from '@ptah-extension/persistence-sqlite';
import { BotApplicationService } from '@ptah-extension/bots';
import type { BotDefinitionV2 } from '@ptah-extension/shared';
import { MemoryOwnershipError } from '@ptah-extension/memory-contracts';
import {
  createMemoryOwnershipFixture,
  FIXTURE_ROOT_W1,
  type MemoryOwnershipFixture,
} from '../testing/memory-ownership.fixture';
import { ReembedCoordinator } from '../reembed-coordinator';
import { MemoryStore } from '../memory.store';
import { MemoryLifecycleStore } from './memory-lifecycle.store';
import { MemoryBotRetentionParticipant } from './memory-bot-retention.participant';
import {
  migrationSql,
  openRetentionTestDb,
  removeRetentionTempDirs,
  type RetentionTestDb,
} from './retention-sqlite.test-support';

const BOT_A = '00000000-0000-4000-8000-00000000000a';
const BOT_B = '00000000-0000-4000-8000-00000000000b';
const BOT_C = '00000000-0000-4000-8000-00000000000c';
const ROOT_1 = '/w/one';
const ROOT_2 = '/w/two';
const PURGE = { memory: 'purge', history: 'keep' } as const;
const KEEP = { memory: 'keep', history: 'keep' } as const;

function logger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

type Raw = RetentionTestDb['raw'];

interface MemorySeed {
  readonly id: string;
  readonly owner: string | null;
  readonly root?: string | null;
  readonly vec?: boolean;
  readonly concept?: string;
}

/** One memory with one chunk (owned FTS when owned), optional vec row and concept. */
function seedMemoryRow(raw: Raw, seed: MemorySeed): void {
  raw
    .prepare(
      `INSERT INTO memories (
         id, session_id, workspace_root, tier, kind, subject, content,
         source_message_ids, salience, decay_rate, hits, pinned,
         created_at, updated_at, last_used_at, expires_at,
         type, concepts_json, files_json, archived_at, owner_bot_id
       ) VALUES (?, NULL, ?, 'recall', 'fact', NULL, ?, '[]', 0.6, 0.01, 0, 0,
         1, 1, 1, NULL, 'discovery', '[]', '[]', NULL, ?)`,
    )
    .run(seed.id, seed.root ?? ROOT_1, `content ${seed.id}`, seed.owner);
  raw
    .prepare(
      `INSERT INTO memory_chunks (id, memory_id, ord, text, token_count, created_at, owned)
       VALUES (?, ?, 0, ?, 1, 1, ?)`,
    )
    .run(
      `${seed.id}-chunk`,
      seed.id,
      `chunk ${seed.id}`,
      seed.owner === null ? 0 : 1,
    );
  if (seed.vec !== false) {
    const row = raw
      .prepare('SELECT rowid FROM memory_chunks WHERE id = ?')
      .get(`${seed.id}-chunk`) as { rowid: number };
    raw
      .prepare('INSERT INTO memory_chunks_vec(rowid, embedding) VALUES (?, ?)')
      .run(BigInt(row.rowid), Buffer.from(new Float32Array(384).buffer));
  }
  if (seed.concept !== undefined) {
    raw
      .prepare(
        'INSERT INTO memory_concepts_fts(memory_id, concept) VALUES (?, ?)',
      )
      .run(seed.id, seed.concept);
  }
}

function seedQueueRow(
  raw: Raw,
  owner: string | null,
  acting: string | null,
  root: string | null = ROOT_1,
): void {
  raw
    .prepare(
      `INSERT INTO observation_queue
         (session_id, workspace_root, kind, captured_at, owner_bot_id, acting_bot_id)
       VALUES ('s', ?, 'tool-use', 1, ?, ?)`,
    )
    .run(root, owner, acting);
}

function count(raw: Raw, sql: string, ...params: unknown[]): number {
  const row = raw.prepare(sql).get(...params) as { n: number | bigint };
  return Number(row.n);
}

function memoryIds(raw: Raw): string[] {
  return (
    raw.prepare('SELECT id FROM memories ORDER BY id').all() as Array<{
      id: string;
    }>
  ).map((row) => row.id);
}

function queuePairs(raw: Raw): Array<[string | null, string | null]> {
  return (
    raw
      .prepare(
        'SELECT owner_bot_id AS o, acting_bot_id AS a FROM observation_queue ORDER BY id',
      )
      .all() as Array<{ o: string | null; a: string | null }>
  ).map((row) => [row.o, row.a]);
}

/** Every stored row the purge may touch, for exact before/after comparison. */
function storageSnapshot(raw: Raw): unknown {
  const all = (sql: string): unknown => raw.prepare(sql).all();
  return {
    memories: all('SELECT * FROM memories ORDER BY id'),
    chunks: all('SELECT rowid, * FROM memory_chunks ORDER BY id'),
    owned: all(
      'SELECT rowid, text FROM memory_chunks_owned_fts ORDER BY rowid',
    ),
    concepts: all(
      'SELECT memory_id, concept FROM memory_concepts_fts ORDER BY memory_id',
    ),
    vec: all('SELECT rowid FROM memory_chunks_vec_rowids ORDER BY rowid'),
    queue: all('SELECT * FROM observation_queue ORDER BY id'),
  };
}

describe('MemoryBotRetentionParticipant (unit, real SQLite 0088)', () => {
  let t: RetentionTestDb;
  let vecAvailable: boolean;
  let liveness: { assertAvailable: jest.Mock };
  let counters: { markPartitionsChanged: jest.Mock };
  let participant: MemoryBotRetentionParticipant;

  function build(options: { vec?: boolean } = {}): void {
    t = openRetentionTestDb({ memorySchema: true, vec: options.vec ?? true });
    vecAvailable = options.vec ?? true;
    liveness = { assertAvailable: jest.fn() };
    counters = { markPartitionsChanged: jest.fn() };
    const lifecycle = new MemoryLifecycleStore(logger(), t.connection, {
      get available() {
        return vecAvailable;
      },
    } as VecStatusService);
    participant = new MemoryBotRetentionParticipant(
      liveness,
      t.connection,
      lifecycle,
      counters,
    );
  }

  function inTx<T>(run: () => T): T {
    t.raw.exec('BEGIN IMMEDIATE');
    try {
      const out = run();
      t.raw.exec('COMMIT');
      return out;
    } catch (error: unknown) {
      t.raw.exec('ROLLBACK');
      throw error;
    }
  }

  const purge = (botId: string) =>
    inTx(() => participant.applyInTransaction(botId, PURGE));

  function seedSelectorFixture(): void {
    seedMemoryRow(t.raw, { id: 'm-aa', owner: BOT_A });
    seedMemoryRow(t.raw, { id: 'm-ab', owner: BOT_A, root: ROOT_2 });
    seedMemoryRow(t.raw, { id: 'm-un', owner: null });
    seedMemoryRow(t.raw, { id: 'm-bb', owner: BOT_B });
    seedQueueRow(t.raw, BOT_A, BOT_A);
    seedQueueRow(t.raw, BOT_A, null);
    seedQueueRow(t.raw, null, BOT_C);
    seedQueueRow(t.raw, null, null);
    seedQueueRow(t.raw, BOT_B, BOT_B);
  }

  afterEach(() => t.close());
  afterAll(() => removeRetentionTempDirs());

  describe('inspect', () => {
    beforeEach(() => build());

    it('counts only the bot owned memories and reports no history or work', () => {
      seedSelectorFixture();
      expect(participant.inspect({ id: BOT_A } as never)).toEqual({
        memory: 2,
        history: 0,
        activeWork: false,
        supported: true,
      });
      expect(participant.inspect({ id: BOT_C } as never)).toMatchObject({
        memory: 0,
        supported: true,
      });
      expect(participant.ownsMemory).toBe(true);
    });

    it('reports supported=false when the availability gate is incomplete', async () => {
      liveness.assertAvailable.mockImplementation(() => {
        throw new MemoryOwnershipError('MEMORY_UNAVAILABLE', 'gate incomplete');
      });
      expect(participant.inspect({ id: BOT_A } as never)).toEqual({
        memory: 0,
        history: 0,
        activeWork: false,
        supported: false,
      });
    });

    it('rethrows any other availability error', () => {
      liveness.assertAvailable.mockImplementation(() => {
        throw new Error('boom');
      });
      expect(() => participant.inspect({ id: BOT_A } as never)).toThrow('boom');
    });

    it.each(['', '   '])(
      'refuses a blank bot id %j with OWNER_CONTEXT_MISSING',
      (id) => {
        const before = t.issued.length;
        expect(() => participant.inspect({ id } as never)).toThrow(
          expect.objectContaining({ code: 'OWNER_CONTEXT_MISSING' }),
        );
        expect(t.issued).toHaveLength(before);
      },
    );
  });

  describe('keep', () => {
    beforeEach(() => build());

    it('removes nothing and returns no post-commit step', () => {
      seedSelectorFixture();
      const before = storageSnapshot(t.raw);
      const issued = t.issued.length;
      const result = inTx(() => participant.applyInTransaction(BOT_A, KEEP));
      expect(result).toEqual({ memoryRemoved: 0 });
      expect(t.issued).toHaveLength(issued);
      expect(storageSnapshot(t.raw)).toEqual(before);
    });
  });

  describe('purge selector', () => {
    beforeEach(() => build());

    it('purge A removes exactly the owner=A memories and queue rows', () => {
      seedSelectorFixture();
      const result = purge(BOT_A);
      expect(result.memoryRemoved).toBe(2);
      expect(memoryIds(t.raw)).toEqual(['m-bb', 'm-un']);
      // (A,A) and (A,NULL) gone; (NULL,C), (NULL,NULL), (B,B) remain.
      expect(queuePairs(t.raw)).toEqual([
        [null, BOT_C],
        [null, null],
        [BOT_B, BOT_B],
      ]);
    });

    it('purge C (acting only) removes nothing', () => {
      seedSelectorFixture();
      const before = storageSnapshot(t.raw);
      const result = purge(BOT_C);
      expect(result).toEqual({ memoryRemoved: 0 });
      expect(result.afterCommit).toBeUndefined();
      expect(storageSnapshot(t.raw)).toEqual(before);
      expect(counters.markPartitionsChanged).not.toHaveBeenCalled();
    });

    it('removes chunks, owned FTS, concepts and vec rows of the bot only', () => {
      seedMemoryRow(t.raw, { id: 'a1', owner: BOT_A, concept: 'alpha' });
      seedMemoryRow(t.raw, { id: 'b1', owner: BOT_B, concept: 'beta' });
      seedMemoryRow(t.raw, { id: 'u1', owner: null, concept: 'gamma' });
      const docsize = count(
        t.raw,
        'SELECT COUNT(*) AS n FROM memory_chunks_fts_docsize',
      );
      const aRowid = (
        t.raw
          .prepare('SELECT rowid FROM memory_chunks WHERE memory_id = ?')
          .get('a1') as { rowid: number }
      ).rowid;
      purge(BOT_A);
      expect(
        count(
          t.raw,
          'SELECT COUNT(*) AS n FROM memory_chunks WHERE memory_id = ?',
          'a1',
        ),
      ).toBe(0);
      expect(
        count(
          t.raw,
          'SELECT COUNT(*) AS n FROM memory_chunks_owned_fts WHERE rowid = ?',
          aRowid,
        ),
      ).toBe(0);
      expect(
        count(
          t.raw,
          'SELECT COUNT(*) AS n FROM memory_concepts_fts WHERE memory_id = ?',
          'a1',
        ),
      ).toBe(0);
      expect(
        count(
          t.raw,
          'SELECT COUNT(*) AS n FROM memory_chunks_vec_rowids WHERE rowid = ?',
          aRowid,
        ),
      ).toBe(0);
      expect(memoryIds(t.raw)).toEqual(['b1', 'u1']);
      expect(count(t.raw, 'SELECT COUNT(*) AS n FROM memory_chunks')).toBe(2);
      expect(
        count(t.raw, 'SELECT COUNT(*) AS n FROM memory_chunks_owned_fts'),
      ).toBe(1);
      expect(
        count(t.raw, 'SELECT COUNT(*) AS n FROM memory_concepts_fts'),
      ).toBe(2);
      expect(
        count(t.raw, 'SELECT COUNT(*) AS n FROM memory_chunks_vec_rowids'),
      ).toBe(2);
      expect(
        count(t.raw, 'SELECT COUNT(*) AS n FROM memory_chunks_fts_docsize'),
      ).toBe(docsize);
    });

    it.each(['', '  ', undefined, null])(
      'refuses a blank bot id %j before any statement',
      (id) => {
        const before = t.issued.length;
        t.raw.exec('BEGIN IMMEDIATE');
        try {
          expect(() =>
            participant.applyInTransaction(id as never, PURGE),
          ).toThrow(expect.objectContaining({ code: 'OWNER_CONTEXT_MISSING' }));
        } finally {
          t.raw.exec('ROLLBACK');
        }
        expect(t.issued).toHaveLength(before);
        expect(liveness.assertAvailable).not.toHaveBeenCalled();
      },
    );

    it('refuses MEMORY_UNAVAILABLE outside a transaction and deletes nothing', () => {
      seedSelectorFixture();
      const before = storageSnapshot(t.raw);
      expect(() => participant.applyInTransaction(BOT_A, PURGE)).toThrow(
        expect.objectContaining({ code: 'MEMORY_UNAVAILABLE' }),
      );
      expect(storageSnapshot(t.raw)).toEqual(before);
    });

    it('propagates a closed availability gate before touching rows', () => {
      seedSelectorFixture();
      const before = storageSnapshot(t.raw);
      liveness.assertAvailable.mockImplementation(() => {
        throw new Error('gate closed');
      });
      expect(() => purge(BOT_A)).toThrow('gate closed');
      expect(storageSnapshot(t.raw)).toEqual(before);
    });
  });

  describe('afterCommit', () => {
    beforeEach(() => build());

    it('bumps only the purged [botId, root] counters, once per root', () => {
      seedSelectorFixture();
      const result = purge(BOT_A);
      expect(counters.markPartitionsChanged).not.toHaveBeenCalled();
      result.afterCommit?.();
      expect(counters.markPartitionsChanged).toHaveBeenCalledTimes(1);
      const changes = counters.markPartitionsChanged.mock.calls[0][0] as Array<{
        ownerBotId: string | null;
        root: string | null;
      }>;
      expect(
        [...changes].sort((x, y) => `${x.root}`.localeCompare(`${y.root}`)),
      ).toEqual([
        { ownerBotId: BOT_A, root: ROOT_1 },
        { ownerBotId: BOT_A, root: ROOT_2 },
      ]);
    });
  });

  describe('vec unavailable', () => {
    function degrade(): void {
      t.reopenWithoutVec();
      vecAvailable = false;
    }

    beforeEach(() => build());

    it('refuses MEMORY_UNAVAILABLE and leaves every row when the bot owns memory', () => {
      seedSelectorFixture();
      const before = storageSnapshot(t.raw);
      degrade();
      expect(() => purge(BOT_A)).toThrow(
        expect.objectContaining({ code: 'MEMORY_UNAVAILABLE' }),
      );
      t.reopenWithoutVec();
      expect(storageSnapshot(t.raw)).toEqual(before);
    });

    it('still allows keep and a purge of a bot owning no memory', () => {
      seedSelectorFixture();
      degrade();
      expect(inTx(() => participant.applyInTransaction(BOT_A, KEEP))).toEqual({
        memoryRemoved: 0,
      });
      expect(purge(BOT_C)).toEqual({ memoryRemoved: 0 });
    });

    it('rolls everything back when the vec trigger fails mid-purge despite an available status', () => {
      seedSelectorFixture();
      t.reopenWithoutVec();
      vecAvailable = true; // wrong status: the guard passes, the trigger throws
      const before = storageSnapshot(t.raw);
      expect(() => purge(BOT_A)).toThrow();
      expect(storageSnapshot(t.raw)).toEqual(before);
      expect(counters.markPartitionsChanged).not.toHaveBeenCalled();
    });
  });

  describe('vec deferred (never loaded)', () => {
    beforeEach(() => build({ vec: false }));

    it('purges without the vec guard refusing', () => {
      seedMemoryRow(t.raw, { id: 'a1', owner: BOT_A, vec: false });
      seedMemoryRow(t.raw, { id: 'b1', owner: BOT_B, vec: false });
      expect(purge(BOT_A).memoryRemoved).toBe(1);
      expect(memoryIds(t.raw)).toEqual(['b1']);
    });
  });

  describe('a vector rebuild racing the purge', () => {
    beforeEach(() => build());

    async function pausedRebuild() {
      // The retention harness only runs migrations through ownership.
      t.raw.exec(migrationSql(13));
      t.raw.exec(migrationSql(77));
      t.raw.exec(migrationSql(98));
      t.raw.exec(`
        CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY);
        INSERT INTO schema_migrations VALUES (7),(13),(19),(98);
        CREATE TABLE schema_migrations_vec_pending(version INTEGER PRIMARY KEY);
      `);
      let release!: () => void;
      let parked!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const started = new Promise<void>((resolve) => {
        parked = resolve;
      });
      const embedder: IEmbedder = {
        dim: 384,
        modelId: 'test',
        dispose: async () => undefined,
        embed: async (texts) => {
          parked();
          await gate;
          return texts.map((text) =>
            new Float32Array(384).fill(text === 'chunk m-new' ? 1 : 0.5),
          );
        },
      };
      const vec = { available: true };
      const coordinator = new ReembedCoordinator(
        logger(),
        t.connection,
        embedder,
        vec,
      );
      const store = new MemoryStore(
        logger(),
        t.connection,
        embedder,
        vec,
        null,
        null,
        coordinator,
      );
      const done = store.rebuildIndex().finally(() => coordinator.dispose());
      await Promise.race([started, done]);
      return { done, release };
    }

    const rowidOf = (chunkId: string): number =>
      Number(
        (
          t.raw
            .prepare('SELECT rowid FROM memory_chunks WHERE id = ?')
            .get(chunkId) as { rowid: number | bigint }
        ).rowid,
      );

    const vecRowids = (): number[] =>
      (
        t.raw
          .prepare(
            'SELECT rowid FROM memory_chunks_vec_1_rowids ORDER BY rowid',
          )
          .all() as Array<{ rowid: number | bigint }>
      ).map((row) => Number(row.rowid));

    it('does not recreate the vector of a chunk purged while embedding', async () => {
      seedMemoryRow(t.raw, { id: 'm-un', owner: null });
      seedMemoryRow(t.raw, { id: 'm-aa', owner: BOT_A });
      const ordinaryRowid = rowidOf('m-un-chunk');
      const privateRowid = rowidOf('m-aa-chunk');

      const rebuild = await pausedRebuild();
      expect(purge(BOT_A).memoryRemoved).toBe(1);
      rebuild.release();

      await expect(rebuild.done).resolves.toMatchObject({ rebuiltVec: true });
      expect(vecRowids()).toEqual([ordinaryRowid]);
      expect(vecRowids()).not.toContain(privateRowid);
    });

    it('does not give a purged chunk vector to a new chunk that reuses its rowid', async () => {
      seedMemoryRow(t.raw, { id: 'm-un', owner: null });
      seedMemoryRow(t.raw, { id: 'm-aa', owner: BOT_A });
      const privateRowid = rowidOf('m-aa-chunk');

      const rebuild = await pausedRebuild();
      expect(purge(BOT_A).memoryRemoved).toBe(1);
      // The purged chunk held the highest rowid, so SQLite hands it out again.
      seedMemoryRow(t.raw, { id: 'm-new', owner: null, vec: false });
      expect(rowidOf('m-new-chunk')).toBe(privateRowid);
      rebuild.release();

      await rebuild.done;
      // The stale page rolls back. The new occupant gets a fresh embedding.
      const row = t.raw
        .prepare('SELECT embedding FROM memory_chunks_vec_1 WHERE rowid=?')
        .get(BigInt(privateRowid)) as { embedding: Uint8Array };
      expect(Buffer.from(row.embedding).readFloatLE()).toBe(1);
    });
  });

  describe('rollback inside the transaction', () => {
    beforeEach(() => build());

    it('restores the memories when the queue delete fails after the memory delete', () => {
      seedSelectorFixture();
      t.raw.exec(
        `CREATE TRIGGER inject_queue_failure BEFORE DELETE ON observation_queue
         BEGIN SELECT RAISE(ABORT, 'injected'); END`,
      );
      const before = storageSnapshot(t.raw);
      expect(() => purge(BOT_A)).toThrow(/injected/);
      expect(storageSnapshot(t.raw)).toEqual(before);
    });
  });
});

describe('MemoryBotRetentionParticipant through the real BotApplicationService delete', () => {
  let fixture: MemoryOwnershipFixture;
  let repo: SqliteBotRepository;
  let afterCommitState: boolean[];
  let markChanged: jest.Mock;

  beforeEach(async () => {
    fixture = await createMemoryOwnershipFixture({ logger: logger() });
    repo = new SqliteBotRepository(fixture.connection, logger());
    repo.configure({ now: () => 4000 });
    afterCommitState = [];
    markChanged = jest.fn(() => {
      afterCommitState.push(fixture.db.inTransaction);
    });
  });
  afterEach(() => fixture.close());

  function definition(): BotDefinitionV2 {
    return {
      schemaVersion: 2,
      id: randomUUID(),
      revision: 1,
      name: 'Reviewer',
      description: '',
      instructions: 'Review carefully',
      scope: { kind: 'workspace', workspaceRoot: FIXTURE_ROOT_W1 },
      runtime: { kind: 'default' },
      memoryScope: { kind: 'private' },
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

  function service(): BotApplicationService {
    const lifecycle = new MemoryLifecycleStore(logger(), fixture.connection, {
      available: true,
    } as VecStatusService);
    const participant = new MemoryBotRetentionParticipant(
      fixture.liveness,
      fixture.connection,
      lifecycle,
      { markPartitionsChanged: markChanged },
    );
    return new BotApplicationService({
      repository: repo,
      retentionParticipants: [participant],
      now: () => 4000,
      workspaceAuthorization: { authorize: async () => FIXTURE_ROOT_W1 },
      sourceReader: { read: async () => ({ items: [], diagnostics: [] }) },
      catalog: {
        read: async () => ({
          status: 'available',
          mainProviders: [],
          lanes: [],
          skills: [],
          toolIds: [],
          diagnostics: [],
        }),
      },
    });
  }

  function seedBotWithMemory(): BotDefinitionV2 {
    const bot = definition();
    repo.save(bot, null);
    fixture.seedMemory({ id: 'owned-1', ownerBotId: bot.id });
    fixture.seedChunk({
      id: 'owned-1-c',
      memoryId: 'owned-1',
      text: 'owned one',
    });
    fixture.seedMemory({ id: 'ordinary-1', ownerBotId: null });
    fixture.seedQueueRow({ sessionId: 's', ownerBotId: bot.id });
    fixture.seedQueueRow({ sessionId: 's', actingBotId: bot.id });
    return bot;
  }

  const ownedCount = (botId: string): number =>
    count(
      fixture.connection.db as never,
      'SELECT COUNT(*) AS n FROM memories WHERE owner_bot_id = ?',
      botId,
    );

  function rawLike() {
    return fixture.connection.db as unknown as Raw;
  }

  function botsSnapshot(): unknown {
    return rawLike().prepare('SELECT * FROM bots ORDER BY id').all();
  }

  it.each([
    { memory: 'keep', history: 'keep' },
    { memory: 'keep', history: 'purge' },
    { memory: 'purge', history: 'keep' },
    { memory: 'purge', history: 'purge' },
  ] as const)('deletes with %j', async (retention) => {
    const bot = seedBotWithMemory();
    const result = await service().delete(
      { id: bot.id, expectedRevision: 1, retention },
      FIXTURE_ROOT_W1,
    );
    const purged = retention.memory === 'purge';
    expect(result).toMatchObject({
      tombstoned: true,
      removed: { memory: purged ? 1 : 0 },
    });
    expect(ownedCount(bot.id)).toBe(purged ? 0 : 1);
    expect(
      count(
        rawLike(),
        "SELECT COUNT(*) AS n FROM memories WHERE id = 'ordinary-1'",
      ),
    ).toBe(1);
    // The acting-only queue row is never selected; the owned one goes with a purge.
    expect(
      count(rawLike(), 'SELECT COUNT(*) AS n FROM observation_queue'),
    ).toBe(purged ? 1 : 2);
    expect(markChanged).toHaveBeenCalledTimes(purged ? 1 : 0);
  });

  it('calls afterCommit with the transaction closed and bumps the purged partition', async () => {
    const bot = seedBotWithMemory();
    await service().delete(
      { id: bot.id, expectedRevision: 1, retention: PURGE },
      FIXTURE_ROOT_W1,
    );
    expect(afterCommitState).toEqual([false]);
    expect(markChanged).toHaveBeenCalledWith([
      { ownerBotId: bot.id, root: null },
    ]);
  });

  it('refuses BOT_RETENTION_UNAVAILABLE and changes nothing while the gate is incomplete', async () => {
    const bot = seedBotWithMemory();
    const bots = botsSnapshot();
    fixture.gate.registrationComplete = false;
    for (const memory of ['keep', 'purge'] as const)
      await expect(
        service().delete(
          {
            id: bot.id,
            expectedRevision: 1,
            retention: { memory, history: 'keep' },
          },
          FIXTURE_ROOT_W1,
        ),
      ).rejects.toMatchObject({ code: 'BOT_RETENTION_UNAVAILABLE' });
    expect(botsSnapshot()).toEqual(bots);
    expect(ownedCount(bot.id)).toBe(1);
    expect(markChanged).not.toHaveBeenCalled();
  });

  it('rolls back tombstone and memories when the hook throws after its first delete', async () => {
    const bot = seedBotWithMemory();
    rawLike().exec(
      `CREATE TRIGGER inject_queue_failure BEFORE DELETE ON observation_queue
       BEGIN SELECT RAISE(ABORT, 'injected'); END`,
    );
    const bots = botsSnapshot();
    await expect(
      service().delete(
        { id: bot.id, expectedRevision: 1, retention: PURGE },
        FIXTURE_ROOT_W1,
      ),
    ).rejects.toMatchObject({ code: 'BOT_RETENTION_UNAVAILABLE' });
    expect(botsSnapshot()).toEqual(bots);
    expect(ownedCount(bot.id)).toBe(1);
    expect(
      count(
        rawLike(),
        'SELECT COUNT(*) AS n FROM memory_chunks WHERE memory_id = ?',
        'owned-1',
      ),
    ).toBe(1);
    expect(markChanged).not.toHaveBeenCalled();
  });

  it('restores purged rows when the tombstone step fails after the hook succeeded', async () => {
    const bot = seedBotWithMemory();
    // Revision race injected by the purge itself: the tombstone UPDATE then matches no row.
    rawLike().exec(
      `CREATE TRIGGER inject_revision_race AFTER DELETE ON memories
       BEGIN UPDATE bots SET revision = revision + 1 WHERE id = OLD.owner_bot_id; END`,
    );
    const bots = botsSnapshot();
    await expect(
      service().delete(
        { id: bot.id, expectedRevision: 1, retention: PURGE },
        FIXTURE_ROOT_W1,
      ),
    ).rejects.toMatchObject({ code: 'BOT_REVISION_CONFLICT' });
    expect(botsSnapshot()).toEqual(bots);
    expect(ownedCount(bot.id)).toBe(1);
    expect(
      count(
        rawLike(),
        'SELECT COUNT(*) AS n FROM observation_queue WHERE owner_bot_id = ?',
        bot.id,
      ),
    ).toBe(1);
    expect(markChanged).not.toHaveBeenCalled();
  });
});
