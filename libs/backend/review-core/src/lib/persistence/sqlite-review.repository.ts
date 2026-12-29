import { randomUUID } from 'node:crypto';
import { inject, injectable } from 'tsyringe';
import { ulid } from 'ulid';
import { z } from 'zod';
import { DEFAULT_MAX_CONCURRENT_PRS, MaxConcurrentPrsSchema, RepoIdentitySchema, ShaSchema, type RepoIdentity } from '@ptah-extension/review-contracts';
import { PERSISTENCE_TOKENS, SqliteConnectionService } from '@ptah-extension/persistence-sqlite';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import type {
  IReviewMentionQueueRepository, ReviewMentionDecision, ReviewMentionDecisionResult, ReviewMentionScanState,
  ReviewQueueAttempt, ReviewQueueClaim, ReviewQueueHead, ReviewReconciledAttempt, ReviewReleaseStatus, ReviewReleaseOptions,
  ReviewRequeueOptions, ReviewRequeueResult,
} from '../review-queue.service';
import type { IReviewRepository, ReviewAttemptRecord, ReviewStageRecord, ReviewStatusSyncRecord } from './review-repository.interface';
import { sanitizeReviewFailureMessage } from '../review-failure-sanitizer';
import { NON_RETRYABLE_REVIEW_FAILURE_CODES } from '../review-failure-retry';
import type { ReviewLaneUse } from '../lanes/review-lane.runner';
import type { ReviewLaneRunUsage } from '../lanes/review-lane-usage';
import { beginLaneRun, mergeLaneRun, parseStageLaneDocument, type ReviewStageLaneDocument } from './review-stage-lane-record';

const UPSERT_CHECKPOINT = `INSERT INTO review_stages (attempt_id, stage, ordinal, state, outcome) VALUES (?, ?, ?, 'completed', ?)
      ON CONFLICT(attempt_id, stage, ordinal) DO UPDATE SET state = 'completed', outcome = excluded.outcome`;

const attemptRow = z.object({ attempt_id: z.string(), repo_id: z.string(), pr_number: z.number(), head_sha: z.string(),
  attempt_number: z.number(), trigger: z.enum(['automatic', 'manual']), state: z.enum(['queued', 'running', 'completed', 'failed', 'cancelled', 'interrupted']),
  queued_at: z.number(), started_at: z.number().nullable(), ended_at: z.number().nullable(), lease_owner: z.string().nullable(), lease_expires_at: z.number().nullable(),
  owner: z.string(), name: z.string(), dry_run: z.number().int(), mention_attempt_id: z.string().nullable(),
  first_queued_at: z.number(), due_at: z.number().nullable(), auto_requeue_count: z.number(),
  generation: z.number(), target_generation: z.number(), target_head_sha: z.string().nullable(),
  failure_code: z.string().nullable(), retry_disposition: z.literal('terminal').nullable() });
const stageRow = z.object({ attempt_id: z.string(), stage: z.string(), ordinal: z.number(),
  state: z.enum(['queued', 'running', 'completed', 'failed', 'interrupted', 'skipped']),
  started_at: z.number().nullable(), ended_at: z.number().nullable(), outcome: z.string().nullable(), error_summary: z.string().nullable(),
  artifact_hash: z.string().nullable(), artifact_path: z.string().nullable() });
const countRow = z.object({ count: z.number() });
const mentionStateRow = z.object({
  mention_enabled_at: z.number().int(),
  watermark_at: z.number().int().nullable(),
  mode: z.enum(['dry_run', 'live']),
});
const receiptIdRow = z.object({ comment_id: z.number().int() });
const iso = (value: number | null): string | null => value === null ? null : new Date(value).toISOString();
const ms = (value: string): number => { const result = Date.parse(value); if (!Number.isFinite(result)) throw new Error('Invalid review timestamp'); return result; };
const repoId = (head: ReviewQueueHead): string => `${head.repo.owner.toLowerCase()}/${head.repo.name.toLowerCase()}`;
const SELECT_ATTEMPT = `SELECT a.*, r.owner, r.name, m.attempt_id AS mention_attempt_id
  FROM review_attempts a JOIN review_repositories r ON r.repo_id = a.repo_id
  LEFT JOIN review_mention_receipts m ON m.attempt_id = a.attempt_id`;

export function projectReviewTrigger(stored: 'automatic' | 'manual', mentionAttemptId: string | null): ReviewQueueAttempt['trigger'] {
  if (mentionAttemptId !== null) return 'mention';
  return stored === 'automatic' ? 'poll' : 'manual';
}
// Both the claim and the position query use this eligible queue, independent of available capacity.
export const ELIGIBLE_REVIEW_QUEUE = `a.state = 'queued' AND a.retry_disposition IS NULL
  AND (a.due_at IS NULL OR a.due_at <= @now) AND a.generation = a.target_generation
  AND EXISTS (SELECT 1 FROM review_heads h WHERE h.repo_id = a.repo_id AND h.pr_number = a.pr_number
    AND h.head_sha = a.head_sha AND h.state = 'active' AND h.draft = 0)
  AND NOT EXISTS (SELECT 1 FROM review_attempts running WHERE running.repo_id = a.repo_id
    AND running.pr_number = a.pr_number AND running.state = 'running')`;

const OWNED_GENERATION = `a.attempt_id = @attemptId AND a.state = 'running' AND a.lease_owner = @owner
  AND a.lease_expires_at > @now AND a.generation = a.target_generation
  AND (@generation IS NULL OR a.generation = @generation)`;
const AUTO_REQUEUE_DELAYS_MS = [600_000, 1_800_000];

export const statusRow = z.object({ attempt_id: z.string(), generation: z.number(), target_head_sha: z.string(), machine_id: z.string(), state: z.enum(['pending', 'success', 'failure', 'error']),
  description: z.string(), external_id: z.string().nullable(), sync_pending: z.number(), retry_at: z.number().nullable(), error_summary: z.string().nullable(),
  synced_state: z.string().nullable(), synced_description: z.string().nullable() });
function mapStatus(row: unknown): ReviewStatusSyncRecord {
  const s = statusRow.parse(row);
  return { attemptId: s.attempt_id, generation: s.generation, targetHeadSha: s.target_head_sha, machineId: s.machine_id, state: s.state, description: s.description, externalId: s.external_id,
    syncPending: s.sync_pending === 1, retryAt: iso(s.retry_at), errorSummary: s.error_summary,
    syncedState: s.synced_state, syncedDescription: s.synced_description };
}

@injectable()
export class SqliteReviewRepository implements IReviewRepository, IReviewMentionQueueRepository {
  constructor(
    @inject(PERSISTENCE_TOKENS.SQLITE_CONNECTION) private readonly sqlite: SqliteConnectionService,
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
  ) {}

  async getStatusSync(attemptId: string, generation?: number, targetHeadSha?: string): Promise<ReviewStatusSyncRecord | null> {
    const row = this.sqlite.db.prepare(`SELECT s.* FROM review_status_sync s JOIN review_attempts a ON a.attempt_id = s.attempt_id
      WHERE s.attempt_id = ? AND s.generation = COALESCE(?, a.generation) AND s.target_head_sha = COALESCE(?, a.head_sha)`)
      .get(attemptId, generation ?? null, targetHeadSha ?? null);
    return row ? mapStatus(row) : null;
  }

  async getCurrentAttemptId(repo: RepoIdentity, prNumber: number, headSha: string): Promise<string | null> {
    const valid = RepoIdentitySchema.parse(repo);
    if (!Number.isSafeInteger(prNumber) || prNumber < 1) throw new Error('Invalid PR number');
    const sha = ShaSchema.parse(headSha);
    const row = this.sqlite.db.prepare(`SELECT attempt_id FROM review_attempts
      WHERE repo_id = ? AND pr_number = ? AND head_sha = ? AND (state <> 'queued' OR retry_disposition IS NULL)
      ORDER BY CASE state WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END,
        CASE WHEN state = 'queued' THEN first_queued_at END,
        CASE WHEN state = 'queued' THEN attempt_id END, attempt_number DESC LIMIT 1`).get(`${valid.owner.toLowerCase()}/${valid.name.toLowerCase()}`, prNumber, sha);
    return row ? z.object({ attempt_id: z.string() }).parse(row).attempt_id : null;
  }

  async saveStatusSync(record: ReviewStatusSyncRecord): Promise<void> {
    this.sqlite.db.prepare(`INSERT INTO review_status_sync (attempt_id, generation, target_head_sha, machine_id, state, description, external_id, sync_pending, retry_at,
      error_summary, synced_state, synced_description, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(attempt_id, generation, target_head_sha) DO UPDATE SET state = excluded.state, description = excluded.description,
      external_id = excluded.external_id,
      sync_pending = excluded.sync_pending, retry_at = excluded.retry_at, error_summary = excluded.error_summary,
      synced_state = excluded.synced_state, synced_description = excluded.synced_description, updated_at = excluded.updated_at`)
      .run(record.attemptId, record.generation, record.targetHeadSha, record.machineId, record.state, record.description, record.externalId, Number(record.syncPending),
        record.retryAt ? ms(record.retryAt) : null, record.errorSummary, record.syncedState, record.syncedDescription, Date.now());
  }

  async getPendingStatusSync(now: string): Promise<ReviewStatusSyncRecord[]> {
    return this.sqlite.db.prepare(`SELECT * FROM review_status_sync WHERE sync_pending = 1 AND (retry_at IS NULL OR retry_at <= ?)
      ORDER BY updated_at LIMIT 100`).all(ms(now)).map(mapStatus);
  }

  async getMachineStatusSync(machineId: string): Promise<ReviewStatusSyncRecord[]> {
    return this.sqlite.db.prepare(`SELECT * FROM review_status_sync WHERE machine_id = ? AND state = 'pending'`).all(machineId).map(mapStatus);
  }

  async syncFindingResolution(repo: RepoIdentity, prNumber: number, findingId: string, resolved: boolean): Promise<boolean> {
    RepoIdentitySchema.parse(repo);
    if (!Number.isSafeInteger(prNumber) || prNumber < 1) throw new Error('Invalid PR number');
    const now = Date.now();
    const repoId = `${repo.owner.toLowerCase()}/${repo.name.toLowerCase()}`;
    if (resolved) return this.sqlite.db.prepare(`UPDATE review_findings
      SET status = 'addressed', updated_at = ?, addressed_at = ?
      WHERE finding_id = ? AND repo_id = ? AND pr_number = ? AND status IN ('open', 'reopened')`)
      .run(now, now, findingId, repoId, prNumber).changes === 1;
    return this.sqlite.db.prepare(`UPDATE review_findings
      SET status = 'reopened', updated_at = ?, reopened_at = ?
      WHERE finding_id = ? AND repo_id = ? AND pr_number = ? AND status = 'addressed'`)
      .run(now, now, findingId, repoId, prNumber).changes === 1;
  }

  async getLastReviewedHead(repo: RepoIdentity, prNumber: number): Promise<string | null> {
    RepoIdentitySchema.parse(repo);
    if (!Number.isSafeInteger(prNumber) || prNumber < 1) throw new Error('Invalid PR number');
    const row = this.sqlite.db.prepare(`SELECT head_sha FROM review_attempts
      WHERE repo_id = ? AND pr_number = ? AND state = 'completed' AND result_status = 'succeeded'
      ORDER BY ended_at DESC, attempt_id DESC LIMIT 1`).get(`${repo.owner.toLowerCase()}/${repo.name.toLowerCase()}`, prNumber);
    return row ? z.object({ head_sha: ShaSchema }).parse(row).head_sha : null;
  }

  async getOpenFailures(repo: RepoIdentity, prNumber: number): Promise<Array<{ id: string; path: string }>> {
    RepoIdentitySchema.parse(repo);
    if (!Number.isSafeInteger(prNumber) || prNumber < 1) throw new Error('Invalid PR number');
    return this.sqlite.db.prepare(`SELECT finding_id, path FROM review_findings
      WHERE repo_id = ? AND pr_number = ? AND status IN ('open', 'reopened') ORDER BY created_at LIMIT 1000`)
      .all(`${repo.owner.toLowerCase()}/${repo.name.toLowerCase()}`, prNumber)
      .map((row) => {
        const parsed = z.object({ finding_id: z.string().min(1), path: z.string().min(1) }).parse(row);
        return { id: parsed.finding_id, path: parsed.path };
      });
  }

  async getLastPollAt(repo: RepoIdentity): Promise<number | null> {
    const row = this.sqlite.db.prepare('SELECT last_poll_at FROM review_repositories WHERE repo_id = ?')
      .get(`${repo.owner.toLowerCase()}/${repo.name.toLowerCase()}`);
    return row ? z.object({ last_poll_at: z.number().int().nullable() }).parse(row).last_poll_at : null;
  }

  async recordPoll(repo: RepoIdentity, ok: boolean): Promise<void> {
    const at = Date.now();
    const id = `${repo.owner.toLowerCase()}/${repo.name.toLowerCase()}`;
    const errorCode = ok ? null : 'github-poll-failed';
    this.sqlite.db.transaction(() => {
      this.sqlite.db.prepare(`INSERT INTO review_repositories (repo_id, owner, name, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(repo_id) DO NOTHING`).run(id, repo.owner, repo.name, at, at);
      this.sqlite.db.prepare(`UPDATE review_repositories SET last_poll_at = CASE WHEN ? THEN ? ELSE last_poll_at END,
        poll_status = ?, poll_error = ?, updated_at = ? WHERE repo_id = ?`)
        .run(Number(ok), at, ok ? 'succeeded' : 'failed', errorCode, at, id);
      this.sqlite.db.prepare(`INSERT INTO review_poll_state (repo_id, last_success_at, last_error_at, last_error)
        VALUES (?, ?, ?, ?) ON CONFLICT(repo_id) DO UPDATE SET
          last_success_at = CASE WHEN ? THEN excluded.last_success_at ELSE review_poll_state.last_success_at END,
          last_error_at = CASE WHEN ? THEN review_poll_state.last_error_at ELSE excluded.last_error_at END,
          last_error = excluded.last_error`)
        .run(id, ok ? at : null, ok ? null : at, errorCode, Number(ok), Number(ok));
    })();
  }

  private queueAttempt(row: unknown): ReviewQueueAttempt {
    const a = attemptRow.parse(row);
    return { attemptId: a.attempt_id, repo: RepoIdentitySchema.parse({ owner: a.owner, name: a.name }), prNumber: a.pr_number,
      headSha: a.head_sha, generation: a.generation, firstQueuedAt: new Date(a.first_queued_at).toISOString(),
      trigger: projectReviewTrigger(a.trigger, a.mention_attempt_id), queuedAt: new Date(a.queued_at).toISOString(), dryRun: a.dry_run === 1 };
  }

  async enqueueDiscovered(head: ReviewQueueHead, queuedAt: string, dryRun = true): Promise<ReviewQueueAttempt> {
    return this.enqueue(head, 'automatic', null, queuedAt, dryRun);
  }

  async enqueueManual(head: ReviewQueueHead, attemptId: string, queuedAt: string, dryRun = true): Promise<ReviewQueueAttempt> {
    return this.enqueue(head, 'manual', attemptId, queuedAt, dryRun);
  }

  async getMentionScanState(head: ReviewQueueHead): Promise<ReviewMentionScanState | null> {
    return this.readMentionScanState(head);
  }

  async getMentionReceiptIds(head: ReviewQueueHead, commentIds: readonly number[]): Promise<ReadonlySet<number>> {
    return this.readMentionReceiptIds(head, commentIds);
  }

  async decideMention(decision: ReviewMentionDecision, queuedAt: string): Promise<ReviewMentionDecisionResult> {
    const db = this.sqlite.db;
    const at = ms(queuedAt);
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = this.applyMentionDecision(decision, at);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.inTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  private readMentionScanState(head: ReviewQueueHead): ReviewMentionScanState | null {
    const row = this.sqlite.db.prepare(`SELECT r.mention_enabled_at, c.watermark_at, r.mode
      FROM review_repositories r
      JOIN review_heads h ON h.repo_id = r.repo_id AND h.pr_number = @pr
      LEFT JOIN review_mention_cursors c ON c.repo_id = r.repo_id AND c.pr_number = h.pr_number
      WHERE r.repo_id = @repo AND r.enabled = 1 AND r.mention_enabled_at IS NOT NULL
        AND h.state = 'active' AND h.draft = 0 AND h.head_sha = @sha
        AND EXISTS (SELECT 1 FROM review_operator_settings WHERE id = 1
          AND json_type(settings_json, '$.mentionReviewsEnabled') = 'true')`)
      .get({ repo: repoId(head), pr: head.prNumber, sha: head.headSha });
    if (!row) return null;
    const state = mentionStateRow.parse(row);
    return { enabledAtMs: state.mention_enabled_at, watermarkMs: state.watermark_at, dryRun: state.mode === 'dry_run' };
  }

  private readMentionReceiptIds(head: ReviewQueueHead, commentIds: readonly number[]): Set<number> {
    if (commentIds.length === 0) return new Set();
    const rows = this.sqlite.db.prepare(`SELECT comment_id FROM review_mention_receipts
      WHERE repo_id = ? AND pr_number = ? AND comment_id IN (SELECT value FROM json_each(?))`)
      .all(repoId(head), head.prNumber, JSON.stringify(commentIds));
    return new Set(rows.map((row) => receiptIdRow.parse(row).comment_id));
  }

  /** Called with the immediate write transaction held. */
  private applyMentionDecision(decision: ReviewMentionDecision, at: number): ReviewMentionDecisionResult {
    const { head, expected, candidates } = decision;
    const state = this.readMentionScanState(head);
    if (!state || state.enabledAtMs !== expected.enabledAtMs ||
        state.watermarkMs !== expected.watermarkMs || state.dryRun !== expected.dryRun) {
      return { kind: 'stale' };
    }
    if (decision.kind === 'complete' &&
        (!Number.isSafeInteger(decision.scanStartedAtMs) ||
         decision.scanStartedAtMs < (state.watermarkMs ?? state.enabledAtMs) || decision.scanStartedAtMs > at)) {
      return { kind: 'stale' };
    }

    const db = this.sqlite.db;
    const repo = repoId(head);
    const seen = this.readMentionReceiptIds(head, candidates.map(({ commentId }) => commentId));
    const receipt = db.prepare(`INSERT INTO review_mention_receipts
      (repo_id, pr_number, comment_id, disposition, attempt_id) VALUES (?, ?, ?, ?, ?)`);
    const ordered = [...candidates].sort((a, b) => a.createdAtMs - b.createdAtMs || a.commentId - b.commentId);
    let result: ReviewMentionDecisionResult = { kind: 'consumed' };
    let busy: boolean | undefined;
    for (const candidate of ordered) {
      const { commentId, createdAtMs, disposition } = candidate;
      if (!Number.isSafeInteger(commentId) || commentId < 1 || !Number.isSafeInteger(createdAtMs)) {
        throw new Error('Invalid review mention metadata');
      }
      if (seen.has(commentId) || createdAtMs < state.enabledAtMs) continue;
      seen.add(commentId);
      if (disposition !== 'authorized') {
        receipt.run(repo, head.prNumber, commentId, disposition, null);
        continue;
      }
      busy ??= !!db.prepare(`SELECT 1 FROM review_attempts
        WHERE repo_id = ? AND pr_number = ? AND state IN ('queued', 'running') LIMIT 1`).get(repo, head.prNumber);
      if (busy || result.kind === 'accepted') {
        receipt.run(repo, head.prNumber, commentId, busy ? 'busy' : 'coalesced', null);
        continue;
      }
      const attemptId = this.insertQueuedAttempt(head, repo, 'manual', null, at, at, state.dryRun);
      receipt.run(repo, head.prNumber, commentId, 'accepted', attemptId);
      const attempt = this.queueAttempt(db.prepare(`${SELECT_ATTEMPT} WHERE a.attempt_id = ?`).get(attemptId));
      result = { kind: 'accepted', attempt, commentId };
    }
    if (decision.kind === 'complete') {
      db.prepare(`INSERT INTO review_mention_cursors (repo_id, pr_number, watermark_at) VALUES (?, ?, ?)
        ON CONFLICT(repo_id, pr_number) DO UPDATE SET watermark_at = excluded.watermark_at`)
        .run(repo, head.prNumber, decision.scanStartedAtMs);
    }
    return result;
  }

  async recordDraft(head: ReviewQueueHead, queuedAt: string): Promise<void> {
    const db = this.sqlite.db;
    const at = ms(queuedAt);
    const repo = repoId(head);
    db.transaction(() => {
      db.prepare(`INSERT INTO review_repositories (repo_id, owner, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(repo_id) DO NOTHING`).run(repo, head.repo.owner, head.repo.name, at, at);
      db.prepare(`UPDATE review_heads SET state = 'superseded', superseded_at = ?
        WHERE repo_id = ? AND pr_number = ? AND state = 'active' AND head_sha <> ?`).run(at, repo, head.prNumber, head.headSha);
      db.prepare(`INSERT INTO review_heads (repo_id, pr_number, head_sha, state, draft, trust_reason, discovered_at)
        VALUES (?, ?, ?, 'active', 1, 'draft', ?)
        ON CONFLICT(repo_id, pr_number, head_sha) DO UPDATE SET state = 'active', draft = 1, trust_reason = 'draft', superseded_at = NULL`)
        .run(repo, head.prNumber, head.headSha, at);
      db.prepare(`UPDATE review_stages SET state = 'interrupted', ended_at = ?, error_summary = 'Pull request is draft'
        WHERE state = 'running' AND attempt_id IN (SELECT attempt_id FROM review_attempts WHERE repo_id = ? AND pr_number = ? AND state = 'running')`)
        .run(at, repo, head.prNumber);
      db.prepare(`UPDATE review_attempts SET state = 'cancelled', result_status = 'superseded', ended_at = ?, lease_owner = NULL, lease_expires_at = NULL
        WHERE repo_id = ? AND pr_number = ? AND state IN ('queued', 'running')`).run(at, repo, head.prNumber);
    })();
  }

  private nextAttemptNumber(repo: string, prNumber: number, sha: string): number {
    return countRow.parse(this.sqlite.db.prepare(`SELECT COALESCE(MAX(attempt_number), -1) + 1 AS count
      FROM review_attempts WHERE repo_id = ? AND pr_number = ? AND head_sha = ?`).get(repo, prNumber, sha)).count;
  }

  /** Caller owns the write transaction and has already inserted the target head. */
  private applyQueuedTarget(attempt: z.infer<typeof attemptRow>, sha: string, at: number): void {
    const db = this.sqlite.db;
    const generation = attempt.target_generation > attempt.generation && attempt.target_head_sha === sha
      ? attempt.target_generation : attempt.target_generation + 1;
    db.prepare(`INSERT INTO review_resteer_events (attempt_id, generation, from_head_sha, to_head_sha, requested_at, applied_at, phase, outcome)
      VALUES (?, ?, ?, ?, ?, ?, 'queued', 'applied')
      ON CONFLICT(attempt_id, generation) DO UPDATE SET applied_at = excluded.applied_at, outcome = excluded.outcome`)
      .run(attempt.attempt_id, generation, attempt.head_sha, sha, at, at);
    db.prepare(`UPDATE review_attempts SET head_sha = ?, attempt_number = ?, generation = ?, target_generation = ?,
      target_head_sha = NULL WHERE attempt_id = ? AND state = 'queued'`)
      .run(sha, this.nextAttemptNumber(attempt.repo_id, attempt.pr_number, sha), generation, generation, attempt.attempt_id);
    // Lane accounting is historical. Applied-head stage results and reusable checkpoints are invalidated together.
    // Old-head artifact rows reference those stages (ON DELETE RESTRICT) and describe stale output.
    db.prepare(`DELETE FROM review_artifacts WHERE attempt_id = ? AND stage NOT LIKE 'checkpoint:lane:%'`).run(attempt.attempt_id);
    db.prepare(`DELETE FROM review_stages WHERE attempt_id = ? AND stage NOT LIKE 'checkpoint:lane:%'`).run(attempt.attempt_id);
    db.prepare(`UPDATE review_status_sync SET sync_pending = 1, retry_at = NULL WHERE attempt_id = ?
      AND generation = ? AND state = 'pending'`).run(attempt.attempt_id, attempt.generation);
    if (attempt.auto_requeue_count > 0) this.updateHeadRetry(attempt.attempt_id, attempt.auto_requeue_count, attempt.due_at);
  }

  private enqueue(head: ReviewQueueHead, trigger: 'automatic' | 'manual', id: string | null, queuedAt: string, dryRun = true): ReviewQueueAttempt {
    const db = this.sqlite.db;
    const at = ms(queuedAt);
    return db.transaction(() => {
      const repo = repoId(head);
      db.prepare(`INSERT INTO review_repositories (repo_id, owner, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(repo_id) DO NOTHING`).run(repo, head.repo.owner, head.repo.name, at, at);
      const current = z.object({ head_sha: z.string(), draft: z.number() }).safeParse(db.prepare(`SELECT head_sha, draft FROM review_heads
        WHERE repo_id = ? AND pr_number = ? AND state = 'active'`).get(repo, head.prNumber));
      const headChanged = current.success && current.data.head_sha !== head.headSha;
      const becameEligible = current.success && current.data.draft === 1;
      const pending = db.prepare(`${SELECT_ATTEMPT} WHERE a.repo_id = ? AND a.pr_number = ? AND a.state IN ('queued', 'running')
        ORDER BY a.first_queued_at, a.attempt_id`).all(repo, head.prNumber).map(row => attemptRow.parse(row));
      if (headChanged) db.prepare(`UPDATE review_heads SET state = 'superseded', superseded_at = ?
        WHERE repo_id = ? AND pr_number = ? AND state = 'active'`).run(at, repo, head.prNumber);
      db.prepare(`INSERT INTO review_heads (repo_id, pr_number, head_sha, state, discovered_at) VALUES (?, ?, ?, 'active', ?)
        ON CONFLICT(repo_id, pr_number, head_sha) DO UPDATE SET state = 'active', draft = 0, trust_reason = NULL, superseded_at = NULL`)
        .run(repo, head.prNumber, head.headSha, at);
      if (headChanged) {
        for (const attempt of pending) {
          if (attempt.state === 'queued') {
            if (attempt.retry_disposition === null) this.applyQueuedTarget(attempt, head.headSha, at);
            continue;
          }
          const generation = attempt.target_generation + 1;
          db.prepare(`INSERT INTO review_resteer_events (attempt_id, generation, from_head_sha, to_head_sha, requested_at, phase, outcome)
            VALUES (?, ?, ?, ?, ?, COALESCE((SELECT CASE WHEN stage LIKE 'lens:%' OR stage = 'triage' THEN 'lanes'
              WHEN stage IN ('discovery', 'context', 'lanes', 'verification', 'publication') THEN stage ELSE 'discovery' END
              FROM review_stages WHERE attempt_id = ? AND state = 'running' ORDER BY started_at DESC LIMIT 1), 'discovery'), 'superseded')`)
            .run(attempt.attempt_id, generation, attempt.head_sha, head.headSha, at, attempt.attempt_id);
          db.prepare(`UPDATE review_stages SET state = 'interrupted', ended_at = ?, error_summary = 'Head superseded'
            WHERE attempt_id = ? AND state = 'running'`).run(at, attempt.attempt_id);
          db.prepare(`UPDATE review_attempts SET state = 'cancelled', result_status = 'superseded', ended_at = ?,
            lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL, target_generation = ?, target_head_sha = ?
            WHERE attempt_id = ?`).run(at, generation, head.headSha, attempt.attempt_id);
        }
      }

      if (trigger === 'automatic') {
        const active = pending.find(a => a.retry_disposition === null && (a.state === 'queued' || !headChanged));
        if (active) {
          const row = db.prepare(`${SELECT_ATTEMPT} WHERE a.attempt_id = ?`).get(active.attempt_id);
          const result = this.queueAttempt(row);
          return active.state === 'running' || (!headChanged && active.trigger === 'manual') ? { ...result, skipped: true } : result;
        }
        const terminal = db.prepare(`${SELECT_ATTEMPT} WHERE a.repo_id = ? AND a.pr_number = ? AND a.head_sha = ?
          AND a.retry_disposition = 'terminal' ORDER BY a.attempt_number DESC LIMIT 1`).get(repo, head.prNumber, head.headSha);
        if (terminal) return { ...this.queueAttempt(terminal), skipped: true };

        const existing = !headChanged && !becameEligible ? db.prepare(`${SELECT_ATTEMPT} WHERE a.repo_id = ? AND a.pr_number = ?
          AND a.head_sha = ? AND a.trigger = 'automatic' ORDER BY a.attempt_number DESC LIMIT 1`).get(repo, head.prNumber, head.headSha) : undefined;
        if (existing) {
          const previous = attemptRow.parse(existing);
          const retry = z.object({ failure_count: z.number(), next_eligible_at: z.number().nullable() }).parse(
            db.prepare(`SELECT failure_count, next_eligible_at FROM review_heads WHERE repo_id = ? AND pr_number = ? AND head_sha = ?`)
              .get(repo, head.prNumber, head.headSha));
          if (previous.state === 'completed' || retry.failure_count >= 3 || (retry.next_eligible_at !== null && at < retry.next_eligible_at))
            return { ...this.queueAttempt(existing), skipped: true };
        }
      }

      const slot = pending.find(a => a.retry_disposition === null && (a.state === 'queued' || headChanged))?.first_queued_at ?? at;
      const attemptId = this.insertQueuedAttempt(head, repo, trigger, id, at, slot, dryRun);
      return this.queueAttempt(db.prepare(`${SELECT_ATTEMPT} WHERE a.attempt_id = ?`).get(attemptId));
    })();
  }

  private insertQueuedAttempt(
    head: ReviewQueueHead, repo: string, trigger: 'automatic' | 'manual', id: string | null,
    at: number, slot: number, dryRun: boolean,
  ): string {
    const number = this.nextAttemptNumber(repo, head.prNumber, head.headSha);
    const attemptId = id ?? ulid(at);
    this.sqlite.db.prepare(`INSERT INTO review_attempts (attempt_id, repo_id, pr_number, head_sha, attempt_number, trigger,
      state, queued_at, first_queued_at, dry_run) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`)
      .run(attemptId, repo, head.prNumber, head.headSha, number, trigger, at, slot, Number(dryRun));
    return attemptId;
  }

  async claimNext(owner: string, now: string, expiresAt: string, maxConcurrentPrs = DEFAULT_MAX_CONCURRENT_PRS): Promise<ReviewQueueClaim | null> {
    const db = this.sqlite.db;
    const at = ms(now);
    const token = `${owner}:${randomUUID()}`;
    const cap = MaxConcurrentPrsSchema.parse(maxConcurrentPrs);
    return db.transaction(() => {
      // Select and acquire in the same write statement, including leases owned by other processes.
      const claimed = db.prepare(`UPDATE review_attempts SET state = 'running', started_at = @now,
        lease_owner = @token, lease_expires_at = @expires, heartbeat_at = @now, due_at = NULL
        WHERE attempt_id = (SELECT a.attempt_id FROM review_attempts a WHERE ${ELIGIBLE_REVIEW_QUEUE}
          AND (SELECT COUNT(*) FROM review_attempts WHERE state = 'running' AND lease_expires_at > @now) < @cap
          ORDER BY a.first_queued_at, a.attempt_id LIMIT 1)
        RETURNING attempt_id`).get({ now: at, token, expires: ms(expiresAt), cap });
      if (!claimed) return null;
      const { attempt_id } = z.object({ attempt_id: z.string() }).parse(claimed);
      const row = db.prepare(`${SELECT_ATTEMPT} WHERE a.attempt_id = ?`).get(attempt_id);
      return { ...this.queueAttempt(row), lease: { owner: token, expiresAt } };
    })();
  }

  async heartbeat(attemptId: string, owner: string, now: string, expiresAt: string): Promise<boolean> {
    const db = this.sqlite.db;
    return db.prepare(`UPDATE review_attempts SET heartbeat_at = ?, lease_expires_at = ?
      WHERE attempt_id = ? AND state = 'running' AND lease_owner = ? AND lease_expires_at > ?`)
      .run(ms(now), ms(expiresAt), attemptId, owner, ms(now)).changes === 1;
  }

  async release(attemptId: string, owner: string, status: ReviewReleaseStatus, now: string, options?: ReviewReleaseOptions): Promise<boolean> {
    const db = this.sqlite.db;
    const at = ms(now);
    const state = status === 'failed' ? 'failed' : status === 'superseded' ? 'cancelled' : 'completed';
    const failure = status === 'failed' ? options?.failure : undefined;
    return db.transaction(() => {
      const row = db.prepare(`UPDATE review_attempts AS a SET state = @state, result_status = @status, ended_at = @now,
        lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL, due_at = NULL,
        failure_stage = CASE WHEN @state <> 'completed' THEN COALESCE(@stage, failure_stage) END,
        failure_code = CASE WHEN @state <> 'completed' THEN COALESCE(@code, failure_code) END,
        failure_message = CASE WHEN @state <> 'completed' THEN COALESCE(@message, failure_message) END
        WHERE ${OWNED_GENERATION} RETURNING trigger, failure_code`)
        .get({ attemptId, owner, now: at, generation: options?.generation ?? null, state, status,
          stage: failure?.stage ?? null, code: failure?.code ?? null,
          message: failure ? sanitizeReviewFailureMessage(failure.message) : null });
      if (!row) return false;
      // An abandoned stage can still hold a 'running' row (its own signal did not stop it in time).
      // Close it here too, the same way requeue() and reconcileExpiredLeases() already do, so a
      // released attempt never leaves a stage row claiming to still be running under it.
      db.prepare(`UPDATE review_stages SET state = 'interrupted', ended_at = @now, error_summary = 'Attempt released'
        WHERE attempt_id = @attemptId AND state = 'running'`).run({ attemptId, now: at });
      if (status !== 'failed') return true;

      const failed = z.object({ trigger: z.string(), failure_code: z.string().nullable() }).parse(row);
      if (options?.terminalFailure || (failed.trigger === 'automatic' &&
        NON_RETRYABLE_REVIEW_FAILURE_CODES.some(code => code === failed.failure_code))) {
        db.prepare("UPDATE review_attempts SET retry_disposition = 'terminal' WHERE attempt_id = ?").run(attemptId);
        this.updateHeadRetry(attemptId, 3, null);
      } else if (failed.trigger === 'automatic') {
        // Legacy orchestrators still discover a replacement attempt after a failed release.
        db.prepare(`UPDATE review_heads SET failure_count = failure_count + 1,
          next_eligible_at = CASE failure_count WHEN 0 THEN ? WHEN 1 THEN ? WHEN 2 THEN ? ELSE NULL END
          WHERE (repo_id, pr_number, head_sha) IN (SELECT repo_id, pr_number, head_sha FROM review_attempts WHERE attempt_id = ?)`)
          .run(at + 600_000, at + 1_800_000, at + 7_200_000, attemptId);
      }
      return true;
    })();
  }

  async requeue(attemptId: string, owner: string, now: string, options: ReviewRequeueOptions): Promise<ReviewRequeueResult> {
    const db = this.sqlite.db;
    const at = ms(now);
    const limit = z.number().int().min(0).max(AUTO_REQUEUE_DELAYS_MS.length)
      .parse(options.maxAutomaticRequeues ?? AUTO_REQUEUE_DELAYS_MS.length);
    const rateLimitDue = options.rateLimitDueAt ? ms(options.rateLimitDueAt) : at;
    const { failure, generation } = options;
    return db.transaction(() => {
      const row = db.prepare(`UPDATE review_attempts AS a SET
        state = CASE WHEN auto_requeue_count < @limit THEN 'queued' ELSE 'failed' END,
        result_status = CASE WHEN auto_requeue_count >= @limit THEN 'failed' END,
        retry_disposition = CASE WHEN auto_requeue_count >= @limit THEN 'terminal' END,
        due_at = CASE WHEN auto_requeue_count < @limit
          THEN MAX(@rateLimitDue, CASE auto_requeue_count WHEN 0 THEN @firstDue ELSE @secondDue END) END,
        auto_requeue_count = auto_requeue_count + (auto_requeue_count < @limit),
        started_at = CASE WHEN auto_requeue_count >= @limit THEN started_at END,
        ended_at = CASE WHEN auto_requeue_count >= @limit THEN @now END,
        lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL,
        failure_stage = @stage, failure_code = @code, failure_message = @message
        WHERE ${OWNED_GENERATION} RETURNING state, auto_requeue_count, due_at`)
        .get({ attemptId, owner, now: at, generation, limit, rateLimitDue,
          firstDue: at + AUTO_REQUEUE_DELAYS_MS[0], secondDue: at + AUTO_REQUEUE_DELAYS_MS[1],
          stage: failure.stage, code: failure.code, message: sanitizeReviewFailureMessage(failure.message) });
      if (!row) return 'stale';
      const updated = z.object({ state: z.enum(['queued', 'failed']), auto_requeue_count: z.number(), due_at: z.number().nullable() }).parse(row);
      db.prepare(`UPDATE review_stages SET state = 'interrupted', ended_at = ?, error_summary = 'Attempt released for retry'
        WHERE attempt_id = ? AND state = 'running'`).run(at, attemptId);
      this.updateHeadRetry(attemptId, updated.state === 'failed' ? 3 : updated.auto_requeue_count, updated.due_at);
      return updated.state === 'queued' ? 'requeued' : 'terminal';
    })();
  }

  private updateHeadRetry(attemptId: string, count: number, dueAt: number | null): void {
    this.sqlite.db.prepare(`UPDATE review_heads SET failure_count = MAX(failure_count, ?), next_eligible_at = ?
      WHERE (repo_id, pr_number, head_sha) IN (SELECT repo_id, pr_number, head_sha FROM review_attempts WHERE attempt_id = ?)`)
      .run(count, dueAt, attemptId);
  }

  async reconcileExpiredLeases(now: string): Promise<ReviewReconciledAttempt[]> {
    const db = this.sqlite.db;
    const at = ms(now);
    return db.transaction(() => {
      db.prepare(`UPDATE review_stages SET state = 'interrupted', ended_at = ?, error_summary = 'Lease expired'
        WHERE state = 'running' AND attempt_id IN (SELECT attempt_id FROM review_attempts WHERE state = 'running' AND lease_expires_at <= ?)`).run(at, at);
      const expired = db.prepare(`${SELECT_ATTEMPT} WHERE a.state = 'running' AND a.lease_expires_at <= ?`).all(at);
      const reconciled: ReviewReconciledAttempt[] = [];
      for (const row of expired) {
        const attempt = attemptRow.parse(row);
        const target = attempt.target_head_sha ?? attempt.head_sha;
        const eligible = db.prepare(`SELECT 1 FROM review_heads
          WHERE repo_id = ? AND pr_number = ? AND head_sha = ? AND state = 'active' AND draft = 0`)
          .get(attempt.repo_id, attempt.pr_number, target);
        if (!eligible) {
          db.prepare(`UPDATE review_attempts SET state = 'cancelled', result_status = 'superseded', ended_at = ?,
            lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL WHERE attempt_id = ?`).run(at, attempt.attempt_id);
          reconciled.push({ ...this.queueAttempt(row), disposition: 'cancelled' });
          continue;
        }
        db.prepare(`UPDATE review_attempts SET state = 'queued', started_at = NULL, ended_at = NULL,
          lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL WHERE attempt_id = ?`).run(attempt.attempt_id);
        if (attempt.target_generation > attempt.generation) this.applyQueuedTarget(attempt, target, at);
        reconciled.push({ ...this.queueAttempt(row), disposition: 'requeued' });
      }
      if (reconciled.length) this.logger.info(`Reconciled ${reconciled.length} expired review leases`);
      return reconciled;
    })();
  }

  async getAttempt(attemptId: string): Promise<ReviewAttemptRecord | null> {
    const row = this.sqlite.db.prepare(`${SELECT_ATTEMPT} WHERE a.attempt_id = ?`).get(attemptId);
    if (!row) return null;
    const a = attemptRow.parse(row);
    return { attemptId: a.attempt_id, repoId: a.repo_id, prNumber: a.pr_number, headSha: a.head_sha, attemptNumber: a.attempt_number,
      generation: a.generation, targetGeneration: a.target_generation, targetHeadSha: a.target_head_sha,
      firstQueuedAt: new Date(a.first_queued_at).toISOString(), trigger: a.trigger, state: a.state,
      queuedAt: new Date(a.queued_at).toISOString(), startedAt: iso(a.started_at), endedAt: iso(a.ended_at) };
  }

  async saveFailure(attemptId: string, failure: import('../review-failure').ReviewFailure): Promise<void> {
    this.sqlite.db.prepare(`UPDATE review_attempts SET failure_stage = ?, failure_code = ?, failure_message = ? WHERE attempt_id = ?`)
      .run(failure.stage, failure.code, failure.message, attemptId);
  }

  async getStages(attemptId: string): Promise<ReviewStageRecord[]> {
    return this.sqlite.db.prepare(`SELECT * FROM review_stages WHERE attempt_id = ? ORDER BY ordinal, stage`).all(attemptId).map((row) => {
      const s = stageRow.parse(row);
      return { attemptId: s.attempt_id, stage: s.stage, ordinal: s.ordinal, state: s.state, startedAt: iso(s.started_at), endedAt: iso(s.ended_at),
        outcome: s.outcome, errorSummary: s.error_summary, artifactHash: s.artifact_hash, artifactPath: s.artifact_path };
    });
  }

  async saveStage(stage: ReviewStageRecord): Promise<void> {
    const db = this.sqlite.db;
    db.transaction(() => db.prepare(`INSERT INTO review_stages (attempt_id, stage, ordinal, state, started_at, ended_at, outcome, error_summary, artifact_hash, artifact_path)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(attempt_id, stage, ordinal) DO UPDATE SET state = excluded.state,
      started_at = excluded.started_at, ended_at = excluded.ended_at, outcome = excluded.outcome, error_summary = excluded.error_summary,
      artifact_hash = excluded.artifact_hash, artifact_path = excluded.artifact_path`)
      .run(stage.attemptId, stage.stage, stage.ordinal, stage.state, stage.startedAt ? ms(stage.startedAt) : null,
        stage.endedAt ? ms(stage.endedAt) : null, stage.outcome, stage.errorSummary, stage.artifactHash, stage.artifactPath))();
  }

  async saveCheckpoint(attemptId: string, stage: string, ordinal: number, data: unknown): Promise<void> {
    const db = this.sqlite.db;
    const payload = JSON.stringify(data);
    if (payload === undefined) throw new Error('Checkpoint must be JSON serializable');
    db.transaction(() => db.prepare(UPSERT_CHECKPOINT).run(attemptId, `checkpoint:${stage}`, ordinal, payload))();
  }

  async beginStageLaneRun(attemptId: string, stage: string, ordinal: number): Promise<void> {
    this.updateLaneDocument(attemptId, stage, ordinal, beginLaneRun);
  }

  async saveStageLane(attemptId: string, stage: string, ordinal: number, use: ReviewLaneUse | null, run?: ReviewLaneRunUsage): Promise<void> {
    const db = this.sqlite.db;
    db.transaction(() => {
      if (use) db.prepare(`UPDATE review_stages SET family = ? WHERE attempt_id = ? AND stage = ? AND ordinal = ?`)
        .run(use.family, attemptId, stage, ordinal);
      this.updateLaneDocument(attemptId, stage, ordinal, (doc) => mergeLaneRun(doc, use, run));
    })();
  }

  async closeRunningStage(attemptId: string, stage: string, ordinal: number, startedAt: string, endedAt: string): Promise<void> {
    this.sqlite.db.prepare(`UPDATE review_stages SET state = 'interrupted', ended_at = ?
      WHERE attempt_id = ? AND stage = ? AND ordinal = ? AND state = 'running' AND started_at = ?`)
      .run(ms(endedAt), attemptId, stage, ordinal, ms(startedAt));
  }

  /** One read-modify-write of the `checkpoint:lane:<stage>` document; nests inside a caller's transaction. */
  private updateLaneDocument(attemptId: string, stage: string, ordinal: number,
    update: (doc: ReviewStageLaneDocument | null) => ReviewStageLaneDocument): void {
    const db = this.sqlite.db;
    const key = `checkpoint:lane:${stage}`;
    db.transaction(() => {
      const row = z.object({ outcome: z.string().nullable() }).safeParse(
        db.prepare(`SELECT outcome FROM review_stages WHERE attempt_id = ? AND stage = ? AND ordinal = ?`).get(attemptId, key, ordinal));
      const doc = update(parseStageLaneDocument(row.success ? row.data.outcome : null));
      db.prepare(UPSERT_CHECKPOINT).run(attemptId, key, ordinal, JSON.stringify(doc));
    })();
  }

  async getCheckpoint(attemptId: string, stage: string, ordinal: number): Promise<unknown | null> {
    const row = this.sqlite.db.prepare(`SELECT outcome FROM review_stages WHERE attempt_id = ? AND stage = ? AND ordinal = ?`)
      .get(attemptId, `checkpoint:${stage}`, ordinal);
    const parsed = z.object({ outcome: z.string().nullable() }).safeParse(row);
    return parsed.success && parsed.data.outcome !== null ? JSON.parse(parsed.data.outcome) : null;
  }
}
