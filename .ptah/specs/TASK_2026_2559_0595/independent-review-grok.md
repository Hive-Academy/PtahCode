# Independent code-logic review — TASK_2026_2559_0595 (PR A)

Reviewer: Grok 4.7 (`code-logic-reviewer`)
Scope: commit `38d946ea81` on `feat/lane-run-scoring` (`git diff 38d946ea81^..38d946ea81`, 47 files). `git diff main...HEAD` also contains the unmerged PR #1944 base; those files were not treated as this PR.
Read: `implementation-plan.md` v2, `plan-review.md`, `context.md` (lane claims not trusted), migration/store/schema/recorder/tracker/registry/collector/close-out/Electron wiring, and the matching specs.
Checks run: `0103` spec (`:memory:`), tracker/collector/overlap specs, `lane-completion-outcome.spec.ts`. All of those suites passed. Passing tests are not evidence for the defects below; several specs lock the wrong behaviour in.

## Overall verdict: Needs fixes

No Blocking findings. Six Serious findings make the recorded training facts wrong or systematically unknown on ordinary runs. Push should wait until those are fixed.

## Findings

### Serious — durable changed-file evidence is discarded when line counts are unknown

- `libs/backend/lane-outcomes/src/lib/worktree-change-tracker.ts:42-43,67,109,203-207`
- `libs/backend/lane-outcomes/src/lib/lane-outcome-recorder.service.ts:171-178,238`
- `libs/backend/lane-outcomes/src/lib/first-ci-result.collector.ts:394-403`
- `libs/backend/lane-outcomes/src/lib/first-ci-result.collector.spec.ts:56-60`

The tracker can finish a successful Git capture with `source: 'git'` and a real `paths` array while `linesChanged` is `null`. That happens for a binary file, a file over 256 KiB, a file with more than 4096 lines, or an LCS product over 1e6. `saveChanges` writes that object as-is. `readRunPaths` then requires `linesChanged` to be a non-negative integer, so Zod rejects the file and the reader returns `null` for the whole path list. Close-out therefore treats a known path list as unknown: `unclaimed_share` stays null (`first-ci-result.collector.ts:286-288`) and `rework` becomes null whenever that missing list makes overlap uncertain (`:261,291`). This repository already has source files longer than 4096 lines, so an ordinary implement run that edits one of them loses the durable store Batch D depends on. The collector spec asserts that `linesChanged: null` must make `readRunPaths` return null, which locks the mismatch in.

### Serious — `planned_tokens` stores a context window or observed usage, not a plan

- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts:71-73,85-86`
- `libs/backend/lane-routing/src/lib/route/route-record.registry.ts:179-183`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts:121-124`

The contract column is `planned_tokens`. When a decision snapshot exists, completion copies `chosen.contextTokens`. The registry fills that field from `getDiscoveredContextWindow(...)`, which is the model's context capacity, not a planned token budget. The completion spec expects `plannedTokens: 8192` from `contextTokens: 8192`, so the mix-up is intentional in the tests. If there is no snapshot, the same field falls through to `usage?.contextTokens`, which is last-request usage. Both paths write a positive integer with origin `host` or `agent`, so the learning set will treat capacity or observed usage as a plan. Unknown must stay null; a known different quantity must not be stored under this name.

### Serious — production pin runs never receive `user_verified_pin`

- `libs/shared/src/lib/types/agent-process.types.ts:541-555`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.ts:262-267`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts:79,87-89`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts:144-148`

`completionFacts` reads `route.userVerifiedPin` only when that key is present. `RouteSpawnFacts` and `TrustedSpawnRouteFacts` do not declare the field, and a repository search found no producer that puts it on spawn route facts. For `source === 'pin'`, a missing flag becomes `null`. The spec injects `userVerifiedPin` onto a test double, so it never exercises the real spawn path. Every real user-named pin is stored as unknown, which defeats the column.

### Serious — `base_commit` is stored as unknown when merge-base equals HEAD

- `libs/backend/lane-outcomes/src/lib/worktree-change-tracker.ts:131-141`
- `libs/backend/lane-outcomes/src/lib/worktree-change-tracker.spec.ts:28-39`
- `libs/backend/lane-outcomes/src/lib/lane-outcome-recorder.service.ts:223-224,242`

`baseCommit` runs `git merge-base --all <headSha> <origin default>` and returns the SHA only when it differs from `headSha`. If the run starts on the default-branch tip, or before the task has its own commit, merge-base succeeds and equals HEAD, and the function returns `null`. The recorder then writes `base_commit = null`, which the contract reads as unknown. The two columns are allowed to hold the same SHA; they are different facts. The tracker spec asserts `null` in exactly that equal case. The earlier `baseCommit: headSha` duplication is gone, and the replacement loses a known base.

### Serious — first CI collection fails closed for pull requests with more than 250 commits

- `libs/backend/lane-outcomes/src/lib/first-ci-result.collector.ts:190-206,234-245`

`collectPrFacts` pages `pulls/{n}/commits` and requires the returned row count to equal `metadata.commits`. GitHub's pull-request commits API returns at most 250 commits. A merged PR with 251 or more commits throws `Incomplete pull request history`, the catch returns `emptyCi`, and every `first_ci_*` field stays null. The files API is separately capped at 3000 (`:225-226`); the commits path has no matching escape. Close-out will retry, and the same PR will fail the same way, so first CI is never recorded. The collector specs only stub `commits: 1`.

### Serious — `skills_delivered` is never written (F3)

- `libs/backend/persistence-sqlite/src/lib/migrations/0103_lane_outcome_run_facts.ts:13-14`
- `libs/backend/lane-outcomes/src/lib/lane-outcome.schema.ts:182-183,204`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts:137-206`
- `libs/backend/lane-outcomes/src/lib/lane-outcome-recorder.service.ts:329-341`

The task and plan require `skills_delivered` with `null` = unknown and `[]` = host-confirmed none. Schema defaults missing values to null, which is correct for old rows. No completion or recorder path sets `skillsDelivered` or `skillDelivery`. New CLI rows therefore always store unknown, including runs that delivered skills inline. F3 is unimplemented.

### Moderate — GitHub or drain failure leaves PR facts null and close-out still reports success

- `libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts:222-229,251-254`
- `libs/backend/lane-outcomes/src/lib/first-ci-result.collector.ts:48-50,508-510`

`collectOutcomes` returns without writing when SQLite, storage, or the backfill token is missing. `backfillPrFacts` returns without writing when `drain()` is false. `gh api` non-zero, timeout, or bad JSON rejects; `backfillOutcomes` catches that, logs `PR outcome enrichment unavailable`, and close-out continues. A later `recordMerge` can retry, which is the right shape, but a persistent `gh` auth or network failure leaves `pr_key` and CI unset with only a warning. This is missing handling of a probable failure, not a write-once overwrite.

### Moderate — review runs record `overlapped = false` without joining the registry

- `libs/backend/lane-outcomes/src/lib/active-worktree-registry.ts:24-28`
- `libs/backend/lane-outcomes/src/lib/lane-outcome-recorder.service.ts:220,242`
- `libs/backend/lane-outcomes/src/lib/active-worktree-registry.spec.ts:17-24`

Review phases return a registration whose `overlapped` flag stays `false` and is never inserted. Finish still writes that boolean. A review that ran beside an implement lane is stored as isolated. The plan asked for null when coverage is unknown and false only for observed isolation.

### Moderate — `scopedRuns` refuses every row when the task worktree is the main checkout

- `libs/backend/lane-outcomes/src/lib/first-ci-result.collector.ts:325-328,508`

If `worktreePath` equals `mainRoot`, the run set is empty and backfill returns before writing. Tasks that close out on the primary checkout never get `pr_key` or CI facts. The SQL prefilter also uses `instr(...) = 1`, so `/work/task` matches `/work/task-2` before the later path check; a same-task sibling under the main root can then empty the whole set (`:360-367`).

### Moderate — any Git stderr makes the whole snapshot unknown

- `libs/backend/lane-outcomes/src/lib/worktree-change-tracker.ts:11-16,187-189`

`git()` throws when stderr is non-empty, even if the command succeeded. Rename-limit and similar warnings would null the capture. On this worktree, `rev-parse`, the pinned `diff`, `ls-files`, and `merge-base` wrote empty stderr, so this is a probable large-diff failure rather than a current hard break.

### Moderate — in-memory start state and shutdown fallback drop run facts

- `libs/backend/lane-outcomes/src/lib/lane-outcome-recorder.service.ts:190,235-241,323-326`
- `libs/backend/lane-outcomes/src/lib/lane-outcome-recorder.service.ts:259-268`

Start snapshots live only in `starts`. An app restart during a run loses the Git baseline, so the durable JSON store never gets that run's paths. `saveChanges` failures are swallowed after a warning, and the completion is still enqueued. Shutdown drain waits 1 s, then enqueues without the finish facts. Those paths store null rather than a fake list, but a completed run can lose host version, SHAs, overlap, and the close-out file list.

### Minor — workflow filter is the literal name `CI`

- `libs/backend/lane-outcomes/src/lib/first-ci-result.collector.ts:137`

Only a workflow named `CI` with event `pull_request` counts. That matches this repository. A consumer repo with another required workflow name records no first CI result.

### Minor — `merge-base --all` with more than one base becomes unknown

- `libs/backend/lane-outcomes/src/lib/worktree-change-tracker.ts:140-141`

`--all` can print several SHAs. `sha.test(base)` then fails and `base_commit` is null. Rare, and consistent with refusing to guess, but the value was knowable.

## No Blocking findings

Migration 0103 does not drop or rewrite existing rows. CI write-once does not replace a stored `first_ci_result`. The Electron composition root does call the shared starter.

## Checked and not found defective

### Migration 0103

`0103_lane_outcome_run_facts.ts:1-25` is 23 `ALTER TABLE ... ADD COLUMN` statements, all nullable, no defaults, no `NOT NULL`. Registered once at `migrations/index.ts:664-667` as version 103 after 0102. The spec opens `DatabaseSync(':memory:')` only (`0103_lane_outcome_run_facts.spec.ts:7`), applies migrations through 102, inserts a pre-0103 row, and asserts old values plus nulls on the new columns. There is no down SQL; that matches earlier additive lane-outcome migrations. The focused spec passed.

### Null versus `[]` / `0`

Completion maps empty capabilities to null and non-positive planned tokens to null (`lane-completion-outcome.ts:83-86`). Tracker unknown uses nulls, not `[]` (`worktree-change-tracker.ts:95-97`). A successful empty diff writes `paths: []` and `filesChanged: 0`, which is host-confirmed none. `readRunPaths` treats a missing or invalid file as null, never `[]` (`first-ci-result.collector.ts:404-406`). The planned-tokens and skills gaps above are the places this rule still fails.

### Overlap keying

`ActiveWorktreeRegistry.register` keys by resolved worktree path and the caller id (`active-worktree-registry.ts:13-31`). The recorder passes `JSON.stringify([agentId, turnSeq ?? 1])` (`lane-outcome-recorder.service.ts:199,220`). Registration is synchronous before Git work. The second registrant marks both sides overlapped. Same-key re-entry returns the existing handle. Review exclusion is the Moderate issue above. The registry is process-local.

### Git tracker happy path

Start and end snapshots pin the same `headSha` (`lane-outcome-recorder.service.ts:223-231`). Capture uses NUL-delimited `diff --raw --numstat -z --find-renames` plus untracked `ls-files -z`. Failed or partial capture returns null (`worktree-change-tracker.ts:165,182,187-189`). Reverted content drops out of the diff (`:200`). This is Git-based, not journal-based.

### First CI write-once and API shape

`collectFirstCiResult` lists `actions/runs` with `event=pull_request` and the branch, keeps workflow `CI`, picks the earliest original start, reads `attempts/1`, and sets `first_ci_contradicted_at` only from a later attempt of that same run (`first-ci-result.collector.ts:119-181`). `writePrFacts` copies an already stored CI tuple onto late siblings and freezes only `WHERE first_ci_result IS NULL` (`:440-494`). The generic SQLite update omits `first_ci_*` (`sqlite-lane-outcome.store.ts:113-117`). A stored fail is not replaced by a later pass (`first-ci-result.collector.spec.ts:300-307`).

### Electron wiring

`apps/ptah-electron/src/di/container.ts:50` calls `startAndRegisterLaneOutcomes` after phases 0–4, independent of `cli-engine` `startCliLaneOutcomes` (`lane-outcomes-wiring.ts:23-28`). Phase 2 already registers lane-outcome services (`phase-2-libraries.ts:482`). Run-start listeners are attached in shared `start.ts:133-155` through `afterResolution(Symbol.for('AgentProcessManager'))`, which is `TOKENS.AGENT_PROCESS_MANAGER` (`vscode-core/src/di/tokens.ts:88`). `beginSpawn` emits `agent:lane-run-started` with `turnSeq: 1` (`agent-process-manager.service.ts:841-844`). Continuation emits `agent:spawned` after bumping `turnSeq` (`:3714,3738`). Electron `captureShutdownHandles` resolves the manager after setup (`wire-runtime.ts:649,762-764`), which fires the Once hook. `registerLaneOutcomeServices` binds `Symbol.for('PtahLanePrBackfill')` (`lane-outcomes/src/lib/di/register.ts:37`), and close-out injects that token (`task-close-out.service.ts:131-132`).

### Decision snapshot and route identity

`RouteRecordRegistry.store` copies a sanitized nested trace (`route-record.registry.ts:157-196,252`). `rankForSpawn` stores `decisionSnapshot: null` (`route-decide.service.ts:610`). An override keeps the original snapshot (`spawn-route-resolver.ts:727`). Completion writes `routeId` / `phaseId` from route facts for ordinary routed runs (`lane-completion-outcome.ts:165-166`). `applyOutcomeEffect` now keys pin preservation off `routingSource === 'pin'` (`lane-outcome.store.ts:104`). The write pipeline validates `LaneOutcomeRecordSchema` (`outcome-write-pipeline.ts:630`, `outcome-write-op.schema.ts:15`).

## Five logic questions

1. **Silent failure.** Close-out logs a warning and still succeeds when GitHub or drain fails (`task-close-out.service.ts:251-254`). `readRunPaths` turns a successful Git capture with unknown line counts into missing paths (`first-ci-result.collector.ts:394-403`). `planned_tokens` stores a context window as if it were a plan (`lane-completion-outcome.ts:71-73`).
2. **Unexpected user action.** A pin the user verified still records `user_verified_pin = null`. A lane that edits a >4096-line file finishes normally, then close-out cannot compute `unclaimed_share`. A PR with more than 250 commits never gets a first CI result.
3. **Wrong answer from input.** `baseCommit` returns null when merge-base equals HEAD (`worktree-change-tracker.ts:141`). Review overlap is stored as false (`active-worktree-registry.ts:24`). `usage.contextTokens` can become `planned_tokens`.
4. **Dependency failure.** Git command failure nulls the snapshot. `gh` failure skips the write and relies on a later scan. Drain failure skips backfill. `saveChanges` failure keeps the outcome row and drops the durable path list.
5. **Missing from the requirements as implemented.** F3 `skills_delivered` has columns and no writer. Production spawn facts never carry `userVerifiedPin`. The durable store contract between Batch C and Batch D disagrees on nullable `linesChanged`.

## Residual uncertainty

I did not run a live `gh api` call, a packaged Electron boot, or a close-out against a real merged PR. I did not re-run lint/typecheck for every changed project. Diagnostics on the collector and tracker files reported 0 errors. GitHub's 250-commit cap is the documented API limit that the exact-count pager collides with; I did not reproduce it against the live API in this review.
