import { z } from 'zod';
import { SESSION_RESIDUAL_MODEL_ID, SessionCostBasisSchema, UNATTRIBUTED_MODEL_ID, UNKNOWN_USAGE_PROVIDER_ID } from '@ptah-extension/shared';
import {
  ANALYTICS_VALUATION_LIMIT, analyticsAuthoritySql, analyticsCostSql, analyticsInputSql, analyticsModelSql,
  billableAnalyticsUsageSql, canonicalProviderSql, joinOverridesSql, overridesSql, replayExclusionArg, replayExclusionSql,
  safeInteger, sqlLiteral, text, turnAccountRefSql, workspaceKeyInput,
  type AnalyticsUsageOverride, type UsageReadFilter, type UsageStore,
} from './usage-analytics-sql';

/**
 * Workspace analytics reads: valuation rows, daily groups, top sessions and
 * counts. Each takes an optional `UsageReadFilter` for live-mode providers.
 */

const valuationRowSchema = z.object({
  rowId: safeInteger,
  revision: safeInteger,
  timestampMs: safeInteger,
  providerId: z.string(),
  modelId: z.string(),
  accountRef: z.string(),
  nativeSessionId: z.string().nullable(),
  inputTokens: safeInteger.nullable(),
  outputTokens: safeInteger.nullable(),
  cacheReadTokens: safeInteger.nullable(),
  cacheWriteTokens: safeInteger.nullable(),
  needsPrice: z.number().int().min(0).max(1),
  costBasis: SessionCostBasisSchema.nullable(),
  inputRateMicroUsdPerMtok: safeInteger.nullable(),
  outputRateMicroUsdPerMtok: safeInteger.nullable(),
  cacheReadRateMicroUsdPerMtok: safeInteger.nullable(),
  cacheCreationRateMicroUsdPerMtok: safeInteger.nullable(),
  pricingSource: z.string().nullable(),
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
/** Read eligible rows before aggregation so tiered rates see the original token buckets. */
export async function getAnalyticsValuationRows(
  store: UsageStore, workspaceKey: string, fromMs: number, untilMs: number, filter: UsageReadFilter = {},
) {
  return readAnalyticsValuationRows(store, workspaceKey, fromMs, untilMs, undefined, filter);
}
export async function getOtherWorktreeValuationRows(
  store: UsageStore, workspaceKey: string, repositoryId: string, fromMs: number, untilMs: number,
) {
  return readAnalyticsValuationRows(store, workspaceKey, fromMs, untilMs, text.parse(repositoryId));
}
async function readAnalyticsValuationRows(
  store: UsageStore, workspaceKey: string, fromMs: number, untilMs: number, repositoryId?: string,
  filter: UsageReadFilter = {},
) {
  const excluded = replayExclusionArg(filter);
  const scope = 'COALESCE(s.ledger_workspace_key, t.workspace_key)';
  const scopeSql = repositoryId === undefined
    ? `${scope} = ?`
    : `${scope} IS NOT ? AND t.repository_id = ?`;
  const scopeArgs = [workspaceKeyInput.parse(workspaceKey), ...(repositoryId === undefined ? [] : [repositoryId])];
  const db = await store.ready();
  const provider = canonicalProviderSql('t');
  const needsPrice = `(t.known_cost_micro_usd IS NULL AND t.cost_authority = 'unpriced'
    AND t.input_tokens IS NOT NULL AND t.output_tokens IS NOT NULL
    AND t.cache_read_tokens IS NOT NULL AND t.cache_write_tokens IS NOT NULL)`;
  const unattributedCodex = `(${provider} = 'openai-codex' AND t.model_id = '${UNATTRIBUTED_MODEL_ID}')`;
  const rows: unknown[] = db.prepare(`
    SELECT t.rowid AS rowId, t.revision, t.occurred_at_ms AS timestampMs,
      ${provider} AS providerId, t.model_id AS modelId, ${turnAccountRefSql('t')} AS accountRef,
      COALESCE(t.native_thread_id, CASE WHEN t.producer = 'codex-checkpoint' THEN t.run_id ELSE t.session_id END) AS nativeSessionId,
      ${analyticsInputSql} AS inputTokens, t.output_tokens AS outputTokens,
      t.cache_read_tokens AS cacheReadTokens, t.cache_write_tokens AS cacheWriteTokens, ${needsPrice} AS needsPrice,
      t.cost_basis AS costBasis,
      t.input_rate_micro_usd_per_mtok AS inputRateMicroUsdPerMtok,
      t.output_rate_micro_usd_per_mtok AS outputRateMicroUsdPerMtok,
      t.cache_read_rate_micro_usd_per_mtok AS cacheReadRateMicroUsdPerMtok,
      t.cache_creation_rate_micro_usd_per_mtok AS cacheCreationRateMicroUsdPerMtok,
      t.pricing_source AS pricingSource
    FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
    WHERE ${billableAnalyticsUsageSql('t')} AND ${replayExclusionSql('t')} AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?
      AND ${scopeSql}
      AND (${unattributedCodex} OR (${needsPrice} AND t.model_id NOT IN ('${UNATTRIBUTED_MODEL_ID}', '${SESSION_RESIDUAL_MODEL_ID}')))
    ORDER BY t.occurred_at_ms DESC, t.rowid DESC LIMIT ?
  `).all(excluded, safeInteger.parse(fromMs), safeInteger.parse(untilMs), ...scopeArgs,
    ANALYTICS_VALUATION_LIMIT + 1);
  return rows.map((row) => valuationRowSchema.parse(row));
}
export async function getWorkspaceUsageGroups(
  store: UsageStore,
  workspaceKey: string,
  fromMs: number,
  untilMs: number,
  overrides: readonly AnalyticsUsageOverride[] = [],
  filter: UsageReadFilter = {},
): Promise<SessionUsageGroup[]> {
  // Validate before the connection opens, as before; the body parses again on its own.
  replayExclusionArg(filter);
  workspaceKeyInput.parse(workspaceKey);
  if (safeInteger.parse(untilMs) <= safeInteger.parse(fromMs)) throw new Error('Usage range must be increasing');
  const db = await store.ready();
  return readWorkspaceUsageGroups(db, workspaceKey, fromMs, untilMs, overrides, filter);
}

/**
 * Synchronous body of `getWorkspaceUsageGroups`, for a caller that already
 * holds the connection (a read transaction that must not await).
 */
export function readWorkspaceUsageGroups(
  db: Awaited<ReturnType<UsageStore['ready']>>,
  workspaceKey: string,
  fromMs: number,
  untilMs: number,
  overrides: readonly AnalyticsUsageOverride[] = [],
  filter: UsageReadFilter = {},
): SessionUsageGroup[] {
  const excluded = replayExclusionArg(filter);
  const scope = workspaceKeyInput.parse(workspaceKey);
  const from = safeInteger.parse(fromMs);
  const until = safeInteger.parse(untilMs);
  if (until <= from) throw new Error('Usage range must be increasing');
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
    WHERE ${billableAnalyticsUsageSql('t')} AND ${replayExclusionSql('t')} AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ? AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?
     GROUP BY 1, 2, 3, 4, 5, 6
     ORDER BY 1, 2, 3, 4, 5, 6
    LIMIT 100001`,
    )
    .all(JSON.stringify(overrides), excluded, scope, from, until);
  return rows.map((row) => groupedRowSchema.parse(row));
}
export async function getWorkspaceTopSessions(
  store: UsageStore,
  workspaceKey: string,
  fromMs: number,
  untilMs: number,
  overrides: readonly AnalyticsUsageOverride[] = [],
  filter: UsageReadFilter = {},
): Promise<TopUsageSession[]> {
  const excluded = replayExclusionArg(filter);
  const scope = workspaceKeyInput.parse(workspaceKey);
  const from = safeInteger.parse(fromMs);
  const until = safeInteger.parse(untilMs);
  if (until <= from) throw new Error('Usage range must be increasing');
  const db = await store.ready();
  const rows: unknown[] = db
    .prepare(
      `WITH ${overridesSql}, eligible AS (
         SELECT t.session_id, t.occurred_at_ms, t.producer, t.event_key, ${analyticsAuthoritySql} AS cost_authority,
           ${analyticsInputSql} AS input_tokens, t.output_tokens, t.cache_read_tokens, t.cache_write_tokens,
           ${canonicalProviderSql('t')} AS provider_id, ${analyticsModelSql} AS model_id,
           ${analyticsCostSql} AS known_cost_micro_usd, COALESCE(s.name, t.session_id) AS name
         FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
         ${joinOverridesSql}
        WHERE ${billableAnalyticsUsageSql('t')} AND ${replayExclusionSql('t')} AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ? AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?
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
    .all(JSON.stringify(overrides), excluded, scope, from, until);
  return rows.map((row) => topSessionSchema.parse(row));
}
export async function getWorkspaceSessionCount(
  store: UsageStore,
  workspaceKey: string,
  fromMs: number,
  untilMs: number,
  filter: UsageReadFilter = {},
): Promise<number> {
  const excluded = replayExclusionArg(filter);
  const scope = workspaceKeyInput.parse(workspaceKey);
  const from = safeInteger.parse(fromMs);
  const until = safeInteger.parse(untilMs);
  if (until <= from) throw new Error('Usage range must be increasing');
  const db = await store.ready();
  const row: unknown = db.prepare(`SELECT COUNT(DISTINCT t.session_id) AS session_count
    FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
    WHERE ${billableAnalyticsUsageSql('t')} AND ${replayExclusionSql('t')} AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ? AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?`).get(excluded, scope, from, until);
  return z.object({ session_count: safeInteger }).parse(row).session_count;
}
export async function getWorkspaceMessageCount(
  store: UsageStore,
  workspaceKey: string,
  fromMs: number,
  untilMs: number,
  filter: UsageReadFilter = {},
): Promise<number> {
  const excluded = replayExclusionArg(filter);
  const scope = workspaceKeyInput.parse(workspaceKey);
  const from = safeInteger.parse(fromMs);
  const until = safeInteger.parse(untilMs);
  if (until <= from) throw new Error('Usage range must be increasing');
  const db = await store.ready();
  const row: unknown = db.prepare(`SELECT COUNT(DISTINCT t.session_id || ':' || t.producer || ':' || t.event_key) AS message_count
    FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
    WHERE ${billableAnalyticsUsageSql('t')} AND ${replayExclusionSql('t')} AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ? AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?`).get(excluded, scope, from, until);
  return z.object({ message_count: safeInteger }).parse(row).message_count;
}
