# Code-logic review — round 5 (CodeRabbit round-2 fix verification)

PR #1626, branch `feat/harvest-learning-loop`, committed head `7a432d179b`.
Scope: uncommitted working-tree diff (8 files in `libs/backend/skill-synthesis` and
`libs/backend/task-end-hook`) against findings 4783566958, 4783566974, 4783566986,
4783566996, 4783567012 (`.ptah/specs/TASK_2026_2385_27d7/coderabbit-findings-round-2.md`)
and claims R2-1..R2-5 (`.ptah/specs/TASK_2026_2385_27d7/coderabbit-fix-report-round-2.md`).

Focused checks run (per lane rules, jest only):

- `npx jest --config libs/backend/task-end-hook/jest.config.ts --runInBand --coverage=false --runTestsByPath task-close-out.service.spec.ts task-pr-reconciler.service.spec.ts`
  → 2 suites, **37/37 passed** (matches the fix report; same ES-module config warning).
- `npx jest --config libs/backend/skill-synthesis/jest.config.ts --runInBand --coverage=false --runTestsByPath spec-extractor.spec.ts spec-harvester.service.spec.ts`
  → 2 suites, **136 passed, 1 skipped** (the pre-existing Windows skip; matches the fix report).

The fix report's tsc/eslint claims were not re-run (lane rules restrict this review to
focused jest); both changed suites compile and run under ts-jest.

---

## R2-1 / 4783566958 — review cap ordering (`spec-extractor.ts`)

**(a) Finding real.** Yes. The old sort pushed judge rounds last but ordered everything
else lexically, so `code-review.md` + 63 `design-review-N.md` filled the
`MAX_ARTIFACTS = 64` cap (`spec-extractor.ts:98`) and the rejecting `review.md` was
sliced away. `winningReviewChains` (`spec-extractor.ts:269`) then dropped the document
reviews, leaving only the passing work review → task resolved `succeeded`. Verified
against `REVIEW_FILE_PATTERN` (:83, matches `review.md`, `code-review.md`,
`design-review-N.md`, `judge-round-N.json`) and `isDocumentReview` (:244): `design-*`
is a document subject; `code-review.md` and bare `review.md` are work reviews.

**(b) Fix resolves it.** `reviewArtifactPriority` (:249-252) ranks work reviews 0,
document reviews 1, judge rounds 2, with the lexical tiebreak and the 64-cap preserved
(:450-453). In the finding's scenario the rejecting `review.md` now survives the cap and
`workOutcome` returns `failed`.

**(c) Regression.** None found. Verdict logic (`winningReviewChains`, `workOutcome`,
`taskVerdict`) is untouched; only inclusion order under the cap changed. Judge rounds
were already last. The updated pre-existing test (`spec-extractor.spec.ts:540-545`)
correctly moves `implementation-plan-review.md` (document) behind the work reviews;
its outcome assertions (`conflicting-verdicts`, null verdict) are unchanged because the
review set is unchanged. When more than 64 *work* reviews exist some still drop — that
is the preserved cap, not a new gap.

**(d) Spec covers the claim.** New test (`spec-extractor.spec.ts:551-568`) reproduces
the exact finding (passing `code-review.md`, 63 `design-review-N.md`, rejecting
`review.md`, one judge round): asserts 64 reviews, work reviews first, judge file
excluded from findings, outcome `failed`, cap diagnostic present.

## R2-2 / 4783566974 — failed learning did not hold worktree removal (`task-close-out.service.ts`)

**(a) Finding real.** Yes. The old gate refused removal only while learning was
`pending`/`running`; a `failed` learning step with `attempts < 5` is still
auto-retryable (`canStartStep`, :319), yet opted-in cleanup removed the worktree in the
same run, before grades were written.

**(b) Fix resolves it.** `learningTerminal` (:241-242) is true only for
`ok`/`skipped`/capped-`failed`; the worktree step refuses `learning-pending` whenever
the learning step can still retry (:244-245). Both the automatic path (`execute` →
`cleanupSteps`) and the manual path (`cleanupCompleted` → `cleanupSteps`) share the
gate. The new `refreshLearningRefusal` argument (:270, :295-297) lets a worktree step
previously refused `learning-pending` re-run once learning turns terminal even without
opt-in, so the refusal correctly transitions to `pending-user-approval` instead of
sticking.

**(c) Regression.** Checked the named risk areas:
- *Retry/backoff caps*: `canStartStep` unchanged; failed learning still caps at 5
  automatic attempts; the refresh path only re-runs `refused/learning-pending` worktree
  steps and cannot resurrect a capped step — the updated capped-failure test
  (`task-close-out.service.spec.ts:152-173`) asserts the 6th automatic run restarts
  nothing (`startCloseOutStep` never called) and the worktree refusal moved to
  `pending-user-approval` with attempts 2.
- *Manual vs automatic*: manual cleanup holds on `pending` and `refused` learning (new
  `it.each`, :200-213); `learningTerminal` deliberately uses automatic retryability
  (`canStartStep(learning, false, false)`), so a capped failure releases even
  user-invoked cleanup — consistent with "waits while learning can still retry".
- *Refused / not-yet-started states* (the finding asked for explicit verification):
  `refused` learning is non-terminal → held (tested). Not-yet-started cannot occur as
  `undefined` in practice: the store seeds all four steps `pending` at creation
  (`sqlite-task-end.store.ts:223-228`), and seeded `pending` is held (tested). An
  `undefined` learning row would also be held — the conservative direction.
- *Cleanup gate (`learningTerminal`)*: branch step still requires worktree `ok`;
  `pending-user-approval` refusal when opted out is unchanged (existing tests at
  :123-150 pass with the new attempts count).

**(d) Spec covers the claim.** `holds opted-in cleanup while failed learning can retry`
(:175-198) replays the finding end to end: `harvest-failed` → worktree refused
`learning-pending`, no inspect/delete; retry → learning `ok`, worktree `ok`, branch
deleted once. The pending/refused manual test and the updated capped-failure test cover
the states the finding called out.

## R2-3 / 4783566986 — conflicting winning rounds resolved by mtime (`spec-harvester.service.ts`)

**(a) Finding real.** Yes. With `code-logic-review-2.md` (pass) and
`code-logic-review-r2.md` (fail) tied at rank 2 in one chain, `taskVerdict` returns no
terminal verdict, but the old code graded the newer file via `latestReviews`. The
review-round parser (`spec-extractor.ts:254-265`) confirms both suffixes map to chain
`code-logic-review`, rank 2.

**(b) Fix resolves it.** Any verdict disagreement among the selected winning rounds —
with no batch, lane, or cli evidence — now logs and skips grading
(`spec-harvester.service.ts:442-445`); an unambiguous winner still grades through
`latestReviews(selected).at(-1)` (:449). The guard keeps its `!cli && !batch &&
!laneVerdict` scope, so batch/lane precedence is unchanged (the pre-existing
`lets batch and lane verdicts outrank conflicting reviews` test still passes).

**(c) Regression.** *Grade pruning*: on conflict the attribution contributes no grade,
`removeAbsent` still runs with the remaining keep list, and the stale grade is pruned —
the spec asserts `removeAbsent(taskId, root, [])` and the `pruned stale grades` log
(removed 2, kept 0). That is the intended cleanup of grades the old mtime rule wrote.
The `grades.length === 0` short-circuit still skips the write call. Cli path untouched.
Side effect (intended, conservative): pass+revise(null) winner mixes are now also
ungraded rather than mtime-resolved.

**(d) Spec covers the claim.** `TASK_2026_095` gives the equal-ranked winners different
mtimes with the pass file newer and asserts no new grade write, the warn, and the prune;
`TASK_2026_098` asserts an unambiguous higher-ranked round grades `pass` with an *older*
mtime (`sourceFile: code-logic-review-2.md`). Both halves of the finding are pinned.

## R2-4 / 4783566996 — `already-recorded` skipped worktree enrichment (`task-pr-reconciler.service.ts`)

**(a) Finding real.** Yes. The committed code returned `already-recorded` before
persisting anything, so `getOrCreateCloseOut`'s enrichment branch
(`sqlite-task-end.store.ts:208-219`: stored worktree == mainRoot, incoming worktree
differs, branch non-empty → update `worktree_path`/`branch` and reset refused
`no-task-worktree` worktree/branch steps to `pending`) never received the carrier's real
identity; a synthetic run's steps could stay refused `no-task-worktree` forever.

**(b) Fix resolves it.** `TaskCloseOutService.recordMerge`
(`task-close-out.service.ts:97-117`) is the persistence half of `start()` extracted
verbatim (conflict recording + once-per-task warning + first-record index notify);
`start()` still schema-parses and then delegates (:79-82). The reconciler builds the
request first and, on `hasCloseOut(pr.number)`, calls `recordMerge(request)` before
returning `already-recorded` (`task-pr-reconciler.service.ts:92-95`). Enrichment now
runs for the same-PR carrier; execution does not.

**(c) Regression.** *Duplicate `closeOut.run`*: `recordMerge` never starts steps and the
reconciler does not call `run` on this path; the same-PR run continues only through the
scan's incomplete-resume loop (`task-pr-reconcile-scan.ts:73-89`), unchanged. The
scan's per-PR `hasCloseOut` lookup (:112) is untouched, so a later PR on the same task
still starts a new run (spec asserts PR 8 → `run` called). `start()`/`run()` behavior
is byte-for-byte the extracted logic, including the active-run guard. The reconciler
passes an unparsed request to `recordMerge`, but its input was already validated by
`taskSchema` (:58) and the store re-parses identity (`closeOutIdentitySchema.parse`,
`sqlite-task-end.store.ts:181`), so nothing unvalidated reaches persistence. A
`conflict` result is ignored by the reconciler, which is correct: the run exists, the
conflict is recorded and warned by `recordMerge`, stored identity wins.

**(d) Spec covers the claim.** `records carrier identity without restarting a same-PR
run and closes out a later PR` (`task-pr-reconciler.service.spec.ts:57-73`) asserts
`recordMerge` received the carrier's taskId/prNumber/worktreePath/branch, `run` was not
called for the recorded PR, and a later PR starts a run. The enrichment SQL itself is
unchanged and covered by existing store tests.

## R2-5 / 4783567012 — learning retry reused the captured removal permission (`task-pr-reconciler.service.ts`)

**(a) Finding real.** Yes. `watchLearningWait` stored
`autoRemoveMergedWorktreeAndBranch` from the original request and every timer retry
passed that stale value to `closeOut.run`; disabling the setting during a long learning
wait did not stop a later retry from removing the worktree.

**(b) Fix resolves it.** `LearningRetryRequest` omits the flag (:39-40), and
`retryLearningWait` reads `this.settings.read().taskCloseOut
?.autoRemoveMergedWorktreeAndBranch === true` on every retry (:199-202). The value
flows into the same `requestSchema`/`allowRemoval` path, so opt-out still refuses with
`pending-user-approval` and opt-in cleanup is unchanged. The initial-run path still
uses the carrier's snapshot (out of scope for the finding); the scan-resume path
already re-read `isOptedIn()` per pass (`task-pr-reconcile-scan.ts:65`,
`task-end-hook.activation.ts:125-129`).

**(c) Wiring and staleness (required check).** Wired, and not a stale capture:
- `TASK_END_TOKENS.SETTINGS_READER` is bound to `TaskEndHookSettingsReader` in
  `registerTaskEndHook` (`libs/backend/task-end-hook/src/lib/di/register.ts:88-91`),
  which the Electron composition calls
  (`apps/ptah-electron/src/di/task-end-hook-composition.ts:645`); the reconciler is a
  singleton (`register.ts:113`) resolved by the activation
  (`apps/ptah-electron/src/activation/task-end-hook.activation.ts:98`), so tsyringe
  injects the reader into the new fourth constructor parameter.
- `read()` builds a fresh snapshot on every call
  (`task-end-hook-config.ts:212-214` → `readTaskEndHookSettings` →
  `workspace.getConfiguration` per key). The Electron provider serves
  `taskCloseOut.*` from its live in-memory config map
  (`electron-workspace-provider.ts:94-106`), which `setConfiguration` updates
  synchronously before persisting (:232-236) — an in-app toggle is visible to the very
  next retry. The key is not in `FILE_BASED_SETTINGS_KEYS`, so an out-of-process edit
  of `config.json` is not observed until restart; that is pre-existing platform
  behavior for all non-file-based keys, not introduced by this fix.
- Retry/backoff caps unchanged: `deferLearningPoll` still doubles to
  `MAX_BACKOFF_MS`; the spec's 5-minute then 10-minute advances match POLL_MS → 2x.
- The committed integration spec's `{ read: jest.fn() }` override
  (`task-end-hook-composition.integration.spec.ts:75`) is never invoked (no
  learning-wait timer fires there; `watchLearningWait` does not read settings), so the
  new constructor dependency does not break it. Production `read()` always returns a
  full settings object, so `read().taskCloseOut` cannot throw; `?.` covers partial
  snapshots.

**(d) Spec covers the claim.** `reads the current cleanup opt-in on every learning
retry` (`task-pr-reconciler.service.spec.ts:75-95`) arms the wait with opt-in **on**,
flips the setting **off** before the first retry and asserts `run` received `false`
(proving the captured `true` was not reused), then flips **on** and asserts the second
retry received `true`. Existing timer tests (settings mock returning `{}` → `false`)
still pin the stored-identity retry request.

---

## Observations (non-blocking)

1. `recordMerge` is public and skips `requestSchema.parse` (only `start()` parses).
   Safe today — the reconciler pre-validates via `taskSchema` and the store re-parses
   identity — but future callers should prefer `start()` unless they hold a validated
   request.
2. A close-out run persisted by a build old enough to lack the learning step row would
   read `learning === undefined` and be held as `learning-pending` until any
   `run()`/`recordMerge` re-seeds steps (`sqlite-task-end.store.ts:223-228`).
   Conservative direction; no data loss.
3. Intended behavior change: review conflicts the old code resolved by mtime now stay
   ungraded and their previously written grades are pruned on the next harvest.

## Blocking findings

None.

VERDICT: APPROVE
