# Code-logic review — round 3 (CodeRabbit fix round, PR #1626)

Reviewer: independent review lane. Scope: the uncommitted working-tree diff on top of base `38e3e4c6bd` (22 files, +317/−102), reviewed against `coderabbit-findings.md` (CR-1…CR-14), `coderabbit-fix-report.md`, and `decisions.md` (D1–D10).

Method: full diff read; every changed production file read in current context; writers/readers of every touched store traced (`lane_outcome_records`, `session_task_links`, `skill_invocation_events`, `task_close_out_runs`); focused Jest runs only (no nx/build/e2e).

## Per-CR assessment

### CR-1 (Linux case preservation) — VALID-FIXED, verified
`lane-completion-outcome.ts:83-85` now stores `info.workingDirectory` verbatim off-win32 and only applies the shared (always-lowercasing) `normalizeWorkspaceRoot` on win32. Verified the full chain: `LaneOutcomeRecorder.recordLaneCompletion` (`lane-outcome-recorder.service.ts:202`) stores the value with only a trim; the only production caller of `recordLaneCompletion` is this writer; the subagent path (`subagent-hook-handler.ts:565`) already passes the raw path. The read side is consistent: composition `rootKey` keeps case off-win32 (`task-end-hook-composition.ts:292-293`), and `RepositoryRootMatcher.comparisonKey` lowercases only on win32 (`repository-root-matcher.ts:48-50`). Distinct case-sensitive Linux directories stay distinct. New spec simulates `platform=linux` on a Windows host and asserts the mixed-case directory is stored. Correct, minimal, no regression found.

### CR-2 (failed worktree listing → unavailable ledger) — VALID-FIXED, verified
`task-end-hook-composition.ts:296-301`: a thrown `git.run` is caught by the outer `catch` in `read()` (line 335-337) and a non-zero exit returns `{ kind: 'unavailable', reason: 'error' }` directly; the 5 s race in `readMerged` still bounds hangs. The old "ok with incomplete roots" path is gone, and the replacement spec pins both the rejected-promise and the exit-1 case. This composes correctly with the CR-12 pause (harvester treats `unavailable` as "do not write/prune").

### CR-3 (historical worktree identity check) — VALID-FIXED, verified
`task-end-hook-composition.ts:316-328`: a stored worktree path that is absolute, not already listed, and present on disk (`lstat`, ENOENT-only tolerated) must now resolve through `RepositoryIdentityResolver` to `kind: 'git'` with `repoId` equal to the detector's repo id, else it is skipped; a failed probe fails the whole read closed (consistent with CR-2's "incomplete roots = unavailable"). Identity equality is sound by construction: the detector's `resolveRepoId` (`task-end-transition-detector.ts:242-245`) and this check use the same resolver algorithm (`realpath(resolve(root, git rev-parse --git-common-dir))`, `repository-identity.ts:132-190`). Missing historical paths are still added for old telemetry, as the finding requires. Tests cover the reused-by-another-repo exclusion (real tmp dir + `commonDir` probe assertion) and the removed-path retention fixture.

### CR-4 (repository-scoped session check for taskless events) — VALID-FIXED, verified
`skill-task-grade.store.ts:278-283`: the exact-root SQL `NOT EXISTS` is replaced by a plain "session linked to this task" EXISTS, and the code filter now requires taskless rows to have a session in `sessionsLinkedOnlyTo(taskId, inRepository)` (lines 319-327) — the same set the phase-lane path uses (line 311). The set is repository-scoped via the case/platform-aware matcher (normalized identity, not raw spelling), and a session linked to another non-null task anywhere in the repository is excluded. Exact-task rows (`row.task_id !== null`) bypass the session check, as required. The updated spec pins both directions: the taskless event behind a conflicting link is dropped; the exact-task event on the same session is kept.

### CR-5 (fence closing) — VALID-FIXED, verified
`spec-extractor.ts:160-166`: a fence now closes only when the marker uses the opening character run (`marker.startsWith(fence)` on the greedy run, so a longer closing run still closes and a shorter one does not), and `raw.trim() === marker` (whitespace-only remainder). An info-string line such as ` ```text ` inside a fence no longer closes it; the new spec pins that a following `Verdict: APPROVED` stays inside the fence and the real `REJECT` wins. Tilde/backtick mismatch and indent handling are unchanged.

### CR-6 (dot-suffixed re-reviews) — INVALID rationale CONFIRMED
Verified against `reviewRound` (`spec-extractor.ts:249-260`): the suffix grammar `(?:-re-?review)?(?:-(?:round-?|delta|r|v)?(\d+)|\.[br](\d+)[a-z]?)` consumes `-rereview.r2` and `-rereview-2` whole, leaving base `code`, and the chain rule appends `-review` when the base has none — both forms resolve to chain `code-review`, rank 2, grouping with `code-review.md` (rank 0). The added spec pins both filenames through `taskVerdict` (later round wins regardless of mtime). The rejection of this finding is correct, and pinning the behavior with a test is the right outcome.

### CR-7 (final work reviews ahead of judge rounds under the cap) — VALID-FIXED, verified
`spec-extractor.ts:445-448`: the pre-slice sort now orders non-`judge-round-` files first, then lexical, so `review.md` survives `MAX_ARTIFACTS = 64` even with 64 judge rounds present. The spec (64 passing judge JSONs + one rejecting `review.md` → 64 reviews, outcome `failed`) proves the cap no longer discards the final work review before `workOutcome` can prefer it.

### CR-8 (cancelled task that merges later) — DEFER, justified
The deferral reasoning is accurate: `reconcileTaskEvents` selects and updates only `reconciled_at IS NULL` rows (`skill-invocation-event.store.ts:191-194`), so a fallback verdict reconciled from the cancelled carrier cannot be corrected by a later harvest without verdict provenance and replay semantics. D8/D9 explicitly moved run-bound harvest checkpoints to PR 1b, and the coordinator reply names the exact mechanism PR 1b must provide (distinguishing a provisional carrier decision from a merge-backed one). The residual risk (a cancelled-then-merged task keeps failed events until PR 1b) is a scope decision the user already made, not an oversight. Justified.

### CR-9 (round order for non-CLI grades) — VALID-FIXED, verified
`winningReviewChains` (`spec-extractor.ts:264-278`) is now the single round selector behind both `workOutcome`/`taskVerdict` and the harvester's grade evidence (`spec-harvester.service.ts:440`). A touched round-1 pass can no longer override a round-2 fail: rank decides within a chain; mtime (`latestReviews`) only orders the surviving per-chain winners across distinct chains for non-CLI evidence, which matches the finding's scope. The harvester spec (round 1 APPROVED with newer mtime, round 2 REJECTED older → grade `fail`) pins it.

### CR-10 (winning CLI review as evidence) — VALID-FIXED, verified
`spec-harvester.service.ts:452-455,463`: `cliSources` is now filtered from `selected` (the winning rounds) instead of all matching reviews, so two passing rounds yield the round-2 winner as `sourceFile`/`findingsRef`; when the winning round is genuinely ambiguous (`cliSources.length !== 1`) the grade is written without review provenance rather than with a misleading one. The parametrized spec asserts `code-logic-review-round-2.md` as source and findings ref for both `cli` and `subagent` executors.

### CR-11 (refused writes stay retryable) — VALID-FIXED, verified
`spec-harvester.service.ts:398-399,467-472`: a store refusal (`cross-repo-key-collision`) now returns `'refused'` before `removeAbsent` and before the marker write, and records no `gradeFailures` entry, so the refusal is not attempt-capped and the unchanged-fingerprint retry succeeds once ownership facts change. The new spec (first write refused → `harvest-failed`, no marker file; identical fingerprint → second attempt `harvested`) pins exactly the finding's scenario; the two pre-existing collision specs were updated to the new contract (`harvested: 0`, `removeAbsent` not called). Refusal still skips pruning for that round, which is the conservative direction.

### CR-12 (no prune/write on a degraded ledger read) — VALID-FIXED, verified
`spec-harvester.service.ts:374-376`: with grades bound and `ledgerState === 'unavailable'`, the per-spec body returns after `reconcileTaskEvents` but before the marker read, fingerprint, `writeGrades`, and `removeAbsent` — writes, pruning, and marker updates all pause; reconciliation still proceeds with the facts at hand, and its root-less fallback matcher is scoped to the main checkout only (`skill-invocation-event.store.ts:204`), so the fallback cannot cross repositories. `not-bound` (no ledger in the host) deliberately does not pause, preserving the pre-ledger behavior. The spec (harvest ok → ledger timeout → `harvest-failed`, `removeAbsent` not called, marker bytes unchanged) pins it. Note the pause also covers the `already-harvested` shortcut, so an outage reports completed specs as failed rather than falsely fresh — fail-safe, see non-blocking note 3.

### CR-13 (task-ID validation) — PARTIALLY FIXED → blocking finding B1
The service and reconciler halves are correct: `closeOutTaskIdSchema` (`task-close-out.service.ts:22-26`) accepts every non-hidden single-segment folder name the task scanner admits (`task-scanner.service.ts:113,174` — the finding's premise, verified) while still rejecting `''`, `.`/`..`, `/` and `\` separators, NUL, and `:` on win32 (where NTFS cannot produce such folders anyway); both `requestSchema` and the reconciler's `taskSchema` use it, and the specs pin `TASK_2026_AGENT_BUDGET` acceptance plus traversal rejection. But the finding says to apply the rule "at every intake point that uses this regex", and two intake points added earlier in this same PR still use the old strict regex — see B1.

### CR-14 (dedupe by repo+task+PR) — VALID-FIXED, verified
All three layers line up:
- Store: `getCloseOutForTask(repoId, taskId, prNumber?)` (`sqlite-task-end.store.ts:270-274`) filters `pr_number` only when a number is passed; the spec pins exact hits for two PRs on one task and a miss for a third. The 2-arg form (still used by the composition ledger and `TaskCloseOutService.start:81`) keeps latest-run semantics.
- Scan (`task-pr-reconcile-scan.ts:73-89,102-114`): the task-wide skips are gone; every incomplete run is still resumed first (the activation spec now proves resume works with zero carriers), and the carrier is reconciled from its newest usable linked branch with `hasCloseOut(prNumber)` closing over the exact (repo, task, PR) triple. `incompleteTaskIds` remains in use for the scanned-count union — no dead code.
- Reconciler (`task-pr-reconciler.service.ts:83`): a verified merged PR with an existing run returns `already-recorded` (counted as `close-out-recorded` by the scan) and starts nothing; a later PR on the same carrier proceeds to close-out. `hasCloseOut` is threaded through `watch`/poll retries, and even if a caller omitted it, `getOrCreateCloseOut`'s (repo, task, PR) identity still prevents duplicate runs. Specs cover resume-both + same-PR dedupe, later-PR reconcile after a completed PR, and the legacy-ID carrier end to end.

## Blocking findings

### B1 — CR-13 incomplete: the manual close-out and cleanup MCP tools still reject task-spec-legal IDs
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/task-close-out.tools.ts:4`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/task-cleanup-completed.tool.ts:7`

Both schemas still use the old `/^TASK_\d{4}_\d{3,4}(?:_[a-zA-Z0-9]+)?$/`. These tools were added in this PR (commits `3f13fb1d1d`, `9ac3dde1a8`) and are the manual intake points the finding's first paragraph describes: for a task such as `TASK_2026_AGENT_BUDGET` (accepted by the task-spec folder scan and index, verified at `task-scanner.service.ts:113,174`), `ptah_task_close_out` now returns `{status:'refused'}` from `callTaskCloseOut`'s `safeParse` before ever reaching `api.tasks.closeOut` → `buildTaskCloseOutNamespace.closeOut` → `service.start` — so the service-level fix never gets a chance, and manual close-out plus cleanup retry still do not run for exactly the IDs the finding names. The finding's instruction was to apply the chosen rule "at every intake point that uses this regex"; the fix report's "both now share path-segment validation" covers only the two task-end-hook files.

Suggested fix: apply the same single-path-segment rule in both tool schemas. `vscode-lm-tools` deliberately never imports `@ptah-extension/task-end-hook` (`ptah-api-builder.service.ts:285`), so either replicate the `closeOutTaskIdSchema` refinement locally in the two tool files or move the schema to a shared lib both packages already import (e.g. `@ptah-extension/shared`). Add a positive `TASK_2026_AGENT_BUDGET` case to `task-close-out.tools.spec.ts` / `task-cleanup-completed.tool.spec.ts` (their existing `'../bad'` refusal assertions already pass under the new rule).

## Non-blocking observations

1. CR-3 test gap (minor): no spec exercises the positive identity-match branch (present historical path whose `commonDir` realpaths to the detector's repoId → included in `repositoryRoots`). The exclusion and ENOENT branches are tested, and the match branch shares the `roots.set` line with the listing path, so risk is low — but one fixture with `resolveRepoId` returning the probed common dir would close it.
2. CR-11 retry noise (minor): a permanently refused grade (sibling worktree never re-enters the root set) now retries on every harvest with a `warn` and lands the task in `failedTaskIds` each run — intended by the finding, but if it proves noisy a throttled/debug log or a distinct reason would help. No attempt cap is correct per the finding.
3. CR-12 outage reporting (minor): during a ledger outage every completed spec exits `grades-failed`, so bulk harvests report all of them in `failedTaskIds`, and each close-out learning step spends one of its 5 attempts per scan pass (`task-close-out.service.ts:312`). Fail-safe and self-healing once the ledger recovers; a distinct exit/reason (e.g. `ledger-unavailable`) would keep outage failures distinguishable from real grade failures. The run-level `close-out-store-unavailable` reason already partially covers this.
4. Pre-existing, same theme as CR-1 (out of scope, worth a follow-up task): the shared `normalizeWorkspaceRoot` (`libs/shared/src/lib/utils/workspace-root-key.ts:44-50`) lowercases on every platform and still keys grade rows (`skill-task-grade.store.ts:211,341`) and the harvester's fallback workspace root (`spec-harvester.service.ts:199,314`), and `sqlite-lane-outcome.store.ts:12` lowercases `workspace_root` in SQL on all platforms. On Linux, case-distinct repositories sharing a task id can still clobber grade rows or cross-match lane-history queries. Not introduced or worsened by this diff; CR-1's finding scoped only the lane writer and matcher.
5. CR-14 ripple (cosmetic): `TaskCloseOutService.start` computes `alreadyRecorded` from the 2-arg `getCloseOutForTask` (`task-close-out.service.ts:80-82`), so a second PR on the same task skips `notifyStatusOverlayChanged`. Harmless — the overlay already reflects the task — noted for completeness.

## Verification performed

Focused Jest runs against the working tree (the only checks run; no nx/build/e2e), all from the worktree root:

- `npx jest --config libs/backend/task-end-hook/jest.config.ts --runInBand --coverage=false --runTestsByPath <4 close-out/store specs>` — 72 passed.
- `npx jest --config libs/backend/skill-synthesis/jest.config.ts --runInBand --coverage=false --runTestsByPath <grade-store/extractor/harvester specs>` — 161 passed, 1 skipped.
- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath lane-completion-outcome.spec.ts` — 22 passed.
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath <composition/integration/activation specs>` — 47 passed.

Totals match the fix report (302 passed, 1 skipped). TypeScript and degradation-audit results from the report were not rerun. Note: the Ptah MCP tool set was not loadable in this lane (`select_tools` rejected every `mcp__ptah__*` name), so native read/search/git tooling was used for all evidence above.

## Verdict

Eleven fixes verified correct with no regressions found; the CR-6 invalidation and the CR-8 deferral are both sound. One finding (CR-13) is only partially fixed: the MCP close-out/cleanup tool schemas added in this PR still enforce the old regex, so the finding's headline symptom — manual close-out and cleanup refusing task-spec-legal IDs — persists. One blocking finding (B1), five non-blocking observations.

VERDICT: REVISE
