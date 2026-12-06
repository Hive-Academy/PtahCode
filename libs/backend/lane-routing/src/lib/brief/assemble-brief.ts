/**
 * Pure projection `BriefInput -> DecisionBrief` (component 5, decision AD1).
 * Brief values are computed once; trace mode only adds `card.trace` and the
 * trace-only top-level fields, so both modes carry identical brief values
 * (R1.2).
 */
import type {
  BriefCard,
  DecisionBrief,
} from '../contracts/decision-brief.schema';
import { REFRESH_TRIGGERS } from '../contracts/decision-brief.schema';
import { REVIEW_PHASE_KINDS } from '../ranking/hard-constraints';
import { reviewFamilyOf } from '../ranking/review-family';
import type { BriefInput, BriefPhaseFacts } from './brief.types';
import { confidenceOf } from './confidence-band';
import { spawnDoOf } from './do-args';
import { evidenceHealth } from './evidence-health';
import { fallbackOptionsOf, fallbacksOf } from './fallbacks';
import { expiresAtOf, lanesLedger, routeWarnings, unavailableExecutors } from './lanes-ledger';
import { chosenCardWarnings, reviewsIgnored } from './warnings';
import { chosenWhy, unavailableWhy } from './why';

const LEARN: DecisionBrief['learn'] = {
  tool: 'ptah_outcome_report',
  afterRun: {
    deliverables: ['target', 'paths', 'taskId'],
    review: ['target', 'verdict', 'reviewerRunId'],
  },
  onFallback: { routingSource: 'pin' },
};

function isReview(facts: BriefPhaseFacts): boolean {
  return REVIEW_PHASE_KINDS.some((kind) => kind === facts.kind);
}

/**
 * R7.5: every review card carries `reviews`, chosen or unavailable — an
 * unavailable review card (e.g. a `reviewer-family` exclusion) is exactly
 * where the agent most needs to see which author families starved it.
 * `reviewerFamily` is null without a chosen candidate (the schema allows it).
 */
function reviewsOf(
  facts: BriefPhaseFacts,
  reviewerFamily: string | null,
): { covers: string[]; authorFamilies: string[]; reviewerFamily: string | null } {
  return {
    covers: [...(facts.coverage?.covers ?? [])],
    authorFamilies: [...new Set((facts.coverage?.authorFamilies ?? []).map(reviewFamilyOf))],
    reviewerFamily,
  };
}

function cardOf(facts: BriefPhaseFacts, input: BriefInput): BriefCard {
  const row = facts.row;
  const trace = input.detail === 'trace' ? { trace: row } : {};
  const review = isReview(facts);
  if (row.status === 'unavailable') {
    return {
      phase: facts.phaseId,
      kind: facts.kind,
      status: 'unavailable',
      source: row.source,
      do: null,
      why: unavailableWhy(row.exclusionReason, facts, row.pinRule),
      confidence: null,
      fallbacks: [],
      warnings: reviewsIgnored(facts),
      exclusion: { reason: row.exclusionReason, needsDisclosedFallback: row.needsDisclosedFallback },
      ...(review ? { reviews: reviewsOf(facts, null) } : {}),
      ...trace,
    };
  }
  const chosen = facts.chosen;
  const confidence = confidenceOf(facts);
  if (chosen === null || confidence === null) {
    throw new Error(`phase ${facts.phaseId} is chosen but has no scored pick`);
  }
  return {
    phase: facts.phaseId,
    kind: facts.kind,
    status: 'chosen',
    source: row.source,
    do: spawnDoOf(chosen, {
      routeId: input.routeId,
      phaseId: facts.phaseId,
      taskKind: row.taskKind,
      tier: row.tier,
      namedAccountParent: input.namedAccountParent,
    }),
    why: chosenWhy(facts, chosen, confidence),
    confidence,
    fallbacks: fallbacksOf(facts, input.routeId, input.namedAccountParent),
    warnings: chosenCardWarnings(facts, chosen, confidence, fallbackOptionsOf(facts), input),
    ...(review ? { reviews: reviewsOf(facts, reviewFamilyOf(chosen.candidate.family)) } : {}),
    report: review
      ? { kind: 'review' }
      : { kind: 'deliverables', taskKind: row.taskKind, routingSource: row.source },
    ...trace,
  };
}

export function assembleDecisionBrief(input: BriefInput): DecisionBrief {
  const phases = input.phases.map((facts) => cardOf(facts, input));
  const lanes = lanesLedger(input.phases, input.lanes);
  const { result } = input;
  const brief: DecisionBrief = {
    stage: 'gate-0.1',
    detail: input.detail,
    routeId: input.routeId,
    issuedAt: new Date(input.nowMs).toISOString(),
    expiresAt: new Date(expiresAtOf(input.nowMs, lanes, input.phases)).toISOString(),
    refreshIf: [...REFRESH_TRIGGERS],
    decidedBy: {
      mode: result.overallSource,
      decisionModel: input.decisionModel,
      asked: [...input.passes.asked],
      notAsked: [...input.passes.notAsked],
    },
    phases,
    unavailable: unavailableExecutors(input.phases, input.lanes),
    lanes,
    warnings: routeWarnings(input, lanes),
    evidence: evidenceHealth(input.phases),
    learn: LEARN,
    usage: {
      requests: result.usage.requests,
      inputTokens: result.usage.inputTokens,
      outputTokens: input.usageUnreported ? null : result.usage.outputTokens,
      ...(input.detail === 'trace' ? { costUsd: result.usage.costUsd } : {}),
    },
  };
  if (input.detail !== 'trace') return brief;
  return {
    ...brief,
    overallSource: result.overallSource,
    overallConfidence: result.overallConfidence,
    excluded: result.excluded,
    reasons: result.reasons,
  };
}
