import { policyEffortForModel } from '../pipeline/tier-effort-policy';
/**
 * Typed card and route warnings (R6). Every `detail` is built from ids, enums
 * and numbers only (R6.9) and capped at `WARNING_DETAIL_MAX`.
 */
import { formatLaneFactsCompact } from '@ptah-extension/shared';
import type {
  BriefWarning,
  ConfidenceBrief,
  WarningCode,
} from '../contracts/decision-brief.schema';
import { MODEL_EFFORTS, type ModelEffort } from '../contracts/route-decide-result.schema';
import type { LaneCandidate, RoutingCandidate } from '../ranking/candidate.types';
import { reviewFamilyOf } from '../ranking/review-family';
import { WARNING_DETAIL_MAX } from '../routing-constants';
import type { BriefInput, BriefOption, BriefPhaseFacts } from './brief.types';

export function warning(code: Exclude<WarningCode, 'pin-not-user-named'>, lane?: string, detail?: string): BriefWarning {
  return {
    code,
    ...(lane === undefined ? {} : { lane: lane.slice(0, 64) }),
    ...(detail === undefined ? {} : { detail: detail.slice(0, WARNING_DETAIL_MAX) }),
  };
}

/** A lane with at least one per-model pool at its limit while the lane itself is not (R8.2). */
export function hasPartialLimit(candidate: RoutingCandidate): candidate is LaneCandidate {
  return candidate.kind === 'lane' && candidate.limitState !== 'at-limit' &&
    (candidate.modelLimits?.pools.some((pool) => pool.state === 'at-limit') ?? false);
}

const effortRank = (effort: string): number => MODEL_EFFORTS.findIndex((entry) => entry === effort);

function effortBelowPolicy(facts: BriefPhaseFacts, chosen: BriefOption): BriefWarning | null {
  if (!facts.effortFloor) return null;
  const policyEffort = policyEffortForModel(chosen.model, facts.policyEffort);
  const floor = effortRank(policyEffort);
  if (effortRank(chosen.effort) < floor) {
    return warning('effort-below-policy', undefined, `policy ${policyEffort}, chosen ${chosen.effort}`);
  }
  // R14.4: the lane takes no native effort at or above the floor.
  const supported = facts.row.status === 'chosen' ? facts.row.effortCheck?.supported : undefined;
  if (supported !== undefined && supported !== null) {
    const ranked = supported.map(effortRank).filter((rank) => rank >= 0);
    const highest = Math.max(-1, ...ranked);
    if (highest < floor) {
      const label = highest < 0 ? 'none' : (MODEL_EFFORTS[highest] as ModelEffort);
      return warning('effort-below-policy', undefined, `policy ${policyEffort}, highest supported ${label}`);
    }
  }
  return null;
}

/**
 * "usage-limit failure 10 min ago, reset estimated, weekly window": numbers,
 * enums and fixed words only (R6.9).
 */
function recentLimitDetail(candidate: LaneCandidate, nowMs: number): string | undefined {
  const recent = candidate.recentLimit;
  if (recent === undefined) return undefined;
  const parts: string[] = [];
  if (recent.lastUsageLimitAt !== undefined) {
    const minutes = Math.max(0, Math.round((nowMs - recent.lastUsageLimitAt) / 60_000));
    parts.push(`usage-limit failure ${minutes} min ago`);
  }
  if (recent.resetEstimated === true) parts.push('reset estimated');
  if (recent.windowKind !== undefined) parts.push(`${recent.windowKind} window`);
  return parts.length === 0 ? undefined : parts.join(', ');
}

/** Warnings that apply to a lane a card names, as primary or fallback. */
function laneWarnings(
  option: BriefOption,
  input: Pick<BriefInput, 'modelListFailures' | 'nowMs'>,
  primary: boolean,
): BriefWarning[] {
  const { candidate } = option;
  if (candidate.kind !== 'lane') return [];
  const out: BriefWarning[] = [];
  if (primary && candidate.limitState === 'unknown') {
    out.push(warning(
      'limit-unknown',
      candidate.id,
      candidate.limitEvidence?.status === 'no-usage-source' ? 'no usage source' : undefined,
    ));
  }
  // R21.1: near because of a recent usage-limit failure, not a usage window.
  if (candidate.recentLimit !== undefined) {
    out.push(warning('recent-usage-limit', candidate.id, recentLimitDetail(candidate, input.nowMs)));
  } else if (candidate.limitState === 'near-limit') {
    out.push(warning('near-limit', candidate.id));
  }
  if (hasPartialLimit(candidate)) out.push(warning('partial-limit', candidate.id));
  // Subscription window consumed faster than time passes; scoring applies the same fact.
  if (candidate.facts.billing === 'subscription' && (candidate.facts.burn?.pressure ?? 'none') !== 'none') {
    out.push(warning('burn-rate', candidate.id, formatLaneFactsCompact(candidate.facts, input.nowMs)));
  }
  if (input.modelListFailures.includes(candidate.id)) out.push(warning('model-list-timeout', candidate.id));
  return out;
}

export function chosenCardWarnings(
  facts: BriefPhaseFacts,
  chosen: BriefOption,
  confidence: ConfidenceBrief,
  fallbacks: readonly BriefOption[],
  input: Pick<BriefInput, 'modelListFailures' | 'passes' | 'nowMs'>,
): BriefWarning[] {
  const out: BriefWarning[] = [];
  if (chosen.candidate.kind === 'lane' && chosen.laneDefault) out.push(warning('lane-default-model'));
  if (confidence.n < 3) out.push(warning('cold-evidence'));
  if (confidence.decidedBy === 'rotation') out.push(warning('decided-by-rotation'));
  if (confidence.decidedBy === 'tie-break') out.push(warning('tie-break'));
  if (confidence.decidedBy === 'policy-override') out.push(warning('policy-override'));
  out.push(...laneWarnings(chosen, input, true));
  for (const fallback of fallbacks) {
    for (const entry of laneWarnings(fallback, input, false)) {
      if (!out.some((seen) => seen.code === entry.code && seen.lane === entry.lane)) out.push(entry);
    }
  }
  const belowPolicy = effortBelowPolicy(facts, chosen);
  if (belowPolicy !== null) out.push(belowPolicy);
  if (chosen.candidate.kind !== 'subagent' && !chosen.effortSent) out.push(warning('effort-not-sent'));
  if (
    facts.cause === 'question-cap' || facts.cause === 'question-limit' ||
    input.passes.notAsked.includes(facts.phaseId)
  ) {
    out.push(warning('question-cap'));
  }
  if (facts.proposal !== null) {
    const confidenceText = facts.proposal.confidence === null ? 'no confidence' : `at ${facts.proposal.confidence}`;
    out.push(warning('model-proposal-rejected', undefined, `${facts.proposal.value ?? 'unknown option'} ${confidenceText}`));
  }
  if (fallbacks.length === 0) out.push(warning('no-fallback'));
  if (facts.coverage !== undefined) {
    const authors = new Set(facts.coverage.authorFamilies.map(reviewFamilyOf));
    if (authors.has(reviewFamilyOf(chosen.candidate.family))) out.push(warning('independence-weakened'));
  }
  out.push(...reviewsIgnored(facts));
  return out;
}

export function reviewsIgnored(facts: BriefPhaseFacts): BriefWarning[] {
  return (facts.coverage?.ignored ?? []).map((id) => warning('reviews-ignored', undefined, id));
}
