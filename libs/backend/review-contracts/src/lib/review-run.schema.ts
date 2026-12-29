import { z } from 'zod';
import { ShaSchema, ReviewPathSchema } from './review-finding.schema';
import {
  REVIEW_LANE_POOL_MAX,
  ReviewLaneFallbackSchema,
  ReviewLaneIdSchema,
  ReviewModelIdSchema,
} from './review-lanes.schema';
import { REVIEW_STAGE_USAGE_RUNS_MAX, ReviewUsageTotalSchema } from './review-usage.schema';

export const RepoIdentitySchema = z
  .object({
    owner: z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/),
    name: z
      .string()
      .regex(/^[A-Za-z0-9_.-]{1,100}$/)
      .refine((name) => name !== '.' && name !== '..'),
  })
  .strict();
export type RepoIdentity = z.infer<typeof RepoIdentitySchema>;
export const ReviewStageNameSchema = z.enum([
  'discovery',
  'context',
  'checks',
  'triage',
  'lenses',
  'lens-attempt',
  'verification',
  'identity',
  'publication',
]);
export const ReviewStateSchema = z.enum([
  'queued',
  'running',
  'succeeded',
  'partial',
  'failed',
  'superseded',
  'skipped',
  'interrupted',
]);
export const ReviewFailureStageSchema = z.enum(['discovery', 'context', 'lanes', 'verification', 'publication', 'other']);
export const ReviewFailureCodeSchema = z.enum(['checkout-missing', 'head-missing', 'git-timeout', 'git-output-limit', 'git-failed', 'command-scope', 'github-auth', 'github-rate-limit', 'github-http', 'diff-too-large', 'publication-blocked', 'lane-unavailable', 'lane-timeout', 'lane-failed', 'prompt-too-large', 'schema-invalid', 'persistence', 'unknown']);
export const ReviewFailureSchema = z.object({ stage: ReviewFailureStageSchema, code: ReviewFailureCodeSchema, message: z.string().max(300) }).strict();
export const ReviewHeadRetrySchema = z.object({ failureCount: z.number().int().min(0), nextEligibleAt: z.string().datetime().nullable(), automaticRetriesStopped: z.boolean() }).strict();
export const ReviewLaneAvailabilitySchema = z
  .object({
    confirmed: z.number().int().min(0).max(1000),
    unknown: z.number().int().min(0).max(1000),
    atLimit: z.number().int().min(0).max(1000),
  })
  .strict();
export const ReviewPollResultSchema = z
  .object({
    at: z.string().datetime(),
    enqueued: z.number().int().min(0).max(10000),
    error: z.string().max(500).nullable(),
  })
  .strict();
export const ReviewStageStopCauseSchema = z.enum(['usage-limit', 'auth', 'timeout', 'deadline', 'no-room', 'budget', 'operator-reserve', 'review-capacity', 'output-missing', 'output-invalid', 'source-mutated', 'lane-failed', 'other']);
export type ReviewStageStopCause = z.infer<typeof ReviewStageStopCauseSchema>;
export const ReviewStageStopSchema = z.object({ cause: ReviewStageStopCauseSchema.nullable(), resetAt: z.string().datetime().nullable(), limitCheckSkipped: z.boolean() }).strict();
export type ReviewStageStop = z.infer<typeof ReviewStageStopSchema>;
export const ReviewStatusSyncStateSchema = z.enum(['pending', 'success', 'failure', 'error']);
export type ReviewStatusSyncState = z.infer<typeof ReviewStatusSyncStateSchema>;
export const ReviewStatusSyncKindSchema = z.enum(['auth', 'rate-limit', 'timeout', 'superseded', 'other']);
export type ReviewStatusSyncKind = z.infer<typeof ReviewStatusSyncKindSchema>;
export const ReviewStatusSyncSchema = z.object({ state: ReviewStatusSyncStateSchema, description: z.string().max(500), syncedState: ReviewStatusSyncStateSchema.nullable(), pending: z.boolean(), retryAt: z.string().datetime().nullable(), error: z.string().max(300).nullable(), kind: ReviewStatusSyncKindSchema.nullable() }).strict();
export type ReviewStatusSync = z.infer<typeof ReviewStatusSyncSchema>;

export const StageRecordSchema = z
  .object({
    stop: ReviewStageStopSchema.nullable().optional(),
    ranModels: z.array(ReviewModelIdSchema).max(REVIEW_STAGE_USAGE_RUNS_MAX).nullable().optional(),
    name: ReviewStageNameSchema,
    status: ReviewStateSchema,
    family: z.string().trim().min(1).max(64).nullable(),
    scope: z.string().trim().max(512).nullable(),
    durationMs: z.number().int().min(0).max(86_400_000).nullable(),
    error: z.string().max(2000).nullable(),
    artifactPath: ReviewPathSchema.nullable(),
    /** Lane, model and skipped pin/pool entries; absent on records written before lane pools. */
    lane: ReviewLaneIdSchema.nullable().optional(),
    model: ReviewModelIdSchema.nullable().optional(),
    fallback: z.array(ReviewLaneFallbackSchema).max(REVIEW_LANE_POOL_MAX + 1).nullable().optional(),
    /** Lane token and cost total of this stage; absent or null when no lane ran or the record is older. */
    usage: ReviewUsageTotalSchema.nullable().optional(),
  })
  .strict();
export type StageRecord = z.infer<typeof StageRecordSchema>;

export const ReviewRunSchema = z
  .object({
    statusSync: ReviewStatusSyncSchema.nullable().optional(),
    repo: RepoIdentitySchema,
    prNumber: z.number().int().min(1).max(1_000_000_000),
    prTitle: z.string().trim().min(1).max(256).optional(),
    prBodyExcerpt: z.string().trim().max(1000).nullable().optional(),
    headSha: ShaSchema,
    attemptId: z.string().trim().min(1).max(64),
    trigger: z.enum(['poll', 'manual', 'mention']),
    configHash: ShaSchema.nullable(),
    status: ReviewStateSchema,
    failure: ReviewFailureSchema.nullable().optional(),
    headRetry: ReviewHeadRetrySchema.nullable().optional(),
    createdAt: z.string().datetime(),
    firstQueuedAt: z.string().datetime().optional(),
    queuePosition: z.number().int().positive().nullable().optional(),
    targetHeadSha: ShaSchema.optional(),
    autoRetry: z.object({
      count: z.number().int().nonnegative(),
      dueAt: z.string().datetime().nullable(),
    }).strict().optional(),
    lastResteer: z.object({
      generation: z.number().int().positive(),
      fromHeadSha: ShaSchema,
      toHeadSha: ShaSchema,
      requestedAt: z.string().datetime(),
      appliedAt: z.string().datetime().nullable(),
      phase: z.enum(['queued', 'discovery', 'context', 'lanes', 'verification', 'publication']),
      outcome: z.enum(['requested', 'applied', 'restart', 'superseded']),
    }).strict().optional(),
    startedAt: z.string().datetime().nullable(),
    completedAt: z.string().datetime().nullable(),
    deadlineAt: z.string().datetime().nullable(),
    coverage: z.array(z.string().trim().min(1).max(256)).max(100),
    postedCount: z.number().int().min(0).max(10000).optional(),
    suppressedCount: z.number().int().min(0).max(10000).optional(),
    laneAvailability: ReviewLaneAvailabilitySchema.optional(),
    lastPoll: ReviewPollResultSchema.nullable().optional(),
    health: z.enum(['online', 'offline', 'degraded']).optional(),
    stages: z.array(StageRecordSchema).max(16),
    /** Lane token and cost total of the attempt; absent or null on older runs. */
    usage: ReviewUsageTotalSchema.nullable().optional(),
  })
  .strict();
export type ReviewRun = z.infer<typeof ReviewRunSchema>;
