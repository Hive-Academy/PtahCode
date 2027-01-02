import { setImmediate as yieldImmediate } from 'node:timers/promises';
import { z } from 'zod';
import {
  SESSION_RESIDUAL_MODEL_ID,
  SessionCostBasisSchema,
  UNATTRIBUTED_MODEL_ID,
  UNKNOWN_USAGE_PROVIDER_ID,
} from '@ptah-extension/shared';
import {
  ANALYTICS_VALUATION_LIMIT,
  analyticsAuthoritySql,
  analyticsCostSql,
  analyticsInputSql,
  analyticsModelSql,
  canonicalProviderSql,
  compareBinary,
  joinOverridesSql,
  nonOverlappingReplaySql,
  overridesSql,
  replayExclusionArg,
  replayExclusionSql,
  safeInteger,
  sqlLiteral,
  text,
  timeChunks,
  turnAccountRefSql,
  workspaceKeyInput,
  workspaceTurnsArgs,
  workspaceTurnsCteSql,
  type AnalyticsUsageOverride,
  type UsageReadFilter,
  type UsageStore,
} from './usage-analytics-sql';

/**
 * Workspace analytics reads: valuation rows, daily groups, top sessions and
 * counts. Each takes an optional `UsageReadFilter` for live-mode providers.
 * Long windows are read in UTC-day-aligned slices with `setImmediate` yields
 * so no single synchronous SQLite call blocks the Electron main event loop.
 */

const valuationRowSchema = z.object({
  rowId: safeInteger,
  revision: safeInteger,
  timestampMs: safeInteger,
  providerId: z.string(),
  modelId: z.string(),
  accountRef: z.string(),
  nativeSessionId: z.string().nullable(),
  producer: z.string().nullish(),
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

const chunkSessionTotalSchema = z.object({
  session_id: z.string(),
  title: z.string(),
  last_active_ms: safeInteger,
  known_cost_micro_usd: safeInteger.nullable(),
  has_unpriced: z.number().int().min(0).max(1),
  input_tokens: safeInteger,
  output_tokens: safeInteger,
  cache_read_tokens: safeInteger,
  cache_write_tokens: safeInteger,
});

const chunkSessionModelSchema = z.object({
  session_id: z.string(),
  provider_id: z.string(),
  model_id: z.string(),
  known_cost: safeInteger,
  tokens: safeInteger,
});

const chunkSessionMessageKeySchema = z.object({
  session_id: z.string(),
  message_key: z.string(),
});

const GROUP_ROW_LIMIT = 100_001;

/** Read eligible rows before aggregation so tiered rates see the original token buckets. */
export async function getAnalyticsValuationRows(
  store: UsageStore,
  workspaceKey: string,
  fromMs: number,
  untilMs: number,
  filter: UsageReadFilter = {},
) {
  return readAnalyticsValuationRows(
    store,
    workspaceKey,
    fromMs,
    untilMs,
    undefined,
    filter,
  );
}

export async function getOtherWorktreeValuationRows(
  store: UsageStore,
  workspaceKey: string,
  repositoryId: string,
  fromMs: number,
  untilMs: number,
) {
  return readAnalyticsValuationRows(
    store,
    workspaceKey,
    fromMs,
    untilMs,
    text.parse(repositoryId),
  );
}

async function readAnalyticsValuationRows(
  store: UsageStore,
  workspaceKey: string,
  fromMs: number,
  untilMs: number,
  repositoryId?: string,
  filter: UsageReadFilter = {},
) {
  const excluded = replayExclusionArg(filter);
  const scope = workspaceKeyInput.parse(workspaceKey);
  const from = safeInteger.parse(fromMs);
  const until = safeInteger.parse(untilMs);
  const db = await store.ready();
  const provider = canonicalProviderSql('t');
  const needsPrice = `(t.known_cost_micro_usd IS NULL AND t.cost_authority = 'unpriced'
    AND t.input_tokens IS NOT NULL AND t.output_tokens IS NOT NULL
    AND t.cache_read_tokens IS NOT NULL AND t.cache_write_tokens IS NOT NULL)`;
  // The rollout collector stores a cache-write count, so its row without a model is final: nothing
  // can attribute or price it, and it must not use up the row limit. `hasWithdrawnModel` in
  // usage-analytics is the same rule.
  const unattributedCodex = `(${provider} = 'openai-codex' AND t.model_id = '${UNATTRIBUTED_MODEL_ID}'
    AND (t.producer <> 'transcript-replay' OR t.cache_write_tokens IS NULL))`;
  const valuationPredicate = `(${unattributedCodex} OR (${needsPrice} AND t.model_id NOT IN ('${UNATTRIBUTED_MODEL_ID}', '${SESSION_RESIDUAL_MODEL_ID}')))`;
  const selectColumns = `SELECT t.rowid AS rowId, t.revision, t.occurred_at_ms AS timestampMs,
      ${provider} AS providerId, t.model_id AS modelId, ${turnAccountRefSql('t')} AS accountRef,
      COALESCE(t.native_thread_id, CASE WHEN t.producer = 'codex-checkpoint' THEN t.run_id ELSE t.session_id END) AS nativeSessionId,
      t.producer AS producer, ${analyticsInputSql} AS inputTokens, t.output_tokens AS outputTokens,
      t.cache_read_tokens AS cacheReadTokens, t.cache_write_tokens AS cacheWriteTokens, ${needsPrice} AS needsPrice,
      t.cost_basis AS costBasis,
      t.input_rate_micro_usd_per_mtok AS inputRateMicroUsdPerMtok,
      t.output_rate_micro_usd_per_mtok AS outputRateMicroUsdPerMtok,
      t.cache_read_rate_micro_usd_per_mtok AS cacheReadRateMicroUsdPerMtok,
      t.cache_creation_rate_micro_usd_per_mtok AS cacheCreationRateMicroUsdPerMtok,
      t.pricing_source AS pricingSource`;

  const limit = ANALYTICS_VALUATION_LIMIT + 1;
  // Walk slices newest-first so we preserve `ORDER BY occurred_at_ms DESC, rowid DESC LIMIT 20001`.
  const chunks =
    until > from
      ? timeChunks(from, until).reverse()
      : [[from, until] as [number, number]];
  const collected: Array<z.infer<typeof valuationRowSchema>> = [];

  for (let i = 0; i < chunks.length && collected.length < limit; i++) {
    const [chunkFrom, chunkUntil] = chunks[i];
    const remaining = limit - collected.length;
    let rows: unknown[];
    if (repositoryId === undefined) {
      rows = db
        .prepare(
          `WITH ${workspaceTurnsCteSql(false)},
        candidates AS MATERIALIZED (
          SELECT t.rowid AS turn_rowid
          FROM ws_turns w
          JOIN session_usage_turns t ON t.rowid = w.turn_rowid
          WHERE ${valuationPredicate} AND ${replayExclusionSql('t')}
        )
        ${selectColumns}
        FROM candidates c
        JOIN session_usage_turns t ON t.rowid = c.turn_rowid
        WHERE ${nonOverlappingReplaySql('t')}
        ORDER BY t.occurred_at_ms DESC, t.rowid DESC LIMIT ?`,
        )
        .all(
          ...workspaceTurnsArgs(scope, chunkFrom, chunkUntil),
          excluded,
          remaining,
        );
    } else {
      rows = db
        .prepare(
          `WITH candidates AS MATERIALIZED (
          SELECT t.rowid AS turn_rowid
          FROM session_usage_turns t
          LEFT JOIN sessions s ON s.session_id = t.session_id
          WHERE t.repository_id = ?
            AND t.billable = 1
            AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?
            AND COALESCE(s.ledger_workspace_key, t.workspace_key) IS NOT ?
            AND ${valuationPredicate}
            AND ${replayExclusionSql('t')}
        )
        ${selectColumns}
        FROM candidates c
        JOIN session_usage_turns t ON t.rowid = c.turn_rowid
        WHERE ${nonOverlappingReplaySql('t')}
        ORDER BY t.occurred_at_ms DESC, t.rowid DESC LIMIT ?`,
        )
        .all(repositoryId, chunkFrom, chunkUntil, scope, excluded, remaining);
    }
    for (const row of rows) {
      collected.push(valuationRowSchema.parse(row));
    }
    if (i + 1 < chunks.length && collected.length < limit) {
      await yieldImmediate();
    }
  }
  return collected;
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
  const from = safeInteger.parse(fromMs);
  const until = safeInteger.parse(untilMs);
  if (until <= from) throw new Error('Usage range must be increasing');
  const db = await store.ready();
  const chunks = timeChunks(from, until);
  if (chunks.length === 1) {
    return readWorkspaceUsageGroups(
      db,
      workspaceKey,
      from,
      until,
      overrides,
      filter,
    );
  }
  const overridesJson = overrides.length > 0 ? JSON.stringify(overrides) : null;
  const all: SessionUsageGroup[] = [];
  for (let i = 0; i < chunks.length && all.length < GROUP_ROW_LIMIT; i++) {
    const [chunkFrom, chunkUntil] = chunks[i];
    const part = readWorkspaceUsageGroupsWithJson(
      db,
      workspaceKey,
      chunkFrom,
      chunkUntil,
      overridesJson,
      filter,
      GROUP_ROW_LIMIT - all.length,
    );
    for (const row of part) all.push(row);
    if (i + 1 < chunks.length && all.length < GROUP_ROW_LIMIT) {
      await yieldImmediate();
    }
  }
  return all;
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
  const overridesJson = overrides.length > 0 ? JSON.stringify(overrides) : null;
  return readWorkspaceUsageGroupsWithJson(
    db,
    workspaceKey,
    fromMs,
    untilMs,
    overridesJson,
    filter,
    GROUP_ROW_LIMIT,
  );
}

function readWorkspaceUsageGroupsWithJson(
  db: Awaited<ReturnType<UsageStore['ready']>>,
  workspaceKey: string,
  fromMs: number,
  untilMs: number,
  overridesJson: string | null,
  filter: UsageReadFilter,
  limit: number,
): SessionUsageGroup[] {
  const excluded = replayExclusionArg(filter);
  const scope = workspaceKeyInput.parse(workspaceKey);
  const from = safeInteger.parse(fromMs);
  const until = safeInteger.parse(untilMs);
  if (until <= from) throw new Error('Usage range must be increasing');
  const hasOverrides = overridesJson !== null;
  const ctePrefix = hasOverrides
    ? `WITH ${overridesSql}, ${workspaceTurnsCteSql(false)}`
    : `WITH ${workspaceTurnsCteSql(false)}`;
  const modelExpr = hasOverrides ? analyticsModelSql : 't.model_id';
  const authExpr = hasOverrides ? analyticsAuthoritySql : 't.cost_authority';
  const costExpr = hasOverrides ? analyticsCostSql : 't.known_cost_micro_usd';
  const basisExpr = hasOverrides
    ? `CASE WHEN t.known_cost_micro_usd IS NOT NULL
        THEN COALESCE(t.cost_basis, 'unknown')
        WHEN t.cost_authority = 'unpriced' AND o.cost_micro_usd IS NOT NULL
          THEN COALESCE(o.cost_basis, 'estimated') ELSE 'unknown' END`
    : `CASE WHEN t.known_cost_micro_usd IS NOT NULL
        THEN COALESCE(t.cost_basis, 'unknown') ELSE 'unknown' END`;
  const joinOverrides = hasOverrides ? joinOverridesSql : '';
  const args = [
    ...(hasOverrides ? [overridesJson] : []),
    ...workspaceTurnsArgs(scope, from, until),
    excluded,
  ];
  const rows: unknown[] = db
    .prepare(
      `${ctePrefix}
     SELECT strftime('%Y-%m-%d', t.occurred_at_ms / 1000, 'unixepoch') AS day,
     ${canonicalProviderSql('t')} AS provider_id, ${modelExpr} AS model_id, t.source,
     ${authExpr} AS cost_authority,
     ${basisExpr} AS cost_basis,
     COALESCE(SUM(${analyticsInputSql}),0) AS input_tokens, COALESCE(SUM(t.output_tokens),0) AS output_tokens,
     COALESCE(SUM(t.cache_read_tokens),0) AS cache_read_tokens,
     COALESCE(SUM(t.cache_write_tokens),0) AS cache_write_tokens,
     SUM(${costExpr}) AS known_cost_micro_usd,
     MAX(${costExpr} IS NULL OR (${authExpr} <> 'provider-reported' AND (t.input_tokens IS NULL OR t.output_tokens IS NULL OR t.cache_read_tokens IS NULL OR t.cache_write_tokens IS NULL))) AS has_unpriced,
     COUNT(DISTINCT t.session_id) AS session_count
     FROM ws_turns w
     JOIN session_usage_turns t ON t.rowid = w.turn_rowid
     ${joinOverrides}
     WHERE ${replayExclusionSql('t')} AND ${nonOverlappingReplaySql('t')}
     GROUP BY 1, 2, 3, 4, 5, 6
     ORDER BY 1, 2, 3, 4, 5, 6
     LIMIT ${limit}`,
    )
    .all(...args);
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
  const hasOverrides = overrides.length > 0;
  const overridesJson = hasOverrides ? JSON.stringify(overrides) : null;
  const ctePrefix = hasOverrides
    ? `WITH ${overridesSql}, ${workspaceTurnsCteSql(true)}`
    : `WITH ${workspaceTurnsCteSql(true)}`;
  const modelExpr = hasOverrides ? analyticsModelSql : 't.model_id';
  const authExpr = hasOverrides ? analyticsAuthoritySql : 't.cost_authority';
  const costExpr = hasOverrides ? analyticsCostSql : 't.known_cost_micro_usd';
  const joinOverrides = hasOverrides ? joinOverridesSql : '';

  const chunks = timeChunks(from, until);
  if (chunks.length === 1) {
    const args = [
      ...(overridesJson !== null ? [overridesJson] : []),
      ...workspaceTurnsArgs(scope, from, until),
      excluded,
    ];
    const rows: unknown[] = db
      .prepare(
        `${ctePrefix}, eligible AS MATERIALIZED (
           SELECT t.session_id, t.occurred_at_ms, t.producer, t.event_key, ${authExpr} AS cost_authority,
             ${analyticsInputSql} AS input_tokens, t.output_tokens, t.cache_read_tokens, t.cache_write_tokens,
             ${canonicalProviderSql('t')} AS provider_id, ${modelExpr} AS model_id,
             ${costExpr} AS known_cost_micro_usd, COALESCE(w.session_name, t.session_id) AS name
           FROM ws_turns w
           JOIN session_usage_turns t ON t.rowid = w.turn_rowid
           ${joinOverrides}
           WHERE ${replayExclusionSql('t')} AND ${nonOverlappingReplaySql('t')}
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
      .all(...args);
    return rows.map((row) => topSessionSchema.parse(row));
  }

  // Multi-slice path: aggregate per 3-day slice and yield between slices so no single
  // synchronous SQL statement blocks the event loop.
  interface SessionAcc {
    session_id: string;
    title: string;
    last_active_ms: number;
    known_cost_micro_usd: number | null;
    has_unpriced: number;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    cache_write_tokens: number;
    messageKeys: Set<string>;
    models: Map<
      string,
      {
        provider_id: string;
        model_id: string;
        known_cost: number;
        tokens: number;
      }
    >;
  }
  const sessions = new Map<string, SessionAcc>();

  const totalsSql = `${ctePrefix}
    SELECT t.session_id, MAX(COALESCE(w.session_name, t.session_id)) AS title,
      MAX(t.occurred_at_ms) AS last_active_ms,
      SUM(${costExpr}) AS known_cost_micro_usd,
      MAX(${costExpr} IS NULL OR (${authExpr} <> 'provider-reported' AND (t.input_tokens IS NULL OR t.output_tokens IS NULL OR t.cache_read_tokens IS NULL OR t.cache_write_tokens IS NULL))) AS has_unpriced,
      COALESCE(SUM(${analyticsInputSql}),0) AS input_tokens,
      COALESCE(SUM(t.output_tokens),0) AS output_tokens,
      COALESCE(SUM(t.cache_read_tokens),0) AS cache_read_tokens,
      COALESCE(SUM(t.cache_write_tokens),0) AS cache_write_tokens
    FROM ws_turns w
    JOIN session_usage_turns t ON t.rowid = w.turn_rowid
    ${joinOverrides}
    WHERE ${replayExclusionSql('t')} AND ${nonOverlappingReplaySql('t')}
    GROUP BY t.session_id`;

  const modelsSql = `${ctePrefix}
    SELECT t.session_id,
      ${canonicalProviderSql('t')} AS provider_id,
      ${modelExpr} AS model_id,
      SUM(COALESCE(${costExpr}, 0)) AS known_cost,
      SUM(COALESCE(${analyticsInputSql},0) + COALESCE(t.output_tokens,0) + COALESCE(t.cache_read_tokens,0) + COALESCE(t.cache_write_tokens,0)) AS tokens
    FROM ws_turns w
    JOIN session_usage_turns t ON t.rowid = w.turn_rowid
    ${joinOverrides}
    WHERE ${replayExclusionSql('t')} AND ${nonOverlappingReplaySql('t')}
      AND ${modelExpr} NOT IN (${sqlLiteral(SESSION_RESIDUAL_MODEL_ID)}, ${sqlLiteral(UNATTRIBUTED_MODEL_ID)})
    GROUP BY 1, 2, 3`;

  const msgKeysSql = `WITH ${workspaceTurnsCteSql(false)}
    SELECT DISTINCT t.session_id, t.producer || ':' || t.event_key AS message_key
    FROM ws_turns w
    JOIN session_usage_turns t ON t.rowid = w.turn_rowid
    WHERE ${replayExclusionSql('t')} AND ${nonOverlappingReplaySql('t')}`;

  for (let i = 0; i < chunks.length; i++) {
    const [chunkFrom, chunkUntil] = chunks[i];
    const wsArgs = workspaceTurnsArgs(scope, chunkFrom, chunkUntil);
    const fullArgs = [
      ...(overridesJson !== null ? [overridesJson] : []),
      ...wsArgs,
      excluded,
    ];

    const totalRows = db.prepare(totalsSql).all(...fullArgs);
    for (const rawRow of totalRows) {
      const row = chunkSessionTotalSchema.parse(rawRow);
      const existing = sessions.get(row.session_id);
      if (!existing) {
        sessions.set(row.session_id, {
          ...row,
          messageKeys: new Set(),
          models: new Map(),
        });
      } else {
        if (compareBinary(row.title, existing.title) > 0)
          existing.title = row.title;
        if (row.last_active_ms > existing.last_active_ms)
          existing.last_active_ms = row.last_active_ms;
        if (row.known_cost_micro_usd !== null) {
          existing.known_cost_micro_usd =
            (existing.known_cost_micro_usd ?? 0) + row.known_cost_micro_usd;
        }
        if (row.has_unpriced === 1) existing.has_unpriced = 1;
        existing.input_tokens += row.input_tokens;
        existing.output_tokens += row.output_tokens;
        existing.cache_read_tokens += row.cache_read_tokens;
        existing.cache_write_tokens += row.cache_write_tokens;
      }
    }

    if (totalRows.length > 0) {
      const modelRows = db.prepare(modelsSql).all(...fullArgs);
      for (const rawRow of modelRows) {
        const row = chunkSessionModelSchema.parse(rawRow);
        const acc = sessions.get(row.session_id);
        if (!acc) continue;
        const key = `${row.provider_id}\0${row.model_id}`;
        const prev = acc.models.get(key);
        if (!prev) {
          acc.models.set(key, {
            provider_id: row.provider_id,
            model_id: row.model_id,
            known_cost: row.known_cost,
            tokens: row.tokens,
          });
        } else {
          prev.known_cost += row.known_cost;
          prev.tokens += row.tokens;
        }
      }

      const keyRows = db.prepare(msgKeysSql).all(...wsArgs, excluded);
      for (const rawRow of keyRows) {
        const row = chunkSessionMessageKeySchema.parse(rawRow);
        sessions.get(row.session_id)?.messageKeys.add(row.message_key);
      }
    }

    if (i + 1 < chunks.length) await yieldImmediate();
  }

  const ranked: TopUsageSession[] = [];
  for (const acc of sessions.values()) {
    let bestModel:
      | {
          provider_id: string;
          model_id: string;
          known_cost: number;
          tokens: number;
        }
      | undefined;
    for (const candidate of acc.models.values()) {
      if (
        !bestModel ||
        candidate.known_cost > bestModel.known_cost ||
        (candidate.known_cost === bestModel.known_cost &&
          (candidate.tokens > bestModel.tokens ||
            (candidate.tokens === bestModel.tokens &&
              compareBinary(candidate.model_id, bestModel.model_id) < 0)))
      ) {
        bestModel = candidate;
      }
    }
    ranked.push({
      session_id: acc.session_id,
      title: acc.title,
      provider_id: bestModel?.provider_id ?? UNKNOWN_USAGE_PROVIDER_ID,
      model_id: bestModel?.model_id ?? 'unknown',
      last_active_ms: acc.last_active_ms,
      message_count: acc.messageKeys.size,
      known_cost_micro_usd: acc.known_cost_micro_usd,
      has_unpriced: acc.has_unpriced,
      input_tokens: acc.input_tokens,
      output_tokens: acc.output_tokens,
      cache_read_tokens: acc.cache_read_tokens,
      cache_write_tokens: acc.cache_write_tokens,
    });
  }

  ranked.sort((a, b) => {
    if (a.has_unpriced !== b.has_unpriced)
      return a.has_unpriced - b.has_unpriced;
    // SQLite `ORDER BY known_cost_micro_usd DESC` places NULL last (NULL < any integer).
    if (a.known_cost_micro_usd !== b.known_cost_micro_usd) {
      if (a.known_cost_micro_usd === null) return 1;
      if (b.known_cost_micro_usd === null) return -1;
      return b.known_cost_micro_usd - a.known_cost_micro_usd;
    }
    const tokensA =
      a.input_tokens +
      a.output_tokens +
      a.cache_read_tokens +
      a.cache_write_tokens;
    const tokensB =
      b.input_tokens +
      b.output_tokens +
      b.cache_read_tokens +
      b.cache_write_tokens;
    if (tokensA !== tokensB) return tokensB - tokensA;
    return compareBinary(a.session_id, b.session_id);
  });

  return ranked.slice(0, 5);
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
  const chunks = timeChunks(from, until);
  if (chunks.length === 1) {
    const row: unknown = db
      .prepare(
        `WITH ${workspaceTurnsCteSql(false)}
        SELECT COUNT(DISTINCT t.session_id) AS session_count
        FROM ws_turns w
        JOIN session_usage_turns t ON t.rowid = w.turn_rowid
        WHERE ${replayExclusionSql('t')} AND ${nonOverlappingReplaySql('t')}`,
      )
      .get(...workspaceTurnsArgs(scope, from, until), excluded);
    return z.object({ session_count: safeInteger }).parse(row).session_count;
  }
  const seen = new Set<string>();
  const stmtSql = `WITH ${workspaceTurnsCteSql(false)}
    SELECT DISTINCT t.session_id AS session_id
    FROM ws_turns w
    JOIN session_usage_turns t ON t.rowid = w.turn_rowid
    WHERE ${replayExclusionSql('t')} AND ${nonOverlappingReplaySql('t')}`;
  for (let i = 0; i < chunks.length; i++) {
    const [chunkFrom, chunkUntil] = chunks[i];
    const rows = db
      .prepare(stmtSql)
      .all(
        ...workspaceTurnsArgs(scope, chunkFrom, chunkUntil),
        excluded,
      ) as Array<{
      session_id: string;
    }>;
    for (const row of rows) seen.add(row.session_id);
    if (i + 1 < chunks.length) await yieldImmediate();
  }
  return seen.size;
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
  const chunks = timeChunks(from, until);
  if (chunks.length === 1) {
    const row: unknown = db
      .prepare(
        `WITH ${workspaceTurnsCteSql(false)}
        SELECT COUNT(DISTINCT t.session_id || ':' || t.producer || ':' || t.event_key) AS message_count
        FROM ws_turns w
        JOIN session_usage_turns t ON t.rowid = w.turn_rowid
        WHERE ${replayExclusionSql('t')} AND ${nonOverlappingReplaySql('t')}`,
      )
      .get(...workspaceTurnsArgs(scope, from, until), excluded);
    return z.object({ message_count: safeInteger }).parse(row).message_count;
  }
  const seen = new Set<string>();
  const stmtSql = `WITH ${workspaceTurnsCteSql(false)}
    SELECT DISTINCT t.session_id || ':' || t.producer || ':' || t.event_key AS message_key
    FROM ws_turns w
    JOIN session_usage_turns t ON t.rowid = w.turn_rowid
    WHERE ${replayExclusionSql('t')} AND ${nonOverlappingReplaySql('t')}`;
  for (let i = 0; i < chunks.length; i++) {
    const [chunkFrom, chunkUntil] = chunks[i];
    const rows = db
      .prepare(stmtSql)
      .all(
        ...workspaceTurnsArgs(scope, chunkFrom, chunkUntil),
        excluded,
      ) as Array<{
      message_key: string;
    }>;
    for (const row of rows) seen.add(row.message_key);
    if (i + 1 < chunks.length) await yieldImmediate();
  }
  return seen.size;
}
