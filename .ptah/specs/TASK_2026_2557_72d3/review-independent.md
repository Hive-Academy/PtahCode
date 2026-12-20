# Code Logic Review — `TASK_2026_2557_72d3`

Scope: the uncommitted diff in `.claude-worktrees/review-never-final`
(`fix/review-review-reaches-final-state`) touching
`review-orchestrator.service.ts`, `review-publication.service.ts`,
`review-markdown.renderer.ts`, `review-status-conclusion.ts`,
`review-status-coordinator.service.ts` and their specs. Read in full, plus the
non-diffed repository/queue/publication-fence code the new logic depends on
(`sqlite-review.repository.ts`, `review-queue.service.ts`,
`publication-outbox.repository.ts`, `review-lane-admission.service.ts`,
`review-rpc.handlers.ts`) to verify the claims in `findings.md`.

## Summary

| Metric              | Value          |
| -------------------- | -------------- |
| Overall score        | 6/10           |
| Assessment            | NEEDS_REVISION |
| Blocking issues       | 1              |
| Serious issues        | 1              |
| Moderate issues       | 2              |
| Failure modes found   | 3              |

## Five logic questions

### 1. How does this fail silently?

The dominant silent failure is the lease-expiry race described under Blocking
Issue #1: when an aborted attempt needs the `REVIEW_ABORT_GRACE_MS` grace
period to end (i.e. a stage ignores its abort signal — the exact scenario
this task was created to fix), the orchestrator's own `queue.release(...)` /
`queue.requeue(...)` call almost always loses the real SQLite owner-guard
race (`review-orchestrator.service.ts:452-454`, guard at
`sqlite-review.repository.ts:60-62`), returns `false`, and
`this.statuses?.finished(...)` is never called
(`review-orchestrator.service.ts:455-462`). The commit status is left at its
last progress row with no error logged — a second, narrower instance of the
exact bug this diff set out to fix.

A second, lower-grade instance: `reconcileExpiredLeases`
(`sqlite-review.repository.ts:519-544`) silently resets a stuck row to
`queued`/`cancelled` with **no call into `ReviewStatusCoordinatorService`**.
The GitHub-visible status stays stale until some later attempt happens to
claim the same head and post a fresh `claimed()` status — there is no bound
on when (or whether) that happens.

### 2. What user action produces unexpected behaviour?

Pushing a commit while a prior attempt for the same PR is mid-abort (heavy
SQLite contention, a wedged lane) can leave the commit status frozen on the
*old* head's last progress text for an unbounded time, even though the new
code believes every attempt now "ends." A developer refreshing the PR page
sees "Reviewing… 4/4 lenses" with no error and no retry affordance beyond
waiting or calling `review:retryHead` manually (which they have no in-repo UI
button for — `findings.md` itself flags this as a follow-up).

### 3. What input data produces a wrong answer?

None found that produces a *wrong* answer (as opposed to a missing one). The
`'budget'`-vs-other-partial-reason branching in
`review-publication.service.ts:114-119` is scoped precisely to the
lane-admission literal `'budget'` (confirmed against
`review-lane-admission.service.ts:35`), so a deadline-exhausted or
capacity-exhausted verdict is correctly *not* reclassified as "not
independently verified" — it stays `verifier-not-accepted`/held, matching the
requirement's scope (budget specifically).

### 4. What happens when a dependency fails?

- SQLite write failures (`SQLITE_BUSY`) during heartbeat: handled for the
  *fast* case (stage notices the abort before the lease naturally expires).
  Mishandled for the *slow* case — see Blocking Issue #1.
- GitHub API failure during publication (rate limit): handled — requeued with
  a `queued`-mapped "Review paused… automatic retry queued" status
  (`review-status-coordinator.service.ts:64-68`, confirmed mapped to GitHub
  `pending` state, never `success`, via
  `github-review-status.adapter.ts:93-95`).
- A lane that never signals completion: this is exactly the grace-period path
  in Blocking Issue #1, and it is the one case that is not actually fixed to
  the standard the task set.

### 5. What is missing that the requirements never mentioned?

- No metric/log distinguishing "attempt ended normally via its own release
  call" from "attempt was later swept up by `reconcileExpiredLeases` with no
  terminal status ever written" — an operator has no way to see how often the
  Blocking Issue #1 race actually fires in production.
- No UI entry point for `review:retryHead` (acknowledged by the implementer
  as a follow-up, not part of this change; correctly out of scope for a
  backend-only lane, but worth tracking since requirement 2 is only "an RPC
  exists," not "a user can invoke it without the dev tools").

## Failure modes

### 1. Abort-grace release loses the real lease-ownership race (primary)

- Trigger: an abort that needs the `REVIEW_ABORT_GRACE_MS` (60 s) grace
  period to end — i.e. a stage keeps running past its signal (a wedged lane,
  a stuck publication write; precisely "a crashed lane with no clean
  completion signal" from `context.md`).
- Symptom: the attempt's GitHub commit status stays on its last progress row
  ("Reviewing… n/m lenses") with no error, no `partial`/`error` state, and no
  log line, for an unbounded time (until some unrelated later event happens
  to requeue/reclaim the PR and post a fresh status).
- Evidence:
  - Heartbeat stops renewing the lease the instant `signal.aborted` is true:
    `review-orchestrator.service.ts:358-359` (`if (signal.aborted ||
    pendingHeartbeat) return;`), so the SQLite `lease_expires_at` is frozen at
    its last value from the moment of abort onward.
  - `REVIEW_LEASE_MS = 60_000` (`review-orchestrator.service.ts:69`),
    `REVIEW_HEARTBEAT_MS = 20_000` (`:70`); a heartbeat renews the lease to
    "now + 60 s" only every 20 s, so at the instant any abort fires the
    *remaining* lease life is somewhere between 40 s and 60 s (and strictly
    less than 60 s unless abort coincides exactly with a successful tick).
  - `REVIEW_ABORT_GRACE_MS = 60_000` (`:67`) — equal to or longer than the
    remaining lease life computed above, in every case.
  - `queue.release`/`queue.requeue` both require
    `a.lease_expires_at > @now` to touch the row at all
    (`sqlite-review.repository.ts:60-62`, `OWNED_GENERATION`). By the time the
    orchestrator calls `release`/`requeue` after the grace period
    (`review-orchestrator.service.ts:452-454`, `:489-494`), `now` is
    `abort_time + 60s`, which is at or past `lease_expires_at`
    (`abort_time + [0..60s]`) in essentially every real timing. The guarded
    `UPDATE … RETURNING` affects 0 rows, `ended` is `false`, and
    `this.statuses?.finished(...)` at `review-orchestrator.service.ts:455-461`
    is skipped entirely (gated by `if (ended)`).
  - The comment justifying this path — "this process still owns the lease
    (the release is owner-guarded) and ends it" (`:440-441`) — is true for the
    *fast* abort path but not for the *grace-period* path; the code treats
    them identically.
- Current handling: none. The row is left `state = 'running'` with an
  expired lease; nothing retries writing a terminal status for *this*
  attempt. Recovery, if it happens, comes only from
  `reconcileExpiredLeases` resetting the DB row (no status write) on a later,
  unrelated `drain()`/`reconcileStartup` call, followed by some future claim
  of the same PR eventually overwriting the stale status as a side effect of
  running a *new* attempt.
- Recommendation: either (a) extend/renew the lease once, explicitly, at the
  moment the grace timer is armed (so the remaining life covers at least
  `REVIEW_ABORT_GRACE_MS` plus margin), or (b) shrink
  `REVIEW_ABORT_GRACE_MS` so it provably fits inside the minimum remaining
  lease life at abort time (`REVIEW_LEASE_MS - REVIEW_HEARTBEAT_MS`, i.e.
  under 40 s with the current constants), or (c) have the grace-period release
  path fall back to an *unconditional* write keyed only on `attemptId` +
  `generation` (not lease ownership) once the grace period has elapsed,
  since at that point no heartbeat is renewing the lease for anyone to race
  against. Whichever fix is chosen, add a test that exercises the real
  `SqliteReviewRepository` (not the `jest.spyOn(queue, 'release')
  .mockResolvedValue(true)` fixture) with fake timers advanced past
  `REVIEW_LEASE_MS` before the grace timer fires, to prove the release
  actually lands.

### 2. `reconcileExpiredLeases` silently resets rows without updating the GitHub status

- Trigger: any row reconciled by `reconcileExpiredLeases`
  (`sqlite-review.repository.ts:519-544`) — including the rows failure mode 1
  leaves behind.
- Symptom: the DB attempt is requeued/cancelled, but the previously-posted
  GitHub commit status and PR comment are untouched; a viewer sees stale text
  until a brand-new attempt for the same head happens to run.
- Evidence: `sqlite-review.repository.ts:519-544` has no call into any status
  port or `ReviewStatusCoordinatorService`-shaped dependency; it is pure
  `UPDATE review_attempts`/`UPDATE review_stages`.
- Current handling: none; this is pre-existing behaviour, not changed by this
  diff, but it is now the *only* backstop for failure mode 1's silent drops,
  so its gap matters more than it did before.
- Recommendation: either have `reconcileStartup`/`reconcileExpiredLeases`
  return the reconciled attempts so a caller can post a "Review paused;
  reclaimed after an interrupted attempt" status, or accept this as a known
  residual gap and say so explicitly in `findings.md` rather than asserting
  (as it currently does) that "every attempt now ends" without qualification.

### 3. `lease-lost` status text overclaims for the heartbeat-write-error path

- Trigger: two consecutive heartbeat write failures
  (`REVIEW_HEARTBEAT_MAX_ERRORS = 2`) that do not prove the lease was stolen
  (the write simply threw, e.g. `SQLITE_BUSY`), as opposed to the heartbeat
  call succeeding and reporting `false`.
- Symptom: the published interruption reason is `lease-lost` → "queue lease
  lost" (`review-status-conclusion.ts`'s `INTERRUPTION_LABEL`) even when the
  lease may still be perfectly valid; the reader is told something more
  definite than is actually known.
- Evidence: `review-orchestrator.service.ts:434-435` (now `:477-478`)
  computes `reason` as `leaseController.signal.aborted ? 'lease-lost' :
  undefined`, and `leaseController.abort()` is called from *both* the
  "heartbeat returned false" branch and the "heartbeat threw twice" branch
  (`:362-373`), with no distinguishing flag threaded into `reason`. The test
  at `review-orchestrator.service.spec.ts:333-335` pins this exact
  (mis)labelling, and the test's own comment ("The lease may still be held
  after failed writes") and `findings.md`'s "Assumptions and open items"
  section both acknowledge the imprecision.
- Current handling: acknowledged by the implementer as an open item, not
  silently missed.
- Recommendation: Minor as currently scoped (it is disclosed, not hidden),
  but worth a follow-up to split the text into "queue lease lost" vs. "queue
  lease could not be renewed" using the existing `heartbeatErrors >=
  REVIEW_HEARTBEAT_MAX_ERRORS` vs. `leaseLost` distinction that already
  exists in the closure.

## Blocking issues

### Abort-grace release silently drops the terminal status in the primary target scenario

- File: `libs/backend/review-core/src/lib/review-orchestrator.service.ts:452-461`
  (release/requeue call gated by lease ownership), with the root cause at
  `:358-359` (heartbeat stops on abort) and `:67,69-70` (constant sizing),
  checked against the real guard at
  `libs/backend/review-core/src/lib/persistence/sqlite-review.repository.ts:60-62`.
- Scenario: a lane/stage does not respect its abort signal and needs the
  60 s grace period to be abandoned — this is the scenario named explicitly
  in `context.md` ("a crashed lane with no clean signal") as the thing
  requirement 1 must cover.
- Impact: the exact user-visible symptom this task exists to fix
  ("Reviewing… 4/4 lenses" frozen forever) recurs in a narrower but real
  window, with no error logged and no status change, specifically whenever
  the fix's own grace-period mechanism is exercised. This is a silent failure
  that misleads a user (the status implies the review is still running when
  it is in fact abandoned).
- Fix: see Failure mode 1's recommendation. At minimum, add a test using the
  real `SqliteReviewRepository` with fake timers spanning the full
  `REVIEW_LEASE_MS` + `REVIEW_ABORT_GRACE_MS` window to prove the release
  call lands; the current spec mocks `queue.release`/`queue.heartbeat`
  directly (`review-orchestrator.service.spec.ts:45,63,65`), which cannot
  observe this race at all.

## Serious issues

### `findings.md` overstates the fix's reach ("every attempt now ends")

- File: `.ptah/specs/TASK_2026_2557_72d3/findings.md` (narrative, not code),
  cross-checked against Blocking Issue #1.
- Scenario: the implementer's own account states the gate "now looks at why
  the signal fired" and that the three cases are exhaustively handled, and
  separately claims "every attempt now ends" as the basis for closing the
  `retryHead`-blocked-by-a-stuck-running-attempt gap (requirement 2).
- Impact: the manual-retry fix (requirement 2) is only as solid as this
  claim; if an attempt is stuck in the window described in Blocking Issue #1,
  its DB row is still `state = 'running'` with (eventually) an expired
  lease, and `review:retryHead` → `queue.retry` → `enqueueManual` must be
  re-checked against that exact row state (not exercised by any test in this
  diff) to confirm a manual retry actually becomes claimable before
  `reconcileExpiredLeases` happens to run.
- Fix: either verify (and add a test for) manual-retry behaviour against a
  `running`-with-expired-lease row, or soften the claim in `findings.md` to
  name the residual race explicitly.

## Moderate and minor issues

- `review-orchestrator.service.ts:477-478` — `lease-lost` text used for both
  "proven lost" and "write failed twice, lease status unknown" (Failure mode
  3). Already disclosed by the implementer; a follow-up, not a blocker.
- `review-publication.service.ts:179-180` — `listedUnverified` overflow is
  pushed to `suppressed` as `'rank-cap-unverified'`
  (`review-publication.service.ts:180`), a *new* suppression reason string;
  confirm the markdown/consumers that key off `suppressed` entries by suffix
  (e.g. `unavailable = suppressed.filter((entry) => entry.endsWith(':
  verifier-unavailable'))` two lines below) do not need a matching
  carve-out for `rank-cap-unverified` — a quick scan shows no such dependency
  today, but a new reviewer adding one later should know this reason exists.

## Data flow

1. `process()` claims an attempt, starts a heartbeat interval, a hard
   deadline timer, and an abort-grace listener — OK, all `unref()`'d and
   cleared in `finally` (`:377-379, 465-467, 481-482`).
2. Each pipeline stage checks `signal?.aborted` before/after `await` points
   and calls the shared `guard()` between stages — OK for stages that
   actually check; gap if a stage's own awaited call never resolves promptly
   on abort (feeds Failure mode 1).
3. On abort, `Promise.race([pipeline, abandoned])` either lets the pipeline
   finish naturally or declares it `abandonedRun` after the grace period —
   OK as a liveness mechanism, but see Failure mode 1 for what happens next.
4. `finalized = true` is set before any further await, so a late
   `lensCompleted` callback from the *abandoned, still-running* pipeline
   closure can no longer overwrite the terminal status text — OK, confirmed
   at `:414` (`finalized ? Promise.resolve() : this.statuses?.lensCompleted(...)`).
5. The generic `stage()` wrapper re-checks `signal?.aborted` after any
   `run()` resolves before saving a checkpoint or marking `completed` — OK,
   late results are discarded at the DB-checkpoint layer
   (`review-orchestrator.service.ts:546-556`).
6. Any direct external side effect inside a stage's own `run()` (e.g. an
   actual GitHub post inside `PublicationStageRunner.run`) is additionally
   fenced by `assertPublicationCurrent(db, { ...claim, leaseOwner })`
   (`publication-stage.runner.ts:37-41`, `review-publication.service.ts:74`),
   which throws if the attempt's lease/generation no longer matches — OK,
   this pre-existing fence mitigates the "detached pipeline double-publishes"
   risk that the new abandon-and-move-on design would otherwise reopen.
7. `release`/`requeue` are attempted, gated on lease ownership — gap: see
   Failure mode 1, this is where the grace-period path loses the race.
8. `statuses.finished`/`statuses.requeued` are called only if step 7
   succeeded — OK as written, but inherits the step-7 gap.
9. Budget-exhausted findings are now classified before the generic
   "verifier-not-accepted" bucket and rendered in a distinct, clearly worded
   section — OK, confirmed end to end with a real reproduction test
   (`review-publication.service.spec.ts:224-237`).

## Requirements fulfilment

| Requirement                                                                 | Status  | Gap                                                                                   |
| ---------------------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------- |
| Every attempt reaches a final state within a deadline                        | PARTIAL | Grace-period/abandoned-stage path loses the lease-ownership race in the real repository (Blocking #1); not caught by tests because they mock `queue.release`/`queue.heartbeat` directly. |
| A budget-limited lens/stage shown as "not run," never silent pass/drop       | COMPLETE | Verified with a real reproduction test; scoped correctly to the `'budget'` reason only. |
| A supported way to manually retry review for one PR                          | COMPLETE | `review:retryHead` pre-existed; this diff's fixes 1/2 are claimed to remove the "stuck running attempt blocks retry" gap, but that claim is not directly tested against a `running`-with-expired-lease row (Serious issue). |
| A confirmed finding held back only for budget exhaustion is published, labelled "not independently verified" | COMPLETE | Matches context.md's requirement precisely; test reproduces the originally-reported symptom. |
| Do not just raise `laneCapPerPr` as the fix                                   | COMPLETE | Confirmed: `laneCapPerPr` is untouched in the diff except for a comment. |

Implicit requirements not addressed: an operator-visible signal (log/metric)
distinguishing "attempt ended via its own terminal write" from "attempt was
silently swept by lease reconciliation with no status ever written" — needed
to know whether Blocking Issue #1 is actually firing in production.

## Edge cases

| Case                                                       | Handled | How                                                                 | Concern                                                                 |
| ------------------------------------------------------------ | ------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Worker shutdown mid-attempt                                   | YES     | `!workerSignal?.aborted` guard skips release entirely, left to resume | None found.                                                             |
| Proven lease loss (heartbeat returns `false`)                  | YES     | `leaseLost` flag skips release; owner-guard would reject it anyway   | None found.                                                             |
| Heartbeat write errors twice, stage notices abort quickly      | YES     | Lease still has life left when release is attempted                  | Status text says "lease lost" when it may not be (Minor, disclosed).    |
| Heartbeat write errors / hard deadline, stage ignores its signal (grace path) | NO      | Release/requeue attempted after grace, lease already expired in the real repository | Blocking #1 — silent, unbounded stale status. |
| Verification budget exhausted for a high-confidence finding    | YES     | Published as "Not independently verified," excluded from `acceptedSeverities` | Severity/conclusion gating deliberately ignores these findings — reasonable given the explicit "labelled, not gating" instruction, but worth confirming with the requester if that was intended. |
| Transient GitHub rate-limit requeue                             | YES     | `requeued()` maps to GitHub `pending`/`queued`, replaces stale progress text | None found. |
| Manual retry while a prior attempt row sits `running` with an expired (but DB-unreconciled) lease | UNVERIFIED | `findings.md` asserts this is fixed by "every attempt now ends," not directly tested | See Serious issue. |

## Verdict

- Recommendation: REVISE
- Confidence: HIGH
- Top risk: the one scenario this task exists to fix — a stage/lane that
  does not respect its abort signal — is the one scenario where the new
  release/requeue path loses its own lease-ownership guard in the real
  SQLite repository, silently skipping `statuses.finished(...)` and
  reproducing a narrower version of the original "stuck forever" bug; the
  new tests cannot see this because they mock `queue.release` and
  `queue.heartbeat` directly instead of exercising `SqliteReviewRepository`.
- What a robust implementation would add: (1) a fix that makes the
  grace-period release provably safe against the real lease TTL (renew once
  at grace-arm time, shrink the grace window, or fall back to an
  unconditional attempt+generation-keyed write once grace has elapsed); (2) a
  test that drives the real `SqliteReviewRepository` through this exact
  timing window; (3) either a status-aware reconciliation path or an explicit
  documented limit on how long a silently-reconciled attempt's stale status
  can persist; (4) a direct test of `review:retryHead` against a
  `running`-with-expired-lease attempt row, since that is the exact case
  requirement 2 depends on being fixed.

Blocking before commit: issue #1 above. Follow-up, not blocking: Serious
issue (soften or verify the `findings.md` claim), and the two Moderate/Minor
items.
