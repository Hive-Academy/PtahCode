import { z } from 'zod';
import type { SessionCostBasis } from '@ptah-extension/shared';
import { UNKNOWN_USAGE_PROVIDER_ID, USAGE_PROVIDER_ALIASES } from '@ptah-extension/shared';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { ledgerWorkspaceKey } from './ledger-workspace-key';

/**
 * SQL fragments and input parsers shared by the session-stats read queries.
 * Every fragment takes a fixed table alias chosen by the query, never input.
 */

/** The connection source every usage query reads through. */
export interface UsageStore {
  ready(): Promise<Pick<SqliteDatabase, 'exec' | 'prepare'>>;
}

export const safeInteger = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const text = z.string().min(1);
/** A caller's raw workspace path, turned into the key every ledger workspace_key column stores. */
export const workspaceKeyInput = text.transform((root) => ledgerWorkspaceKey(root));
export const costAuthoritySchema = z.enum(['provider-reported', 'model-priced', 'unpriced']);

export const ANALYTICS_VALUATION_LIMIT = 20_000;

// Mirror canonicalUsageProviderId for historical rows without rewriting the ledger.
/** Stored aliases per canonical provider id, from the shared alias map (fixed literals only). */
export const ALIAS_GROUPS: ReadonlyMap<string, readonly string[]> = Object.entries(USAGE_PROVIDER_ALIASES).reduce(
  (groups, [alias, canonical]) => groups.set(canonical, [...(groups.get(canonical) ?? []), alias]),
  new Map<string, string[]>(),
);
export const sqlLiteral = (value: string): string => `'${value.replace(/'/g, "''")}'`;
/** One `WHEN <provider> IN (...) THEN '<canonical>'` per canonical id. */
const ALIAS_WHEN_CLAUSES = (provider: string): string =>
  [...ALIAS_GROUPS]
    .map(([canonical, aliases]) => `WHEN ${provider} IN (${aliases.map(sqlLiteral).join(', ')}) THEN ${sqlLiteral(canonical)}`)
    .join('\n    ');
const PROVIDER_WHITESPACE_SQL = 'char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)';
const normalizedProviderSql = (alias: string): string =>
  `lower(trim(${alias}.provider_id, ${PROVIDER_WHITESPACE_SQL}))`;
const CODEX_PROVIDER_IDS_SQL = ['openai-codex', ...(ALIAS_GROUPS.get('openai-codex') ?? [])]
  .map(sqlLiteral).join(', ');

export function canonicalProviderSql(alias: string): string {
  // The caller supplies a fixed table alias from the query.
  const whitespace = PROVIDER_WHITESPACE_SQL;
  const provider = `COALESCE(NULLIF(${normalizedProviderSql(alias)}, ''), '${UNKNOWN_USAGE_PROVIDER_ID}')`;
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
export const NATIVE_ID_REPLAY_PROVIDERS: ReadonlySet<string> = new Set(['grok', 'kimi-cli', 'opencode', 'antigravity']);
const NATIVE_ID_REPLAY_PROVIDERS_SQL = [...NATIVE_ID_REPLAY_PROVIDERS].map(sqlLiteral).join(', ');
export const NATIVE_ID_LIVE_PRODUCERS: ReadonlySet<string> = new Set(['cli-lane', 'provider-session']);
const NATIVE_ID_LIVE_PRODUCERS_SQL = [...NATIVE_ID_LIVE_PRODUCERS].map(sqlLiteral).join(', ');

/**
 * The native-id ownership rule between fixed live and replay table aliases: a
 * CLI-lane or provider-session live row owns the replay rows whose native
 * thread id equals its own (or its session id when it has no native thread
 * id), so a turn recorded live and replayed from a transcript is billed once.
 */
export function nativeIdOwnsReplaySql(live: string, replay: string): string {
  return `${live}.producer IN (${NATIVE_ID_LIVE_PRODUCERS_SQL})
          AND (${live}.native_thread_id = ${replay}.native_thread_id
            OR (${live}.native_thread_id IS NULL AND ${live}.session_id = ${replay}.native_thread_id))`;
}

/** A replay row falls inside the live row's coverage window (an absent bound is open). */
export function insideLiveCoverageSql(live: string, replay: string): string {
  return `(${live}.coverage_start_ms IS NULL OR ${replay}.occurred_at_ms >= ${live}.coverage_start_ms)
      AND (${live}.coverage_end_ms IS NULL OR ${replay}.occurred_at_ms <= ${live}.coverage_end_ms)`;
}

/** The first write fixes the event's account. A missing account row represents legacy ambient usage. */
export function turnAccountRefSql(turn: string): string {
  return `COALESCE((SELECT account_ref FROM session_usage_turn_accounts AS account
    WHERE account.session_id = ${turn}.session_id AND account.producer = ${turn}.producer
      AND account.event_key = ${turn}.event_key), 'ambient')`;
}

/**
 * True when a billable live row with tokens owns the replay row. Each ownership
 * branch is its own `EXISTS` led by an indexed equality on `live` (the S0013
 * live-only indexes `idx_session_usage_live_thread`,
 * `idx_session_usage_live_codex_run` and `idx_session_usage_live_session`).
 * Those indexes carry the coverage window, so it is tested on the index entry
 * first; the canonical-provider CASE, which compiles to many opcodes, runs
 * last and only for a live row whose window holds the replay row.
 * The native-id rule is split into its native-thread and session-id halves,
 * so no branch needs an OR across two indexed columns.
 */
export function overlappingLiveUsageSql(replay: string): string {
  const liveProvider = canonicalProviderSql('live');
  const replayProvider = canonicalProviderSql(replay);
  // INDEXED BY pins each branch to its live-only index. Without it the planner
  // ties the session branches with idx_session_usage_billable_session
  // (session_id, billable), which also walks every replay row of the session.
  const owns = (index: string, key: string, ownership: string): string => `EXISTS (SELECT 1
      FROM session_usage_turns AS live INDEXED BY ${index}
      WHERE ${key}
        AND live.source = 'live' AND live.billable = 1
        AND ${insideLiveCoverageSql('live', replay)}
        AND (live.input_tokens IS NOT NULL OR live.output_tokens IS NOT NULL
          OR live.cache_read_tokens IS NOT NULL OR live.cache_write_tokens IS NOT NULL)
        AND ${ownership}
        AND ${liveProvider} = ${replayProvider})`;
  const nativeIdReplay = `${replayProvider} IN (${NATIVE_ID_REPLAY_PROVIDERS_SQL})`;
  const sameAccount = `${turnAccountRefSql('live')} = ${turnAccountRefSql(replay)}`;
  const checkpointAccount = `CASE WHEN ${normalizedProviderSql(replay)} IN (${CODEX_PROVIDER_IDS_SQL})
    THEN ${sameAccount} ELSE 1 END`;
  return `(${owns('idx_session_usage_live_thread', `live.native_thread_id = ${replay}.native_thread_id`,
    `((live.producer = 'codex-checkpoint' AND ${checkpointAccount})
          OR (live.producer = 'cli-lane' AND ${liveProvider} = 'openai-codex' AND ${sameAccount})
          OR (live.producer IN (${NATIVE_ID_LIVE_PRODUCERS_SQL}) AND ${nativeIdReplay}))`)}
    OR ${owns('idx_session_usage_live_codex_run', `live.run_id = ${replay}.native_thread_id
        AND live.producer = 'codex-checkpoint' AND live.native_thread_id IS NULL`, checkpointAccount)}
    OR ${owns('idx_session_usage_live_session', `live.session_id = ${replay}.session_id
        AND (live.native_thread_id IS ${replay}.native_thread_id OR live.native_thread_id IS NULL)`,
    `(live.producer NOT IN ('codex-checkpoint', 'cli-lane')
          OR (live.producer = 'cli-lane' AND ${liveProvider} <> 'openai-codex'))`)}
    OR ${owns('idx_session_usage_live_session',
    `live.session_id = ${replay}.native_thread_id AND live.native_thread_id IS NULL`,
    `live.producer IN (${NATIVE_ID_LIVE_PRODUCERS_SQL}) AND ${nativeIdReplay}`)})`;
}

// Historical alias pairs can still have both copies marked billable.
export function billableAnalyticsUsageSql(alias: string): string {
  return `${alias}.billable = 1 AND (${alias}.source <> 'replay' OR NOT ${overlappingLiveUsageSql(alias)})`;
}

/** Optional read filter for providers whose live reader still covers the window. */
export interface UsageReadFilter {
  /** Canonical provider ids whose replay (imported) rows are left out of the read. */
  readonly excludeReplayProviders?: readonly string[];
}

const usageReadFilterSchema = z.object({ excludeReplayProviders: z.array(text).optional() }).strict();

/**
 * Leaves out the replay rows of the filtered providers. It binds one `?`: the
 * JSON array from `replayExclusionArg`, which holds each provider's stored
 * spellings (the canonical id and its aliases). An empty array excludes nothing.
 */
export function replayExclusionSql(alias: string): string {
  return `NOT (${alias}.source = 'replay' AND ${alias}.provider_id IN (SELECT value FROM json_each(?)))`;
}

export function replayExclusionArg(filter: UsageReadFilter = {}): string {
  const { excludeReplayProviders = [] } = usageReadFilterSchema.parse(filter);
  const stored = new Set<string>();
  for (const provider of excludeReplayProviders) {
    stored.add(provider);
    for (const alias of ALIAS_GROUPS.get(provider) ?? []) stored.add(alias);
  }
  return JSON.stringify([...stored]);
}

// Read-time estimates are applied by row and revision without writing to the ledger.
export const overridesSql = `analytics_overrides AS MATERIALIZED (
  SELECT json_extract(value, '$.rowId') AS row_id,
    json_extract(value, '$.revision') AS revision,
    json_extract(value, '$.modelId') AS model_id,
    json_extract(value, '$.costMicroUsd') AS cost_micro_usd,
    json_extract(value, '$.costBasis') AS cost_basis,
    json_extract(value, '$.costAuthority') AS cost_authority
  FROM json_each(?)
)`;
export const joinOverridesSql = 'LEFT JOIN analytics_overrides o ON o.row_id = t.rowid AND o.revision = t.revision';
export const analyticsModelSql = 'COALESCE(o.model_id, t.model_id)';
export const analyticsCostSql = "COALESCE(t.known_cost_micro_usd, CASE WHEN t.cost_authority = 'unpriced' THEN o.cost_micro_usd END)";
// An override that prices an unpriced row carries its own authority.
export const analyticsAuthoritySql = `CASE WHEN t.known_cost_micro_usd IS NULL AND t.cost_authority = 'unpriced'
  AND o.cost_micro_usd IS NOT NULL THEN COALESCE(o.cost_authority, 'model-priced') ELSE t.cost_authority END`;
// Codex CLI lanes persist gross input. Codex checkpoints and the other ledger
// producers already store separate input buckets.
export const analyticsInputSql = `CASE WHEN t.producer = 'cli-lane'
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
