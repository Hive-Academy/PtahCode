import { setImmediate as yieldImmediate } from 'node:timers/promises';
import { z } from 'zod';
import {
  analyticsCostSql, analyticsInputSql, compareBinary, joinOverridesSql, nonOverlappingReplaySql, overridesSql,
  replayExclusionArg, replayExclusionSql, safeInteger, text, timeChunks, workspaceKeyInput, workspaceTurnsArgs,
  workspaceTurnsCteSql,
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

const repoTotalsRowSchema = z.object({
  pathKey: text.nullable(),
  path: text.nullable(),
  inputTokens: safeInteger,
  outputTokens: safeInteger,
  cacheReadTokens: safeInteger,
  cacheWriteTokens: safeInteger,
  knownCostMicroUsd: safeInteger.nullable(),
  hasUnknownTokens: z.number().int().min(0).max(1),
});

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
  const hasOverrides = overrides.length > 0;
  const overridesJson = hasOverrides ? JSON.stringify(overrides) : null;
  const ctePrefix = hasOverrides ? `WITH ${overridesSql}, ` : 'WITH ';
  const joinOverrides = hasOverrides ? joinOverridesSql : '';
  const costExpr = hasOverrides ? analyticsCostSql : 't.known_cost_micro_usd';
  const keySql = worktreePathKeySql('t.worktree_path');
  const chunkSql = `${ctePrefix}repo_turns AS MATERIALIZED (
      SELECT t.rowid AS turn_rowid
      FROM session_usage_turns t
      WHERE t.repository_id = ? AND t.billable = 1
        AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?
        AND ${replayExclusionSql('t')}
    )
    SELECT CASE WHEN t.worktree_path IS NULL THEN NULL ELSE ${keySql} END AS pathKey,
      MIN(t.worktree_path) AS path,
      COALESCE(SUM(${analyticsInputSql}),0) AS inputTokens,
      COALESCE(SUM(t.output_tokens),0) AS outputTokens,
      COALESCE(SUM(t.cache_read_tokens),0) AS cacheReadTokens,
      COALESCE(SUM(t.cache_write_tokens),0) AS cacheWriteTokens,
      SUM(${costExpr}) AS knownCostMicroUsd,
      COALESCE(MAX(t.input_tokens IS NULL OR t.output_tokens IS NULL OR t.cache_read_tokens IS NULL OR t.cache_write_tokens IS NULL),0) AS hasUnknownTokens
    FROM repo_turns r
    JOIN session_usage_turns t ON t.rowid = r.turn_rowid
    ${joinOverrides}
    WHERE ${nonOverlappingReplaySql('t')}
    GROUP BY pathKey`;

  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let knownCostMicroUsd: number | null = null;
  let hasUnknownTokens = false;
  const minPathByKey = new Map<string, string>();
  const chunks = timeChunks(from, until);

  for (let i = 0; i < chunks.length; i++) {
    const [chunkFrom, chunkUntil] = chunks[i];
    const args = [...(overridesJson !== null ? [overridesJson] : []), scope, chunkFrom, chunkUntil, excluded];
    const rows: unknown[] = db.prepare(chunkSql).all(...args);
    for (const rawRow of rows) {
      const row = repoTotalsRowSchema.parse(rawRow);
      inputTokens += row.inputTokens;
      outputTokens += row.outputTokens;
      cacheReadTokens += row.cacheReadTokens;
      cacheWriteTokens += row.cacheWriteTokens;
      if (row.knownCostMicroUsd !== null) {
        knownCostMicroUsd = (knownCostMicroUsd ?? 0) + row.knownCostMicroUsd;
      }
      if (row.hasUnknownTokens === 1) hasUnknownTokens = true;
      if (row.pathKey !== null && row.path !== null) {
        const prior = minPathByKey.get(row.pathKey);
        if (prior === undefined || compareBinary(row.path, prior) < 0) {
          minPathByKey.set(row.pathKey, row.path);
        }
      }
    }
    if (i + 1 < chunks.length) await yieldImmediate();
  }

  return {
    repositoryId: scope,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    knownCostMicroUsd,
    hasUnknownTokens,
    worktreePaths: [...minPathByKey.values()].sort(compareBinary),
  };
}

/**
 * Per-worktree totals of one repository, grouped by `worktreePathKey`.
 * Priced worktrees come first by cost, then by tokens. Reads run in bounded
 * UTC-day slices with `setImmediate` yields between slices, checking `signal`
 * before each slice; an abort throws the signal's reason.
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
  const hasOverrides = overrides.length > 0;
  const overridesJson = hasOverrides ? JSON.stringify(overrides) : null;
  const ctePrefix = hasOverrides ? `WITH ${overridesSql}, ` : 'WITH ';
  const joinOverrides = hasOverrides ? joinOverridesSql : '';
  const costExpr = hasOverrides ? analyticsCostSql : 't.known_cost_micro_usd';
  const keySql = worktreePathKeySql('t.worktree_path');
  const chunkSql = `${ctePrefix}repo_turns AS MATERIALIZED (
      SELECT t.rowid AS turn_rowid
      FROM session_usage_turns t
      WHERE t.repository_id = ? AND t.billable = 1
        AND t.worktree_path IS NOT NULL
        AND t.occurred_at_ms >= ? AND t.occurred_at_ms < ?
        AND ${replayExclusionSql('t')}
    )
    SELECT ${keySql} AS pathKey, MIN(t.worktree_path) AS path,
      COALESCE(SUM(${analyticsInputSql}),0) AS inputTokens,
      COALESCE(SUM(t.output_tokens),0) AS outputTokens,
      COALESCE(SUM(t.cache_read_tokens),0) AS cacheReadTokens,
      COALESCE(SUM(t.cache_write_tokens),0) AS cacheWriteTokens,
      SUM(${costExpr}) AS knownCostMicroUsd,
      COALESCE(MAX(t.input_tokens IS NULL OR t.output_tokens IS NULL
        OR t.cache_read_tokens IS NULL OR t.cache_write_tokens IS NULL),0) AS hasUnknownTokens
    FROM repo_turns r
    JOIN session_usage_turns t ON t.rowid = r.turn_rowid
    ${joinOverrides}
    WHERE ${nonOverlappingReplaySql('t')}
    GROUP BY pathKey`;

  const rowSchema = z.object({
    pathKey: text,
    path: text,
    inputTokens: safeInteger,
    outputTokens: safeInteger,
    cacheReadTokens: safeInteger,
    cacheWriteTokens: safeInteger,
    knownCostMicroUsd: safeInteger.nullable(),
    hasUnknownTokens: z.number().int().min(0).max(1),
  });

  const byKey = new Map<string, RepositoryWorktreeUsage & { pathKey: string }>();
  const chunks = timeChunks(from, until);
  for (let i = 0; i < chunks.length; i++) {
    signal?.throwIfAborted();
    const [chunkFrom, chunkUntil] = chunks[i];
    const args = [...(overridesJson !== null ? [overridesJson] : []), scope, chunkFrom, chunkUntil, excluded];
    const rows: unknown[] = db.prepare(chunkSql).all(...args);
    for (const rawRow of rows) {
      const usage = rowSchema.parse(rawRow);
      const existing = byKey.get(usage.pathKey);
      if (!existing) {
        byKey.set(usage.pathKey, {
          pathKey: usage.pathKey,
          path: usage.path,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cacheReadTokens: usage.cacheReadTokens,
          cacheWriteTokens: usage.cacheWriteTokens,
          knownCostMicroUsd: usage.knownCostMicroUsd,
          hasUnknownTokens: usage.hasUnknownTokens === 1,
        });
      } else {
        if (compareBinary(usage.path, existing.path) < 0) existing.path = usage.path;
        existing.inputTokens += usage.inputTokens;
        existing.outputTokens += usage.outputTokens;
        existing.cacheReadTokens += usage.cacheReadTokens;
        existing.cacheWriteTokens += usage.cacheWriteTokens;
        if (usage.knownCostMicroUsd !== null) {
          existing.knownCostMicroUsd = (existing.knownCostMicroUsd ?? 0) + usage.knownCostMicroUsd;
        }
        if (usage.hasUnknownTokens === 1) existing.hasUnknownTokens = true;
      }
    }
    if (i + 1 < chunks.length) await yieldImmediate();
  }
  signal?.throwIfAborted();

  const sorted = [...byKey.values()].sort((a, b) => {
    const aNull = a.knownCostMicroUsd === null ? 1 : 0;
    const bNull = b.knownCostMicroUsd === null ? 1 : 0;
    if (aNull !== bNull) return aNull - bNull;
    if (a.knownCostMicroUsd !== b.knownCostMicroUsd) {
      return (b.knownCostMicroUsd ?? 0) - (a.knownCostMicroUsd ?? 0);
    }
    const tokensA = a.inputTokens + a.outputTokens + a.cacheReadTokens + a.cacheWriteTokens;
    const tokensB = b.inputTokens + b.outputTokens + b.cacheReadTokens + b.cacheWriteTokens;
    if (tokensA !== tokensB) return tokensB - tokensA;
    return compareBinary(a.pathKey, b.pathKey);
  });

  return {
    total: byKey.size,
    rows: sorted.slice(0, REPOSITORY_WORKTREE_LIMIT).map(({ pathKey: _pathKey, ...usage }) => usage),
  };
}

/** Repository identities observed in one workspace/window, capped for the RPC payload. */
export async function getWorkspaceRepositoryIds(
  store: UsageStore, workspaceKey: string, fromMs: number, untilMs: number): Promise<string[]> {
  const db = await store.ready();
  const scope = workspaceKeyInput.parse(workspaceKey);
  const from = safeInteger.parse(fromMs);
  const until = safeInteger.parse(untilMs);
  if (until <= from) throw new Error('Usage range must be increasing');
  const seen = new Set<string>();
  const chunks = timeChunks(from, until);
  const chunkSql = `WITH ${workspaceTurnsCteSql(false)}
    SELECT DISTINCT t.repository_id AS repositoryId
    FROM ws_turns w
    JOIN session_usage_turns t ON t.rowid = w.turn_rowid
    WHERE t.repository_id IS NOT NULL AND ${nonOverlappingReplaySql('t')}`;
  for (let i = 0; i < chunks.length; i++) {
    const [chunkFrom, chunkUntil] = chunks[i];
    const rows: unknown[] = db.prepare(chunkSql).all(...workspaceTurnsArgs(scope, chunkFrom, chunkUntil));
    for (const row of rows) {
      seen.add(z.object({ repositoryId: text }).parse(row).repositoryId);
    }
    if (i + 1 < chunks.length) await yieldImmediate();
  }
  return [...seen].sort(compareBinary).slice(0, 100);
}
