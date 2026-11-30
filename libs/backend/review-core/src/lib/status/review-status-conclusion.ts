export type ReviewSeverity = 'Critical' | 'Major' | 'Minor' | 'Nitpick';
export type ReviewOutcome = 'complete' | 'partial' | 'cancelled' | 'skipped' | 'dry-run' | 'publication-blocked' | 'failed';

/** How much of a partial review ran, so its status can say what the reader gets. */
export interface ReviewStatusCoverage {
  readonly completedLenses: number;
  readonly totalLenses: number;
  /** The publication stage posted the accepted findings of the lenses that ran. */
  readonly published: boolean;
}

/** Commit statuses have no neutral state. This is the single public conclusion policy. */
export function reviewStatusConclusion(outcome: ReviewOutcome, severities: readonly ReviewSeverity[],
  coverage?: ReviewStatusCoverage): { state: 'success' | 'failure' | 'error'; description: string } {
  if (outcome === 'failed') return { state: 'failure', description: 'Review failed before completion' };
  if (outcome === 'partial' && coverage) return { state: 'error', description: partialDescription(coverage) };
  if (outcome !== 'complete') return { state: 'error', description: `Review ${outcome}; public result unavailable` };
  if (severities.includes('Critical') || severities.includes('Major'))
    return { state: 'failure', description: 'Review found Critical or Major issues' };
  if (severities.length) return { state: 'success', description: 'Review complete; Minor or Nitpick findings noted' };
  return { state: 'success', description: 'Review complete; no actionable findings' };
}

/** A partial review is never success; the text tells "nothing ran" apart from "some lenses ran". */
function partialDescription(coverage: ReviewStatusCoverage): string {
  const total = Math.max(0, Math.floor(coverage.totalLenses));
  const completed = Math.min(total, Math.max(0, Math.floor(coverage.completedLenses)));
  if (completed === 0) return 'Review incomplete: no lens ran';
  const ran = `Review partial: ${completed} of ${total} lenses ran`;
  return coverage.published ? `${ran}; their findings are posted` : `${ran}; public result unavailable`;
}
