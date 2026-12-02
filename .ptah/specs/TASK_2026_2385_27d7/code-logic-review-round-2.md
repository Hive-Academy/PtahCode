Verdict: APPROVE

# Code Logic Review, Round 2 — `TASK_2026_2385_27d7` (PR 1a, fix round 1)

Scope: the uncommitted working-tree diff (15 files; 6 production/plan, 9 spec/fixture). Read in
full post-fix: `task-close-out.service.ts`, `task-pr-reconcile-scan.ts`,
`sqlite-task-end.store.ts` (close-out section), `task-pr-reconciler.service.ts`,
`task-end-hook-composition.ts:270-353`, `spec-harvester.service.ts:355-479`,
`task-end-hook.activation.ts:80-189`, plus every changed spec hunk. Cross-checked against
`code-logic-review.md` (round 1), `fix-round-1-report.md`, plan D2/D5/vocabulary
(`implementation-plan.md:224-226,512-514,1656-1660`), A6 (`batches.md:70`) and the batch-14
sketch (`batches.md:1920-1926`). No `code-style-review.md` exists yet.

Checks run independently (all green, matching the fix report's counts):

- `npx jest --config libs/backend/task-end-hook/jest.config.ts --runInBand --coverage=false
  --runTestsByPath` (close-out service, reconcile scan, SQLite store): 62 passed.
- `npx jest --config apps/ptah-electron/jest.config.ts ...` (composition, composition
  integration): 33 passed.
- `npx jest --config libs/backend/skill-synthesis/jest.config.ts ...` (extractor, harvester):
  127 passed, 1 skipped.

## Prior findings — resolution

| Finding | Status | Evidence |
| --- | --- | --- |
| B1 / FM1 | **Resolved** | `sqlite-task-end.store.ts:266` now selects `s.state IN ('pending','running','failed','refused')`, matching A6 (`batches.md:70`). Store spec `:202-242` is non-vacuous: memory/worktree/branch are driven to `skipped` at `:226-229` before the failed/refused listing assertions, and `:239-241` confirms a terminal run drops out. The revived resume path charges nothing for capped failures or non-opted-in refusals: `canStartStep` (`task-close-out.service.ts:297-311`) returns before `startCloseOutStep`; service spec `:152-171` runs a 5-attempt-capped run through an automatic resume and asserts `startCloseOutStep` is never called and the record is unchanged. |
| S1 / FM2 | **Resolved** (single-run flow; residual R2-1 below) | `task-end-hook-composition.ts:318-320` adds the latest repo-scoped run's absolute `worktreePath` to `roots`, restoring plan D2's third root source (`implementation-plan.md:224-226`) exactly as the batch-14 sketch draws it (`batches.md:1920-1926`, same single-run `getCloseOutForTask` lookup). Composition spec `:144-151` pins identical ledger roots before/after Git drops the stored worktree; integration spec `:150-157` proves a harvest after the listing shrinks returns `already-harvested` with grades intact, and a waiting task still grades from the stored path. The negative fixture survives: `unverified` (absent from both Git and the store) still earns nothing (`task-end-hook-composition.integration.spec.ts:57,133`). |
| M1 / FM3 | **Resolved** | `task-close-out.service.ts:225-227` computes `learningTerminal` from the post-`learn()` fresh record; `:255` passes it into the worktree `step`; `:280-282` re-runs a `refused/learning-pending` worktree step once, and the action rewrites the reason to `pending-user-approval` (`:231-232`) or proceeds to inspection. Service spec `:123-150` pins the transition, `attempts: 2`, and that a further automatic resume changes nothing. |
| M2 | **Resolved** (documented extension, the sanctioned alternative) | `implementation-plan.md:512-514` now lists `Status:`/`Review status:` fields and `## Status`/`## Review status` headings as verdict forms; `spec-extractor.spec.ts:106-107` pins `Status: PASS` → pass and `## Status`/`REJECTED` → fail. The grammar is unchanged; the promotion risk round 1 flagged is now an explicit plan decision, not an unsanctioned extension. |
| N1 | **Resolved** | `spec-harvester.service.ts:463` emits `cross-repo-key-collision`, matching the plan vocabulary (`implementation-plan.md:1659`); repo-wide search finds zero remaining `grade-key-collision` in source; harvester spec `:1078` asserts the new reason. Cosmetic nit on that line — see R2-2. |
| N2 / FM4 | **Resolved** | `sqlite-task-end.store.ts:272` adds `run_id DESC` to the tie-break (D8's prescribed form); store spec `:244-254` forces equal `created_at` and pins the descending-run-id winner. The scan now iterates runs, not tasks (`task-pr-reconcile-scan.ts:72-88`), with the carrier loop skipping only tasks that have an incomplete run (`:90-91`); scan spec `:33-45` pins two same-task runs both resuming (`resumed: 2`, `scanned: 1`) with `reconcile` never called for that carrier. |

FM1–FM4 map onto B1/S1/M1/N2 respectively; all four mechanisms are closed.

## New-defect hunt (prompted areas)

**1. Permanently non-retryable runs are now listed every scan — is `resumeStored` a cheap no-op
that charges nothing, and does the carrier exclusion lose anything?**
No-op confirmed. `resumeStored` is `closeOut.run(request)` with `manual=false`
(`task-end-hook.activation.ts:132`). For a capped failure, `canStartStep` returns false at
`task-close-out.service.ts:304` and `learn()` exits at `:184-187` before the `stat`; for a
non-opted-in `pending-user-approval` refusal it returns false at `:306-310`. Neither reaches
`startCloseOutStep`, so no attempt is charged — pinned by service spec `:152-171`
(`startCloseOutStep` never called, record deep-equal). Per-scan cost is one
`getOrCreateCloseOut` lookup plus per-step reads; `start()` also skips the overlay notification
for already-recorded runs (`:74-76,89-91`). The carrier exclusion loses nothing: a task with any
existing run was already carrier-skipped pre-fix via `getCloseOutForTask`
(`task-pr-reconcile-scan.ts:102-104`), so a newer PR for the same task never received a
scan-created run before this fix either; `deps.reconcile` is reachable only for tasks with no
run at all, and such tasks are never in `incompleteTaskIds`. The throw path preserves the old
semantics too: a failed resume still excludes the carrier (via the set, not the old `continue`).

**2. Failed learning (`attempts < 5`) now resumes every scan with `bypassBackoff: true` — burn
rate?** One attempt per scan. The only throttle (`learningRecheckAfter`, `:188-189`) governs the
absent-folder wait, not failures, and `bypassBackoff` skips it regardless. Scan cadence is
startup plus every task-index change (`task-end-hook.activation.ts:187`), so five
index-change-triggered scans exhaust the cap, after which learning stays failed until a manual
retry. There is no self-sustaining loop: a failed harvest writes no marker (the marker write is
on the success path only, `spec-harvester.service.ts:402`), so a failure does not trigger the
index event that would retrigger a scan. Acceptable: the 5-attempt cap is the plan's sanctioned
bound (D3), the pre-fix alternative was zero automatic retries (B1), and the capped failure is
visible on the status surface. Recorded as an observation, not a finding — but no fixture pins
the cadence, which is part of why the score is not higher.

**3. M1 refresh path — loop, charge, or opt-in bypass?** None found. *Loop:* refresh requires
`reason === 'learning-pending'` (`:280-281`); when `learningTerminal` holds, the action cannot
return `learning-pending` again (`:229` requires pending/running), so the reason is rewritten in
the same pass and the refresh cannot fire twice for one episode. `learningTerminal` is computed
from a record re-read after `learn()` (`:173-174` → `:225`), and per-runId serialization
(`active` map `:92,126-133`; `cleanupCompleted` chains at `:117-121`) rules out an interleaved
learning transition. *Charge:* exactly one attempt per refresh episode via `startCloseOutStep`
(`:283`); spec pins `attempts: 2` total (`:143-146`). *Opt-in:* removal is still gated inside
the action — `if (!allowRemoval) return refused/pending-user-approval` (`:231-232`) precedes
every git call, and the spec asserts `inspectTaskWorktree` ran only when opted in (`:148`). The
refresh bypasses only the *scheduling* predicate, never the *removal* predicate. The branch step
correctly did not get the flag: its refusal reasons are already in the opted-in retry set
(`:306-310`) and it never carries `learning-pending`.

**4. S1 — is the latest run's worktree path enough?** For the flow FM2 described (one run,
learning harvest, opted-in cleanup, later re-harvest) yes, and the integration fixture proves
it. Not for every configuration — see R2-1.

## New findings

### Minor

- **R2-1 (Minor, documented residual): earlier runs of a multi-run task are still exposed to the
  FM2 wipe.** `task-end-hook-composition.ts:315-320` adds only the *latest* run's
  `worktreePath` (via `getCloseOutForTask`). For a task with two merged PRs whose grades were
  attributed under the first run's worktree, that worktree leaving `git worktree list` (cleanup
  of run 1) still shrinks the root set against the marker's fingerprint, defeats
  `already-harvested` (`spec-harvester.service.ts:384-387`), and lets `removeAbsent`
  (`:466-467` → `skill-task-grade.store.ts:340-354`) delete the first worktree's grades. The
  choice is sanctioned — the batch-14 sketch uses the same single-run lookup
  (`batches.md:1920-1926`) — and is recorded as fix-report decision 1, so this is a plan-level
  residual rather than an implementation defect; plan D2's plural "stored run worktree paths"
  (`implementation-plan.md:225-226`) reads wider than the sketch. Impact is narrow: it needs two
  merged PRs for one task, a harvest under the earlier worktree, that worktree's removal, and a
  later re-harvest. Recommendation for PR 2 (not this fix): source roots from all of the repo's
  stored runs, or skip `removeAbsent`/regrade when the current root set is a strict subset of
  the marker's.

### Nit (cosmetic; recorded here only because no code-style review exists yet)

- **R2-2:** `spec-harvester.service.ts:463` — the replacement `countReason(...)` line is
  indented 6 spaces inside an 8-space block. No logic impact; eslint evidently does not enforce
  indent (fix report: exit 0). Leave for the style pass.

### Observations (not findings)

- Failed-learning scan retries carry no backoff (area 2 above): the cap is the only bound, and
  nothing re-notifies the user when it is reached. Consistent with D3; PR 2's scheduler should
  own the cadence, as round 1 already noted for `learningRecheckAfter`.
- While learning is failed-but-retryable, the worktree step keeps reason `learning-pending`
  (`learningTerminal` is false), so the status surface can read "waiting for learning" during a
  retrying failure. It self-corrects the moment learning resolves or caps, and the learning
  step's own `failed` state is visible alongside. Cosmetic overlap only.
- The captured `learning` snapshot in `cleanupSteps` (`:225`, replacing the action's former
  re-read) is behavior-neutral: no writer can interleave between the fresh read and the action's
  synchronous start, given per-runId serialization.

## Five logic questions, re-checked against the diff

1. **Silent failure:** the round-1 strands are closed — failed/refused runs re-enter the scan
   and either retry (charged, capped) or no-op (uncharged). The one remaining silent loss path
   is R2-1's multi-run wipe, now documented.
2. **Unexpected user action:** enabling the opt-in after a refusal now retries on the next scan
   (B1 fix) — the round-1 dead end is gone. Harvest after cleanup keeps grades (S1 fix,
   integration-pinned).
3. **Wrong answer, no error:** the `Status` forms are now sanctioned grammar with pinned
   fixtures (M2); same-millisecond double runs resolve deterministically (N2 fix,
   `sqlite-task-end.store.ts:272`).
4. **Dependency failure:** unchanged paths re-verified — ledger outage still falls back with a
   counted reason; a failed harvest still writes no marker, so no self-triggered retry storm.
5. **Missing-but-unspecified:** nothing new; the fix report's two decisions (latest-run roots,
   per-run resume counts) are recorded, defensible, and fixture-pinned.

## Score

- **8/10** (round 1: 5/10). Every round-1 finding — blocking, serious, moderate, minor — is
  resolved with non-vacuous fixtures I re-ran green (222 passed, 1 skipped across the seven
  touched specs, matching the fix report). The new-defect hunt across the four prompted areas
  found no functional regression: no charge without a start, no refresh loop, no opt-in bypass,
  no carrier-path loss. Held back from 9-10 by R2-1 (a real, if narrow and documented,
  grade-loss configuration) and by the absence of any fixture pinning the failed-retry cadence
  under repeated scans. Well clear of 5-6: no contract contradiction remains on a likely
  failure path.

## Residual uncertainty

- R2-1's wipe is established by code tracing, not a reproduced multi-run failing test; the
  proving fixture would be: two runs, harvest under run 1's worktree, drop that worktree from
  Git, re-harvest, assert run-1 grades survive (they currently would not).
- I did not re-run the full task-end-hook/skill-synthesis suites beyond the seven touched
  specs; the fix report's known clean-main baseline failures (task-end-run reader, transition
  detector, LM nav symlink) are unchanged by this diff.

## Verdict

- Recommendation: **APPROVE**
- Confidence: HIGH
- Round-1 verdict was REVISE on B1 + S1; both are fixed at the cited lines with proving
  fixtures, and the fix introduces no new blocking or serious defect. R2-1 is a documented,
  sketch-sanctioned residual suitable for PR 2 tracking, not a reason to hold PR 1a.
