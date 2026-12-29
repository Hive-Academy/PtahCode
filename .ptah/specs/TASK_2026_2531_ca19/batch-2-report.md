# Batch 2 · Review mention persistence and queue

Migration 101 follows version 100. It adds per-repository activation floors, per-PR watermarks, and durable comment receipts. The 0065 attempt trigger constraint and historical attempt rows are preserved. Settings enter a new window at the next whole UTC second and clear cursors on entry and exit. Receipts survive both transitions and attempt deletion. The queue reads and writes the decision under `BEGIN IMMEDIATE`. SQLite stores accepted attempts as `manual` and claims, list, and detail show `mention` when a receipt links the attempt.

## Files changed

- `libs/backend/persistence-sqlite/src/lib/migrations/index.ts`
- `libs/backend/persistence-sqlite/src/lib/migrations/0101_review_mentions.ts`
- `libs/backend/persistence-sqlite/src/lib/migrations/0101_review_mentions.spec.ts`
- `libs/backend/review-core/src/lib/review-queue.service.ts`
- `libs/backend/review-core/src/lib/review-queue.service.spec.ts`
- `libs/backend/review-core/src/lib/persistence/review-settings.store.ts`
- `libs/backend/review-core/src/lib/persistence/review-settings.store.spec.ts`
- `libs/backend/review-core/src/lib/persistence/sqlite-review.repository.ts`
- `libs/backend/review-core/src/lib/persistence/sqlite-review.repository.spec.ts`
- `libs/backend/review-core/src/lib/persistence/review-query.repository.ts`
- `libs/backend/review-core/src/lib/persistence/review-query.repository.spec.ts`
- `libs/backend/review-core/src/lib/stages/lens-stage.runner.spec.ts`
- `libs/backend/review-core/src/lib/testing/dry-run-fixture.spec.ts`
- `.ptah/specs/TASK_2026_2531_ca19/batch-2-report.md`

## Batch 3 API

Import the service and types from `./review-queue.service` in the review-core scanner. The types are exported from that module. The existing queue repository DI token resolves the SQLite implementation, which also implements the optional capability.

```ts
// Public ReviewQueueService methods
supportsMentionReviews(): boolean;
getMentionScanState(head: ReviewQueueHead): Promise<ReviewMentionScanState | null>;
getMentionReceiptIds(head: ReviewQueueHead, commentIds: readonly number[]): Promise<ReadonlySet<number>>;
decideMention(decision: ReviewMentionDecision): Promise<ReviewMentionDecisionResult>;

interface ReviewQueueHead {
  repo: RepoIdentity;
  prNumber: number;
  headSha: string;
}

interface ReviewQueueAttempt extends ReviewQueueHead {
  attemptId: string;
  trigger: ReviewRun['trigger'];
  queuedAt: string;
  firstQueuedAt?: string;
  generation?: number;
  skipped?: boolean;
  dryRun?: boolean;
}

interface ReviewMentionScanState {
  enabledAtMs: number;
  watermarkMs: number | null;
  dryRun: boolean;
}

interface ReviewMentionCandidate {
  commentId: number;
  createdAtMs: number;
  disposition: 'authorized' | 'denied' | 'ineligible';
}

type ReviewMentionDecision = {
  head: ReviewQueueHead;
  expected: ReviewMentionScanState;
} & (
  | { kind: 'complete'; scanStartedAtMs: number; candidates: readonly ReviewMentionCandidate[] }
  | { kind: 'receipt-only'; candidates: readonly (ReviewMentionCandidate & { disposition: 'denied' })[] }
);

type ReviewMentionDecisionResult =
  | { kind: 'accepted'; attempt: ReviewQueueAttempt; commentId: number }
  | { kind: 'consumed' }
  | { kind: 'stale' };

interface IReviewMentionQueueRepository {
  getMentionScanState(head: ReviewQueueHead): Promise<ReviewMentionScanState | null>;
  getMentionReceiptIds(head: ReviewQueueHead, commentIds: readonly number[]): Promise<ReadonlySet<number>>;
  decideMention(decision: ReviewMentionDecision, queuedAt: string): Promise<ReviewMentionDecisionResult>;
}
```

- Call `supportsMentionReviews()` before scanning. Read the state for the normalized repo and discovered active head. A null state means the PR has no active scan window. All numeric times use UTC milliseconds. Use `enabledAtMs` inclusively against comment creation time, and start the GitHub query one second before `watermarkMs ?? enabledAtMs`. A complete decision requires its scan start at or after the activation floor and prior watermark, and at or before the queue clock. When a scan would start before the activation floor, defer the PR to a later poll.
- Pass candidate IDs to `getMentionReceiptIds` to skip previously consumed IDs before authorization. The locked decision rechecks receipts and the activation floor, repository mode, enabled state, watermark and active head. Pass only numeric comment metadata. Command bodies stay outside persistence and review input.
- Use `complete` after every page has been fetched and classified, including empty windows. Use `receipt-only` for definitive permission denials already resolved when the window needs to be retried. A complete decision can mark a definitively rejected review target `ineligible`. The queue orders authorized candidates by creation time and ID, links one winner if idle, and records the remaining candidates as `coalesced` or `busy`.
- React only for `accepted`, using its `commentId` and the current publication gates. The returned attempt carries `trigger: 'mention'` and persisted `dryRun`. The queue handles the one enqueue status notification and returns the committed result if the notification rejects.

## Focused checks

Commands run serially from the worktree root under the workspace's `node scripts/verify.mjs --exec --task <name> -- …` lock.

- 2 passed, 0 failed (1 suite) — `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/migrations/0101_review_mentions.spec.ts`
- 99 passed, 0 failed (6 suites) — `npx jest --config libs/backend/review-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/review-core/src/lib/review-queue.service.spec.ts libs/backend/review-core/src/lib/persistence/review-settings.store.spec.ts libs/backend/review-core/src/lib/persistence/sqlite-review.repository.spec.ts libs/backend/review-core/src/lib/persistence/review-query.repository.spec.ts libs/backend/review-core/src/lib/stages/lens-stage.runner.spec.ts libs/backend/review-core/src/lib/testing/dry-run-fixture.spec.ts`
- Passed with 0 errors — `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json`
- Passed with 0 errors — `npx tsc --noEmit --project libs/backend/review-core/tsconfig.lib.json`
- Passed with 0 errors and 0 warnings across 13 files — `npx eslint libs/backend/persistence-sqlite/src/lib/migrations/index.ts libs/backend/persistence-sqlite/src/lib/migrations/0101_review_mentions.ts libs/backend/persistence-sqlite/src/lib/migrations/0101_review_mentions.spec.ts libs/backend/review-core/src/lib/review-queue.service.ts libs/backend/review-core/src/lib/persistence/review-settings.store.ts libs/backend/review-core/src/lib/persistence/sqlite-review.repository.ts libs/backend/review-core/src/lib/persistence/review-query.repository.ts libs/backend/review-core/src/lib/review-queue.service.spec.ts libs/backend/review-core/src/lib/persistence/review-settings.store.spec.ts libs/backend/review-core/src/lib/persistence/sqlite-review.repository.spec.ts libs/backend/review-core/src/lib/persistence/review-query.repository.spec.ts libs/backend/review-core/src/lib/stages/lens-stage.runner.spec.ts libs/backend/review-core/src/lib/testing/dry-run-fixture.spec.ts`

Jest emitted a ts-jest warning about the persistence setup script and a Node warning about the review-core Jest config's module format. Both commands completed successfully.

## Write-set extensions

None identified. Batch 3 can use the queue API from within review-core without modifying the package barrel.

## Open risks

- GitHub paging, permission lookup, and reaction gates depend on the scheduled scanner in Batch 3. This batch verifies local persistence and queue behavior.
- Receipts are intentionally retained across repository opt-out, removal, and attempt deletion. The read API scopes receipt lookups to the candidate IDs for a single PR.
- `ptah_get_dependents` continued returning a graph-building response. Impact was checked with scoped `ptah_grep`, the migrated fixtures, and the two library type-checks.
