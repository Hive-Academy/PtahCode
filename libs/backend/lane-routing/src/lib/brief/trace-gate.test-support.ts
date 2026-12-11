/**
 * Spec support: decide a gate in trace mode and read it back as the internal
 * `GateResult` (roster rows are the cards' `trace`). Pre-flight passes through.
 * Lets the gate specs keep asserting rows while `decide()` returns the brief.
 */
import type { DecisionBrief } from '../contracts/decision-brief.schema';
import type { GateResult, RouteDecideResult } from '../contracts/route-decide-result.schema';
import type { RouteDecideService } from '../route-decide.service';

export function gateOfTrace(brief: DecisionBrief): GateResult {
  if (brief.detail !== 'trace') throw new Error('expected a trace brief');
  return {
    stage: 'gate-0.1',
    routeId: brief.routeId,
    roster: brief.phases.map((card) => {
      if (card.trace === undefined) throw new Error(`card ${card.phase} has no trace`);
      return card.trace;
    }),
    overallSource: brief.overallSource ?? brief.decidedBy.mode,
    overallConfidence: brief.overallConfidence ?? null,
    excluded: brief.excluded ?? [],
    reasons: brief.reasons ?? [],
    usage: { ...brief.usage, costUsd: brief.usage.costUsd ?? null },
  };
}

export async function decideTrace(
  service: Pick<RouteDecideService, 'decide'>,
  args: unknown,
  ...rest: Parameters<RouteDecideService['decide']> extends [unknown, ...infer R] ? R : never
): Promise<RouteDecideResult> {
  const gate = typeof args === 'object' && args !== null && 'stage' in args && args.stage === 'gate-0.1';
  const decided = await service.decide(gate ? { ...args, detail: 'trace' } : args, ...rest);
  return decided.stage === 'pre-flight' ? decided : gateOfTrace(decided);
}
