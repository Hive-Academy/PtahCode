# TASK_2026_2384_rq7s — review queue throughput and re-steer

Worktree `.claude-worktrees/review-queue-resteer`, branch `fix/review-queue-resteer`, base main `a0756d3f894`.
Related: TASK_2026_2382_878f (PR #1614, merged). The review-panel UI task runs separately (TASK_2026_2383_9d2e,
worktree `review-panel-insights`) and will display the states this task adds — keep contracts additive.

## Evidence (local `~/.ptah/state/ptah.sqlite`, review_attempts, last 7 days, installed app predates #1597)
- ~243 attempts: completed 76 (succeeded 6, partial 70); failed ~79; cancelled/superseded 86.
- Failures are mostly transient GitHub/git: `GitHub request failed` (context 22, discovery 13, lanes 13,
  publication 4, verification 1), `GitHub request timed out` (lanes 5, verification 3, others), `Git operation
  timed out` (context 10), HTTP 500 (1). HTTP 406 at context (4) is NOT transient — investigate cause.
- Superseded attempts waited ~18 min on average before being cancelled; ≥15 recent PRs never got a completed review.
- `SqliteReviewRepository.claimNext` (`libs/backend/review-core/src/lib/persistence/sqlite-review.repository.ts:218-225`)
  orders by `queued_at DESC` (LIFO) → older PRs starve; a push re-queues and the old attempt is cancelled.
- Only one attempt runs at a time; one attempt takes ~17–26 min. `review_attempts.lease_owner` per process.
- Cross-machine: queue is local SQLite; `machineId = hostname()` only used for status sync
  (`review-core/src/lib/status/review-status-coordinator.service.ts:30`). Two machines would duplicate reviews.

## User decisions
- D1 (2026-12-02): new commits must NOT supersede a running review; re-steer it with the changes. Chosen
  "Full re-steer" per stage:
  - queued → retarget the attempt to the new head in place (keep queue position);
  - context/discovery → rebuild on the new head within the same attempt;
  - lanes running → fast-forward the review worktree, send each running lane the incremental diff
    (old..new) with a re-check instruction via agent messaging (codex steer, kimi/agy interrupt, claude queue);
    keep findings on unchanged lines;
  - verification/publication → finish on the new head: re-check or drop findings on changed lines, run a short
    delta pass on new hunks only;
  - force-push / rebase (old head not an ancestor) → restart inside the same attempt and queue slot.
- D2: queue order oldest-waiting first (FIFO by the PR's first-queued time); a new push keeps the slot.
- D3: run 2 PRs in parallel (setting, default 2), within existing lane admission caps.
- D4: transient GitHub/git failures retry with bounded backoff in-stage; if exhausted, re-queue the attempt
  automatically (bounded attempts); non-transient (auth, 4xx) fail immediately with the cause recorded.
- Optional (D5, only if cheap): machine split setting (e.g. PR parity / labels) so a second machine does not
  duplicate reviews. GitHub-check claim is a follow-up.

## Phases (to be refined by the architect)
1. Research + plan: current main state of GitHub resilience (#1597), queue/orchestrator/stage flow, lane
   messaging availability for review lanes, publication anchoring by head SHA.
2. Queue: FIFO + parallelism + keep-slot retarget for queued attempts + transient retry/requeue.
3. Re-steer of running attempts per stage (D1).
4. Verification, kimi review, PR.

## Delivery (coordinator decision, 2026-12-02)
Plan: `implementation-plan.md` (codex architect lane 926a3067, resume `01a23742-7aed-7143-93fa-f263fdf7125a`).
Two PRs in this task so throughput lands early; full scope unchanged:

| Phase | Batches | Content | PR | State |
| --- | --- | --- | --- | --- |
| A | 1, 2, 4a | migration 0083, FIFO keep-slot, `maxConcurrentPrs` (default 2) claim pool, queued retarget in place, transient retry + bounded auto-requeue, generation-aware status receipts, publication fencing | (opening) | in review |
| B | 3, 4b | checkout fast-forward/ancestry/delta, live lane re-steer (steer/interrupt/queue), finding remap + delta pass, verification/publication retarget, force-push restart | — | pending |

Batch 4a = the pool/requeue part of `review-orchestrator.service.ts` + `review-worker.activation.spec.ts`;
4b = the rest of batch 4. Contract fields added (optional): `maxConcurrentPrs`, ReviewRun `firstQueuedAt`,
`queuePosition`, `targetHeadSha`, `autoRetry`, `lastResteer` — tell the UI task TASK_2026_2383_9d2e.
- UI task reply (2026-12-02): no name clash. It adds optional `StageRecord.stop`, `StageRecord.ranModels`,
  `ReviewRun.statusSync` in `libs/backend/review-contracts/src/lib/review-run.schema.ts`. Whichever PR merges
  second rebases `review-run.schema.ts` + `review-contracts.spec.ts`. Our `statusSync` work stays internal
  (status coordinator); do not add a conflicting `ReviewRun.statusSync`.
