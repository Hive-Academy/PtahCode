import { classifyOwnerModelLimits, deriveLaneBurn, modelPoolKeyForModel, type OutcomeTaskKind } from '@ptah-extension/shared';
import type { LaneCandidate } from '../ranking/candidate.types';
import type { ChoiceInput } from '../ranking/choice.types';
import { isPromotable, limitAdjustment, score, type AdditiveCandidateScore } from '../ranking/score';
import type { GatheredCall } from './gather';
import { scoreCandidate } from './phase-score';
import { selectLimitWindow } from './select-limit-window';
import type { PhasePolicy } from './tier-effort-policy';

const POOL_SEVERITY: Readonly<Record<LaneCandidate['limitState'], number>> = {
  'confirmed-room': 0,
  unknown: 1,
  'near-limit': 2,
  'at-limit': 3,
};

/** The model's own pool state, before the lane's recent usage-limit failure (R21). */
function poolStateOf(candidate: LaneCandidate, model: string): LaneCandidate['limitState'] {
  const limits = candidate.modelLimits;
  if (limits === undefined) return candidate.limitState;
  // The adapter's per-pool state already folds in local evidence (an
  // error-derived at-limit); a bare re-classification would lose it.
  const key = modelPoolKeyForModel(limits.owner.providerId, model);
  const pool = key === undefined ? undefined : limits.pools.find((entry) => entry.key === key);
  if (pool !== undefined) return pool.state;
  // No pool for this model (`lane-default`, an unmapped id): it may run on any
  // pool, so the lane reads as its worst pool, local evidence included.
  if (key === undefined && limits.pools.length > 0) {
    return limits.pools.reduce<LaneCandidate['limitState']>(
      (worst, { state }) => (POOL_SEVERITY[state] > POOL_SEVERITY[worst] ? state : worst),
      'confirmed-room',
    );
  }
  return classifyOwnerModelLimits(limits.owner, limits.snapshot, model, limits.context).state;
}

/**
 * The lane as seen for one model. A lane-level recent usage-limit failure
 * keeps every open pool `near-limit` (R21.1), so ranking, alternate models
 * and the card's `recent-usage-limit` warning agree.
 */
export function laneForModel(candidate: LaneCandidate, model: string): LaneCandidate {
  const evidence = candidate.limitEvidence;
  const limits = candidate.modelLimits;
  if (limits === undefined) return candidate;
  const key = modelPoolKeyForModel(limits.owner.providerId, model);
  const window = key === undefined
    ? selectLimitWindow(limits.pools.map(pool => pool.window), limits.context.now, limits.burnRatePenalty)
    : limits.pools.find(pool => pool.key === key)?.window;
  const burn = window && limits.burnRatePenalty !== false ? deriveLaneBurn(window, limits.context.now) : undefined;
  const { limitWindow: _previous, ...lane } = candidate;
  const { window: _window, burn: _burn, ...facts } = candidate.facts;
  const state = poolStateOf(candidate, model);
  const limitState = candidate.recentLimit !== undefined && state !== 'at-limit' ? 'near-limit' : state;
  return {
    ...lane,
    limitState,
    ...(window && { limitWindow: window }),
    facts: {
      ...facts,
      limitState,
      ...(window && { window: { name: window.name, usedPct: window.usedPct, resetsAt: window.resetsAt } }),
      ...(burn && { burn }),
    },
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
  const neutral = { ...lane, limitState: 'confirmed-room', facts: { ...lane.facts, limitState: 'confirmed-room' } } as const;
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
    // Eligibility reads the pool itself: a recent failure never excludes (R21.1).
    const poolState = poolStateOf(lane, listed.id);
    if (poolState !== 'confirmed-room' && poolState !== 'unknown') continue;
    const sibling = laneForModel(lane, listed.id);
    const scored = score({ candidate: sibling, fixedModel: listed, choice }, taskKind, gathered.matrix);
    if (scored.model !== listed.id) continue;
    if (best === undefined || scored.total > best.total) best = { ...scored, poolSubstitution };
  }
  return best;
}
