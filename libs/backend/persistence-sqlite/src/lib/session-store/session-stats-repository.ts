import { z } from 'zod';
import { subscriptionUsageProvider, canonicalUsageModelId, canonicalUsageProviderId, PHASE_KINDS, SESSION_RESIDUAL_MODEL_ID, SessionCostBasisSchema, UNATTRIBUTED_MODEL_ID, UNKNOWN_USAGE_PROVIDER_ID, USAGE_PROVIDER_ALIASES } from '@ptah-extension/shared';
import type { SessionCostBasis } from '@ptah-extension/shared';
import type { SessionUsageTotals, UsageExecutorType } from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { ledgerWorkspaceKey } from './ledger-workspace-key';
import type { UsageImportStatus } from './usage-cursor-repository';
import { worktreePathKeySql } from './worktree-path-key';

// Mirror canonicalUsageProviderId for historical rows without rewriting the ledger.
/** One `WHEN <provider> IN (...) THEN '<canonical>'` per canonical id, from the shared alias map (fixed literals only). */
const ALIAS_GROUPS: ReadonlyMap<string, readonly string[]> = Object.entries(USAGE_PROVIDER_ALIASES).reduce(
  (groups, [alias, canonical]) => groups.set(canonical, [...(groups.get(canonical) ?? []), alias]),
  new Map<string, string[]>(),
);
const sqlLiteral = (value: string): string => `'${value.replace(/'/g, "''")}'`;
const ALIAS_WHEN_CLAUSES = (provider: string): string =>
  [...ALIAS_GROUPS]
    .map(([canonical, aliases]) => `WHEN ${provider} IN (${aliases.map(sqlLiteral).join(', ')}) THEN ${sqlLiteral(canonical)}`)
    .join('\n    ');

function canonicalProviderSql(alias: string): string {
  // The caller supplies a fixed table alias from the query.
  const whitespace = 'char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)';
  const provider = `COALESCE(NULLIF(lower(trim(${alias}.provider_id, ${whitespace})), ''), '${UNKNOWN_USAGE_PROVIDER_ID}')`;
  const model = `lower(trim(${alias}.model_id, ${whitespace}))`;
  return `CASE
    ${ALIAS_WHEN_CLAUSES(provider)}
    WHEN ${provider} = '${UNKNOWN_USAGE_PROVIDER_ID}' AND (
      ${model} GLOB 'claude[-_.]*' OR ${model} GLOB 'anthropic/claude[-_.]*'
      OR (substr(${model}, 1, 4) = 'opus' AND ltrim(substr(${model}, 5), ${whitespace}) GLOB '[0-9]*')
      OR (substr(${model}, 1, 5) = 'haiku' AND ltrim(substr(${model}, 6), ${whitespace}) GLOB '[0-9]*')
      OR (substr(${model}, 1, 6) = 'sonnet' AND ltrim(substr(${model}, 7), ${whitespace}) GLOB '[0-9]*')
    ) THEN 'anthropic'
    ELSE ${provider}
  END`;
}

/**
 * Canonical providers whose replay rows carry the provider's native session id
 * (`sessionId = runId = nativeThreadId`). A live CLI lane or provider session
 * owns those rows through its native thread id, or through its own session id
 * when the lane never observed a native id. Antigravity has no workspace or
 * time-window fallback: its native id is the brain conversation id.
 */
const NATIVE_ID_REPLAY_PROVIDERS: ReadonlySet<string> = new Set(['grok', 'kimi-cli', 'opencode', 'antigravity']);
const NATIVE_ID_REPLAY_PROVIDERS_SQL = [...NATIVE_ID_REPLAY_PROVIDERS].map(sqlLiteral).join(', ');
const NATIVE_ID_LIVE_PRODUCERS: ReadonlySet<string> = new Set(['cli-lane', 'provider-session']);
const NATIVE_ID_LIVE_PRODUCERS_SQL = [...NATIVE_ID_LIVE_PRODUCERS].map(sqlLiteral).join(', ');

/** The native-id ownership rule (D-4) between fixed live and replay table aliases. */
function nativeIdOwnsReplaySql(live: string, replay: string): string {
  return `${live}.producer IN (${NATIVE_ID_LIVE_PRODUCERS_SQL})
          AND (${live}.native_thread_id = ${replay}.native_thread_id
            OR (${live}.native_thread_id IS NULL AND ${live}.session_id = ${replay}.native_thread_id))`;
}

/** A replay row falls inside the live row's coverage window (an absent bound is open). */
function insideLiveCoverageSql(live: string, replay: string): string {
  return `(${live}.coverage_start_ms IS NULL OR ${replay}.occurred_at_ms >= ${live}.coverage_start_ms)
      AND (${live}.coverage_end_ms IS NULL OR ${replay}.occurred_at_ms <= ${live}.coverage_end_ms)`;
}

function overlappingLiveUsageSql(replay: string): string {
  const liveProvider = canonicalProviderSql('live');
  const replayProvider = canonicalProviderSql(replay);
  return `EXISTS (SELECT 1 FROM session_usage_turns AS live
    WHERE ${liveProvider} = ${replayProvider}
      AND live.source = 'live' AND live.billable = 1
      AND (live.input_tokens IS NOT NULL OR live.output_tokens IS NOT NULL
        OR live.cache_read_tokens IS NOT NULL OR live.cache_write_tokens IS NOT NULL)
      AND (
        (live.native_thread_id = ${replay}.native_thread_id AND
          (live.producer = 'codex-checkpoint' OR (live.producer = 'cli-lane' AND ${liveProvider} = 'openai-codex')))
        OR (live.run_id = ${replay}.native_thread_id AND live.native_thread_id IS NULL
          AND live.producer = 'codex-checkpoint')
        OR (live.session_id = ${replay}.session_id
          AND (live.native_thread_id IS ${replay}.native_thread_id OR live.native_thread_id IS NULL)
          AND (live.producer NOT IN ('codex-checkpoint', 'cli-lane')
            OR (live.producer = 'cli-lane' AND ${liveProvider} <> 'openai-codex')))
        OR (${replayProvider} IN (${NATIVE_ID_REPLAY_PROVIDERS_SQL})
          AND ${nativeIdOwnsReplaySql('live', replay)})
      )
      AND ${insideLiveCoverageSql('live', replay)})`;
}

// Historical alias pairs can still have both copies marked billable.
function billableAnalyticsUsageSql(alias: string): string {
  return `${alias}.billable = 1 AND (${alias}.source <> 'replay' OR NOT ${overlappingLiveUsageSql(alias)})`;
}

// Read-time estimates are applied by row and revision without writing to the ledger.
const overridesSql = `analytics_overrides AS MATERIALIZED (
  SELECT json_extract(value, '$.rowId') AS row_id,
    json_extract(value, '$.revision') AS revision,
    json_extract(value, '$.modelId') AS model_id,
    json_extract(value, '$.costMicroUsd') AS cost_micro_usd,
    json_extract(value, '$.costBasis') AS cost_basis,
    json_extract(value, '$.costAuthority') AS cost_authority
  FROM json_each(?)
)`;
const joinOverridesSql = 'LEFT JOIN analytics_overrides o ON o.row_id = t.rowid AND o.revision = t.revision';
const analyticsModelSql = 'COALESCE(o.model_id, t.model_id)';
const analyticsCostSql = "COALESCE(t.known_cost_micro_usd, CASE WHEN t.cost_authority = 'unpriced' THEN o.cost_micro_usd END)";
// An override that prices an unpriced row carries its own authority.
const analyticsAuthoritySql = `CASE WHEN t.known_cost_micro_usd IS NULL AND t.cost_authority = 'unpriced'
  AND o.cost_micro_usd IS NOT NULL THEN COALESCE(o.cost_authority, 'model-priced') ELSE t.cost_authority END`;
// Codex CLI lanes persist gross input. Codex checkpoints and the other ledger
// producers already store separate input buckets.
const analyticsInputSql = `CASE WHEN t.producer = 'cli-lane'
  AND ${canonicalProviderSql('t')} = 'openai-codex'
  AND t.cache_read_tokens IS NOT NULL AND t.cache_write_tokens IS NOT NULL
  THEN MAX(0, t.input_tokens - t.cache_read_tokens - t.cache_write_tokens)
  ELSE t.input_tokens END`;

export interface AnalyticsUsageOverride {
  readonly rowId: number;
  readonly revision: number;
  readonly modelId?: string;
  readonly costMicroUsd?: number;
  readonly costBasis?: SessionCostBasis;
  /** A cost the provider itself reported (Grok's disk log), not a model estimate. */
  readonly costAuthority?: 'provider-reported';
}

/** The ledger turn that covers a Grok disk prompt, and whether it has a stored price. */
export interface WorkspaceGrokTurnMatch {
  readonly rowId: number;
  readonly revision: number;
  readonly occurredAtMs: number;
  readonly priced: boolean;
  /** The row's own token buckets, so a caller can prove disk prompts cover all of it. */
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cacheReadTokens: number | null;
  readonly cacheWriteTokens: number | null;
}

/** One stored Grok replay row matched to an unpriced live turn, with the cost Grok reported for it. */
export interface GrokReplayCostRow {
  readonly rowId: number;
  readonly occurredAtMs: number;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cacheReadTokens: number | null;
  readonly cacheWriteTokens: number | null;
  readonly knownCostMicroUsd: number | null;
  readonly costAuthority: 'provider-reported' | 'model-priced' | 'unpriced';
}

/** An unpriced live Grok turn (`priced` is always false) and every replay row it owns. */
export interface GrokReplayCostEvidence {
  readonly liveTurn: WorkspaceGrokTurnMatch;
  readonly replays: readonly GrokReplayCostRow[];
}

/** Usage of one worktree, keyed by `worktreePathKey`; `path` is the smallest stored spelling. */
export interface RepositoryWorktreeUsage {
  path: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  knownCostMicroUsd: number | null;
  hasUnknownTokens: boolean;
}

/** `total` counts every distinct worktree key; `rows` holds at most `REPOSITORY_WORKTREE_LIMIT`. */
export interface RepositoryWorktreeTotals {
  total: number;
  rows: RepositoryWorktreeUsage[];
}

export const REPOSITORY_WORKTREE_LIMIT = 1_000;

export const ANALYTICS_VALUATION_LIMIT = 20_000;

const safeInteger = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const text = z.string().min(1);
/** A caller's raw workspace path, turned into the key every ledger workspace_key column stores. */
const workspaceKeyInput = text.transform((root) => ledgerWorkspaceKey(root));
export const usagePhaseKindSchema = z.enum(PHASE_KINDS);
export const usageExecutorTypeSchema: z.ZodType<UsageExecutorType> = z.enum(['sdk-subagent', 'session', 'lane']);
export type { UsageExecutorType } from '@ptah-extension/platform-core';

export const sessionUsageContributionSchema = z.object({
  sessionId: text,
  producer: text,
  runId: text,
  turnId: z.string(),
  eventKey: text,
  modelId: text,
  providerId: text,
  occurredAtMs: safeInteger,
  inputTokens: safeInteger.nullable(),
  outputTokens: safeInteger.nullable(),
  cacheReadTokens: safeInteger.nullable(),
  cacheWriteTokens: safeInteger.nullable(),
  knownCostMicroUsd: safeInteger.nullable(),
  costAuthority: z.enum(['provider-reported', 'model-priced', 'unpriced']),
  costBasis: SessionCostBasisSchema.optional(),
  source: z.enum(['live', 'replay', 'estimated']),
  nativeThreadId: text.nullable().optional(),
  repositoryId: text.nullable().optional(),
  worktreePath: text.nullable().optional(),
  missingReason: z.string().nullable().optional(),
  billable: z.boolean().optional(),
  coverageStartMs: safeInteger.nullable().optional(),
  coverageEndMs: safeInteger.nullable().optional(),
  pricingVersion: text.nullable(),
  revision: safeInteger,
  runCostSnapshot: z.boolean().optional(),
  workspaceKey: text.nullable().optional(),
  host: text.nullable().optional(),
  phaseKind: usagePhaseKindSchema.nullable().optional(),
  executorType: usageExecutorTypeSchema.nullable().optional(),
});

export type SessionUsageContribution = z.infer<
  typeof sessionUsageContributionSchema
>;

const statsRowSchema = z.object({
  session_id: z.string(),
  host: z.string(),
  workspace_key: z.string().nullable(),
  provider_id: z.string(),
  started_at_ms: safeInteger,
  last_usage_at_ms: safeInteger,
  finalized_at_ms: safeInteger.nullable(),
  status: z.string(),
  input_tokens: safeInteger,
  output_tokens: safeInteger,
  cache_read_tokens: safeInteger,
  cache_write_tokens: safeInteger,
  known_cost_micro_usd: safeInteger.nullable(),
  has_unpriced: z.number().int().min(0).max(1),
  source: z.string(),
  pricing_version: z.string().nullable(),
  revision: safeInteger,
  updated_at_ms: safeInteger,
  finalize_revision: safeInteger.nullable(),
  finalize_attempts: safeInteger,
  finalize_retry_at_ms: safeInteger,
  repository_id: z.string().nullable(),
  worktree_path: z.string().nullable(),
  missing_reason: z.string().nullable(),
});
export type SessionStatsRow = z.infer<typeof statsRowSchema>;

const valuationRowSchema = z.object({
  rowId: safeInteger,
  revision: safeInteger,
  timestampMs: safeInteger,
  providerId: z.string(),
  modelId: z.string(),
  nativeSessionId: z.string().nullable(),
  inputTokens: safeInteger.nullable(),
  outputTokens: safeInteger.nullable(),
  cacheReadTokens: safeInteger.nullable(),
  cacheWriteTokens: safeInteger.nullable(),
  needsPrice: z.number().int().min(0).max(1),
});

const groupedRowSchema = z.object({
  day: z.string(),
  provider_id: z.string(),
  model_id: z.string(),
  source: z.string(),
  cost_authority: z.string(),
  cost_basis: SessionCostBasisSchema.optional(),
  input_tokens: safeInteger,
  output_tokens: safeInteger,
  cache_read_tokens: safeInteger,
  cache_write_tokens: safeInteger,
  known_cost_micro_usd: safeInteger.nullable(),
  has_unpriced: z.number().int().min(0).max(1),
  session_count: safeInteger,
});
export type SessionUsageGroup = z.infer<typeof groupedRowSchema>;

const dimensionTotalSchema = z.object({
  dimension: z.string(),
  input_tokens: safeInteger,
  output_tokens: safeInteger,
  cache_read_tokens: safeInteger,
  cache_write_tokens: safeInteger,
  known_cost_micro_usd: safeInteger.nullable(),
  has_unpriced: z.number().int().min(0).max(1),
});
export type UsageDimensionTotal = z.infer<typeof dimensionTotalSchema>;

const topSessionSchema = z.object({
  session_id: z.string(),
  title: z.string(),
  provider_id: z.string(),
  model_id: z.string(),
  last_active_ms: safeInteger,
  message_count: safeInteger,
  known_cost_micro_usd: safeInteger.nullable(),
  has_unpriced: z.number().int().min(0).max(1),
  input_tokens: safeInteger,
  output_tokens: safeInteger,
  cache_read_tokens: safeInteger,
  cache_write_tokens: safeInteger,
});
export type TopUsageSession = z.infer<typeof topSessionSchema>;

const sessionModelRowSchema = z.object({
  model_id: z.string(),
  input_tokens: safeInteger,
  output_tokens: safeInteger,
  cache_read_tokens: safeInteger,
  cache_write_tokens: safeInteger,
  known_cost_micro_usd: safeInteger.nullable(),
  has_unpriced: z.number().int().min(0).max(1),
});
export type SessionModelUsageRow = z.infer<typeof sessionModelRowSchema>;

const producerModelTotalsSchema = z.object({
  model_id: z.string(),
  input_tokens: safeInteger,
  output_tokens: safeInteger,
  cache_read_tokens: safeInteger,
  cache_write_tokens: safeInteger,
  known_cost_micro_usd: safeInteger.nullable(),
  events: safeInteger,
  unpriced_events: safeInteger,
  authorities: z.string().nullable(),
  bases: z.string().nullable(),
});
const producerEventTotalsSchema = z.object({
  events: safeInteger,
  max_revision: safeInteger,
  duration_ms: safeInteger,
});
const costAuthoritySchema = z.enum(['provider-reported', 'model-priced', 'unpriced']);

const coverageRowSchema = z.object({
  first_captured_at_ms: safeInteger,
  last_captured_at_ms: safeInteger,
});
export type SessionUsageCoverage = z.infer<typeof coverageRowSchema>;

const grokEvidenceRowSchema = z.object({
  liveRowId: safeInteger, liveRevision: safeInteger, liveOccurredAtMs: safeInteger,
  liveInputTokens: safeInteger.nullable(), liveOutputTokens: safeInteger.nullable(),
  liveCacheReadTokens: safeInteger.nullable(), liveCacheWriteTokens: safeInteger.nullable(),
  rowId: safeInteger, occurredAtMs: safeInteger,
  inputTokens: safeInteger.nullable(), outputTokens: safeInteger.nullable(),
  cacheReadTokens: safeInteger.nullable(), cacheWriteTokens: safeInteger.nullable(),
  knownCostMicroUsd: safeInteger.nullable(), costAuthority: costAuthoritySchema,
});

// Mirrors the cursor repository's row schema; that module imports this one, so it cannot be shared.
const importStatusRowSchema: z.ZodType<UsageImportStatus> = z.object({
  sourceId: text, state: z.enum(['importing', 'caught-up', 'missing', 'error']),
  windowStartMs: safeInteger.nullable(), firstPassStartedAtMs: safeInteger.nullable(),
  caughtUpAtMs: safeInteger.nullable(), lastPassAtMs: safeInteger.nullable(),
  lastError: z.string().nullable(), malformedRecords: safeInteger,
  skippedRecords: safeInteger, updatedAtMs: safeInteger,
});

export interface UnresolvedRepositoryUsageRow {
  rowId: number;
  sessionId: string;
  workspacePath: string | null;
}

export interface RepositoryUsageTotals {
  repositoryId: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  knownCostMicroUsd: number | null;
  hasUnknownTokens: boolean;
  worktreePaths: string[];
}

/** One SQLite transaction per accepted contribution. Duplicate and older revisions are ignored. */
export class SessionStatsRepository {
  constructor(
    private readonly store: {
      ready(): Promise<Pick<SqliteDatabase, 'exec' | 'prepare'>>;
    },
    private readonly logger?: Pick<Logger, 'error'>,
  ) {}

  /** Scan by row ID so an unresolved path is not retried in the same pass. */
  async getUnresolvedRepositoryUsagePage(afterRowId: number, limit = 200): Promise<UnresolvedRepositoryUsageRow[]> {
    const db = await this.store.ready();
    const rows: unknown[] = db.prepare(`SELECT t.rowid AS rowId, t.session_id AS sessionId,
      COALESCE(t.worktree_path, s.workspace_path, t.workspace_key, s.workspace_key) AS workspacePath
      FROM session_usage_turns t INDEXED BY idx_session_usage_backfill_rowid
      LEFT JOIN sessions s ON s.session_id = t.session_id
      WHERE t.repository_id IS NULL
        AND (t.repository_backfill_attempted_at_ms IS NULL OR t.repository_backfill_attempted_at_ms <= ?)
        AND COALESCE(t.worktree_path, s.workspace_path, t.workspace_key, s.workspace_key) IS NOT NULL
        AND t.rowid > ? ORDER BY t.rowid LIMIT ?`)
      .all(Date.now() - 7 * 86_400_000, safeInteger.parse(afterRowId), safeInteger.parse(limit));
    return rows.map((row) => z.object({ rowId: safeInteger, sessionId: text, workspacePath: text.nullable() }).parse(row));
  }

  async markRepositoryUsageUnresolved(rowIds: readonly number[]): Promise<void> {
    if (rowIds.length === 0) return;
    const db = await this.store.ready();
    const update = db.prepare(`UPDATE session_usage_turns SET repository_backfill_attempted_at_ms = ?
      WHERE rowid = ? AND repository_id IS NULL`);
    const attemptedAt = Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const rowId of rowIds) update.run(attemptedAt, safeInteger.parse(rowId));
      db.exec('COMMIT');
    } catch (error: unknown) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  async setRepositoryUsageIdentity(rows: readonly { rowId: number; repositoryId: string; worktreePath: string }[]): Promise<number> {
    if (rows.length === 0) return 0;
    const db = await this.store.ready();
    let updated = 0;
    db.exec('BEGIN IMMEDIATE');
    try {
      const updateTurn = db.prepare(`UPDATE session_usage_turns SET repository_id = ?, worktree_path = ?
        WHERE rowid = ? AND repository_id IS NULL`);
      const updateStats = db.prepare(`UPDATE session_stats SET repository_id = ?, worktree_path = ?
        WHERE session_id = (SELECT session_id FROM session_usage_turns WHERE rowid = ?)
        AND repository_id IS NULL`);
      for (const row of rows) {
        const repositoryId = text.parse(row.repositoryId);
        const worktreePath = text.parse(row.worktreePath);
        const rowId = safeInteger.parse(row.rowId);
        updated += updateTurn.run(repositoryId, worktreePath, rowId).changes;
        updateStats.run(repositoryId, worktreePath, rowId);
      }
      db.exec('COMMIT');
      return updated;
    } catch (error: unknown) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  async getRepositoryUsageTotals(
    repositoryId: string, fromMs: number, untilMs: number,
    overrides: readonly AnalyticsUsageOverride[] = [],
  ): Promise<RepositoryUsageTotals> {
    const db = await this.store.ready();
    const scope = text.parse(repositoryId);
    const from = safeInteger.parse(fromMs);
    const until = safeInteger.parse(untilMs);
    if (until <= from) throw new Error('Usage range must be increasing');
    const row: unknown = db.prepare(`WITH ${overridesSql}
       SELECT COALESCE(SUM(${analyticsInputSql}),0) AS inputTokens,
      COALESCE(SUM(output_tokens),0) AS outputTokens,
      COALESCE(SUM(cache_read_tokens),0) AS cacheReadTokens,
      COALESCE(SUM(cache_write_tokens),0) AS cacheWriteTokens,
       SUM(${analyticsCostSql}) AS knownCostMicroUsd,
      COALESCE(MAX(input_tokens IS NULL OR output_tokens IS NULL OR cache_read_tokens IS NULL OR cache_write_tokens IS NULL),0) AS hasUnknownTokens
       FROM session_usage_turns t ${joinOverridesSql}
       WHERE repository_id = ? AND ${billableAnalyticsUsageSql('t')}
       AND occurred_at_ms >= ? AND occurred_at_ms < ?`).get(JSON.stringify(overrides), scope, from, until);
    const totals = z.object({ inputTokens: safeInteger, outputTokens: safeInteger,
      cacheReadTokens: safeInteger, cacheWriteTokens: safeInteger,
      knownCostMicroUsd: safeInteger.nullable(), hasUnknownTokens: z.number().int().min(0).max(1) }).parse(row);
    // One path per worktree key; the display spelling matches getRepositoryWorktreeTotals.
    const paths: unknown[] = db.prepare(`SELECT MIN(t.worktree_path) AS path FROM session_usage_turns t
      WHERE t.repository_id = ? AND ${billableAnalyticsUsageSql('t')} AND t.worktree_path IS NOT NULL
      AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?
      GROUP BY ${worktreePathKeySql('t.worktree_path')} ORDER BY path`).all(scope, from, until);
    return { repositoryId: scope, inputTokens: totals.inputTokens, outputTokens: totals.outputTokens,
      cacheReadTokens: totals.cacheReadTokens, cacheWriteTokens: totals.cacheWriteTokens,
      knownCostMicroUsd: totals.knownCostMicroUsd, hasUnknownTokens: totals.hasUnknownTokens === 1,
      worktreePaths: paths.map((path) => z.object({ path: text }).parse(path).path) };
  }

  /**
   * Per-worktree totals of one repository, grouped by `worktreePathKey`.
   * Priced worktrees come first by cost, then by tokens. better-sqlite3 runs
   * each statement synchronously, so `signal` is checked before the count and
   * again before the rows statement; an abort throws the signal's reason.
   */
  async getRepositoryWorktreeTotals(
    repositoryId: string, fromMs: number, untilMs: number,
    overrides: readonly AnalyticsUsageOverride[], signal?: AbortSignal,
  ): Promise<RepositoryWorktreeTotals> {
    const scope = text.parse(repositoryId);
    const from = safeInteger.parse(fromMs);
    const until = safeInteger.parse(untilMs);
    if (until <= from) throw new Error('Usage range must be increasing');
    signal?.throwIfAborted();
    const db = await this.store.ready();
    signal?.throwIfAborted();
    const scopedRowsSql = `FROM session_usage_turns t ${joinOverridesSql}
      WHERE t.repository_id = ? AND ${billableAnalyticsUsageSql('t')} AND t.worktree_path IS NOT NULL
        AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?`;
    const keySql = worktreePathKeySql('t.worktree_path');
    const args = [JSON.stringify(overrides), scope, from, until];
    const countRow: unknown = db.prepare(`WITH ${overridesSql}
      SELECT COUNT(DISTINCT ${keySql}) AS total ${scopedRowsSql}`).get(...args);
    const { total } = z.object({ total: safeInteger }).parse(countRow);
    signal?.throwIfAborted();
    const rows: unknown[] = db.prepare(`WITH ${overridesSql}
      SELECT ${keySql} AS pathKey, MIN(t.worktree_path) AS path,
        COALESCE(SUM(${analyticsInputSql}),0) AS inputTokens,
        COALESCE(SUM(t.output_tokens),0) AS outputTokens,
        COALESCE(SUM(t.cache_read_tokens),0) AS cacheReadTokens,
        COALESCE(SUM(t.cache_write_tokens),0) AS cacheWriteTokens,
        SUM(${analyticsCostSql}) AS knownCostMicroUsd,
        COALESCE(MAX(t.input_tokens IS NULL OR t.output_tokens IS NULL
          OR t.cache_read_tokens IS NULL OR t.cache_write_tokens IS NULL),0) AS hasUnknownTokens
      ${scopedRowsSql}
      GROUP BY pathKey
      ORDER BY knownCostMicroUsd IS NULL, knownCostMicroUsd DESC,
        inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens DESC, pathKey
      LIMIT ${REPOSITORY_WORKTREE_LIMIT}`).all(...args);
    // The schema drops `pathKey`, which exists only for grouping and the stable tie-break.
    const rowSchema = z.object({ path: text, inputTokens: safeInteger, outputTokens: safeInteger,
      cacheReadTokens: safeInteger, cacheWriteTokens: safeInteger, knownCostMicroUsd: safeInteger.nullable(),
      hasUnknownTokens: z.number().int().min(0).max(1) });
    return { total, rows: rows.map((row) => {
      const usage = rowSchema.parse(row);
      return { ...usage, hasUnknownTokens: usage.hasUnknownTokens === 1 };
    }) };
  }

  /** Repository identities observed in one workspace/window, capped for the RPC payload. */
  async getWorkspaceRepositoryIds(workspaceKey: string, fromMs: number, untilMs: number): Promise<string[]> {
    const db = await this.store.ready();
    const from = safeInteger.parse(fromMs);
    const until = safeInteger.parse(untilMs);
    if (until <= from) throw new Error('Usage range must be increasing');
    const rows: unknown[] = db.prepare(`SELECT DISTINCT t.repository_id AS repositoryId FROM session_usage_turns t
      LEFT JOIN sessions s ON s.session_id = t.session_id
      WHERE COALESCE(s.ledger_workspace_key, t.workspace_key) = ? AND t.repository_id IS NOT NULL AND ${billableAnalyticsUsageSql('t')}
      AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ? ORDER BY t.repository_id LIMIT 100`)
      .all(workspaceKeyInput.parse(workspaceKey), from, until);
    return rows.map((row) => z.object({ repositoryId: text }).parse(row).repositoryId);
  }


  async recordUsage(value: SessionUsageContribution): Promise<void> {
    await this.recordEvent([value]);
  }

  async recordEvent(
    values: readonly SessionUsageContribution[],
  ): Promise<void> {
    if (values.length === 0) return;
    const db = await this.store.ready();
    db.exec('BEGIN IMMEDIATE');
    try {
      this.writeEventInTransaction(db, values);
      db.exec('COMMIT');
    } catch (error: unknown) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  /** Write one event on the caller's connection without taking ownership of its transaction. */
  writeEventInTransaction(
    db: Pick<SqliteDatabase, 'exec' | 'prepare'>,
    values: readonly SessionUsageContribution[],
  ): void {
    if (values.length === 0) return;
    const inputs = values.map((value) =>
      sessionUsageContributionSchema.parse({ ...value, modelId: canonicalUsageModelId(value.providerId, value.modelId) }),
    );
    const first = inputs[0];
    if (!first || inputs.some((input) => input.sessionId !== first.sessionId || input.producer !== first.producer || input.eventKey !== first.eventKey || input.revision !== first.revision || input.runCostSnapshot !== first.runCostSnapshot)) {
      throw new Error('Usage event rows must share one identity and revision');
    }
    if (new Set(inputs.map((input) => input.modelId)).size !== inputs.length) {
      throw new Error('Usage event contains duplicate model rows');
    }
      const prior = db.prepare(`SELECT MAX(revision) AS revision,
        MAX(cost_authority = 'provider-reported') AS reported
        FROM session_usage_turns WHERE session_id = ? AND event_key = ?`)
        .get(first.sessionId, first.eventKey) as { revision: number | null; reported: number | null };
      const owner = db.prepare('SELECT producer FROM session_usage_turns WHERE session_id = ? AND event_key = ? LIMIT 1')
        .get(first.sessionId, first.eventKey) as { producer: string } | undefined;
      if (owner && owner.producer !== first.producer) throw new Error('Usage key belongs to another producer');
      if (prior.revision !== null && (first.revision < prior.revision ||
        (first.revision === prior.revision && (prior.reported === 1 || !inputs.some((input) => input.costAuthority === 'provider-reported')) &&
          !(prior.reported !== 1 && first.missingReason === null &&
            db.prepare(`SELECT 1 FROM session_usage_turns WHERE session_id = ? AND event_key = ?
              AND missing_reason = 'aborted-before-result' LIMIT 1`).get(first.sessionId, first.eventKey))))) {
        return;
      }
      if (first.runCostSnapshot) {
        if (first.producer !== 'sdk-owner') throw new Error('Only SDK owner can reprice a run');
        db.prepare(`UPDATE session_usage_turns SET known_cost_micro_usd = 0,
          cost_authority = 'model-priced', cost_basis = 'unknown'
          WHERE session_id = ? AND producer = ? AND run_id = ?`)
          .run(first.sessionId, first.producer, first.runId);
      }
      const canonicalProvider = canonicalUsageProviderId(first.providerId, first.modelId);
      const isCodex = canonicalProvider === 'openai-codex';
      const priorCodexThreads = first.source === 'live' && isCodex
        && ['codex-checkpoint', 'cli-lane'].includes(first.producer)
        ? db.prepare(`SELECT DISTINCT COALESCE(native_thread_id, CASE WHEN producer = 'codex-checkpoint' THEN run_id END) AS thread
          FROM session_usage_turns WHERE session_id = ? AND producer = ? AND event_key = ?`)
          .all(first.sessionId, first.producer, first.eventKey) as { thread: string | null }[]
        : [];
      const incomingModels = inputs.map((input) => input.modelId);
      db.prepare(`DELETE FROM session_usage_turns WHERE session_id = ? AND producer = ?
        AND event_key = ? AND model_id NOT IN (${incomingModels.map(() => '?').join(',')})`)
        .run(first.sessionId, first.producer, first.eventKey, ...incomingModels);
      const statement = db.prepare(`INSERT INTO session_usage_turns (
        session_id, producer, run_id, turn_id, model_id, event_key, occurred_at_ms,
        provider_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
        known_cost_micro_usd, cost_authority, cost_basis, source, pricing_version, revision,
        workspace_key, host, native_thread_id, repository_id, worktree_path,
        missing_reason, billable, coverage_start_ms, coverage_end_ms, phase_kind, executor_type
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id,event_key,model_id) DO UPDATE SET
        occurred_at_ms=excluded.occurred_at_ms, provider_id=excluded.provider_id, input_tokens=excluded.input_tokens,
        output_tokens=excluded.output_tokens, cache_read_tokens=excluded.cache_read_tokens,
        cache_write_tokens=excluded.cache_write_tokens,
        known_cost_micro_usd=COALESCE(excluded.known_cost_micro_usd,session_usage_turns.known_cost_micro_usd),
        cost_authority=CASE WHEN excluded.known_cost_micro_usd IS NULL AND session_usage_turns.known_cost_micro_usd IS NOT NULL
           THEN session_usage_turns.cost_authority ELSE excluded.cost_authority END,
         cost_basis=CASE WHEN excluded.known_cost_micro_usd IS NULL
           THEN COALESCE(session_usage_turns.cost_basis, excluded.cost_basis) ELSE excluded.cost_basis END,
         source=excluded.source,
        pricing_version=excluded.pricing_version, revision=excluded.revision,
        workspace_key=excluded.workspace_key, host=excluded.host,
        native_thread_id=excluded.native_thread_id, repository_id=excluded.repository_id,
        repository_backfill_attempted_at_ms=CASE
          WHEN session_usage_turns.worktree_path IS NOT excluded.worktree_path
            OR session_usage_turns.workspace_key IS NOT excluded.workspace_key THEN NULL
          ELSE session_usage_turns.repository_backfill_attempted_at_ms END,
        worktree_path=excluded.worktree_path, missing_reason=excluded.missing_reason,
        billable=excluded.billable, coverage_start_ms=excluded.coverage_start_ms,
        coverage_end_ms=excluded.coverage_end_ms,
        phase_kind=excluded.phase_kind, executor_type=excluded.executor_type`);
      for (const input of inputs) {
        statement.run(
          input.sessionId,
          input.producer,
          input.runId,
          input.turnId,
          input.modelId,
          input.eventKey,
          input.occurredAtMs,
          input.providerId,
          input.inputTokens,
          input.outputTokens,
          input.cacheReadTokens,
          input.cacheWriteTokens,
          input.knownCostMicroUsd,
          input.costAuthority,
           input.costBasis ?? (input.knownCostMicroUsd === null ? 'unknown'
             : input.costAuthority === 'provider-reported' ? 'reported'
             : input.costAuthority === 'model-priced' ? (subscriptionUsageProvider(input.providerId) ? 'covered-by-subscription' : 'estimated') : 'unknown'),
          input.source,
          input.pricingVersion,
          input.revision,
          input.workspaceKey == null ? null : ledgerWorkspaceKey(input.workspaceKey),
          input.host ?? null,
          input.nativeThreadId ?? null,
          input.repositoryId ?? null,
          input.worktreePath ?? null,
          input.missingReason ?? null,
          input.billable === false ? 0 : 1,
          input.coverageStartMs ?? null,
          input.coverageEndMs ?? null,
          input.phaseKind ?? null,
          input.executorType ?? null,
        );
      }
      const affectedReplaySessions: string[] = [];
      const liveCodexThread = first.source === 'live' && isCodex
        ? first.producer === 'codex-checkpoint' ? first.nativeThreadId ?? first.runId
          : first.producer === 'cli-lane' ? first.nativeThreadId ?? null : null
        : null;
      for (const thread of new Set([...priorCodexThreads.map((row) => row.thread), liveCodexThread].filter((value): value is string => value !== null))) {
        const affected = db.prepare(`SELECT DISTINCT session_id FROM session_usage_turns
          WHERE ${canonicalProviderSql('session_usage_turns')} = 'openai-codex' AND source = 'live'
            AND (native_thread_id = ? OR (producer = 'codex-checkpoint' AND run_id = ?))`)
          .all(thread, thread) as { session_id: string }[];
        affectedReplaySessions.push(...affected.map((row) => row.session_id));
        db.prepare(`UPDATE session_usage_turns AS lane SET billable = CASE
          WHEN lane.input_tokens IS NULL AND lane.output_tokens IS NULL
            AND lane.cache_read_tokens IS NULL AND lane.cache_write_tokens IS NULL THEN 0
          WHEN EXISTS (SELECT 1 FROM session_usage_turns AS checkpoint
            WHERE checkpoint.producer = 'codex-checkpoint' AND checkpoint.source = 'live'
              AND ${canonicalProviderSql('checkpoint')} = 'openai-codex' AND checkpoint.billable = 1
              AND COALESCE(checkpoint.native_thread_id, checkpoint.run_id) = lane.native_thread_id
              AND (checkpoint.input_tokens IS NOT NULL OR checkpoint.output_tokens IS NOT NULL
                OR checkpoint.cache_read_tokens IS NOT NULL OR checkpoint.cache_write_tokens IS NOT NULL)
              AND (checkpoint.coverage_start_ms IS NULL OR lane.coverage_end_ms IS NULL
                OR checkpoint.coverage_start_ms <= lane.coverage_end_ms)
              AND (lane.coverage_start_ms IS NULL OR checkpoint.coverage_end_ms IS NULL
                OR lane.coverage_start_ms <= checkpoint.coverage_end_ms)) THEN 0
          ELSE 1 END
          WHERE lane.source = 'live' AND lane.producer = 'cli-lane'
            AND ${canonicalProviderSql('lane')} = 'openai-codex' AND lane.native_thread_id = ?`)
          .run(thread);
        const replaySessions = db.prepare(`SELECT DISTINCT session_id FROM session_usage_turns
          WHERE source = 'replay' AND ${canonicalProviderSql('session_usage_turns')} = 'openai-codex' AND native_thread_id = ?`)
          .all(thread) as { session_id: string }[];
        affectedReplaySessions.push(...replaySessions.map((row) => row.session_id));
        db.prepare(`UPDATE session_usage_turns AS replay SET billable = CASE
          WHEN replay.missing_reason = 'unmatched-provider-event' THEN 0
          WHEN EXISTS (SELECT 1 FROM session_usage_turns AS live
            WHERE live.source = 'live' AND ${canonicalProviderSql('live')} = 'openai-codex' AND live.billable = 1
              AND ((live.producer = 'codex-checkpoint' AND
                COALESCE(live.native_thread_id, live.run_id) = replay.native_thread_id)
                OR (live.producer = 'cli-lane' AND live.native_thread_id = replay.native_thread_id))
              AND (live.input_tokens IS NOT NULL OR live.output_tokens IS NOT NULL
                OR live.cache_read_tokens IS NOT NULL OR live.cache_write_tokens IS NOT NULL)
              AND (live.coverage_start_ms IS NULL OR replay.occurred_at_ms >= live.coverage_start_ms)
              AND (live.coverage_end_ms IS NULL OR replay.occurred_at_ms <= live.coverage_end_ms)) THEN 0
          ELSE 1 END
          WHERE replay.source = 'replay' AND ${canonicalProviderSql('replay')} = 'openai-codex'
            AND replay.native_thread_id = ?`).run(thread);
      }
      if (first.source === 'live' && first.billable !== false &&
        !(first.producer === 'cli-lane' && isCodex && !first.nativeThreadId) &&
        inputs.some((row) => row.inputTokens !== null || row.outputTokens !== null || row.cacheReadTokens !== null || row.cacheWriteTokens !== null)) {
        const codexThread = first.producer === 'codex-checkpoint'
          ? first.nativeThreadId ?? first.runId
          : first.producer === 'cli-lane' && isCodex
            ? first.nativeThreadId ?? null : null;
        // Mirrors the native-id clause of overlappingLiveUsageSql, so the
        // replay-first and live-first orders demote the same replay rows.
        const nativeOwner = codexThread === null && NATIVE_ID_REPLAY_PROVIDERS.has(canonicalProvider)
          && NATIVE_ID_LIVE_PRODUCERS.has(first.producer)
          ? first.nativeThreadId ?? first.sessionId : null;
        const sessionOwnership = `session_id = ? AND (native_thread_id IS ? OR ? IS NULL)`;
        const ownership = codexThread !== null
          ? `native_thread_id = ?`
          : nativeOwner !== null
            ? `((${sessionOwnership}) OR native_thread_id = ?)`
            : sessionOwnership;
        const sessionArgs = [first.sessionId, first.nativeThreadId ?? null, first.nativeThreadId ?? null];
        const args = codexThread !== null
          ? [codexThread]
          : nativeOwner !== null ? [...sessionArgs, nativeOwner] : sessionArgs;
        const overlap = `source = 'replay' AND billable = 1 AND ${ownership}
          AND (? IS NULL OR occurred_at_ms >= ?)
          AND (? IS NULL OR occurred_at_ms <= ?)
          AND ${canonicalProviderSql('session_usage_turns')} IN (
            SELECT ${canonicalProviderSql('live')} FROM session_usage_turns AS live
            WHERE live.session_id = ? AND live.event_key = ? AND live.source = 'live' AND live.billable = 1
              AND (live.input_tokens IS NOT NULL OR live.output_tokens IS NOT NULL
                OR live.cache_read_tokens IS NOT NULL OR live.cache_write_tokens IS NOT NULL)
          )`;
        const overlapArgs = [...args, first.coverageStartMs ?? null, first.coverageStartMs ?? null,
          first.coverageEndMs ?? null, first.coverageEndMs ?? null, first.sessionId, first.eventKey];
        const affected = db.prepare(`SELECT DISTINCT session_id FROM session_usage_turns WHERE ${overlap}`)
          .all(...overlapArgs) as { session_id: string }[];
        affectedReplaySessions.push(...affected.map((row) => row.session_id));
        db.prepare(`UPDATE session_usage_turns SET billable = 0 WHERE ${overlap}`).run(...overlapArgs);
      }
      if (first.source === 'replay') {
        db.prepare(`UPDATE session_usage_turns AS replay SET billable = 0
          WHERE replay.session_id = ? AND replay.event_key = ? AND replay.source = 'replay'
          AND ${overlappingLiveUsageSql('replay')}`)
          .run(first.sessionId, first.eventKey);
      }
      for (const sessionId of new Set([first.sessionId, ...affectedReplaySessions])) db.prepare(
        `INSERT INTO session_stats (
        session_id, host, workspace_key, provider_id, started_at_ms, last_usage_at_ms,
        finalized_at_ms, status, input_tokens, output_tokens, cache_read_tokens,
        cache_write_tokens, known_cost_micro_usd, has_unpriced, source,
        pricing_version, revision, updated_at_ms, repository_id, worktree_path, missing_reason)
      SELECT ?, COALESCE(s.host, MAX(t.host), 'unknown'), COALESCE(s.ledger_workspace_key, MAX(t.workspace_key)), ?,
        MIN(t.occurred_at_ms), MAX(t.occurred_at_ms), NULL, 'active',
        COALESCE(SUM(t.input_tokens),0), COALESCE(SUM(t.output_tokens),0), COALESCE(SUM(t.cache_read_tokens),0),
        COALESCE(SUM(t.cache_write_tokens),0), SUM(t.known_cost_micro_usd),
        MAX(t.known_cost_micro_usd IS NULL OR (t.cost_authority <> 'provider-reported' AND (t.input_tokens IS NULL OR t.output_tokens IS NULL OR t.cache_read_tokens IS NULL OR t.cache_write_tokens IS NULL))),
        CASE WHEN MAX(t.source = 'live') = 1 THEN 'live' ELSE 'estimated' END,
        MAX(t.pricing_version), MAX(t.revision), ?, MAX(t.repository_id), MAX(t.worktree_path), MAX(t.missing_reason)
      FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
      WHERE t.session_id = ? AND t.billable = 1
      HAVING COUNT(*) > 0
      ON CONFLICT (session_id) DO UPDATE SET
        host = excluded.host, workspace_key = excluded.workspace_key,
        provider_id = excluded.provider_id, started_at_ms = excluded.started_at_ms,
        last_usage_at_ms = excluded.last_usage_at_ms,
        finalized_at_ms = CASE WHEN session_stats.finalize_revision IS NULL
          OR (session_stats.status = 'finalized' AND excluded.revision > session_stats.finalize_revision) THEN NULL
          ELSE session_stats.finalized_at_ms END,
        status = CASE WHEN session_stats.finalize_revision IS NULL THEN 'active'
          WHEN session_stats.status = 'finalized' AND excluded.revision > session_stats.finalize_revision THEN 'finalize_pending'
          ELSE session_stats.status END,
        finalize_revision = CASE WHEN session_stats.finalize_revision IS NULL THEN NULL
          WHEN session_stats.status = 'finalized' AND excluded.revision > session_stats.finalize_revision THEN excluded.revision
          ELSE session_stats.finalize_revision END, finalize_attempts = 0,
        finalize_retry_at_ms = 0, input_tokens = excluded.input_tokens,
        output_tokens = excluded.output_tokens, cache_read_tokens = excluded.cache_read_tokens,
        cache_write_tokens = excluded.cache_write_tokens,
        known_cost_micro_usd = excluded.known_cost_micro_usd,
        has_unpriced = excluded.has_unpriced, source = excluded.source,
        pricing_version = excluded.pricing_version, revision = excluded.revision,
        updated_at_ms = excluded.updated_at_ms,
        repository_id = excluded.repository_id, worktree_path = excluded.worktree_path,
        missing_reason = excluded.missing_reason`,
      ).run(sessionId, first.providerId, Date.now(), sessionId);
      for (const sessionId of affectedReplaySessions) {
        db.prepare(`UPDATE session_stats SET
          input_tokens = COALESCE((SELECT SUM(input_tokens) FROM session_usage_turns WHERE session_id = ? AND billable = 1), 0),
          output_tokens = COALESCE((SELECT SUM(output_tokens) FROM session_usage_turns WHERE session_id = ? AND billable = 1), 0),
          cache_read_tokens = COALESCE((SELECT SUM(cache_read_tokens) FROM session_usage_turns WHERE session_id = ? AND billable = 1), 0),
          cache_write_tokens = COALESCE((SELECT SUM(cache_write_tokens) FROM session_usage_turns WHERE session_id = ? AND billable = 1), 0),
          known_cost_micro_usd = (SELECT SUM(known_cost_micro_usd) FROM session_usage_turns WHERE session_id = ? AND billable = 1),
          has_unpriced = COALESCE((SELECT MAX(known_cost_micro_usd IS NULL OR (cost_authority <> 'provider-reported' AND (input_tokens IS NULL OR output_tokens IS NULL OR cache_read_tokens IS NULL OR cache_write_tokens IS NULL)))
            FROM session_usage_turns WHERE session_id = ? AND billable = 1), 0)
          WHERE session_id = ?`).run(sessionId, sessionId, sessionId, sessionId, sessionId, sessionId, sessionId);
      }
      const stats = db.prepare('SELECT * FROM session_stats WHERE session_id = ?').get(first.sessionId);
      if (stats !== undefined) statsRowSchema.parse(stats);
      const workspaceKey = db.prepare(`SELECT COALESCE(s.ledger_workspace_key, MAX(t.workspace_key)) AS workspace_key,
        MIN(t.occurred_at_ms) AS first_at, MAX(t.occurred_at_ms) AS last_at,
        MIN(CASE WHEN t.source = 'live' THEN t.occurred_at_ms END) AS live_first_at,
        MAX(CASE WHEN t.source = 'live' THEN t.occurred_at_ms END) AS live_last_at
        FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
        WHERE t.session_id = ? AND t.billable = 1`).get(first.sessionId) as {
          workspace_key: string | null; first_at: number | null; last_at: number | null;
          live_first_at: number | null; live_last_at: number | null;
        };
      if (workspaceKey.workspace_key !== null && workspaceKey.first_at !== null && workspaceKey.last_at !== null) {
        // The live bounds widen only from live rows; replay leaves them as they
        // were. Multi-argument MIN/MAX return NULL on any NULL argument, so each
        // side falls back to the other before comparing.
        db.prepare(`INSERT INTO session_usage_coverage (workspace_key, first_captured_at_ms, last_captured_at_ms,
          live_first_captured_at_ms, live_last_captured_at_ms)
          VALUES (?, ?, ?, ?, ?) ON CONFLICT (workspace_key) DO UPDATE SET
          first_captured_at_ms = MIN(first_captured_at_ms, excluded.first_captured_at_ms),
          last_captured_at_ms = MAX(last_captured_at_ms, excluded.last_captured_at_ms),
          live_first_captured_at_ms = MIN(COALESCE(live_first_captured_at_ms, excluded.live_first_captured_at_ms),
            COALESCE(excluded.live_first_captured_at_ms, live_first_captured_at_ms)),
          live_last_captured_at_ms = MAX(COALESCE(live_last_captured_at_ms, excluded.live_last_captured_at_ms),
            COALESCE(excluded.live_last_captured_at_ms, live_last_captured_at_ms))`)
          .run(workspaceKey.workspace_key, workspaceKey.first_at, workspaceKey.last_at,
            workspaceKey.live_first_at, workspaceKey.live_last_at);
      }
  }

  async requestFinalization(sessionId: string, nowMs = Date.now()): Promise<void> {
    const db = await this.store.ready();
    db.prepare(`UPDATE session_stats SET status = 'finalize_pending',
      finalize_revision = revision, finalize_retry_at_ms = ?, finalize_attempts = 0,
      updated_at_ms = ? WHERE session_id = ? AND status != 'finalized'`)
      .run(safeInteger.parse(nowMs), nowMs, text.parse(sessionId));
  }

  async resumeSession(sessionId: string): Promise<void> {
    const db = await this.store.ready();
    db.prepare(`UPDATE session_stats SET status = 'active', finalized_at_ms = NULL,
      finalize_revision = NULL, finalize_attempts = 0, finalize_retry_at_ms = 0,
      updated_at_ms = ? WHERE session_id = ? AND status != 'active'`)
      .run(Date.now(), text.parse(sessionId));
  }

  /** A fixed pending batch. An idle scan is allowed only on the startup pass. */
  async reconcileFinalizations(nowMs = Date.now(), idleMs = 30 * 60_000,
    startup = false, liveSessionIds: readonly string[] = [], deadlineMs = Number.POSITIVE_INFINITY): Promise<number> {
    return (await this.reconcilePage(nowMs, idleMs, startup, liveSessionIds, null, deadlineMs)).changed;
  }

  async reconcileStartupPage(cursor: { updatedAtMs: number; sessionId: string } | null,
    liveSessionIds: readonly string[]): Promise<{
      changed: number;
      nextCursor: { updatedAtMs: number; sessionId: string } | null;
      full: boolean;
    }> {
    return this.reconcilePage(Date.now(), 30 * 60_000, true, liveSessionIds, cursor);
  }

  private async reconcilePage(nowMs: number, idleMs: number, startup: boolean,
    liveSessionIds: readonly string[], cursor: { updatedAtMs: number; sessionId: string } | null,
    deadlineMs = Number.POSITIVE_INFINITY) {
    const now = safeInteger.parse(nowMs);
    const idleBefore = safeInteger.parse(Math.max(0, now - idleMs));
    const db = await this.store.ready();
    const candidates = z.array(z.object({ session_id: text, revision: safeInteger,
      status: z.string(), finalize_attempts: safeInteger, updated_at_ms: safeInteger })).parse(
      db.prepare(`SELECT session_id, revision, status, finalize_attempts, updated_at_ms
        FROM session_stats WHERE
        ((status = 'finalize_pending' AND finalize_retry_at_ms <= ?)
        OR (? = 1 AND status = 'active' AND last_usage_at_ms <= ?
          AND updated_at_ms <= ?))
        AND (? = 0 OR updated_at_ms > ? OR
          (updated_at_ms = ? AND session_id > ?))
        ORDER BY updated_at_ms, session_id LIMIT 32`).all(now, startup ? 1 : 0,
        idleBefore, idleBefore, cursor === null ? 0 : 1,
        cursor?.updatedAtMs ?? 0, cursor?.updatedAtMs ?? 0, cursor?.sessionId ?? ''));
    let changed = 0;
    for (const row of candidates) {
      if (Date.now() >= deadlineMs) break;
      if (liveSessionIds.includes(row.session_id)) continue;
      try {
        const result = db.prepare(`UPDATE session_stats SET status = 'finalized', finalized_at_ms = ?,
          finalize_revision = revision, finalize_attempts = 0, finalize_retry_at_ms = 0,
          updated_at_ms = ? WHERE session_id = ? AND revision = ? AND status = ?
          AND (status = 'finalize_pending' OR (? = 1 AND last_usage_at_ms <= ?
            AND updated_at_ms <= ?))
          AND revision = (SELECT MAX(revision) FROM session_usage_turns
            WHERE session_id = session_stats.session_id)`)
          .run(now, now, row.session_id, row.revision, row.status,
            startup ? 1 : 0, idleBefore, idleBefore);
        changed += result.changes;
      } catch (error: unknown) {
        this.logger?.error('[persistence-sqlite] session finalization row failed',
          error instanceof Error ? error : new Error(String(error)));
        const attempts = row.finalize_attempts + 1;
        const delay = Math.min(60_000, 1_000 * 2 ** Math.min(attempts, 6));
        try {
          db.prepare(`UPDATE session_stats SET status = 'finalize_pending',
            finalize_revision = revision, finalize_attempts = ?, finalize_retry_at_ms = ?
            WHERE session_id = ? AND revision = ? AND status = ?`)
            .run(attempts, now + delay, row.session_id, row.revision, row.status);
        } catch (retryError: unknown) {
          this.logger?.error('[persistence-sqlite] session finalization retry update failed',
            retryError instanceof Error ? retryError : new Error(String(retryError)));
        }
        // A single failed row must not starve the rest of this bounded batch.
      }
    }
    const last = candidates.at(-1);
    return { changed, full: candidates.length === 32,
      nextCursor: last ? { updatedAtMs: last.updated_at_ms, sessionId: last.session_id } : null };
  }

  async getSessionStats(sessionId: string, workspaceKey: string): Promise<SessionStatsRow | null> {
    const db = await this.store.ready();
    const row: unknown = db
      .prepare(`SELECT st.* FROM session_stats st
        LEFT JOIN sessions s ON s.session_id = st.session_id
        WHERE st.session_id = ? AND COALESCE(s.ledger_workspace_key, st.workspace_key) = ?`)
      .get(text.parse(sessionId), workspaceKeyInput.parse(workspaceKey));
    return row === undefined ? null : statsRowSchema.parse(row);
  }

  /** Used only to prevent a foreign ledger identity from falling through to legacy JSONL reads. */
  async hasSessionStats(sessionId: string): Promise<boolean> {
    const db = await this.store.ready();
    const row: unknown = db.prepare('SELECT 1 AS present FROM session_stats WHERE session_id = ?')
      .get(text.parse(sessionId));
    return row !== undefined;
  }

  /**
   * Everything one producer persisted for one session, whatever its
   * workspace: a resumed owner seeds its lifetime totals from it. Null when
   * the producer persisted nothing for the session.
   */
  async getProducerUsageTotals(sessionId: string, producer: string): Promise<SessionUsageTotals | null> {
    const id = text.parse(sessionId);
    const owner = text.parse(producer);
    const db = await this.store.ready();
    const eventRow: unknown = db.prepare(`SELECT COUNT(*) AS events,
      COALESCE(MAX(revision), 0) AS max_revision, COALESCE(SUM(span), 0) AS duration_ms
      FROM (SELECT event_key, MAX(revision) AS revision,
        MAX(MAX(COALESCE(coverage_end_ms - coverage_start_ms, 0), 0)) AS span
        FROM session_usage_turns WHERE session_id = ? AND producer = ? GROUP BY event_key)`)
      .get(id, owner);
    const events = producerEventTotalsSchema.parse(eventRow);
    if (events.events === 0) return null;
    const rows: unknown[] = db.prepare(`SELECT model_id,
      COALESCE(SUM(input_tokens),0) AS input_tokens, COALESCE(SUM(output_tokens),0) AS output_tokens,
      COALESCE(SUM(cache_read_tokens),0) AS cache_read_tokens,
      COALESCE(SUM(cache_write_tokens),0) AS cache_write_tokens,
      SUM(known_cost_micro_usd) AS known_cost_micro_usd,
      COUNT(DISTINCT event_key) AS events,
      COUNT(DISTINCT CASE WHEN known_cost_micro_usd IS NULL THEN event_key END) AS unpriced_events,
      GROUP_CONCAT(DISTINCT cost_authority) AS authorities,
       GROUP_CONCAT(DISTINCT CASE WHEN known_cost_micro_usd IS NOT NULL THEN cost_basis END) AS bases
      FROM session_usage_turns WHERE session_id = ? AND producer = ?
      GROUP BY model_id ORDER BY model_id`).all(id, owner);
    return {
      events: events.events,
      maxRevision: events.max_revision,
      durationMs: events.duration_ms,
      models: rows.map((raw) => {
        const row = producerModelTotalsSchema.parse(raw);
        return {
          modelId: row.model_id === UNATTRIBUTED_MODEL_ID ? null : row.model_id,
          inputTokens: row.input_tokens,
          outputTokens: row.output_tokens,
          cacheReadTokens: row.cache_read_tokens,
          cacheCreationTokens: row.cache_write_tokens,
          knownCostMicroUsd: row.known_cost_micro_usd,
          events: row.events,
          unpricedEvents: row.unpriced_events,
          costAuthorities: (row.authorities ?? '').split(',').filter((value) => value !== '')
            .map((value) => costAuthoritySchema.parse(value)),
           ...(row.bases === null ? {} : {
             costBases: row.bases.split(',').map((value) => SessionCostBasisSchema.parse(value)),
           }),
        };
      }),
    };
  }

  /** Read eligible rows before aggregation so tiered rates see the original token buckets. */
  async getAnalyticsValuationRows(workspaceKey: string, fromMs: number, untilMs: number) {
    return this.readAnalyticsValuationRows(workspaceKey, fromMs, untilMs);
  }

  async getOtherWorktreeValuationRows(workspaceKey: string, repositoryId: string, fromMs: number, untilMs: number) {
    return this.readAnalyticsValuationRows(workspaceKey, fromMs, untilMs, text.parse(repositoryId));
  }

  private async readAnalyticsValuationRows(workspaceKey: string, fromMs: number, untilMs: number, repositoryId?: string) {
    const scope = 'COALESCE(s.ledger_workspace_key, t.workspace_key)';
    const scopeSql = repositoryId === undefined
      ? `${scope} = ?`
      : `${scope} IS NOT ? AND t.repository_id = ?`;
    const scopeArgs = [workspaceKeyInput.parse(workspaceKey), ...(repositoryId === undefined ? [] : [repositoryId])];
    const db = await this.store.ready();
    const provider = canonicalProviderSql('t');
    const needsPrice = `(t.known_cost_micro_usd IS NULL AND t.cost_authority = 'unpriced'
      AND t.input_tokens IS NOT NULL AND t.output_tokens IS NOT NULL
      AND t.cache_read_tokens IS NOT NULL AND t.cache_write_tokens IS NOT NULL)`;
    const unattributedCodex = `(${provider} = 'openai-codex' AND t.model_id = '${UNATTRIBUTED_MODEL_ID}')`;
    const rows: unknown[] = db.prepare(`
      SELECT t.rowid AS rowId, t.revision, t.occurred_at_ms AS timestampMs,
        ${provider} AS providerId, t.model_id AS modelId,
        COALESCE(t.native_thread_id, CASE WHEN t.producer = 'codex-checkpoint' THEN t.run_id ELSE t.session_id END) AS nativeSessionId,
        ${analyticsInputSql} AS inputTokens, t.output_tokens AS outputTokens,
        t.cache_read_tokens AS cacheReadTokens, t.cache_write_tokens AS cacheWriteTokens, ${needsPrice} AS needsPrice
      FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
      WHERE ${billableAnalyticsUsageSql('t')} AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?
        AND ${scopeSql}
        AND (${unattributedCodex} OR (${needsPrice} AND t.model_id NOT IN ('${UNATTRIBUTED_MODEL_ID}', '${SESSION_RESIDUAL_MODEL_ID}')))
      ORDER BY t.occurred_at_ms DESC, t.rowid DESC LIMIT ?
    `).all(safeInteger.parse(fromMs), safeInteger.parse(untilMs), ...scopeArgs,
      ANALYTICS_VALUATION_LIMIT + 1);
    return rows.map((row) => valuationRowSchema.parse(row));
  }

  /** Match the disk usage record to the serialized ACP turn that covered it.
   * Disk completion and ledger completion must both be in the summary window. */
  async hasWorkspaceKimiTurn(
    workspaceKey: string, sessionId: string, timestampMs: number, fromMs: number, untilMs: number,
    usageRecordedAtMs?: number,
  ): Promise<boolean> {
    const from = safeInteger.parse(fromMs);
    const until = safeInteger.parse(untilMs);
    const timestamp = safeInteger.parse(timestampMs);
    if (from >= until || timestamp < from || timestamp >= until) return false;
    const coveredAt = safeInteger.parse(usageRecordedAtMs ?? timestamp);
    const db = await this.store.ready();
    const nativeId = text.parse(sessionId);
    return db.prepare(`SELECT 1 FROM session_usage_turns t
      LEFT JOIN sessions s ON s.session_id = t.session_id
      WHERE ${billableAnalyticsUsageSql('t')} AND ${canonicalProviderSql('t')} = 'kimi-cli'
        AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ?
        AND COALESCE(t.native_thread_id,
          CASE WHEN t.producer = 'provider-session' AND json_valid(s.detail_json)
            THEN json_extract(s.detail_json, '$.providerSessionThread.nativeSessionId') END,
          t.session_id) = ?
        AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?
        AND COALESCE(t.coverage_start_ms, t.occurred_at_ms) <= ?
        AND COALESCE(t.coverage_end_ms, t.occurred_at_ms) >= ?
        AND (t.input_tokens IS NOT NULL OR t.output_tokens IS NOT NULL
          OR t.cache_read_tokens IS NOT NULL OR t.cache_write_tokens IS NOT NULL)
      LIMIT 1`).get(workspaceKeyInput.parse(workspaceKey), nativeId, from, until, coveredAt, coveredAt) !== undefined;
  }

  /**
   * Match a disk prompt completion to a ledger turn covering that instant.
   * A stored price wins over an unpriced row when several cover it; the
   * caller can still value an unpriced row through an analytics override
   * keyed by `rowId` and `revision`.
   */
  async findWorkspaceGrokTurn(
    workspaceKey: string, sessionId: string, timestampMs: number, fromMs: number, untilMs: number,
  ): Promise<WorkspaceGrokTurnMatch | undefined> {
    const from = safeInteger.parse(fromMs);
    const until = safeInteger.parse(untilMs);
    const timestamp = z.number().parse(timestampMs);
    if (from >= until || timestamp < from || timestamp >= until) return undefined;
    const db = await this.store.ready();
    const nativeId = text.parse(sessionId);
    const row: unknown = db.prepare(`SELECT t.rowid AS rowId, t.revision AS revision,
        t.occurred_at_ms AS occurredAtMs, t.known_cost_micro_usd IS NOT NULL AS priced,
        t.input_tokens AS inputTokens, t.output_tokens AS outputTokens,
        t.cache_read_tokens AS cacheReadTokens, t.cache_write_tokens AS cacheWriteTokens
      FROM session_usage_turns t
      LEFT JOIN sessions s ON s.session_id = t.session_id
      WHERE ${canonicalProviderSql('t')} = 'grok' AND ${billableAnalyticsUsageSql('t')}
        AND (t.native_thread_id = ? OR t.session_id = ?)
        AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ?
        AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?
        AND COALESCE(t.coverage_start_ms, t.occurred_at_ms) <= ?
        AND COALESCE(t.coverage_end_ms, t.occurred_at_ms) >= ?
        AND (t.input_tokens IS NOT NULL OR t.output_tokens IS NOT NULL
          OR t.cache_read_tokens IS NOT NULL OR t.cache_write_tokens IS NOT NULL)
      ORDER BY priced DESC, t.rowid
      LIMIT 1`).get(nativeId, nativeId, workspaceKeyInput.parse(workspaceKey), from, until, timestamp, timestamp);
    if (row === undefined) return undefined;
    const match = z.object({ rowId: safeInteger, revision: safeInteger, occurredAtMs: safeInteger,
      priced: z.union([z.literal(0), z.literal(1)]),
      inputTokens: safeInteger.nullable(), outputTokens: safeInteger.nullable(),
      cacheReadTokens: safeInteger.nullable(), cacheWriteTokens: safeInteger.nullable() }).parse(row);
    return { ...match, priced: match.priced === 1 };
  }

  /**
   * Stored Grok replay cost for each unpriced live Grok turn of a workspace:
   * the replay rows the live turn owns by the native-id rule, inside its
   * coverage window, whatever their `billable` flag. A live turn whose replay
   * rows would cross `ANALYTICS_VALUATION_LIMIT` is left out rather than
   * returned with a partial set.
   */
  async getGrokReplayCostEvidence(workspaceKey: string, fromMs: number, untilMs: number): Promise<GrokReplayCostEvidence[]> {
    const from = safeInteger.parse(fromMs);
    const until = safeInteger.parse(untilMs);
    if (until <= from) throw new Error('Usage range must be increasing');
    const db = await this.store.ready();
    const rows: unknown[] = db.prepare(`SELECT t.rowid AS liveRowId, t.revision AS liveRevision,
        t.occurred_at_ms AS liveOccurredAtMs, t.input_tokens AS liveInputTokens,
        t.output_tokens AS liveOutputTokens, t.cache_read_tokens AS liveCacheReadTokens,
        t.cache_write_tokens AS liveCacheWriteTokens,
        r.rowid AS rowId, r.occurred_at_ms AS occurredAtMs, r.input_tokens AS inputTokens,
        r.output_tokens AS outputTokens, r.cache_read_tokens AS cacheReadTokens,
        r.cache_write_tokens AS cacheWriteTokens, r.known_cost_micro_usd AS knownCostMicroUsd,
        r.cost_authority AS costAuthority
      FROM session_usage_turns t
      LEFT JOIN sessions s ON s.session_id = t.session_id
      JOIN session_usage_turns r ON r.source = 'replay' AND ${canonicalProviderSql('r')} = 'grok'
        AND ${nativeIdOwnsReplaySql('t', 'r')} AND ${insideLiveCoverageSql('t', 'r')}
      WHERE t.source = 'live' AND ${canonicalProviderSql('t')} = 'grok' AND ${billableAnalyticsUsageSql('t')}
        AND t.known_cost_micro_usd IS NULL AND t.cost_authority = 'unpriced'
        AND (t.input_tokens IS NOT NULL OR t.output_tokens IS NOT NULL
          OR t.cache_read_tokens IS NOT NULL OR t.cache_write_tokens IS NOT NULL)
        AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ?
        AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?
      ORDER BY t.rowid, r.rowid
      LIMIT ?`).all(workspaceKeyInput.parse(workspaceKey), from, until, ANALYTICS_VALUATION_LIMIT + 1);
    const pairs = rows.map((row) => grokEvidenceRowSchema.parse(row));
    if (pairs.length > ANALYTICS_VALUATION_LIMIT) {
      const cut = pairs.at(-1)?.liveRowId;
      while (pairs.length > 0 && pairs.at(-1)?.liveRowId === cut) pairs.pop();
    }
    const evidence = new Map<number, { liveTurn: WorkspaceGrokTurnMatch; replays: GrokReplayCostRow[] }>();
    for (const { liveRowId, liveRevision, liveOccurredAtMs, liveInputTokens, liveOutputTokens,
      liveCacheReadTokens, liveCacheWriteTokens, ...replay } of pairs) {
      const entry = evidence.get(liveRowId) ?? { liveTurn: { rowId: liveRowId, revision: liveRevision,
        occurredAtMs: liveOccurredAtMs, priced: false, inputTokens: liveInputTokens, outputTokens: liveOutputTokens,
        cacheReadTokens: liveCacheReadTokens, cacheWriteTokens: liveCacheWriteTokens }, replays: [] };
      entry.replays.push(replay);
      evidence.set(liveRowId, entry);
    }
    return [...evidence.values()];
  }

  /** Every import collector's stored progress, ordered by collector id. */
  async getUsageImportStatuses(): Promise<UsageImportStatus[]> {
    const db = await this.store.ready();
    const rows: unknown[] = db.prepare(`SELECT source_id AS sourceId, state, window_start_ms AS windowStartMs,
      first_pass_started_at_ms AS firstPassStartedAtMs, caught_up_at_ms AS caughtUpAtMs,
      last_pass_at_ms AS lastPassAtMs, last_error AS lastError,
      malformed_records AS malformedRecords, skipped_records AS skippedRecords,
      updated_at_ms AS updatedAtMs FROM usage_import_status ORDER BY source_id`).all();
    return rows.map((row) => importStatusRowSchema.parse(row));
  }

  /** Match Codex's native thread identity, which differs from the Ptah session id. */
  async hasWorkspaceCodexRun(workspaceKey: string, nativeThreadId: string, fromMs: number, untilMs: number): Promise<boolean> {
    const from = safeInteger.parse(fromMs);
    const until = safeInteger.parse(untilMs);
    if (until <= from) throw new Error('Usage range must be increasing');
    const db = await this.store.ready();
    const row: unknown = db.prepare(`SELECT 1 AS present FROM session_usage_turns t
      LEFT JOIN sessions s ON s.session_id = t.session_id
      WHERE t.producer = 'codex-checkpoint' AND COALESCE(t.native_thread_id, t.run_id) = ?
        AND ${billableAnalyticsUsageSql('t')}
        AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ?
        AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?
      UNION ALL
      SELECT 1 AS present FROM session_usage_turns t
      LEFT JOIN sessions s ON s.session_id = t.session_id
      WHERE t.producer = 'cli-lane' AND COALESCE(t.native_thread_id, t.session_id) = ?
        AND ${billableAnalyticsUsageSql('t')}
        AND ${canonicalProviderSql('t')} = 'openai-codex'
        AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ?
        AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ? LIMIT 1`)
      .get(text.parse(nativeThreadId), workspaceKeyInput.parse(workspaceKey), from, until,
        text.parse(nativeThreadId), workspaceKeyInput.parse(workspaceKey), from, until);
    return row !== undefined;
  }

  async getSessionModelUsage(
    sessionId: string,
    workspaceKey: string,
    fromMs: number,
    untilMs: number,
  ): Promise<SessionModelUsageRow[]> {
    const id = text.parse(sessionId);
    const from = safeInteger.parse(fromMs);
    const until = safeInteger.parse(untilMs);
    if (until < from) throw new Error('Usage range must be increasing');
    const db = await this.store.ready();
    const rows: unknown[] = db.prepare(`SELECT model_id,
      COALESCE(SUM(input_tokens),0) AS input_tokens, COALESCE(SUM(output_tokens),0) AS output_tokens,
      COALESCE(SUM(cache_read_tokens),0) AS cache_read_tokens,
      COALESCE(SUM(cache_write_tokens),0) AS cache_write_tokens,
      SUM(known_cost_micro_usd) AS known_cost_micro_usd,
      MAX(known_cost_micro_usd IS NULL) AS has_unpriced
      FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
      WHERE ${billableAnalyticsUsageSql('t')} AND t.session_id = ? AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ? AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?
      GROUP BY t.model_id ORDER BY t.model_id`).all(id, workspaceKeyInput.parse(workspaceKey), from, until);
    return rows.map((row) => sessionModelRowSchema.parse(row));
  }

  async getSessionUsageEventCount(sessionId: string, workspaceKey: string, fromMs: number, untilMs: number): Promise<number> {
    const id = text.parse(sessionId);
    const from = safeInteger.parse(fromMs);
    const until = safeInteger.parse(untilMs);
    if (until < from) throw new Error('Usage range must be increasing');
    const db = await this.store.ready();
    const row: unknown = db.prepare(`SELECT COUNT(DISTINCT producer || ':' || event_key) AS event_count
      FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
      WHERE ${billableAnalyticsUsageSql('t')} AND t.session_id = ? AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ? AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?`).get(id, workspaceKeyInput.parse(workspaceKey), from, until);
    return z.object({ event_count: safeInteger }).parse(row).event_count;
  }

  async getWorkspaceUsageGroups(
    workspaceKey: string,
    fromMs: number,
    untilMs: number,
    overrides: readonly AnalyticsUsageOverride[] = [],
  ): Promise<SessionUsageGroup[]> {
    const scope = workspaceKeyInput.parse(workspaceKey);
    const from = safeInteger.parse(fromMs);
    const until = safeInteger.parse(untilMs);
    if (until <= from) throw new Error('Usage range must be increasing');
    const db = await this.store.ready();
    const rows: unknown[] = db
      .prepare(
        `WITH ${overridesSql}
       SELECT strftime('%Y-%m-%d', t.occurred_at_ms / 1000, 'unixepoch') AS day,
       ${canonicalProviderSql('t')} AS provider_id, ${analyticsModelSql} AS model_id, t.source,
       ${analyticsAuthoritySql} AS cost_authority,
        CASE WHEN t.known_cost_micro_usd IS NOT NULL
          THEN COALESCE(t.cost_basis, 'unknown')
          WHEN t.cost_authority = 'unpriced' AND o.cost_micro_usd IS NOT NULL
            THEN COALESCE(o.cost_basis, 'estimated') ELSE 'unknown' END AS cost_basis,
       COALESCE(SUM(${analyticsInputSql}),0) AS input_tokens, COALESCE(SUM(t.output_tokens),0) AS output_tokens,
      COALESCE(SUM(t.cache_read_tokens),0) AS cache_read_tokens,
      COALESCE(SUM(t.cache_write_tokens),0) AS cache_write_tokens,
       SUM(${analyticsCostSql}) AS known_cost_micro_usd,
       MAX(${analyticsCostSql} IS NULL OR (${analyticsAuthoritySql} <> 'provider-reported' AND (t.input_tokens IS NULL OR t.output_tokens IS NULL OR t.cache_read_tokens IS NULL OR t.cache_write_tokens IS NULL))) AS has_unpriced,
      COUNT(DISTINCT t.session_id) AS session_count
      FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
       ${joinOverridesSql}
      WHERE ${billableAnalyticsUsageSql('t')} AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ? AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?
       GROUP BY 1, 2, 3, 4, 5, 6
       ORDER BY 1, 2, 3, 4, 5, 6
      LIMIT 100001`,
      )
      .all(JSON.stringify(overrides), scope, from, until);
    return rows.map((row) => groupedRowSchema.parse(row));
  }

  /** Separate totals avoid duplicating tokens across phase and executor views. */
  async getUsageDimensionTotals(sessionId: string): Promise<{
    byPhaseKind: UsageDimensionTotal[];
    byExecutorType: UsageDimensionTotal[];
  }> {
    const db = await this.store.ready();
    const scope = text.parse(sessionId);
    const totals = (column: 'phase_kind' | 'executor_type'): UsageDimensionTotal[] => {
      const rows: unknown[] = db.prepare(`SELECT COALESCE(${column}, 'unknown') AS dimension,
        SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,
        SUM(cache_read_tokens) AS cache_read_tokens, SUM(cache_write_tokens) AS cache_write_tokens,
        SUM(known_cost_micro_usd) AS known_cost_micro_usd,
        MAX(known_cost_micro_usd IS NULL) AS has_unpriced
        FROM session_usage_turns WHERE session_id = ? GROUP BY ${column} ORDER BY dimension`).all(scope);
      return rows.map((row) => dimensionTotalSchema.parse(row));
    };
    return { byPhaseKind: totals('phase_kind'), byExecutorType: totals('executor_type') };
  }

  /**
   * The live capture window of a workspace. Live capture alone cannot prove
   * complete historical coverage, and replay rows never widen it: a workspace
   * with replay usage only has no live window and reads as `null`.
   */
  async getWorkspaceCoverage(workspaceKey: string): Promise<SessionUsageCoverage | null> {
    const db = await this.store.ready();
    const row: unknown = db.prepare(`SELECT live_first_captured_at_ms AS first_captured_at_ms,
      live_last_captured_at_ms AS last_captured_at_ms
      FROM session_usage_coverage WHERE workspace_key = ?
        AND live_first_captured_at_ms IS NOT NULL AND live_last_captured_at_ms IS NOT NULL`)
      .get(workspaceKeyInput.parse(workspaceKey));
    return row === undefined ? null : coverageRowSchema.parse(row);
  }

  async getWorkspaceTopSessions(
    workspaceKey: string,
    fromMs: number,
    untilMs: number,
    overrides: readonly AnalyticsUsageOverride[] = [],
  ): Promise<TopUsageSession[]> {
    const scope = workspaceKeyInput.parse(workspaceKey);
    const from = safeInteger.parse(fromMs);
    const until = safeInteger.parse(untilMs);
    if (until <= from) throw new Error('Usage range must be increasing');
    const db = await this.store.ready();
    const rows: unknown[] = db
      .prepare(
        `WITH ${overridesSql}, eligible AS (
           SELECT t.session_id, t.occurred_at_ms, t.producer, t.event_key, ${analyticsAuthoritySql} AS cost_authority,
             ${analyticsInputSql} AS input_tokens, t.output_tokens, t.cache_read_tokens, t.cache_write_tokens,
             ${canonicalProviderSql('t')} AS provider_id, ${analyticsModelSql} AS model_id,
             ${analyticsCostSql} AS known_cost_micro_usd, COALESCE(s.name, t.session_id) AS name
           FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
           ${joinOverridesSql}
          WHERE ${billableAnalyticsUsageSql('t')} AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ? AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?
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
            ROW_NUMBER() OVER (PARTITION BY session_id
              ORDER BY known_cost DESC, tokens DESC, model_id) AS rank
          FROM model_totals
          WHERE model_id NOT IN (${sqlLiteral(SESSION_RESIDUAL_MODEL_ID)}, ${sqlLiteral(UNATTRIBUTED_MODEL_ID)})
        )
        SELECT totals.*, COALESCE(ranked_models.provider_id, ${sqlLiteral(UNKNOWN_USAGE_PROVIDER_ID)}) AS provider_id,
           COALESCE(ranked_models.model_id, 'unknown') AS model_id
        FROM totals LEFT JOIN ranked_models ON ranked_models.session_id = totals.session_id
          AND ranked_models.rank = 1
        ORDER BY totals.has_unpriced, totals.known_cost_micro_usd DESC,
          totals.input_tokens + totals.output_tokens + totals.cache_read_tokens + totals.cache_write_tokens DESC,
          totals.session_id
        LIMIT 5`,
      )
      .all(JSON.stringify(overrides), scope, from, until);
    return rows.map((row) => topSessionSchema.parse(row));
  }

  async getWorkspaceSessionCount(
    workspaceKey: string,
    fromMs: number,
    untilMs: number,
  ): Promise<number> {
    const scope = workspaceKeyInput.parse(workspaceKey);
    const from = safeInteger.parse(fromMs);
    const until = safeInteger.parse(untilMs);
    if (until <= from) throw new Error('Usage range must be increasing');
    const db = await this.store.ready();
    const row: unknown = db.prepare(`SELECT COUNT(DISTINCT t.session_id) AS session_count
      FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
      WHERE ${billableAnalyticsUsageSql('t')} AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ? AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?`).get(scope, from, until);
    return z.object({ session_count: safeInteger }).parse(row).session_count;
  }

  async getWorkspaceMessageCount(
    workspaceKey: string,
    fromMs: number,
    untilMs: number,
  ): Promise<number> {
    const scope = workspaceKeyInput.parse(workspaceKey);
    const from = safeInteger.parse(fromMs);
    const until = safeInteger.parse(untilMs);
    if (until <= from) throw new Error('Usage range must be increasing');
    const db = await this.store.ready();
    const row: unknown = db.prepare(`SELECT COUNT(DISTINCT t.session_id || ':' || t.producer || ':' || t.event_key) AS message_count
      FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
      WHERE ${billableAnalyticsUsageSql('t')} AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ? AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?`).get(scope, from, until);
    return z.object({ message_count: safeInteger }).parse(row).message_count;
  }
}
