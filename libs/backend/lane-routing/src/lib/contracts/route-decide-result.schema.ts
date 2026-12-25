import { z } from 'zod';
import {
  EFFORT_DISPOSITIONS,
  MAX_OUTCOME_EFFORT_LENGTH,
  OUTCOME_TASK_KINDS,
  TASK_TYPES,
  PHASE_KINDS,
  VALUE_PROVENANCE,
  type LaneLimitState,
  type OutcomeRoutingSource,
  type ProviderAccountUsageStatus,
} from '@ptah-extension/shared';
import type { LaneModelEntry } from '../lane-model-listing.port';
import {
  MAX_DECISION_REQUESTS,
  ROUTING_RULE_ID_PATTERN,
} from '../routing-constants';
import { DEPTHS } from './route-decide-args.schema';

export const FALLBACK_CAUSES = [
  'timeout',
  'unreachable',
  'auth',
  'provider-error',
  'bad-output',
  'low-confidence',
  'payload-too-large',
  'question-limit',
  'deadline',
  'model-cold',
  'model-busy',
  'question-cap',
  /** The request held no question for the phase, for example with one option left. */
  'no-question',
  /** The model chose an executor of the family that wrote the work. */
  'author-conflict',
  /** The model answered, but its weighted choice did not beat the ranking. */
  'ranking-held',
] as const;
export const EXCLUSION_RULES = [
  'at-limit',
  'unhealthy',
  'disabled',
  'not-installed',
  'missing-capability',
  'capability-unknown',
  'reviewer-family',
  'pruned',
  'not-listed',
] as const;
/** A listed model's provenance, plus `lane-default` for unknown or auto models. */
export const PROVENANCE = [
  'reported',
  'fallback',
  'configured',
  'tier',
  'lane-default',
] as const satisfies readonly (LaneModelEntry['provenance'] | 'lane-default')[];

type RoutedSource = Exclude<OutcomeRoutingSource, 'not-routed'>;

const CHOSEN_SOURCES = [
  'model',
  'ranking',
  'pin',
] as const satisfies readonly RoutedSource[];
const UNAVAILABLE_SOURCES = [
  'pin',
  'ranking',
] as const satisfies readonly RoutedSource[];

export const ConfidenceSchema = z.number().min(0).max(1).nullable();
const FallbackCauseSchema = z.enum(FALLBACK_CAUSES).nullable();
/**
 * The decision model's proposal (internal and trace). `value` is the decoded
 * label (a TASK_TYPES or DEPTHS member, or `<executorId>/<model>`) and
 * `threshold` is `CONFIDENCE_THRESHOLD` (Requirement R18.1). Both are optional
 * until the pipeline fills them; older records carry `option` only.
 */
const ModelProposalSchema = z
  .object({
    option: z.string(),
    value: z.string().nullable().optional(),
    confidence: ConfidenceSchema,
    threshold: z.number().min(0).max(1).optional(),
  })
  .strict()
  .nullable();
/** Pre-flight wire proposal: the decoded value only, never the opaque label (R18.1). */
const WireModelProposalSchema = z
  .object({
    value: z.string().nullable(),
    confidence: ConfidenceSchema,
    threshold: z.number().min(0).max(1),
  })
  .strict()
  .nullable();
const USER_RULE_PREFIX = 'user-rule:';
const ExclusionRuleSchema = z.union([
  z.enum(EXCLUSION_RULES),
  z.templateLiteral([USER_RULE_PREFIX, z.string()]).refine(
    (rule) => ROUTING_RULE_ID_PATTERN.test(rule.slice(USER_RULE_PREFIX.length)),
    'Invalid routing rule id',
  ),
]);
const PrunedCauseSchema = z.enum(['below-band', 'option-cap', 'payload-fit']);
const PreferenceSourceSchema = z.enum(['rule', 'call', 'configured']);
const ModelListStatusSchema = z.enum(['ok', 'timeout', 'error', 'empty', 'unregistered']);

const LimitEvidenceSchema = z.object({
  state: z.enum(['at-limit', 'near-limit', 'confirmed-room', 'unknown'] satisfies LaneLimitState[]),
  lookup: z.enum(['ok', 'no-owner', 'timeout', 'failed']).optional(),
  status: z.enum([
    'available',
    'unsupported-auth',
    'unsupported-config',
    'provider-unsupported',
    'cli-unavailable',
    'cli-version-unsupported',
    'service-unavailable',
    'stale',
    'no-usage-source',
  ] satisfies ProviderAccountUsageStatus[]).nullable(),
  readAt: z.number().nullable(),
}).strict();

export const MODEL_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export const ModelEffortSchema = z.enum(MODEL_EFFORTS);
export type ModelEffort = z.infer<typeof ModelEffortSchema>;

const ScorePartsSchema = z.object({
  prior: z.number(),
  learned: z.number(),
  preference: z.number(),
  limit: z.number(),
  exploration: z.number().optional(),
  priorSource: z.enum(['user', 'seed', 'neutral', 'local']).optional(),
  sampleCount: z.number().int().nonnegative().optional(),
  cellScore: z.number().optional(),
  override: z.number().optional(),
  overrideLabel: z.string().min(1).max(120).optional(),
  effort: ModelEffortSchema.optional(),
  evidence: z.enum(['pair', 'model', 'family', 'prior']).optional(),
  explore: z.literal(true).optional(),
}).strict();

const CandidateTraceSchema = z.object({
  candidate: z.string(),
  displayName: z.string(),
  total: z.number().nullable(),
  parts: ScorePartsSchema.optional(),
  disposition: z.enum(['chosen', 'ranked', 'excluded']),
  rule: ExclusionRuleSchema.optional(),
  cause: PrunedCauseSchema.optional(),
  limitEvidence: LimitEvidenceSchema.optional(),
  modelListStatus: ModelListStatusSchema.optional(),
  preferenceSource: PreferenceSourceSchema.optional(),
  overriddenPreferenceSources: z.array(PreferenceSourceSchema).optional(),
}).strict();

const traceFields = {
  candidates: z.array(CandidateTraceSchema).optional(),
  explanation: z.string().optional(),
  traceOmitted: z.number().int().nonnegative().optional(),
};

const ExclusionFieldsSchema = z.object({
  candidate: z.string(),
  rule: ExclusionRuleSchema,
  capability: z.literal('browser').optional(),
  cause: PrunedCauseSchema.optional(),
}).strict();

export const ExcludedSchema = ExclusionFieldsSchema.extend({ phaseId: z.string() });

export type UserRuleExclusion = `user-rule:${string}`;
export type PrunedCause = z.infer<typeof PrunedCauseSchema>;
export type PreferenceSource = z.infer<typeof PreferenceSourceSchema>;
export type ModelListStatus = z.infer<typeof ModelListStatusSchema>;
export type LimitEvidence = z.infer<typeof LimitEvidenceSchema>;
export type ScoreParts = z.infer<typeof ScorePartsSchema>;
export type CandidateTrace = z.infer<typeof CandidateTraceSchema>;

/** A lane is spawned by `cli` or `ptahCliId`; a subagent by its `role`. */
const ChosenExecutorSchema = z
  .object({
    kind: z.enum(['lane', 'subagent', 'child-session']),
    id: z.string().refine((id) => id !== 'unavailable'),
    cli: z.string().optional(),
    ptahCliId: z.string().optional(),
    role: z.string().optional(),
    phaseKind: z.enum(PHASE_KINDS).optional(),
    family: z.string(),
  })
  .strict()
  .superRefine((executor, ctx) => {
    if (
      executor.kind === 'lane' &&
      executor.cli === undefined &&
      executor.ptahCliId === undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['cli'],
        message: 'a lane executor needs cli or ptahCliId',
      });
    }
    if (executor.kind === 'subagent' && executor.role === undefined && executor.phaseKind === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['role'],
        message: 'a subagent executor needs a role or phase kind',
      });
    }
    if (executor.kind === 'child-session' && executor.id !== 'child-session') {
      ctx.addIssue({ code: 'custom', path: ['id'], message: 'a new child session has kind identity' });
    }
  });

export const MODEL_TIERS = ['haiku', 'sonnet', 'opus'] as const;
export const ModelTierSchema = z.enum(MODEL_TIERS);
export type ModelTier = z.infer<typeof ModelTierSchema>;

export const ChosenEntrySchema = z
  .object({
    phaseId: z.string(),
    status: z.literal('chosen'),
    executor: ChosenExecutorSchema,
    model: z.string(),
    belowFloorModel: z.string().optional(),
    tier: ModelTierSchema,
    effort: ModelEffortSchema,
    effortCheck: z.object({
      requested: ModelEffortSchema,
      provenance: z.enum(VALUE_PROVENANCE),
      supported: z.array(z.string().max(MAX_OUTCOME_EFFORT_LENGTH)).max(32).nullable(),
      inList: z.boolean().nullable(),
      expected: z.enum(EFFORT_DISPOSITIONS),
    }).strict().optional(),
    provenance: z.enum(PROVENANCE),
    // The additive total; preference points can lift it above SCORE_MAX (R15.1, AD11).
    score: z.number().int(),
    source: z.enum(CHOSEN_SOURCES),
    taskKind: z.enum(OUTCOME_TASK_KINDS),
    confidence: ConfidenceSchema,
    fallbackCause: FallbackCauseSchema,
    modelProposal: ModelProposalSchema,
    reason: z.string(),
    ...traceFields,
  })
  .strict();

/**
 * Cross-field rules (Requirement 2.3): `source` is `pin` exactly when the
 * exclusion reason is `pin-unavailable`, that reason names the rule the pin
 * broke, and `reviewer-family` needs the skill's disclosed fallback.
 */
export const UnavailableEntrySchema = z
  .object({
    phaseId: z.string(),
    status: z.literal('unavailable'),
    executor: z.literal('unavailable'),
    exclusionReason: z.enum([
      'no-eligible-candidate',
      'reviewer-family',
      'pin-unavailable',
      'missing-capability',
    ]),
    excludedBy: z.array(ExclusionFieldsSchema),
    pinRule: ExclusionRuleSchema.nullable(),
    needsDisclosedFallback: z.boolean(),
    source: z.enum(UNAVAILABLE_SOURCES),
    model: z.null(),
    tier: ModelTierSchema,
    effort: ModelEffortSchema,
    provenance: z.null(),
    score: z.null(),
    confidence: z.null(),
    fallbackCause: z.null(),
    reason: z.string(),
    ...traceFields,
  })
  .strict()
  .superRefine((entry, ctx) => {
    const pinUnavailable = entry.exclusionReason === 'pin-unavailable';
    if (pinUnavailable !== (entry.source === 'pin')) {
      ctx.addIssue({
        code: 'custom',
        path: ['source'],
        message:
          "source must be 'pin' exactly when exclusionReason is 'pin-unavailable'",
      });
    }
    if (pinUnavailable && entry.pinRule === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['pinRule'],
        message: 'a pin-unavailable entry must name the rule the pin broke',
      });
    }
    if (
      entry.exclusionReason === 'reviewer-family' &&
      !entry.needsDisclosedFallback
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['needsDisclosedFallback'],
        message: 'a reviewer-family entry needs the disclosed fallback',
      });
    }
  });

const UsageSchema = z
  .object({
    requests: z.number().int().min(0).max(MAX_DECISION_REQUESTS),
    inputTokens: z.number().int().nullable(),
    outputTokens: z.number().int().nullable(),
    costUsd: z.number().nullable(),
  })
  .strict();

/** Null with source `skill-table` is the skill-table signal (Requirement 2.2). */
const AnswerSchema = <T extends z.ZodType, P extends z.ZodType>(
  value: T,
  proposal: P,
) =>
  z
    .object({
      value: value.nullable(),
      source: z.enum(['model', 'skill-table']),
      confidence: ConfidenceSchema,
      fallbackCause: FallbackCauseSchema,
      modelProposal: proposal,
    })
    .strict()
    .superRefine((parsed, ctx) => {
      // Inside the generic factory TypeScript cannot resolve the `value` key
      // of `z.output<ZodNullable<T>>`; the widened view keeps it checked.
      const answer: { readonly source: string; readonly value?: unknown } =
        parsed;
      if (answer.source === 'model' && answer.value === null) {
        ctx.addIssue({
          code: 'custom',
          path: ['value'],
          message: 'a model answer must carry a value',
        });
      }
    });

export const PreflightResultSchema = z
  .object({
    stage: z.literal('pre-flight'),
    taskType: AnswerSchema(z.enum(TASK_TYPES), ModelProposalSchema),
    depth: AnswerSchema(z.enum(DEPTHS), ModelProposalSchema),
    overallConfidence: ConfidenceSchema,
    reasons: z.array(z.string()),
    usage: UsageSchema,
  })
  .strict();

/**
 * The pre-flight result as `ptah_route_decide` returns it: each proposal shows
 * its decoded value and the threshold it was held to, never the opaque option
 * label (Requirement R18.1, decision AD8).
 */
export const PreflightWireSchema = z
  .object({
    stage: z.literal('pre-flight'),
    taskType: AnswerSchema(z.enum(TASK_TYPES), WireModelProposalSchema),
    depth: AnswerSchema(z.enum(DEPTHS), WireModelProposalSchema),
    overallConfidence: ConfidenceSchema,
    reasons: z.array(z.string()),
    usage: UsageSchema,
  })
  .strict();

export const GateResultSchema = z
  .object({
    stage: z.literal('gate-0.1'),
    routeId: z.string().min(1).max(64).optional(),
    roster: z.array(
      z.discriminatedUnion('status', [
        ChosenEntrySchema,
        UnavailableEntrySchema,
      ]),
    ),
    overallSource: z.enum(['model', 'ranking', 'mixed']),
    overallConfidence: ConfidenceSchema,
    excluded: z.array(ExcludedSchema),
    reasons: z.array(z.string()),
    usage: UsageSchema,
  })
  .strict();

export const RouteDecideResultSchema = z.discriminatedUnion('stage', [
  PreflightResultSchema,
  GateResultSchema,
]);

export type PreflightResult = z.infer<typeof PreflightResultSchema>;
export type PreflightWire = z.infer<typeof PreflightWireSchema>;
export type GateResult = z.infer<typeof GateResultSchema>;
export type RouteDecideResult = z.infer<typeof RouteDecideResultSchema>;
export type ChosenEntry = z.infer<typeof ChosenEntrySchema>;
export type UnavailableEntry = z.infer<typeof UnavailableEntrySchema>;
