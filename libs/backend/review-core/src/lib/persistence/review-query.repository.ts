import { inject, injectable } from 'tsyringe';
import { basename } from 'node:path';
import { z } from 'zod';
import { PERSISTENCE_TOKENS, SqliteConnectionService } from '@ptah-extension/persistence-sqlite';
import { publishedFindingTitle, redactSecrets } from '../publication/publication-text';
import {
  RepoIdentitySchema, ReviewModelIdSchema, ReviewFindingSchema, ReviewRunSchema, ReviewRpcSchemas, type ReviewFinding, type ReviewRun, type ReviewUsageTotal,
} from '@ptah-extension/review-contracts';
import { classifyReviewStageStop } from '../lanes/review-stop-cause';
import { readReviewStatusSync, redactReviewText } from './review-status-sync-read';
import { ELIGIBLE_REVIEW_QUEUE, projectReviewTrigger } from './sqlite-review.repository';
import { readStageLaneRecords } from './review-stage-lane-record';
import { aggregateReviewUsage, type StoredLaneRun } from '../usage/review-usage-total';

export interface IReviewQueryRepository {
  listRuns(input: z.input<typeof ReviewRpcSchemas['review:listRuns']['params']>): Promise<z.output<typeof ReviewRpcSchemas['review:listRuns']['result']>>;
  getRun(attemptId: string): Promise<ReviewRun | null>;
  /** Each string field gets the pattern redaction and loses each configured secret before it leaves the host. */
  listFindings(attemptId: string, secrets?: readonly string[]): Promise<ReviewFinding[]>;
  /** Each finding of the attempt with its wire identity and the title text that publication writes to GitHub. */
  listPublishedTitles(attemptId: string, secrets: readonly string[]): Promise<ReviewPublishedTitle[]>;
}
export interface ReviewPublishedTitle { findingId: string; path: string; line: number | null; title: string; publishedTitle: string }
const findingRowSchema = z.object({ finding_id: z.string().min(1), payload_json: z.string().min(1) });
const titleSchema = z.object({ path: z.string(), line: z.number().nullable(), title: z.string() });

const rowSchema = z.object({ attempt_id: z.string(), owner: z.string(), name: z.string(), pr_number: z.number(),
  head_sha: z.string(), trigger: z.enum(['automatic', 'manual']), mention_attempt_id: z.string().nullable(), state: z.string(), queued_at: z.number(),
  started_at: z.number().nullable(), ended_at: z.number().nullable(), deadline_at: z.number().nullable(),
  config_snapshot_hash: z.string().nullable(), result_status: z.enum(['succeeded', 'partial', 'failed', 'superseded']).nullable(),
  failure_stage: z.string().nullable().optional(), failure_code: z.string().nullable().optional(), failure_message: z.string().nullable().optional(),
  failure_count: z.number().nullable().optional(), next_eligible_at: z.number().nullable().optional(),
  first_queued_at: z.number(), due_at: z.number().nullable(), auto_requeue_count: z.number(),
  queue_position: z.number().nullable(), target_head_sha: z.string().nullable(),
  resteer_generation: z.number().nullable(), from_head_sha: z.string().nullable(), to_head_sha: z.string().nullable(),
  requested_at: z.number().nullable(), applied_at: z.number().nullable(), phase: z.string().nullable(), outcome: z.string().nullable() });
const stageSchema = z.object({ stage: z.string(), ordinal: z.number(), state: z.string(), outcome: z.string().nullable(), family: z.string().nullable(), scope: z.string().nullable(),
  started_at: z.number().nullable(), ended_at: z.number().nullable(), error_summary: z.string().nullable(), artifact_path: z.string().nullable() });
const coverageSchema = z.object({ coverage: z.array(z.string().min(1).max(256)).max(100) });
const checkpointSchema = z.object({ outcome: z.string().nullable() });
const pollRowSchema = z.object({ poll_status: z.enum(['succeeded', 'failed']).nullable(), poll_error: z.string().nullable(),
  last_success_at: z.number().nullable(), last_error_at: z.number().nullable() });
/** No stored run leaves `usage` absent, so a run from before usage capture reads unchanged (req 2.4). */
const usageOf = (runs: readonly StoredLaneRun[]): ReviewUsageTotal | undefined => aggregateReviewUsage(runs) ?? undefined;
const iso = (value: number): string => new Date(value).toISOString();
const redact = redactReviewText;
const SELECT = `WITH eligible AS (
  SELECT a.attempt_id, a.first_queued_at, ROW_NUMBER() OVER (
    PARTITION BY a.repo_id, a.pr_number ORDER BY a.first_queued_at, a.attempt_id
  ) AS intent_order FROM review_attempts a WHERE ${ELIGIBLE_REVIEW_QUEUE}
), queue_positions AS (
  SELECT attempt_id, ROW_NUMBER() OVER (ORDER BY first_queued_at, attempt_id) AS queue_position
  FROM eligible WHERE intent_order = 1
)
SELECT a.*, r.owner, r.name, h.failure_count, h.next_eligible_at, q.queue_position, e.generation AS resteer_generation,
  e.from_head_sha, e.to_head_sha, e.requested_at, e.applied_at, e.phase, e.outcome, m.attempt_id AS mention_attempt_id
FROM review_attempts a
  JOIN review_repositories r ON r.repo_id = a.repo_id
  LEFT JOIN review_mention_receipts m ON m.attempt_id = a.attempt_id
  LEFT JOIN review_heads h ON h.repo_id = a.repo_id AND h.pr_number = a.pr_number AND h.head_sha = a.head_sha
  LEFT JOIN queue_positions q ON q.attempt_id = a.attempt_id
  LEFT JOIN review_resteer_events e ON e.attempt_id = a.attempt_id AND e.generation = a.target_generation`;

@injectable()
export class ReviewQueryRepository implements IReviewQueryRepository {
  constructor(@inject(PERSISTENCE_TOKENS.SQLITE_CONNECTION) private readonly sqlite: SqliteConnectionService) {}

  private mapRun(raw: unknown): ReviewRun {
    const row = rowSchema.parse(raw);
    const checkpoint = this.sqlite.db.prepare(`SELECT outcome FROM review_stages WHERE attempt_id = ? AND stage = 'checkpoint:context' AND ordinal = 0`)
      .get(row.attempt_id);
    const outcome = checkpoint ? checkpointSchema.parse(checkpoint).outcome : null;
    const coverage = outcome === null ? null : coverageSchema.parse(JSON.parse(outcome)).coverage;
    const lanes = readStageLaneRecords(this.sqlite.db, row.attempt_id);
    const stageRows = this.sqlite.db.prepare(`SELECT stage, ordinal, state, outcome, family, scope, started_at, ended_at, error_summary, artifact_path
      FROM review_stages WHERE attempt_id = ? AND stage NOT LIKE 'checkpoint:%' ORDER BY started_at, ordinal LIMIT 16`).all(row.attempt_id)
      .map((value) => stageSchema.parse(value));
    const latestLensOrdinals = new Map<string, number>();
    for (const stage of stageRows) {
      if (stage.stage.startsWith('lens:')) {
        latestLensOrdinals.set(stage.stage, Math.max(latestLensOrdinals.get(stage.stage) ?? 0, stage.ordinal));
      }
    }
    const stages = stageRows.map((stage) => {
      const status = stage.outcome === 'partial' ? 'partial' : stage.state === 'completed' ? 'succeeded' : stage.state === 'cancelled' ? 'superseded' : stage.state;
      const lens = stage.stage.startsWith('lens:') ? stage.stage.slice(5) : null;
      const lane = lanes.get(`${stage.stage}#${stage.ordinal}`);
      const usage = usageOf(lane?.runs ?? []);
      const stop = classifyReviewStageStop(stage.error_summary);
      const ranModels = [...new Set((lane?.runs ?? []).map((run) => run.model).filter((model): model is string => model !== null && ReviewModelIdSchema.safeParse(model).success))].slice(0, 16);
      // Earlier tries belong to stage history. Keep one coverage row per lens in the RPC result.
      const name = lens === null ? stage.stage
        : latestLensOrdinals.get(stage.stage) === stage.ordinal ? 'lenses' : 'lens-attempt';
      return { name, status, family: stage.family, ...(stop ? { stop } : {}), ...(ranModels.length ? { ranModels } : {}),
        lane: lane?.lane ?? null, model: lane?.model ?? null, fallback: lane?.fallback ?? null,
        scope: lens ?? stage.scope,
        durationMs: stage.started_at !== null && stage.ended_at !== null ? Math.max(0, stage.ended_at - stage.started_at) : null,
        error: stage.error_summary === null ? null : lens === null ? 'Review stage failed' : stage.error_summary,
        artifactPath: stage.artifact_path ? basename(stage.artifact_path) : null, ...(usage ? { usage } : {}) };
    });
    // Every lane document of the attempt counts, in key order, not only the displayed rows.
    const usage = usageOf([...lanes.values()].flatMap((lane) => lane.runs));
    const statusSync = readReviewStatusSync(this.sqlite.db, row.attempt_id);
    const status = row.result_status ?? (row.state === 'cancelled' ? 'superseded' : row.state);
    if (status === 'completed') throw new Error('Review result status unavailable');
    return ReviewRunSchema.parse({ repo: RepoIdentitySchema.parse({ owner: row.owner, name: row.name }),
      prNumber: row.pr_number, headSha: row.head_sha, attemptId: row.attempt_id,
      trigger: projectReviewTrigger(row.trigger, row.mention_attempt_id),
      configHash: row.config_snapshot_hash,
      firstQueuedAt: iso(row.first_queued_at), queuePosition: row.queue_position,
      targetHeadSha: row.state === 'queued' || row.state === 'running' ? row.target_head_sha ?? undefined : undefined,
      autoRetry: { count: row.auto_requeue_count, dueAt: row.due_at === null ? null : iso(row.due_at) },
      lastResteer: row.requested_at === null ? undefined : {
        generation: row.resteer_generation, fromHeadSha: row.from_head_sha, toHeadSha: row.to_head_sha,
        requestedAt: iso(row.requested_at), appliedAt: row.applied_at === null ? null : iso(row.applied_at),
        phase: row.phase, outcome: row.outcome,
      },
      status, createdAt: iso(row.queued_at), startedAt: row.started_at === null ? null : iso(row.started_at),
      failure: row.failure_stage && row.failure_code && row.failure_message ? { stage: row.failure_stage, code: row.failure_code, message: row.failure_message } : null,
      headRetry: row.failure_count == null ? null : { failureCount: row.failure_count,
        nextEligibleAt: row.next_eligible_at == null ? null : iso(row.next_eligible_at), automaticRetriesStopped: row.failure_count >= 3 },
      completedAt: row.ended_at === null ? null : iso(row.ended_at),
      deadlineAt: row.deadline_at === null ? null : iso(row.deadline_at),
      coverage: coverage ?? [], stages, ...(statusSync ? { statusSync } : {}), ...(usage ? { usage } : {}) });
  }

  async listRuns(raw: z.input<typeof ReviewRpcSchemas['review:listRuns']['params']>): Promise<z.output<typeof ReviewRpcSchemas['review:listRuns']['result']>> {
    const input = ReviewRpcSchemas['review:listRuns'].params.parse(raw);
    const cursor = input.cursor ? z.string().regex(/^\d+:[A-Za-z0-9_-]{1,64}$/).parse(input.cursor).split(':') : null;
    const cursorTime = cursor ? Number(cursor[0]) : null;
    if (cursorTime !== null && !Number.isSafeInteger(cursorTime)) throw new Error('Invalid review cursor');
    const storageState = input.state === 'queued' || input.state === 'running' || input.state === 'interrupted' ? input.state : null;
    const rows = this.sqlite.db.prepare(`${SELECT} WHERE (? IS NULL OR (r.owner = ? AND r.name = ?))
      AND (? IS NULL OR a.state = ? OR a.result_status = ?)
      AND (? IS NULL OR a.queued_at < ? OR (a.queued_at = ? AND a.attempt_id < ?))
      ORDER BY a.queued_at DESC, a.attempt_id DESC LIMIT ?`).all(
      { now: Date.now() },
      input.repo?.owner ?? null, input.repo?.owner ?? null, input.repo?.name ?? null,
      input.state ?? null, storageState, input.state ?? null,
      cursorTime, cursorTime, cursorTime, cursor?.[1] ?? null,
      input.limit + 1);
    const page = rows.slice(0, input.limit);
    const last = page.length ? rowSchema.parse(page[page.length - 1]) : null;
    const pollRaw = this.sqlite.db.prepare(`SELECT r.poll_status, r.poll_error, p.last_success_at, p.last_error_at
      FROM review_repositories r LEFT JOIN review_poll_state p ON p.repo_id = r.repo_id
      WHERE (? IS NULL AND r.enabled = 1) OR (lower(r.owner) = lower(?) AND lower(r.name) = lower(?))
      ORDER BY CASE WHEN r.poll_status = 'failed' THEN 0 ELSE 1 END,
        COALESCE(p.last_error_at, p.last_success_at, r.last_poll_at, 0) DESC LIMIT 1`)
      .get(input.repo?.owner ?? null, input.repo?.owner ?? '', input.repo?.name ?? '');
    const poll = pollRaw ? pollRowSchema.parse(pollRaw) : null;
    return ReviewRpcSchemas['review:listRuns'].result.parse({ runs: page.map((row) => this.mapRun(row)),
      nextCursor: rows.length > input.limit && last ? `${last.queued_at}:${last.attempt_id}` : null,
      poll: { status: poll?.poll_status ?? null, error: poll?.poll_error ?? null,
        lastSuccessAt: poll?.last_success_at == null ? null : iso(poll.last_success_at),
        lastErrorAt: poll?.last_error_at == null ? null : iso(poll.last_error_at) } });
  }

  async getRun(attemptId: string): Promise<ReviewRun | null> {
    const id = ReviewRpcSchemas['review:getRun'].params.parse({ attemptId }).attemptId;
    const row = this.sqlite.db.prepare(`${SELECT} WHERE a.attempt_id = ?`).get({ now: Date.now() }, id);
    return row ? this.mapRun(row) : null;
  }

  private payloads(attemptId: string): { findingId: string; payload: string }[] {
    const id = ReviewRpcSchemas['review:listFindings'].params.parse({ attemptId }).attemptId;
    const rows = this.sqlite.db.prepare(`SELECT f.finding_id, f.payload_json FROM review_findings f JOIN review_finding_events e ON e.finding_id = f.finding_id
      WHERE e.attempt_id = ? AND e.kind = 'accepted' ORDER BY f.created_at, f.finding_id LIMIT 101`).all(id);
    if (rows.length > 100) throw new Error('Review finding limit exceeded');
    return rows.map((raw) => {
      const row = findingRowSchema.safeParse(raw);
      if (!row.success) throw new Error('Review finding payload unavailable');
      return { findingId: row.data.finding_id, payload: row.data.payload_json };
    });
  }

  async listFindings(attemptId: string, secrets: readonly string[] = []): Promise<ReviewFinding[]> {
    return this.payloads(attemptId).map(({ payload }) => ReviewFindingSchema.parse(JSON.parse(payload, (_key, value: unknown) =>
      typeof value === 'string' ? redactSecrets(redact(value), secrets) : value)));
  }

  async listPublishedTitles(attemptId: string, secrets: readonly string[]): Promise<ReviewPublishedTitle[]> {
    return this.payloads(attemptId).map(({ findingId, payload }) => {
      const raw = titleSchema.parse(JSON.parse(payload));
      // path and title use the listFindings redaction: they are the identity that the renderer sends back.
      return { findingId, path: redactSecrets(redact(raw.path), secrets), line: raw.line, title: redactSecrets(redact(raw.title), secrets),
        publishedTitle: publishedFindingTitle(raw.title, secrets) };
    });
  }
}
