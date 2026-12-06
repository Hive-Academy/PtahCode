/**
 * Input of the Decision Brief projection (component 5).
 *
 * The service flattens what `runGate` already holds (plans, resolutions,
 * coverage, gathered lanes, pass facts) into these per-phase facts with
 * `briefInputOf`; the assembler reads nothing else and does no I/O.
 */
import type { OutcomeTaskKind, PhaseKind } from '@ptah-extension/shared';
import type { BriefDetail } from '../contracts/route-decide-args.schema';
import type {
  FALLBACK_CAUSES,
  GateResult,
  ModelEffort,
  ModelTier,
  ScoreParts,
} from '../contracts/route-decide-result.schema';
import type { LaneCandidate, RoutingCandidate } from '../ranking/candidate.types';

/** One scored (executor, model, effort) pair a card can name. */
export interface BriefOption {
  readonly candidate: RoutingCandidate;
  readonly model: string;
  /** True when the model is the lane default (`provenance: 'lane-default'`). */
  readonly laneDefault: boolean;
  readonly effort: ModelEffort;
  /** False when the lane does not take this effort natively (R2.4). */
  readonly effortSent: boolean;
  /** The additive total the ranking ordered by. */
  readonly total: number;
  /** Evidence sample count of this pair (`parts.sampleCount`). */
  readonly n: number;
  readonly parts?: ScoreParts;
}

export interface BriefCoverage {
  readonly covers: readonly string[];
  /** Raw executor families of the covered authors. */
  readonly authorFamilies: readonly string[];
  readonly ignored: readonly string[];
}

export interface BriefPhaseFacts {
  readonly phaseId: string;
  readonly kind: PhaseKind;
  readonly taskKind: OutcomeTaskKind;
  readonly tier: ModelTier;
  readonly policyEffort: ModelEffort;
  /** True when the phase kind carries the policy effort floor and no pin or rule fixed the effort (R14). */
  readonly effortFloor: boolean;
  /** Today's roster row; it becomes `card.trace` in trace mode. */
  readonly row: GateResult['roster'][number];
  /** The returned pair of a chosen phase; null for an unavailable phase. */
  readonly chosen: BriefOption | null;
  /** True when the decision model picked another offered option than the ranking. */
  readonly modelRefined: boolean;
  /** Eligible pairs by descending total, chosen executor included (`plan.rankedByTotal`). */
  readonly ranked: readonly BriefOption[];
  readonly rotationChangedChoice: boolean;
  readonly preferenceChangedChoice: boolean;
  readonly cause: (typeof FALLBACK_CAUSES)[number] | null;
  /** Decoded rejected proposal; the opaque label never reaches the brief (R18.1). */
  readonly proposal: { readonly value: string | null; readonly confidence: number | null } | null;
  /** Review phases only. */
  readonly coverage?: BriefCoverage;
  /** Every candidate id this phase considered, before exclusions (R8.1). */
  readonly candidateIds: readonly string[];
  readonly excluded: readonly { readonly candidate: string; readonly rule: string }[];
}

export interface BriefInput {
  readonly detail: BriefDetail;
  readonly result: GateResult;
  readonly routeId: string;
  readonly nowMs: number;
  /** In plan order, one per roster row. */
  readonly phases: readonly BriefPhaseFacts[];
  /** Every lane gather read, with limit state, window and per-model pools. */
  readonly lanes: readonly LaneCandidate[];
  /** Lanes whose model listing timed out or failed during gather (R6.5). */
  readonly modelListFailures: readonly string[];
  readonly seed: { readonly unmatched: boolean; readonly stale: boolean };
  readonly passes: { readonly asked: readonly string[]; readonly notAsked: readonly string[] };
  readonly decisionModel: string | null;
  readonly usageUnreported: boolean;
  /** True when the calling session is pinned to a named account (R2, do-args). */
  readonly namedAccountParent: boolean;
}
