import { DatabaseSync } from 'node:sqlite';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { SESSION_STORE_MIGRATIONS } from './session-store-migrations';
import { SessionStatsRepository, type SessionUsageContribution } from './session-stats-repository';
import { billableAnalyticsUsageSql, replayExclusionArg, replayExclusionSql } from './usage-analytics-sql';

function sqlValue(value: unknown): string | number | null {
  if (typeof value === 'string' || typeof value === 'number' || value === null) return value;
  throw new Error('Unexpected SQL parameter');
}

function openTestStore(): { ready(): Promise<Pick<SqliteDatabase, 'exec' | 'prepare'>>; close(): void; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  for (const migration of SESSION_STORE_MIGRATIONS) if (migration.sql) raw.exec(migration.sql);
  const db: Pick<SqliteDatabase, 'exec' | 'prepare'> = {
    exec: (sql) => raw.exec(sql),
    prepare: (sql) => {
      const statement = raw.prepare(sql);
      return {
        run: (...params: unknown[]) => {
          const result = statement.run(...params.map(sqlValue));
          return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
        },
        get: (...params: unknown[]) => statement.get(...params.map(sqlValue)),
        all: (...params: unknown[]) => statement.all(...params.map(sqlValue)),
        iterate: function* (...params: unknown[]): IterableIterator<unknown> {
          for (const row of statement.iterate(...params.map(sqlValue))) yield row;
        },
      };
    },
  };
  return { ready: async () => db, close: () => raw.close(), raw };
}

function queryPlan(raw: DatabaseSync, sql: string): string[] {
  return raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((row) => String((row as { detail: unknown }).detail));
}

const WINDOW = 172_800_000;
const base: SessionUsageContribution = {
  sessionId: 'session-a', producer: 'sdk', runId: 'run-a', turnId: 'turn-a', eventKey: 'live-a',
  modelId: 'model-a', providerId: 'anthropic', occurredAtMs: 86_400_000,
  inputTokens: 20, outputTokens: 10, cacheReadTokens: 3, cacheWriteTokens: 2,
  knownCostMicroUsd: null, costAuthority: 'unpriced', source: 'live', pricingVersion: null, revision: 1,
  workspaceKey: '/work/a', repositoryId: 'repo-a', worktreePath: '/work/a',
};
const imported = (providerId: string, nativeId: string): SessionUsageContribution => ({
  ...base, sessionId: nativeId, runId: nativeId, nativeThreadId: nativeId, producer: 'usage-import',
  eventKey: `${nativeId}:turn`, providerId, modelId: `${providerId}-model`, source: 'replay',
});

describe('usage analytics SQL', () => {
  describe('overlap query plan', () => {
    it('searches each ownership branch of the overlap check through an index', () => {
      const store = openTestStore();
      try {
        const plan = queryPlan(store.raw, `SELECT t.rowid FROM session_usage_turns t WHERE ${billableAnalyticsUsageSql('t')}`);
        const liveSteps = plan.filter((detail) => /\blive\b/.test(detail));
        expect(liveSteps.filter((detail) => detail.startsWith('SCAN live'))).toEqual([]);
        expect(liveSteps).toEqual([
          // The S0013 live-only indexes: a probe never walks the replay rows of its key.
          expect.stringMatching(/^SEARCH live USING INDEX idx_session_usage_live_thread \(native_thread_id=\?/),
          expect.stringMatching(/^SEARCH live USING INDEX idx_session_usage_live_codex_run \(run_id=\? AND native_thread_id=\?/),
          expect.stringMatching(/^SEARCH live USING INDEX idx_session_usage_live_session \(session_id=\?/),
          expect.stringMatching(/^SEARCH live USING INDEX idx_session_usage_live_session \(session_id=\? AND native_thread_id=\?/),
        ]);
      } finally {
        store.close();
      }
    });

    it('keeps the workspace summary free of a full scan of live rows', () => {
      const store = openTestStore();
      try {
        const plan = queryPlan(store.raw, `SELECT COUNT(*) FROM session_usage_turns t
          LEFT JOIN sessions s ON s.session_id = t.session_id
          WHERE ${billableAnalyticsUsageSql('t')} AND ${replayExclusionSql('t')}
            AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ? AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?`);
        expect(plan.filter((detail) => detail.startsWith('SCAN live'))).toEqual([]);
      } finally {
        store.close();
      }
    });
  });

  describe('Codex replay overlap accounts', () => {
    const thread = 'shared-thread';
    const readBillableReplays = (raw: DatabaseSync) =>
      raw.prepare(`SELECT t.event_key FROM session_usage_turns t
        WHERE t.source = 'replay' AND ${billableAnalyticsUsageSql('t')} ORDER BY t.event_key`).all();

    it.each([
      ['checkpoint native thread', 'codex-checkpoint', thread],
      ['checkpoint run-id fallback', 'codex-checkpoint', null],
      ['lane native thread', 'cli-lane', thread],
    ] as const)('filters only the matching account through the %s probe', async (_label, producer, nativeThreadId) => {
      const store = openTestStore();
      try {
        const repository = new SessionStatsRepository(store);
        await repository.recordUsage({
          ...base, producer, runId: thread, nativeThreadId, providerId: 'openai-codex', accountRef: 'profile-a',
        });
        const replay = imported('codex-cli', thread);
        await repository.recordUsage({ ...replay, eventKey: 'same', accountRef: 'profile-a' });
        await repository.recordUsage({ ...replay, eventKey: 'other', accountRef: 'profile-b' });
        await repository.recordUsage({ ...replay, eventKey: 'ambient' });

        // Historical rows can still be marked billable. Exercise the read predicate independently.
        store.raw.exec("UPDATE session_usage_turns SET billable = 1 WHERE source = 'replay'");
        expect(readBillableReplays(store.raw)).toEqual([{ event_key: 'ambient' }, { event_key: 'other' }]);
      } finally {
        store.close();
      }
    });

    it.each([
      ['Codex legacy ambient', 'openai-codex', undefined, undefined],
      ['native-id provider with different accounts', 'grok', 'profile-a', 'profile-b'],
    ] as const)('still filters a matching thread for %s', async (_label, providerId, liveRef, replayRef) => {
      const store = openTestStore();
      try {
        const repository = new SessionStatsRepository(store);
        await repository.recordUsage({
          ...base, producer: 'cli-lane', nativeThreadId: thread, providerId, accountRef: liveRef,
        });
        await repository.recordUsage({ ...imported(providerId, thread), accountRef: replayRef });
        store.raw.exec("UPDATE session_usage_turns SET billable = 1 WHERE source = 'replay'");
        expect(readBillableReplays(store.raw)).toEqual([]);
      } finally {
        store.close();
      }
    });
  });

  describe('replay exclusion', () => {
    it('binds each canonical provider with its stored aliases', () => {
      expect(JSON.parse(replayExclusionArg({ excludeReplayProviders: ['kimi-cli', 'grok'] }))).toEqual(['kimi-cli', 'kimi', 'grok']);
      expect(replayExclusionArg()).toBe('[]');
      expect(() => replayExclusionArg({ excludeReplayProviders: [''] })).toThrow();
    });

    it('drops only the named providers\' replay rows from every analytics read', async () => {
      const store = openTestStore();
      try {
        const repository = new SessionStatsRepository(store);
        await repository.recordUsage({ ...base, providerId: 'kimi-cli', modelId: 'kimi-model', sessionId: 'live-kimi' });
        await repository.recordUsage(imported('kimi', 'kimi-native'));
        await repository.recordUsage(imported('grok', 'grok-native'));
        const filter = { excludeReplayProviders: ['kimi-cli'] };
        const groups = async (options?: typeof filter) =>
          (await repository.getWorkspaceUsageGroups('/work/a', 0, WINDOW, [], options))
            .map((group) => `${group.provider_id}:${group.source}`).sort();

        expect(await groups()).toEqual(['grok:replay', 'kimi-cli:live', 'kimi-cli:replay']);
        expect(await groups(filter)).toEqual(['grok:replay', 'kimi-cli:live']);
        expect(await repository.getWorkspaceSessionCount('/work/a', 0, WINDOW)).toBe(3);
        expect(await repository.getWorkspaceSessionCount('/work/a', 0, WINDOW, filter)).toBe(2);
        expect(await repository.getWorkspaceMessageCount('/work/a', 0, WINDOW, filter)).toBe(2);
        expect((await repository.getWorkspaceTopSessions('/work/a', 0, WINDOW, [], filter))
          .map((session) => session.session_id).sort()).toEqual(['grok-native', 'live-kimi']);
        expect((await repository.getAnalyticsValuationRows('/work/a', 0, WINDOW, filter))
          .map((row) => row.nativeSessionId).sort()).toEqual(['grok-native', 'live-kimi']);
        expect((await repository.getRepositoryUsageTotals('repo-a', 0, WINDOW)).inputTokens).toBe(60);
        expect((await repository.getRepositoryUsageTotals('repo-a', 0, WINDOW, [], filter)).inputTokens).toBe(40);
        const worktrees = await repository.getRepositoryWorktreeTotals('repo-a', 0, WINDOW, [], undefined, filter);
        expect(worktrees).toEqual({ total: 1, rows: [expect.objectContaining({ path: '/work/a', inputTokens: 40 })] });
      } finally {
        store.close();
      }
    });
  });
});
