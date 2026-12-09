import 'reflect-metadata';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { canonicalUsageProviderId } from '@ptah-extension/shared';
import type { SessionUsageContribution } from '@ptah-extension/platform-core';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { SESSION_STORE_MIGRATIONS } from './session-store-migrations';
import { SessionStatsRepository } from './session-stats-repository';
import { SqliteUsageCursorRepository } from './usage-cursor-repository';

/**
 * ADVISORY perf spec for the usage-import worker (TASK_2026_2422): one
 * collector chunk commit, including the
 * per-event replay demotion and the session aggregate rebuild, must stay short
 * enough that a main-thread writer waiting on `busy_timeout` does not notice.
 * Opt-in: CI does not run it, and it is never a gate. Run with:
 *
 *   PTAH_PERF_SPECS=1 npx jest --config libs/backend/persistence-sqlite/jest.config.ts \
 *     --runInBand --coverage=false --runTestsByPath \
 *     libs/backend/persistence-sqlite/src/lib/session-store/usage-import-commit.perf.spec.ts
 *
 * Shape of the measurement:
 * - A file-backed `node:sqlite` database in WAL mode with the session-store
 *   pragmas, `SESSION_STORE_MIGRATIONS`, and `wal_autocheckpoint = 0` as the
 *   worker connection sets it, so no checkpoint runs inside a timed COMMIT.
 * - 100k seeded ledger rows: live and replay rows for Claude, Codex and the
 *   four native-id import providers, spread over 8 workspaces. Live rows carry
 *   coverage windows; the replay rows inside a window are seeded demoted.
 * - Each timed run commits one chunk into its own seeded target session, whose
 *   live rows overlap half of the chunk's events, so the demotion UPDATE and its
 *   `EXISTS` ownership probes do real work on every event.
 * - The chunk size is the event count of 1 MiB of the SMALLEST realistic
 *   usage-bearing line of each format (a Claude assistant line, a Codex
 *   `token_count` line). Real transcripts interleave large user and tool lines,
 *   so this is an upper bound on events per 1 MiB chunk.
 *
 * `node:sqlite` is used because the installed better-sqlite3 targets the
 * Electron ABI; the SQL, pragmas and engine family match production. The
 * production slow-commit warning is the real-ABI measurement.
 *
 * Only a generous ceiling is asserted (see `COMMIT_CEILING_MS`), so the spec
 * catches a pathological regression without flaking on a busy machine. The
 * p50/p95 lines it prints decide the chunk size (a p95 above 50 ms means the
 * service's `BYTE_BUDGET` should shrink), and the per-statement totals name what dominates a commit.
 */

const PERF_ENABLED = process.env['PTAH_PERF_SPECS'] === '1';
const perfDescribe = PERF_ENABLED ? describe : describe.skip;

jest.setTimeout(600_000);

/** Chunk size in KiB: 1024 by default; `PTAH_PERF_CHUNK_KIB=256` measures the smaller budget. */
const CHUNK_KIB = Number(process.env['PTAH_PERF_CHUNK_KIB'] ?? '1024');
const CHUNK_BYTES = CHUNK_KIB * 1024;
const RUNS = 10;
const SEED_ROWS = 100_000;
/** Rows (live plus replay) in each of the 2 x RUNS target sessions. */
const TARGET_SESSION_ROWS = 1_000;
/** Rows (live plus replay) in each background session. */
const BACKGROUND_SESSION_ROWS = 40;
/** Spacing between seeded live turns; replay rows sit on or between them. */
const SLOT_MS = 20_000;
/** Half-width of a live row's coverage window. */
const COVERAGE_HALF_MS = 5_000;
/**
 * Regression ceiling for p95, NOT the target (100 ms per commit, the worker's
 * slow-commit warning; 50 ms for the chunk size): 1 ms per KiB of chunk. The first measurement
 * (2026-12, Windows dev laptop) was p95 about 13 s (Claude) and 15 s (Codex)
 * at 1 MiB, roughly 8 ms per event: the replay demotion was re-prepared per
 * event, its ownership probes walked every replay row of the session, and the
 * aggregate was rebuilt per event. With cached statements, the S0013 live-only
 * indexes and one aggregate rebuild per commit (batch 18c) p95 was about
 * 315 ms (Claude) and 305 ms (Codex) at 1 MiB, and 83 ms and 95 ms at 256 KiB.
 * The ceiling sits about 3x above that, so the spec flags a lost index or a
 * per-event rebuild without flaking on a busy machine.
 */
const COMMIT_CEILING_MS = CHUNK_KIB;
const BASE_MS = Date.UTC(2026, 0, 1);
const WORKSPACES = Array.from({ length: 8 }, (_, index) => `/perf/workspace-${index}`);

type ProviderKind = 'claude' | 'codex' | 'grok' | 'kimi-cli' | 'opencode' | 'antigravity';
const PROVIDERS: readonly ProviderKind[] = ['claude', 'codex', 'grok', 'kimi-cli', 'opencode', 'antigravity'];
const MODEL_BY_PROVIDER: Record<ProviderKind, string> = {
  claude: 'claude-sonnet-4-5', codex: 'gpt-5-codex', grok: 'grok-code-fast-1',
  'kimi-cli': 'kimi-k2', opencode: 'opencode-default', antigravity: 'gemini-2.5-pro',
};

/** The smallest usage-bearing Claude transcript line (an assistant tool_use turn). */
const CLAUDE_LINE = JSON.stringify({
  parentUuid: '0b3f6a52-6f8e-4c4c-9a3e-1f0c2a7d5e11', isSidechain: false, userType: 'external',
  cwd: '/home/dev/projects/app', sessionId: '7e5a1c2b-3d4f-4a6b-8c9d-0e1f2a3b4c5d',
  version: '2.0.14', gitBranch: 'main',
  message: {
    id: 'msg_01AbCdEfGhIjKlMnOpQrStUv', type: 'message', role: 'assistant',
    model: 'claude-sonnet-4-5-20250929',
    content: [{ type: 'tool_use', id: 'toolu_01AbCdEfGhIjKlMnOpQrStUv', name: 'Read',
      input: { file_path: '/home/dev/projects/app/src/index.ts' } }],
    stop_reason: null, stop_sequence: null,
    usage: { input_tokens: 4, cache_creation_input_tokens: 1_234, cache_read_input_tokens: 45_678,
      cache_creation: { ephemeral_5m_input_tokens: 1_234, ephemeral_1h_input_tokens: 0 },
      output_tokens: 321, service_tier: 'standard' },
  },
  requestId: 'req_011CTAbCdEfGhIjKlMnOpQr', type: 'assistant',
  uuid: '5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a', timestamp: '2026-01-01T00:00:00.000Z',
}) + '\n';

/** The smallest usage-bearing Codex rollout line (an `event_msg` token count). */
const CODEX_LINE = JSON.stringify({
  timestamp: '2026-01-01T00:00:00.000Z', type: 'event_msg',
  payload: {
    type: 'token_count',
    info: {
      total_token_usage: { input_tokens: 123_456, cached_input_tokens: 98_765, output_tokens: 4_321,
        reasoning_output_tokens: 2_048, total_tokens: 127_777 },
      last_token_usage: { input_tokens: 12_345, cached_input_tokens: 9_876, output_tokens: 432,
        reasoning_output_tokens: 204, total_tokens: 12_777 },
      model_context_window: 272_000,
    },
    rate_limits: {
      primary: { used_percent: 12, window_minutes: 300, resets_in_seconds: 12_345 },
      secondary: { used_percent: 3, window_minutes: 10_080, resets_in_seconds: 123_456 },
    },
  },
}) + '\n';

const CLAUDE_LINE_BYTES = Buffer.byteLength(CLAUDE_LINE);
const CODEX_LINE_BYTES = Buffer.byteLength(CODEX_LINE);
const CLAUDE_EVENTS_PER_CHUNK = Math.floor(CHUNK_BYTES / CLAUDE_LINE_BYTES);
const CODEX_EVENTS_PER_CHUNK = Math.floor(CHUNK_BYTES / CODEX_LINE_BYTES);

function sqlValue(value: unknown): string | number | null {
  if (typeof value === 'string' || typeof value === 'number' || value === null) return value;
  throw new Error('Unexpected SQL parameter');
}

/**
 * Opens the session store on `file`. Every statement the repositories run adds
 * its wall time to `statementMs`, keyed by its normalised SQL prefix, so a slow
 * result names the statement that dominates it.
 */
function openFileStore(file: string, statementMs: Map<string, number>) {
  const raw = new DatabaseSync(file);
  // The SessionStoreDatabase pragmas, then the worker connection's checkpoint setting.
  raw.exec('PRAGMA journal_mode = WAL');
  raw.exec('PRAGMA foreign_keys = ON');
  raw.exec('PRAGMA synchronous = NORMAL');
  raw.exec('PRAGMA busy_timeout = 5000');
  for (const migration of SESSION_STORE_MIGRATIONS) if (migration.sql) raw.exec(migration.sql);
  raw.exec('PRAGMA wal_autocheckpoint = 0');
  const db: Pick<SqliteDatabase, 'exec' | 'prepare'> = {
    exec: (sql) => raw.exec(sql),
    prepare: (sql) => {
      const text = sql.replace(/\s+/g, ' ').trim().slice(0, 90);
      const measure = <T>(key: string, fn: () => T): T => {
        const startedAt = performance.now();
        try {
          return fn();
        } finally {
          statementMs.set(key, (statementMs.get(key) ?? 0) + performance.now() - startedAt);
        }
      };
      // Compiling is timed too; the write path caches statements per connection.
      const statement = measure(`prepare ${text}`, () => raw.prepare(sql));
      const timed = <T>(fn: () => T): T => measure(`execute ${text}`, fn);
      return {
        run: (...values: unknown[]) => timed(() => {
          const result = statement.run(...values.map(sqlValue));
          return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
        }),
        get: (...values: unknown[]) => timed(() => statement.get(...values.map(sqlValue))),
        all: (...values: unknown[]) => timed(() => statement.all(...values.map(sqlValue))),
        iterate: function* (...values: unknown[]): IterableIterator<unknown> {
          yield* statement.iterate(...values.map(sqlValue));
        },
      };
    },
  };
  const store = { ready: async () => db };
  const stats = new SessionStatsRepository(store);
  return { raw, cursors: new SqliteUsageCursorRepository(store, stats) };
}

/** Where each provider's live and replay rows live, as the collectors and live lanes write them. */
function sessionIdentity(provider: ProviderKind, id: string) {
  const thread = `${provider}-thread-${id}`;
  switch (provider) {
    case 'claude':
      // SDK owner and the Claude transcript share the session id (ownership by session_id).
      return { thread, live: { sessionId: thread, producer: 'sdk-owner', runId: `run-${id}`, nativeThreadId: null } };
    case 'codex':
      // Codex checkpoint rows sit in the Ptah session and own replay through the thread id.
      return { thread, live: { sessionId: `ptah-${id}`, producer: 'codex-checkpoint', runId: thread, nativeThreadId: thread } };
    default:
      // Native-id providers: a CLI lane row owns replay through its native thread id.
      return { thread, live: { sessionId: `ptah-${id}`, producer: 'cli-lane', runId: `run-${id}`, nativeThreadId: thread } };
  }
}

/** Each seeded session gets its own 4-hour stretch of time. */
function sessionBaseMs(sessionIndex: number): number {
  return BASE_MS + sessionIndex * 4 * 60 * 60 * 1_000;
}

function slotTime(baseMs: number, slot: number): number {
  return baseMs + slot * SLOT_MS;
}

/** Seeds `rows` ledger rows for one session: one live row and one replay row per slot. */
function seedSession(
  insert: ReturnType<DatabaseSync['prepare']>,
  provider: ProviderKind,
  id: string,
  baseMs: number,
  rows: number,
  workspace: string,
): void {
  const { thread, live } = sessionIdentity(provider, id);
  const model = MODEL_BY_PROVIDER[provider];
  const providerId = canonicalUsageProviderId(provider, model);
  for (let slot = 0; slot < rows / 2; slot++) {
    const at = slotTime(baseMs, slot);
    insert.run(live.sessionId, live.producer, live.runId, `turn-${slot}`, model, `live:${thread}:${slot}`,
      at, providerId, 1_200 + slot, 300, 40_000, 800, 4_200, 'provider-reported', 'reported', 'live', null,
      1, workspace, 'electron', live.nativeThreadId, null, workspace, null, 1,
      at - COVERAGE_HALF_MS, at + COVERAGE_HALF_MS);
    // Odd slots replay the live turn (inside its window, demoted); even slots fall between windows.
    const inside = slot % 2 === 1;
    insert.run(thread, 'transcript-replay', thread, '', model, `replay:${thread}:${slot}`,
      inside ? at : at + SLOT_MS / 2, providerId, 1_200 + slot, 300, 40_000, 800, null, 'unpriced', 'unknown',
      'replay', null, slot + 1, workspace, null, thread, null, workspace, null, inside ? 0 : 1, null, null);
  }
}

function seedLedger(raw: DatabaseSync): { claudeTargets: string[]; codexTargets: string[] } {
  const insert = raw.prepare(`INSERT INTO session_usage_turns (
    session_id, producer, run_id, turn_id, model_id, event_key, occurred_at_ms,
    provider_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
    known_cost_micro_usd, cost_authority, cost_basis, source, pricing_version, revision,
    workspace_key, host, native_thread_id, repository_id, worktree_path,
    missing_reason, billable, coverage_start_ms, coverage_end_ms
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const claudeTargets: string[] = [];
  const codexTargets: string[] = [];
  let sessionIndex = 0;
  let seeded = 0;
  raw.exec('BEGIN IMMEDIATE');
  try {
    for (let run = 0; run < RUNS; run++) {
      for (const provider of ['claude', 'codex'] as const) {
        const id = `target-${provider}-${run}`;
        seedSession(insert, provider, id, sessionBaseMs(sessionIndex), TARGET_SESSION_ROWS,
          WORKSPACES[sessionIndex % WORKSPACES.length]);
        (provider === 'claude' ? claudeTargets : codexTargets).push(id);
        sessionIndex++;
        seeded += TARGET_SESSION_ROWS;
      }
    }
    while (seeded < SEED_ROWS) {
      const provider = PROVIDERS[sessionIndex % PROVIDERS.length];
      seedSession(insert, provider, `bg-${sessionIndex}`, sessionBaseMs(sessionIndex), BACKGROUND_SESSION_ROWS,
        WORKSPACES[sessionIndex % WORKSPACES.length]);
      sessionIndex++;
      seeded += BACKGROUND_SESSION_ROWS;
    }
    // Aggregates as the write path keeps them, so commits hit the ON CONFLICT update.
    raw.exec(`INSERT INTO session_stats (session_id, host, workspace_key, provider_id, started_at_ms,
        last_usage_at_ms, status, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
        known_cost_micro_usd, has_unpriced, source, revision, updated_at_ms, worktree_path)
      SELECT session_id, COALESCE(MAX(host), 'unknown'), MAX(workspace_key), MAX(provider_id),
        MIN(occurred_at_ms), MAX(occurred_at_ms), 'active', SUM(input_tokens), SUM(output_tokens),
        SUM(cache_read_tokens), SUM(cache_write_tokens), SUM(known_cost_micro_usd),
        MAX(known_cost_micro_usd IS NULL), CASE WHEN MAX(source = 'live') = 1 THEN 'live' ELSE 'estimated' END,
        MAX(revision), ${BASE_MS}, MAX(worktree_path)
      FROM session_usage_turns WHERE billable = 1 GROUP BY session_id`);
    raw.exec('COMMIT');
  } catch (error: unknown) {
    raw.exec('ROLLBACK');
    throw error;
  }
  raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  return { claudeTargets, codexTargets };
}

/** Event `j` alternates between a live coverage window (demoted) and the gap after it. */
function chunkTime(baseMs: number, j: number): number {
  const slot = Math.floor(j / 2) % (TARGET_SESSION_ROWS / 2);
  return slotTime(baseMs, slot) + (j % 2 === 0 ? 1_000 : SLOT_MS / 2 + 1_000);
}

function claudeChunk(id: string, baseMs: number, workspace: string): SessionUsageContribution[] {
  const { thread } = sessionIdentity('claude', id);
  return Array.from({ length: CLAUDE_EVENTS_PER_CHUNK }, (_, j): SessionUsageContribution => ({
    sessionId: thread, producer: 'transcript-replay', runId: thread, nativeThreadId: thread,
    turnId: null, eventKey: `claude:${thread}:msg_chunk_${j}:req_chunk_${j}`,
    parentSessionId: null, subagentId: null, providerId: 'claude',
    workspaceKey: workspace, worktreePath: workspace,
    occurredAtMs: chunkTime(baseMs, j), revision: (j + 1) * CLAUDE_LINE_BYTES,
    models: [{ modelId: MODEL_BY_PROVIDER.claude, inputTokens: 4, outputTokens: 321,
      cacheReadTokens: 45_678, cacheCreationTokens: 1_234, knownCostMicroUsd: null, costAuthority: 'unpriced' }],
    totalCostMicroUsd: null, totalCostAuthority: 'unpriced', pricingVersion: null,
    source: 'replay', missingReason: null, billable: true, coverageStartMs: null, coverageEndMs: null,
  }));
}

function codexChunk(id: string, baseMs: number, workspace: string): SessionUsageContribution[] {
  const { thread } = sessionIdentity('codex', id);
  return Array.from({ length: CODEX_EVENTS_PER_CHUNK }, (_, j): SessionUsageContribution => {
    const offset = (j + 1) * CODEX_LINE_BYTES;
    return {
      sessionId: thread, producer: 'transcript-replay', runId: thread, nativeThreadId: thread,
      turnId: null, eventKey: `codex:${thread}:0:${offset}`,
      parentSessionId: null, subagentId: null, providerId: 'codex',
      workspaceKey: workspace, worktreePath: workspace,
      occurredAtMs: chunkTime(baseMs, j), revision: offset,
      models: [{ modelId: null, inputTokens: 2_469, outputTokens: 432, cacheReadTokens: 9_876,
        cacheCreationTokens: null, knownCostMicroUsd: null, costAuthority: 'unpriced' }],
      totalCostMicroUsd: null, totalCostAuthority: 'unpriced', pricingVersion: null,
      source: 'replay', missingReason: null, billable: true, coverageStartMs: null, coverageEndMs: null,
    };
  });
}

function percentile(sorted: readonly number[], fraction: number): number {
  // Nearest-rank: with 10 samples p50 is the 5th and p95 the 10th value.
  return sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)];
}

perfDescribe('usage import commit perf (advisory)', () => {
  let dir: string;
  let opened: ReturnType<typeof openFileStore>;
  let targets: { claudeTargets: string[]; codexTargets: string[] };
  const statementMs = new Map<string, number>();

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-usage-commit-perf-'));
    opened = openFileStore(path.join(dir, 'sessions.sqlite'), statementMs);
    targets = seedLedger(opened.raw);
  });

  afterAll(() => {
    opened?.raw.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('seeds a 100k-row mixed ledger with demoted replay rows', () => {
    const count = opened.raw.prepare('SELECT COUNT(*) AS count FROM session_usage_turns').get();
    expect(count).toMatchObject({ count: SEED_ROWS });
    const providers = opened.raw.prepare('SELECT COUNT(DISTINCT provider_id) AS count FROM session_usage_turns').get();
    expect(providers).toMatchObject({ count: PROVIDERS.length });
    const demoted = opened.raw.prepare(
      "SELECT COUNT(*) AS count FROM session_usage_turns WHERE source = 'replay' AND billable = 0").get();
    expect(demoted).toMatchObject({ count: SEED_ROWS / 4 });
    expect(opened.raw.prepare('PRAGMA wal_autocheckpoint').get()).toMatchObject({ wal_autocheckpoint: 0 });
  });

  it.each([
    ['Claude', 'claude', CLAUDE_EVENTS_PER_CHUNK, CLAUDE_LINE_BYTES],
    ['Codex', 'codex', CODEX_EVENTS_PER_CHUNK, CODEX_LINE_BYTES],
  ] as const)(`commits a ${CHUNK_KIB} KiB %s chunk with demotion within the ceiling`, async (label, provider, events, lineBytes) => {
    const ids = provider === 'claude' ? targets.claudeTargets : targets.codexTargets;
    statementMs.clear();
    const durations: number[] = [];
    let demotedTotal = 0;
    for (let run = 0; run < RUNS; run++) {
      const id = ids[run];
      const { thread } = sessionIdentity(provider, id);
      // Target sessions were seeded first, two per run in claude/codex order.
      const sessionIndex = run * 2 + (provider === 'claude' ? 0 : 1);
      const workspace = WORKSPACES[sessionIndex % WORKSPACES.length];
      const chunk = provider === 'claude'
        ? claudeChunk(id, sessionBaseMs(sessionIndex), workspace)
        : codexChunk(id, sessionBaseMs(sessionIndex), workspace);
      const cursor = {
        sourceId: provider === 'claude' ? 'claude-jsonl' : 'codex-rollout',
        sourcePath: `/perf/transcripts/${thread}.jsonl`, fingerprint: `perf-${thread}`,
        mtimeMs: BASE_MS, byteOffset: events * lineBytes, lastEventKey: chunk[chunk.length - 1].eventKey,
      };
      const startedAt = performance.now();
      await opened.cursors.commit(cursor, chunk);
      durations.push(performance.now() - startedAt);
      const demoted = opened.raw.prepare(`SELECT COUNT(*) AS count FROM session_usage_turns
        WHERE session_id = ? AND source = 'replay' AND billable = 0 AND event_key LIKE ?`)
        .get(thread, `${provider}:%`) as { count: number };
      demotedTotal += demoted.count;
    }
    const sorted = [...durations].sort((a, b) => a - b);
    const p50 = percentile(sorted, 0.5);
    const p95 = percentile(sorted, 0.95);
    const heaviest = [...statementMs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([sql, ms]) => `  ${(ms / RUNS).toFixed(1)} ms/commit  ${sql}`);
    process.stdout.write(`[usage import perf] ${label} ${CHUNK_KIB} KiB chunk: ${events} events (${lineBytes} B/line), `
      + `${RUNS} runs on a ${SEED_ROWS}-row ledger, ${demotedTotal} chunk rows demoted; `
      + `p50=${p50.toFixed(1)} ms p95=${p95.toFixed(1)} ms `
      + `(min=${sorted[0].toFixed(1)} max=${sorted[sorted.length - 1].toFixed(1)})\n`
      + `[usage import perf] heaviest statements:\n${heaviest.join('\n')}\n`);
    // Half of each chunk lands inside a live coverage window and must be demoted.
    expect(demotedTotal).toBe(RUNS * Math.ceil(events / 2));
    expect(p95).toBeLessThan(COMMIT_CEILING_MS);
  });
});
