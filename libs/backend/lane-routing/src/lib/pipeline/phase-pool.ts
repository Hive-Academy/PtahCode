import { classifyOwnerModelLimits, modelPoolKeyForModel, type OutcomeTaskKind } from '@ptah-extension/shared';
import type { LaneCandidate } from '../ranking/candidate.types';
import type { ChoiceInput } from '../ranking/choice.types';
import { isPromotable, limitAdjustment, score, type AdditiveCandidateScore } from '../ranking/score';
import type { GatheredCall } from './gather';
import { scoreCandidate } from './phase-score';
import type { PhasePolicy } from './tier-effort-policy';

export function laneForModel(candidate: LaneCandidate, model: string): LaneCandidate {
  const evidence = candidate.limitEvidence;
  const limits = candidate.modelLimits;
  if (limits === undefined) return candidate;
  const { state } = classifyOwnerModelLimits(limits.owner, limits.snapshot, model, limits.context);
  return {
    ...candidate,
    limitState: state,
    ...(evidence === undefined ? {} : { limitEvidence: { ...evidence, state } }),
  };
}

export function poolSubstitutionReason(candidate: LaneCandidate, blockedModel: string, model: string): string | undefined {
  const limits = candidate.modelLimits;
  if (limits === undefined) return undefined;
  const provider = limits.owner.providerId;
  const blocked = limits.pools.find(({ key }) => key === modelPoolKeyForModel(provider, blockedModel));
  const available = limits.pools.find(({ key }) => key === modelPoolKeyForModel(provider, model));
  if (blocked === undefined || available === undefined || blocked === available) return undefined;
  return `${blocked.label} pool is full; switched to ${available.label} pool`;
}

export function scoreModelPool(
  lane: LaneCandidate,
  tier: PhasePolicy['tier'],
  taskKind: OutcomeTaskKind,
  pinModel: string | undefined,
  gathered: GatheredCall,
  choice?: ChoiceInput,
): { candidate: LaneCandidate; scored?: AdditiveCandidateScore } {
  // Model selection compares evidence under a common quota adjustment.
  const neutral = { ...lane, limitState: 'confirmed-room' } as const;
  const selected = scoreCandidate(neutral, tier, taskKind, pinModel, gathered, choice, (model) => {
    const { limitState } = laneForModel(lane, model);
    return limitState === 'confirmed-room' || limitState === 'unknown';
  });
  const candidate = laneForModel(lane, selected.model);
  if (candidate.limitState !== 'at-limit') {
    const limit = limitAdjustment(candidate);
    return {
      candidate,
      scored: { ...selected, candidate, total: selected.total - selected.parts.limit + limit, parts: { ...selected.parts, limit } },
    };
  }

  if (pinModel === selected.model) return { candidate };
  const best = scoreSiblingPool(lane, selected.model, taskKind, gathered, choice);
  return best === undefined ? { candidate } : { candidate: laneForModel(lane, best.model), scored: best };
}

export function scoreSiblingPool(
  lane: LaneCandidate,
  model: string,
  taskKind: OutcomeTaskKind,
  gathered: GatheredCall,
  choice?: ChoiceInput,
): AdditiveCandidateScore | undefined {
  const facts = gathered.models.get(lane.id);
  if (facts?.status !== undefined && facts.status !== 'ok') return undefined;
  let best: AdditiveCandidateScore | undefined;
  for (const listed of facts?.models ?? []) {
    if (!isPromotable(listed)) continue;
    const poolSubstitution = poolSubstitutionReason(lane, model, listed.id);
    if (poolSubstitution === undefined) continue;
    const sibling = laneForModel(lane, listed.id);
    if (sibling.limitState !== 'confirmed-room' && sibling.limitState !== 'unknown') continue;
    const scored = score({ candidate: sibling, fixedModel: listed, choice }, taskKind, gathered.matrix);
    if (best === undefined || scored.total > best.total) best = { ...scored, poolSubstitution };
  }
  return best;
}
