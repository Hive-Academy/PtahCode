/**
 * Order of the decision model's limited questions (Requirement 13): the
 * phases where a better pick matters most are asked first.
 */
import type { PhasePlan } from './phase-plan';
import { laneQuestion } from './phase-plan';

interface Weighted {
  readonly weight?: number;
}

/**
 * A phase's stakes: its own `weight` (0 when unset). A review phase passes
 * the phases it covers, and its stakes are the maximum of its own weight and
 * theirs (R13.1a).
 */
export function stakesOf(phase: Weighted, covered: readonly Weighted[] = []): number {
  return Math.max(phase.weight ?? 0, ...covered.map((entry) => entry.weight ?? 0));
}

/**
 * The gap between the two highest in-band option scores of the phase's lane
 * question. A phase with fewer than two in-band options has no close call to
 * settle, so its gap is `+Infinity`.
 */
export function questionGap(plan: PhasePlan): number {
  const question = laneQuestion(plan);
  const scores = question.options
    .slice(0, question.primaryCount)
    .map((option) => option.score)
    .sort((a, b) => b - a);
  return scores.length < 2 ? Number.POSITIVE_INFINITY : scores[0] - scores[1];
}

/**
 * Comparator for sendable phase plans (R13.1): stakes descending, then the
 * in-band gap ascending, then plan order. `stakes` maps a phase id to
 * `stakesOf`; a missing id counts as 0. `planOrder` lists phase ids in plan
 * order; an unlisted id sorts after the listed ones, and the stable sort then
 * keeps the input order.
 */
export function byStakes(
  stakes: ReadonlyMap<string, number>,
  planOrder: readonly string[],
): (a: PhasePlan, b: PhasePlan) => number {
  const position = new Map(planOrder.map((id, index) => [id, index]));
  const gaps = new Map<string, number>();
  const gapOf = (plan: PhasePlan): number => {
    const cached = gaps.get(plan.phaseId);
    if (cached !== undefined) return cached;
    const gap = questionGap(plan);
    gaps.set(plan.phaseId, gap);
    return gap;
  };
  return (a, b) => {
    const stakesA = stakes.get(a.phaseId) ?? 0;
    const stakesB = stakes.get(b.phaseId) ?? 0;
    if (stakesA !== stakesB) return stakesB - stakesA;
    const gapA = gapOf(a);
    const gapB = gapOf(b);
    if (gapA !== gapB) return gapA < gapB ? -1 : 1;
    const orderA = position.get(a.phaseId) ?? Number.MAX_SAFE_INTEGER;
    const orderB = position.get(b.phaseId) ?? Number.MAX_SAFE_INTEGER;
    return orderA - orderB;
  };
}
