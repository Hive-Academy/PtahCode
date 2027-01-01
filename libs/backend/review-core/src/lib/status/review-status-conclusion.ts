import type { ReviewFailureStage } from '../review-failure';

export type ReviewSeverity = 'Critical' | 'Major' | 'Minor' | 'Nitpick';
export type ReviewOutcome =
  | 'complete'
  | 'partial'
  | 'cancelled'
  | 'skipped'
  | 'dry-run'
  | 'publication-blocked'
  | 'failed';

/** How much of a partial review ran, so its status can say what the reader gets. */
export interface ReviewStatusCoverage {
  readonly completedLenses: number;
  readonly totalLenses: number;
  /** Lenses whose output was salvaged at their window: written findings that were kept but not completed. */
  readonly salvagedLenses?: number;
  /** The verifier batch was salvaged at its window, so some verdicts come from a cut-short run. */
  readonly verifierSalvaged?: boolean;
  /** The publication stage posted the accepted findings of the lenses that ran. */
  readonly published: boolean;
  /**
   * The attempt was stopped before its stages finished: its time limit ran out, or it lost its queue
   * lease. The status names the stage that did not finish, so a stage that did not run never reads as a pass.
   */
  readonly interruption?: ReviewStatusInterruption;
  /** Findings that no verifier could judge, so publication held them back. Named in a partial status. */
  readonly withheldFindings?: number;
  /** Severities of findings that the verifier lane budget never reached (all of them, whether or not publication posts them). Named in a partial status. */
  readonly unverifiedSeverities?: readonly ReviewSeverity[];
}

export interface ReviewStatusInterruption {
  readonly reason: 'deadline' | 'lease-lost' | 'heartbeat-failed';
  readonly stage: ReviewFailureStage;
}

/** Commit statuses have no neutral state. This is the single public conclusion policy. */
export function reviewStatusConclusion(
  outcome: ReviewOutcome,
  severities: readonly ReviewSeverity[],
  coverage?: ReviewStatusCoverage,
): { state: 'success' | 'failure' | 'error'; description: string } {
  if (outcome === 'failed')
    return { state: 'failure', description: 'Review failed before completion' };
  if (outcome === 'partial' && coverage) {
    const description = partialDescription(coverage);
    // A Critical or Major finding is a result even when the review is partial: the check must block.
    const level = severities.includes('Critical')
      ? 'Critical'
      : severities.includes('Major')
        ? 'Major'
        : null;
    return level
      ? {
          state: 'failure',
          description: `${level} finding; ${description.charAt(0).toLowerCase()}${description.slice(1)}`,
        }
      : { state: 'error', description };
  }
  if (outcome !== 'complete')
    return {
      state: 'error',
      description: `Review ${outcome}; public result unavailable`,
    };
  if (severities.includes('Critical') || severities.includes('Major'))
    return {
      state: 'failure',
      description: 'Review found Critical or Major issues',
    };
  if (severities.length)
    return {
      state: 'success',
      description: 'Review complete; Minor or Nitpick findings noted',
    };
  return {
    state: 'success',
    description: 'Review complete; no actionable findings',
  };
}

const INTERRUPTION_LABEL: Record<ReviewStatusInterruption['reason'], string> = {
  deadline: 'time limit reached',
  'lease-lost': 'queue lease lost',
  'heartbeat-failed': 'lease heartbeat write failed',
};

/** A partial review is never success; the text tells "nothing ran" apart from "some lenses ran". */
function partialDescription(coverage: ReviewStatusCoverage): string {
  const total = Math.max(0, Math.floor(coverage.totalLenses));
  const completed = Math.min(
    total,
    Math.max(0, Math.floor(coverage.completedLenses)),
  );
  const stopped = coverage.interruption
    ? `Review stopped at ${coverage.interruption.stage} (${INTERRUPTION_LABEL[coverage.interruption.reason]})`
    : null;
  // Lenses were salvaged at their window: none completed, yet their partial output was reviewed.
  const salvaged = Math.min(
    total,
    Math.max(0, Math.floor(coverage.salvagedLenses ?? 0)),
  );
  if (completed === 0 && salvaged > 0)
    return `${stopped ?? 'Review partial'}: no lens finished; partial output of ${salvaged} ${salvaged === 1 ? 'lens' : 'lenses'} was reviewed${coverage.published ? '; accepted findings are posted' : '; public result unavailable'}${verificationGaps(coverage)}`;
  if (completed === 0)
    return stopped
      ? `${stopped}: no lens ran`
      : 'Review incomplete: no lens ran';
  // A named gap already says what the verifier left out, and the text has 140 characters on GitHub.
  const verifier =
    coverage.verifierSalvaged && !verificationGaps(coverage)
      ? '; verification was cut short'
      : '';
  const ran = `${stopped ?? 'Review partial'}: ${completed} of ${total} lenses ran${verifier}`;
  // The gaps come last: GitHub cuts a status text at 140 characters, and what was posted matters more.
  return `${ran}${coverage.published ? '; their findings are posted' : '; public result unavailable'}${verificationGaps(coverage)}`;
}

const SEVERITY_ORDER: readonly ReviewSeverity[] = [
  'Critical',
  'Major',
  'Minor',
  'Nitpick',
];

/** Names findings that the verifier did not judge, so a partial status never reads as a full check. */
function verificationGaps(coverage: ReviewStatusCoverage): string {
  const withheld = Math.max(0, Math.floor(coverage.withheldFindings ?? 0));
  const unverified = SEVERITY_ORDER.filter((severity) =>
    coverage.unverifiedSeverities?.includes(severity),
  );
  return (
    (withheld ? `; ${withheld} withheld` : '') +
    (unverified.length ? `; unverified: ${unverified.join(', ')}` : '')
  );
}
