import { z } from 'zod';
import { AgentId, LANE_STOP_REASONS } from '@ptah-extension/shared';

export const PARENT_ENVELOPE_INDEX_KEY = 'ptah:parent-envelopes:v1';
export const PARENT_ENVELOPE_BODY_PREFIX = 'ptah:parent-envelope-body:v1:';
export const PARENT_COMPLETION_OUTBOX_PREFIX =
  'ptah:parent-completion-outbox:v1:';
export const PARENT_COMPLETION_KEYS_PREFIX = 'ptah:parent-completion-keys:v1:';
export const PARENT_TOMBSTONE_KEY = 'ptah:deleted-parent-sessions:v1';

/** Same limit as `MAX_AGENT_REPORT_LENGTH` (agent-report-router); not imported to avoid a cycle. */
export const PARENT_ENVELOPE_MAX_BODY_CHARS = 1_048_576;
const MAX_BODY_CHARS = PARENT_ENVELOPE_MAX_BODY_CHARS;
const timestamp = z.number().int().nonnegative();
const deliveryId = z
  .string()
  .regex(/^lane-delivery:\S{1,480}$/)
  .transform((value) => value as `lane-delivery:${string}`);
/**
 * Who produced an envelope. Absent on records written before child sessions
 * could queue reports; absent means a lane (`agent`).
 */
const originKind = z.enum(['agent', 'session']).optional();
/**
 * The parent ids a child session was recorded under when its report was accepted. The child
 * registry is lost at a host restart; this is what remains to verify the recipient. Only in the
 * index record: the body schema is strict, so an older build could not read a body that has it.
 * A crash between the body write and the index write loses it: such a row waits for a live record.
 */
const sessionOwner = z
  .object({
    tab: z.string().min(1).max(200).optional(),
    sdk: z.string().min(1).max(200).optional(),
  })
  .strip();
export type ParentSessionOwner = Readonly<z.infer<typeof sessionOwner>>;
const agentIdSchema = z
  .string()
  .refine(AgentId.validate)
  .transform(AgentId.from);

export const ParentEnvelopeRecordSchema = z
  .object({
    id: deliveryId,
    parentSessionId: z.string().min(1).max(200),
    agentId: z.string().min(1).max(200),
    kind: z.enum(['report', 'completion']),
    dedupeKey: z.string().regex(/^\S{1,470}$/),
    verdict: z
      .enum(['delivered', 'no-deliverable', 'unverified', 'failed', 'stopped'])
      .optional(),
    stopReason: z.enum(LANE_STOP_REASONS).optional(),
    originName: z.string().min(1).max(200).optional(),
    originKind,
    sessionOwner: sessionOwner.optional(),
    createdAt: timestamp,
    updatedAt: timestamp,
    state: z.enum([
      'pending',
      'sending',
      'delivered',
      'blocked-retryable',
      'outcome-unknown',
      'cancelled',
    ]),
    attempts: z.number().int().nonnegative(),
    lastError: z.string().max(200).optional(),
    nextRetryAt: timestamp.optional(),
    attemptId: z.string().uuid().optional(),
    everDispatched: z.boolean().optional(),
    /**
     * Only on a claim (`sending`). `false`: claimed, nothing handed to the adapter yet, so a restart
     * may release it safely. `true`: the adapter call began, so the outcome after a restart is
     * unknown. Absent on a record written before this field existed: treated as `true`.
     */
    dispatchStarted: z.boolean().optional(),
    bodyBytes: z.number().int().nonnegative(),
    deliveredAt: timestamp.optional(),
    cancelledAt: timestamp.optional(),
    waitingReason: z.literal('parent-offline').optional(),
    // Strip, never reject: a record that a newer build wrote with an extra field must still restore.
  })
  .strip();
export type ParentEnvelopeRecord = z.infer<typeof ParentEnvelopeRecordSchema>;

export const ParentEnvelopeIndexSchema = z
  .object({
    version: z.literal(1),
    records: z.array(z.unknown()),
  })
  .strict();

export const ParentEnvelopeBodySchema = z
  .object({
    text: z.string().max(MAX_BODY_CHARS),
    envelopeId: deliveryId,
    parentSessionId: z.string().min(1).max(200),
    agentId: z.string().min(1).max(200),
    kind: z.enum(['report', 'completion']),
    dedupeKey: z.string().regex(/^\S{1,470}$/),
    verdict: z
      .enum(['delivered', 'no-deliverable', 'unverified', 'failed', 'stopped'])
      .optional(),
    stopReason: z.enum(LANE_STOP_REASONS).optional(),
    originName: z.string().min(1).max(200).optional(),
    originKind,
    createdAt: timestamp,
  })
  .strict();
export type ParentEnvelopeBody = z.infer<typeof ParentEnvelopeBodySchema>;

export const ParentTombstonePhaseSchema = z.enum([
  'intent',
  'metadata-deleted',
  'purged',
]);
export type ParentTombstonePhase = z.infer<typeof ParentTombstonePhaseSchema>;
export const ParentTombstoneRecordSchema = z
  .object({
    sessionId: z.string().min(1).max(200),
    phase: ParentTombstonePhaseSchema,
    markedAt: timestamp,
    updatedAt: timestamp,
    purgedAt: timestamp.optional(),
  })
  .strict()
  .refine(
    (record) => (record.phase === 'purged') === (record.purgedAt !== undefined),
  );
export type ParentTombstoneRecord = z.infer<typeof ParentTombstoneRecordSchema>;
export const ParentTombstoneIndexSchema = z
  .object({
    version: z.literal(1),
    records: z.array(z.unknown()).max(512),
  })
  .strict();
export class ParentTombstonePersistError extends Error {
  constructor(
    readonly sessionId: string,
    readonly phase: ParentTombstonePhase | 'cleared',
    cause: unknown,
  ) {
    super(`Parent tombstone ${phase} persist failed for ${sessionId}`, {
      cause,
    });
    this.name = 'ParentTombstonePersistError';
  }
}

export const ParentCompletionOutboxEntrySchema = z
  .object({
    dedupeKey: z.string().regex(/^\S{1,470}$/),
    agentId: agentIdSchema,
    parentSessionId: z.string().min(1).max(200),
    completedAt: z.string().datetime(),
    body: z.string().max(MAX_BODY_CHARS),
    verdict: z.enum([
      'delivered',
      'no-deliverable',
      'unverified',
      'failed',
      'stopped',
    ]),
    stopReason: z.enum(LANE_STOP_REASONS).optional(),
    originName: z.string().min(1).max(200),
    createdAt: timestamp,
  })
  .strict();
export type ParentCompletionOutboxEntry = z.infer<
  typeof ParentCompletionOutboxEntrySchema
>;
export const ParentCompletionOutboxSchema = z
  .object({
    version: z.literal(1),
    entries: z.array(z.unknown()),
  })
  .strict();

export const ParentCompletionKeySchema = z
  .object({
    dedupeKey: z.string().regex(/^\S{1,470}$/),
    state: z.enum(['accepted', 'cancelled']),
    at: timestamp,
  })
  .strict();
export type ParentCompletionKey = z.infer<typeof ParentCompletionKeySchema>;
export const ParentCompletionKeyShardSchema = z
  .object({
    version: z.literal(1),
    keys: z.array(z.unknown()),
  })
  .strict();
