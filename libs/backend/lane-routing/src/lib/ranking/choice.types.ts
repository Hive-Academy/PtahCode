import type { ModelEffort } from '../contracts/route-decide-result.schema';
import type { ChoiceEvidence } from '../matrix/choice-evidence';

export interface ChoiceInput {
  /** Absent when only the phase policy applies, without performance routing. */
  readonly evidence?: ChoiceEvidence;
  readonly policyEffort: ModelEffort;
  /** The rule sets effort or the phase is pinned. */
  readonly effortFixed: boolean;
  /** The caller allows exploration for this phase and rule match. */
  readonly exploreTurn: boolean;
  /**
   * Lowest effort the returned pair may have (Requirement 14). A lower-effort
   * pair is allowed only with `EFFORT_FLOOR_SAMPLES` runs of its own.
   */
  readonly effortFloor?: ModelEffort;
}

export type EvidenceSource = 'pair' | 'model' | 'family' | 'prior';
