# TASK_2026_2557_72d3: findings

Worktree: `.claude-worktrees/review-never-final` (branch `fix/review-never-reaches-final-state`). Nothing is committed or pushed. All work is uncommitted in
this worktree. The coordinating session commits it.

## Files changed

- `libs/backend/review-core/src/lib/review-orchestrator.service.ts`: abort path, attempt deadline,
  abort grace, requeue status (started by the previous agent; checked and finished here)
- `libs/backend/review-core/src/lib/review-orchestrator.service.spec.ts`: reproduction tests, plus
  updated heartbeat and refill-timer expectations
- `libs/backend/review-core/src/lib/status/review-status-conclusion.ts` and its spec: an
  `interruption` coverage field and status text that names the stage that did not finish
- `libs/backend/review-core/src/lib/status/review-status-coordinator.service.ts` and its spec: a
  new `requeued()` status ("Review paused (...); automatic retry queued"), mapped to `queued`. One
  fix in this session: the spec assertion missed the second argument of `upsertStatus`.
- `libs/backend/review-core/src/lib/publication/review-publication.service.ts`: findings that no
  verifier checked because the budget ran out are published, labelled, and no longer dropped
- `libs/backend/review-core/src/lib/publication/review-publication.service.spec.ts`: a
  reproduction test for that defect
- `libs/backend/review-core/src/lib/publication/review-markdown.renderer.ts`: `renderSummary`
  takes an optional `unverified` list and renders a "Not independently verified (n)" section

## Fixes

### 1. An aborted attempt never reached a final state (primary bug, confirmed)

At HEAD, the `finally` of `process()` ran `queue.release(...)` and `statuses.finished(...)` only
`if (!signal.aborted)`. Two failed heartbeat writes (for example `SQLITE_BUSY`) abort the lease
controller. After that the attempt was never released and its commit status kept the last progress
row ("Reviewing… 4/4 lenses") for good. `recoverOwnPending()` runs only at startup
(`apps/ptah-electron/src/di/phase-2-libraries.ts:721` and `review-orchestrator.service.ts:210`), so
only a restart cleared it. That is the reported symptom.

The gate now looks at why the signal fired:

- **Worker shutdown** (`workerSignal`): the attempt is left to resume after restart, as before.
- **Proven lease loss** (the heartbeat returned `false`): the attempt is left to its new owner or to
  lease reconciliation. This process can no longer write the result.
- **Every other abort** (repeated heartbeat write errors, the attempt deadline): this process still
  owns the lease. `queue.release` is owner-guarded, so it is safe to call. The attempt is released
  as `partial`, and `finished()` gets the coverage plus an `interruption { reason, stage }`.

The status text names the cause, for example `Review stopped at publication (time limit reached):
4 of 4 lenses ran; public result unavailable`. A stage that did not run never reads as a pass.
`partial` always maps to the `error` state.

### 2. Every attempt now has a deadline

A hard limit, `REVIEW_ATTEMPT_MAX_MS` (90 min; see "Changes after the independent review"), aborts the attempt signal through `deadlineController`.
Unlike the per-stage window (60 min), heartbeats never extend it. Stage retry deadlines use
`min(attemptDeadline, hardDeadline)`.

After any abort, the stages get `REVIEW_ABORT_GRACE_MS` (60 s) to settle. If a stage ignores its
signal (for example a lane with no clean completion signal), `Promise.race` against the `abandoned`
promise ends the attempt without it. When the grace timer is armed, the lease is renewed once to
cover the grace period, so the owner-guarded release still matches the row when it runs. The end state is snapshotted before the first await. A
`finalized` flag stops a late `lensCompleted` callback from overwriting the final status.

A transient failure that is requeued now replaces the stale progress row with a "Review paused" row
(`queued` on GitHub).

All timers are `unref`'d and cleared in `finally`.

### 3. Budget exhaustion dropped confirmed findings (confirmed with a locally held attempt)

I read that attempt's local export without changing it. Every lens finding, including
high-confidence Major ones, had been held back. The reason was that verification was unavailable
because the budget was exhausted. None of them reached the PR.

In `ReviewPublicationService.preparePublication`, a verdict without verifier output fell into
`verifier-not-accepted`. It was counted as held locally, and the walkthrough even counted it as
"dismissed".

Now a finding is published in the PR summary comment, under
`### Not independently verified (n)`, when all of these hold:

- the verifier result is `partial` with the lane-admission reason `budget`;
- the finding passes the same `confidenceFloor` and `minimumSeverity` as verified findings.

That section says the lane budget ran out before a verifier could check the findings. The count
line reads `N verified findings; M not independently verified; K held locally.`

These findings are listed, not posted inline. An inline finding needs a verifier `candidateId` and
`verifierFamily` for its tracked identity, and an unverified finding has neither. Inventing them
would corrupt finding identity across reruns.

The list is capped at `min(maxNewInline, 10)` and sorted by severity. The overflow is held locally
with the reason `rank-cap-unverified`.

The commit status stays `partial` (the `error` state), because verification did not run. Other
`unavailable` reasons (lane failed, deadline) keep the old held-locally behaviour. The brief asked
only for the budget case. Extending it to the other reasons is a product decision.

## Manual retry for one PR (requirement 2)

The brief says no RPC exists for this, but one does. `review:retryHead` (`{ repo, prNumber }`) is
registered in `libs/backend/rpc-handlers/src/lib/handlers/review-rpc.handlers.ts:463`, with its
schema in `review-contracts/src/lib/review-rpc.schema.ts:111`. It is listed in `rpc.types.ts` and in
the remote-access capability registry. It reads the current PR head, queues a new manual attempt
through `queue.retry`, and sets the status to "Review queued". Its specs pass (see below).

There is also a comment trigger: bot-mention reviews (`ReviewMentionScanner`, when
`mentionReviewsEnabled`). That trigger shipped in electron-v2.1.4.

The real gap was this: a manual attempt waits while another attempt for the same PR is `running`
(`ELIGIBLE_REVIEW_QUEUE`). An attempt that stayed `running` forever blocked the retry. Fixes 1 and
2 close that gap for every attempt that this process ends: it is released and gets a final status.
An expired lease is also reclaimed on each refill tick (`reconcileStartup([])`). That reclaim frees
the row, so a retry can run, but it does not update the GitHub status (see "Known follow-ups"). A
row recovered only that way keeps its stale status text until a new attempt for the PR runs.

I added no new backend surface. `retryHead` is the supported mechanism.

**Not done:** the renderer has no "Retry review" button for `review:retryHead`
(`libs/frontend/review-runs-ui` never calls it). That is frontend work with a required Electron
visual check, outside this backend lane. I recommend it as a follow-up.

## `no-parent-recorded`: a red herring

`LensStageRunner` calls `ReviewLaneRunner`, which calls `ReviewLaneGateway.spawn` (Electron). That
calls `runLane(agentId)`, which polls `manager.findAgentInfo(agentId)` for a terminal status and
the deliverable file, with its own 15-minute deadline
(`apps/ptah-electron/src/services/review/review-lane-gateway.ts:350`). It never uses the
parent-session `LaneCompletionNotifier`.

The `no-parent-recorded` refusal only means that no chat parent receives a completion message.
Review lanes have no parent by design, so the lens runner does not depend on that path.

## Regression boundary

The release was electron-v2.1.3 (2026-12-15) to electron-v2.1.4 (2026-12-19 17:42 +02:00). The
`if (!signal.aborted)` gate did not come from that release. `git log -S` traces it to `65a93d4ebd`
("review up to two PRs in parallel with retries", 2026-12-02, first tagged electron-v2.0.0).

The v2.1.4 changes to review-core were these:

- `7bc2191f6c` and follow-ups added a mention scanner on every poll, which writes more SQLite.
- `e880caa883` spreads lenses across lanes (`usedLanes`) and adds admission `settle(charge)`.

The release exposed the bug rather than introducing it. This is an inference: the added SQLite
writes raise the chance of the 2 consecutive heartbeat write failures that trigger the abort. I did
not read the Electron log, so the `[SQLite] slow statement` correlation is still unconfirmed.

## Reproduction first

- I ran the new orchestrator spec against the HEAD orchestrator source. To do that I swapped the
  HEAD source in temporarily, then restored the working file and checked it with `cmp`. Result:
  **5 failed / 71 passed**. The failing tests were "ends an attempt whose stage ignores its signal
  within the attempt deadline", "writes a final status after consecutive heartbeat write failures
  while the lease is still held", "replaces the last progress status when a transient failure
  requeues the attempt", the updated heartbeat test and the refill-timer count test.
- The new publication test failed before the fix:
  `Expected substring: "0 verified findings; 1 not independently verified; 2 held locally."`

## Commands run (all in this worktree)

- `npx jest --config libs/backend/review-core/jest.config.ts --runInBand --coverage=false --runTestsByPath`
  on the orchestrator, conclusion and coordinator specs, first run: 1 failed (the coordinator spec
  assertion described above), 110 passed. I fixed the assertion.
- The same command on 7 suites passed: **169 / 169**. The suites were `review-orchestrator.service`,
  `status/review-status-conclusion`, `status/review-status-coordinator.service`,
  `publication/review-publication.service`, `publication/review-markdown.renderer`,
  `stages/publication-stage.runner` and `stages/verification-stage.runner`.
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/review-rpc.handlers.spec.ts -t "retryHead|retry"`
  passed: 2 / 2.
- `npx tsc --noEmit --project libs/backend/review-core/tsconfig.lib.json` passed.
- `npx tsc --noEmit --project libs/backend/review-core/tsconfig.spec.json` passed.
- `npx eslint` on the 9 changed review-core files passed with 0 errors.
  `@nx/enforce-module-boundaries` was skipped because no Nx project graph was cached. The new import
  (`review-failure` in `review-status-conclusion.ts`) stays inside the same lib.
- I did not run `npm run verify` or `nx`, as the brief instructs. The full gate is PR CI.

## Assumptions and open items

- An abort from heartbeat write errors (lease not proven lost) is labelled `lease-lost` ("queue
  lease lost") in the status text. See "Known follow-ups".
- `REVIEW_ATTEMPT_MAX_MS` = 90 min is sized from observed attempt durations. `REVIEW_ABORT_GRACE_MS`
  = 60 s was chosen, not specified.
- `laneCapPerPr` is unchanged, as instructed.
- I did not restart the real app, edit a database, or change anything in the local review-attempt
  store. I only read one held attempt's export file. I ran no live dev-instance check:
  the unit-level reproductions exercise the failing code paths directly.
- Follow-up: a renderer "Retry review" action that calls `review:retryHead`.

## Changes after the independent review (`review-independent.md`)

### Blocking: the release after the abort grace period lost the lease race (fixed)

Heartbeats stop when the attempt signal aborts. At that moment the lease has 40-60 s left, and the
grace period is 60 s. A stage that ignored its signal was abandoned only after the lease had
expired. The release guard (`lease_expires_at > now`) then matched no row, so `release` returned
`false` and `finished()` was skipped. The refill tick could also reclaim the expired row first.

Fix in `review-orchestrator.service.ts`: when an abort arms the grace timer, the lease is renewed once
through `queue.heartbeat` for `REVIEW_ABORT_LEASE_MS` = `REVIEW_ABORT_GRACE_MS + REVIEW_HEARTBEAT_MS`
(80 s). The 20 s margin covers the awaits and SQLite busy waits between the grace timer and the
release. Details:

- A worker shutdown or a proven lease loss does not renew. Neither path releases the attempt.
- The renewal waits for a heartbeat that is still in flight, so that beat cannot shorten the lease.
- A renewal that returns `false` sets `leaseLost`. The release is then skipped, as for any proven
  loss.
- A renewal that throws is logged. The owner-guarded release still runs and lands while the lease
  holds.
- The release waits for the renewal to settle.

Regression test: "releases an abandoned attempt on the real SQLite queue after its last lease
renewal would have expired" in `review-orchestrator.service.spec.ts`. It uses the real
`SqliteReviewRepository` (in-memory, review migrations) behind the real `ReviewQueueService`. The
`fixture()` helper takes an optional queue store for this. Two heartbeat writes fail (at 20 s and
40 s), so the lease from the claim ends at 60 s. A context stage ignores its signal. Fake timers
advance to 100 s, past the lease expiry, until the grace timer fires. The test checks four things:
the drain ends, `release` resolves `true`, the row is `completed` / `partial`, and `finished()` gets
`partial` with `interruption { reason: 'lease-lost', stage: 'context' }`.

Fails first: with the renewal disabled (source swapped temporarily, then restored and checked with
`cmp`), the test failed on `expect(ended).toBe(true)` (received `false`). With the fix it passes.

### Serious: `findings.md` overstated "every attempt now ends" (corrected)

The "Manual retry" section now limits the claim to attempts that this process ends. It also names
the residual gap: a row recovered only by `reconcileExpiredLeases` keeps a stale GitHub status.

### Attempt deadline sized from data

`REVIEW_ATTEMPT_MAX_MS` changed from 2 h to 90 min. Durations of 64 completed local review attempts
were measured from the attempt folder's timestamps: minimum 92 s, median about 10.6 min, mean about
11.8 min, maximum about 37.3 min. 90 min leaves about 2.4x headroom over the longest one. The
deadline test now advances `90 * 60_000 + 60_000 + 1`. The two `2 * 60 * 60_000` rate-limit due
times in the spec test something else and were not changed.

### Known follow-ups (not fixed in this change)

1. **`reconcileExpiredLeases` resets rows without updating the GitHub status.**
   `sqlite-review.repository.ts` `reconcileExpiredLeases` requeues or cancels an expired `running`
   row, but nothing posts a status for it. This behavior predates this change. A row that ends this
   way (a process crash, or a renewal that failed) keeps its last progress text until a new attempt
   for the PR runs. Suggested fix from the review: `reconcileStartup` / `reconcileExpiredLeases`
   return the reconciled attempts, and the caller posts a status such as "Review paused; reclaimed
   after an interrupted attempt".
2. **The `lease-lost` text overclaims after heartbeat write errors.** Two failed heartbeat writes
   (for example `SQLITE_BUSY`) abort the attempt with the same `lease-lost` reason ("queue lease
   lost") as a heartbeat that proved the lease gone, but the lease may still be valid. Suggested
   fix from the review: split the reason into "queue lease lost" and "queue lease could not be
   renewed". The closure already tells the two apart: `leaseLost` against `heartbeatErrors >=
   REVIEW_HEARTBEAT_MAX_ERRORS`. The existing test "writes a final status after consecutive
   heartbeat write failures while the lease is still held" pins the current label.

### Commands run for these changes (in this worktree)

- `npx jest --config libs/backend/review-core/jest.config.ts --runInBand --coverage=false
  --runTestsByPath libs/backend/review-core/src/lib/review-orchestrator.service.spec.ts`: 77 / 77
  passed.
- The same command on the 7 suites listed above: **170 / 170** passed (169 before, plus the new
  test).
- `npx tsc --noEmit` on `libs/backend/review-core/tsconfig.lib.json` and `tsconfig.spec.json`:
  both passed.
- `npx eslint` on `review-orchestrator.service.ts` and its spec: 0 problems.
- `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts`: 0 unsuppressed
  sites.
