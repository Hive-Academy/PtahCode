import { z } from 'zod';
import {
  analyticsCostSql, analyticsInputSql, billableAnalyticsUsageSql, joinOverridesSql, overridesSql, replayExclusionArg,
  replayExclusionSql, safeInteger, text, workspaceKeyInput,
  type AnalyticsUsageOverride, type UsageReadFilter, type UsageStore,
} from './usage-analytics-sql';
import { worktreePathKeySql } from './worktree-path-key';

/** Repository-identity reads and writes, and the per-repository usage totals. */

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

/** Scan by row ID so an unresolved path is not retried in the same pass. */
export async function getUnresolvedRepositoryUsagePage(
  store: UsageStore, afterRowId: number, limit = 200): Promise<UnresolvedRepositoryUsageRow[]> {
  const db = await store.ready();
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

export async function markRepositoryUsageUnresolved(
  store: UsageStore, rowIds: readonly number[]): Promise<void> {
  if (rowIds.length === 0) return;
  const db = await store.ready();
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

export async function setRepositoryUsageIdentity(
  store: UsageStore, rows: readonly { rowId: number; repositoryId: string; worktreePath: string }[]): Promise<number> {
  if (rows.length === 0) return 0;
  const db = await store.ready();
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

export async function getRepositoryUsageTotals(
  store: UsageStore,
  repositoryId: string, fromMs: number, untilMs: number,
  overrides: readonly AnalyticsUsageOverride[] = [], filter: UsageReadFilter = {},
): Promise<RepositoryUsageTotals> {
  const db = await store.ready();
  const scope = text.parse(repositoryId);
  const from = safeInteger.parse(fromMs);
  const until = safeInteger.parse(untilMs);
  if (until <= from) throw new Error('Usage range must be increasing');
  const excluded = replayExclusionArg(filter);
  const row: unknown = db.prepare(`WITH ${overridesSql}
     SELECT COALESCE(SUM(${analyticsInputSql}),0) AS inputTokens,
    COALESCE(SUM(output_tokens),0) AS outputTokens,
    COALESCE(SUM(cache_read_tokens),0) AS cacheReadTokens,
    COALESCE(SUM(cache_write_tokens),0) AS cacheWriteTokens,
     SUM(${analyticsCostSql}) AS knownCostMicroUsd,
    COALESCE(MAX(input_tokens IS NULL OR output_tokens IS NULL OR cache_read_tokens IS NULL OR cache_write_tokens IS NULL),0) AS hasUnknownTokens
     FROM session_usage_turns t ${joinOverridesSql}
     WHERE repository_id = ? AND ${billableAnalyticsUsageSql('t')} AND ${replayExclusionSql('t')}
     AND occurred_at_ms >= ? AND occurred_at_ms < ?`).get(JSON.stringify(overrides), scope, excluded, from, until);
  const totals = z.object({ inputTokens: safeInteger, outputTokens: safeInteger,
    cacheReadTokens: safeInteger, cacheWriteTokens: safeInteger,
    knownCostMicroUsd: safeInteger.nullable(), hasUnknownTokens: z.number().int().min(0).max(1) }).parse(row);
  // One path per worktree key; the display spelling matches getRepositoryWorktreeTotals.
  const paths: unknown[] = db.prepare(`SELECT MIN(t.worktree_path) AS path FROM session_usage_turns t
    WHERE t.repository_id = ? AND ${billableAnalyticsUsageSql('t')} AND ${replayExclusionSql('t')}
    AND t.worktree_path IS NOT NULL AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?
    GROUP BY ${worktreePathKeySql('t.worktree_path')} ORDER BY path`).all(scope, excluded, from, until);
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
export async function getRepositoryWorktreeTotals(
  store: UsageStore,
  repositoryId: string, fromMs: number, untilMs: number,
  overrides: readonly AnalyticsUsageOverride[], signal?: AbortSignal, filter: UsageReadFilter = {},
): Promise<RepositoryWorktreeTotals> {
  const scope = text.parse(repositoryId);
  const excluded = replayExclusionArg(filter);
  const from = safeInteger.parse(fromMs);
  const until = safeInteger.parse(untilMs);
  if (until <= from) throw new Error('Usage range must be increasing');
  signal?.throwIfAborted();
  const db = await store.ready();
  signal?.throwIfAborted();
  const scopedRowsSql = `FROM session_usage_turns t ${joinOverridesSql}
    WHERE t.repository_id = ? AND ${billableAnalyticsUsageSql('t')} AND ${replayExclusionSql('t')}
      AND t.worktree_path IS NOT NULL AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?`;
  const keySql = worktreePathKeySql('t.worktree_path');
  const args = [JSON.stringify(overrides), scope, excluded, from, until];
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
export async function getWorkspaceRepositoryIds(
  store: UsageStore, workspaceKey: string, fromMs: number, untilMs: number): Promise<string[]> {
  const db = await store.ready();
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
