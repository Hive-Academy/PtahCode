# Batch 1 — Durable queue, contracts and statuses

## Files changed

| Directory | Files |
| --- | --- |
| `libs/backend/persistence-sqlite/src/lib/migrations/` | `0083_review_queue_resteer.ts`, `0083_review_queue_resteer.spec.ts`, `index.ts` |
| `libs/backend/review-contracts/src/lib/` | `review-config.schema.ts`, `review-run.schema.ts`, `review-contracts.spec.ts` |
| `libs/backend/review-core/src/lib/` | `review-queue.service.ts`, `review-queue.service.spec.ts` |
| `libs/backend/review-core/src/lib/persistence/` | `review-repository.interface.ts`, `sqlite-review.repository.ts`, `sqlite-review.repository.spec.ts`, `review-query.repository.ts`, `review-query.repository.spec.ts` |
| `libs/backend/review-core/src/lib/status/` | `review-status-coordinator.service.ts`, `review-status-coordinator.service.spec.ts` |
| `.ptah/specs/TASK_2026_2384_rq7s/` | `batch-1-report.md` |

## Schema and behavior

- Migration 0083 backfills `first_queued_at` from the earliest pending row per repository and PR, and from each historical attempt's own `queued_at`. It adds a FIFO index and preserves the existing one-running-per-PR and lease indexes. New attempt columns store `due_at`, `auto_requeue_count`, `generation`, `target_generation`, `target_head_sha` and `retry_disposition`. Existing generations and requeue counts start at zero. Legacy failure counts and eligibility timestamps seed terminal disposition and queued due times.
- Claims select and acquire in one SQLite write statement. The statement checks due time, active head and draft state, active leases across owners, and running work on the same PR. It orders by `first_queued_at ASC, attempt_id ASC`. Queue positions use the same eligibility predicate and rank the first claimable intent for each PR across repositories. Additional intents, delayed work and running attempts have a null position.
- Eligible pushes insert or reactivate the destination head before moving queued intents. Each intent keeps its ID, slot, trigger and mode. Its destination attempt number is allocated inside the transaction. Retarget invalidates applied-head stage results and checkpoints and keeps lane usage records. A running attempt follows the existing supersede flow in Phase A and records the desired SHA and generation before releasing its lease.
- The `review_resteer_events` table records attempt and generation, from/to SHA, request and application times, phase, outcome and optional bounded mode and receipt references. The event payload contains no diff or prompt. `review_status_sync` keys receipts by `(attempt_id, generation, target_head_sha)` and backfills the applied SHA at generation zero. The coordinator serializes writes by PR, retries the stored target and can close an obsolete pending status on its original SHA when no other attempt owns that status.
- A retry preserves the attempt, slot and compatible checkpoints, releases the lease and interrupts running stage markers. Its next due time is the later of the 10- or 30-minute delay and any supplied rate-limit timestamp. Two automatic requeues are allowed by default. A terminal failure blocks automatic rediscovery on that SHA. A new SHA or an explicit manual retry can start another cycle. Legacy release without explicit terminal options retains existing per-head backoff for the current orchestrator.
- Operator settings accept optional integer `maxConcurrentPrs` from 1 through 8. The claim API defaults to 2 when omitted. `ReviewRun` accepts optional `firstQueuedAt`, `queuePosition` (positive integer or null), `targetHeadSha` (pending SHA), `autoRetry` (`count` and nullable `dueAt`) and `lastResteer` (`generation`, `fromHeadSha`, `toHeadSha`, `requestedAt`, nullable `appliedAt`, `phase`, `outcome`).

## Repository and queue APIs

```ts
// SqliteReviewRepository
claimNext(owner: string, now: string, expiresAt: string, maxConcurrentPrs?: number): Promise<ReviewQueueClaim | null>
release(attemptId: string, owner: string, status: ReviewReleaseStatus, now: string, options?: ReviewReleaseOptions): Promise<boolean>
requeue(attemptId: string, owner: string, now: string, options: ReviewRequeueOptions): Promise<ReviewRequeueResult>
getStatusSync(attemptId: string, generation?: number, targetHeadSha?: string): Promise<ReviewStatusSyncRecord | null>

// ReviewQueueService
claim(owner: string, leaseMs: number, maxConcurrentPrs?: number): Promise<ReviewQueueClaim | null>
release(attemptId: string, owner: string, status: ReviewReleaseStatus, options?: ReviewReleaseOptions): Promise<boolean>
requeue(attemptId: string, owner: string, options: ReviewRequeueOptions): Promise<ReviewRequeueResult>

// Shared types
type ReviewReleaseStatus = 'succeeded' | 'partial' | 'failed' | 'superseded';
type ReviewReleaseOptions = { generation?: number; terminalFailure?: boolean; failure?: ReviewFailure };
type ReviewRequeueOptions = { generation: number; failure: ReviewFailure; rateLimitDueAt?: string; maxAutomaticRequeues?: number };
type ReviewRequeueResult = 'requeued' | 'terminal' | 'stale';
```

Use `claim.lease.owner` as the opaque lease token for heartbeat, release and requeue. The initiating worker owner still identifies the host in that token. Claims return the applied generation. The next orchestrator batch can pass it to release and must pass it to requeue. The SQLite implementation supports requeue and the queue service exposes it. `IReviewQueueRepository.requeue` is optional for existing alternate implementations and typed fixtures. Status lookups without a generation and SHA select the currently applied receipt. Explicit keys address historical receipts. `getAttempt` exposes the applied and desired generation and pending SHA.

## Coverage added

- Legacy migration backfill, dry-run preservation, due time and terminal disposition, receipt preservation, retained indexes and foreign-key integrity.
- FIFO ties, cap 1 and default 2, one running attempt per PR, unique claim tokens, in-place retarget of manual and automatic intents, repeated-SHA numbering, and discovery coalescing.
- Expiry recovery onto a persisted desired target, checkpoint invalidation on promotion, stale token and generation fences, scheduled retries without polling, both retry intervals, rate-limit extension and terminal stop.
- Global queue positions under list filtering, delayed and blocked intents, fixed-shape event summaries, optional settings bounds and legacy inputs.
- Stored receipt isolation across generations, retirement on the original SHA, same-SHA stale generation suppression and existing status throttling.

## Verification

Contracts, 18 passed on both Node 20 and the final Node 24 run.

```bash
npx jest --config libs/backend/review-contracts/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/review-contracts/src/lib/review-contracts.spec.ts
PATH="/home/horus/.nvm/versions/node/v24.15.0/bin:$PATH" npx jest --config libs/backend/review-contracts/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/review-contracts/src/lib/review-contracts.spec.ts
```

Migration, 1 passed on Node 24. The first run on the shell’s Node 20 failed before test execution because `node:sqlite` was unavailable.

```bash
npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/migrations/0083_review_queue_resteer.spec.ts
PATH="/home/horus/.nvm/versions/node/v24.15.0/bin:$PATH" npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/migrations/0083_review_queue_resteer.spec.ts
```

Queue and status, 20 passed. The initial invocation failed to type-check a status mock after the generation fields were added. The mock was corrected and the same command passed.

```bash
PATH="/home/horus/.nvm/versions/node/v24.15.0/bin:$PATH" npx jest --config libs/backend/review-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/review-core/src/lib/review-queue.service.spec.ts libs/backend/review-core/src/lib/status/review-status-coordinator.service.spec.ts
```

Electron-native SQLite query and repository suites, 35 passed on the first run and 38 passed on the final run after adding test cases. The native script forwards the single-token Jest path filter.

```bash
node scripts/test-native.mjs review-core --runInBand --coverage=false '--testPathPatterns=(sqlite-review|review-query)\.repository\.spec\.ts$'
PATH="/home/horus/.nvm/versions/node/v24.15.0/bin:$PATH" node scripts/test-native.mjs review-core --runInBand --coverage=false '--testPathPatterns=(sqlite-review|review-query)\.repository\.spec\.ts$'
```

Review-core and Electron type-checks both exited 0.

```bash
PATH="/home/horus/.nvm/versions/node/v24.15.0/bin:$PATH" npx tsc --noEmit --project libs/backend/review-core/tsconfig.lib.json
PATH="/home/horus/.nvm/versions/node/v24.15.0/bin:$PATH" npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
```

Focused lint, final exit 0. The first invocation exited 0 with four unused catch binding warnings, which were corrected. Nx’s module-boundaries rule reported that its graph cache was unavailable and skipped itself.

```bash
PATH="/home/horus/.nvm/versions/node/v24.15.0/bin:$PATH" npx eslint libs/backend/persistence-sqlite/src/lib/migrations/{0083_review_queue_resteer.ts,0083_review_queue_resteer.spec.ts,index.ts} libs/backend/review-contracts/src/lib/{review-config.schema.ts,review-run.schema.ts,review-contracts.spec.ts} libs/backend/review-core/src/lib/{review-queue.service.ts,review-queue.service.spec.ts,persistence/review-repository.interface.ts,persistence/sqlite-review.repository.ts,persistence/sqlite-review.repository.spec.ts,persistence/review-query.repository.ts,persistence/review-query.repository.spec.ts,status/review-status-coordinator.service.ts,status/review-status-coordinator.service.spec.ts}
```

## Follow-up

- The orchestrator pool, retry classification and wiring, per-stage and publication generation guards, live running re-steer and checkout reconciliation are later batches. Batch 1 keeps the running supersede path and provides the persistence and status primitives.
- The coordinator was notified that the out-of-scope `stages/lens-stage.runner.spec.ts` and `testing/dry-run-fixture.spec.ts` fixtures manually load only pre-0083 review migrations. Their native fixtures need 0074 and 0083. `persistence/review-settings.store.spec.ts` also compares serialized keys with every declared schema field. Its exact-key fixture can supply `maxConcurrentPrs` explicitly while its legacy round-trip fixture continues to omit it.
