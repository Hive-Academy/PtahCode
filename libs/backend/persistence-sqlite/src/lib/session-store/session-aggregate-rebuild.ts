import { z } from 'zod';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { preparedStatement } from './prepared-statement-cache';
import { safeInteger } from './usage-analytics-sql';

export const statsRowSchema = z.object({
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

const REBUILD_SESSION_STATS_SQL = `INSERT INTO session_stats (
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
    missing_reason = excluded.missing_reason`;

// A demoted session can be left with no billable row, which the upsert above
// skips (HAVING); this resets its totals from the rows that remain billable.
const RESET_DEMOTED_TOTALS_SQL = `UPDATE session_stats SET
  input_tokens = COALESCE((SELECT SUM(input_tokens) FROM session_usage_turns WHERE session_id = ? AND billable = 1), 0),
  output_tokens = COALESCE((SELECT SUM(output_tokens) FROM session_usage_turns WHERE session_id = ? AND billable = 1), 0),
  cache_read_tokens = COALESCE((SELECT SUM(cache_read_tokens) FROM session_usage_turns WHERE session_id = ? AND billable = 1), 0),
  cache_write_tokens = COALESCE((SELECT SUM(cache_write_tokens) FROM session_usage_turns WHERE session_id = ? AND billable = 1), 0),
  known_cost_micro_usd = (SELECT SUM(known_cost_micro_usd) FROM session_usage_turns WHERE session_id = ? AND billable = 1),
  has_unpriced = COALESCE((SELECT MAX(known_cost_micro_usd IS NULL OR (cost_authority <> 'provider-reported' AND (input_tokens IS NULL OR output_tokens IS NULL OR cache_read_tokens IS NULL OR cache_write_tokens IS NULL)))
    FROM session_usage_turns WHERE session_id = ? AND billable = 1), 0)
  WHERE session_id = ?`;

const SESSION_STATS_ROW_SQL = 'SELECT * FROM session_stats WHERE session_id = ?';

const SESSION_CAPTURE_BOUNDS_SQL = `SELECT COALESCE(s.ledger_workspace_key, MAX(t.workspace_key)) AS workspace_key,
  MIN(t.occurred_at_ms) AS first_at, MAX(t.occurred_at_ms) AS last_at,
  MIN(CASE WHEN t.source = 'live' THEN t.occurred_at_ms END) AS live_first_at,
  MAX(CASE WHEN t.source = 'live' THEN t.occurred_at_ms END) AS live_last_at
  FROM session_usage_turns t LEFT JOIN sessions s ON s.session_id = t.session_id
  WHERE t.session_id = ? AND t.billable = 1`;

// The live bounds widen only from live rows; replay leaves them as they were.
// Multi-argument MIN/MAX return NULL on any NULL argument, so each side falls
// back to the other before comparing.
const WIDEN_COVERAGE_SQL = `INSERT INTO session_usage_coverage (workspace_key, first_captured_at_ms, last_captured_at_ms,
  live_first_captured_at_ms, live_last_captured_at_ms)
  VALUES (?, ?, ?, ?, ?) ON CONFLICT (workspace_key) DO UPDATE SET
  first_captured_at_ms = MIN(first_captured_at_ms, excluded.first_captured_at_ms),
  last_captured_at_ms = MAX(last_captured_at_ms, excluded.last_captured_at_ms),
  live_first_captured_at_ms = MIN(COALESCE(live_first_captured_at_ms, excluded.live_first_captured_at_ms),
    COALESCE(excluded.live_first_captured_at_ms, live_first_captured_at_ms)),
  live_last_captured_at_ms = MAX(COALESCE(live_last_captured_at_ms, excluded.live_last_captured_at_ms),
    COALESCE(excluded.live_last_captured_at_ms, live_last_captured_at_ms))`;

interface CaptureBounds {
  workspace_key: string | null;
  first_at: number | null;
  last_at: number | null;
  live_first_at: number | null;
  live_last_at: number | null;
}

/**
 * The sessions one write transaction touched. Every accepted event records its
 * own session and the sessions its demotions changed; `rebuild` then derives
 * each session's aggregate and workspace coverage once, from the rows as the
 * transaction leaves them, instead of once per event.
 */
export class SessionAggregateBatch {
  /** Session → provider id of the last event that touched it (the per-event upsert wrote that id). */
  private readonly providerBySession = new Map<string, string>();
  private readonly demotedSessions = new Set<string>();
  private readonly eventSessions = new Set<string>();

  touch(eventSessionId: string, providerId: string, demotedSessionIds: readonly string[]): void {
    this.eventSessions.add(eventSessionId);
    for (const sessionId of [eventSessionId, ...demotedSessionIds]) {
      this.providerBySession.delete(sessionId);
      this.providerBySession.set(sessionId, providerId);
    }
    for (const sessionId of demotedSessionIds) this.demotedSessions.add(sessionId);
  }

  /** The sessions whose aggregate `rebuild` writes, in last-touched order. */
  get touchedSessionIds(): readonly string[] {
    return [...this.providerBySession.keys()];
  }

  rebuild(db: Pick<SqliteDatabase, 'prepare'>): void {
    const nowMs = Date.now();
    const upsert = preparedStatement(db, REBUILD_SESSION_STATS_SQL);
    for (const [sessionId, providerId] of this.providerBySession) upsert.run(sessionId, providerId, nowMs, sessionId);
    const reset = preparedStatement(db, RESET_DEMOTED_TOTALS_SQL);
    for (const sessionId of this.demotedSessions) {
      reset.run(sessionId, sessionId, sessionId, sessionId, sessionId, sessionId, sessionId);
    }
    const statsRow = preparedStatement(db, SESSION_STATS_ROW_SQL);
    const bounds = preparedStatement(db, SESSION_CAPTURE_BOUNDS_SQL);
    const widen = preparedStatement(db, WIDEN_COVERAGE_SQL);
    for (const sessionId of this.eventSessions) {
      const stats = statsRow.get(sessionId);
      if (stats !== undefined) statsRowSchema.parse(stats);
      const capture = bounds.get(sessionId) as CaptureBounds;
      if (capture.workspace_key !== null && capture.first_at !== null && capture.last_at !== null) {
        widen.run(capture.workspace_key, capture.first_at, capture.last_at, capture.live_first_at, capture.live_last_at);
      }
    }
  }
}
