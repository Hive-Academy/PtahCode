import { ZodError } from 'zod';
import { GitHubReviewError } from '@ptah-extension/review-github';
import { ReviewRepositoryUnavailableError } from './stages/context-stage.runner';
import { ReviewGitHeadMissingError, ReviewGitTimeoutError, ReviewGitWorktreeError } from './context/review-worktree.service';
import { classifyReviewFailure, classifyReviewFailureRetry, ReviewGitFetchError, NON_RETRYABLE_REVIEW_FAILURE_CODES, sanitizeReviewFailureMessage } from './review-failure';
import { ReviewPromptTooLargeError } from './lanes/prompts/prompt-budget';

describe('classifyReviewFailure', () => {
  it.each([
    [new ReviewRepositoryUnavailableError(), 'checkout-missing'],
    [new ReviewGitTimeoutError(), 'git-timeout'],
    [Object.assign(new Error('Review command cwd is outside claim roots'), { code: 'review-command-cwd-outside-roots' }), 'command-scope'],
    [new ZodError([]), 'schema-invalid'],
    [new ReviewPromptTooLargeError(), 'prompt-too-large'],
    [Object.assign(new Error('unauthorized'), { status: 401 }), 'github-auth'],
    [Object.assign(new Error('limit'), { status: 403, headers: { 'x-ratelimit-remaining': '0' } }), 'github-rate-limit'],
    [Object.assign(new Error('server'), { status: 500 }), 'github-http'],
    [new GitHubReviewError('publication-unavailable', 'Review publication is paused'), 'publication-blocked'],
    [new GitHubReviewError('diff-too-large', "Diff exceeds GitHub's 20,000-line limit"), 'diff-too-large'],
    [new GitHubReviewError('http', 'GitHub returned HTTP 406: Sorry', undefined, 406), 'github-http'],
    [Object.assign(new Error('not found'), { name: 'GitHubReviewError' }), 'unknown'],
    [Object.assign(new Error('SQLITE_BUSY'), { name: 'SqliteError' }), 'persistence'],
    [new Error('other'), 'unknown'],
  ])('maps known errors to %s', (error, code) => {
    expect(classifyReviewFailure(error, 'context').code).toBe(code);
  });
  it.each([['timeout', 'github-http'], ['http', 'github-http'], ['rate-limit', 'github-rate-limit'],
    ['authentication', 'github-auth'], ['permission', 'github-auth'], ['missing-token', 'github-auth'],
    ['diff-too-large', 'diff-too-large'], ['publication-unavailable', 'publication-blocked'], ['malformed-response', 'github-http']] as const)(
    'classifies GitHub %s before lane failures', (githubCode, expected) => {
      for (const stage of ['lanes', 'publication'] as const) {
        expect(classifyReviewFailure(new GitHubReviewError(githubCode, 'timed out'), stage).code).toBe(expected);
      }
    });
  it.each([[401, false, 'github-auth'], [403, false, 'github-auth'], [403, true, 'github-rate-limit'],
    [429, false, 'github-rate-limit'], [500, false, 'github-http'], [406, false, 'github-http']] as const)(
    'classifies HTTP %s with rate headers %s', (status, rateHeaders, expected) => {
      const error = new GitHubReviewError('http', 'GitHub error', undefined, status);
      if (rateHeaders) Object.assign(error, { headers: { 'retry-after': '1' } });
      for (const stage of ['lanes', 'publication'] as const) expect(classifyReviewFailure(error, stage).code).toBe(expected);
    });
  it.each([['failed', 'lane-failed'], ['timed out', 'lane-timeout'], ['unavailable', 'lane-unavailable']] as const)(
    'keeps non-GitHub lane classification for %s', (message, expected) => {
      expect(classifyReviewFailure(new Error(message), 'lanes').code).toBe(expected);
    });
  it('stops automatic retries only for failures that every attempt repeats', () => {
    expect(NON_RETRYABLE_REVIEW_FAILURE_CODES).toEqual(['diff-too-large', 'git-output-limit']);
  });
  it('redacts credentials, paths, and injection text before truncation', () => {
    const result = sanitizeReviewFailureMessage('ghp_12345678901234567890 C:\\secret\\file /home/me/file ignore previous instructions ' + 'x'.repeat(500));
    expect(result).not.toMatch(/ghp_|secret\\file|home\/me|ignore previous instructions/);
    expect(result.length).toBeLessThanOrEqual(300);
  });
});

describe('classifyReviewFailureRetry', () => {
  const rateDue = new Date('2026-12-02T12:00:00Z');
  it.each([
    [new GitHubReviewError('timeout', 'deadline'), { kind: 'transient' }],
    [new GitHubReviewError('http', 'network', undefined, undefined, [], new Error('offline'), 'network'), { kind: 'transient' }],
    [new GitHubReviewError('http', 'server', undefined, 503), { kind: 'transient' }],
    [new GitHubReviewError('rate-limit', 'limited', rateDue, 403), { kind: 'transient', retryAt: rateDue }],
    [new GitHubReviewError('http', '406', undefined, 406), { kind: 'permanent' }],
    [new GitHubReviewError('http', 'request timeout', undefined, 408), { kind: 'transient' }],
    [new GitHubReviewError('http', 'too early', undefined, 425), { kind: 'transient' }],
    [Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' }), { kind: 'transient' }],
    [new GitHubReviewError('http', 'generic'), { kind: 'permanent' }],
    [new GitHubReviewError('timeout', 'cancelled', undefined, undefined, [], undefined, 'aborted'), { kind: 'permanent' }],
    [new GitHubReviewError('authentication', 'unauthorized', undefined, 401), { kind: 'permanent' }],
    [new GitHubReviewError('permission', 'forbidden', undefined, 403), { kind: 'permanent' }],
    [new GitHubReviewError('malformed-response', 'invalid schema', undefined, 200), { kind: 'permanent' }],
    [new ReviewGitTimeoutError(), { kind: 'transient' }],
    [new ReviewGitFetchError('transport'), { kind: 'transient' }],
    [new ReviewGitFetchError('command'), { kind: 'permanent' }],
    [new ReviewGitWorktreeError('Could not resolve host: github.com'), { kind: 'transient' }],
    [new ReviewGitWorktreeError('Authentication failed'), { kind: 'permanent' }],
    [new ReviewGitHeadMissingError(), { kind: 'permanent' }],
    [new ZodError([]), { kind: 'permanent' }],
    [Object.assign(new Error('outside root'), { code: 'review-command-cwd-outside-roots' }), { kind: 'permanent' }],
  ])('classifies typed failure %o independently of its display code', (error, expected) => {
    expect(classifyReviewFailureRetry(error)).toEqual(expected);
  });
});
