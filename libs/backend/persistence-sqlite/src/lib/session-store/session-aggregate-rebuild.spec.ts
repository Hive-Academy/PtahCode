import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import type { SessionUsageContribution as CollectedUsage } from '@ptah-extension/platform-core';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { SESSION_STORE_MIGRATIONS } from './session-store-migrations';
import { SessionStatsRepository, type SessionUsageContribution } from './session-stats-repository';
import { SqliteUsageCursorRepository, type UsageSourceCursor } from './usage-cursor-repository';

function sqlValue(value: unknown): string | number | null {
  if (typeof value === 'string' || typeof value === 'number' || value === null) return value;
  throw new Error('Unexpected SQL parameter');
}

/** A session store whose statements count their compiles and runs by SQL prefix. */
function openStore() {
  const raw = new DatabaseSync(':memory:');
  for (const migration of SESSION_STORE_MIGRATIONS) if (migration.sql) raw.exec(migration.sql);
  const prepares = new Map<string, number>();
  const runs = new Map<string, number>();
  const bump = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
  const db: Pick<SqliteDatabase, 'exec' | 'prepare'> = {
    exec: (sql) => raw.exec(sql),
    prepare: (sql) => {
      const key = sql.replace(/\s+/g, ' ').trim().slice(0, 40);
      bump(prepares, key);
      const statement = raw.prepare(sql);
      return {
        run: (...values: unknown[]) => {
          bump(runs, key);
          const result = statement.run(...values.map(sqlValue));
          return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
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
  return { raw, stats, cursors: new SqliteUsageCursorRepository(store, stats), prepares, runs };
}

/** Compiles or runs of the statements whose normalised SQL starts with `prefix`. */
function countOf(counts: ReadonlyMap<string, number>, prefix: string): number {
  return [...counts].reduce((sum, [key, count]) => sum + (key.startsWith(prefix) ? count : 0), 0);
}

const live = (overrides: Partial<SessionUsageContribution>): SessionUsageContribution => ({
  sessionId: 'claude-s', producer: 'sdk-owner', runId: 'run-claude', turnId: 'turn-1', eventKey: 'live-1',
  modelId: 'claude-sonnet-4-5', providerId: 'anthropic', occurredAtMs: 1_500,
  inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0,
  knownCostMicroUsd: 50, costAuthority: 'provider-reported', source: 'live', pricingVersion: null, revision: 1,
  workspaceKey: '/work/a', coverageStartMs: 1_000, coverageEndMs: 2_000, ...overrides,
});

const replay = (sessionId: string, eventKey: string, occurredAtMs: number, revision = 1): CollectedUsage => {
  const codex = sessionId === 'codex-t';
  return {
    sessionId, producer: 'transcript-replay', runId: sessionId, nativeThreadId: sessionId,
    turnId: null, eventKey, parentSessionId: null, subagentId: null,
    providerId: codex ? 'openai-codex' : 'anthropic', occurredAtMs, revision,
    models: [{ modelId: codex ? 'gpt-5-codex' : 'claude-sonnet-4-5', inputTokens: 7, outputTokens: 3,
      cacheReadTokens: 2, cacheCreationTokens: 1, knownCostMicroUsd: null, costAuthority: 'unpriced' }],
    totalCostMicroUsd: null, totalCostAuthority: 'unpriced', pricingVersion: null,
    workspaceKey: codex ? '/work/b' : '/work/a', host: 'electron',
    source: 'replay', missingReason: null, billable: true, coverageStartMs: null, coverageEndMs: null,
  };
};

const cursor = (byteOffset: number): UsageSourceCursor => ({
  sourceId: 'claude-jsonl', sourcePath: '/synthetic/session.jsonl',
  fingerprint: 'fixture', mtimeMs: 1, byteOffset, lastEventKey: null,
});

async function seedLive(stats: SessionStatsRepository): Promise<void> {
  await stats.recordUsage(live({}));
  // A Codex checkpoint in a Ptah session owns the replay rows of its native thread.
  await stats.recordUsage(live({
    sessionId: 'ptah-x', producer: 'codex-checkpoint', runId: 'codex-t', nativeThreadId: 'codex-t',
    eventKey: 'checkpoint-1', modelId: 'gpt-5-codex', providerId: 'openai-codex', occurredAtMs: 5_500,
    workspaceKey: '/work/b', coverageStartMs: 5_000, coverageEndMs: 6_000,
  }));
}

/** Inside and outside each live window, for both ownership paths, plus a same-key rewrite into a window. */
const CHUNK: readonly CollectedUsage[] = [
  replay('claude-s', 'claude-1', 1_200),
  replay('claude-s', 'claude-2', 2_500),
  replay('codex-t', 'codex-1', 5_400),
  replay('codex-t', 'codex-2', 7_000),
  replay('claude-s', 'claude-3', 2_600),
  replay('claude-s', 'claude-3', 1_800, 2),
];

function ledgerState(raw: DatabaseSync) {
  return {
    rows: raw.prepare(`SELECT session_id, producer, event_key, model_id, occurred_at_ms, revision, billable,
      input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, known_cost_micro_usd
      FROM session_usage_turns ORDER BY session_id, event_key, model_id`).all(),
    stats: raw.prepare(`SELECT session_id, provider_id, workspace_key, started_at_ms, last_usage_at_ms, status,
      input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, known_cost_micro_usd, has_unpriced,
      source, revision, finalize_revision FROM session_stats ORDER BY session_id`).all(),
  };
}

describe('session aggregate rebuild', () => {
  it('leaves the same rows, billable flags and totals as committing the events one at a time', async () => {
    const batched = openStore();
    const single = openStore();
    try {
      await seedLive(batched.stats);
      await seedLive(single.stats);
      await batched.cursors.commit(cursor(CHUNK.length), CHUNK);
      for (const [index, event] of CHUNK.entries()) await single.cursors.commit(cursor(index + 1), [event]);

      const state = ledgerState(batched.raw);
      expect(state).toEqual(ledgerState(single.raw));
      const billable = (state.rows as { event_key: string; billable: number }[])
        .filter((row) => row.event_key.startsWith('claude-') || row.event_key.startsWith('codex-'))
        .map((row) => `${row.event_key}:${row.billable}`);
      expect(billable).toEqual(['claude-1:0', 'claude-2:1', 'claude-3:0', 'codex-1:0', 'codex-2:1']);
      const totals = (state.stats as { session_id: string; input_tokens: number }[])
        .map((row) => `${row.session_id}:${row.input_tokens}`);
      expect(totals).toEqual(['claude-s:107', 'codex-t:7', 'ptah-x:100']);
    } finally {
      batched.raw.close();
      single.raw.close();
    }
  });

  it('widens workspace coverage as committing the events one at a time does', async () => {
    const batched = openStore();
    const single = openStore();
    try {
      await seedLive(batched.stats);
      await seedLive(single.stats);
      const chunk = CHUNK.slice(0, 4);
      await batched.cursors.commit(cursor(chunk.length), chunk);
      for (const [index, event] of chunk.entries()) await single.cursors.commit(cursor(index + 1), [event]);
      const coverage = (raw: DatabaseSync) => raw.prepare('SELECT * FROM session_usage_coverage ORDER BY workspace_key').all();
      expect(coverage(batched.raw)).toEqual(coverage(single.raw));
      expect(coverage(batched.raw)).toEqual([
        expect.objectContaining({ workspace_key: '/work/a', first_captured_at_ms: 1_500, last_captured_at_ms: 2_500,
          live_first_captured_at_ms: 1_500, live_last_captured_at_ms: 1_500 }),
        expect.objectContaining({ workspace_key: '/work/b', first_captured_at_ms: 5_500, last_captured_at_ms: 7_000 }),
      ]);
    } finally {
      batched.raw.close();
      single.raw.close();
    }
  });

  it('rebuilds each touched session aggregate once per commit and prepares each statement once', async () => {
    const { raw, stats, cursors, prepares, runs } = openStore();
    try {
      await seedLive(stats);
      runs.clear();
      prepares.clear();
      await cursors.commit(cursor(CHUNK.length), CHUNK);
      // Two replay sessions touched by six events: one aggregate upsert and one coverage widen each.
      expect(countOf(runs, 'INSERT INTO session_stats ( session_id,')).toBe(2);
      expect(countOf(runs, 'INSERT INTO session_usage_coverage (work')).toBe(2);
      expect(countOf(runs, 'UPDATE session_usage_turns AS replay SET')).toBe(CHUNK.length);
      expect(countOf(prepares, 'UPDATE session_usage_turns AS replay SET')).toBe(1);

      await cursors.commit(cursor(CHUNK.length + 1), [replay('claude-s', 'claude-4', 2_700)]);
      expect(countOf(prepares, 'UPDATE session_usage_turns AS replay SET')).toBe(1);
      // The live seed writes already compiled the aggregate upsert on this connection.
      expect(countOf(prepares, 'INSERT INTO session_stats ( session_id,')).toBe(0);
    } finally {
      raw.close();
    }
  });

  it('keeps the live write path rebuilding its own session on every event', async () => {
    const { raw, stats, runs } = openStore();
    try {
      await seedLive(stats);
      await stats.recordUsage(live({ eventKey: 'live-2', occurredAtMs: 1_900, inputTokens: 5 }));
      expect(countOf(runs, 'INSERT INTO session_stats ( session_id,')).toBe(3);
      const row = raw.prepare("SELECT input_tokens FROM session_stats WHERE session_id = 'claude-s'").get();
      expect(row).toEqual({ input_tokens: 105 });
    } finally {
      raw.close();
    }
  });
});
