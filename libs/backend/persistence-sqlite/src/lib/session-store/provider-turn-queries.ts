import { z } from 'zod';
import {
  ANALYTICS_VALUATION_LIMIT, billableAnalyticsUsageSql, canonicalProviderSql, costAuthoritySchema, insideLiveCoverageSql,
  nativeIdOwnsReplaySql, safeInteger, text, workspaceKeyInput, type UsageStore,
} from './usage-analytics-sql';

/**
 * Per-provider turn checks: does the ledger already hold the turn a disk
 * reader sees? Callers use them to drop live-reader rows the ledger counts.
 */

/**
 * `'live'` matches only rows a live producer wrote; `'any'` also matches
 * imported (replay) rows, for a live tail read after an import pass.
 */
export type TurnMatch = 'live' | 'any';
const turnMatchSchema = z.enum(['live', 'any']);
/** Non-secret account reference of a usage turn (R1-G): 'ambient', 'ambient:<fp>' or a profile id. */
const accountRefInput = z.string().min(1).max(128);
/** A fixed SQL literal for the match mode; never built from input. */
const turnMatchSql = (match: TurnMatch): string =>
  turnMatchSchema.parse(match) === 'live' ? "AND t.source = 'live'" : '';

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

const grokEvidenceRowSchema = z.object({
  liveRowId: safeInteger, liveRevision: safeInteger, liveOccurredAtMs: safeInteger,
  liveInputTokens: safeInteger.nullable(), liveOutputTokens: safeInteger.nullable(),
  liveCacheReadTokens: safeInteger.nullable(), liveCacheWriteTokens: safeInteger.nullable(),
  rowId: safeInteger, occurredAtMs: safeInteger,
  inputTokens: safeInteger.nullable(), outputTokens: safeInteger.nullable(),
  cacheReadTokens: safeInteger.nullable(), cacheWriteTokens: safeInteger.nullable(),
  knownCostMicroUsd: safeInteger.nullable(), costAuthority: costAuthoritySchema,
});

/** Match the disk usage record to the serialized ACP turn that covered it.
 * Disk completion and ledger completion must both be in the summary window.
 * A row with coverage bounds (live ACP) matches the usage-record instant; a
 * row without them (wire replay, stamped at turn completion) matches either
 * the usage-record instant or the disk turn's completion time. */
export async function hasWorkspaceKimiTurn(
  store: UsageStore,
  workspaceKey: string, sessionId: string, timestampMs: number, fromMs: number, untilMs: number,
  match: TurnMatch, usageRecordedAtMs?: number,
): Promise<boolean> {
  const matchSql = turnMatchSql(match);
  const from = safeInteger.parse(fromMs);
  const until = safeInteger.parse(untilMs);
  const timestamp = safeInteger.parse(timestampMs);
  if (from >= until || timestamp < from || timestamp >= until) return false;
  const coveredAt = safeInteger.parse(usageRecordedAtMs ?? timestamp);
  const db = await store.ready();
  const nativeId = text.parse(sessionId);
  return db.prepare(`SELECT 1 FROM session_usage_turns t
    LEFT JOIN sessions s ON s.session_id = t.session_id
    WHERE ${billableAnalyticsUsageSql('t')} AND ${canonicalProviderSql('t')} = 'kimi-cli' ${matchSql}
      AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ?
      AND COALESCE(t.native_thread_id,
        CASE WHEN t.producer = 'provider-session' AND json_valid(s.detail_json)
          THEN json_extract(s.detail_json, '$.providerSessionThread.nativeSessionId') END,
        t.session_id) = ?
      AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?
      AND (
        ((t.coverage_start_ms IS NOT NULL OR t.coverage_end_ms IS NOT NULL)
          AND COALESCE(t.coverage_start_ms, t.occurred_at_ms) <= ?
          AND COALESCE(t.coverage_end_ms, t.occurred_at_ms) >= ?)
        OR (t.coverage_start_ms IS NULL AND t.coverage_end_ms IS NULL AND t.occurred_at_ms IN (?, ?))
      )
      AND (t.input_tokens IS NOT NULL OR t.output_tokens IS NOT NULL
        OR t.cache_read_tokens IS NOT NULL OR t.cache_write_tokens IS NOT NULL)
    LIMIT 1`).get(workspaceKeyInput.parse(workspaceKey), nativeId, from, until, coveredAt, coveredAt,
    coveredAt, timestamp) !== undefined;
}

/**
 * Match a disk prompt completion to a ledger turn covering that instant.
 * A stored price wins over an unpriced row when several cover it; the
 * caller can still value an unpriced row through an analytics override
 * keyed by `rowId` and `revision`.
 */
export async function findWorkspaceGrokTurn(
  store: UsageStore,
  workspaceKey: string, sessionId: string, timestampMs: number, fromMs: number, untilMs: number, match: TurnMatch,
): Promise<WorkspaceGrokTurnMatch | undefined> {
  const matchSql = turnMatchSql(match);
  const from = safeInteger.parse(fromMs);
  const until = safeInteger.parse(untilMs);
  const timestamp = z.number().parse(timestampMs);
  if (from >= until || timestamp < from || timestamp >= until) return undefined;
  const db = await store.ready();
  const nativeId = text.parse(sessionId);
  const row: unknown = db.prepare(`SELECT t.rowid AS rowId, t.revision AS revision,
      t.occurred_at_ms AS occurredAtMs, t.known_cost_micro_usd IS NOT NULL AS priced,
      t.input_tokens AS inputTokens, t.output_tokens AS outputTokens,
      t.cache_read_tokens AS cacheReadTokens, t.cache_write_tokens AS cacheWriteTokens
    FROM session_usage_turns t
    LEFT JOIN sessions s ON s.session_id = t.session_id
    WHERE ${canonicalProviderSql('t')} = 'grok' AND ${billableAnalyticsUsageSql('t')} ${matchSql}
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
  const turn = z.object({ rowId: safeInteger, revision: safeInteger, occurredAtMs: safeInteger,
    priced: z.union([z.literal(0), z.literal(1)]),
    inputTokens: safeInteger.nullable(), outputTokens: safeInteger.nullable(),
    cacheReadTokens: safeInteger.nullable(), cacheWriteTokens: safeInteger.nullable() }).parse(row);
  return { ...turn, priced: turn.priced === 1 };
}

/**
 * Stored Grok replay cost for each unpriced live Grok turn of a workspace:
 * the replay rows the live turn owns by the native-id rule, inside its
 * coverage window, whatever their `billable` flag. A live turn whose replay
 * rows would cross `ANALYTICS_VALUATION_LIMIT` is left out rather than
 * returned with a partial set.
 */
export async function getGrokReplayCostEvidence(
  store: UsageStore, workspaceKey: string, fromMs: number, untilMs: number): Promise<GrokReplayCostEvidence[]> {
  const from = safeInteger.parse(fromMs);
  const until = safeInteger.parse(untilMs);
  if (until <= from) throw new Error('Usage range must be increasing');
  const db = await store.ready();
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

// The fallback reader sees individual token events. A replay can cover only
// a prefix of the thread, including several events in the same millisecond.
/** Highest usage-turn row id now stored; later inserts are outside a snapshot taken from it. */
export async function usageTurnHighWater(store: UsageStore): Promise<number> {
  const db = await store.ready();
  const row = db.prepare('SELECT COALESCE(MAX(rowid), 0) AS high FROM session_usage_turns').get();
  return z.object({ high: safeInteger }).parse(row).high;
}

export async function codexReplayCounts(
  store: UsageStore, workspaceKey: string, nativeThreadId: string, accountRef: string, fromMs: number, untilMs: number,
  maxRowId?: number,
): Promise<Map<number, number>> {
  const db = await store.ready();
  const rows = db.prepare(`SELECT t.occurred_at_ms AS time, COUNT(*) AS count FROM session_usage_turns t
    LEFT JOIN sessions s ON s.session_id = t.session_id
    LEFT JOIN session_usage_turn_accounts a
      ON a.session_id = t.session_id AND a.producer = t.producer AND a.event_key = t.event_key
    WHERE t.producer = 'transcript-replay' AND t.native_thread_id = ?
      AND COALESCE(a.account_ref, 'ambient') = ?
      AND ${canonicalProviderSql('t')} = 'openai-codex'
      AND ${billableAnalyticsUsageSql('t')}
      AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ?
      AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?
      AND t.rowid <= ?
    GROUP BY t.occurred_at_ms`)
    .all(text.parse(nativeThreadId), accountRefInput.parse(accountRef), workspaceKeyInput.parse(workspaceKey),
      safeInteger.parse(fromMs), safeInteger.parse(untilMs),
      maxRowId === undefined ? Number.MAX_SAFE_INTEGER : safeInteger.parse(maxRowId));
  const rowSchema = z.object({ time: safeInteger, count: safeInteger });
  return new Map(rows.map(row => {
    const { time, count } = rowSchema.parse(row);
    return [time, count];
  }));
}

/**
 * Coverage windows of the billable CLI lane rows for one Codex thread. A null bound is open on
 * that side, as in the replay ownership rule, so a lane row owns only its own turn's span.
 */
export async function codexLaneWindows(
  store: UsageStore, workspaceKey: string, nativeThreadId: string, accountRef: string, fromMs: number, untilMs: number,
): Promise<Array<{ startMs: number | null; endMs: number | null }>> {
  const db = await store.ready();
  const rows = db.prepare(`SELECT t.coverage_start_ms AS startMs, t.coverage_end_ms AS endMs FROM session_usage_turns t
    LEFT JOIN sessions s ON s.session_id = t.session_id
    LEFT JOIN session_usage_turn_accounts a
      ON a.session_id = t.session_id AND a.producer = t.producer AND a.event_key = t.event_key
    WHERE t.producer = 'cli-lane' AND COALESCE(t.native_thread_id, t.session_id) = ?
      AND COALESCE(a.account_ref, 'ambient') = ?
      AND ${billableAnalyticsUsageSql('t')}
      AND ${canonicalProviderSql('t')} = 'openai-codex'
      AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ?
      AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?`)
    .all(text.parse(nativeThreadId), accountRefInput.parse(accountRef), workspaceKeyInput.parse(workspaceKey),
      safeInteger.parse(fromMs), safeInteger.parse(untilMs));
  const bound = safeInteger.nullable();
  const rowSchema = z.object({ startMs: bound, endMs: bound });
  return rows.map(row => rowSchema.parse(row));
}

/** Match Codex's native thread identity within its account. */
export async function hasWorkspaceCodexRun(
  store: UsageStore, workspaceKey: string, nativeThreadId: string, accountRef: string, fromMs: number, untilMs: number,
  includeLanes = true,
): Promise<boolean> {
  const from = safeInteger.parse(fromMs);
  const until = safeInteger.parse(untilMs);
  if (until <= from) throw new Error('Usage range must be increasing');
  const thread = text.parse(nativeThreadId);
  const account = accountRefInput.parse(accountRef);
  const workspace = workspaceKeyInput.parse(workspaceKey);
  const db = await store.ready();
  const checkpointSql = `SELECT 1 AS present FROM session_usage_turns t
    LEFT JOIN sessions s ON s.session_id = t.session_id
    LEFT JOIN session_usage_turn_accounts a
      ON a.session_id = t.session_id AND a.producer = t.producer AND a.event_key = t.event_key
    WHERE t.producer = 'codex-checkpoint' AND COALESCE(t.native_thread_id, t.run_id) = ?
      AND COALESCE(a.account_ref, 'ambient') = ?
      AND ${billableAnalyticsUsageSql('t')}
      AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ?
      AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?`;
  const laneSql = `SELECT 1 AS present FROM session_usage_turns t
    LEFT JOIN sessions s ON s.session_id = t.session_id
    LEFT JOIN session_usage_turn_accounts a
      ON a.session_id = t.session_id AND a.producer = t.producer AND a.event_key = t.event_key
    WHERE t.producer = 'cli-lane' AND COALESCE(t.native_thread_id, t.session_id) = ?
      AND COALESCE(a.account_ref, 'ambient') = ?
      AND ${billableAnalyticsUsageSql('t')}
      AND ${canonicalProviderSql('t')} = 'openai-codex'
      AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ?
      AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?`;
  const args = [thread, account, workspace, from, until];
  const row: unknown = includeLanes
    ? db.prepare(`${checkpointSql} UNION ALL ${laneSql} LIMIT 1`).get(...args, ...args)
    : db.prepare(`${checkpointSql} LIMIT 1`).get(...args);
  return row !== undefined;
}

/**
 * True when the ledger already holds this OpenCode turn: a billable row, live
 * or imported, with the same native session id and turn time. Matching both
 * sources keeps a live tail read from counting a turn the import stored.
 * Led by `idx_session_usage_native_thread` (native_thread_id, occurred_at_ms).
 */
export async function hasWorkspaceOpenCodeTurn(
  store: UsageStore,
  workspaceKey: string, sessionId: string, timestampMs: number, fromMs: number, untilMs: number,
): Promise<boolean> {
  const from = safeInteger.parse(fromMs);
  const until = safeInteger.parse(untilMs);
  const timestamp = safeInteger.parse(timestampMs);
  if (from >= until || timestamp < from || timestamp >= until) return false;
  const nativeId = text.parse(sessionId);
  const workspace = workspaceKeyInput.parse(workspaceKey);
  const db = await store.ready();
  return db.prepare(`SELECT 1 FROM session_usage_turns t
    LEFT JOIN sessions s ON s.session_id = t.session_id
    WHERE t.native_thread_id = ? AND t.occurred_at_ms = ?
      AND t.billable = 1 AND ${canonicalProviderSql('t')} = 'opencode'
      AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ?
      AND (t.input_tokens IS NOT NULL OR t.output_tokens IS NOT NULL
        OR t.cache_read_tokens IS NOT NULL OR t.cache_write_tokens IS NOT NULL)
    LIMIT 1`).get(nativeId, timestamp, workspace) !== undefined;
}
