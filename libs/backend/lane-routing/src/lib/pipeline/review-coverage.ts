/**
 * Which earlier phases a review phase covers, and whose authors it is judged
 * against (Requirement 7). The forbidden reviewer families are derived from
 * `authors` only, so a family that authored nothing the review covers stays
 * eligible (R7.4).
 */
import type { KnownPhaseExecutor } from '../ranking/hard-constraints';
import type { GateArgs, PhaseResolution } from './phase-plan';
import { isReviewPhase } from './phase-plan';

type GatePhase = GateArgs['phases'][number];

export interface ReviewCoverage {
  /** Covered phase ids, in plan order. */
  readonly covers: readonly string[];
  /**
   * `reviews` ids that add no family: a later phase, the review itself, or a
   * phase that was not resolved `chosen` (R7.2a). In the order listed.
   */
  readonly ignored: readonly string[];
  /** The chosen executor of each covered phase, in plan order. */
  readonly authors: readonly KnownPhaseExecutor[];
}

/**
 * - `phase.reviews` present: covers each listed id that is earlier in plan
 *   order and resolved `chosen`; every other listed id is ignored (R7.1, R7.2a).
 * - absent: covers every earlier non-review phase resolved `chosen` (R7.2).
 *
 * Earlier review phases are never covered implicitly (R7.3). Never throws.
 */
export function reviewCoverageOf(
  phase: Pick<GatePhase, 'id' | 'reviews'>,
  phases: readonly GatePhase[],
  resolutions: ReadonlyMap<string, PhaseResolution>,
): ReviewCoverage {
  const position = phases.findIndex((entry) => entry.id === phase.id);
  const earlier = position === -1 ? phases : phases.slice(0, position);
  const authorOf = (entry: GatePhase): KnownPhaseExecutor | null => {
    const resolution = resolutions.get(entry.id);
    return resolution?.kind === 'chosen'
      ? { phaseId: entry.id, kind: entry.kind, family: resolution.candidate.family }
      : null;
  };

  const authors: KnownPhaseExecutor[] = [];
  if (phase.reviews === undefined) {
    for (const entry of earlier) {
      if (isReviewPhase(entry.kind)) continue;
      const author = authorOf(entry);
      if (author !== null) authors.push(author);
    }
    return { covers: authors.map((author) => author.phaseId), ignored: [], authors };
  }

  const listed = new Set(phase.reviews);
  for (const entry of earlier) {
    if (!listed.has(entry.id)) continue;
    const author = authorOf(entry);
    if (author !== null) authors.push(author);
  }
  const covered = new Set(authors.map((author) => author.phaseId));
  const ignored = [...listed].filter((id) => !covered.has(id));
  return { covers: [...covered], ignored, authors };
}

/**
 * The earlier phases a review would cover, for question stakes (Component 4):
 * the same targets as {@link reviewCoverageOf}, but a target that has not
 * resolved yet (an earlier review in the same pass) still counts. Only a
 * target resolved to something other than `chosen` is left out.
 */
export function reviewTargetsOf(
  phase: Pick<GatePhase, 'id' | 'reviews'>,
  phases: readonly GatePhase[],
  resolutions: ReadonlyMap<string, PhaseResolution>,
): GatePhase[] {
  const position = phases.findIndex((entry) => entry.id === phase.id);
  const earlier = position === -1 ? phases : phases.slice(0, position);
  const listed = phase.reviews === undefined ? null : new Set(phase.reviews);
  return earlier.filter((entry) => {
    if (listed === null ? isReviewPhase(entry.kind) : !listed.has(entry.id)) return false;
    const resolution = resolutions.get(entry.id);
    return resolution === undefined || resolution.kind === 'chosen';
  });
}
