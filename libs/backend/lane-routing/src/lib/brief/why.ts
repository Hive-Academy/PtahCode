import { policyEffortForModel } from '../pipeline/tier-effort-policy';
/**
 * Card `why` (R3): one sentence built from ids, enums and numbers only
 * (R6.9). The decisive factor comes first so a cut never drops it (R3.2).
 */
import type { ConfidenceBrief } from '../contracts/decision-brief.schema';
import type { RoutingCandidate } from '../ranking/candidate.types';
import { BRIEF_WHY_MAX } from '../routing-constants';
import type { BriefOption, BriefPhaseFacts } from './brief.types';
import { runnerUpOf } from './confidence-band';

/** Executor label for brief text: the lane id, the subagent type or `child-session`. */
export function executorLabel(candidate: RoutingCandidate): string {
  if (candidate.kind === 'subagent') return candidate.id.replace(/^subagent:/, '');
  return candidate.id;
}

function signed(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

function appendWhile(base: string, qualifiers: readonly string[]): string {
  let text = base;
  for (const qualifier of qualifiers) {
    const next = `${text}; ${qualifier}`;
    if (next.length > BRIEF_WHY_MAX) break;
    text = next;
  }
  return text.length > BRIEF_WHY_MAX ? text.slice(0, BRIEF_WHY_MAX) : text;
}

export function chosenWhy(
  facts: BriefPhaseFacts,
  chosen: BriefOption,
  confidence: ConfidenceBrief,
): string {
  const runner = runnerUpOf(facts);
  const total = Math.round(chosen.total);
  const versus = runner === null
    ? 'no eligible runner-up'
    : `${executorLabel(runner.candidate)} ${Math.round(runner.total)} (${signed(confidence.margin ?? 0)})`;
  const base = `${confidence.decidedBy}: ${executorLabel(chosen.candidate)} ${total} vs ${versus}, n=${confidence.n}`;
  const qualifiers: string[] = [];
  const policyEffort = policyEffortForModel(chosen.model, facts.policyEffort);
  if (facts.effortFloor && chosen.effort === policyEffort) {
    qualifiers.push(`effort held at policy ${policyEffort}`);
  }
  if (facts.coverage !== undefined && facts.coverage.authorFamilies.length > 0) {
    qualifiers.push(`author families ${[...new Set(facts.coverage.authorFamilies)].join(', ')} excluded`);
  }
  return appendWhile(base, qualifiers);
}

/** `<reason>: <count> <rule>, ...` from the phase's exclusions, plus the rule a pin broke (R3.3). */
export function unavailableWhy(reason: string, facts: BriefPhaseFacts, pinRule: string | null): string {
  const counts = new Map<string, number>();
  for (const { rule } of facts.excluded) counts.set(rule, (counts.get(rule) ?? 0) + 1);
  const parts = [...counts].map(([rule, count]) => `${count} ${rule}`);
  const base = `${reason}: ${parts.length === 0 ? 'no candidates' : parts.join(', ')}`;
  return appendWhile(pinRule === null ? base : `${reason}: pin ${pinRule}; ${base.slice(reason.length + 2)}`, []);
}
