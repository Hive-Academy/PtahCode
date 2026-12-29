import 'reflect-metadata';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import {
  canonicalUsageProviderId,
  SESSION_RESIDUAL_MODEL_ID,
  UNATTRIBUTED_MODEL_ID,
  UNKNOWN_USAGE_PROVIDER_ID,
  UsageSummarySchema,
  type UsageSummary,
} from '@ptah-extension/shared';
import {
  SessionStatsRepository,
  SessionStoreDatabase,
  worktreePathKey,
  type AnalyticsUsageOverride,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import type { Logger } from '@ptah-extension/vscode-core';
import { UsageAnalyticsService } from './usage-summary.service';
import { UsagePricingService } from './usage-pricing.service';
import type { UsageSourceResult } from './usage-source.types';

jest.setTimeout(120_000);

type ProviderKind =
  'claude' | 'codex' | 'grok' | 'kimi-cli' | 'opencode' | 'antigravity';
const PROVIDERS: readonly ProviderKind[] = [
  'claude',
  'codex',
  'grok',
  'kimi-cli',
  'opencode',
  'antigravity',
];
const MODEL_BY_PROVIDER: Record<ProviderKind, string> = {
  claude: 'claude-sonnet-4-5',
  codex: 'gpt-5-codex',
  grok: 'grok-code-fast-1',
  'kimi-cli': 'kimi-k2',
  opencode: 'opencode-default',
  antigravity: 'gemini-2.5-pro',
};

function sqlValue(value: unknown): string | number | null {
  if (typeof value === 'string' || typeof value === 'number' || value === null)
    return value;
  throw new Error('Unexpected SQL parameter');
}

/**
 * The most ledger statements that may run in one event-loop turn: the three
 * reads of one slice. A count does not depend on the speed of the host, unlike
 * a stall measured in milliseconds. A slow host can only add time-based yields,
 * which lowers the count.
 */
const MAX_LEDGER_STATEMENTS_PER_TURN = 3;

/** 90 days in slices of at most 3 days. */
const EXPECTED_SLICES = 30;
const MAX_SLICE_RANGE_MS = 3 * 86_400_000;
const GROUP_SLICE_SQL = 'GROUP BY 1, 2, 3, 4, 5, 6';

/**
 * The time range that a ledger statement binds: its earliest to its latest
 * timestamp. A statement that binds no range can read the whole ledger.
 */
function boundRangeMs(params: readonly unknown[]): number {
  const times = params.filter(
    (p): p is number => typeof p === 'number' && p > 1e12,
  );
  return times.length
    ? Math.max(...times) - Math.min(...times)
    : Number.POSITIVE_INFINITY;
}

/**
 * Numbers the event-loop turns. Work that records the same number ran without
 * giving the loop back.
 */
function countEventLoopTurns(): { current: () => number; stop: () => void } {
  let turn = 0;
  let running = true;
  let pending: NodeJS.Immediate | undefined;
  const tick = (): void => {
    turn++;
    pending = running ? setImmediate(tick) : undefined;
  };
  pending = setImmediate(tick);
  return {
    current: () => turn,
    stop: () => {
      running = false;
      if (pending) clearImmediate(pending);
      pending = undefined;
    },
  };
}

/**
 * Turns off the time budgets of a summary. On a slow host a budget ends during
 * the 100k-row read, the summary is then partial, and the service does not
 * cache a partial summary. These tests check slices and cache, not budgets.
 */
function disableTimeBudgets(): void {
  jest
    .spyOn(AbortSignal, 'timeout')
    .mockImplementation(() => new AbortController().signal);
  const realSetTimeout = globalThis.setTimeout;
  jest
    .spyOn(globalThis, 'setTimeout')
    .mockImplementation(((callback: () => void, ms = 0) =>
      realSetTimeout(
        callback,
        ms >= 100 ? ms * 100 : ms,
      )) as typeof globalThis.setTimeout);
}

const NOOP_LOGGER = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
} as unknown as Logger;

function wrapRawDb(
  raw: DatabaseSync,
  onQuery?: (sql: string, ms: number, params: readonly unknown[]) => void,
): Pick<SqliteDatabase, 'exec' | 'prepare'> {
  return {
    exec: (sql) => {
      const t0 = performance.now();
      raw.exec(sql);
      onQuery?.(`EXEC ${sql}`, performance.now() - t0, []);
    },
    prepare: (sql) => {
      const stmt = raw.prepare(sql);
      const wrap = <T>(params: readonly unknown[], fn: () => T): T => {
        const t0 = performance.now();
        try {
          return fn();
        } finally {
          onQuery?.(sql, performance.now() - t0, params);
        }
      };
      return {
        run: (...values: unknown[]) =>
          wrap(values, () => {
            const r = stmt.run(...values.map(sqlValue));
            return {
              changes: Number(r.changes),
              lastInsertRowid: r.lastInsertRowid,
            };
          }),
        get: (...values: unknown[]) =>
          wrap(values, () => stmt.get(...values.map(sqlValue))),
        all: (...values: unknown[]) =>
          wrap(values, () => stmt.all(...values.map(sqlValue))),
        iterate: function* (...values: unknown[]): IterableIterator<unknown> {
          yield* stmt.iterate(...values.map(sqlValue));
        },
      };
    },
  };
}

async function seedSyntheticDb(
  dbFile: string,
  nowMs: number,
  totalRows: number,
  targetWorkspace: string,
): Promise<{ raw: DatabaseSync; close: () => void }> {
  let rawRef: DatabaseSync | null = null;
  const store = new SessionStoreDatabase(dbFile, NOOP_LOGGER, (file) => {
    rawRef = new DatabaseSync(file);
    return rawRef as unknown as SqliteDatabase;
  });
  await store.ready();
  if (!rawRef) throw new Error('Synthetic database did not open');
  const raw: DatabaseSync = rawRef;

  const workspaces = [
    targetWorkspace,
    '/synthetic/repo-alpha/wt-2',
    '/synthetic/repo-alpha/wt-3',
    '/synthetic/repo-beta/main',
    '/synthetic/repo-gamma/main',
    '/synthetic/repo-delta/main',
  ];
  const targetKey = worktreePathKey(targetWorkspace);

  const insertSession = raw.prepare(`INSERT OR IGNORE INTO sessions (
    session_id, workspace_key, ledger_workspace_key, workspace_path, host, name,
    created_at, last_active_at, is_child, summary_json, detail_json, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  const insertTurn = raw.prepare(`INSERT INTO session_usage_turns (
    session_id, producer, run_id, turn_id, model_id, event_key, occurred_at_ms,
    provider_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
    known_cost_micro_usd, cost_authority, cost_basis, source, pricing_version, revision,
    workspace_key, host, native_thread_id, repository_id, worktree_path,
    missing_reason, billable, coverage_start_ms, coverage_end_ms
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  const insertImportStatus = raw.prepare(`INSERT INTO usage_import_status (
    source_id, state, window_start_ms, first_pass_started_at_ms, caught_up_at_ms,
    last_pass_at_ms, last_error, malformed_records, skipped_records, updated_at_ms, cycle_incomplete
  ) VALUES (?, 'caught-up', ?, ?, ?, ?, NULL, 0, 0, ?, 0)`);

  const insertCoverage =
    raw.prepare(`INSERT OR REPLACE INTO session_usage_coverage (
    workspace_key, first_captured_at_ms, last_captured_at_ms, live_first_captured_at_ms, live_last_captured_at_ms
  ) VALUES (?, ?, ?, ?, ?)`);

  const dayMs = 86_400_000;
  const startMs = nowMs - 85 * dayMs;

  raw.exec('BEGIN IMMEDIATE');
  try {
    for (const sourceId of [
      'claude-jsonl',
      'codex-rollout',
      'opencode-db',
      'grok-updates',
      'kimi-wire',
      'antigravity-transcript',
    ]) {
      insertImportStatus.run(
        sourceId,
        startMs,
        startMs,
        nowMs - 10_000,
        nowMs - 10_000,
        nowMs - 10_000,
      );
    }

    const rowsPerSession = 40;
    const sessionCount = Math.floor(totalRows / rowsPerSession);
    for (let s = 0; s < sessionCount; s++) {
      const wsIndex = s % 10 < 4 ? 0 : s % 10 < 6 ? (s % 2) + 1 : 3 + (s % 3);
      const ws = workspaces[wsIndex];
      const wsKey = worktreePathKey(ws);
      const repoId = wsIndex <= 2 ? 'repo-alpha' : `repo-${wsIndex}`;
      const provider = PROVIDERS[s % PROVIDERS.length];
      const model = MODEL_BY_PROVIDER[provider];
      const providerId = canonicalUsageProviderId(provider, model);
      const sessionId = `sess-${provider}-${s}`;
      const threadId = `thread-${provider}-${s}`;
      const baseAt = startMs + Math.floor((s / sessionCount) * 84 * dayMs);

      // Leave some sessions without a sessions row (and some with NULL ledger_workspace_key)
      // to exercise both branches of COALESCE(s.ledger_workspace_key, t.workspace_key).
      if (s % 5 !== 0) {
        insertSession.run(
          sessionId,
          ws,
          s % 7 === 0 ? null : wsKey,
          ws,
          'electron',
          `Synthetic Session ${s}`,
          baseAt,
          baseAt + 3_600_000,
          0,
          '{}',
          '{}',
          baseAt + 3_600_000,
        );
      }

      for (let slot = 0; slot < rowsPerSession / 2; slot++) {
        const at = baseAt + slot * 20_000;
        const liveSessionId = provider === 'claude' ? threadId : sessionId;
        const liveProducer =
          provider === 'claude'
            ? 'sdk-owner'
            : provider === 'codex'
              ? 'codex-checkpoint'
              : 'cli-lane';
        insertTurn.run(
          liveSessionId,
          liveProducer,
          threadId,
          `turn-${slot}`,
          model,
          `live:${threadId}:${slot}`,
          at,
          providerId,
          1200 + slot,
          300,
          40_000,
          800,
          4200,
          'provider-reported',
          'reported',
          'live',
          null,
          1,
          wsKey,
          'electron',
          provider === 'claude' ? null : threadId,
          repoId,
          slot === 0 && s % 11 === 0 ? null : ws,
          null,
          1,
          at - 5000,
          at + 5000,
        );
        const inside = slot % 2 === 1;
        const needsPrice = !inside && slot % 4 === 0;
        insertTurn.run(
          threadId,
          'transcript-replay',
          threadId,
          '',
          model,
          `replay:${threadId}:${slot}`,
          inside ? at : at + 10_000,
          providerId,
          1200 + slot,
          300,
          40_000,
          800,
          needsPrice ? null : 3500,
          needsPrice ? 'unpriced' : 'model-priced',
          needsPrice ? 'unknown' : 'estimated',
          'replay',
          null,
          slot + 1,
          wsKey,
          null,
          threadId,
          repoId,
          ws,
          null,
          inside ? 0 : 1,
          null,
          null,
        );
      }
    }
    insertCoverage.run(targetKey, startMs, nowMs, startMs, nowMs);
    raw.exec('COMMIT');
  } catch (error) {
    raw.exec('ROLLBACK');
    throw error;
  }
  return { raw, close: () => store.close() };
}

function seedCodexRollouts(
  codexHome: string,
  nowMs: number,
  workspacePath: string,
  fileCount: number,
  linesPerFile: number,
): void {
  const dayMs = 86_400_000;
  for (let i = 0; i < fileCount; i++) {
    const day = nowMs - (i % 85) * dayMs;
    const d = new Date(day);
    const dir = path.join(
      codexHome,
      'sessions',
      String(d.getUTCFullYear()),
      String(d.getUTCMonth() + 1).padStart(2, '0'),
      String(d.getUTCDate()).padStart(2, '0'),
    );
    fs.mkdirSync(dir, { recursive: true });
    const iso = d.toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const threadId = `codex-disk-${i}`;
    const file = path.join(dir, `rollout-${iso}-${threadId}.jsonl`);
    const lines: string[] = [
      JSON.stringify({
        timestamp: d.toISOString(),
        type: 'session_meta',
        payload: { id: threadId, cwd: workspacePath, model: 'gpt-5-codex' },
      }),
    ];
    for (let l = 0; l < linesPerFile; l++) {
      lines.push(
        JSON.stringify({
          timestamp: new Date(day + l * 1000).toISOString(),
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: {
              last_token_usage: {
                input_tokens: 5000 + l,
                cached_input_tokens: 3000,
                cache_write_input_tokens: 0,
                output_tokens: 400,
              },
            },
          },
        }),
      );
    }
    fs.writeFileSync(file, lines.join('\n') + '\n');
  }
}

/**
 * Reference unchunked single-SQL query baseline (mirrors the pre-B3 SQL directly)
 * used to prove result equivalence against the optimized chunked queries.
 */
function referenceLegacyRepository(
  raw: DatabaseSync,
  base: SessionStatsRepository,
): SessionStatsRepository {
  const proxy = Object.create(base) as SessionStatsRepository;

  // Read unchunked groups, counts, top sessions, repository totals directly via the original COALESCE SQL.
  const scopeWhere =
    'COALESCE(s.ledger_workspace_key, t.workspace_key) = ? AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?';
  const overridesCte = `analytics_overrides AS MATERIALIZED (
    SELECT json_extract(value, '$.rowId') AS row_id,
      json_extract(value, '$.revision') AS revision,
      json_extract(value, '$.modelId') AS model_id,
      json_extract(value, '$.costMicroUsd') AS cost_micro_usd,
      json_extract(value, '$.costBasis') AS cost_basis,
      json_extract(value, '$.costAuthority') AS cost_authority
    FROM json_each(?)
  )`;
  const joinOverrides =
    'LEFT JOIN analytics_overrides o ON o.row_id = t.rowid AND o.revision = t.revision';
  const modelSql = 'COALESCE(o.model_id, t.model_id)';
  const costSql =
    "COALESCE(t.known_cost_micro_usd, CASE WHEN t.cost_authority = 'unpriced' THEN o.cost_micro_usd END)";
  const authSql = `CASE WHEN t.known_cost_micro_usd IS NULL AND t.cost_authority = 'unpriced'
    AND o.cost_micro_usd IS NOT NULL THEN COALESCE(o.cost_authority, 'model-priced') ELSE t.cost_authority END`;

  proxy.getWorkspaceSessionCount = async (workspaceKey, fromMs, untilMs) => {
    const row = raw
      .prepare(
        `SELECT COUNT(DISTINCT t.session_id) AS session_count
         FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
         WHERE t.billable = 1 AND ${scopeWhere}`,
      )
      .get(worktreePathKey(workspaceKey), fromMs, untilMs) as {
      session_count: number;
    };
    return row.session_count;
  };

  proxy.getWorkspaceMessageCount = async (workspaceKey, fromMs, untilMs) => {
    const row = raw
      .prepare(
        `SELECT COUNT(DISTINCT t.session_id || ':' || t.producer || ':' || t.event_key) AS message_count
         FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
         WHERE t.billable = 1 AND ${scopeWhere}`,
      )
      .get(worktreePathKey(workspaceKey), fromMs, untilMs) as {
      message_count: number;
    };
    return row.message_count;
  };

  proxy.getWorkspaceTopSessions = async (
    workspaceKey,
    fromMs,
    untilMs,
    overrides: readonly AnalyticsUsageOverride[] = [],
  ) => {
    const rows = raw
      .prepare(
        `WITH ${overridesCte}, eligible AS (
           SELECT t.session_id, t.occurred_at_ms, t.producer, t.event_key, ${authSql} AS cost_authority,
             t.input_tokens, t.output_tokens, t.cache_read_tokens, t.cache_write_tokens,
             t.provider_id, ${modelSql} AS model_id,
             ${costSql} AS known_cost_micro_usd, COALESCE(s.name, t.session_id) AS name
           FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
           ${joinOverrides}
           WHERE t.billable = 1 AND ${scopeWhere}
         ), totals AS (
           SELECT session_id, MAX(name) AS title,
             MAX(occurred_at_ms) AS last_active_ms,
             COUNT(DISTINCT producer || ':' || event_key) AS message_count,
             SUM(known_cost_micro_usd) AS known_cost_micro_usd,
             MAX(known_cost_micro_usd IS NULL OR (cost_authority <> 'provider-reported' AND (input_tokens IS NULL OR output_tokens IS NULL OR cache_read_tokens IS NULL OR cache_write_tokens IS NULL))) AS has_unpriced,
             COALESCE(SUM(input_tokens),0) AS input_tokens, COALESCE(SUM(output_tokens),0) AS output_tokens,
             COALESCE(SUM(cache_read_tokens),0) AS cache_read_tokens,
             COALESCE(SUM(cache_write_tokens),0) AS cache_write_tokens
           FROM eligible GROUP BY session_id
         ), model_totals AS (
           SELECT session_id, provider_id, model_id,
             SUM(COALESCE(known_cost_micro_usd, 0)) AS known_cost,
             SUM(COALESCE(input_tokens,0) + COALESCE(output_tokens,0) + COALESCE(cache_read_tokens,0) + COALESCE(cache_write_tokens,0)) AS tokens
           FROM eligible GROUP BY session_id, provider_id, model_id
         ), ranked_models AS (
           SELECT session_id, provider_id, model_id,
             ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY known_cost DESC, tokens DESC, model_id) AS rank
           FROM model_totals
           WHERE model_id NOT IN ('${SESSION_RESIDUAL_MODEL_ID}', '${UNATTRIBUTED_MODEL_ID}')
         )
         SELECT totals.*, COALESCE(ranked_models.provider_id, '${UNKNOWN_USAGE_PROVIDER_ID}') AS provider_id,
           COALESCE(ranked_models.model_id, 'unknown') AS model_id
         FROM totals LEFT JOIN ranked_models ON ranked_models.session_id = totals.session_id AND ranked_models.rank = 1
         ORDER BY totals.has_unpriced, totals.known_cost_micro_usd DESC,
           totals.input_tokens + totals.output_tokens + totals.cache_read_tokens + totals.cache_write_tokens DESC,
           totals.session_id
         LIMIT 5`,
      )
      .all(
        JSON.stringify(overrides),
        worktreePathKey(workspaceKey),
        fromMs,
        untilMs,
      );
    return rows as Awaited<
      ReturnType<SessionStatsRepository['getWorkspaceTopSessions']>
    >;
  };

  proxy.getWorkspaceUsageGroups = async (
    workspaceKey,
    fromMs,
    untilMs,
    overrides: readonly AnalyticsUsageOverride[] = [],
  ) => {
    const rows = raw
      .prepare(
        `WITH ${overridesCte}
         SELECT strftime('%Y-%m-%d', t.occurred_at_ms / 1000, 'unixepoch') AS day,
           t.provider_id, ${modelSql} AS model_id, t.source, ${authSql} AS cost_authority,
           CASE WHEN t.known_cost_micro_usd IS NOT NULL THEN COALESCE(t.cost_basis, 'unknown')
             WHEN t.cost_authority = 'unpriced' AND o.cost_micro_usd IS NOT NULL THEN COALESCE(o.cost_basis, 'estimated')
             ELSE 'unknown' END AS cost_basis,
           COALESCE(SUM(t.input_tokens),0) AS input_tokens, COALESCE(SUM(t.output_tokens),0) AS output_tokens,
           COALESCE(SUM(t.cache_read_tokens),0) AS cache_read_tokens,
           COALESCE(SUM(t.cache_write_tokens),0) AS cache_write_tokens,
           SUM(${costSql}) AS known_cost_micro_usd,
           MAX(${costSql} IS NULL OR (${authSql} <> 'provider-reported' AND (t.input_tokens IS NULL OR t.output_tokens IS NULL OR t.cache_read_tokens IS NULL OR t.cache_write_tokens IS NULL))) AS has_unpriced,
           COUNT(DISTINCT t.session_id) AS session_count
         FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
         ${joinOverrides}
         WHERE t.billable = 1 AND ${scopeWhere}
         GROUP BY 1, 2, 3, 4, 5, 6
         ORDER BY 1, 2, 3, 4, 5, 6
         LIMIT 100001`,
      )
      .all(
        JSON.stringify(overrides),
        worktreePathKey(workspaceKey),
        fromMs,
        untilMs,
      );
    return rows as Awaited<
      ReturnType<SessionStatsRepository['getWorkspaceUsageGroups']>
    >;
  };

  proxy.readWorkspaceUsageSnapshot = async (
    workspaceKey,
    fromMs,
    untilMs,
    overrides,
    filter,
  ) => {
    const [groups, realSnap] = await Promise.all([
      proxy.getWorkspaceUsageGroups(
        workspaceKey,
        fromMs,
        untilMs,
        overrides,
        filter,
      ),
      base.readWorkspaceUsageSnapshot(
        workspaceKey,
        fromMs,
        untilMs,
        overrides,
        filter,
      ),
    ]);
    return { groups, codexThreads: realSnap.codexThreads };
  };

  return proxy;
}

function stripVolatileTimestamps(
  summary: UsageSummary,
): Omit<UsageSummary, 'generatedAt' | 'pricing'> & { pricingSource: string } {
  const { generatedAt: _g, pricing, ...rest } = summary;
  return { ...rest, pricingSource: pricing.source };
}

describe('analytics:spendSummary performance, caching, coalescing and parity', () => {
  beforeEach(() => disableTimeBudgets());
  afterEach(() => jest.restoreAllMocks());

  it('slices a 90-day 20k-row ledger into bounded yielding chunks and serves unchanged repeats from cache', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-b3-perf-'));
    const dbFile = path.join(tmpDir, 'sessions.sqlite');
    const codexHome = path.join(tmpDir, 'codex-home');
    const targetWorkspace = '/synthetic/repo-alpha/wt-1';
    const nowMs = Date.now();
    // The slice and yield counts follow the 90-day range, not the row count.
    const TOTAL_ROWS = 20_000;

    const seeded = await seedSyntheticDb(
      dbFile,
      nowMs,
      TOTAL_ROWS,
      targetWorkspace,
    );
    seedCodexRollouts(codexHome, nowMs, targetWorkspace, 120, 40);

    let maxSqlMs = 0;
    let totalSqlMs = 0;
    let maxSqlText = '';
    let turnQueries = 0;
    let turns: ReturnType<typeof countEventLoopTurns> | undefined;
    const statementsPerTurn = new Map<number, number>();
    const ledgerRangesMs: number[] = [];
    let groupSliceQueries = 0;
    const wrappedDb = wrapRawDb(seeded.raw, (sql, ms, params) => {
      totalSqlMs += ms;
      if (sql.includes('session_usage_turns')) {
        turnQueries++;
        const turn = turns?.current() ?? 0;
        statementsPerTurn.set(turn, (statementsPerTurn.get(turn) ?? 0) + 1);
        ledgerRangesMs.push(boundRangeMs(params));
      }
      if (sql.includes(GROUP_SLICE_SQL)) groupSliceQueries++;
      if (ms > maxSqlMs) {
        maxSqlMs = ms;
        maxSqlText = sql.replace(/\s+/g, ' ').trim().slice(0, 140);
      }
    });
    const statsRepo = new SessionStatsRepository({
      ready: async () => wrappedDb,
    });
    const pricing = new UsagePricingService({
      getPricing: async () => ({
        inputCostPerToken: 3e-6,
        outputCostPerToken: 15e-6,
        cacheReadCostPerToken: 0.3e-6,
        cacheCreationCostPerToken: 3.75e-6,
      }),
      ensureHydrated: async () => false,
    });
    const emptyClaude = {
      read: async (): Promise<UsageSourceResult> => ({
        contributions: [],
        status: { sourceId: 'claude-ledger', status: 'complete' },
      }),
    };
    const codexSources = {
      listCodexRoots: async () => ({
        roots: [
          {
            root: path.join(codexHome, 'sessions'),
            accountRef: 'ambient',
            routeFingerprint: '',
          },
        ],
        coverage: 'complete' as const,
      }),
    };
    const service = new UsageAnalyticsService(
      emptyClaude,
      pricing,
      { warn: () => undefined },
      statsRepo,
      undefined,
      { getImportHealth: () => 'running' },
      undefined,
      codexSources,
    );

    const measure = async (label: string) => {
      maxSqlMs = 0;
      totalSqlMs = 0;
      maxSqlText = '';
      turnQueries = 0;
      statementsPerTurn.clear();
      ledgerRangesMs.length = 0;
      groupSliceQueries = 0;
      turns = countEventLoopTurns();

      const t0 = performance.now();
      let summary: Awaited<ReturnType<typeof service.summarize>>;
      try {
        summary = await service.summarize({ range: 90 }, targetWorkspace);
      } finally {
        turns.stop();
      }
      const wallMs = performance.now() - t0;

      UsageSummarySchema.parse(summary);

      console.log(
        `[B3 ${label}] wall=${wallMs.toFixed(1)}ms sqlTotal=${totalSqlMs.toFixed(1)}ms sqlMax=${maxSqlMs.toFixed(1)}ms ledgerTurns=${statementsPerTurn.size} turnQueries=${turnQueries} facts=${summary.facts.length} slowestSql=${maxSqlText}`,
      );
      return {
        summary,
        turnQueries,
        ledgerTurns: statementsPerTurn.size,
        maxStatementsPerTurn: Math.max(0, ...statementsPerTurn.values()),
        groupSliceQueries,
        ledgerRangesMs: [...ledgerRangesMs],
      };
    };

    try {
      const cold = await measure('COLD 90d');
      // The 90-day window is read in 30 slices. Every ledger statement covers at
      // most 3 days, and the loop gets control back between the statements.
      expect(cold.groupSliceQueries).toBe(EXPECTED_SLICES);
      expect(Math.max(...cold.ledgerRangesMs)).toBeLessThanOrEqual(
        MAX_SLICE_RANGE_MS,
      );
      expect(cold.turnQueries).toBeGreaterThanOrEqual(EXPECTED_SLICES);
      expect(cold.ledgerTurns).toBeGreaterThanOrEqual(EXPECTED_SLICES);
      expect(cold.maxStatementsPerTurn).toBeLessThanOrEqual(
        MAX_LEDGER_STATEMENTS_PER_TURN,
      );

      // Repeated call on unchanged ledger hits the cache with zero ledger table scans.
      const cached = await measure('CACHED 90d');
      expect(cached.turnQueries).toBe(0);
      expect(stripVolatileTimestamps(cached.summary)).toEqual(
        stripVolatileTimestamps(cold.summary),
      );
    } finally {
      seeded.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('coalesces identical concurrent calls and invalidates cache on same-connection and cross-connection writes', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-b3-cache-'));
    const dbFile = path.join(tmpDir, 'sessions.sqlite');
    const targetWorkspace = '/synthetic/repo-alpha/wt-1';
    const nowMs = Date.now();
    const seeded = await seedSyntheticDb(dbFile, nowMs, 400, targetWorkspace);

    let turnQueries = 0;
    const wrappedDb = wrapRawDb(seeded.raw, (sql) => {
      if (sql.includes('session_usage_turns')) turnQueries++;
    });
    const statsRepo = new SessionStatsRepository({
      ready: async () => wrappedDb,
    });
    const pricing = new UsagePricingService({
      getPricing: async () => ({
        inputCostPerToken: 3e-6,
        outputCostPerToken: 15e-6,
        cacheReadCostPerToken: 0.3e-6,
        cacheCreationCostPerToken: 3.75e-6,
      }),
      ensureHydrated: async () => false,
    });
    const emptyClaude = {
      read: async (): Promise<UsageSourceResult> => ({
        contributions: [],
        status: { sourceId: 'claude-ledger', status: 'complete' },
      }),
    };
    const service = new UsageAnalyticsService(
      emptyClaude,
      pricing,
      { warn: () => undefined },
      statsRepo,
      undefined,
      { getImportHealth: () => 'running' },
      undefined,
      {
        listCodexRoots: async () => ({
          roots: [],
          coverage: 'complete' as const,
        }),
      },
    );

    try {
      // 1. Two concurrent identical calls share one computation (90d covers seeded rows so pricing resolves).
      const [first, second] = await Promise.all([
        service.summarize({ range: 90 }, targetWorkspace),
        service.summarize({ range: 90 }, targetWorkspace),
      ]);
      expect(first).toEqual(second);
      const queriesAfterFirst = turnQueries;
      expect(queriesAfterFirst).toBeGreaterThan(0);

      // 2. Repeated call on unchanged ledger answers from cache with zero turn queries.
      turnQueries = 0;
      const third = await service.summarize({ range: 90 }, targetWorkspace);
      expect(turnQueries).toBe(0);
      expect(third).toEqual(first);

      // 3. Same-connection write invalidates cache and reflects the new tokens.
      const today = Math.floor(nowMs / 86_400_000) * 86_400_000;
      await statsRepo.recordUsage({
        sessionId: 'same-conn-session',
        producer: 'sdk-owner',
        runId: 'run-same',
        turnId: 'turn-same',
        eventKey: 'ev-same-conn',
        modelId: 'claude-sonnet-4-5',
        providerId: 'anthropic',
        occurredAtMs: today + 1_000,
        inputTokens: 7777,
        outputTokens: 111,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        knownCostMicroUsd: 50_000,
        costAuthority: 'provider-reported',
        costBasis: 'reported',
        source: 'live',
        pricingVersion: null,
        revision: 1,
        workspaceKey: targetWorkspace,
        host: 'electron',
      });
      turnQueries = 0;
      const afterSameConn = await service.summarize(
        { range: 90 },
        targetWorkspace,
      );
      expect(turnQueries).toBeGreaterThan(0);
      const totalInputBefore = first.facts.reduce(
        (s, f) => s + f.inputUncachedTokens,
        0,
      );
      const totalInputAfterSame = afterSameConn.facts.reduce(
        (s, f) => s + f.inputUncachedTokens,
        0,
      );
      expect(totalInputAfterSame).toBe(totalInputBefore + 7777);

      // 4. Cross-connection write (e.g. import worker) bumps PRAGMA data_version and invalidates cache.
      const otherConn = new DatabaseSync(dbFile);
      try {
        otherConn.exec('PRAGMA busy_timeout = 5000');
        otherConn
          .prepare(
            `INSERT INTO session_usage_turns (
              session_id, producer, run_id, turn_id, model_id, event_key, occurred_at_ms,
              provider_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
              known_cost_micro_usd, cost_authority, cost_basis, source, pricing_version, revision,
              workspace_key, host, billable
            ) VALUES (?, 'transcript-replay', 'run-ext', '', 'claude-sonnet-4-5', 'ev-ext-conn', ?,
              'anthropic', 8888, 222, 0, 0, 60000, 'model-priced', 'estimated', 'replay', NULL, 1,
              ?, NULL, 1)`,
          )
          .run(
            'ext-conn-session',
            today + 2_000,
            worktreePathKey(targetWorkspace),
          );
      } finally {
        otherConn.close();
      }
      turnQueries = 0;
      const afterCrossConn = await service.summarize(
        { range: 90 },
        targetWorkspace,
      );
      expect(turnQueries).toBeGreaterThan(0);
      const totalInputAfterCross = afterCrossConn.facts.reduce(
        (s, f) => s + f.inputUncachedTokens,
        0,
      );
      expect(totalInputAfterCross).toBe(totalInputAfterSame + 8888);
    } finally {
      seeded.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('produces identical results to the legacy unchunked COALESCE queries across 7d, 30d, and 90d ranges', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-b3-parity-'));
    const dbFile = path.join(tmpDir, 'sessions.sqlite');
    const targetWorkspace = '/synthetic/repo-alpha/wt-1';
    const nowMs = Date.now();
    const seeded = await seedSyntheticDb(dbFile, nowMs, 2_400, targetWorkspace);

    const wrappedDb = wrapRawDb(seeded.raw);
    const optimizedRepo = new SessionStatsRepository({
      ready: async () => wrappedDb,
    });
    const legacyRepo = referenceLegacyRepository(seeded.raw, optimizedRepo);

    const pricing = new UsagePricingService({
      getPricing: async () => null,
      ensureHydrated: async () => false,
    });
    const emptyClaude = {
      read: async (): Promise<UsageSourceResult> => ({
        contributions: [],
        status: { sourceId: 'claude-ledger', status: 'complete' },
      }),
    };
    const noCodex = {
      listCodexRoots: async () => ({
        roots: [],
        coverage: 'complete' as const,
      }),
    };

    const optimizedService = new UsageAnalyticsService(
      emptyClaude,
      pricing,
      { warn: () => undefined },
      optimizedRepo,
      undefined,
      { getImportHealth: () => 'running' },
      undefined,
      noCodex,
    );
    const legacyService = new UsageAnalyticsService(
      emptyClaude,
      pricing,
      { warn: () => undefined },
      legacyRepo,
      undefined,
      { getImportHealth: () => 'running' },
      undefined,
      noCodex,
    );

    try {
      for (const range of [7, 30, 90] as const) {
        const [opt, leg] = await Promise.all([
          optimizedService.summarize({ range }, targetWorkspace),
          legacyService.summarize({ range }, targetWorkspace),
        ]);
        expect(stripVolatileTimestamps(opt)).toEqual(
          stripVolatileTimestamps(leg),
        );
      }
    } finally {
      seeded.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('reads one consistent 90d snapshot with zero discarded passes, yielding between slices, while another connection commits between slices (S5)', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'ptah-s5-concurrent-'),
    );
    const dbFile = path.join(tmpDir, 'sessions.sqlite');
    const targetWorkspace = '/synthetic/repo-alpha/wt-1';
    const nowMs = Date.now();
    const TOTAL_ROWS = 20_000;

    const seeded = await seedSyntheticDb(
      dbFile,
      nowMs,
      TOTAL_ROWS,
      targetWorkspace,
    );
    seeded.close();

    let maxSqlMs = 0;
    let groupSliceQueries = 0;
    let snapshotStarts = 0;
    let maxGroupRangeMs = 0;
    let activeConnections = 0;
    let openedConnections = 0;
    let commitCount = 0;

    const writer = new DatabaseSync(dbFile);
    writer.exec('PRAGMA busy_timeout = 5000');
    const insertMidFlight = writer.prepare(`INSERT INTO session_usage_turns (
      session_id, producer, run_id, turn_id, model_id, event_key, occurred_at_ms,
      provider_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
      known_cost_micro_usd, cost_authority, cost_basis, source, pricing_version, revision,
      workspace_key, host, billable
    ) VALUES (?, 'sdk-owner', 'run-mid', 'turn-mid', 'claude-sonnet-4-5', ?, ?,
      'anthropic', 10000, 500, 0, 0, 50000, 'provider-reported', 'reported', 'live', NULL, 1,
      ?, 'electron', 1)`);
    const targetKey = worktreePathKey(targetWorkspace);
    const today = Math.floor(nowMs / 86_400_000) * 86_400_000;
    const windowSince = today - 89 * 86_400_000;

    let commitBetweenSlices = false;
    let turns: ReturnType<typeof countEventLoopTurns> | undefined;
    const statementsPerTurn = new Map<number, number>();
    const sliceTurns = new Set<number>();
    const store = new SessionStoreDatabase(dbFile, NOOP_LOGGER, (file) => {
      const raw = new DatabaseSync(file);
      openedConnections++;
      activeConnections++;
      const wrapped = wrapRawDb(raw, (sql, ms) => {
        if (ms > maxSqlMs) maxSqlMs = ms;
        if (sql.includes('session_usage_turns')) {
          const turn = turns?.current() ?? 0;
          statementsPerTurn.set(turn, (statementsPerTurn.get(turn) ?? 0) + 1);
        }
      });
      return {
        open: true,
        inTransaction: false,
        exec: (sql: string) => wrapped.exec(sql),
        prepare: (sql: string) => {
          const stmt = wrapped.prepare(sql);
          if (!sql.includes(GROUP_SLICE_SQL)) return stmt;
          return {
            ...stmt,
            all: (...params: unknown[]) => {
              groupSliceQueries++;
              sliceTurns.add(turns?.current() ?? 0);
              const from = typeof params[1] === 'number' ? params[1] : 0;
              const until = typeof params[2] === 'number' ? params[2] : 0;
              if (from === windowSince) snapshotStarts++;
              if (until - from > maxGroupRangeMs)
                maxGroupRangeMs = until - from;
              const rows = stmt.all(...params);
              if (commitBetweenSlices) {
                commitCount++;
                insertMidFlight.run(
                  `mid-flight-sess-${commitCount}`,
                  `mid-flight-ev-${commitCount}`,
                  today + commitCount,
                  targetKey,
                );
              }
              return rows;
            },
          };
        },
        pragma: () => undefined,
        transaction: <F extends (...args: unknown[]) => unknown>(fn: F) => fn,
        close: () => {
          activeConnections--;
          raw.close();
        },
      };
    });

    const statsRepo = new SessionStatsRepository(store, NOOP_LOGGER);
    const pricing = new UsagePricingService({
      getPricing: async () => null,
      ensureHydrated: async () => false,
    });
    const emptyClaude = {
      read: async (): Promise<UsageSourceResult> => ({
        contributions: [],
        status: { sourceId: 'claude-ledger', status: 'complete' },
      }),
    };
    const noCodex = {
      listCodexRoots: async () => ({
        roots: [],
        coverage: 'complete' as const,
      }),
    };
    const service = new UsageAnalyticsService(
      emptyClaude,
      pricing,
      { warn: () => undefined },
      statsRepo,
      undefined,
      { getImportHealth: () => 'running' },
      undefined,
      noCodex,
    );

    try {
      await store.ready();
      const rawBefore = new DatabaseSync(dbFile);
      let expectedPreMid: UsageSummary;
      try {
        const legacyRepo = referenceLegacyRepository(rawBefore, statsRepo);
        const legacyService = new UsageAnalyticsService(
          emptyClaude,
          pricing,
          { warn: () => undefined },
          legacyRepo,
          undefined,
          { getImportHealth: () => 'running' },
          undefined,
          noCodex,
        );
        expectedPreMid = await legacyService.summarize(
          { range: 90 },
          targetWorkspace,
        );
      } finally {
        rawBefore.close();
      }

      groupSliceQueries = 0;
      snapshotStarts = 0;
      maxGroupRangeMs = 0;
      maxSqlMs = 0;
      commitCount = 0;
      commitBetweenSlices = true;

      statementsPerTurn.clear();
      sliceTurns.clear();
      turns = countEventLoopTurns();

      const t0 = performance.now();
      let summary: Awaited<ReturnType<typeof service.summarize>>;
      try {
        summary = await service.summarize({ range: 90 }, targetWorkspace);
      } finally {
        turns.stop();
        turns = undefined;
        commitBetweenSlices = false;
      }
      const wallMs = performance.now() - t0;

      const discardedPasses = Math.max(0, snapshotStarts - 1);
      console.log(
        `[S5 concurrent] wall=${wallMs.toFixed(1)}ms sqlMax=${maxSqlMs.toFixed(1)}ms slices=${groupSliceQueries} discardedPasses=${discardedPasses} commits=${commitCount} openedConns=${openedConnections} activeConns=${activeConnections}`,
      );

      expect(commitCount).toBe(EXPECTED_SLICES);
      expect(discardedPasses).toBe(0);
      expect(groupSliceQueries).toBe(EXPECTED_SLICES);
      expect(maxGroupRangeMs).toBeLessThanOrEqual(MAX_SLICE_RANGE_MS);
      // Each slice runs in its own event-loop turn.
      expect(sliceTurns.size).toBe(EXPECTED_SLICES);
      expect(Math.max(...statementsPerTurn.values())).toBeLessThanOrEqual(
        MAX_LEDGER_STATEMENTS_PER_TURN,
      );
      expect(activeConnections).toBe(1);
      // The 30-slice WAL snapshot must match the pre-write facts identically (zero mid-flight leaks).
      expect(summary.facts).toEqual(expectedPreMid.facts);
      expect(summary.sources).toEqual(expectedPreMid.sources);

      // The next summarize sees all mid-flight commits.
      const after = await service.summarize({ range: 90 }, targetWorkspace);
      const totalInputBefore = summary.facts.reduce(
        (s, f) => s + f.inputUncachedTokens,
        0,
      );
      const totalInputAfter = after.facts.reduce(
        (s, f) => s + f.inputUncachedTokens,
        0,
      );
      expect(totalInputAfter).toBe(totalInputBefore + commitCount * 10_000);
    } finally {
      writer.close();
      store.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
