# Code Logic Review — `TASK_2026_2384_rq7s` (second pass, after the A/B fixes)

Scope: `git diff main` in the review-queue-resteer worktree, covering commits 054830bde6 and c1b0ff7dc4 and the uncommitted batch 4a. I read `sqlite-review.repository.ts` (enqueue, applyQueuedTarget, claimNext, heartbeat, release, requeue, reconcileExpiredLeases), `review-orchestrator.service.ts` (drain, process), `review-stage-retry.ts`, `review-failure*.ts`, `publication-outbox.service.ts`, the publish path of `github-review-publication.adapter.ts`, the migrations 0065 and 0083, and `review-worker.activation.ts`. No tests, builds or git writes were run. This file replaces the earlier first-pass review. Its F1 and F2 are now fixed and re-verified below. Its F3, F4 and F5 are re-checked against the current code and still stand.

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 7/10 |
| Assessment | NEEDS_REVISION (minor: one Medium finding, one Low finding, otherwise mergeable) |
| Blocking | 0 |
| Serious | 0 |
| Moderate | 3 (M1 CONFIRMED, M2 CONFIRMED design gap, M3 SUSPECTED) |
| Low | 3 |

## Verification of the two fixes

### Fix A — `applyQueuedTarget` deletes `review_artifacts` before `review_stages`: CONFIRMED CORRECT

- `sqlite-review.repository.ts:222-223`: the artifact delete now runs before the stage delete, with the same `NOT LIKE 'checkpoint:lane:%'` predicate. Both run inside the caller's transaction (enqueue at `:229` and reconcile at `:399`).
- The only table with a foreign key to `review_stages` is `review_artifacts` (`0065_ptah_review.ts:184-185`, grep over all migrations). The delete order is therefore sufficient.
- Lane-record rows (`checkpoint:lane:*`) are not deleted. No artifact rows reference them: `publication-artifact.persistence.ts` writes stage `publication`, ordinal 4 only. If a lane-record artifact existed, it would not be deleted either, so the predicate is consistent.
- Other hazards checked and found safe:
  - `review_resteer_events`: primary key is (attempt_id, generation). The insert uses `ON CONFLICT DO UPDATE`.
  - `review_status_sync`: only updated.
  - `review_attempts`: UNIQUE(repo, pr, head_sha, attempt_number). `nextAttemptNumber` is MAX+1 for the target sha, computed before the UPDATE.
  - `idx_review_attempts_one_running_pr`: not touched, because retarget applies only to `queued` rows.
  - The composite FK to `review_heads` holds because the target head is upserted at `:247` before `applyQueuedTarget` runs.
  - `review_publications` (outbox) rows from the old head stay. Their intent keys include `generation` and the head sha, so there is no unique collision with the new head.
- I did not find a spec that exercises requeue with a publication artifact followed by a new commit. This is a coverage gap for the regression, not a logic defect. The batch-4a fix report should confirm one exists.

### Fix B — `reconcileReview: review.state !== 'planned'`: CONFIRMED SAFE, and it was never the duplicate-POST guard

`publish()` in `github-review-publication.adapter.ts:~259-277` dedupes with bot-owned markers whatever `reconcileReview` is.

- It re-reads own reviews via `ownReviews`.
- It drops candidates whose `ptah-review:finding:<id>` marker is already posted (`alreadyPosted`, `fresh`).
- If `fresh` is empty and a review carrying the attempt and head markers plus the follow-up markers exists (`complete`), it returns that review and POSTs nothing.

So an outbox re-entry for a confirmed review does not produce a duplicate POST. The flag controls only `publishedFindingIds` (`reconciled`). Widening it to every non-planned state makes `confirmFindingMarkers` run after re-entry, which fixes the crash window between `state(confirmed)` and `confirmFindingMarkers`.

Residual duplicate paths (both pre-existing, not introduced here):
- (a) A GitHub list that is eventually consistent right after a POST (`ownReviews` misses the just-created review) lets the retry POST again. The window is the lease/retry delay, minimum 500 ms, usually seconds. SUSPECTED, Low.
- (b) A user who dismisses or deletes the bot review gets a new one on re-entry. This is intended.

## Five logic questions

1. **Silent failure.** A heartbeat DB error (`review-orchestrator.service.ts:327-330`) aborts the lease controller. `finally` then skips both release and requeue (`:~381` `if (!signal.aborted)`). The row stays `running` and nothing reports it as lost (M1). The `process()` early return at `:290` after a claim also leaves a leased row (L1).
2. **Unexpected user action.** Pushing a new commit while the attempt waits in a transient-failure delay. `applyQueuedTarget` keeps `due_at` and `auto_requeue_count`, so the new head still waits the old 10 or 30 minutes and has fewer requeues left (M2).
3. **Wrong answer from data.** GitHub 408 and 425 count as permanent (`review-failure.ts` classifier: any 4xx). `SQLITE_BUSY`, which classifies as `persistence`, also counts as permanent. `diff-too-large` is a legitimate permanent code. These end the head terminally with no automatic retry (M3).
4. **Dependency failure.** GitHub 5xx, network and git transport errors retry in place once (`review-stage-retry.ts`, `attempt === 1`), then requeue with 10 and 30 minute delays, at most 2 times, then terminal. This works as designed (`sqlite-review.repository.ts` `requeue`). A DB heartbeat failure is the weak spot (M1).
5. **Missing.** (i) A periodic `reconcileExpiredLeases` while a drain is long-running. (ii) A claim deadline: the drain loop `while (… Date.now() < deadlineMs || jobs.size > 0)` at `:258` keeps claiming after the deadline whenever any job is running, so `deadlineMs` does not bound a busy drain (L2). (iii) A spec for the retarget-after-artifact path.

## Failure modes

### M1. Heartbeat error strands a healthy review until the drain ends — CONFIRMED, Moderate

- Trigger: one thrown heartbeat (`SQLITE_BUSY` or a transient DB error). Lease loss and shutdown abort take the same path.
- Evidence: `review-orchestrator.service.ts:318-331` (catch calls `leaseController.abort()`), the `finally` at `:~379-381` (`if (!signal.aborted)` skips both release and requeue), `drain()` at `:257` (`reconcileStartup([])` runs once per drain), `sqlite-review.repository.ts:43-44` (`ELIGIBLE_REVIEW_QUEUE` excludes any PR that has a `running` row).
- Symptom: with 2 concurrent PRs, a drain with job B running for up to an hour never calls `reconcileExpiredLeases` again. PR A, still `running` with an expired lease, stays blocked until the drain ends or the next drain starts. The in-flight review work of A is also discarded because abort cancels it.
- Fix: abort only after two consecutive heartbeat failures, or when the DB lease would have expired. Also call `this.queue.reconcileStartup([])` (or `reconcileExpiredLeases`) on each refill tick in `drain` when `claim` returns null.

### M2. Retarget keeps retry state and due time — SUSPECTED design gap, Moderate

- Evidence: `sqlite-review.repository.ts:226` (`if (attempt.auto_requeue_count > 0) this.updateHeadRetry(..., attempt.auto_requeue_count, attempt.due_at)`). The UPDATE at `:216` does not clear `due_at` or `auto_requeue_count`.
- Symptom: a PR whose previous head failed transiently and is waiting 30 minutes gets a new commit. The review of the new head waits until the old `due_at`, and it has fewer requeues left than a fresh head. This conflicts with the intent "the newest head is reviewed promptly" unless the delay is deliberately a rate-limit cooldown.
- Fix: decide and document. If GitHub rate-limit cooldown is the only reason to keep `due_at`, keep `due_at` only when the failure code was `github-rate-limit`, and reset `auto_requeue_count` to 0.

### M3. Transient errors classified as permanent — CONFIRMED, Moderate

- Evidence: `review-failure.ts` `classifyReviewFailureRetry`: `status >= 400 && < 500` returns permanent (408 and 425 included, though they are retryable). `ReviewGitWorktreeError` is transient only on a transport message match. `persistence` and lane-unavailable codes are not transient. `release(..., terminalFailure: true)` in the orchestrator catch (`:~395`) calls `updateHeadRetry(.., 3, null)`, which blocks all further automatic retries of that head.
- Symptom: one momentary DB lock, a 408 or a provider at-limit error ends a PR's automatic reviews for that head for good. The old path retried 3 times.
- Fix: add 408 and 425 as transient. Treat `SQLITE_BUSY` and lane at-limit as transient, or fall back to the bounded requeue instead of `terminalFailure`.

## Blocking and Serious issues

None found.

## Low and Minor

- L1. `review-orchestrator.service.ts:290`: `process()` returns on `workerSignal.aborted` after `claim()` succeeded. The row stays `running` with a live lease, up to 60 s (`REVIEW_LEASE_MS`), and the heartbeat has not started. The next drain or app start reconciles it once the lease expires. Fix: call `queue.release(…, 'partial')` or `requeue` here, or ignore it because shutdown is rare.
- L2. `review-orchestrator.service.ts:258`: the claim loop is not bounded by `deadlineMs` while any job runs. The Electron caller passes `Date.now() + 60_000` (`review-worker.activation.ts`), so a continuous queue can hold one drain forever. This is harmless given the `workerActive` guard and the 30 s timer, but the deadline no longer means anything. Fix: claim only while `Date.now() < deadlineMs`; after that, wait for jobs.
- L3. `review-lane.runner.ts` (new line after the abort check): a transient error now escapes the lane instead of falling back to the next lane. In a parallel lens stage this replays the whole stage once, and the lane records are reused. It is bounded by the stage retry, so this is acceptable. Confirm the lens stage does not leave sibling lane runs unawaited when one lane rethrows (not verified).
- L4. Publication retry: `retry(...)` wraps `this.publication.run` and replays it once after a transient failure. Re-entry is guarded by the markers (Fix B), so this is safe.

## Data flow

1. Poll → `enqueue` (transaction): head upsert → supersede or retarget queued attempts (Fix A applied) → FIFO slot from `first_queued_at` of the pending attempt → insert. OK, with M2.
2. Electron `startReviewWorker` → `drain` immediately, then every 30 s, guarded by `draining` and `orchestrator.workerActive`. Shutdown aborts `drainController`, clears the timer, and `awaitStopped` waits for `activeDrain`. OK.
3. `drain`: reads `maxConcurrentPrs` → reconcile expired leases (once; see M1) → loop: wait when the pool is full (`Promise.race`), claim, start the job; a null claim with no jobs breaks out. `jobs.delete(job)` runs in `finally`. A claim error is logged and waits `REVIEW_REFILL_MS` (10 s) without spinning. A failed job is caught and cannot reject the race. OK; no double claim, no lost slot.
4. `claimNext`: a single `UPDATE … WHERE attempt_id = (SELECT … ORDER BY first_queued_at, attempt_id LIMIT 1)` with the cap counted in the same statement, inside a better-sqlite3 transaction. Atomic across processes. The cap counts only unexpired leases. OK.
5. `process`: heartbeat every 20 s with a 60 s lease, and a single pending heartbeat (`pendingHeartbeat`) awaited before release. Stages run through `retry` (a sliding 60-minute window). Release or requeue uses the owner token and generation (`OWNED_GENERATION`), so a stale worker cannot overwrite a re-claimed or retargeted attempt. OK, with M1 and L1.
6. `requeue`: increments the counter with `due_at` of 10 or 30 min, `MAX` with the rate-limit due time. At the limit it becomes `failed`, `retry_disposition = 'terminal'`, head `failure_count = 3`. FIFO slot is preserved (`first_queued_at` is not touched). OK.
7. Publication: `PublicationOutboxService` plans intents (keyed by attempt, generation and head), sets `inflight`, publishes with marker reconciliation (Fix B), then confirms. OK.

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| FIFO queue; a PR keeps its slot across requeue and retarget | COMPLETE | `first_queued_at` preserved in `requeue`, `reconcileExpiredLeases` and `applyQueuedTarget` (verified); inherits `due_at` (M2) |
| 2 parallel PR reviews (`maxConcurrentPrs`) | COMPLETE | Cap enforced in SQL and in the drain pool; one running row per PR enforced by the unique index |
| Transient classification with bounded auto-requeue | COMPLETE | Bound is 2 requeues; 408/425, SQLITE_BUSY and lane at-limit are classified permanent (M3) |
| Permanent errors fail fast and are terminal | COMPLETE | `terminalFailure` plus `updateHeadRetry(3, null)` |
| Drain refill when a slot frees | COMPLETE | Refill timer, job-settle wake-up and shutdown abort handled |
| Lease loss recovery | PARTIAL | Reconcile only at drain start (M1) |

Implicit requirements not addressed: a repository spec for retarget after a publication artifact (if absent), and observability for a stranded `running` row (M1).

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Two hosts claim the same row | YES | Single UPDATE with subselect inside a transaction | none |
| New commit while queued with a publication artifact | YES | Artifact delete before stage delete | spec coverage |
| New commit while running | YES | Superseded events, `target_generation` bump; stale worker blocked by `OWNED_GENERATION` | none |
| New commit during a transient delay | PARTIAL | Retargeted; keeps old due time and count | M2 |
| Re-entry with a confirmed review | YES | Marker dedupe; `reconcileReview` for non-planned | eventual-consistency window only |
| Drain abort at shutdown | PARTIAL | Rows remain `running` until the lease expires | L1, M1 |
| Claim throws repeatedly | YES | Logs and waits 10 s | log spam only |
| Empty queue | YES | Returns; the 30 s timer retries | latency up to 30 s for a new head |

## Verdict

- Recommendation: REVISE (small). Both targeted fixes are correct. I recommend fixing M1 before push and deciding M2 and M3.
- Confidence: HIGH on Fix A and Fix B (schema, SQL and adapter read in full); MEDIUM on M1 to M3 (static reading, no run).
- Top risk: a single transient heartbeat error during a long drain blocks that PR's queue slot with no recovery until the whole drain finishes (M1).
- A robust implementation would add:
  - a lease reconcile on each drain tick;
  - a heartbeat that tolerates one failure;
  - a decision on `due_at` and counter handling at retarget;
  - 408/425, `SQLITE_BUSY` and lane at-limit as transient;
  - a claim bound by `deadlineMs`;
  - a regression spec for retarget with a publication artifact.

## Coordinator disposition (2026-12-02)

- Fix A spec: added `sqlite-review.repository.spec.ts` "retargets a requeued attempt whose old head already
  wrote a publication artifact" (requeue with artifact, then new sha; artifacts cleared).
- Fix B spec: `publication-outbox.service.spec.ts` asserts `reconcileReview: true` on confirmed re-entry.
- M1 fixed: a heartbeat write error aborts only after 2 consecutive failures (40 s, inside the 60 s
  lease); `drain` reconciles expired leases on each refill tick while a sibling job runs. Spec added.
- M3 fixed: 408, 425 and `SQLITE_BUSY`/`SQLITE_LOCKED` classify as transient. Specs added.
- M2 kept by design: the retained `due_at` is the rate-limit/backoff cooldown for the PR, and the
  requeue bound is per PR slot so a push loop cannot retry forever (asserted in the existing
  "reclaims a delayed retry ... stops at the retry limit" spec). Phase B re-steer revisits retarget.
- L1 kept: abort only happens on host shutdown; the lease expires in 60 s and the next drain reclaims it.
- L2 kept by design: claiming after `deadlineMs` while jobs run keeps both slots busy; a cron drain
  during that time returns 0 because the worker is active, so stopping refill would idle a slot.
- L3 deferred as a Phase B follow-up: a transient lane error now requeues the attempt instead of
  falling back to the next lane; needs a check that sibling lane runs settle before the rethrow.
