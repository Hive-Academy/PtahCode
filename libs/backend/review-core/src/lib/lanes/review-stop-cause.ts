import type {
  ReviewStageStop,
  ReviewStageStopCause,
} from '@ptah-extension/review-contracts';

export function parseStopResetIso(reason: string): string | null {
  const value = / \(resets at ([^)]+)\)$/.exec(reason)?.[1];
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value
    ? value
    : null;
}

export function classifyReviewStageStop(
  summary: string | null,
): ReviewStageStop | undefined {
  if (summary === null) return undefined;
  const prefix = 'Ran without a limit check';
  const limitCheckSkipped =
    summary === prefix || summary.startsWith(`${prefix}; `);
  const reason =
    summary === prefix
      ? ''
      : limitCheckSkipped
        ? summary.slice(prefix.length + 2)
        : summary;
  let cause: ReviewStageStopCause | null = 'other';
  if (!reason && limitCheckSkipped) cause = null;
  else if (/^status-failed: usage-limit(?=$| )/.test(reason))
    cause = 'usage-limit';
  else if (/^status-failed: auth(?=$| )/.test(reason)) cause = 'auth';
  else if (reason === 'status-failed: no-deliverable') cause = 'output-missing';
  else if (reason.startsWith('status-failed:')) cause = 'lane-failed';
  else if (reason === 'timeout') cause = 'timeout';
  else if (reason === 'deadline' || reason.startsWith('deadline; '))
    cause = 'deadline';
  else if (reason === 'no-confirmed-room') cause = 'no-room';
  else if (
    reason === 'budget' ||
    reason === 'operator-reserve' ||
    reason === 'review-capacity'
  )
    cause = reason;
  else if (reason === 'output-missing') cause = 'output-missing';
  else if (reason.startsWith('output-invalid:')) cause = 'output-invalid';
  else if (reason === 'source-mutated') cause = 'source-mutated';
  else if (
    reason.startsWith('lane-failed:') &&
    reason.includes('Review lane is at its limit')
  )
    cause = 'usage-limit';
  else if (
    reason.startsWith('lane-failed:') &&
    reason.includes('Review lane cancelled')
  )
    cause = 'other';
  else if (reason.startsWith('lane-failed:')) cause = 'lane-failed';
  return {
    cause,
    resetAt:
      cause === 'usage-limit' || cause === 'auth'
        ? parseStopResetIso(reason)
        : null,
    limitCheckSkipped,
  };
}
