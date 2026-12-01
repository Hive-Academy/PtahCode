export type GitHubReviewErrorCode =
  | 'missing-token' | 'authentication' | 'permission' | 'rate-limit'
  | 'malformed-response' | 'http' | 'timeout' | 'publication-unavailable' | 'diff-too-large';

export class GitHubReviewError extends Error {
  constructor(
    readonly code: GitHubReviewErrorCode,
    message: string,
    readonly retryAt?: Date,
    /** HTTP status of a non-OK GitHub response, when one caused the error. */
    readonly status?: number,
    /** The `errors[].code` values of the GitHub error body, for example `too_large`. */
    readonly reasons: readonly string[] = [],
    cause?: unknown,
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
