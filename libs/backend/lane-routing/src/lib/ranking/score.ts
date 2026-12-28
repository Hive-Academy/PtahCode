/**
 * Candidate score (part A §4, Requirement 7 scale).
 *
 * Pure: no clock, no I/O, no randomness. The matrix argument is the
 * capability-matrix snapshot's `resolve` (Requirement 11.3): `lane-default`
 * and `auto` read the family profile.
 *
 * Use a listed model with phase evidence when it clears the closeness band.
 * System CLI lanes with no configured model may also use the best concrete
 * model within the band. Fall back to the configured model or lane-default.
 */
import {
  LANE_DEFAULT_MODEL,
  OUTCOME_TASK_KINDS,
  type EffortSupport,
  type OutcomeTaskKind,
} from '@ptah-extension/shared';
import {
  MODEL_EFFORTS,
  PROVENANCE,
  type ModelEffort,
  type ModelListStatus,
  type ScoreParts,
} from '../contracts/route-decide-result.schema';
import {
  CLOSENESS_BAND,
  EFFORT_FLOOR_SAMPLES,
  EXPLORATION_BONUS,
  EXPLORATION_MIN_SAMPLES,
  EXPLORATION_PERIOD,
  DELIVERY_DELTA_CAP,
  FALLBACK_DELTA_CAP,
  LEARNED_DELTA_CAP,
  BURN_ADJUST,
  LIMIT_ADJUST,
  NEUTRAL_SCORE,
  PREFERENCE_BOOST,
  SCORE_MAX,
  SCORE_MIN,
} from '../routing-constants';
import { policyEffortForModel } from '../pipeline/tier-effort-policy';
import { ANY_EFFORT, type ChoiceCell, type ChoiceEvidence, type ChoiceKey } from '../matrix/choice-evidence';
import { AUTOMATIC_MATRIX_MODEL } from '../matrix/local-derivation';
import type { ScoreLayers } from '../matrix/capability-matrix.store';
import { FAMILY_PROFILE_MODEL, type MatrixCell, type StrengthProfile } from '../matrix/matrix.types';
import { impliedSuffixEffort } from '../matrix/seed-catalog-match';
import { isSystemCliLane, type RoutingCandidate } from './candidate.types';
import type { ChoiceInput, EvidenceSource } from './choice.types';

export type ModelProvenance = (typeof PROVENANCE)[number];

/** Provenance a live or shipped listing can carry. `lane-default` is not listed. */
export type ListedProvenance = Exclude<ModelProvenance, 'lane-default'>;

/** One listed model. `auto` entries select a model by themselves (Req 11.3). */
export interface ListedModel {
  readonly id: string;
  readonly provenance: ListedProvenance;
  readonly auto?: boolean;
  readonly efforts?: EffortSupport;
}

/**
 * Model used when no listed model clears the band over the family cell.
 * `configured` is a Ptah CLI `selectedModel`. `tier` is a subagent tier
 * the caller chose from the phase kind (data-flow step 5).
 */
export interface FallbackModel {
  readonly id: string;
  readonly provenance: 'configured' | 'tier';
}

/** What `CapabilityMatrixSnapshot.resolve` returns, minus store bookkeeping. */
export interface ScoreCell {
  readonly strength?: Pick<StrengthProfile, 'tags' | 'confidence'>;
  readonly layers?: ScoreLayers;
  readonly score: number;
  readonly cell: MatrixCell;
  readonly profileModel: string;
  readonly noProfile: boolean;
  readonly pairProfile?: boolean;
}

/**
 * Matrix lookup for one routing call. `resolve(family, lane-default | auto)`
 * must return the family profile, matching `profileModelFor` in
 * `capability-matrix.store.ts`.
 */
export interface ScoreMatrix {
  resolve(family: string, model: string, taskKind: OutcomeTaskKind): ScoreCell;
  resolvePair?(family: string, model: string, taskKind: OutcomeTaskKind, effort: ModelEffort): ScoreCell;
}

export interface ScoreInput {
  readonly candidate: RoutingCandidate;
  /** Caller order. Empty when the row has no list. */
  readonly models?: readonly ListedModel[];
  readonly configuredModel?: FallbackModel;
  readonly preferenceRank?: number;
  readonly choice?: ChoiceInput & { readonly lowRisk?: boolean };
  readonly modelListStatus?: ModelListStatus;
  /** Restrict scoring to an already resolved executable model. */
  readonly fixedModel?: ListedModel;
  readonly canExploreModel?: (model: string) => boolean;
}

export interface CandidateScore {
  readonly strength?: ScoreCell['strength'];
  readonly parts?: ScoreParts;
  readonly total?: number;
  readonly candidate: RoutingCandidate;
  readonly model: string;
  readonly provenance: ModelProvenance;
  readonly effort?: ModelEffort;
  readonly routedEffort?: ModelEffort;
  readonly belowFloorModel?: string;
  readonly poolSubstitution?: string;
  readonly score: number;
  readonly cell: MatrixCell;
  readonly profileModel: string;
  readonly noProfile: boolean;
}

/** Score produced by the additive calculator. Legacy fixtures may omit the breakdown. */
export interface AdditiveCandidateScore extends CandidateScore {
  readonly parts: ScoreParts;
  readonly total: number;
}

type ScoredCell = ScoreCell & Pick<AdditiveCandidateScore, 'parts' | 'total'>;

interface ChosenModel {
  readonly model: string;
  readonly provenance: ModelProvenance;
  readonly resolved: ScoredCell;
  readonly effort?: ModelEffort;
}

export function score(
  input: ScoreInput,
  taskKind: OutcomeTaskKind,
  matrix: ScoreMatrix,
): AdditiveCandidateScore {
  assertTaskKind(taskKind);
  if (input.fixedModel && !matchesFixedEffort(input, input.fixedModel)) {
    return score({ ...input, fixedModel: undefined }, taskKind, matrix);
  }
  if (input.choice?.evidence !== undefined) {
    return scoreChoice(input, taskKind, matrix, input.choice, input.choice.evidence);
  }
  const family = input.candidate.family;
  const cells = new Map<string, ScoredCell>();
  const resolve = (model: string) => {
    const cached = cells.get(model);
    if (cached !== undefined) return cached;
    const cell = matrix.resolve(family, model, taskKind);
    assertCell(cell, family, model, taskKind);
    const resolved = scoreResolvedCell(input.candidate, cell, input.preferenceRank, undefined, {
      priorMode: 'capped', lowRisk: input.choice?.lowRisk,
    });
    cells.set(model, resolved);
    return resolved;
  };
  const baseline = resolve(LANE_DEFAULT_MODEL);
  const resolveListed = (listed: ListedModel): ChosenModel => {
    let best: ChosenModel = { model: listed.id, provenance: listed.provenance, resolved: resolve(listed.id) };
    if (!isSystemCliLane(input.candidate)) return best;
    const policy = input.choice && effortFor(listed.id, input.choice);
    const suffixEffort = modelSuffixEffort(input.candidate, listed);
    for (const effort of suffixEffort === undefined ? orderedEfforts(policy) : [suffixEffort]) {
      if (suffixEffort === undefined &&
          ((input.choice?.effortFixed && effort !== policy) || !supportsEffort(listed, effort))) continue;
      const cell = matrix.resolvePair?.(family, listed.id, taskKind, effort);
      if (!cell?.pairProfile || cell.noProfile || cell.profileModel !== listed.id) continue;
      const resolved = scoreResolvedCell(input.candidate, cell, input.preferenceRank, undefined, {
        priorMode: 'capped', lowRisk: input.choice?.lowRisk,
      });
      const winsTie = best.effort === undefined && (policy === undefined || effort === policy);
      if (best.resolved.profileModel !== listed.id || best.resolved.noProfile ||
          resolved.total > best.resolved.total ||
          (resolved.total === best.resolved.total && winsTie)) {
        best = { model: listed.id, provenance: listed.provenance, resolved, effort };
      }
    }
    return best;
  };
  const listing = usableModels(input);
  const fallback = fallbackModel(input.configuredModel, resolve, baseline);
  const configuredListing = listing.find((listed) => listed.id === fallback.model && isPromotable(listed));
  const configured = configuredListing === undefined ? fallback : {
    ...resolveListed(configuredListing), provenance: fallback.provenance,
  };
  const chosen = input.fixedModel !== undefined ? resolveListed(input.fixedModel) : promotedModel(
    listing,
    resolveListed,
    isSystemCliLane(input.candidate) && fallback.model === LANE_DEFAULT_MODEL ? -Infinity : baseline.total,
  ) ?? configured;
  const listed = input.fixedModel ?? listing.find((model) => model.id === chosen.model);
  return {
    candidate: input.candidate,
    model: chosen.model,
    provenance: chosen.provenance,
    ...(chosen.effort === undefined ? {} : pairStrength(chosen.resolved)),
    ...legacyEfforts(chosen, listed, input.candidate, input.choice),
    score: chosen.resolved.score,
    total: chosen.resolved.total,
    parts: chosen.resolved.parts,
    cell: chosen.resolved.cell,
    profileModel: chosen.resolved.profileModel,
    noProfile: chosen.resolved.noProfile,
  };
}

// Copy only model-facing fields. A resolved profile also carries source provenance.
function pairStrength(cell: ScoreCell): Pick<CandidateScore, 'strength'> {
  if (!cell.strength || scoreLayers(cell).user) return {};
  const { tags, confidence } = cell.strength;
  return { strength: { tags, confidence } };
}

interface ChoiceModel {
  readonly id: string;
  readonly provenance: ModelProvenance;
  readonly efforts?: EffortSupport;
}

interface ScoredPair {
  readonly model: ChoiceModel;
  readonly effort: ModelEffort;
  readonly pairProfile?: boolean;
  readonly resolved: ScoredCell;
}

function legacyEfforts(
  chosen: ChosenModel,
  listed: ListedModel | undefined,
  candidate: RoutingCandidate,
  choice?: ChoiceInput,
): Pick<CandidateScore, 'effort' | 'routedEffort'> {
  const suffixEffort = listed && modelSuffixEffort(candidate, listed);
  if (suffixEffort !== undefined) return { effort: suffixEffort };
  if (chosen.effort !== undefined) {
    return { effort: chosen.effort, routedEffort: chosen.effort };
  }
  if (!choice) return {};
  const effort = effortFor(chosen.model, choice);
  if (listed && shouldRouteEffort({ model: listed, effort, resolved: chosen.resolved }, choice)) {
    return { effort, routedEffort: effort };
  }
  // Unchanged legacy alternatives without a routed effort retain the lane default.
  return effort === choice.policyEffort ? {} : { effort };
}

function shouldRouteEffort(pair: ScoredPair, choice: ChoiceInput): boolean {
  const { model, effort, resolved } = pair;
  if (!isOwnModelId(model.id) || !supportsEffort(model, effort)) return false;
  const lowered = effort !== choice.policyEffort && effort === effortFor(model.id, choice);
  const seeded = resolved.profileModel === model.id && scoreLayers(resolved).seed !== undefined;
  return lowered || seeded || pair.pairProfile === true || resolved.parts.evidence === 'pair';
}

function effortFor(model: string, choice: ChoiceInput): ModelEffort {
  return choice.effortFixed ? choice.policyEffort : policyEffortForModel(model, choice.policyEffort);
}

function orderedEfforts(policy?: ModelEffort): readonly ModelEffort[] {
  return policy === undefined ? MODEL_EFFORTS : [policy, ...MODEL_EFFORTS.filter((effort) => effort !== policy)];
}

function betterConcrete(pair: ScoredPair, best?: ScoredPair): boolean {
  if (!best) return true;
  if (pair.resolved.total !== best.resolved.total) return pair.resolved.total > best.resolved.total;
  // Within one model the policy effort was evaluated first.
  return pair.model.id !== best.model.id && pair.pairProfile === true && !best.pairProfile;
}

function scoreChoice(
  input: ScoreInput,
  taskKind: OutcomeTaskKind,
  matrix: ScoreMatrix,
  choice: ChoiceInput & { readonly lowRisk?: boolean },
  evidence: ChoiceEvidence,
): AdditiveCandidateScore {
  const { candidate, configuredModel } = input;
  const policyFor = (model: ChoiceModel) => modelSuffixEffort(candidate, model) ?? effortFor(model.id, choice);
  const listed = usableModels(input);
  const defaultModel = configuredModel !== undefined && isOwnModelId(configuredModel.id)
    ? configuredModel
    : { id: LANE_DEFAULT_MODEL, provenance: 'lane-default' } as const;
  const configured: ChoiceModel = input.fixedModel ?? {
    ...defaultModel,
    efforts: listed.find((model) => model.id === defaultModel.id)?.efforts,
  };
  const keyFor = (model: ChoiceModel, effort: ChoiceKey['effort']): ChoiceKey => ({
    family: candidate.family,
    model: model.id === LANE_DEFAULT_MODEL ? FAMILY_PROFILE_MODEL : model.id,
    effort,
    taskKind,
  });
  // Model- or family-wide evidence says nothing about the lower effort itself.
  const belowFloor = (model: ChoiceModel, effort: ModelEffort): boolean =>
    !choice.effortFixed && choice.effortFloor !== undefined &&
    MODEL_EFFORTS.indexOf(effort) < MODEL_EFFORTS.indexOf(policyEffortForModel(model.id, choice.effortFloor)) &&
    (evidence.cell(keyFor(model, effort))?.local?.sampleCount ?? 0) < EFFORT_FLOOR_SAMPLES;
  const configuredEffort = policyFor(configured);
  const fallback: ChoiceModel = configured.id !== LANE_DEFAULT_MODEL && belowFloor(configured, configuredEffort)
    ? { id: LANE_DEFAULT_MODEL, provenance: 'lane-default' }
    : configured;
  const fallbackEffort = fallback === configured ? configuredEffort : choice.effortFloor ?? policyFor(fallback);
  const models = (input.fixedModel ? [] : listed).filter(isPromotable)
    .map((model) => model.id === fallback.id ? fallback : model);
  if (!models.includes(fallback)) models.push(fallback);

  const resolve = (model: ChoiceModel, effort: ModelEffort): ScoredPair => {
    const key = keyFor(model, effort);
    const pairCell = matrix.resolvePair?.(key.family, model.id, taskKind, effort);
    const base = pairCell ?? matrix.resolve(key.family, model.id, taskKind);
    assertCell(base, key.family, model.id, taskKind);
    const pair = choiceScoreCell(base, key, evidence, model.id === fallback.id);
    const resolved = scoreResolvedCell(candidate, pair.cell, input.preferenceRank, undefined, {
      priorMode: 'blended',
      source: pair.evidence,
      local: pair.local,
      lowRisk: choice.lowRisk,
    });
    return {
      model,
      effort,
      pairProfile: base.pairProfile,
      resolved: {
        ...resolved,
        ...(pairCell === undefined ? {} : pairStrength(pairCell)),
        parts: { ...resolved.parts, effort, evidence: pair.evidence },
      },
    };
  };
  const baseline = resolve(fallback, fallbackEffort);
  let exploit = baseline;
  let concrete: ScoredPair | undefined;
  let hasEvidence = baseline.resolved.parts.evidence !== 'prior';
  for (const model of models) {
    const policyEffort = policyFor(model);
    for (const effort of orderedEfforts(policyEffort)) {
      if (model === fallback && effort === fallbackEffort) continue;
      if (effort !== policyEffort && (choice.effortFixed || !supportsEffort(model, effort))) continue;
      if (belowFloor(model, effort)) continue;
      const pair = resolve(model, effort);
      const explicitUserOverride = pair.resolved.parts.priorSource === 'user'
        && (model === fallback || pair.resolved.profileModel === model.id);
      const ownProfile = pair.resolved.profileModel === model.id && !pair.resolved.noProfile;
      if (model !== fallback && ownProfile && betterConcrete(pair, concrete)) concrete = pair;
      if (pair.resolved.parts.evidence === 'prior' && !explicitUserOverride &&
          !pair.pairProfile && !(ownProfile && pair.resolved.parts.priorSource === 'seed')) continue;
      hasEvidence ||= pair.resolved.parts.evidence !== 'prior' || pair.pairProfile === true;
      if (pair.resolved.total - baseline.resolved.total <= CLOSENESS_BAND) continue;
      if (pair.resolved.total > exploit.resolved.total) exploit = pair;
    }
  }

  if (exploit === baseline && isSystemCliLane(candidate) && input.fixedModel === undefined &&
      fallback.id === LANE_DEFAULT_MODEL &&
      concrete !== undefined) exploit = concrete;

  if (!hasEvidence && exploit === baseline && input.fixedModel === undefined) {
    // Preserve a prior-only promotion that already won in the old model ranking.
    const legacy = score({ ...input, choice: { ...choice, evidence: undefined } }, taskKind, matrix);
    if (legacy.model !== fallback.id || legacy.provenance !== fallback.provenance) {
      const legacyModel = {
        id: legacy.model,
        provenance: legacy.provenance,
        efforts: listed.find((model) => model.id === legacy.model)?.efforts,
      };
      const suffixEffort = modelSuffixEffort(candidate, legacyModel);
      if (suffixEffort === undefined || !belowFloor(legacyModel, suffixEffort)) {
        exploit = resolve(legacyModel, suffixEffort ?? effortFor(legacyModel.id, choice));
      } else if (concrete !== undefined) {
        // The concrete ranking already excluded pairs below the floor.
        exploit = concrete;
      }
    }
  }

  let selected = exploit;
  let parts = exploit.resolved.parts;
  if (
    input.fixedModel === undefined
    && parts.priorSource !== 'user'
    && choice.exploreTurn
    && !choice.effortFixed
    && taskKind !== 'review'
    && candidate.kind === 'lane'
    && (candidate.limitState === 'confirmed-room' || candidate.limitState === 'unknown')
    && input.canExploreModel?.(exploit.model.id) !== false
    && (baseline.resolved.parts.sampleCount ?? 0) >= EXPLORATION_MIN_SAMPLES
    && evidence.routedRuns(candidate.id, taskKind) % EXPLORATION_PERIOD === EXPLORATION_PERIOD - 1
  ) {
    const samples = (model: ChoiceModel, effort: ChoiceKey['effort']) =>
      evidence.cell(keyFor(model, effort))?.funnel.spawned ?? 0;
    // Floor- and quota-ineligible pairs are skipped inside, so the next
    // eligible pair is explored instead of the first one being refused.
    const eligible = (model: ChoiceModel, effort: ModelEffort): boolean =>
      input.canExploreModel?.(model.id) !== false && !belowFloor(model, effort);
    const exploration = explorationPair(models, fallback, exploit, policyFor, samples, eligible);
    const experiment = exploration && resolve(exploration.model, exploration.effort);
    if (exploration && experiment && experiment.resolved.parts.priorSource !== 'user') {
      selected = experiment;
      // Requirement 15.3: the phase keeps the exploit pair's total, and the
      // difference to the explored pair's own total is exploration, so the
      // parts still add up to the returned total.
      parts = {
        ...selected.resolved.parts,
        exploration: (selected.resolved.parts.exploration ?? 0)
          + (exploit.resolved.total - selected.resolved.total),
        sampleCount: exploration.sampleCount,
        explore: true,
      };
    }
  }
  parts = { ...parts, cellScore: selected.resolved.score };

  return {
    candidate,
    model: selected.model.id,
    ...(fallback !== configured && selected.model.id === LANE_DEFAULT_MODEL
      ? { belowFloorModel: configured.id } : {}),
    provenance: selected.model.provenance,
    effort: selected.effort,
    ...(shouldRouteEffort(selected, choice)
      ? { routedEffort: selected.effort } : {}),
    ...(selected.resolved.strength && { strength: selected.resolved.strength }),
    score: selected.resolved.score,
    total: exploit.resolved.total,
    parts,
    cell: selected.resolved.cell,
    profileModel: selected.resolved.profileModel,
    noProfile: selected.resolved.noProfile,
  };
}

function choiceScoreCell(
  base: ScoreCell,
  key: ChoiceKey,
  evidence: ChoiceEvidence,
  useFamily: boolean,
): { cell: ScoreCell; evidence: EvidenceSource; local?: ChoiceCell } {
  const { user, seed } = scoreLayers(base);
  const buckets: { model: string; effort: ChoiceKey['effort']; source: EvidenceSource }[] = [];
  if (key.model !== FAMILY_PROFILE_MODEL) {
    buckets.push(
      { model: key.model, effort: key.effort, source: 'pair' },
      { model: key.model, effort: ANY_EFFORT, source: 'model' },
    );
  }
  if (useFamily && !(seed && base.profileModel === key.model && key.model !== FAMILY_PROFILE_MODEL)) {
    buckets.push(
      { model: FAMILY_PROFILE_MODEL, effort: key.effort, source: 'family' },
      { model: FAMILY_PROFILE_MODEL, effort: ANY_EFFORT, source: 'family' },
    );
  }
  let evidenceCell: ChoiceCell | undefined;
  let source: EvidenceSource = 'prior';
  let profileModel = base.profileModel;
  for (const bucket of buckets) {
    evidenceCell = evidence.cell({ ...key, model: bucket.model, effort: bucket.effort });
    if (!evidenceCell?.local) continue;
    source = bucket.source;
    if (user === undefined) profileModel = bucket.model;
    break;
  }
  const local = evidenceCell?.local;
  const value = user ?? local ?? seed;
  return {
    cell: {
      cell: value ?? { kind: 'unknown' },
      layers: { user, seed, local },
      score: value?.score ?? NEUTRAL_SCORE,
      profileModel,
      noProfile: value === undefined,
    },
    local: evidenceCell,
    evidence: source,
  };
}

function supportsEffort(model: ChoiceModel, effort: ModelEffort): boolean {
  return model.efforts?.provenance === 'native' && model.efforts.supported.includes(effort);
}

function modelSuffixEffort(candidate: RoutingCandidate, model: ChoiceModel): ModelEffort | undefined {
  if (!isSystemCliLane(candidate) || model.efforts?.provenance === 'unknown' ||
      model.efforts?.supported.length !== 0) return undefined;
  return impliedSuffixEffort(candidate.family, model.id);
}

function explorationPair(
  models: readonly ChoiceModel[],
  fallback: ChoiceModel,
  exploit: ScoredPair,
  policyFor: (model: ChoiceModel) => ModelEffort,
  samples: (model: ChoiceModel, effort: ChoiceKey['effort']) => number,
  eligible: (model: ChoiceModel, effort: ModelEffort) => boolean,
): { model: ChoiceModel; effort: ModelEffort; sampleCount: number } | undefined {
  let leastSampled: ChoiceModel | undefined;
  let minSamples = EXPLORATION_MIN_SAMPLES;
  for (const model of models) {
    if (model === fallback || !eligible(model, policyFor(model))) continue;
    const count = samples(model, ANY_EFFORT);
    if (count >= minSamples) continue;
    leastSampled = model;
    minSamples = count;
  }
  if (leastSampled !== undefined) {
    return { model: leastSampled, effort: policyFor(leastSampled), sampleCount: minSamples };
  }

  const policyIndex = MODEL_EFFORTS.indexOf(policyFor(exploit.model));
  for (const index of [policyIndex - 1, policyIndex + 1]) {
    const effort = MODEL_EFFORTS[index];
    if (effort === undefined || !supportsEffort(exploit.model, effort) || !eligible(exploit.model, effort)) continue;
    const sampleCount = samples(exploit.model, effort);
    if (sampleCount < EXPLORATION_MIN_SAMPLES) {
      return { model: exploit.model, effort, sampleCount };
    }
  }
  return undefined;
}

function promotedModel(
  models: readonly ListedModel[],
  resolve: (model: ListedModel) => ChosenModel,
  baseline: number,
): ChosenModel | null {
  let best: ChosenModel | null = null;
  for (const listed of models) {
    if (!isPromotable(listed)) continue;
    const chosen = resolve(listed);
    const { resolved } = chosen;
    if (resolved.profileModel !== listed.id || resolved.noProfile) continue;
    if (resolved.total - baseline <= CLOSENESS_BAND) continue;
    if (best !== null && resolved.total <= best.resolved.total) continue;
    best = chosen;
  }
  return best;
}

function fallbackModel(
  configured: FallbackModel | undefined,
  resolve: (model: string) => ScoredCell,
  baseline: ScoredCell,
): ChosenModel {
  if (configured !== undefined && isOwnModelId(configured.id)) {
    return {
      model: configured.id,
      provenance: configured.provenance,
      resolved: resolve(configured.id),
    };
  }
  return {
    model: LANE_DEFAULT_MODEL,
    provenance: 'lane-default',
    resolved: baseline,
  };
}

function matchesFixedEffort(input: ScoreInput, model: ListedModel): boolean {
  if (!input.choice?.effortFixed) return true;
  const suffix = modelSuffixEffort(input.candidate, model);
  return suffix === undefined || suffix === input.choice.policyEffort;
}

function usableModels(input: ScoreInput): readonly ListedModel[] {
  if (input.modelListStatus !== undefined && input.modelListStatus !== 'ok') return [];
  const models = input.models ?? [];
  return input.choice?.effortFixed ? models.filter((model) => matchesFixedEffort(input, model)) : models;
}

export function isPromotable(listed: ListedModel): boolean {
  if (listed.auto === true) return false;
  return isOwnModelId(listed.id);
}

/** A model id that can have a profile of its own. */
function isOwnModelId(id: string): boolean {
  const value = id.trim().toLowerCase();
  return value.length > 0 && value !== LANE_DEFAULT_MODEL &&
    value !== AUTOMATIC_MATRIX_MODEL && value !== FAMILY_PROFILE_MODEL;
}

/** Apply the same additive score to a resolved baseline, model, pin or alternate. */
export function scoreResolvedCell(
  candidate: RoutingCandidate,
  cell: ScoreCell,
  preferenceRank?: number,
  override?: number,
  options?: {
    readonly priorMode: 'capped' | 'blended';
    readonly source?: EvidenceSource;
    readonly local?: ChoiceCell;
    readonly lowRisk?: boolean;
  },
): ScoredCell {
  const { user, seed, local } = scoreLayers(cell);
  const blended = options?.priorMode === 'blended';
  const prior = user?.score ?? seed?.score ?? NEUTRAL_SCORE;
  const sampleCount = local?.sampleCount ?? 0;
  const exploration = user === undefined && options?.lowRisk !== false && sampleCount < EXPLORATION_MIN_SAMPLES
    ? EXPLORATION_BONUS
    : 0;
  const anchor = options?.local?.anchor ?? prior;
  const reviewed = (options?.local?.reviewCount ?? 0) > 0;
  const fallback = options?.source === 'family' || options?.source === 'model';
  const cap = !blended ? LEARNED_DELTA_CAP : fallback ? FALLBACK_DELTA_CAP
    : reviewed ? LEARNED_DELTA_CAP : DELIVERY_DELTA_CAP;
  const delta = user || !local ? 0 : local.score - anchor;
  const learned = Math.max(-cap, Math.min(cap, delta));
  if (override !== undefined && !Number.isFinite(override)) {
    throw new Error('score override must be finite');
  }
  const parts: ScoreParts = {
    prior,
    priorSource: user ? 'user' : seed ? 'seed' : 'neutral',
    learned,
    exploration,
    sampleCount,
    preference: preferenceBoost(preferenceRank),
    limit: limitAdjustment(candidate, blended),
    ...(override === undefined ? {} : { override }),
  };
  const total = prior + learned + exploration + parts.preference + parts.limit + (override ?? 0);
  return { ...cell, parts, total };
}

export function hasNoUsageSource(candidate: RoutingCandidate): boolean {
  if (candidate.kind !== 'lane' || candidate.limitState !== 'unknown') return false;
  const evidence = candidate.limitEvidence;
  return evidence?.status === 'no-usage-source' && (evidence.lookup === undefined || evidence.lookup === 'ok');
}
/** In choice mode only an explicit absence of metering waives the unknown penalty. */
export function limitAdjustment(candidate: RoutingCandidate, choice = true): number {
  const state = candidate.kind === 'lane' ? candidate.limitState : 'unknown';
  if (state === 'at-limit') throw new Error('at-limit candidates must be excluded before scoring');
  if (!Object.hasOwn(LIMIT_ADJUST, state)) {
    throw new Error(`invalid limit state for candidate ${candidate.id}`);
  }
  return (choice && hasNoUsageSource(candidate) ? 0 : LIMIT_ADJUST[state]) + burnAdjustment(candidate);
}

/**
 * Burn-rate penalty (never positive). Non-zero only for a subscription lane
 * whose burn is derivable; api-key and unknown lanes, subagents and lanes
 * without a known window length get 0. The `burnRatePenalty` setting is applied
 * at gather time by dropping `facts.burn`, so every scoring path agrees.
 */
export function burnAdjustment(candidate: RoutingCandidate): number {
  if (candidate.kind !== 'lane') return 0;
  const { billing, burn } = candidate.facts;
  if (billing !== 'subscription' || burn === undefined) return 0;
  return BURN_ADJUST[burn.pressure];
}

function scoreLayers({ cell, layers }: ScoreCell): ScoreLayers {
  return layers ?? (cell.kind === 'value' ? { [cell.source]: cell } : {});
}

export function preferenceBoost(rank: number | undefined): number {
  if (rank === undefined || !Number.isInteger(rank) || rank < 1) return 0;
  return PREFERENCE_BOOST[Math.min(rank - 1, PREFERENCE_BOOST.length - 1)];
}

function assertCell(
  resolved: ScoreCell,
  family: string,
  model: string,
  taskKind: OutcomeTaskKind,
): void {
  const value = resolved.score;
  if (!Number.isInteger(value) || value < SCORE_MIN || value > SCORE_MAX) {
    throw new Error(
      `matrix score for ${family}/${model}/${taskKind} must be an integer from ${SCORE_MIN} to ${SCORE_MAX}`,
    );
  }
  if (resolved.cell.kind === 'value') {
    if (resolved.cell.score !== value || resolved.noProfile) {
      throw new Error(
        `matrix value for ${family}/${model}/${taskKind} disagrees with its score`,
      );
    }
    return;
  }
  if (value !== NEUTRAL_SCORE || !resolved.noProfile) {
    throw new Error(
      `unknown matrix cell for ${family}/${model}/${taskKind} must score ${NEUTRAL_SCORE}`,
    );
  }
}

function assertTaskKind(taskKind: OutcomeTaskKind): void {
  for (const kind of OUTCOME_TASK_KINDS) {
    if (kind === taskKind) return;
  }
  throw new Error('taskKind must be an OutcomeTaskKind');
}
