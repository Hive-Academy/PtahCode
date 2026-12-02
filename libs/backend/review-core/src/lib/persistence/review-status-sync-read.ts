import type { SqliteDatabase } from '@ptah-extension/persistence-sqlite';
import { ReviewStatusSyncSchema, ReviewStatusSyncStateSchema, type ReviewStatusSync, type ReviewStatusSyncKind } from '@ptah-extension/review-contracts';
import { statusRow } from './sqlite-review.repository';

/** Pattern redaction for host text bound for the renderer (tokens, auth headers, key=value secrets). */
export const redactReviewText = (value: string): string => value
  .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,})\b/g, '[REDACTED]')
  .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/-]+=*/gi, '[REDACTED]')
  .replace(/\b(authorization|x-api-key|api[_-]?key|access[_-]?token|secret|password)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]');

export function classifyStatusSyncKind(summary: string | null): ReviewStatusSyncKind | null {
  if (summary === null) return null;
  if (summary.startsWith('Superseded attempt')) return 'superseded';
  if (['GitHub bot authentication failed', 'GitHub bot token is unavailable', 'GitHub bot token cannot access'].some((prefix) => summary.startsWith(prefix))) return 'auth';
  if (summary.startsWith('GitHub requests are deferred')) return 'rate-limit';
  if (summary.startsWith('GitHub status request timed out')) return 'timeout';
  return 'other';
}

/** An out-of-range stored retry time reads as unknown instead of throwing from toISOString(). */
const retryIso = (value: number | null): string | null => {
  if (value === null) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

/** Reads the row for the attempt's current generation and head, like getStatusSync. Database errors propagate like
 * the other review_status_sync reads; a malformed row reads as absent. */
export function readReviewStatusSync(db: SqliteDatabase, attemptId: string): ReviewStatusSync | undefined {
  const parsed = statusRow.safeParse(db.prepare(`SELECT s.* FROM review_status_sync s JOIN review_attempts a ON a.attempt_id = s.attempt_id
    WHERE s.attempt_id = ? AND s.generation = a.generation AND s.target_head_sha = a.head_sha`).get(attemptId));
  if (!parsed.success) return undefined;
  const row = parsed.data;
  const synced = ReviewStatusSyncStateSchema.safeParse(row.synced_state);
  const error = typeof row.error_summary === 'string' ? redactReviewText(row.error_summary).slice(0, 300) : null;
  const result = ReviewStatusSyncSchema.safeParse({ state: row.state, description: row.description, syncedState: synced.success ? synced.data : null,
    pending: row.sync_pending === 1, retryAt: retryIso(row.retry_at), error, kind: classifyStatusSyncKind(row.error_summary) });
  return result.success ? result.data : undefined;
}
