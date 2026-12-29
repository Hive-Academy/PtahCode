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
  /** The publication stage posted the accepted findings of the lenses that ran. */
  readonly published: boolean;
  /**
   * The attempt was stopped before its stages finished: its time limit ran out, or it lost its queue
   * lease. The status names the stage that did not finish, so a stage that did not run never reads as a pass.
   */
  readonly interruption?: ReviewStatusInterruption;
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
  if (outcome === 'partial' && coverage)
    return { state: 'error', description: partialDescription(coverage) };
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
  // Every lens was salvaged at its window: none completed, yet their written findings were posted.
  if (completed === 0 && coverage.published)
    return `${stopped ?? 'Review partial'}: no lens finished; salvaged lens findings are posted`;
  if (completed === 0)
    return stopped
      ? `${stopped}: no lens ran`
      : 'Review incomplete: no lens ran';
  const ran = stopped
    ? `${stopped}: ${completed} of ${total} lenses ran`
    : `Review partial: ${completed} of ${total} lenses ran`;
  return coverage.published
    ? `${ran}; their findings are posted`
    : `${ran}; public result unavailable`;
}
