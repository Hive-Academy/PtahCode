import type { ReviewFailureCode } from './review-failure';

/**
 * Failures that the same head reproduces on every attempt. They stop the automatic retries of that head.
 * A separate file, so the repository reads it without importing the classifier and its stage dependencies.
 */
export const NON_RETRYABLE_REVIEW_FAILURE_CODES: readonly ReviewFailureCode[] = ['diff-too-large', 'git-output-limit'];

/** Retry eligibility is independent of the failure code shown in the review history. */
export type ReviewFailureRetry =
  | { kind: 'permanent' }
  | { kind: 'transient'; retryAt?: Date };

/** Git fetch failures are classified at the command boundary. */
export class ReviewGitFetchError extends Error {
  constructor(readonly kind: 'transport' | 'command', cause?: unknown) {
    super('Git fetch failed', { cause });
    this.name = 'ReviewGitFetchError';
  }
}

export function isReviewGitTransportFailure(stderr: string): boolean {
  if (/authentication failed|permission denied|access denied|returned error: 4\d\d/i.test(stderr)) return false;
  return /could not resolve host|failed to connect|connection (?:timed out|reset|refused|closed)|operation timed out|network is unreachable|remote end hung up unexpectedly|unexpected disconnect|(?:returned error: |HTTP )5\d\d\b/i.test(stderr);
}
