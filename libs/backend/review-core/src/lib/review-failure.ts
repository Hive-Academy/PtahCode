import { ZodError } from 'zod';
import { GitHubReviewError } from '@ptah-extension/review-github';
import { ReviewRepositoryUnavailableError } from './stages/context-stage.runner';
import { ReviewGitTimeoutError } from './context/review-worktree.service';
import { ReviewGitHeadMissingError, ReviewGitOutputLimitError, ReviewGitWorktreeError } from './context/review-worktree.service';
import { isReviewGitTransportFailure, ReviewGitFetchError, type ReviewFailureRetry } from './review-failure-retry';
import { sanitizeReviewFailureMessage } from './review-failure-sanitizer';
export { sanitizeReviewFailureMessage } from './review-failure-sanitizer';
export { NON_RETRYABLE_REVIEW_FAILURE_CODES } from './review-failure-retry';

export const REVIEW_FAILURE_CODES = ['checkout-missing', 'head-missing', 'git-timeout', 'git-output-limit', 'git-failed', 'command-scope', 'github-auth', 'github-rate-limit', 'github-http', 'diff-too-large', 'publication-blocked', 'lane-unavailable', 'lane-timeout', 'lane-failed', 'prompt-too-large', 'schema-invalid', 'persistence', 'unknown'] as const;
export type ReviewFailureCode = typeof REVIEW_FAILURE_CODES[number];
export const REVIEW_FAILURE_STAGES = ['discovery', 'context', 'lanes', 'verification', 'publication', 'other'] as const;
export type ReviewFailureStage = typeof REVIEW_FAILURE_STAGES[number];
export interface ReviewFailure { stage: ReviewFailureStage; code: ReviewFailureCode; message: string }

export function classifyReviewFailure(error: unknown, stage: ReviewFailureStage): ReviewFailure {
  const detail = error instanceof Error ? error.message : 'Review attempt failed';
  const named = error !== null && typeof error === 'object' && 'name' in error && typeof error.name === 'string' ? error.name : '';
  const status = error !== null && typeof error === 'object' && 'status' in error && typeof error.status === 'number' ? error.status : null;
  const headers = error !== null && typeof error === 'object' && 'headers' in error && error.headers !== null && typeof error.headers === 'object' ? error.headers : null;
  const rateLimited = headers !== null && ('x-ratelimit-remaining' in headers || 'retry-after' in headers || 'x-rate-limit-remaining' in headers);
  let code: ReviewFailureCode = 'unknown';
  if (error instanceof GitHubReviewError) code = error.code === 'rate-limit' ? 'github-rate-limit' :
    error.code === 'authentication' || error.code === 'permission' || error.code === 'missing-token' ? 'github-auth' :
    error.code === 'diff-too-large' ? 'diff-too-large' :
    error.code === 'publication-unavailable' ? 'publication-blocked' :
    error.code === 'http' && (status === 429 || (status === 403 && rateLimited)) ? 'github-rate-limit' :
    error.code === 'http' && (status === 401 || status === 403) ? 'github-auth' : 'github-http';
  else if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'prompt-too-large') code = 'prompt-too-large';
  else if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'review-command-cwd-outside-roots') code = 'command-scope';
  else if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'publication-unavailable') code = 'publication-blocked';
  else if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'diff-too-large') code = 'diff-too-large';
  else if (error instanceof ReviewRepositoryUnavailableError) code = 'checkout-missing';
  else if (error instanceof ReviewGitHeadMissingError) code = 'head-missing';
  else if (error instanceof ReviewGitTimeoutError) code = 'git-timeout';
  else if (error instanceof ReviewGitOutputLimitError) code = 'git-output-limit';
  else if (error instanceof ReviewGitWorktreeError || error instanceof ReviewGitFetchError) code = 'git-failed';
  else if (error instanceof ZodError) code = 'schema-invalid';
  else if (named.startsWith('Sqlite') || /SQLITE_/i.test(detail)) code = 'persistence';
  else if (status === 429 || (status === 403 && rateLimited)) code = 'github-rate-limit';
  else if (status === 401 || status === 403) code = 'github-auth';
  else if (status !== null && status >= 400) code = 'github-http';
  else if (named.includes('Lane') || stage === 'lanes') code = /timeout|timed out/i.test(detail) ? 'lane-timeout' : /unavailable|at limit/i.test(detail) ? 'lane-unavailable' : 'lane-failed';
  else if (/^Git(?!Hub)/.test(named) || /git (?:command|process) failed/i.test(detail)) code = 'git-failed';
  return { stage, code, message: sanitizeReviewFailureMessage(detail) };
}

export { ReviewGitFetchError } from './review-failure-retry';

export function classifyReviewFailureRetry(error: unknown): ReviewFailureRetry {
  if (error instanceof GitHubReviewError) {
    if (error.code === 'rate-limit' || (error.code === 'http' && error.status === 429)) return { kind: 'transient', retryAt: error.retryAt };
    // Request Timeout and Too Early are retryable 4xx responses.
    if (error.status === 408 || error.status === 425) return { kind: 'transient' };
    if (error.status !== undefined && error.status >= 400 && error.status < 500) return { kind: 'permanent' };
    if ((error.code === 'timeout' && error.transport !== 'aborted') ||
      (error.code === 'http' && (error.transport === 'network' || (error.status !== undefined && error.status >= 500 && error.status < 600))))
      return { kind: 'transient' };
  }
  if (error instanceof ReviewGitTimeoutError ||
    (error instanceof ReviewGitFetchError && error.kind === 'transport') ||
    (error instanceof ReviewGitWorktreeError && isReviewGitTransportFailure(error.message)))
    return { kind: 'transient' };
  // A momentarily locked database clears on its own.
  if (error instanceof Error && 'code' in error && (error.code === 'SQLITE_BUSY' || error.code === 'SQLITE_LOCKED'))
    return { kind: 'transient' };
  return { kind: 'permanent' };
}
