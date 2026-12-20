/**
 * Resolves one planned phase after a decision-model pass, or from the
 * ranking pick when that pass did not send the phase.
 */
import type { DecisionOption } from '../decision-model/decision-payload';
import type { RoutingCandidate } from '../ranking/candidate.types';
import type { FallbackCause } from '../reasons/compile-reasons';
import { CONFIDENCE_THRESHOLD, MIN_OPTIONS_PER_PHASE, PROBABILITY_SHIFT_WEIGHT } from '../routing-constants';
import { optionIndex } from './model-refine';
import type {
  ChosenResolution,
  PassContext,
  PhasePlan,
  PhaseResolution,
} from './phase-plan';
import { laneQuestion } from './phase-plan';

/**
 * Causes that skipped the model pass before any answer existed. They stay on
 * an alternates-only row so the user sees why the model did not refine it.
 */
const SKIP_CAUSES: ReadonlySet<FallbackCause> = new Set<FallbackCause>([
  'deadline',
  'question-limit',
  'question-cap',
  'model-cold',
  'model-busy',
]);

export function isSendable(plan: PhasePlan): boolean {
  return (
    !plan.challenge &&
    plan.constraint.status === 'eligible' &&
    !plan.constraint.pinAccepted &&
    laneQuestion(plan).options.length >= MIN_OPTIONS_PER_PHASE
  );
}

export function resolvePhase(
  plan: PhasePlan,
  context: PassContext,
): PhaseResolution {
  if (plan.constraint.status === 'unavailable') return { kind: 'unavailable' };
  if (plan.constraint.pinAccepted) {
    const pinned = plan.constraint.eligible[0];
    if (pinned === undefined) {
      throw new Error(`phase ${plan.phaseId} pin has no candidate`);
    }
    return rankingResolution(pinned, 'pin', null, null);
  }
  if (plan.challenge) return rankingResolution(plan.ranked[0].candidate, 'ranking', null, null);
  const pick = rankingPick(plan);
  // Review finalization can leave one eligible executor after the model saw several.
  if (!isSendable(plan) && context.outcome?.offered.has(plan.phaseId) !== true) {
    return rankingResolution(pick, 'ranking', null, null);
  }
  const alternatesOnly =
    laneQuestion(plan).primaryCount < MIN_OPTIONS_PER_PHASE;
  const suppressCause = (cause: FallbackCause | null): boolean =>
    alternatesOnly && (cause === null || !SKIP_CAUSES.has(cause));
  const fallback = (
    cause: FallbackCause | null,
    proposal: ChosenResolution['proposal'] = null,
  ) =>
    rankingResolution(
      pick,
      'ranking',
      suppressCause(cause) ? null : cause,
      suppressCause(cause) ? null : proposal,
    );
  if (context.limited.has(plan.phaseId)) {
    return fallback('question-limit');
  }
  if (context.mode === 'blocked') {
    return fallback(context.blockedCause);
  }
  if (context.mode === 'ranking' || context.outcome === null) {
    return fallback(null);
  }
  const outcome = context.outcome;
  if (outcome.questionCap?.has(plan.phaseId)) return fallback('question-cap');
  if (!outcome.sent || outcome.requestCause !== null) {
    return fallback(outcome.requestCause);
  }
  if (!outcome.offered.has(plan.phaseId)) return fallback(null);
  const validation = outcome.answers.get(plan.phaseId);
  const options = outcome.offered.get(plan.phaseId) ?? [];
  if (
    validation === undefined ||
    validation.cause !== null ||
    validation.choice === null
  ) {
    return fallback(
      validation?.cause ?? 'bad-output',
      validation?.proposal ? decodeProposal(validation.proposal, options) : null,
    );
  }
  const index = optionIndex(validation.choice);
  const selected = index === null ? undefined : options[index];
  if (!selected) return fallback('bad-output');
  const pickModel = plan.ranked.find((row) => row.candidate.id === pick.id)?.scored.model;
  const pickOption = options.find((entry) => entry.laneId === pick.id && entry.model === pickModel);
  const probabilities = validation.probabilities;
  // The raw totals predate rotation. Agreement with the final pick wins.
  const option = probabilities && selected !== pickOption
    ? weightedOption(plan, options, probabilities)
    : selected;
  const row = plan.ranked.find((entry) => entry.candidate.id === option?.laneId);
  if (!option || !row) {
    const authorConflict = plan.constraint.excluded.some(
      (entry) => entry.candidate === (option ?? selected).laneId && entry.rule === 'reviewer-family',
    );
    return fallback(authorConflict ? null : 'bad-output');
  }
  if (option !== selected && probabilities) {
    const probability = (candidate: DecisionOption) =>
      probabilities[`o${options.indexOf(candidate) + 1}`];
    const baseline = 1 / options.length;
    if (probability(option) <= Math.max(baseline, pickOption ? probability(pickOption) : 0)) {
      return fallback(null);
    }
  }
  const alternate = plan.alternates?.find(
    (entry) =>
      entry.option.laneId === option.laneId &&
      entry.option.model === option.model,
  );
  if (option.model !== row.scored.model && alternate === undefined) return fallback('bad-output');
  const modelRefined = row.candidate.id !== pick.id || alternate !== undefined;
  return {
    kind: 'chosen',
    source: 'model',
    candidate: alternate?.scored.candidate ?? row.candidate,
    ...(alternate !== undefined ? { selectedScore: alternate.scored } : {}),
    cause: null,
    proposal: null,
    reported: option === selected ? validation.confidence : null,
    reportedIsProbability: probabilities !== undefined,
    modelRefined,
  };
}

// Re-intersect with the final plan: reviewer exclusions can change after
// submission. Only compare offered, still in-band lane/model pairs. Leave
// policy scores, caps and their evidence intact. Plan order breaks ties.
function weightedOption(
  plan: PhasePlan,
  offered: readonly DecisionOption[],
  probabilities: Readonly<Record<string, number>>,
): DecisionOption | undefined {
  let best: DecisionOption | undefined;
  let highest = -Infinity;
  for (const option of laneQuestion(plan).options) {
    const index = offered.findIndex(
      (sent) => sent.laneId === option.laneId && sent.model === option.model,
    );
    if (index < 0) continue;
    const lift = probabilities[`o${index + 1}`] - 1 / offered.length;
    const adjusted = option.score + PROBABILITY_SHIFT_WEIGHT * lift;
    if (adjusted > highest) {
      best = offered[index];
      highest = adjusted;
    }
  }
  return best;
}

/** Decode an offered label to its executor/model for the rejected proposal. */
function decodeProposal(
  proposal: { readonly option: string; readonly confidence: number | null },
  options: readonly DecisionOption[],
): NonNullable<ChosenResolution['proposal']> {
  const index = optionIndex(proposal.option);
  const option = index === null ? undefined : options[index];
  return {
    option: proposal.option,
    value: option === undefined ? null : `${option.laneId}/${option.model}`,
    confidence: proposal.confidence,
    threshold: CONFIDENCE_THRESHOLD,
  };
}

function rankingResolution(
  candidate: RoutingCandidate,
  source: 'ranking' | 'pin',
  cause: FallbackCause | null,
  proposal: ChosenResolution['proposal'],
): ChosenResolution {
  return {
    kind: 'chosen',
    source,
    candidate,
    cause,
    proposal,
    reported: null,
  };
}

function rankingPick(plan: PhasePlan): RoutingCandidate {
  const pick = plan.spread?.pick?.candidate ?? plan.ranked[0]?.candidate;
  if (pick === undefined) {
    throw new Error(`phase ${plan.phaseId} has no ranking pick`);
  }
  return pick;
}
