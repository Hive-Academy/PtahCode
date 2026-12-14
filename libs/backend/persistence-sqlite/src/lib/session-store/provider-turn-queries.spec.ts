import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { SqliteMigrationRunner } from '../migration-runner';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { ledgerWorkspaceKey } from './ledger-workspace-key';
import { codexLaneWindows, codexReplayCounts, hasWorkspaceCodexRun, usageTurnHighWater } from './provider-turn-queries';
import { SESSION_STORE_MIGRATIONS } from './session-store-migrations';

const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };

describe('hasWorkspaceCodexRun', () => {
  it('matches imported Codex turns only within the account, workspace and range', async () => {
    const raw = new DatabaseSync(':memory:');
    try {
      const db = raw as unknown as SqliteDatabase;
      await new SqliteMigrationRunner(db, logger).applyAll(SESSION_STORE_MIGRATIONS, { vecExtensionLoaded: false });
      const workspace = '/work/a';
      raw.prepare(`INSERT INTO session_usage_turns
        (session_id, producer, run_id, turn_id, model_id, event_key, occurred_at_ms, provider_id,
         input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_authority,
         source, revision, workspace_key, native_thread_id)
        VALUES ('thread', 'transcript-replay', 'thread', '', 'gpt', 'event', 100, 'codex',
          10, 1, 0, 0, 'unpriced', 'replay', 1, ?, 'thread')`).run(ledgerWorkspaceKey(workspace));
      raw.exec(`INSERT INTO session_usage_turn_accounts (session_id, producer, event_key, account_ref)
        VALUES ('thread', 'transcript-replay', 'event', 'account-a')`);
      const store = { ready: async () => db };
      expect(await codexReplayCounts(store, workspace, 'thread', 'account-a', 0, 200)).toEqual(new Map([[100, 1]]));
      expect(await codexReplayCounts(store, workspace, 'thread', 'ambient', 0, 200)).toEqual(new Map());
      expect(await codexReplayCounts(store, '/work/b', 'thread', 'account-a', 0, 200)).toEqual(new Map());
      expect(await codexReplayCounts(store, workspace, 'thread', 'account-a', 0, 100)).toEqual(new Map());
      // A row stored after the snapshot high-water does not count.
      const high = await usageTurnHighWater(store);
      raw.prepare(`INSERT INTO session_usage_turns
        (session_id, producer, run_id, turn_id, model_id, event_key, occurred_at_ms, provider_id,
         input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_authority,
         source, revision, workspace_key, native_thread_id)
        VALUES ('thread', 'transcript-replay', 'thread', '', 'gpt', 'event-late', 100, 'codex',
          10, 1, 0, 0, 'unpriced', 'replay', 1, ?, 'thread')`).run(ledgerWorkspaceKey(workspace));
      raw.exec(`INSERT INTO session_usage_turn_accounts (session_id, producer, event_key, account_ref)
        VALUES ('thread', 'transcript-replay', 'event-late', 'account-a')`);
      expect(await codexReplayCounts(store, workspace, 'thread', 'account-a', 0, 200, high)).toEqual(new Map([[100, 1]]));
      expect(await codexReplayCounts(store, workspace, 'thread', 'account-a', 0, 200)).toEqual(new Map([[100, 2]]));
    } finally {
      raw.close();
    }
  });

  it('reports a CLI lane row as a bounded window and leaves it out of the checkpoint-only match', async () => {
    const raw = new DatabaseSync(':memory:');
    try {
      const db = raw as unknown as SqliteDatabase;
      await new SqliteMigrationRunner(db, logger).applyAll(SESSION_STORE_MIGRATIONS, { vecExtensionLoaded: false });
      const workspace = '/work/a';
      raw.prepare(`INSERT INTO session_usage_turns
        (session_id, producer, run_id, turn_id, model_id, event_key, occurred_at_ms, provider_id,
         input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_authority,
         source, revision, workspace_key, native_thread_id, coverage_start_ms, coverage_end_ms)
        VALUES ('lane-session', 'cli-lane', 'run', 'turn', 'gpt-5', 'event', 150, 'openai-codex',
          100, 20, 0, 0, 'unpriced', 'live', 1, ?, 'thread', 100, 200)`).run(ledgerWorkspaceKey(workspace));
      const store = { ready: async () => db };
      expect(await codexLaneWindows(store, workspace, 'thread', 'ambient', 0, 300)).toEqual([{ startMs: 100, endMs: 200 }]);
      expect(await hasWorkspaceCodexRun(store, workspace, 'thread', 'ambient', 0, 300)).toBe(true);
      expect(await hasWorkspaceCodexRun(store, workspace, 'thread', 'ambient', 0, 300, false)).toBe(false);
    } finally {
      raw.close();
    }
  });

  it.each(['codex-checkpoint', 'cli-lane'])('scopes %s matches by account', async (producer) => {
    const raw = new DatabaseSync(':memory:');
    try {
      const db = raw as unknown as SqliteDatabase;
      await new SqliteMigrationRunner(db, logger).applyAll(SESSION_STORE_MIGRATIONS, { vecExtensionLoaded: false });
      const workspace = '/work/a';
      const thread = 'shared-thread';
      const insert = raw.prepare(`INSERT INTO session_usage_turns
        (session_id, producer, run_id, turn_id, model_id, event_key, occurred_at_ms, provider_id,
         input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_authority,
         source, revision, workspace_key, native_thread_id)
        VALUES (?, ?, 'run', 'turn', 'gpt-5', 'event', ?, 'openai-codex',
          100, 20, 0, 0, 'unpriced', 'live', 1, ?, ?)`);
      insert.run('named-session', producer, 100, ledgerWorkspaceKey(workspace), thread);
      insert.run('legacy-session', producer, 200, ledgerWorkspaceKey(workspace), thread);
      raw.prepare(`INSERT INTO session_usage_turn_accounts (session_id, producer, event_key, account_ref)
        VALUES ('named-session', ?, 'event', 'account-a')`).run(producer);
      const store = { ready: async () => db };

      expect(await hasWorkspaceCodexRun(store, workspace, thread, 'account-a', 0, 150)).toBe(true);
      expect(await hasWorkspaceCodexRun(store, workspace, thread, 'account-b', 0, 300)).toBe(false);
      expect(await hasWorkspaceCodexRun(store, workspace, thread, 'ambient', 0, 150)).toBe(false);
      expect(await hasWorkspaceCodexRun(store, workspace, thread, 'ambient', 150, 300)).toBe(true);
      expect(await hasWorkspaceCodexRun(store, workspace, thread, 'account-a', 150, 300)).toBe(false);
    } finally {
      raw.close();
    }
  });

  it.each([['empty', ''], ['too long', 'a'.repeat(129)]])(
    'refuses an %s account reference before the query',
    async (_name, accountRef) => {
      const ready = jest.fn();
      await expect(hasWorkspaceCodexRun({ ready }, '/work/a', 'thread', accountRef, 0, 1)).rejects.toThrow();
      expect(ready).not.toHaveBeenCalled();
    },
  );
});
