# Batch 2 provider errors, retry primitives and publication fencing

## Files

- `review-github/src/lib` — `github-review.error.ts`, `github-review.adapter.ts` and its spec, `github-review-publication.adapter.ts` and its spec.
- `review-core/src/lib` — `review-failure.ts`, `review-failure-retry.ts`, `review-failure.spec.ts`, new `review-stage-retry.ts` and `review-stage-retry.spec.ts`.
- `review-core/src/lib/stages` — `publication-stage.runner.ts` and its spec, `publication-artifact.persistence.ts`, `publication-finding.persistence.ts`.
- `review-core/src/lib/publication` — `review-publication.service.ts` and its spec, `publication-outbox.repository.ts`, `publication-outbox.service.ts` and its spec.
- The only source change outside the Batch 2 list is `libs/backend/review-github/src/index.ts`. Its exports let review-core import the shared stale-head error and marker helper through the library boundary. Batch 1 migration, queue and status APIs were consumed as supplied.

## APIs

```typescript
// review-github
class GitHubReviewError extends Error {
  constructor(code: GitHubReviewErrorCode, message: string, retryAt?: Date, status?: number,
    reasons?: readonly string[], cause?: unknown, transport?: 'network' | 'aborted');
}
class ReviewPublicationStaleHeadError extends GitHubReviewError {
  constructor(targetHeadSha: string, generation?: number, observedHeadSha?: string);
}
type PublicationTarget = { repo: RepoIdentity; number: number; headSha: string; generation?: number };
interface PublicationMutationContext {
  readonly attemptId: string;
  readonly assertCurrent: () => void;
  readonly reconcileReview?: boolean;
  readonly onWalkthrough?: (comment: GitHubIssueComment) => void;
}
publish(target: PublicationTarget, walkthrough: string, overview: string,
  candidates: PublicationInlineComment[], validRightAnchors: ReadonlySet<string>,
  context?: PublicationMutationContext): Promise<PublicationResult>;
publicationReviewMarkers(target: PublicationTarget, attemptId?: string): string[];

// review-core
type ReviewFailureRetry = { kind: 'permanent' } | { kind: 'transient'; retryAt?: Date };
class ReviewGitFetchError extends Error {
  constructor(kind: 'transport' | 'command', cause?: unknown);
}
classifyReviewFailureRetry(error: unknown): ReviewFailureRetry;
isReviewGitTransportFailure(stderr: string): boolean;
interface ReviewStageRetryOptions { stage: ReviewFailureStage; deadline: Date; signal?: AbortSignal }
type ReviewStageRetryResult<T> =
  | { kind: 'completed'; value: T }
  | { kind: 'requeue'; dueAt: Date; failure: ReviewFailure; error: unknown };
runReviewStageWithRetry<T>(
  run: (signal: AbortSignal) => Promise<T>, options: ReviewStageRetryOptions,
): Promise<ReviewStageRetryResult<T>>;
class ReviewStageDeadlineError extends Error {}

// Internal publication persistence
interface PublicationFence { attemptId: string; headSha: string; generation?: number; leaseOwner?: string }
assertPublicationCurrent(db: SqliteDatabase, fence: PublicationFence): void;
publicationIntentKey(attemptId: string, generation: number | undefined, key: string): string;
plan(input: PublicationIntent, fence?: PublicationFence): StoredPublication;
pendingFollowUp(attemptId: string, findingId: string, generation?: number): 'addressed' | 'reopened' | null;
verifiedReviewFindings(verdicts: readonly VerificationResult[], headSha?: string): ReviewFinding[];
persistVerifiedFindings(db: SqliteDatabase, attemptId: string, findings: readonly ReviewFinding[],
  now?: number, fence?: PublicationFence): void;
persistExportArtifact(db: SqliteDatabase, attemptId: string, path: string, signal?: AbortSignal): Promise<void>;
writeFencedPublicationArtifacts(db: SqliteDatabase, out: string, fence: PublicationFence,
  signal: AbortSignal | undefined, write: (directory: string) => Promise<PublicationArtifactPaths>): Promise<PublicationArtifactPaths>;
```

`PublicationRequest` carries the optional lease owner. The stage runner and review publication service keep their existing entry-point signatures.

## Behavior

- REST GET and read-only GraphQL keep bounded retries for network errors, timeouts and 5xx. REST, GraphQL and publication mutation errors carry HTTP status when received. Retry-After supports delta seconds and HTTP dates, with rate-limit reset and a bounded fallback when headers omit timing. The existing PR files fallback still handles a recognized oversized diff. Residual HTTP 406 classifies as permanent.
- The stage wrapper permits one replay with 500–999 ms jitter, a single shared deadline and the later of backoff or server retry time. A wait that cannot fit or a transient error after replay returns the due time and latest failure. Permanent errors and caller cancellation reject. The abort signal is cooperative. A run must settle before a replay can start, including any in-flight publication that is draining.
- Generation-aware publication compares the applied and desired generation, head and live lease before local effects. Local preview and export generation runs in an isolated directory. An ownership check under the SQLite write lock guards promotion to the existing checked-reader paths and lookup metadata. Stale verifier verdicts stay out of accepted results.
- Each remote write preflights live policy and PR head and rechecks the local fence immediately before send. Mutations are single-send except the existing body-only fallback after a definitive inline HTTP 422. The outbox saves known walkthrough receipts even if a later review write is ambiguous, retains unknown receipts during replanning, and recovers review and finding receipts through same-generation bot-owned markers. Positive generations have separate intent keys and review markers even for a repeated SHA. A walkthrough keeps one stable marker and refreshes its body and head on the same comment.
- Release, automatic requeue and status synchronization remain wired as in Batch 1. Existing pre-generation callers can use the original publication interfaces.

## Coverage

Added typed retry classification and stage replay tests for transient success, exhausted replay, rate-limit scheduling, permanent HTTP 406, shared deadline and cancellation. GitHub tests cover REST, GraphQL and mutation HTTP metadata, a mixed GraphQL 5xx and rate limit, the last preflight race, lost response reconciliation and a stable walkthrough on a changed head. Core publication tests cover a stale SQLite generation before local effects, a target change during an artifact write and same-generation unknown receipt recovery with history preserved when the same SHA is applied again.

## Follow-up

- Batch 3 applies `ReviewGitFetchError` at the worktree command boundary. `context/review-worktree.service.ts` is outside this batch. Its legacy unsuccessful fetch/probe can still present as a missing SHA before the classifier sees it. Use the transport predicate on typed command results and distinguish confirmed missing objects and uncertain ancestry.
- Batch 4a wraps the narrow stage boundaries, passes the shared signals, calls `queue.requeue` with the current lease/generation and `rateLimitDueAt: dueAt.toISOString()`, and releases permanent failures with a terminal disposition. Batch 4a also carries typed lane/verification infrastructure errors through existing partial-result handling.
- Batch 4b consumes the stale-head outcome to drain and re-steer running attempts, and handles reconciliation of still-unknown historical receipts across retarget. GitHub has no atomic compare-with-PR-head write, so a mutation sent after a successful preflight can still land on its original target.

## Verification

The focused runs used Node 24.15.0. Jest emitted the existing ES module config-load warning and ran the requested specs.

```bash
PATH="/home/horus/.nvm/versions/node/v24.15.0/bin:$PATH" npx jest --config libs/backend/review-github/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/review-github/src/lib/github-review.adapter.spec.ts libs/backend/review-github/src/lib/github-review-publication.adapter.spec.ts
PATH="/home/horus/.nvm/versions/node/v24.15.0/bin:$PATH" npx jest --config libs/backend/review-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/review-core/src/lib/review-failure.spec.ts libs/backend/review-core/src/lib/review-stage-retry.spec.ts
PATH="/home/horus/.nvm/versions/node/v24.15.0/bin:$PATH" npx jest --config libs/backend/review-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/review-core/src/lib/stages/publication-stage.runner.spec.ts libs/backend/review-core/src/lib/publication/review-publication.service.spec.ts libs/backend/review-core/src/lib/publication/publication-outbox.service.spec.ts
```

- GitHub adapter suites — 71 passed. An initial run found a compatibility regression in reported IDs for already-confirmed findings. Receipt recovery is now explicit for unknown or in-flight reviews, and the existing new-finding result semantics pass.
- Failure and stage retry suites — 58 passed.
- Core publication suites — 30 passed in plain Jest. An initial run failed three fixtures that lacked migration 0068 before 0083. The fixtures now load the queue migration prerequisites. No native test workaround was needed.

```bash
export PATH="/home/horus/.nvm/versions/node/v24.15.0/bin:$PATH"
npx tsc --noEmit --project libs/backend/review-core/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/review-github/tsconfig.lib.json
npx eslint libs/backend/review-github/src/index.ts libs/backend/review-github/src/lib/{github-review.error.ts,github-review.adapter.ts,github-review.adapter.spec.ts,github-review-publication.adapter.ts,github-review-publication.adapter.spec.ts} libs/backend/review-core/src/lib/{review-failure.ts,review-failure-retry.ts,review-failure.spec.ts,review-stage-retry.ts,review-stage-retry.spec.ts,stages/publication-stage.runner.ts,stages/publication-stage.runner.spec.ts,stages/publication-artifact.persistence.ts,stages/publication-finding.persistence.ts,publication/review-publication.service.ts,publication/review-publication.service.spec.ts,publication/publication-outbox.repository.ts,publication/publication-outbox.service.ts,publication/publication-outbox.service.spec.ts}
```

Both type checks and focused lint exited 0. The initial review-core type check exposed that the shared SQLite transaction interface does not expose better-sqlite3's `.immediate()` helper. Ordinary writes now use the shared interface, and file promotion acquires the SQLite write lock via `BEGIN IMMEDIATE`.
