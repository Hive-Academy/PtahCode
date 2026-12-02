export type GitHubReviewErrorCode =
  | 'missing-token' | 'authentication' | 'permission' | 'rate-limit'
  | 'malformed-response' | 'http' | 'timeout' | 'publication-unavailable' | 'diff-too-large';

export class GitHubReviewError extends Error {
  constructor(
    readonly code: GitHubReviewErrorCode,
    message: string,
    readonly retryAt?: Date,
    /** HTTP status when GitHub sent a response. */
    readonly status?: number,
    /** The `errors[].code` values of the GitHub error body, for example `too_large`. */
    readonly reasons: readonly string[] = [],
    cause?: unknown,
    readonly transport?: 'network' | 'aborted',
  ) {
    super(message, { cause });
    this.name = 'GitHubReviewError';
  }
}

export function describeNetworkCause(error: unknown): string | undefined {
  let current = error;
  let name: string | undefined;
  for (let depth = 0; depth <= 3 && current !== null && typeof current === 'object'; depth++) {
    const value = current as { code?: unknown; name?: unknown; cause?: unknown };
    if (typeof value.code === 'string' && /^[A-Za-z0-9_]{1,80}$/.test(value.code)) return value.code;
    if (!name && typeof value.name === 'string' && /^[A-Za-z0-9_]{1,80}$/.test(value.name)) name = value.name;
    current = value.cause;
  }
  return name;
}

/** A generation or PR head moved while publication was preparing a write. */
export class ReviewPublicationStaleHeadError extends GitHubReviewError {
  constructor(readonly targetHeadSha: string, readonly generation?: number, readonly observedHeadSha?: string) {
    super('publication-unavailable', 'Pull request head is no longer current');
    this.name = 'ReviewPublicationStaleHeadError';
  }
}

export function gitHubRateLimitError({ status, headers }: Response): GitHubReviewError {
  const now = Date.now();
  const retryAfter = headers.get('retry-after');
  const seconds = retryAfter?.trim() ? Number(retryAfter) : NaN;
  const date = retryAfter === null ? NaN : Date.parse(retryAfter);
  const reset = Number(headers.get('x-ratelimit-reset'));
  const retryAt = Number.isFinite(seconds) ? now + Math.max(0, seconds) * 1000
    : Number.isFinite(date) ? Math.max(now, date)
      : Number.isFinite(reset) && reset > 0 ? Math.max(now, reset * 1000) : now + 60_000;
  return new GitHubReviewError('rate-limit', 'GitHub requests are deferred', new Date(retryAt), status);
}

/** Shared interpretation of GitHub's rate-limit and authorization responses. */
export function checkGitHubAuthorization(response: Response): void {
  const { status, headers } = response;
  if (status === 401) throw new GitHubReviewError('authentication', 'GitHub bot authentication failed', undefined, status);
  if (status === 429 || (status === 403 &&
    (headers.get('x-ratelimit-remaining') === '0' || headers.get('retry-after')?.trim())))
    throw gitHubRateLimitError(response);
  if (status === 403) throw new GitHubReviewError('permission', 'GitHub bot lacks permission', undefined, status);
}
