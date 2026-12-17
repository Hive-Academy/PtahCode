import { LANE_DEFAULT_MODEL, type OutcomeTaskKind } from '@ptah-extension/shared';
import { ModelTierSchema } from '../contracts/route-decide-result.schema';
import type { RoutingCandidate } from '../ranking/candidate.types';
import type { ChoiceInput } from '../ranking/choice.types';
import { isPromotable, score, scoreResolvedCell, type AdditiveCandidateScore, type ListedModel } from '../ranking/score';
import type { GatheredCall } from './gather';
import type { PhasePolicy } from './tier-effort-policy';

export function scoreCandidate(
  candidate: RoutingCandidate,
  tier: PhasePolicy['tier'],
  taskKind: OutcomeTaskKind,
  pinModel: string | undefined,
  gathered: GatheredCall,
  choice?: ChoiceInput,
  canExploreModel?: (model: string) => boolean,
): AdditiveCandidateScore {
  const facts = candidate.kind === 'lane' ? gathered.models.get(candidate.id) : undefined;
  const configuredModel = candidate.kind !== 'lane'
    ? { id: tier, provenance: 'tier' as const }
    : facts?.configuredModel;
  const scored = score(
    {
      candidate,
      ...(facts?.models !== undefined ? { models: facts.models } : {}),
      modelListStatus: facts?.status,
      canExploreModel,
      ...(configuredModel !== undefined ? { configuredModel } : {}),
      choice: candidate.kind === 'lane' || !choice ? choice : { ...choice, evidence: undefined },
    },
    taskKind,
    gathered.matrix,
  );
  return pinModel === undefined
    ? scored
    : applyPinModel(scored, candidate, pinModel, facts?.models ?? [], taskKind, gathered, choice);
}

function applyPinModel(
  scored: AdditiveCandidateScore,
  candidate: RoutingCandidate,
  pinModel: string,
  models: readonly ListedModel[],
  taskKind: OutcomeTaskKind,
  gathered: GatheredCall,
  choice?: ChoiceInput,
): AdditiveCandidateScore {
  const listed = models.find((model) => model.id === pinModel);
  const laneDefault = pinModel === LANE_DEFAULT_MODEL;
  const tierPin =
    candidate.kind === 'subagent' && ModelTierSchema.safeParse(pinModel).success;
  if (listed === undefined && !laneDefault && !tierPin) return scored;
  if (candidate.kind === 'lane') {
    if (laneDefault) return score({ candidate, choice }, taskKind, gathered.matrix);
    if (listed !== undefined && isPromotable(listed)) {
      return score({ candidate, fixedModel: listed, choice }, taskKind, gathered.matrix);
    }
    return scored;
  }
  const modelId = laneDefault ? LANE_DEFAULT_MODEL : pinModel;
  const resolved = gathered.matrix.resolve(candidate.family, modelId, taskKind);
  const recomputed = scoreResolvedCell(candidate, resolved);
  const provenance = laneDefault
    ? 'lane-default'
    : tierPin
      ? 'tier'
      : listed === undefined
        ? scored.provenance
        : listed.provenance;
  return {
    ...scored,
    model: modelId,
    provenance,
    score: recomputed.score,
    total: recomputed.total,
    parts: recomputed.parts,
    cell: recomputed.cell,
    profileModel: recomputed.profileModel,
    noProfile: recomputed.noProfile,
  };
}
