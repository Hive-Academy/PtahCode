import { setImmediate as yieldImmediate } from 'node:timers/promises';
import { z } from 'zod';
import {
  ANALYTICS_VALUATION_LIMIT,
  billableAnalyticsUsageSql,
  canonicalProviderSql,
  costAuthoritySchema,
  insideLiveCoverageSql,
  nativeIdOwnsReplaySql,
  nonOverlappingReplaySql,
  safeInteger,
  text,
  timeChunks,
  workspaceKeyInput,
  workspaceTurnsArgs,
  workspaceTurnsCteSql,
  type UsageStore,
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
  liveRowId: safeInteger,
  liveRevision: safeInteger,
  liveOccurredAtMs: safeInteger,
  liveInputTokens: safeInteger.nullable(),
  liveOutputTokens: safeInteger.nullable(),
  liveCacheReadTokens: safeInteger.nullable(),
  liveCacheWriteTokens: safeInteger.nullable(),
  rowId: safeInteger,
  occurredAtMs: safeInteger,
  inputTokens: safeInteger.nullable(),
  outputTokens: safeInteger.nullable(),
  cacheReadTokens: safeInteger.nullable(),
  cacheWriteTokens: safeInteger.nullable(),
  knownCostMicroUsd: safeInteger.nullable(),
  costAuthority: costAuthoritySchema,
});

/** Match the disk usage record to the serialized ACP turn that covered it.
 * Disk completion and ledger completion must both be in the summary window.
 * A row with coverage bounds (live ACP) matches the usage-record instant; a
 * row without them (wire replay, stamped at turn completion) matches either
 * the usage-record instant or the disk turn's completion time. */
export async function hasWorkspaceKimiTurn(
  store: UsageStore,
  workspaceKey: string,
  sessionId: string,
  timestampMs: number,
  fromMs: number,
  untilMs: number,
  match: TurnMatch,
  usageRecordedAtMs?: number,
): Promise<boolean> {
  const matchSql = turnMatchSql(match);
  const from = safeInteger.parse(fromMs);
  const until = safeInteger.parse(untilMs);
  const timestamp = safeInteger.parse(timestampMs);
  if (from >= until || timestamp < from || timestamp >= until) return false;
  const coveredAt = safeInteger.parse(usageRecordedAtMs ?? timestamp);
  const db = await store.ready();
  const nativeId = text.parse(sessionId);
  return (
    db
      .prepare(
        `SELECT 1 FROM session_usage_turns t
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
    LIMIT 1`,
      )
      .get(
        workspaceKeyInput.parse(workspaceKey),
        nativeId,
        from,
        until,
        coveredAt,
        coveredAt,
        coveredAt,
        timestamp,
      ) !== undefined
  );
}

/**
 * Match a disk prompt completion to a ledger turn covering that instant.
 * A stored price wins over an unpriced row when several cover it; the
 * caller can still value an unpriced row through an analytics override
 * keyed by `rowId` and `revision`.
 */
export async function findWorkspaceGrokTurn(
  store: UsageStore,
  workspaceKey: string,
  sessionId: string,
  timestampMs: number,
  fromMs: number,
  untilMs: number,
  match: TurnMatch,
): Promise<WorkspaceGrokTurnMatch | undefined> {
  const matchSql = turnMatchSql(match);
  const from = safeInteger.parse(fromMs);
  const until = safeInteger.parse(untilMs);
  const timestamp = z.number().parse(timestampMs);
  if (from >= until || timestamp < from || timestamp >= until) return undefined;
  const db = await store.ready();
  const nativeId = text.parse(sessionId);
  const row: unknown = db
    .prepare(
      `SELECT t.rowid AS rowId, t.revision AS revision,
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
    LIMIT 1`,
    )
    .get(
      nativeId,
      nativeId,
      workspaceKeyInput.parse(workspaceKey),
      from,
      until,
      timestamp,
      timestamp,
    );
  if (row === undefined) return undefined;
  const turn = z
    .object({
      rowId: safeInteger,
      revision: safeInteger,
      occurredAtMs: safeInteger,
      priced: z.union([z.literal(0), z.literal(1)]),
      inputTokens: safeInteger.nullable(),
      outputTokens: safeInteger.nullable(),
      cacheReadTokens: safeInteger.nullable(),
      cacheWriteTokens: safeInteger.nullable(),
    })
    .parse(row);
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
  store: UsageStore,
  workspaceKey: string,
  fromMs: number,
  untilMs: number,
): Promise<GrokReplayCostEvidence[]> {
  const from = safeInteger.parse(fromMs);
  const until = safeInteger.parse(untilMs);
  if (until <= from) throw new Error('Usage range must be increasing');
  const scope = workspaceKeyInput.parse(workspaceKey);
  const db = await store.ready();
  const limit = ANALYTICS_VALUATION_LIMIT + 1;
  // Workspace-indexed CTE over existing v16 indexes (idx_sessions_ledger_workspace_key,
  // idx_session_usage_billable_session, idx_session_usage_workspace_time), sliced by 3-day chunks.
  const chunkSql = `WITH ${workspaceTurnsCteSql(false)},
    live_candidates AS MATERIALIZED (
      SELECT t.rowid AS turn_rowid
      FROM ws_turns w
      JOIN session_usage_turns t ON t.rowid = w.turn_rowid
      WHERE t.source = 'live'
        AND t.known_cost_micro_usd IS NULL
        AND t.cost_authority = 'unpriced'
        AND ${canonicalProviderSql('t')} = 'grok'
        AND (t.input_tokens IS NOT NULL OR t.output_tokens IS NOT NULL
          OR t.cache_read_tokens IS NOT NULL OR t.cache_write_tokens IS NOT NULL)
    )
    SELECT t.rowid AS liveRowId, t.revision AS liveRevision,
      t.occurred_at_ms AS liveOccurredAtMs, t.input_tokens AS liveInputTokens,
      t.output_tokens AS liveOutputTokens, t.cache_read_tokens AS liveCacheReadTokens,
      t.cache_write_tokens AS liveCacheWriteTokens,
      r.rowid AS rowId, r.occurred_at_ms AS occurredAtMs, r.input_tokens AS inputTokens,
      r.output_tokens AS outputTokens, r.cache_read_tokens AS cacheReadTokens,
      r.cache_write_tokens AS cacheWriteTokens, r.known_cost_micro_usd AS knownCostMicroUsd,
      r.cost_authority AS costAuthority
    FROM live_candidates c
    JOIN session_usage_turns t ON t.rowid = c.turn_rowid
    JOIN session_usage_turns r ON r.source = 'replay' AND ${canonicalProviderSql('r')} = 'grok'
      AND ${nativeIdOwnsReplaySql('t', 'r')} AND ${insideLiveCoverageSql('t', 'r')}
    ORDER BY t.rowid, r.rowid
    LIMIT ?`;
  const pairs: Array<z.infer<typeof grokEvidenceRowSchema>> = [];
  const chunks = timeChunks(from, until);
  for (let i = 0; i < chunks.length && pairs.length < limit; i++) {
    const [chunkFrom, chunkUntil] = chunks[i];
    const rows: unknown[] = db
      .prepare(chunkSql)
      .all(
        ...workspaceTurnsArgs(scope, chunkFrom, chunkUntil),
        limit - pairs.length,
      );
    for (const row of rows) pairs.push(grokEvidenceRowSchema.parse(row));
    if (i + 1 < chunks.length && pairs.length < limit) await yieldImmediate();
  }
  // A live turn is in exactly one chunk, so the last read pair belongs to the turn
  // that the limit cut. Remove it before the sort: the chunks are in time order.
  if (pairs.length > ANALYTICS_VALUATION_LIMIT) {
    const cut = pairs.at(-1)?.liveRowId;
    while (pairs.length > 0 && pairs.at(-1)?.liveRowId === cut) pairs.pop();
  }
  pairs.sort((a, b) => a.liveRowId - b.liveRowId || a.rowId - b.rowId);
  const evidence = new Map<
    number,
    { liveTurn: WorkspaceGrokTurnMatch; replays: GrokReplayCostRow[] }
  >();
  for (const {
    liveRowId,
    liveRevision,
    liveOccurredAtMs,
    liveInputTokens,
    liveOutputTokens,
    liveCacheReadTokens,
    liveCacheWriteTokens,
    ...replay
  } of pairs) {
    const entry = evidence.get(liveRowId) ?? {
      liveTurn: {
        rowId: liveRowId,
        revision: liveRevision,
        occurredAtMs: liveOccurredAtMs,
        priced: false,
        inputTokens: liveInputTokens,
        outputTokens: liveOutputTokens,
        cacheReadTokens: liveCacheReadTokens,
        cacheWriteTokens: liveCacheWriteTokens,
      },
      replays: [],
    };
    entry.replays.push(replay);
    evidence.set(liveRowId, entry);
  }
  return [...evidence.values()];
}

/** The connection a usage query runs on, as `UsageStore.ready()` returns it. */
export type UsageDb = Awaited<ReturnType<UsageStore['ready']>>;

/** Coverage window of one billable Codex CLI lane row; a null bound is open on that side. */
export interface CodexLaneWindow {
  readonly startMs: number | null;
  readonly endMs: number | null;
}

/**
 * The ownership evidence of one Codex thread within one account, as the fallback
 * deduplication reads it: checkpoint membership (`hasWorkspaceCodexRun(..., false)`),
 * the CLI lane windows and the replay timestamp multiplicities.
 */
export interface CodexThreadEvidence {
  readonly checkpoint: boolean;
  readonly laneWindows: readonly CodexLaneWindow[];
  readonly replayCounts: ReadonlyMap<number, number>;
}

/** Codex thread evidence keyed by account reference, then by native thread id. */
export type CodexOwnershipEvidence = ReadonlyMap<
  string,
  ReadonlyMap<string, CodexThreadEvidence>
>;

// One predicate per Codex producer. The per-thread reads and the whole-range
// evidence read add their own thread and account filters to the same text, so
// both apply the same workspace, range and billable-row definition.
const CODEX_ACCOUNT_SQL = "COALESCE(a.account_ref, 'ambient')";
const CODEX_TURN_FROM_SQL = `FROM session_usage_turns t
    LEFT JOIN sessions s ON s.session_id = t.session_id
    LEFT JOIN session_usage_turn_accounts a
      ON a.session_id = t.session_id AND a.producer = t.producer AND a.event_key = t.event_key`;
const CODEX_SCOPE_SQL =
  'COALESCE(s.ledger_workspace_key, t.workspace_key) = ? AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?';
const CHECKPOINT_THREAD_SQL = 'COALESCE(t.native_thread_id, t.run_id)';
const LANE_THREAD_SQL = 'COALESCE(t.native_thread_id, t.session_id)';
const REPLAY_THREAD_SQL = 't.native_thread_id';
const CODEX_CHECKPOINT_WHERE_SQL = `t.producer = 'codex-checkpoint'
      AND ${billableAnalyticsUsageSql('t')}
      AND ${CODEX_SCOPE_SQL}`;
const CODEX_LANE_WHERE_SQL = `t.producer = 'cli-lane'
      AND ${billableAnalyticsUsageSql('t')}
      AND ${canonicalProviderSql('t')} = 'openai-codex'
      AND ${CODEX_SCOPE_SQL}`;
const CODEX_REPLAY_WHERE_SQL = `t.producer = 'transcript-replay'
      AND ${canonicalProviderSql('t')} = 'openai-codex'
      AND ${billableAnalyticsUsageSql('t')}
      AND ${CODEX_SCOPE_SQL}`;

/** Parsed `[workspaceKey, fromMs, untilMs]` arguments of `CODEX_SCOPE_SQL`. */
function codexScopeArgs(
  workspaceKey: string,
  fromMs: number,
  untilMs: number,
): [string, number, number] {
  return [
    workspaceKeyInput.parse(workspaceKey),
    safeInteger.parse(fromMs),
    safeInteger.parse(untilMs),
  ];
}

const replayCountRowSchema = z.object({
  time: safeInteger,
  count: safeInteger,
});
const laneWindowRowSchema = z.object({
  startMs: safeInteger.nullable(),
  endMs: safeInteger.nullable(),
});

// The fallback reader sees individual token events. A replay can cover only
// a prefix of the thread, including several events in the same millisecond.
export async function codexReplayCounts(
  store: UsageStore,
  workspaceKey: string,
  nativeThreadId: string,
  accountRef: string,
  fromMs: number,
  untilMs: number,
): Promise<Map<number, number>> {
  const db = await store.ready();
  return readCodexReplayCounts(
    db,
    workspaceKey,
    nativeThreadId,
    accountRef,
    fromMs,
    untilMs,
  );
}

/** Synchronous body of `codexReplayCounts`, for a caller that already holds the connection. */
export function readCodexReplayCounts(
  db: UsageDb,
  workspaceKey: string,
  nativeThreadId: string,
  accountRef: string,
  fromMs: number,
  untilMs: number,
): Map<number, number> {
  const rows = db
    .prepare(
      `SELECT t.occurred_at_ms AS time, COUNT(*) AS count ${CODEX_TURN_FROM_SQL}
    WHERE ${CODEX_REPLAY_WHERE_SQL}
      AND ${REPLAY_THREAD_SQL} = ? AND ${CODEX_ACCOUNT_SQL} = ?
    GROUP BY t.occurred_at_ms`,
    )
    .all(
      ...codexScopeArgs(workspaceKey, fromMs, untilMs),
      text.parse(nativeThreadId),
      accountRefInput.parse(accountRef),
    );
  return new Map(
    rows.map((row) => {
      const { time, count } = replayCountRowSchema.parse(row);
      return [time, count];
    }),
  );
}

/**
 * Coverage windows of the billable CLI lane rows for one Codex thread. A null bound is open on
 * that side, as in the replay ownership rule, so a lane row owns only its own turn's span.
 */
export async function codexLaneWindows(
  store: UsageStore,
  workspaceKey: string,
  nativeThreadId: string,
  accountRef: string,
  fromMs: number,
  untilMs: number,
): Promise<Array<{ startMs: number | null; endMs: number | null }>> {
  const db = await store.ready();
  return readCodexLaneWindows(
    db,
    workspaceKey,
    nativeThreadId,
    accountRef,
    fromMs,
    untilMs,
  );
}

/** Synchronous body of `codexLaneWindows`. */
export function readCodexLaneWindows(
  db: UsageDb,
  workspaceKey: string,
  nativeThreadId: string,
  accountRef: string,
  fromMs: number,
  untilMs: number,
): Array<{ startMs: number | null; endMs: number | null }> {
  const rows = db
    .prepare(
      `SELECT t.coverage_start_ms AS startMs, t.coverage_end_ms AS endMs ${CODEX_TURN_FROM_SQL}
    WHERE ${CODEX_LANE_WHERE_SQL}
      AND ${LANE_THREAD_SQL} = ? AND ${CODEX_ACCOUNT_SQL} = ?`,
    )
    .all(
      ...codexScopeArgs(workspaceKey, fromMs, untilMs),
      text.parse(nativeThreadId),
      accountRefInput.parse(accountRef),
    );
  return rows.map((row) => laneWindowRowSchema.parse(row));
}

/** Match Codex's native thread identity within its account. */
export async function hasWorkspaceCodexRun(
  store: UsageStore,
  workspaceKey: string,
  nativeThreadId: string,
  accountRef: string,
  fromMs: number,
  untilMs: number,
  includeLanes = true,
): Promise<boolean> {
  const from = safeInteger.parse(fromMs);
  const until = safeInteger.parse(untilMs);
  if (until <= from) throw new Error('Usage range must be increasing');
  // Refuse bad input before the connection opens; the body parses again on its own.
  text.parse(nativeThreadId);
  accountRefInput.parse(accountRef);
  workspaceKeyInput.parse(workspaceKey);
  const db = await store.ready();
  return readHasWorkspaceCodexRun(
    db,
    workspaceKey,
    nativeThreadId,
    accountRef,
    from,
    until,
    includeLanes,
  );
}

/** Synchronous body of `hasWorkspaceCodexRun`. */
export function readHasWorkspaceCodexRun(
  db: UsageDb,
  workspaceKey: string,
  nativeThreadId: string,
  accountRef: string,
  fromMs: number,
  untilMs: number,
  includeLanes = true,
): boolean {
  const [workspace, from, until] = codexScopeArgs(
    workspaceKey,
    fromMs,
    untilMs,
  );
  if (until <= from) throw new Error('Usage range must be increasing');
  const thread = text.parse(nativeThreadId);
  const account = accountRefInput.parse(accountRef);
  const checkpointSql = `SELECT 1 AS present ${CODEX_TURN_FROM_SQL}
    WHERE ${CODEX_CHECKPOINT_WHERE_SQL}
      AND ${CHECKPOINT_THREAD_SQL} = ? AND ${CODEX_ACCOUNT_SQL} = ?`;
  const laneSql = `SELECT 1 AS present ${CODEX_TURN_FROM_SQL}
    WHERE ${CODEX_LANE_WHERE_SQL}
      AND ${LANE_THREAD_SQL} = ? AND ${CODEX_ACCOUNT_SQL} = ?`;
  const args = [workspace, from, until, thread, account];
  const row: unknown = includeLanes
    ? db
        .prepare(`${checkpointSql} UNION ALL ${laneSql} LIMIT 1`)
        .get(...args, ...args)
    : db.prepare(`${checkpointSql} LIMIT 1`).get(...args);
  return row !== undefined;
}

/**
 * Every Codex thread's ownership evidence in one workspace and range, read
 * synchronously on `db`. Each part uses the same predicate as its per-thread
 * read (`readHasWorkspaceCodexRun(..., false)`, `readCodexLaneWindows`,
 * `readCodexReplayCounts`), so a lookup in the result equals those reads on
 * the same database state. Run it inside the caller's read transaction to tie
 * it to other reads.
 */
export type MutableCodexOwnershipEvidence = Map<
  string,
  Map<
    string,
    {
      checkpoint: boolean;
      laneWindows: CodexLaneWindow[];
      replayCounts: Map<number, number>;
    }
  >
>;

/** Merge one slice's Codex ownership evidence into `target`. */
export function mergeCodexOwnershipEvidence(
  target: MutableCodexOwnershipEvidence,
  slice: CodexOwnershipEvidence,
): void {
  for (const [account, byThread] of slice) {
    let targetThreads = target.get(account);
    if (!targetThreads) {
      targetThreads = new Map();
      target.set(account, targetThreads);
    }
    for (const [thread, evidence] of byThread) {
      let existing = targetThreads.get(thread);
      if (!existing) {
        existing = {
          checkpoint: false,
          laneWindows: [],
          replayCounts: new Map(),
        };
        targetThreads.set(thread, existing);
      }
      if (evidence.checkpoint) existing.checkpoint = true;
      for (const win of evidence.laneWindows) existing.laneWindows.push(win);
      for (const [time, count] of evidence.replayCounts) {
        existing.replayCounts.set(
          time,
          (existing.replayCounts.get(time) ?? 0) + count,
        );
      }
    }
  }
}

const codexEvidenceRowSchema = z.object({
  producer: z.enum(['codex-checkpoint', 'cli-lane', 'transcript-replay']),
  thread: z.string().nullable(),
  account: z.string(),
  startMs: safeInteger.nullable(),
  endMs: safeInteger.nullable(),
  occurredAtMs: safeInteger,
});

export function readCodexOwnershipEvidence(
  db: UsageDb,
  workspaceKey: string,
  fromMs: number,
  untilMs: number,
): CodexOwnershipEvidence {
  const [scope, from, until] = codexScopeArgs(workspaceKey, fromMs, untilMs);
  if (until <= from) throw new Error('Usage range must be increasing');
  const threads: MutableCodexOwnershipEvidence = new Map();
  const entry = (account: string, thread: string) => {
    let byThread = threads.get(account);
    if (!byThread) {
      byThread = new Map();
      threads.set(account, byThread);
    }
    let evidence = byThread.get(thread);
    if (!evidence) {
      evidence = {
        checkpoint: false,
        laneWindows: [],
        replayCounts: new Map(),
      };
      byThread.set(thread, evidence);
    }
    return evidence;
  };
  // Single workspace-indexed scan covering checkpoints, CLI lanes and replays.
  // Materializing ws_turns + codex_candidates ensures overlappingLiveUsageSql
  // only evaluates on Codex replay rows inside this workspace and range.
  const rows = db
    .prepare(
      `WITH ${workspaceTurnsCteSql(false)},
    codex_candidates AS MATERIALIZED (
      SELECT t.rowid AS turn_rowid
      FROM ws_turns w
      JOIN session_usage_turns t ON t.rowid = w.turn_rowid
      WHERE t.producer = 'codex-checkpoint'
        OR (t.producer IN ('cli-lane', 'transcript-replay') AND ${canonicalProviderSql('t')} = 'openai-codex')
    )
    SELECT t.producer,
      CASE t.producer
        WHEN 'codex-checkpoint' THEN ${CHECKPOINT_THREAD_SQL}
        WHEN 'cli-lane' THEN ${LANE_THREAD_SQL}
        ELSE ${REPLAY_THREAD_SQL}
      END AS thread,
      ${CODEX_ACCOUNT_SQL} AS account,
      t.coverage_start_ms AS startMs,
      t.coverage_end_ms AS endMs,
      t.occurred_at_ms AS occurredAtMs
    FROM codex_candidates c
    JOIN session_usage_turns t ON t.rowid = c.turn_rowid
    LEFT JOIN session_usage_turn_accounts a
      ON a.session_id = t.session_id AND a.producer = t.producer AND a.event_key = t.event_key
    WHERE ${nonOverlappingReplaySql('t')}`,
    )
    .all(...workspaceTurnsArgs(scope, from, until));
  const keySchema = z.object({ thread: text, account: accountRefInput });
  for (const rawRow of rows) {
    const row = codexEvidenceRowSchema.parse(rawRow);
    if (row.thread === null) continue;
    const key = keySchema.safeParse({
      thread: row.thread,
      account: row.account,
    });
    if (!key.success) continue;
    const target = entry(key.data.account, key.data.thread);
    if (row.producer === 'codex-checkpoint') {
      target.checkpoint = true;
    } else if (row.producer === 'cli-lane') {
      target.laneWindows.push({ startMs: row.startMs, endMs: row.endMs });
    } else {
      target.replayCounts.set(
        row.occurredAtMs,
        (target.replayCounts.get(row.occurredAtMs) ?? 0) + 1,
      );
    }
  }
  return threads;
}

/**
 * True when the ledger already holds this OpenCode turn: a billable row, live
 * or imported, with the same native session id and turn time. Matching both
 * sources keeps a live tail read from counting a turn the import stored.
 * Led by `idx_session_usage_native_thread` (native_thread_id, occurred_at_ms).
 */
export async function hasWorkspaceOpenCodeTurn(
  store: UsageStore,
  workspaceKey: string,
  sessionId: string,
  timestampMs: number,
  fromMs: number,
  untilMs: number,
): Promise<boolean> {
  const from = safeInteger.parse(fromMs);
  const until = safeInteger.parse(untilMs);
  const timestamp = safeInteger.parse(timestampMs);
  if (from >= until || timestamp < from || timestamp >= until) return false;
  const nativeId = text.parse(sessionId);
  const workspace = workspaceKeyInput.parse(workspaceKey);
  const db = await store.ready();
  return (
    db
      .prepare(
        `SELECT 1 FROM session_usage_turns t
    LEFT JOIN sessions s ON s.session_id = t.session_id
    WHERE t.native_thread_id = ? AND t.occurred_at_ms = ?
      AND t.billable = 1 AND ${canonicalProviderSql('t')} = 'opencode'
      AND COALESCE(s.ledger_workspace_key, t.workspace_key) = ?
      AND (t.input_tokens IS NOT NULL OR t.output_tokens IS NOT NULL
        OR t.cache_read_tokens IS NOT NULL OR t.cache_write_tokens IS NOT NULL)
    LIMIT 1`,
      )
      .get(nativeId, timestamp, workspace) !== undefined
  );
}
