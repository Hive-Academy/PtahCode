/**
 * Flattens the facts `runGate` holds into the assembler's `BriefInput`.
 * Reads plans, resolutions and gathered lanes; never re-scores.
 */
import type { BriefDetail } from '../contracts/route-decide-args.schema';
import type { GateResult, ModelEffort } from '../contracts/route-decide-result.schema';
import { effortCheckOf, fallbackEffortDisposition } from '../pipeline/assemble-gate';
import type { GatheredCall } from '../pipeline/gather';
import {
  effectiveTotal,
  type PhasePlan,
  type PhaseResolution,
  type ScoredCandidate,
} from '../pipeline/phase-plan';
import type { ReviewCoverage } from '../pipeline/review-coverage';
import type { RoutingCandidate } from '../ranking/candidate.types';
import type { CandidateScore } from '../ranking/score';
import type { BriefInput, BriefOption, BriefPhaseFacts } from './brief.types';

/** Effort dispositions under which the spawn does not send the effort (Assumption A1). */
const NOT_SENT = new Set(['not-in-native-list', 'lane-takes-no-effort', 'fallback-refused', 'cli-has-no-effort-flag']);

export interface GateFacts {
  readonly detail: BriefDetail;
  readonly result: GateResult;
  readonly routeId: string;
  readonly nowMs: number;
  readonly plans: ReadonlyMap<string, PhasePlan>;
  readonly resolutions: ReadonlyMap<string, PhaseResolution>;
  readonly coverage: ReadonlyMap<string, ReviewCoverage>;
  readonly gathered: GatheredCall;
  readonly passes: BriefInput['passes'];
  readonly decisionModel: string | null;
  readonly usageUnreported: boolean;
  readonly namedAccountParent: boolean;
}

export function optionOf(
  candidate: RoutingCandidate,
  scored: CandidateScore,
  policyEffort: ModelEffort,
  gathered: Pick<GatheredCall, 'models'>,
): BriefOption {
  const effort = scored.effort ?? policyEffort;
  const check = effortCheckOf(candidate, scored.model, effort, gathered);
  // Without a model listing the spawn applies the CLI fallback policy.
  const disposition = check?.expected ??
    (candidate.kind === 'lane' ? fallbackEffortDisposition(candidate.cli, effort) : undefined);
  return {
    candidate,
    model: scored.model,
    laneDefault: scored.provenance === 'lane-default',
    effort,
    effortSent: disposition === undefined || !NOT_SENT.has(disposition),
    total: effectiveTotal(scored),
    n: scored.parts?.sampleCount ?? 0,
    ...(scored.parts === undefined ? {} : { parts: scored.parts }),
  };
}

function rankedOf(plan: PhasePlan): readonly ScoredCandidate[] {
  if (plan.rankedByTotal !== undefined) return plan.rankedByTotal;
  const excluded = new Set(plan.constraint.excluded.map((entry) => entry.candidate));
  return [...plan.ranked]
    .filter((entry) => !excluded.has(entry.candidate.id))
    .sort((a, b) => effectiveTotal(b.scored) - effectiveTotal(a.scored));
}

/**
 * The chosen option replaces its candidate's row. An alternate model's total
 * can be lower than the next row's, so the list is re-sorted to keep
 * `BriefPhaseFacts.ranked` descending (stable for ties).
 */
export function rankedWithChosen(options: readonly BriefOption[], chosen: BriefOption | null): BriefOption[] {
  return options
    .map((option) => (chosen !== null && option.candidate.id === chosen.candidate.id ? chosen : option))
    .sort((a, b) => b.total - a.total);
}

function phaseFactsOf(
  row: GateResult['roster'][number],
  facts: GateFacts,
): BriefPhaseFacts {
  const plan = facts.plans.get(row.phaseId);
  if (plan === undefined) throw new Error(`phase ${row.phaseId} has no plan`);
  const resolution = facts.resolutions.get(row.phaseId);
  const policyEffort = plan.policy.effort;
  const chosenResolution = resolution?.kind === 'chosen' ? resolution : null;
  const selected = chosenResolution === null ? undefined : chosenResolution.selectedScore ??
    plan.ranked.find(({ candidate }) => candidate.id === chosenResolution.candidate.id)?.scored;
  if (row.status === 'chosen' && (chosenResolution === null || selected === undefined)) {
    throw new Error(`phase ${row.phaseId} is chosen but has no scored pick`);
  }
  const chosen = chosenResolution !== null && selected !== undefined
    ? optionOf(chosenResolution.candidate, selected, policyEffort, facts.gathered)
    : null;
  const ranked = rankedWithChosen(
    rankedOf(plan).map(({ candidate, scored }) => optionOf(candidate, scored, policyEffort, facts.gathered)),
    chosen,
  );
  const coverage = facts.coverage.get(row.phaseId);
  return {
    phaseId: row.phaseId,
    kind: plan.kind,
    taskKind: plan.taskKind,
    tier: row.tier,
    policyEffort,
    effortFloor: plan.choice?.effortFloor !== undefined,
    row,
    chosen,
    modelRefined: chosenResolution?.modelRefined === true,
    ranked,
    rotationChangedChoice: plan.spread?.rotationChangedChoice ?? false,
    preferenceChangedChoice: plan.spread?.preferenceChangedChoice ?? false,
    cause: chosenResolution?.cause ?? null,
    proposal: chosenResolution?.proposal === null || chosenResolution === null
      ? null
      : { value: chosenResolution.proposal.value, confidence: chosenResolution.proposal.confidence },
    ...(coverage === undefined ? {} : {
      coverage: {
        covers: coverage.covers,
        authorFamilies: coverage.authors.map((author) => author.family),
        ignored: coverage.ignored,
      },
    }),
    candidateIds: (plan.inventory ?? plan.ranked.map(({ candidate }) => candidate)).map((candidate) => candidate.id),
    excluded: plan.constraint.excluded.map(({ candidate, rule }) => ({ candidate, rule })),
  };
}

export function briefInputOf(facts: GateFacts): BriefInput {
  const modelListFailures: string[] = [];
  for (const [lane, listed] of facts.gathered.models) {
    if (listed.status === 'timeout' || listed.status === 'error') modelListFailures.push(lane);
  }
  return {
    detail: facts.detail,
    result: facts.result,
    routeId: facts.routeId,
    nowMs: facts.nowMs,
    phases: facts.result.roster.map((row) => phaseFactsOf(row, facts)),
    lanes: facts.gathered.lanes,
    modelListFailures,
    seed: {
      unmatched: facts.gathered.seedUnmatched !== undefined,
      stale: facts.gathered.matrix.seedStale === true,
    },
    passes: facts.passes,
    decisionModel: facts.decisionModel,
    usageUnreported: facts.usageUnreported,
    namedAccountParent: facts.namedAccountParent,
  };
}
