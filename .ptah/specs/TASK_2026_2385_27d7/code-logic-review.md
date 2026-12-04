Verdict: REVISE

# Code Logic Review — `TASK_2026_2385_27d7` (PR 1a, skills-harvest learning loop)

Scope: `git diff f2646fff29~13..f2646fff29 -- . ':!.ptah'` (14 batches, 40 files). Read in full:
`task-close-out.service.ts`, `task-pr-reconciler.service.ts`, `task-pr-reconcile-scan.ts`,
`sqlite-task-end.store.ts`, `task-end-store.interface.ts`, `task-end-hook.activation.ts`,
`task-end-transition-detector.ts` (diff), `spec-extractor.ts`, `spec-harvester.service.ts`,
`skill-task-grade.store.ts`, `skill-invocation-event.store.ts` (diff),
`repository-root-matcher.ts`, `resolve-completion.ts`, `task-completion-ledger.port.ts`,
`task-kind-mapping.ts`, `lane-completion-outcome.ts` (diff), `task-close-out.namespace.ts` (diff),
`0083_task_close_out_learning.ts` + spec, `task-end-hook-composition.ts`, plus the batch reports
and the pre-diff activation for regression comparison. No `code-style-review.md` exists yet; no
style findings are duplicated here.

## Summary

| Metric              | Value                                |
| ------------------- | ------------------------------------ |
| Overall score       | 5/10                                 |
| Assessment          | NEEDS_REVISION                       |
| Blocking issues     | 1                                    |
| Serious issues      | 1                                    |
| Moderate issues     | 2                                    |
| Minor issues        | 2                                    |
| Failure modes found | 4                                    |

Score evidence: the happy path, the 0083 requeue cohort, identity/conflict handling, verdict
parsing, attribution, CLI grades and the migration are all verified correct against the plan with
strong fixtures (band 7-8 behavior for those paths). Two defects contradict explicit contracts on
likely failure paths — one regresses pre-PR retry behavior, one silently deletes the PR's primary
artifact — which holds the score at 5. It is not lower because both defects are localized, neither
corrupts the store, and the fixes are small.

## Five logic questions

### 1. How does this fail silently?

- **A retryable run strands and the scan reports it as complete.** A run whose learning/memory
  step is `failed` with `attempts < 5`, or whose worktree step is `refused/pending-user-approval`,
  is absent from `listIncompleteRuns` (`sqlite-task-end.store.ts:262-268`, state list is
  `('pending','running')` only) and is then skipped as `'close-out-complete'`
  (`task-pr-reconcile-scan.ts:98-101`). Nothing logs, nothing retries; the summary counts it as a
  skip. See Blocking 1.
- **Grades are deleted by a successful-looking harvest.** After an opted-in worktree cleanup, a
  later harvest recomputes `attributionFingerprint` over a shrunken root set
  (`task-end-hook-composition.ts:292-317` omits stored-run worktree paths), regrades, and
  `removeAbsent` deletes the task's existing grade rows (`skill-task-grade.store.ts:340-354` via
  `spec-harvester.service.ts:461-472`); the marker is rewritten, so subsequent runs report
  `already-harvested`. See Serious 1.
- The ledger read converts every adapter throw into a carrier fallback
  (`spec-harvester.service.ts:268-274`) — reported once as `close-out-store-unavailable`, so this
  one is observable and correct.

### 2. What user action produces unexpected behaviour?

- Pressing the Harvest button (or retrying `ptah_task_close_out`) **after** an opted-in worktree
  cleanup deletes the grades the learning step wrote — see Serious 1.
- Enabling `autoRemoveMergedWorktreeAndBranch` after a run already refused cleanup never removes
  the worktree: no automatic resume reaches the refused step — see Blocking 1.
- Reading `ptah_task_close_out_status` for a non-opted-in run shows the worktree step
  `refused/learning-pending` forever, even after learning is `ok` — see Moderate 1.

### 3. What input data produces a wrong answer rather than an error?

- A review file whose `## Status` heading or `Status:` field is followed by a verdict word
  (`PASS`, `Complete`) is parsed as a work verdict (`spec-extractor.ts:105` HEADING and `:173`
  FIELD both admit `status`/`review status`). D5's grammar (implementation-plan.md:508-513) lists
  only `Verdict:`/`VERDICT:`/`Recommendation:`/Assessment-cell/verdict headings — `Status` is an
  unsanctioned extension that can promote a non-verdict status line to a grade. See Moderate 2.
- Two close-out runs for one (repo, task) created in the same millisecond make
  `getCloseOutForTask` (`sqlite-task-end.store.ts:270-276`, `ORDER BY created_at DESC LIMIT 1`,
  no tie-break) return an arbitrary row; the ledger can surface the other PR's number/URL
  (`task-end-hook-composition.ts:314-317`). See Minor 2.

### 4. What happens when a dependency fails, times out, or returns a wrong shape?

- Ledger throw/timeout → `unavailable`, carrier fallback, reason counted — correct
  (`task-end-hook-composition.ts:323-343`, `resolve-completion.ts:34-38`).
- `git worktree list` failure → roots degrade to the verified main root only
  (`task-end-hook-composition.ts:294-309`, pinned by composition spec :144-155) → the next harvest
  wipes worktree-attributed grades — Serious 1's transient leg.
- PR lookup timeout/failure → `unknown/lookupFailed`, watch kept with doubled backoff, one scan
  continuation — correct (`task-pr-reconciler.service.ts:124-144`,
  `task-pr-reconcile-scan.ts:114-123`).
- Harvest throw → learning `failed/dependency-failed`; cleanup proceeds (correct per D3) but the
  failed step is never retried — Blocking 1.
- `stat` of the task folder errors or hits a file → uncharged wait — correct
  (`task-close-out.service.ts:191-204`, spec :92-119).

### 5. What is missing that the requirements never mentioned?

Nothing material — the plan is unusually complete. One redundancy: the in-process
`learningRecheckAfter` map (`task-close-out.service.ts:49,188-201`) is a throttle that in
practice never fires, because its only non-bypass, non-manual caller is the reconciler, whose
backoff (5→60 min) is always ≥ the 5-minute window. It is harmless but is dead weight next to the
reconciler's `learningWaits`; 1b's scheduler should absorb it.

## Failure modes

### FM1 — Retryable close-out run strands permanently

- Trigger: any non-terminal step state other than `pending`/`running` — a transient harvest or
  curation failure (`failed`, attempts < 5), a ledger-outage `task-not-completed`, or a
  `refused/pending-user-approval` worktree step followed by the user enabling the opt-in.
- Symptom: learning/cleanup never completes; no log, no retry; the scan counts the task as
  `close-out-complete`. Only a manual `ptah_task_close_out` / `ptah_task_cleanup_completed`
  revives it.
- Evidence: `sqlite-task-end.store.ts:262-268`; `task-pr-reconcile-scan.ts:58,98-101`;
  `task-close-out.service.ts:297-305` (the retry predicates exist but are never reached).
- Current handling: `listIncompleteRuns` returns only runs with a `pending`/`running` step;
  batches.md §3 A6 specifies `pending/running/failed/refused`. The pre-PR scan resumed these runs
  on every pass (pre-diff activation: skip only when every step is ok/skipped or
  refused-non-`pending-user-approval`-or-not-opted-in), so this is also a regression.
- Recommendation: include `'failed'` and `'refused'` in the store's state list. Extra resumes are
  cheap no-ops: `canStartStep` returns before `startCloseOutStep` for capped failures and
  non-opted-in refusals, so no attempt is charged.

### FM2 — Re-harvest after worktree cleanup wipes the task's grades

- Trigger: learning harvests while the task worktree is git-listed (grades attributed via the
  worktree root; marker stores that attribution digest) → opted-in cleanup removes the worktree →
  any later harvest of the task (Harvest button, manual close-out retry, PR 2's feeds).
- Symptom: the task's grade rows disappear; the scorecard and any router evidence derived from
  them lose the task; the harvest result reports success and the marker is rewritten, so the loss
  is stable and silent. Self-heals only if a worktree reappears at the same path.
- Evidence: `task-end-hook-composition.ts:292-317` (roots = verified main root + `git worktree
  list` only; the merged-run loop never adds `run.worktreePath`);
  `spec-harvester.service.ts:372-387` (digest mismatch defeats `already-harvested`), `:461-472` +
  `skill-task-grade.store.ts:340-354` (unconditional `removeAbsent`). Plan D2
  (implementation-plan.md:224-226) and the batch-14 sketch (batches.md:1915-1921) both include
  stored-run worktree paths; batch-14-report.md decision 2 records the omission as deliberate but
  does not address this consequence.
- Current handling: none — the exclusion is even pinned by a fixture ("a path Git omits earns no
  grade"), but no fixture re-harvests after root-set shrink.
- Recommendation: add stored-run worktree paths for `mergedTaskIds(repoId)` to `roots` (they are
  already repo-scoped), restoring D2. Alternatively/additionally, skip `removeAbsent` when the
  current attribution set is a strict subset caused by a smaller root set than the marker's.

### FM3 — Stale `learning-pending` refusal after learning completes (non-opted-in)

- Trigger: non-opted-in run waits `awaiting-main-update` (worktree refused `learning-pending`),
  then learning completes via a `learningWaits` tick or scan resume.
- Symptom: the worktree step keeps reason `learning-pending` although the accurate reason is now
  `pending-user-approval`; the status surface contradicts itself (learning `ok`, cleanup
  "waiting for learning") indefinitely.
- Evidence: `task-close-out.service.ts:225-230` (gate fires before the opt-in check) and
  `:300-305` (a refused step is retried only when opted in, so the action that would recompute
  the reason never runs). Batch-6-report criterion 6 ("leaves both cleanup steps refused") shows
  the state was seen but the stale reason was not.
- Current handling: self-corrects only on manual `cleanupCompleted` (manual bypasses the gate) or
  after opt-in plus a resume.
- Recommendation: when learning is terminal and the stored worktree refusal is
  `learning-pending`, re-run the worktree action once (or rewrite the reason to
  `pending-user-approval` when `!allowRemoval`) on the resume that completed learning.

### FM4 — Multiple runs per task: one resumes, one strands; "latest" is ambiguous

- Trigger: two merged PRs for the same task (0073 permits several runs per repo/task), both
  incomplete, or created in the same millisecond.
- Symptom: the scan's `new Map(runs.map(r => [r.taskId, r]))`
  (`task-pr-reconcile-scan.ts:58`) keeps only the last run per task; the older incomplete run is
  never resumed and never gets a `learningWaits` entry. `getCloseOutForTask`
  (`sqlite-task-end.store.ts:270-276`) has no `run_id` tie-break for equal `created_at`.
- Evidence: as cited; D8/review-4 item 2 already prescribes `ORDER BY created_at DESC, run_id
  DESC` as a shared helper (1b), but 1a consumers exist today.
- Recommendation: iterate incomplete runs by `runId` (not per-task dedupe) in the scan; add the
  `run_id DESC` tie-break now.

## Blocking issues

### B1 — `listIncompleteRuns` omits `failed`/`refused`: retryable runs lose their only resume driver

- File: `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts:262-268`;
  consumer `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.ts:58,98-101`.
- Scenario: a merged `in_review` task's learning step fails once with `task-not-completed`
  because the ledger was momentarily unavailable (engine restart, 5 s timeout), or a memory step
  fails with `curation-failed`, or a worktree step sits at `refused/pending-user-approval` and
  the user later opts in. The run has no `pending`/`running` step, so the stored-run branch never
  sees it; the carrier branch skips it as `close-out-complete`; the reconciler deleted its watch
  at merge and `learningWaits` only tracks `awaiting-main-update`. Nothing ever resumes it.
- Impact: the loop this PR ships silently stops for exactly the transient-failure classes it was
  built to absorb (the 0083 cohort exists because such failures happened). It violates batches.md
  §3 A6 (`pending/running/failed/refused`), plan C2/D3 "Retry drivers" (an incomplete stored run
  resumes), and regresses the pre-PR scan, which resumed these runs on every pass (verified
  against the pre-diff activation: the old skip required every step ok/skipped or
  refused-non-`pending-user-approval`-or-not-opted-in). `task-not-completed` and
  `harvest-failed` are not in D3's terminal-learning list, so the plan intends them retryable;
  `canStartStep`'s failed-<5 and opted-in-refused predicates (`task-close-out.service.ts:297-305`)
  exist but are unreachable.
- Fix: change the EXISTS predicate to `s.state IN ('pending','running','failed','refused')`.
  Resumes are safe: `canStartStep` gates charges (failed ≥ 5 and non-opted-in refusals return
  before `startCloseOutStep`). Update the store spec (:220-234) and batch-2 A6 wording together.

## Serious issues

### S1 — `repositoryRoots` omits stored-run worktree paths: re-harvest after cleanup deletes grades

- File: `apps/ptah-electron/src/di/task-end-hook-composition.ts:292-317` (root assembly;
  merged-run loop at :314-317 adds only to `merged`); deletion path
  `libs/backend/skill-synthesis/src/lib/spec-harvester.service.ts:372-387,461-472` and
  `libs/backend/skill-synthesis/src/lib/skill-task-grade.store.ts:340-354`.
- Scenario: see FM2. The learning harvest runs before cleanup, so grades exist; the first
  harvest after the worktree leaves `git worktree list` (cleanup, or a transient listing
  failure) computes a different `attributionFingerprint`, defeats the marker's
  `already-harvested` guard, writes fewer grades, and `removeAbsent` deletes the rest.
- Impact: silent, stable loss of the PR's headline artifact (`skill_task_grades`) for the
  opted-in cleanup flow the plan promotes; pre-PR this could not happen because worktree-rooted
  rows were never attributed at all. The deviation from plan D2 / the batch-14 sketch is
  documented (batch-14-report.md decision 2, trust rationale), but the grade-persistence
  consequence is unanalyzed and untested.
- Fix: in the merged-run loop, `roots.set(rootKey(run.worktreePath), run.worktreePath)` for each
  stored run (repo-scoped by construction), restoring D2's three-source root set; add a
  composition/harvester fixture that harvests, removes the worktree from the listing, re-harvests,
  and asserts the grades survive. If the trust narrowing is kept instead, the harvester must not
  `removeAbsent`/regrade when the root set shrank relative to the marker's fingerprint.

## Moderate and minor issues

- **M1 (Moderate): stale `learning-pending` reason on the worktree step for non-opted-in runs
  after learning completes.** `task-close-out.service.ts:225-230,300-305`. The persisted reason
  misinforms the §8.2 status surface until a manual retry; no functional gate consumes the
  difference (both reasons sit in the opted-in retry set). Fix per FM3.
- **M2 (Moderate): verdict grammar admits `Status:`/`## Status` beyond D5's sanctioned forms.**
  `spec-extractor.ts:105,173`. A `Status: PASS` line in a test report becomes an `approve` work
  verdict; D5 (implementation-plan.md:508-513) does not list it. Either drop `status` from FIELD
  and HEADING or record the extension in the plan and add a corpus fixture pinning it.
- **N1 (Minor): reason vocabulary deviation.** `spec-harvester.service.ts:463` counts
  `grade-key-collision`; the plan's vocabulary (implementation-plan.md:1656, D5) names it
  `cross-repo-key-collision`. PR 2/3 consumers and docs keyed to the plan name will not match.
- **N2 (Minor): `getCloseOutForTask` lacks the `run_id DESC` tie-break** and the scan resumes one
  run per task. `sqlite-task-end.store.ts:270-276`; `task-pr-reconcile-scan.ts:58`. See FM4.
  Low impact in 1a (existence checks; same-ms double merges are rare) but the helper is
  prescribed and the scan collapse strands the older run.

Observation (not a finding): the per-attribution non-CLI grade still resolves conflicting matched
reviews by file mtime (`latestReviews`, `spec-harvester.service.ts:152-156,435,449`) — pre-existing
code; the diff only guards it with `cli ? [] :`. The new chain-ranked `taskVerdict` governs event
reconciliation and CLI grades, so a task verdict and a subagent grade can now disagree on
chronology. Pre-existing; flag for PR 2 awareness.

## Data flow

1. PR merges → scan (`task-pr-reconcile-scan.ts:46`) or poll (`task-pr-reconciler.service.ts:51`)
   builds canonical identity (`resolveMainRoot` + `normalizeWorkspaceRoot`) — OK.
2. `getOrCreateCloseOut` (`sqlite-task-end.store.ts:180-235`): normalized compare, conflict
   returned not thrown, stored identity executes — OK.
3. Memory step (unchanged curation) — OK, but its `failed` state strands per B1.
4. Learning: stat stored `<mainRoot>/.ptah/specs/<taskId>` → absent/error → uncharged
   `deferCloseOutStep` + `learningWaits` registration — OK (attempts verified 0 across ticks).
5. Folder present → `harvestTask` → ledger `readMerged` (5 s race) → `resolveCompletion`
   precedence — OK.
6. Grades: matcher-filtered attributions → strict CLI/lane/batch verdicts → batch `writeGrades`
   with cross-repo refusal → `removeAbsent` — **gap at step 6**: root-set shrink between harvests
   turns `removeAbsent` into a deletion path (S1).
7. Marker rewrite — OK, but it also seals S1's loss.
8. Cleanup gate `learning-pending` on both paths; opted-in retry inline — OK; **gap**: non-opted-in
   reason goes stale (M1); refused steps strand (B1).
9. `learningWaits` tick resumes stored identity with no PR lookup, backoff 5→60 min, dispose
   clears both maps — OK. No double scheduling: the service-side map only throttles; the
   reconciler owns the single timer; restart recovery runs through the startup scan →
   `resumeStored` → `watchLearningWait`.

## Requirements fulfilment

| Requirement | Status | Gap |
| ----------- | ------ | --- |
| §1.1-§1.3 canonical identity, stored-first | COMPLETE | — |
| §1.4 per-task scan isolation | COMPLETE | 20-pair cap + overflow verified in spec |
| §1.6/§1.8 conflict handling, warn-once | COMPLETE | — |
| §2.2 wait never consumes attempts | COMPLETE | store + service + reconciler fixtures agree |
| §2.4 exact 0083 requeue | COMPLETE | predicate self-excludes on replay |
| §2.5 dependency failure → cleanup continues | COMPLETE | — |
| C2/D3 retry drivers (failed < 5, opted-in refused) | PARTIAL | B1 |
| §3.1-§3.5 done-from-store precedence | COMPLETE | — |
| §3.6-§3.9 chain-ranked chronology, no mtime | COMPLETE | sanctioned label refinements only |
| §3.10/§3.11 repository-root attribution | PARTIAL | S1 (root set incomplete) |
| §4.1-§4.5 verdict grammar and roles | COMPLETE | M2 (unsanctioned `Status` form) |
| §4.7 replay idempotency | PARTIAL | S1 (grades not stable across root-set change) |
| §5.1-§5.3 CLI lanes | COMPLETE | — |
| §8.5 result/reason surfaces | COMPLETE | N1 (one reason name off-vocabulary) |

Implicit requirements not addressed: none beyond the findings.

## Edge cases

| Case | Handled | How | Concern |
| ---- | ------- | --- | ------- |
| Drive case / separators / trailing slash | YES | `normalizeWorkspaceRoot` both sides; matcher `resolve`+`realpath`+win32 fold | — |
| Prefix collision `/a/wt` vs `/a/wt2` | YES | sep-boundary prefix test (`repository-root-matcher.ts:29-31`) | — |
| Nested foreign repo under a known root | YES | ancestor `.git` walk (`repository-root-matcher.ts:33-35`) | — |
| Same task id in two repos | YES | repo-scoped store queries and ledger | — |
| Conflict persists + stored run executes | YES | conflict result, warn-once, namespace mapping | — |
| Synthetic identity enrichment | YES | one-time, clears conflict, resets only `no-task-worktree` refusals | — |
| Missing folder / stat error waits uncharged | YES | `deferCloseOutStep`, attempts untouched | — |
| Learning `running`/`ok` never deferred | YES | guard at `task-close-out.service.ts:195-196` | — |
| Cleanup gated on both automatic and manual paths | YES | `cleanupSteps` gate before opt-in check | M1 stale reason |
| Folder appears after merge → tick resumes, no PR lookup | YES | `learningWaits`, `prStatus` count frozen in spec | — |
| One throwing task does not stop the scan | YES | per-row catch, failure classes, overflow | — |
| Empty vs unavailable vs not-bound ledger | YES | `storeAvailable` + `close-out-store-unavailable` | — |
| Merged record wins over every carrier status | YES | `resolve-completion.ts:22-28` incl. cancelled note | — |
| Equal-latest approve + revise → no grade | YES | `workOutcome` conflicting-verdicts | — |
| CLI role without registry row graded; `general-purpose` not | YES | `taskKindForRole` admission | — |
| 0083 second run changes nothing | YES | predicate self-exclusion (spec replays UPDATE only) | — |
| `deferCloseOutStep` on `running`/`ok` throws | YES | guarded UPDATE, `changes !== 1` | — |
| Failed/refused run resumed automatically | **NO** | — | **B1** |
| Grades survive worktree cleanup + re-harvest | **NO** | — | **S1** |
| Two incomplete runs for one task both resume | **NO** | Map collapses per taskId | N2 |

## Focus points verified correct

1. **B6 wait mechanics**: uncharged wait via `deferCloseOutStep` (attempts untouched, `waits+1`,
   guarded state list, throws on `running`/`ok`); the stat uses the *stored* `mainRoot`/`taskId`
   with `node:path.join`; stat error/file ⇒ wait; `learning running`/`ok` never deferred; the
   `learning-pending` gate covers automatic and manual cleanup; `learning-pending` joined the
   opted-in retry set; `requestSchema` carries the `TASK_` regex. The `learningRecheckAfter` map
   is a throttle, not a scheduler — no double scheduling with the reconciler's single
   min-due timer; restart recovery works through the startup scan re-registering
   `learningWaits`; waiting consumes no attempts (asserted across fake-timer ticks).
2. **B2/B3 identity conflict**: normalized comparison, returned (not thrown) conflict,
   persisted `identity_conflict` JSON, stored run remains the executing identity, one-time
   synthetic enrichment, warn-once per (repo, task), namespace maps `refused/identity-conflict`
   with field names only (no value echo), status passes `identityConflict` + step `detail`,
   storage errors still throw → `retryable-failure`.
3. **B10 null verdict**: `verdict: null` ⇔ revise inside `SpecReviewVerdict`; every consumer
   handles it — `workOutcome` (revise/conflict chains → no grade), `taskVerdict` (null → no
   event reconciliation), `writeGrades` (`if (!verdict) continue` on every branch), grade rows
   stay `pass|fail`. Chronology is chain-ranked with no mtime (`-final` > un-numbered fix >
   numbered > unsuffixed; `judge-round-*` never decides when a final review exists; document
   reviews excluded).
4. **B9/B14 roots**: matcher canonicalizes both sides (resolve + realpath, win32 case-fold,
   sep-boundary prefix, longest-root wins, nested-`.git` exclusion, matched root's own `.git`
   valid). B14 supplies only the detector-verified main root plus git-listed (non-bare,
   non-prunable, absolute) worktrees — the trust posture the focus point asks for; S1 is the
   documented cost of that choice, not a matcher defect.
5. **B12/B11/B13/B1**: done-from-store precedence exactly per D2 (merged wins over every carrier
   status, cancelled adds the note, empty/unavailable/not-bound distinguished); per-spec
   isolation; CLI grades with `executor_kind` and strict runId/unique-session match; phase =
   agent-info `??` `phaseKindForTaskKind` on both record paths; migration 0083 is the exact
   cohort with old-value provenance and a self-excluding replay.

## Checks run

- `npx jest --config libs/backend/task-end-hook/jest.config.ts --runInBand --coverage=false
  --runTestsByPath` (close-out service, reconciler, scan, store specs): 67 passed.
- `npx jest --config libs/backend/skill-synthesis/jest.config.ts ...` (harvester, extractor,
  grade store, matcher, resolve-completion, event store): 180 passed, 1 skipped.
- `npx jest --config apps/ptah-electron/jest.config.ts ...` (composition, composition
  integration, activation): 45 passed.
- Detector spec: 9 failures reproduced, all in describe blocks untouched by this diff
  (post-write boundary, dedup, startup, notifications); the diff is additive
  (`resolveMainRoot`) and its new cases pass. Batch-4 report and HANDOFF item 3 document these
  as clean-main baseline failures, not regressions.

Residual uncertainty: I did not re-run `container.smoke.spec.ts` (batch-14 report covers it);
S1's wipe is established by code tracing, not by a reproduced failing test — the proving fixture
is: harvest with a git-listed worktree, drop the worktree from the listing, re-harvest, assert
grade rows survive. B1's regression is proven against the pre-diff activation source, not by a
runtime A/B.

## Verdict

- Recommendation: REVISE
- Confidence: HIGH
- Top risk: B1 silently stalls the learning loop for any task whose close-out hits a transient
  failure — the exact failure classes this PR exists to absorb — while the scan reports the task
  as complete.
- What a robust implementation would add: the one-line state-list fix plus a scan fixture that
  resumes a `failed`/`refused` run (B1); stored-run worktree paths in the ledger roots plus a
  harvest-cleanup-reharvest fixture (S1); a reason refresh for the non-opted-in worktree refusal
  (M1); the `run_id DESC` tie-break and per-`runId` resume iteration (N2).
