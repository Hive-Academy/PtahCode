import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import {
  MIGRATIONS,
  SqliteBotRepository,
  SqliteBotRunRepository,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import {
  BotDefinitionSchema,
  type BotDefinition,
  type BotDefinitionV2,
  type BotScope,
} from '@ptah-extension/shared';

import {
  BotApplicationService,
  type BotRetentionParticipant,
} from './bot-application.service';
import { BotRunRetentionParticipant } from './bot-run-retention';
import { applyDelegationMigration } from './bot-run-schema.test-support';

const scope: BotScope = { kind: 'workspace', workspaceRoot: 'C:\\Project' };
const root = 'C:\\Project';
function parameter(input: unknown): SQLInputValue {
  if (
    input === null ||
    typeof input === 'string' ||
    typeof input === 'number' ||
    typeof input === 'bigint' ||
    input instanceof Uint8Array
  )
    return input;
  throw new Error('Unexpected SQLite parameter');
}
function open() {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON');
  const migration = MIGRATIONS.find((entry) => entry.version === 84);
  if (!migration?.sql) throw new Error('Bots migration missing');
  raw.exec(migration.sql);
  const db: SqliteDatabase = {
    exec: (text) => raw.exec(text),
    prepare: (text) => {
      const stmt = raw.prepare(text);
      return {
        run: (...params: unknown[]) => {
          const result = stmt.run(...params.map(parameter));
          return {
            changes: Number(result.changes),
            lastInsertRowid: result.lastInsertRowid,
          };
        },
        get: (...params: unknown[]) => stmt.get(...params.map(parameter)),
        all: (...params: unknown[]) => stmt.all(...params.map(parameter)),
        iterate: function* (...params: unknown[]) {
          yield* stmt.iterate(...params.map(parameter));
        },
      };
    },
    pragma: (text) => raw.exec(`PRAGMA ${text}`),
    close: () => raw.close(),
    get open() {
      return raw.isOpen;
    },
    get inTransaction() {
      return raw.isTransaction;
    },
    transaction: (fn) => fn,
  };
  const repo = new SqliteBotRepository({ db }, { debug: jest.fn() });
  repo.configure({ now: () => 4000 });
  return { raw, repo };
}
function definition(): BotDefinitionV2 {
  return {
    schemaVersion: 2,
    id: randomUUID(),
    revision: 1,
    name: 'Reviewer',
    description: '',
    instructions: 'Review carefully',
    scope,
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
function application(
  repo: SqliteBotRepository,
  participants: readonly BotRetentionParticipant[] = [],
) {
  return new BotApplicationService({
    repository: repo,
    retentionParticipants: participants,
    now: () => 4000,
    workspaceAuthorization: { authorize: async () => root },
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
/**
 * A memory owner over a stand-in table on the bot repository's connection, so
 * its purge shares the real tombstone transaction.
 */
function memoryOwner(
  raw: DatabaseSync,
  options: {
    supported?: boolean;
    history?: number;
    beforeReturn?: (botId: string) => void;
  } = {},
) {
  raw.exec(
    'CREATE TABLE IF NOT EXISTS fake_memory (id INTEGER PRIMARY KEY, owner TEXT)',
  );
  const afterCommit = jest.fn();
  const participant: BotRetentionParticipant = {
    ownsMemory: true,
    inspect: (bot) => ({
      memory: Number(
        (
          raw
            .prepare('SELECT COUNT(*) AS n FROM fake_memory WHERE owner = ?')
            .get(bot.id) as { n: number }
        ).n,
      ),
      history: options.history ?? 0,
      activeWork: false,
      supported: options.supported ?? true,
    }),
    applyInTransaction: (botId, retention) => {
      if (retention.memory === 'keep') return { memoryRemoved: 0 };
      const memoryRemoved = Number(
        raw.prepare('DELETE FROM fake_memory WHERE owner = ?').run(botId)
          .changes,
      );
      options.beforeReturn?.(botId);
      return { memoryRemoved, afterCommit };
    },
  };
  return { participant, afterCommit };
}
function emptyOwnership() {
  return { memory: 0, history: 0, activeWork: false, supported: true };
}
function emptyParticipant(): BotRetentionParticipant {
  return { inspect: emptyOwnership };
}
function seedMemory(raw: DatabaseSync, owner: string | null, count: number) {
  for (let i = 0; i < count; i++)
    raw.prepare('INSERT INTO fake_memory (owner) VALUES (?)').run(owner);
}
function memoryRows(raw: DatabaseSync) {
  return raw.prepare('SELECT id, owner FROM fake_memory ORDER BY id').all();
}
function threeRevisions(
  repo: SqliteBotRepository,
  first: BotDefinition = definition(),
) {
  repo.save(first, null);
  const second = {
    ...first,
    revision: 2,
    updatedAt: 2000,
    instructions: 'Second full snapshot',
  };
  repo.save(second, 1);
  const third = {
    ...second,
    revision: 3,
    updatedAt: 3000,
    instructions: 'Third full snapshot',
  };
  repo.save(third, 2);
  return third;
}
function snapshots(repo: SqliteBotRepository, id: string) {
  return repo.revisions(id, scope).map((row) => {
    if (!('definitionJson' in row)) throw new Error('Invalid fixture revision');
    return row.definitionJson;
  });
}
describe('bot retention with real SQLite snapshots', () => {
  let store: ReturnType<typeof open>;
  beforeEach(() => {
    store = open();
  });
  afterEach(() => {
    store.raw.close();
  });

  it.each([
    { memory: 'keep', history: 'keep' },
    { memory: 'keep', history: 'purge' },
    { memory: 'purge', history: 'keep' },
    { memory: 'purge', history: 'purge' },
  ] as const)(
    'deletes with %j while retaining every selected revision and hiding tombstones',
    async (retention) => {
      const bot = threeRevisions(store.repo);
      const before = snapshots(store.repo, bot.id);
      expect(before).toHaveLength(3);
      before.forEach((json, index) =>
        expect(BotDefinitionSchema.parse(JSON.parse(json)).revision).toBe(
          index + 1,
        ),
      );
      const unrelated = definition();
      store.repo.save(unrelated, null);
      const unrelatedBefore = store.raw
        .prepare('SELECT * FROM bots WHERE id = ?')
        .get(unrelated.id);
      const inspect = jest.fn(() => ({
        memory: 0,
        history: 0,
        activeWork: false,
        supported: true,
      }));
      const owner = memoryOwner(store.raw);
      seedMemory(store.raw, bot.id, 2);
      seedMemory(store.raw, unrelated.id, 1);
      seedMemory(store.raw, null, 1);
      const service = application(store.repo, [{ inspect }, owner.participant]);
      const result = await service.delete(
        { id: bot.id, expectedRevision: 3, retention },
        root,
      );
      const purged = retention.memory === 'purge';
      expect(result).toMatchObject({
        tombstoned: true,
        retention,
        removed: {
          memory: purged ? 2 : 0,
          history: retention.history === 'keep' ? 0 : 3,
        },
      });
      expect(inspect).toHaveBeenCalledWith(bot);
      expect(owner.afterCommit).toHaveBeenCalledTimes(purged ? 1 : 0);
      expect(memoryRows(store.raw).map((row) => row['owner'])).toEqual(
        purged ? [unrelated.id, null] : [bot.id, bot.id, unrelated.id, null],
      );
      const retained = store.raw
        .prepare(
          'SELECT definition_json FROM bot_revisions WHERE bot_id = ? ORDER BY revision',
        )
        .all(bot.id);
      expect(retained).toEqual(
        retention.history === 'keep'
          ? before.map((definition_json) => ({ definition_json }))
          : [],
      );
      const tombstone = store.raw
        .prepare(
          'SELECT name, definition_json, retain_memory, retain_history FROM bots WHERE id = ?',
        )
        .get(bot.id);
      expect(tombstone).toEqual({
        name: retention.history === 'keep' ? bot.name : null,
        definition_json: null,
        retain_memory: retention.memory === 'keep' ? 1 : 0,
        retain_history: retention.history === 'keep' ? 1 : 0,
      });
      expect(store.repo.get(bot.id, scope)).toBeNull();
      expect(store.repo.revisions(bot.id, scope)).toEqual([]);
      expect(store.repo.list(scope).map((row) => row.definition?.id)).toEqual([
        unrelated.id,
      ]);
      await expect(service.get({ id: bot.id }, root)).rejects.toMatchObject({
        code: 'BOT_NOT_FOUND',
      });
      await expect(
        service.get({ id: bot.id, revision: 1 }, root),
      ).rejects.toMatchObject({ code: 'BOT_NOT_FOUND' });
      expect(
        store.raw.prepare('SELECT * FROM bots WHERE id = ?').get(unrelated.id),
      ).toEqual(unrelatedBefore);
      expect(snapshots(store.repo, unrelated.id)).toHaveLength(1);
    },
  );

  it.each(['keep', 'purge'] as const)(
    'refuses active work with history=%s before any deletion',
    async (history) => {
      const bot = threeRevisions(store.repo);
      const before = store.raw.prepare('SELECT * FROM bots').all();
      const revisions = snapshots(store.repo, bot.id);
      const remove = jest.spyOn(store.repo, 'delete');
      const service = application(store.repo, [
        {
          inspect: () => ({
            memory: 0,
            history: 0,
            activeWork: true,
            supported: true,
          }),
        },
      ]);
      await expect(
        service.delete(
          {
            id: bot.id,
            expectedRevision: 3,
            retention: { memory: 'purge', history },
          },
          root,
        ),
      ).rejects.toMatchObject({ code: 'BOT_ACTIVE_WORK' });
      expect(remove).not.toHaveBeenCalled();
      expect(store.raw.prepare('SELECT * FROM bots').all()).toEqual(before);
      expect(snapshots(store.repo, bot.id)).toEqual(revisions);
    },
  );

  it.each([
    { memory: 1, history: 0, supported: true },
    { memory: 0, history: 1, supported: true },
    { memory: 0, history: 0, supported: false },
  ])(
    'refuses unsupported external ownership %j without changing snapshots',
    async (ownership) => {
      const bot = threeRevisions(store.repo);
      const before = snapshots(store.repo, bot.id);
      const remove = jest.spyOn(store.repo, 'delete');
      const service = application(store.repo, [
        { inspect: () => ({ ...ownership, activeWork: false }) },
        memoryOwner(store.raw).participant,
      ]);
      await expect(
        service.delete(
          {
            id: bot.id,
            expectedRevision: 3,
            retention: { memory: 'keep', history: 'keep' },
          },
          root,
        ),
      ).rejects.toMatchObject({ code: 'BOT_RETENTION_UNAVAILABLE' });
      expect(remove).not.toHaveBeenCalled();
      expect(snapshots(store.repo, bot.id)).toEqual(before);
      expect(store.repo.get(bot.id, scope)?.definition).toEqual(bot);
    },
  );

  it.each<[string, (raw: DatabaseSync) => BotRetentionParticipant[]]>([
    ['no participant', () => []],
    ['only a non-memory participant', () => [emptyParticipant()]],
    [
      'an unsupported memory owner (availability gate incomplete)',
      (raw) => [memoryOwner(raw, { supported: false }).participant],
    ],
    [
      'a memory owner reporting history',
      (raw) => [memoryOwner(raw, { history: 1 }).participant],
    ],
    [
      'a memory owner without an in-transaction step',
      () => [{ ownsMemory: true, inspect: () => emptyOwnership() }],
    ],
    [
      'two supported memory owners',
      (raw) => [memoryOwner(raw).participant, memoryOwner(raw).participant],
    ],
    [
      'a supported and an unsupported memory owner',
      (raw) => [
        memoryOwner(raw).participant,
        memoryOwner(raw, { supported: false }).participant,
      ],
    ],
  ])(
    'refuses BOT_RETENTION_UNAVAILABLE with %s before any deletion',
    async (_label, participants) => {
      const bot = threeRevisions(store.repo);
      const before = store.raw.prepare('SELECT * FROM bots').all();
      const remove = jest.spyOn(store.repo, 'delete');
      const service = application(store.repo, participants(store.raw));
      for (const memory of ['keep', 'purge'] as const)
        await expect(
          service.delete(
            {
              id: bot.id,
              expectedRevision: 3,
              retention: { memory, history: 'keep' },
            },
            root,
          ),
        ).rejects.toMatchObject({ code: 'BOT_RETENTION_UNAVAILABLE' });
      expect(remove).not.toHaveBeenCalled();
      expect(store.raw.prepare('SELECT * FROM bots').all()).toEqual(before);
    },
  );

  it('rolls back the tombstone and every purge when the hook throws after its first delete', async () => {
    const bot = threeRevisions(store.repo);
    const owner = memoryOwner(store.raw, {
      beforeReturn: () => {
        throw new Error('vec trigger failed');
      },
    });
    seedMemory(store.raw, bot.id, 2);
    seedMemory(store.raw, null, 1);
    const bots = store.raw.prepare('SELECT * FROM bots').all();
    const rows = memoryRows(store.raw);
    const revisions = snapshots(store.repo, bot.id);
    await expect(
      application(store.repo, [owner.participant]).delete(
        {
          id: bot.id,
          expectedRevision: 3,
          retention: { memory: 'purge', history: 'purge' },
        },
        root,
      ),
    ).rejects.toMatchObject({ code: 'BOT_RETENTION_UNAVAILABLE' });
    expect(store.raw.prepare('SELECT * FROM bots').all()).toEqual(bots);
    expect(memoryRows(store.raw)).toEqual(rows);
    expect(snapshots(store.repo, bot.id)).toEqual(revisions);
    expect(owner.afterCommit).not.toHaveBeenCalled();
    expect(store.repo.get(bot.id, scope)?.definition).toEqual(bot);
  });

  it('restores purged rows when the tombstone step fails after the hook succeeded', async () => {
    const bot = threeRevisions(store.repo);
    // Injected revision race: the tombstone UPDATE then matches no row.
    const owner = memoryOwner(store.raw, {
      beforeReturn: (botId) => {
        store.raw
          .prepare('UPDATE bots SET revision = revision + 1 WHERE id = ?')
          .run(botId);
      },
    });
    seedMemory(store.raw, bot.id, 2);
    const bots = store.raw.prepare('SELECT * FROM bots').all();
    const rows = memoryRows(store.raw);
    await expect(
      application(store.repo, [owner.participant]).delete(
        {
          id: bot.id,
          expectedRevision: 3,
          retention: { memory: 'purge', history: 'purge' },
        },
        root,
      ),
    ).rejects.toMatchObject({ code: 'BOT_REVISION_CONFLICT' });
    expect(store.raw.prepare('SELECT * FROM bots').all()).toEqual(bots);
    expect(memoryRows(store.raw)).toEqual(rows);
    expect(snapshots(store.repo, bot.id)).toHaveLength(3);
    expect(owner.afterCommit).not.toHaveBeenCalled();
  });

  it('keeps the committed delete when the post-commit step throws', async () => {
    const bot = threeRevisions(store.repo);
    const owner = memoryOwner(store.raw);
    owner.afterCommit.mockImplementation(() => {
      throw new Error('cache bump failed');
    });
    seedMemory(store.raw, bot.id, 1);
    const result = await application(store.repo, [owner.participant]).delete(
      {
        id: bot.id,
        expectedRevision: 3,
        retention: { memory: 'purge', history: 'keep' },
      },
      root,
    );
    expect(result.removed.memory).toBe(1);
    expect(owner.afterCommit).toHaveBeenCalledTimes(1);
    expect(store.repo.get(bot.id, scope)).toBeNull();
  });

  it('archives and restores without touching owned memory', async () => {
    const bot = threeRevisions(store.repo);
    const owner = memoryOwner(store.raw);
    const apply = jest.spyOn(owner.participant, 'applyInTransaction');
    seedMemory(store.raw, bot.id, 2);
    const rows = memoryRows(store.raw);
    const service = application(store.repo, [owner.participant]);
    await service.archive({ id: bot.id, expectedRevision: 3 }, root);
    await service.restore({ id: bot.id, expectedRevision: 4 }, root);
    expect(memoryRows(store.raw)).toEqual(rows);
    expect(apply).not.toHaveBeenCalled();
    expect(owner.afterCommit).not.toHaveBeenCalled();
  });

  it('resolves a Windows repository root case-insensitively and authorizes changed-case application input', async () => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const bot = threeRevisions(store.repo);
      const changedCase: BotScope = {
        kind: 'workspace',
        workspaceRoot: 'c:\\project',
      };
      expect(store.repo.get(bot.id, changedCase)?.definition).toEqual(bot);
      expect(
        store.repo.list(changedCase).map((row) => row.definition?.id),
      ).toEqual([bot.id]);
      expect(store.repo.revisions(bot.id, changedCase)).not.toEqual([]);
      expect(
        (await application(store.repo).get({ id: bot.id }, 'c:\\project'))
          .record,
      ).toEqual(bot);
    } finally {
      if (original) Object.defineProperty(process, 'platform', original);
    }
  });
});

describe('bot run history retention with real SQLite 0105_bot_runs', () => {
  function openWithRuns() {
    const raw = new DatabaseSync(':memory:');
    raw.exec('PRAGMA foreign_keys = ON');
    for (const version of [84, 105, 108]) {
      const migration = MIGRATIONS.find((entry) => entry.version === version);
      if (!migration?.sql) throw new Error(`Migration ${version} missing`);
      raw.exec(migration.sql);
    }
    const db: SqliteDatabase = {
      exec: (text) => raw.exec(text),
      prepare: (text) => {
        const stmt = raw.prepare(text);
        return {
          run: (...params: unknown[]) => {
            const result = stmt.run(...params.map(parameter));
            return {
              changes: Number(result.changes),
              lastInsertRowid: result.lastInsertRowid,
            };
          },
          get: (...params: unknown[]) => stmt.get(...params.map(parameter)),
          all: (...params: unknown[]) => stmt.all(...params.map(parameter)),
          iterate: function* (...params: unknown[]) {
            yield* stmt.iterate(...params.map(parameter));
          },
        };
      },
      pragma: (text) => raw.exec(`PRAGMA ${text}`),
      close: () => raw.close(),
      get open() {
        return raw.isOpen;
      },
      get inTransaction() {
        return raw.isTransaction;
      },
      transaction: (fn) => fn,
    };
    applyDelegationMigration(db);
    const botRepo = new SqliteBotRepository({ db }, { debug: jest.fn() });
    botRepo.configure({ now: () => 4000 });
    const runRepo = new SqliteBotRunRepository({ db }, { debug: jest.fn() });
    runRepo.configure({ now: () => 4000 });
    return { raw, botRepo, runRepo };
  }

  function seedCompletedRuns(
    runRepo: SqliteBotRunRepository,
    botId: string,
    count: number,
    revision = 1,
    botName = 'RetentionBot',
  ) {
    const conv = runRepo.openConversation({
      botId,
      workspaceRoot: root,
    }).conversation;
    for (let i = 0; i < count; i++) {
      const enqueued = runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: `Message ${i}`,
      });
      if (enqueued.status !== 'enqueued') throw new Error('Expected enqueued');
      const run = enqueued.run;
      const claimed = runRepo.claimNext({
        conversationId: conv.id,
        expectedRevision: revision,
        botRevision: revision,
        botName,
        config: {
          schemaVersion: 1,
          runtime: 'claude-sdk',
          providerId: 'claude-cli',
          model: 'claude-sonnet-4-6',
          skills: [],
          memoryScope: { kind: 'private' },
          policy: {
            mode: 'ask',
            initialLevel: 'ask',
            allow: [],
            deny: [],
            hostDeny: [],
          },
        },
        hostPid: 100,
        hostStartedAt: 1000,
        ...(i === 0 ? { initialTabId: `tab-${botId}` } : {}),
      });
      if (claimed.status !== 'claimed') throw new Error('Expected claimed');
      runRepo.settleRun({ runId: run.id, state: 'completed' });
    }
    return conv;
  }

  it.each([
    { memory: 'keep', history: 'keep' },
    { memory: 'keep', history: 'purge' },
    { memory: 'purge', history: 'keep' },
    { memory: 'purge', history: 'purge' },
  ] as const)(
    'applies %j across memory and run history in one transaction',
    async (retention) => {
      const { raw, botRepo, runRepo } = openWithRuns();
      try {
        const bot = threeRevisions(botRepo, { ...definition(), enabled: true });
        const other = { ...definition(), enabled: true };
        botRepo.save(other, null);
        seedCompletedRuns(runRepo, bot.id, 2, 3, bot.name);
        seedCompletedRuns(runRepo, other.id, 1, 1, other.name);
        const mem = memoryOwner(raw);
        seedMemory(raw, bot.id, 2);
        seedMemory(raw, other.id, 1);
        const history = new BotRunRetentionParticipant(runRepo);
        const service = application(botRepo, [mem.participant, history]);

        const result = await service.delete(
          { id: bot.id, expectedRevision: 3, retention },
          root,
        );
        expect(result.removed.memory).toBe(
          retention.memory === 'purge' ? 2 : 0,
        );
        expect(result.removed.history).toBe(
          retention.history === 'purge' ? 5 : 0,
        );
        expect(runRepo.countRuns(bot.id).total).toBe(
          retention.history === 'purge' ? 0 : 2,
        );
        expect(runRepo.countRuns(other.id).total).toBe(1);
      } finally {
        raw.close();
      }
    },
  );

  it('refuses delete when an active run exists or is claimed after inspect inside the transaction', async () => {
    const { raw, botRepo, runRepo } = openWithRuns();
    try {
      const bot = threeRevisions(botRepo, { ...definition(), enabled: true });
      const conv = seedCompletedRuns(runRepo, bot.id, 1, 3, bot.name);
      const enqueuedQueued = runRepo.enqueue({
        conversationId: conv.id,
        clientMessageId: randomUUID(),
        source: 'ui',
        prompt: 'Claimed late',
      });
      if (enqueuedQueued.status !== 'enqueued') {
        throw new Error('Expected enqueued');
      }
      const queued = enqueuedQueued.run;
      const mem = memoryOwner(raw);
      const history = new BotRunRetentionParticipant(runRepo);
      seedMemory(raw, bot.id, 1);
      const service = application(botRepo, [mem.participant, history]);

      // Simulate a concurrent run getting claimed after inspect() finishes
      // and right before the delete transaction begins.
      const originalDelete = botRepo.delete.bind(botRepo);
      jest
        .spyOn(botRepo, 'delete')
        .mockImplementationOnce((id, s, rev, ret, hooks) => {
          runRepo.claimNext({
            conversationId: conv.id,
            expectedRevision: 3,
            botRevision: 3,
            botName: bot.name,
            config: {
              schemaVersion: 1,
              runtime: 'claude-sdk',
              providerId: 'claude-cli',
              model: 'claude-sonnet-4-6',
              skills: [],
              memoryScope: { kind: 'private' },
              policy: {
                mode: 'ask',
                initialLevel: 'ask',
                allow: [],
                deny: [],
                hostDeny: [],
              },
            },
            hostPid: 100,
            hostStartedAt: 1000,
            expectedRunId: queued.id,
          });
          return originalDelete(id, s, rev, ret, hooks);
        });

      await expect(
        service.delete(
          {
            id: bot.id,
            expectedRevision: 3,
            retention: { memory: 'purge', history: 'purge' },
          },
          root,
        ),
      ).rejects.toMatchObject({ code: 'BOT_ACTIVE_WORK' });
      expect(botRepo.get(bot.id, scope)?.definition).toEqual(bot);
      expect(runRepo.countRuns(bot.id).active).toBe(1);
    } finally {
      raw.close();
    }
  });
});
