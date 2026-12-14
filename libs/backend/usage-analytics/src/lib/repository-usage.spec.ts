import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { SessionStatsRepository, type SqliteDatabase } from '@ptah-extension/persistence-sqlite';
import { RepositoryIdentityBackfillService } from './repository-identity-backfill.service';

function fixture(): { raw: DatabaseSync; repository: SessionStatsRepository } {
  const raw = new DatabaseSync(':memory:');
  raw.exec(`CREATE TABLE sessions (session_id TEXT PRIMARY KEY, workspace_path TEXT, workspace_key TEXT);
    CREATE TABLE session_stats (session_id TEXT PRIMARY KEY, repository_id TEXT, worktree_path TEXT);
    CREATE TABLE session_usage_turns (session_id TEXT, repository_id TEXT, worktree_path TEXT,
      workspace_key TEXT, billable INTEGER, occurred_at_ms INTEGER, input_tokens INTEGER,
      output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
      known_cost_micro_usd INTEGER, source TEXT, repository_backfill_attempted_at_ms INTEGER,
      provider_id TEXT, model_id TEXT, producer TEXT DEFAULT 'sdk', run_id TEXT,
      native_thread_id TEXT, coverage_start_ms INTEGER, coverage_end_ms INTEGER,
       revision INTEGER DEFAULT 0, cost_authority TEXT DEFAULT 'unpriced', event_key TEXT);
    CREATE TABLE session_usage_turn_accounts (session_id TEXT NOT NULL, producer TEXT NOT NULL,
      event_key TEXT NOT NULL, account_ref TEXT NOT NULL, PRIMARY KEY (session_id, producer, event_key));
    CREATE INDEX idx_session_usage_backfill_rowid ON session_usage_turns (repository_id);
    CREATE INDEX idx_session_usage_live_session ON session_usage_turns (session_id, native_thread_id);
    CREATE INDEX idx_session_usage_live_thread ON session_usage_turns (native_thread_id);
    CREATE INDEX idx_session_usage_live_codex_run ON session_usage_turns (run_id, native_thread_id);
    CREATE TABLE session_usage_coverage (workspace_key TEXT PRIMARY KEY, first_captured_at_ms INTEGER,
      last_captured_at_ms INTEGER, live_first_captured_at_ms INTEGER, live_last_captured_at_ms INTEGER);
    CREATE TABLE usage_import_status (source_id TEXT PRIMARY KEY, state TEXT NOT NULL,
      window_start_ms INTEGER, first_pass_started_at_ms INTEGER, caught_up_at_ms INTEGER,
      last_pass_at_ms INTEGER, last_error TEXT, malformed_records INTEGER NOT NULL DEFAULT 0,
      skipped_records INTEGER NOT NULL DEFAULT 0, updated_at_ms INTEGER NOT NULL,
      cycle_incomplete INTEGER NOT NULL DEFAULT 0);`);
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
  return { raw, repository: new SessionStatsRepository({ ready: async () => db }) };
}

function sqlValue(value: unknown): string | number | null {
  if (typeof value === 'string' || typeof value === 'number' || value === null) return value;
  throw new Error('Unexpected SQL parameter');
}

describe('repository usage identity', () => {
  it('aggregates two worktrees, retains paths and exposes unknown coverage', async () => {
    const { raw, repository } = fixture();
    try {
      const insert = raw.prepare(`INSERT INTO session_usage_turns
      (session_id, repository_id, worktree_path, workspace_key, billable, occurred_at_ms,
       input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, known_cost_micro_usd,
       source, repository_backfill_attempted_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`);
      insert.run('a', 'git-common', '/repo/main', '/repo/main', 1, 10, 5, 0, 0, 0, 100, 'live');
      insert.run('b', 'git-common', '/repo/linked', '/repo/linked', 1, 20, null, 3, 0, 0, null, 'replay');
      insert.run('c', 'git-common', '/repo/linked', '/repo/linked', 0, 20, 999, 0, 0, 0, 999, 'replay');
      // The same worktree spelled with a trailing separator is one worktree.
      insert.run('d', 'git-common', '/repo/main/', '/repo/main', 1, 25, 2, 0, 0, 0, 50, 'live');
      const totals = await repository.getRepositoryUsageTotals('git-common', 0, 30);
      expect(totals).toMatchObject({ inputTokens: 7, outputTokens: 3,
        knownCostMicroUsd: 150, hasUnknownTokens: true,
        worktreePaths: ['/repo/linked', '/repo/main'] });
      expect(await repository.getRepositoryWorktreeTotals('git-common', 0, 30, [])).toEqual({ total: 2, rows: [
        { path: '/repo/main', inputTokens: 7, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
          knownCostMicroUsd: 150, hasUnknownTokens: false },
        { path: '/repo/linked', inputTokens: 0, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0,
          knownCostMicroUsd: null, hasUnknownTokens: true },
      ] });
    } finally { raw.close(); }
  });

  it('reads import statuses and treats a replay-only coverage row as no live coverage', async () => {
    const { raw, repository } = fixture();
    try {
      raw.prepare(`INSERT INTO usage_import_status (source_id, state, window_start_ms, caught_up_at_ms,
        last_pass_at_ms, updated_at_ms) VALUES ('grok-updates', 'caught-up', 10, 20, 20, 21)`).run();
      raw.prepare(`INSERT INTO session_usage_coverage (workspace_key, first_captured_at_ms, last_captured_at_ms)
        VALUES ('/repo/main', 1, 2)`).run();
      expect(await repository.getUsageImportStatuses()).toEqual([{ sourceId: 'grok-updates', state: 'caught-up',
        windowStartMs: 10, firstPassStartedAtMs: null, caughtUpAtMs: 20, lastPassAtMs: 20, lastError: null,
        cycleIncomplete: false, malformedRecords: 0, skippedRecords: 0, updatedAtMs: 21 }]);
      await expect(repository.getWorkspaceCoverage('/repo/main')).resolves.toBeNull();
    } finally { raw.close(); }
  });

  it('backfills existing and later live rows while isolating a non-git workspace', async () => {
    const { raw, repository } = fixture();
    try {
      const insert = raw.prepare(`INSERT INTO session_usage_turns
      (session_id, repository_id, worktree_path, workspace_key, billable, occurred_at_ms,
       input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, known_cost_micro_usd,
       source, repository_backfill_attempted_at_ms)
      VALUES (?, NULL, NULL, ?, 1, 10, 1, 0, 0, 0, NULL, 'live', NULL)`);
      insert.run('a', '/repo/main');
      insert.run('b', '/repo/linked');
      insert.run('c', '/scratch');
      const resolve = jest.fn(async (path: string) => ({
        repositoryId: path === '/scratch' ? 'nogit:/scratch' : 'git-common', worktreePath: path,
      }));
      const service = new RepositoryIdentityBackfillService(repository, { resolve }, { debug: jest.fn() });
      expect(await service.runOnce()).toEqual({ updated: 3, unresolved: 0 });
      insert.run('d', '/repo/main');
      expect(await service.runOnce()).toEqual({ updated: 1, unresolved: 0 });
      expect(resolve).toHaveBeenCalledTimes(4);
      expect(raw.prepare(`SELECT repository_id,worktree_path FROM session_usage_turns WHERE session_id='d'`).get())
        .toMatchObject({ repository_id: 'git-common', worktree_path: '/repo/main' });
      expect((await repository.getRepositoryUsageTotals('nogit:/scratch', 0, 30)).inputTokens).toBe(1);
    } finally { raw.close(); }
  });
});
