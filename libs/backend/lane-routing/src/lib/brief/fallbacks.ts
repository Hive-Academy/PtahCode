/**
 * Card `fallbacks` (R5, decision AD12). `on` states how the primary can fail,
 * so it depends on the primary's kind only.
 */
import type {
  BriefFallback,
  FallbackTrigger,
} from '../contracts/decision-brief.schema';
import { REVIEW_PHASE_KINDS } from '../ranking/hard-constraints';
import { BRIEF_FALLBACKS_MAX } from '../routing-constants';
import type { BriefOption, BriefPhaseFacts } from './brief.types';
import { spawnDoOf } from './do-args';

const LANE_PRIMARY: readonly FallbackTrigger[] = ['at-limit', 'spawn-failed', 'spawn-refused', 'run-failed'];
const NON_LANE_PRIMARY: readonly FallbackTrigger[] = ['spawn-failed', 'run-failed'];

/** The pairs a card falls back to: other executors by total, distinct by (executor, model). */
export function fallbackOptionsOf(facts: BriefPhaseFacts): BriefOption[] {
  const primary = facts.chosen;
  if (primary === null) return [];
  const picked: BriefOption[] = [];
  for (const option of facts.ranked) {
    if (picked.length >= BRIEF_FALLBACKS_MAX) break;
    if (option.candidate.id === primary.candidate.id) continue;
    if (picked.some((entry) => entry.candidate.id === option.candidate.id && entry.model === option.model)) {
      continue;
    }
    picked.push(option);
  }
  return picked;
}

export function fallbacksOf(
  facts: BriefPhaseFacts,
  routeId: string,
  namedAccountParent: boolean,
): BriefFallback[] {
  const primary = facts.chosen;
  if (primary === null) return [];
  const base = primary.candidate.kind === 'lane' ? LANE_PRIMARY : NON_LANE_PRIMARY;
  const review = REVIEW_PHASE_KINDS.some((kind) => kind === facts.kind);
  return fallbackOptionsOf(facts).map((option, index) => ({
    on: !review && index === 0 ? [...base, 'review-rejected'] : [...base],
    do: spawnDoOf(option, {
      routeId,
      phaseId: facts.phaseId,
      taskKind: facts.taskKind,
      tier: facts.tier,
      namedAccountParent,
    }),
  }));
}
