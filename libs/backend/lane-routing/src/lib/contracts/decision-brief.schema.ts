/**
 * Decision Brief: the default `gate-0.1` wire result of `ptah_route_decide`
 * (Requirements R1-R12). Zod is the source of truth; the types are `z.infer`.
 *
 * `GateResult` stays the in-process decision object. The brief is a pure
 * projection of it; in `detail: 'trace'` each card nests its roster row as
 * `card.trace` (decision AD2) and the top level gains the trace-only fields.
 */
import { z } from 'zod';
import {
  OUTCOME_TASK_KINDS,
  PHASE_KINDS,
  type LaneLimitState,
} from '@ptah-extension/shared';
import {
  BRIEF_FALLBACKS_MAX,
  BRIEF_WHY_MAX,
  MAX_DECISION_REQUESTS,
  WARNING_DETAIL_MAX,
} from '../routing-constants';
import {
  PHASE_EXCLUSION_REASONS,
  REVIEW_PHASE_KINDS,
} from '../ranking/hard-constraints';
import { BRIEF_DETAILS } from './route-decide-args.schema';
import {
  ChosenEntrySchema,
  ConfidenceSchema,
  ExcludedSchema,
  MODEL_TIERS,
  ModelEffortSchema,
  PreflightWireSchema,
  UnavailableEntrySchema,
} from './route-decide-result.schema';

export { BRIEF_DETAILS, type BriefDetail } from './route-decide-args.schema';

/** The decisive factor of a pick; `why` names it as a literal token (R3.2). */
export const DECIDED_BY = [
  'evidence',
  'seed',
  'preference',
  'limit',
  'policy-override',
  'pin',
  'model-choice',
  'rotation',
  'tie-break',
  'only-eligible',
] as const;

/** What the agent observes for the primary before it takes a fallback (R5.2a). */
export const FALLBACK_TRIGGERS = [
  'at-limit',
  'spawn-failed',
  'spawn-refused',
  'run-failed',
  'review-rejected',
] as const;

/** Closed warning enum (R6.1, plus `recent-usage-limit` for R21.1). */
export const WARNING_CODES = [
  'lane-default-model',
  'cold-evidence',
  'tie-break',
  'decided-by-rotation',
  'model-list-timeout',
  'limit-unknown',
  'near-limit',
  'near-limit-concentration',
  'independence-weakened',
  'effort-below-policy',
  'effort-not-sent',
  'question-cap',
  'policy-override',
  'no-fallback',
  'seed-stale',
  'seed-unmatched',
  'usage-unreported',
  'model-proposal-rejected',
  'partial-limit',
  'reviews-ignored',
  'recent-usage-limit',
  'burn-rate',
  'pin-not-user-named',
] as const;

export const REFRESH_TRIGGERS = [
  'expired',
  'host-restarted',
  'lane-state-changed',
  'route-evicted',
] as const;

/** Phase-independent reasons that remove a whole executor (R8.1). */
export const UNAVAILABLE_STATES = [
  'not-installed',
  'disabled',
  'at-limit',
  'unhealthy',
  'missing-capability',
  'capability-unknown',
] as const;

const LANE_LIMIT_STATES = [
  'at-limit',
  'near-limit',
  'confirmed-room',
  'unknown',
] as const satisfies readonly LaneLimitState[];

const CARD_SOURCES = ['model', 'ranking', 'pin'] as const;
const ROUTED_SOURCES = ['model', 'ranking', 'mixed'] as const;
const TRUNCATABLE = ['fallbacks', 'warnings'] as const;

const IsoTimeSchema = z.iso.datetime({ offset: true });

const StandardWarningSchema = z
  .object({
    code: z.enum(WARNING_CODES).exclude(['pin-not-user-named']),
    lane: z.string().min(1).max(64).optional(),
    detail: z.string().max(WARNING_DETAIL_MAX).optional(),
  })
  .strict();

export const BriefWarningSchema = z.discriminatedUnion('code', [
  StandardWarningSchema,
  StandardWarningSchema.extend({
    code: z.literal('pin-not-user-named'),
    ignoredLane: z.string().min(1),
    startedLane: z.string().min(1).nullable(),
  }),
]);

const RouteArgSchema = z
  .object({
    routeId: z.string().min(1).max(64),
    phaseId: z.string().min(1),
  })
  .strict();

/**
 * `args` holds only routing keys the named tool accepts. The agent adds the
 * phase prompt (and `branch` for a child session) before the call (R2).
 */
const LaneSpawnDoSchema = z
  .object({
    tool: z.literal('ptah_agent_spawn'),
    args: z
      .object({
        cli: z.string().min(1).optional(),
        ptahCliId: z.string().min(1).optional(),
        model: z.string().min(1).optional(),
        modelTier: z.enum(MODEL_TIERS).optional(),
        effort: ModelEffortSchema.optional(),
        taskKind: z.enum(OUTCOME_TASK_KINDS),
        route: RouteArgSchema,
      })
      .strict()
      .superRefine((args, ctx) => {
        if ((args.cli === undefined) === (args.ptahCliId === undefined)) {
          ctx.addIssue({
            code: 'custom',
            path: ['cli'],
            message: 'a lane spawn names exactly one of cli or ptahCliId',
          });
        }
      }),
  })
  .strict();

const SubagentDoSchema = z
  .object({
    tool: z.literal('Agent'),
    args: z
      .object({
        subagent_type: z.string().min(1),
        model: z.enum(MODEL_TIERS),
      })
      .strict(),
  })
  .strict();

const ChildSessionDoSchema = z
  .object({
    tool: z.literal('ptah_session_start'),
    args: z
      .object({
        model: z.string().min(1).optional(),
        effort: ModelEffortSchema.optional(),
      })
      .strict(),
  })
  .strict();

export const SpawnDoSchema = z.discriminatedUnion('tool', [
  LaneSpawnDoSchema,
  SubagentDoSchema,
  ChildSessionDoSchema,
]);

export const ConfidenceBriefSchema = z
  .object({
    band: z.enum(['high', 'medium', 'low']),
    n: z.number().int().nonnegative(),
    margin: z.number().int().nullable(),
    limit: z.enum(['room', 'near', 'unknown']),
    decidedBy: z.enum(DECIDED_BY),
  })
  .strict();

export const ReportPrefillSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('deliverables'),
      taskKind: z.enum(OUTCOME_TASK_KINDS),
      routingSource: z.enum(CARD_SOURCES),
    })
    .strict(),
  z.object({ kind: z.literal('review') }).strict(),
]);

export const ReviewsSchema = z
  .object({
    covers: z.array(z.string()),
    authorFamilies: z.array(z.string()),
    reviewerFamily: z.string().nullable(),
  })
  .strict();

export const BriefFallbackSchema = z
  .object({
    on: z.array(z.enum(FALLBACK_TRIGGERS)).min(1),
    do: SpawnDoSchema,
  })
  .strict();

const CardExclusionSchema = z
  .object({
    reason: z.enum(PHASE_EXCLUSION_REASONS),
    needsDisclosedFallback: z.boolean(),
  })
  .strict();

type SpawnDo = z.infer<typeof SpawnDoSchema>;

/** The executor id a `do` names, in the candidate-id form `unavailable[]` uses. */
function executorOfDo(spawn: SpawnDo): string {
  switch (spawn.tool) {
    case 'ptah_agent_spawn':
      return spawn.args.cli ?? spawn.args.ptahCliId ?? '';
    case 'Agent':
      return `subagent:${spawn.args.subagent_type}`;
    case 'ptah_session_start':
      return 'child-session';
  }
}

function isReviewKind(kind: string): boolean {
  return REVIEW_PHASE_KINDS.some((entry) => entry === kind);
}

/**
 * Cross-field rules: a chosen card carries `do`, `confidence` and `report`,
 * and its `why` names `confidence.decidedBy` (R3.2). An unavailable card
 * carries `exclusion` and nothing to run; `reviewer-family` keeps the
 * disclosed-fallback invariant (R7.6) and `source` is `pin` exactly when the
 * reason is `pin-unavailable`.
 */
export const BriefCardSchema = z
  .object({
    phase: z.string().min(1),
    kind: z.enum(PHASE_KINDS),
    status: z.enum(['chosen', 'unavailable']),
    source: z.enum(CARD_SOURCES),
    do: SpawnDoSchema.nullable(),
    why: z.string().max(BRIEF_WHY_MAX),
    confidence: ConfidenceBriefSchema.nullable(),
    fallbacks: z.array(BriefFallbackSchema).max(BRIEF_FALLBACKS_MAX),
    warnings: z.array(BriefWarningSchema),
    reviews: ReviewsSchema.optional(),
    report: ReportPrefillSchema.optional(),
    exclusion: CardExclusionSchema.optional(),
    truncated: z.array(z.enum(TRUNCATABLE)).min(1).max(TRUNCATABLE.length).optional(),
    trace: z
      .discriminatedUnion('status', [ChosenEntrySchema, UnavailableEntrySchema])
      .optional(),
  })
  .strict()
  .superRefine((card, ctx) => {
    const issue = (path: (string | number)[], message: string): void => {
      ctx.addIssue({ code: 'custom', path, message });
    };
    const review = isReviewKind(card.kind);

    if (card.status === 'chosen') {
      if (card.do === null) issue(['do'], 'a chosen card needs do');
      if (card.confidence === null) {
        issue(['confidence'], 'a chosen card needs confidence');
      } else if (!card.why.includes(card.confidence.decidedBy)) {
        issue(['why'], 'why must name confidence.decidedBy');
      }
      if (card.report === undefined) issue(['report'], 'a chosen card needs report');
      if (card.exclusion !== undefined) {
        issue(['exclusion'], 'a chosen card has no exclusion');
      }
      if (review && card.reviews === undefined) {
        issue(['reviews'], 'a chosen review card needs reviews');
      }
    } else {
      if (card.do !== null) issue(['do'], 'an unavailable card has no do');
      if (card.confidence !== null) {
        issue(['confidence'], 'an unavailable card has no confidence');
      }
      if (card.fallbacks.length > 0) {
        issue(['fallbacks'], 'an unavailable card has no fallbacks');
      }
      if (card.report !== undefined) {
        issue(['report'], 'an unavailable card has no report');
      }
      if (card.source === 'model') {
        issue(['source'], "an unavailable card source is 'pin' or 'ranking'");
      }
      if (card.exclusion === undefined) {
        issue(['exclusion'], 'an unavailable card needs exclusion');
      } else {
        if (
          card.exclusion.reason === 'reviewer-family' &&
          !card.exclusion.needsDisclosedFallback
        ) {
          issue(
            ['exclusion', 'needsDisclosedFallback'],
            'a reviewer-family card needs the disclosed fallback',
          );
        }
        if (
          (card.source === 'pin') !==
          (card.exclusion.reason === 'pin-unavailable')
        ) {
          issue(
            ['source'],
            "source must be 'pin' exactly when exclusion.reason is 'pin-unavailable'",
          );
        }
      }
    }

    if (card.report !== undefined && (card.report.kind === 'review') !== review) {
      issue(['report', 'kind'], "report.kind is 'review' exactly for review-kind cards");
    }

    const routed: { path: (string | number)[]; spawn: SpawnDo }[] = [];
    if (card.do !== null) routed.push({ path: ['do'], spawn: card.do });
    card.fallbacks.forEach((fallback, index) => {
      routed.push({ path: ['fallbacks', index, 'do'], spawn: fallback.do });
    });
    for (const { path, spawn } of routed) {
      if (
        spawn.tool === 'ptah_agent_spawn' &&
        spawn.args.route.phaseId !== card.phase
      ) {
        issue([...path, 'args', 'route', 'phaseId'], 'route.phaseId must equal the card phase');
      }
    }

    if (card.trace !== undefined) {
      if (card.trace.phaseId !== card.phase) {
        issue(['trace', 'phaseId'], 'trace.phaseId must equal the card phase');
      }
      if (card.trace.status !== card.status) {
        issue(['trace', 'status'], 'trace.status must equal the card status');
      }
    }
  });

export const LaneLedgerSchema = z
  .object({
    lane: z.string().min(1),
    phases: z.array(z.string()),
    limit: z.enum(LANE_LIMIT_STATES),
    window: z
      .object({
        name: z.string().min(1),
        usedPct: z.number().min(0).nullable(),
        resetsAt: IsoTimeSchema.nullable(),
      })
      .strict()
      .optional(),
    modelsAtLimit: z
      .object({
        models: z.array(z.string().min(1)).min(1),
        window: z.string().min(1),
      })
      .strict()
      .optional(),
    projectedBurn: z.null(),
  })
  .strict();

const UnavailableExecutorSchema = z
  .object({
    executor: z.string().min(1),
    state: z.enum(UNAVAILABLE_STATES),
  })
  .strict();

const EvidenceSchema = z
  .object({
    cold: z.array(
      z
        .object({
          lane: z.string().min(1),
          taskKind: z.enum(OUTCOME_TASK_KINDS),
          n: z.number().int().nonnegative(),
        })
        .strict(),
    ),
    next: z
      .object({
        phase: z.string().min(1),
        try: z
          .object({
            executor: z.string().min(1),
            model: z.string().min(1).optional(),
          })
          .strict(),
        why: z.string().max(BRIEF_WHY_MAX),
      })
      .strict()
      .nullable(),
  })
  .strict();

const LearnSchema = z
  .object({
    tool: z.literal('ptah_outcome_report'),
    afterRun: z
      .object({
        deliverables: z.tuple([
          z.literal('target'),
          z.literal('paths'),
          z.literal('taskId'),
        ]),
        review: z.tuple([
          z.literal('target'),
          z.literal('verdict'),
          z.literal('reviewerRunId'),
        ]),
      })
      .strict(),
    onFallback: z.object({ routingSource: z.literal('pin') }).strict(),
  })
  .strict();

const BriefUsageSchema = z
  .object({
    requests: z.number().int().min(0).max(MAX_DECISION_REQUESTS),
    inputTokens: z.number().int().nullable(),
    outputTokens: z.number().int().nullable(),
    costUsd: z.number().nullable().optional(),
  })
  .strict();

/**
 * Route-level rules: a brief carries no trace field (R1.1), and no card or
 * fallback names an executor that `unavailable[]` lists (R8.1).
 */
export const DecisionBriefSchema = z
  .object({
    stage: z.literal('gate-0.1'),
    detail: z.enum(BRIEF_DETAILS),
    routeId: z.string().min(1).max(64),
    issuedAt: IsoTimeSchema,
    expiresAt: IsoTimeSchema,
    refreshIf: z.array(z.enum(REFRESH_TRIGGERS)),
    decidedBy: z
      .object({
        mode: z.enum(ROUTED_SOURCES),
        decisionModel: z.string().nullable(),
        asked: z.array(z.string()),
        notAsked: z.array(z.string()),
      })
      .strict(),
    phases: z.array(BriefCardSchema),
    unavailable: z.array(UnavailableExecutorSchema),
    lanes: z.array(LaneLedgerSchema),
    warnings: z.array(BriefWarningSchema),
    evidence: EvidenceSchema,
    learn: LearnSchema,
    usage: BriefUsageSchema,
    // Trace-only top level (detail: 'trace').
    overallSource: z.enum(ROUTED_SOURCES).optional(),
    overallConfidence: ConfidenceSchema.optional(),
    excluded: z.array(ExcludedSchema).optional(),
    reasons: z.array(z.string()).optional(),
    traceOmitted: z.number().int().nonnegative().optional(),
  })
  .strict()
  .superRefine((brief, ctx) => {
    const issue = (path: (string | number)[], message: string): void => {
      ctx.addIssue({ code: 'custom', path, message });
    };

    if (Date.parse(brief.expiresAt) < Date.parse(brief.issuedAt)) {
      issue(['expiresAt'], 'expiresAt must not precede issuedAt');
    }

    if (brief.detail === 'brief') {
      brief.phases.forEach((card, index) => {
        if (card.trace !== undefined) {
          issue(['phases', index, 'trace'], "a 'brief' result carries no trace");
        }
      });
      for (const key of [
        'overallSource',
        'overallConfidence',
        'excluded',
        'reasons',
        'traceOmitted',
      ] as const) {
        if (brief[key] !== undefined) {
          issue([key], `${key} is a trace field; a 'brief' result omits it`);
        }
      }
      if (brief.usage.costUsd !== undefined) {
        issue(['usage', 'costUsd'], "usage.costUsd is a trace field; a 'brief' result omits it");
      }
    }

    const unavailable = new Set<string>();
    brief.unavailable.forEach((entry, index) => {
      if (unavailable.has(entry.executor)) {
        issue(['unavailable', index, 'executor'], 'an executor is listed once');
      }
      unavailable.add(entry.executor);
    });
    brief.phases.forEach((card, index) => {
      const named: { path: (string | number)[]; spawn: SpawnDo }[] = [];
      if (card.do !== null) named.push({ path: ['phases', index, 'do'], spawn: card.do });
      card.fallbacks.forEach((fallback, fallbackIndex) => {
        named.push({
          path: ['phases', index, 'fallbacks', fallbackIndex, 'do'],
          spawn: fallback.do,
        });
      });
      for (const { path, spawn } of named) {
        const executor = executorOfDo(spawn);
        if (unavailable.has(executor)) {
          issue(path, `${executor} is listed in unavailable[] and cannot be named`);
        }
      }
    });
  });

/** What `ptah_route_decide` returns: pre-flight, or the gate-0.1 brief. */
export const RouteDecideWireSchema = z.union([
  PreflightWireSchema,
  DecisionBriefSchema,
]);

export type DecidedBy = (typeof DECIDED_BY)[number];
export type FallbackTrigger = (typeof FALLBACK_TRIGGERS)[number];
export type WarningCode = (typeof WARNING_CODES)[number];
export type RefreshTrigger = (typeof REFRESH_TRIGGERS)[number];
export type UnavailableState = (typeof UNAVAILABLE_STATES)[number];
export type BriefWarning = z.infer<typeof BriefWarningSchema>;
export type { SpawnDo };
export type ConfidenceBrief = z.infer<typeof ConfidenceBriefSchema>;
export type ReportPrefill = z.infer<typeof ReportPrefillSchema>;
export type BriefReviews = z.infer<typeof ReviewsSchema>;
export type BriefFallback = z.infer<typeof BriefFallbackSchema>;
export type BriefCard = z.infer<typeof BriefCardSchema>;
export type LaneLedgerEntry = z.infer<typeof LaneLedgerSchema>;
export type UnavailableExecutor = z.infer<typeof UnavailableExecutorSchema>;
export type DecisionBrief = z.infer<typeof DecisionBriefSchema>;
export function withIgnoredLanePins(brief: DecisionBrief, ignoredByPhase: ReadonlyMap<string, string>): DecisionBrief {
  return {
    ...brief,
    phases: brief.phases.map((card) => {
      const ignoredLane = ignoredByPhase.get(card.phase);
      if (ignoredLane === undefined) return card;
      const startedLane = card.do?.tool === 'ptah_agent_spawn' ? executorOfDo(card.do) : null;
      return { ...card, warnings: [...card.warnings, { code: 'pin-not-user-named', ignoredLane, startedLane }] };
    }),
  };
}
export type RouteDecideWire = z.infer<typeof RouteDecideWireSchema>;
