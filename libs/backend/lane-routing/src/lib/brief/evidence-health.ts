/**
 * `evidence` (R10): thin-evidence pairs this route depends on, and the one
 * cheapest experiment that would improve a decision.
 */
import type { DecisionBrief } from '../contracts/decision-brief.schema';
import { insideClosenessBand } from '../ranking/closeness-band';
import { REVIEW_PHASE_KINDS } from '../ranking/hard-constraints';
import { BRIEF_WHY_MAX, EXPLORATION_MIN_SAMPLES } from '../routing-constants';
import type { BriefOption, BriefPhaseFacts } from './brief.types';
import { fallbackOptionsOf } from './fallbacks';
import { executorLabel } from './why';

type Evidence = DecisionBrief['evidence'];

export function evidenceHealth(phases: readonly BriefPhaseFacts[]): Evidence {
  const cold: Evidence['cold'] = [];
  for (const facts of phases) {
    if (facts.chosen === null) continue;
    for (const option of [facts.chosen, ...fallbackOptionsOf(facts)]) {
      if (option.n >= EXPLORATION_MIN_SAMPLES) continue;
      // Full candidate id (e.g. `subagent:design`), matching `next.try.executor`
      // and `unavailable[].executor` — the bare subagent type (`design`) would
      // be indistinguishable from a lane literally named `design`.
      const lane = option.candidate.id;
      if (cold.some((entry) => entry.lane === lane && entry.taskKind === facts.taskKind)) continue;
      cold.push({ lane, taskKind: facts.taskKind, n: option.n });
    }
  }
  return { cold, next: nextExperiment(phases) };
}

function nextExperiment(phases: readonly BriefPhaseFacts[]): Evidence['next'] {
  let best: { facts: BriefPhaseFacts; option: BriefOption } | null = null;
  for (const facts of phases) {
    const chosen = facts.chosen;
    if (chosen === null || REVIEW_PHASE_KINDS.some((kind) => kind === facts.kind)) continue;
    const top = facts.ranked[0]?.total;
    if (top === undefined) continue;
    for (const option of facts.ranked) {
      const { candidate } = option;
      if (candidate.kind !== 'lane' || candidate.id === chosen.candidate.id) continue;
      if (candidate.limitState !== 'confirmed-room' && candidate.limitState !== 'unknown') continue;
      if (!insideClosenessBand(top, option.total)) continue;
      // Lowest n wins; ties keep the earlier phase, then the smaller id.
      if (
        best === null || option.n < best.option.n ||
        (option.n === best.option.n && best.facts === facts && candidate.id < best.option.candidate.id)
      ) {
        best = { facts, option };
      }
    }
  }
  if (best === null) return null;
  const { facts, option } = best;
  const label = executorLabel(option.candidate);
  const limit = option.candidate.kind === 'lane' && option.candidate.limitState === 'confirmed-room'
    ? 'confirmed room' : 'unknown limit';
  return {
    phase: facts.phaseId,
    try: { executor: option.candidate.id, ...(option.laneDefault ? {} : { model: option.model }) },
    why: `${label} ${facts.taskKind} n=${option.n} inside the closeness band with ${limit}`.slice(0, BRIEF_WHY_MAX),
  };
}
