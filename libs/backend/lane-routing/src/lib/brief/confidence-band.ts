/**
 * Card `confidence` (R4): computed only from the evidence count, the margin,
 * the limit state and the decisive factor. A decision model's self-reported
 * confidence is never read (R4.3).
 */
import type {
  ConfidenceBrief,
  DecidedBy,
} from '../contracts/decision-brief.schema';
import type { RoutingCandidate } from '../ranking/candidate.types';
import {
  BLEND_PRIOR_WEIGHT,
  CLOSENESS_BAND,
  EXPLORATION_MIN_SAMPLES,
} from '../routing-constants';
import type { BriefOption, BriefPhaseFacts } from './brief.types';

export type BriefLimit = ConfidenceBrief['limit'];

/** `room` only for confirmed room; a non-lane executor is `unknown` (R16.3). */
export function limitOf(candidate: RoutingCandidate): BriefLimit {
  if (candidate.kind !== 'lane') return 'unknown';
  if (candidate.limitState === 'confirmed-room') return 'room';
  if (candidate.limitState === 'near-limit') return 'near';
  return 'unknown';
}

/** The best eligible pair of another executor, by total. */
export function runnerUpOf(facts: BriefPhaseFacts): BriefOption | null {
  const chosenId = facts.chosen?.candidate.id;
  return facts.ranked.find((option) => option.candidate.id !== chosenId) ?? null;
}

export function marginOf(facts: BriefPhaseFacts): number | null {
  const runner = runnerUpOf(facts);
  if (facts.chosen === null || runner === null) return null;
  return Math.round(facts.chosen.total - runner.total);
}

function eligibleExecutors(facts: BriefPhaseFacts): number {
  return new Set(facts.ranked.map((option) => option.candidate.id)).size;
}

/**
 * The decisive factor, in precedence order: pin, model-choice,
 * policy-override, only-eligible, rotation, tie-break, preference, limit,
 * evidence, seed.
 */
export function decidedByOf(facts: BriefPhaseFacts): DecidedBy {
  const chosen = facts.chosen;
  if (facts.row.source === 'pin') return 'pin';
  if (facts.row.source === 'model' && facts.modelRefined) return 'model-choice';
  if (chosen?.parts?.override !== undefined) return 'policy-override';
  if (eligibleExecutors(facts) <= 1) return 'only-eligible';
  if (facts.rotationChangedChoice) return 'rotation';
  const margin = marginOf(facts);
  if (margin === 0) return 'tie-break';
  if (facts.preferenceChangedChoice) return 'preference';
  const runner = runnerUpOf(facts);
  if (chosen?.parts !== undefined && runner?.parts !== undefined) {
    const gap = (key: 'prior' | 'learned' | 'preference' | 'limit'): number =>
      (chosen.parts?.[key] ?? 0) - (runner.parts?.[key] ?? 0);
    const largest = Math.max(gap('prior'), gap('learned'), gap('preference'), gap('limit'));
    if (largest > 0 && gap('preference') === largest) return 'preference';
    if (largest > 0 && gap('limit') === largest) return 'limit';
  }
  if ((chosen?.n ?? 0) > 0) return 'evidence';
  if (chosen?.parts?.priorSource === 'seed') return 'seed';
  return 'evidence';
}

export function bandOf(input: {
  readonly n: number;
  readonly margin: number | null;
  readonly limit: BriefLimit;
  readonly decidedBy: DecidedBy;
}): ConfidenceBrief['band'] {
  if (
    input.n < EXPLORATION_MIN_SAMPLES ||
    input.decidedBy === 'rotation' ||
    input.decidedBy === 'tie-break' ||
    input.limit === 'near'
  ) {
    return 'low';
  }
  if (input.n >= BLEND_PRIOR_WEIGHT && input.margin !== null && input.margin > CLOSENESS_BAND) {
    return 'high';
  }
  return 'medium';
}

export function confidenceOf(facts: BriefPhaseFacts): ConfidenceBrief | null {
  if (facts.chosen === null) return null;
  const n = facts.chosen.n;
  const margin = marginOf(facts);
  const limit = limitOf(facts.chosen.candidate);
  const decidedBy = decidedByOf(facts);
  return { band: bandOf({ n, margin, limit, decidedBy }), n, margin, limit, decidedBy };
}
