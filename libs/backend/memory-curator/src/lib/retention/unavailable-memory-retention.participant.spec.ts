import 'reflect-metadata';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { BotApplicationService } from '@ptah-extension/bots';
import { MemoryOwnershipError } from '@ptah-extension/memory-contracts';
import {
  MIGRATIONS,
  SqliteBotRepository,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import type {
  BotRecord,
  BotRetention,
  BotScope,
} from '@ptah-extension/shared';

import { UnavailableMemoryRetentionParticipant } from './unavailable-memory-retention.participant';

const root = 'C:/Project';
const scope: BotScope = { kind: 'workspace', workspaceRoot: root };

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

function openRepository() {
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

function service(repo: SqliteBotRepository) {
  return new BotApplicationService({
    repository: repo,
    retentionParticipants: [new UnavailableMemoryRetentionParticipant()],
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

describe('UnavailableMemoryRetentionParticipant', () => {
  const participant = new UnavailableMemoryRetentionParticipant();

  it('claims memory ownership', () => {
    expect(participant.ownsMemory).toBe(true);
  });

  it('always reports retention as unsupported with nothing owned', () => {
    const bot = { id: randomUUID() } as unknown as BotRecord;
    expect(participant.inspect(bot)).toEqual({
      memory: 0,
      history: 0,
      activeWork: false,
      supported: false,
    });
  });

  it.each<BotRetention>([
    { memory: 'keep', history: 'keep' },
    { memory: 'purge', history: 'purge' },
  ])(
    'refuses applyInTransaction with MEMORY_UNAVAILABLE for %j',
    (retention) => {
      let thrown: unknown;
      try {
        participant.applyInTransaction();
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(MemoryOwnershipError);
      expect(thrown).toMatchObject({ code: 'MEMORY_UNAVAILABLE' });
      expect(retention).toBeDefined();
    },
  );

  describe('with the real BotApplicationService', () => {
    it.each<BotRetention['memory']>(['keep', 'purge'])(
      'refuses bot delete with BOT_RETENTION_UNAVAILABLE and changes nothing (memory %s)',
      async (memory) => {
        const { raw, repo } = openRepository();
        const bot = {
          schemaVersion: 2 as const,
          id: randomUUID(),
          revision: 1,
          name: 'Reviewer',
          description: '',
          instructions: 'Review carefully',
          scope,
          runtime: { kind: 'default' as const },
          memoryScope: { kind: 'private' as const },
          skills: [],
          toolRequirements: { allow: [], deny: [] },
          triggers: [],
          approvalRules: { mode: 'ask' as const },
          enabled: false,
          createdAt: 1000,
          updatedAt: 1000,
          archivedAt: null,
          origin: { kind: 'manual' as const },
        };
        repo.save(bot, null);
        const before = raw.prepare('SELECT * FROM bots').all();
        const remove = jest.spyOn(repo, 'delete');

        await expect(
          service(repo).delete(
            {
              id: bot.id,
              expectedRevision: 1,
              retention: { memory, history: 'keep' },
            },
            root,
          ),
        ).rejects.toMatchObject({ code: 'BOT_RETENTION_UNAVAILABLE' });

        expect(remove).not.toHaveBeenCalled();
        expect(raw.prepare('SELECT * FROM bots').all()).toEqual(before);
        expect(repo.get(bot.id, scope)?.definition).toEqual(bot);
      },
    );
  });
});
