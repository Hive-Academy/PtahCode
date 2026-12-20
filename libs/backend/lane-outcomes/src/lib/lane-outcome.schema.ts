import { z } from 'zod';
import {
  EFFORT_DISPOSITIONS,
  LANE_LIMIT_WINDOW_KINDS,
  MACHINE_CAPABILITIES,
  MAX_OUTCOME_EFFORT_LENGTH,
  OUTCOME_FIRST_CI_RESULTS,
  OUTCOME_ORIGINS,
  OUTCOME_SKILL_DELIVERIES,
  OUTCOME_EFFORT_SOURCES,
  OUTCOME_MODEL_SOURCES,
  STORED_LANE_FAILURE_CLASSES,
  OUTCOME_ROUTING_SOURCES,
  OUTCOME_TASK_KIND_SOURCES,
  OUTCOME_TASK_KINDS,
  PHASE_KINDS,
  VALUE_PROVENANCE,
} from '@ptah-extension/shared';

export const OutcomeTargetSchema = z.union([
  z.object({ runId: z.string().min(1).max(200) }).strict(),
  z.object({ agentId: z.string().min(1).max(200) }).strict(),
]);

export const OutcomeReportArgsSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('deliverables'),
      target: OutcomeTargetSchema,
      paths: z
        .array(z.string().min(1).max(1024))
        .max(20)
        .describe(
          'Deliverable files: absolute paths inside the workspace, or workspace-relative paths. At most 20.',
        ),
      taskKind: z.enum(OUTCOME_TASK_KINDS).optional(),
      taskId: z.string().min(1).max(200).optional(),
      routingSource: z.enum(OUTCOME_ROUTING_SOURCES).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('review'),
      target: OutcomeTargetSchema,
      verdict: z.enum(['approved', 'rejected', 'revise']),
      reviewerRunId: z.string().min(1).max(200).optional(),
    })
    .strict(),
]);

const nonnegative = z.number().finite().nonnegative();
const RESOLVED_VALUE_PROVENANCE = ['native', 'unknown'] as const;
const outcomeModelId = z.string().min(1).max(200).nullable().default(null);
const outcomeEffort = z
  .string()
  .min(1)
  .max(MAX_OUTCOME_EFFORT_LENGTH)
  .nullable()
  .default(null);
// Allows the `[1m]` suffix a supported model id can carry (child-model-tier.ts).
const identifier = z.string().min(1).max(200).regex(/^[\w.:@+/~[\]-]+$/);
const capabilities = z.array(z.enum(MACHINE_CAPABILITIES));
const epochMs = z.number().int().finite().positive();
const candidate = z.object({
  lane: identifier,
  model: identifier,
  effort: identifier.nullable(),
  contextTokens: nonnegative.int().nullable(),
  machineCapabilities: capabilities.nullable(),
  limitState: identifier.nullable(),
  usedPct: nonnegative.nullable(),
  hoursToReset: nonnegative.nullable(),
  billing: identifier.nullable(),
  score: z.number().finite().optional(),
}).strict();

export const OutcomeDecisionSnapshotSchema = z.object({
  decidedAt: epochMs,
  chosenIndex: nonnegative.int(),
  candidates: z.array(candidate),
}).strict().refine(({ chosenIndex, candidates }) => chosenIndex < candidates.length);

const origin = z.enum(OUTCOME_ORIGINS).nullable().default(null).catch(null);
const flag = z.boolean().nullable().default(null).catch(null);
const count = nonnegative.int().nullable().default(null).catch(null);
const timestamp = epochMs.nullable().default(null).catch(null);
const jsonText = z.string().nullable().default(null);

export const LaneOutcomeRowSchema = z.object({
  runId: z.string().min(1),
  executorKind: z.enum(['cli', 'ptah-cli', 'subagent']),
  laneId: z.string().min(1),
  agentId: z.string().min(1),
  subagentSessionId: z.string().min(1).nullable().optional(),
  parentSessionId: z.string().min(1).nullable().optional(),
  workspaceRoot: z.string().min(1).nullable().optional(),
  family: z.string().min(1),
  provider: z.string().nullable(),
  model: z.string().min(1),
  role: z.string().nullable(),
  taskKind: z.enum(OUTCOME_TASK_KINDS).nullable(),
  taskKindSource: z.enum(OUTCOME_TASK_KIND_SOURCES).nullable().default(null),
  /** Null for rows before migration 0075 and for lanes without a phase. */
  phaseKind: z.enum(PHASE_KINDS).nullable().default(null),
  taskId: z.string().nullable(),
  verdict: z.enum(['delivered', 'no-deliverable', 'unverified', 'failed']),
  failureClass: z.enum(STORED_LANE_FAILURE_CLASSES).nullable(),
  startedAt: nonnegative.nullable(),
  endedAt: nonnegative,
  durationMs: nonnegative.nullable(),
  inputTokens: nonnegative.nullable(),
  outputTokens: nonnegative.nullable(),
  costUsd: nonnegative.nullable(),
  routingSource: z.enum(OUTCOME_ROUTING_SOURCES),
  reviseRounds: nonnegative.int(),
  finalReview: z.enum(['approved', 'rejected']).nullable(),
  deliverablesDeclaredAt: nonnegative.nullable(),
  telemetryJoin: z.enum([
    'matched',
    'unmatched',
    'ambiguous',
    'unavailable',
    'not-applicable',
  ]),
  skillsLoaded: z.array(z.string()).nullable(),
  sessionEvidenceClass: z.string().nullable(),
  modelSource: z.enum(OUTCOME_MODEL_SOURCES).nullable().default(null),
  resolvedModel: outcomeModelId,
  resolvedModelProvenance: z
    .enum(RESOLVED_VALUE_PROVENANCE)
    .nullable()
    .default(null),
  requestedEffort: outcomeEffort,
  effort: outcomeEffort,
  effortSource: z.enum(OUTCOME_EFFORT_SOURCES).nullable().default(null),
  effortProvenance: z.enum(VALUE_PROVENANCE).nullable().default(null),
  effortDisposition: z.enum(EFFORT_DISPOSITIONS).nullable().default(null),
  resolvedEffort: outcomeEffort,
  resolvedEffortProvenance: z
    .enum(RESOLVED_VALUE_PROVENANCE)
    .nullable()
    .default(null),
  routedModel: outcomeModelId,
  routedEffort: outcomeEffort,
  routeId: z.string().nullable().default(null),
  phaseId: z.string().nullable().default(null),
  calibrationTaskType: z.string().max(128).nullable().default(null),
  calibrationDepth: z.string().max(128).nullable().default(null),
  proposalTaskType: z.string().max(128).nullable().default(null),
  proposalDepth: z.string().max(128).nullable().default(null),
  calibrationProposalConfidence: z.number().finite().min(0).max(1).nullable().default(null),
  // Older rows can contain a blank model. Keep them readable as unattributed.
  decisionModel: z.string().max(128).nullable().default(null)
    .transform((model) => model?.trim() || null),
  proposalConfidence: z
    .number()
    .finite()
    .min(0)
    .max(1)
    .nullable()
    .default(null),
  // Null for rows before migration 0089. A corrupt stored value reads as null.
  limitWindowKind: z.enum(LANE_LIMIT_WINDOW_KINDS).nullable().default(null).catch(null),
  limitResetAt: z
    .number()
    .int()
    .finite()
    .positive()
    .nullable()
    .default(null)
    .catch(null),
  hostVersion: z.string().regex(/^\d+\.\d+\.\d+$/).nullable().default(null).catch(null),
  decisionSnapshotJson: jsonText,
  phaseKindOrigin: origin,
  machineCapabilitiesJson: jsonText,
  machineCapabilitiesOrigin: origin,
  plannedTokens: count,
  plannedTokensOrigin: origin,
  userVerifiedPin: flag,
  overlapped: flag,
  baseCommit: z.string().nullable().default(null).catch(null),
  headSha: z.string().regex(/^[\da-f]{40}$/i).nullable().default(null).catch(null),
  skillsDeliveredJson: jsonText,
  skillDelivery: z.enum(OUTCOME_SKILL_DELIVERIES).nullable().default(null).catch(null),
  prKey: z.string().regex(/^[^/\s#]+\/[^/\s#]+#\d+$/).nullable().default(null).catch(null),
  firstCiCommit: z.string().nullable().default(null).catch(null),
  firstCiResult: z.enum(OUTCOME_FIRST_CI_RESULTS).nullable().default(null).catch(null),
  firstCiStartedAt: timestamp,
  firstCiCompletedAt: timestamp,
  firstCiContradictedAt: timestamp,
  unclaimedShare: nonnegative.max(1).nullable().default(null).catch(null),
  filesChanged: count,
  linesChanged: count,
  rework: flag,
});

/** Native record shape used by memory, host snapshots and decoded SQLite rows. */
export const LaneOutcomeRecordSchema = LaneOutcomeRowSchema.omit({
  decisionSnapshotJson: true,
  machineCapabilitiesJson: true,
  skillsDeliveredJson: true,
}).extend({
  decisionSnapshot: OutcomeDecisionSnapshotSchema.nullable().default(null).catch(null),
  machineCapabilities: capabilities.transform((items) => items.sort()).nullable().default(null).catch(null),
  skillsDelivered: z.array(z.string()).nullable().default(null).catch(null),
});
