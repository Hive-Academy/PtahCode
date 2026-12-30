import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import type { SessionUsageContribution } from '@ptah-extension/platform-core';
import {
  SESSION_RESIDUAL_MODEL_ID,
  UNATTRIBUTED_MODEL_ID,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { SqliteMigrationRunner } from '../migration-runner';
import { SESSION_STORE_MIGRATIONS } from './session-store-migrations';
import { SessionStatsRepository } from './session-stats-repository';
import {
  SqliteUsageCursorRepository,
  type UsageSourceCursor,
} from './usage-cursor-repository';

function sqlValue(value: unknown): string | number | null {
  if (typeof value === 'string' || typeof value === 'number' || value === null)
    return value;
  throw new Error('Unexpected SQL parameter');
}

function openStore(maxVersion = Number.POSITIVE_INFINITY) {
  const raw = new DatabaseSync(':memory:');
  for (const migration of SESSION_STORE_MIGRATIONS.filter(
    (item) => item.version <= maxVersion,
  ))
    if (migration.sql) raw.exec(migration.sql);
  const db: Pick<SqliteDatabase, 'exec' | 'prepare'> = {
    exec: (sql) => raw.exec(sql),
    prepare: (sql) => {
      const statement = raw.prepare(sql);
      return {
        run: (...values: unknown[]) => {
          const result = statement.run(...values.map(sqlValue));
          return {
            changes: Number(result.changes),
            lastInsertRowid: result.lastInsertRowid,
          };
        },
        get: (...values: unknown[]) => statement.get(...values.map(sqlValue)),
        all: (...values: unknown[]) => statement.all(...values.map(sqlValue)),
        iterate: function* (...values: unknown[]): IterableIterator<unknown> {
          yield* statement.iterate(...values.map(sqlValue));
        },
      };
    },
  };
  const store = { ready: async () => db };
  const stats = new SessionStatsRepository(store);
  return {
    raw,
    db,
    store,
    stats,
    cursors: new SqliteUsageCursorRepository(store, stats),
  };
}

const cursor: UsageSourceCursor = {
  sourceId: 'claude-jsonl',
  sourcePath: '/synthetic/session.jsonl',
  fingerprint: 'fixture-a',
  mtimeMs: 100,
  byteOffset: 20,
  lastEventKey: 'replay-1',
};

const replay: SessionUsageContribution = {
  sessionId: 'session-a',
  producer: 'transcript-replay',
  runId: 'run-a',
  nativeThreadId: null,
  turnId: 'turn-a',
  eventKey: 'replay-1',
  parentSessionId: null,
  subagentId: null,
  providerId: 'anthropic',
  occurredAtMs: 100,
  revision: 1,
  models: [
    {
      modelId: 'model-a',
      inputTokens: 10,
      outputTokens: 2,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      knownCostMicroUsd: 5,
      costAuthority: 'provider-reported',
    },
  ],
  totalCostMicroUsd: 5,
  totalCostAuthority: 'provider-reported',
  pricingVersion: null,
  workspaceKey: '/synthetic',
  host: 'electron',
  source: 'replay',
  missingReason: null,
  billable: true,
  coverageStartMs: null,
  coverageEndMs: null,
};

const namedRef = 'profile-a';

function accountRows(raw: DatabaseSync) {
  return raw
    .prepare(
      'SELECT session_id, producer, event_key, account_ref FROM session_usage_turn_accounts',
    )
    .all();
}

function expectedAccountRow(eventKey: string) {
  return {
    session_id: replay.sessionId,
    producer: replay.producer,
    event_key: eventKey,
    account_ref: namedRef,
  };
}

describe('SqliteUsageCursorRepository', () => {
  it.each(['claude-cli', 'unknown'])(
    'canonicalizes replay provider %s using the model id',
    async (providerId) => {
      const { raw, cursors } = openStore();
      try {
        await cursors.commit(cursor, [
          {
            ...replay,
            providerId,
            models: [{ ...replay.models[0], modelId: 'claude-sonnet-4' }],
          },
        ]);
        expect(
          raw.prepare('SELECT provider_id FROM session_usage_turns').get(),
        ).toMatchObject({ provider_id: 'anthropic' });
      } finally {
        raw.close();
      }
    },
  );

  it('reserves the discovery cursor from normal source reads and commits', async () => {
    const { raw, cursors } = openStore();
    try {
      await cursors.saveDiscoveryIndex(7);
      await expect(cursors.load('discovery', 'all-roots')).rejects.toThrow(
        'Reserved discovery cursor',
      );
      await expect(
        cursors.commit(
          { ...cursor, sourceId: 'discovery', sourcePath: 'all-roots' },
          [],
        ),
      ).rejects.toThrow('Reserved discovery cursor');
      expect(await cursors.loadDiscoveryIndex()).toBe(7);
      expect(await cursors.load(cursor.sourceId, cursor.sourcePath)).toBeNull();
    } finally {
      raw.close();
    }
  });
  it('persists the discovery continuation index in the cursor table', async () => {
    const { raw, cursors, store, stats } = openStore();
    try {
      await cursors.saveDiscoveryIndex(16);
      expect(
        await new SqliteUsageCursorRepository(
          store,
          stats,
        ).loadDiscoveryIndex(),
      ).toBe(16);
      await cursors.saveDiscoveryIndex(0);
      expect(await cursors.loadDiscoveryIndex()).toBe(0);
    } finally {
      raw.close();
    }
  });
  it('upgrades a populated version-4 ledger once and skips S0005 to S0017 on rerun', async () => {
    const { raw, db } = openStore(4);
    try {
      raw.exec(`CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
        INSERT INTO schema_migrations VALUES (1, 1), (2, 1), (3, 1), (4, 1);
        INSERT INTO session_usage_turns
          (session_id, producer, run_id, turn_id, model_id, event_key, occurred_at_ms,
           provider_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
           cost_authority, source, revision)
          VALUES ('session-a','sdk-owner','run-a','turn-a','model-a','legacy-key',100,
            'anthropic',1,0,0,0,'unpriced','live',1)`);
      const logger: Logger = Object.create(null);
      logger.info = jest.fn();
      logger.warn = jest.fn();
      logger.error = jest.fn();
      logger.debug = jest.fn();
      const runner = new SqliteMigrationRunner(db as SqliteDatabase, logger);
      expect(
        (
          await runner.applyAll(SESSION_STORE_MIGRATIONS, {
            vecExtensionLoaded: false,
          })
        ).appliedVersions,
      ).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
      expect(
        (
          await runner.applyAll(SESSION_STORE_MIGRATIONS, {
            vecExtensionLoaded: false,
          })
        ).appliedVersions,
      ).toEqual([]);
      expect(
        raw.prepare('SELECT COUNT(*) AS count FROM session_usage_turns').get(),
      ).toMatchObject({ count: 1 });
      expect(
        raw.prepare('SELECT COUNT(*) AS count FROM usage_source_cursor').get(),
      ).toMatchObject({ count: 0 });
    } finally {
      raw.close();
    }
  });

  describe('import status', () => {
    it('keeps incomplete coverage through error and progress patches until explicitly cleared', async () => {
      const { raw, cursors } = openStore();
      try {
        await cursors.saveImportStatus('claude-jsonl', {
          state: 'importing',
          cycleIncomplete: true,
        });
        await cursors.saveImportStatus('claude-jsonl', {
          state: 'error',
          lastError: 'Read failed',
        });
        expect(await cursors.loadImportStatus('claude-jsonl')).toMatchObject({
          state: 'error',
          cycleIncomplete: true,
        });
        await cursors.saveImportStatus('claude-jsonl', {
          state: 'importing',
          lastError: null,
        });
        expect(await cursors.loadImportStatus('claude-jsonl')).toMatchObject({
          state: 'importing',
          cycleIncomplete: true,
        });
        await cursors.saveImportStatus('claude-jsonl', {
          state: 'caught-up',
          cycleIncomplete: false,
        });
        expect(await cursors.loadImportStatus('claude-jsonl')).toMatchObject({
          state: 'caught-up',
          cycleIncomplete: false,
        });
      } finally {
        raw.close();
      }
    });

    it('loads null, then tracks state while keeping the first import window', async () => {
      const { raw, cursors } = openStore();
      try {
        expect(await cursors.loadImportStatus('grok-updates')).toBeNull();

        await cursors.saveImportStatus('grok-updates', {
          state: 'importing',
          firstPassStartedAtMs: 1_000,
        });
        expect(await cursors.loadImportStatus('grok-updates')).toEqual({
          sourceId: 'grok-updates',
          state: 'importing',
          cycleIncomplete: false,
          windowStartMs: null,
          firstPassStartedAtMs: 1_000,
          caughtUpAtMs: null,
          lastPassAtMs: null,
          lastError: null,
          malformedRecords: 0,
          skippedRecords: 0,
          updatedAtMs: expect.any(Number),
        });

        await cursors.saveImportStatus('grok-updates', {
          state: 'caught-up',
          windowStartMs: 500,
          caughtUpAtMs: 2_000,
          lastPassAtMs: 2_000,
          malformedRecords: 3,
          skippedRecords: 4,
        });
        await cursors.saveImportStatus('grok-updates', {
          state: 'caught-up',
          windowStartMs: 100,
          lastPassAtMs: 3_000,
        });
        expect(await cursors.loadImportStatus('grok-updates')).toMatchObject({
          state: 'caught-up',
          windowStartMs: 500,
          firstPassStartedAtMs: 1_000,
          caughtUpAtMs: 2_000,
          lastPassAtMs: 3_000,
          malformedRecords: 3,
          skippedRecords: 4,
        });

        await cursors.saveImportStatus('grok-updates', {
          state: 'importing',
          windowStartMs: null,
        });
        expect(
          (await cursors.loadImportStatus('grok-updates'))?.windowStartMs,
        ).toBe(500);
        expect(await cursors.loadImportStatus('kimi-wire')).toBeNull();
      } finally {
        raw.close();
      }
    });

    it('caps a long error and clears it on an explicit null', async () => {
      const { raw, cursors } = openStore();
      try {
        await cursors.saveImportStatus('opencode-db', {
          state: 'error',
          lastError: 'x'.repeat(2_000),
        });
        expect(
          (await cursors.loadImportStatus('opencode-db'))?.lastError,
        ).toHaveLength(500);

        await cursors.saveImportStatus('opencode-db', { state: 'missing' });
        expect(await cursors.loadImportStatus('opencode-db')).toMatchObject({
          state: 'missing',
          lastError: 'x'.repeat(500),
        });

        await cursors.saveImportStatus('opencode-db', {
          state: 'importing',
          lastError: null,
        });
        expect(
          (await cursors.loadImportStatus('opencode-db'))?.lastError,
        ).toBeNull();
      } finally {
        raw.close();
      }
    });

    it('rejects an empty source id, an unknown state and negative counts', async () => {
      const { raw, cursors } = openStore();
      try {
        await expect(
          cursors.saveImportStatus('', { state: 'importing' }),
        ).rejects.toThrow();
        await expect(cursors.loadImportStatus('')).rejects.toThrow();
        await expect(
          cursors.saveImportStatus('grok-updates', {
            state: 'done' as unknown as 'importing',
          }),
        ).rejects.toThrow();
        await expect(
          cursors.saveImportStatus('grok-updates', {
            state: 'importing',
            malformedRecords: -1,
          }),
        ).rejects.toThrow();
        expect(
          raw
            .prepare('SELECT COUNT(*) AS count FROM usage_import_status')
            .get(),
        ).toMatchObject({ count: 0 });
      } finally {
        raw.close();
      }
    });
  });

  it('commits replay and cursor together and repeats a chunk without changing totals', async () => {
    const { raw, cursors, stats } = openStore();
    try {
      await cursors.commit(cursor, [replay]);
      await cursors.commit(cursor, [replay]);
      expect(await cursors.load(cursor.sourceId, cursor.sourcePath)).toEqual(
        cursor,
      );
      expect(
        raw.prepare('SELECT COUNT(*) AS count FROM session_usage_turns').get(),
      ).toMatchObject({ count: 1 });
      expect(
        (await stats.getSessionStats('session-a', '/synthetic'))?.input_tokens,
      ).toBe(10);
      // Replay rows never open a live capture window.
      await expect(
        stats.getWorkspaceCoverage('/synthetic'),
      ).resolves.toBeNull();
    } finally {
      raw.close();
    }
  });

  it.each([
    { kind: 'model', overrides: {}, modelIds: ['model-a'] },
    {
      kind: 'unattributed',
      overrides: { models: [] },
      modelIds: [UNATTRIBUTED_MODEL_ID],
    },
    {
      kind: 'residual',
      overrides: { totalCostMicroUsd: 8 },
      modelIds: ['model-a', SESSION_RESIDUAL_MODEL_ID],
    },
  ])(
    'carries a named reference on every $kind replay row',
    async ({ overrides, modelIds }) => {
      const { raw, cursors, stats } = openStore();
      try {
        const write = jest.spyOn(stats, 'writeEventsInTransaction');
        await cursors.commit(cursor, [
          { ...replay, ...overrides, accountRef: namedRef },
        ]);

        expect(write).toHaveBeenCalledTimes(1);
        expect(write).toHaveBeenCalledWith(expect.anything(), [
          modelIds.map((modelId) =>
            expect.objectContaining({ modelId, accountRef: namedRef }),
          ),
        ]);
        expect(
          raw.prepare('SELECT model_id FROM session_usage_turns').all(),
        ).toEqual(
          expect.arrayContaining(modelIds.map((model_id) => ({ model_id }))),
        );
        expect(accountRows(raw)).toEqual([expectedAccountRow(replay.eventKey)]);
        expect(await cursors.load(cursor.sourceId, cursor.sourcePath)).toEqual(
          cursor,
        );
      } finally {
        raw.close();
      }
    },
  );

  it.each([
    ['explicit ambient', { accountRef: 'ambient' }],
    ['absent reference', {}],
  ])(
    'commits replay without an account row for an %s',
    async (_label, account) => {
      const { raw, cursors } = openStore();
      try {
        await cursors.commit(cursor, [{ ...replay, ...account }]);
        expect(
          raw.prepare('SELECT event_key FROM session_usage_turns').all(),
        ).toEqual([{ event_key: replay.eventKey }]);
        expect(accountRows(raw)).toEqual([]);
        expect(await cursors.load(cursor.sourceId, cursor.sourcePath)).toEqual(
          cursor,
        );
      } finally {
        raw.close();
      }
    },
  );

  it.each([0, 129])(
    'rejects a replay reference of length %i before writing the chunk',
    async (length) => {
      const { raw, cursors, store, stats } = openStore();
      try {
        const ready = jest.spyOn(store, 'ready');
        const write = jest.spyOn(stats, 'writeEventsInTransaction');
        await expect(
          cursors.commit(cursor, [
            { ...replay, accountRef: namedRef },
            { ...replay, eventKey: 'bad', accountRef: 'x'.repeat(length) },
          ]),
        ).rejects.toMatchObject({
          issues: [expect.objectContaining({ path: ['accountRef'] })],
        });
        expect(ready).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();
        expect(
          raw.prepare('SELECT event_key FROM session_usage_turns').all(),
        ).toEqual([]);
        expect(accountRows(raw)).toEqual([]);
        expect(
          await cursors.load(cursor.sourceId, cursor.sourcePath),
        ).toBeNull();
      } finally {
        raw.close();
      }
    },
  );

  it('rolls back the cursor and all replay rows when a later replay write fails', async () => {
    const { raw, cursors } = openStore();
    try {
      await cursors.commit(cursor, [{ ...replay, accountRef: namedRef }]);
      const next = { ...cursor, byteOffset: 40, lastEventKey: 'bad' };
      const bad = {
        ...replay,
        eventKey: 'bad',
        occurredAtMs: 200,
        models: [{ ...replay.models[0], inputTokens: Number.MAX_SAFE_INTEGER }],
      };
      await expect(
        cursors.commit(next, [
          { ...replay, eventKey: 'replay-2', accountRef: 'profile-b' },
          bad,
        ]),
      ).rejects.toThrow();
      expect(await cursors.load(cursor.sourceId, cursor.sourcePath)).toEqual(
        cursor,
      );
      expect(
        raw.prepare('SELECT COUNT(*) AS count FROM session_usage_turns').get(),
      ).toMatchObject({ count: 1 });
      expect(accountRows(raw)).toEqual([expectedAccountRow(replay.eventKey)]);
    } finally {
      raw.close();
    }
  });

  it('rolls back usage and account rows when the cursor write fails', async () => {
    const { raw, cursors } = openStore();
    try {
      await cursors.commit(cursor, [{ ...replay, accountRef: namedRef }]);
      raw.exec(`CREATE TRIGGER refuse_cursor_update BEFORE UPDATE ON usage_source_cursor
        BEGIN SELECT RAISE(ABORT, 'cursor write refused'); END`);

      const next = { ...cursor, byteOffset: 40, lastEventKey: 'replay-2' };
      await expect(
        cursors.commit(next, [
          { ...replay, eventKey: 'replay-2', accountRef: 'profile-b' },
        ]),
      ).rejects.toThrow('cursor write refused');
      expect(await cursors.load(cursor.sourceId, cursor.sourcePath)).toEqual(
        cursor,
      );
      expect(
        raw.prepare('SELECT event_key FROM session_usage_turns').all(),
      ).toEqual([{ event_key: replay.eventKey }]);
      expect(accountRows(raw)).toEqual([expectedAccountRow(replay.eventKey)]);
    } finally {
      raw.close();
    }
  });

  it('demotes historical replay when a measured live owner arrives later', async () => {
    const { raw, cursors, stats } = openStore();
    try {
      await cursors.commit(cursor, [replay]);
      await stats.recordUsage({
        sessionId: 'session-a',
        producer: 'sdk-owner',
        runId: 'run-a',
        turnId: 'turn-live',
        eventKey: 'live-1',
        modelId: 'model-a',
        providerId: 'anthropic',
        occurredAtMs: 100,
        inputTokens: 20,
        outputTokens: 1,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        knownCostMicroUsd: 7,
        costAuthority: 'provider-reported',
        source: 'live',
        pricingVersion: null,
        revision: 1,
        workspaceKey: '/synthetic',
        host: 'electron',
        coverageStartMs: 90,
        coverageEndMs: 110,
      });
      expect(
        raw
          .prepare(
            "SELECT billable FROM session_usage_turns WHERE source = 'replay'",
          )
          .get(),
      ).toMatchObject({ billable: 0 });
      expect(
        (await stats.getSessionStats('session-a', '/synthetic'))?.input_tokens,
      ).toBe(20);
    } finally {
      raw.close();
    }
  });

  it('commits more than the live sink queue capacity through the replay transaction', async () => {
    const { raw, cursors } = openStore();
    try {
      const events = Array.from({ length: 257 }, (_, index) => ({
        ...replay,
        eventKey: `replay-${index}`,
        occurredAtMs: 100 + index,
      }));
      await cursors.commit(
        { ...cursor, byteOffset: 257, lastEventKey: 'replay-256' },
        events,
      );
      expect(
        raw.prepare('SELECT COUNT(*) AS count FROM session_usage_turns').get(),
      ).toMatchObject({ count: 257 });
    } finally {
      raw.close();
    }
  });

  it('allows replay billing when the live lane has only unknown counters', async () => {
    const { raw, cursors, stats } = openStore();
    try {
      await stats.recordUsage({
        sessionId: 'session-a',
        producer: 'cli-lane',
        runId: 'run-a',
        turnId: 'turn-live',
        eventKey: 'live-unknown',
        modelId: 'model-a',
        providerId: 'anthropic',
        occurredAtMs: 100,
        inputTokens: null,
        outputTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        knownCostMicroUsd: null,
        costAuthority: 'unpriced',
        source: 'live',
        pricingVersion: null,
        revision: 1,
        workspaceKey: '/synthetic',
        host: 'electron',
        coverageStartMs: 90,
        coverageEndMs: 110,
      });
      await cursors.commit(cursor, [replay]);
      expect(
        raw
          .prepare(
            "SELECT billable FROM session_usage_turns WHERE source = 'replay'",
          )
          .get(),
      ).toMatchObject({ billable: 1 });
      expect(
        (await stats.getSessionStats('session-a', '/synthetic'))?.input_tokens,
      ).toBe(10);
    } finally {
      raw.close();
    }
  });

  it('does not bill replay inside a measured Codex checkpoint main thread', async () => {
    const { raw, cursors, stats } = openStore();
    try {
      await stats.recordUsage({
        sessionId: 'session-a',
        producer: 'codex-checkpoint',
        runId: 'thread-a',
        nativeThreadId: 'thread-a',
        turnId: 'turn-live',
        eventKey: 'checkpoint-1',
        modelId: 'model-a',
        providerId: 'codex',
        occurredAtMs: 100,
        inputTokens: 20,
        outputTokens: 1,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        knownCostMicroUsd: 7,
        costAuthority: 'provider-reported',
        source: 'live',
        pricingVersion: null,
        revision: 1,
        workspaceKey: '/synthetic',
        host: 'electron',
        coverageStartMs: 90,
        coverageEndMs: 110,
      });
      await cursors.commit({ ...cursor, sourceId: 'codex-rollout' }, [
        { ...replay, providerId: 'codex', nativeThreadId: 'thread-a' },
      ]);
      expect(
        raw
          .prepare(
            "SELECT billable FROM session_usage_turns WHERE source = 'replay'",
          )
          .get(),
      ).toMatchObject({ billable: 0 });
      expect(
        (await stats.getSessionStats('session-a', '/synthetic'))?.input_tokens,
      ).toBe(20);
    } finally {
      raw.close();
    }
  });
});

describe('usage write rollback', () => {
  /** A connection whose writes fail with SQLITE_FULL and whose ROLLBACK then fails too, as after SQLite's own rollback. */
  function failingStore() {
    const db = {
      exec: jest.fn((sql: string) => {
        if (sql === 'ROLLBACK')
          throw new Error('cannot rollback - no transaction is active');
      }),
      prepare: jest.fn(() => {
        throw Object.assign(new Error('database or disk is full'), {
          code: 'SQLITE_FULL',
        });
      }),
    };
    const store = { ready: async () => db as unknown as SqliteDatabase };
    const logger = { error: jest.fn() };
    const stats = new SessionStatsRepository(store, logger);
    return {
      db,
      logger,
      stats,
      cursors: new SqliteUsageCursorRepository(store, stats),
    };
  }

  it('rethrows the failed write, not the failed ROLLBACK, and logs the ROLLBACK failure', async () => {
    const { db, logger, cursors } = failingStore();
    await expect(cursors.commit(cursor, [replay])).rejects.toMatchObject({
      code: 'SQLITE_FULL',
    });
    expect(db.exec).toHaveBeenCalledWith('ROLLBACK');
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('ROLLBACK'),
      expect.objectContaining({
        message: 'cannot rollback - no transaction is active',
      }),
    );
  });
});
