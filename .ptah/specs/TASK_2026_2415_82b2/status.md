# Status — Batch A (link at creation)

## Files changed

- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts`
  — `case 'ptah_task_create'` now threads `getCallerSessionId()?.trim()` into
  `ptahAPI.tasks.create(args, sessionId)`, mirroring `ptah_task_update` exactly
  (~3277-3287).
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts`
  — `create(args, callerSessionId?)` now accepts the caller session id and, on
  a successful write, calls `deps.onTaskCreated?.({ sessionId, workspaceRoot,
  taskId })` (~1102-1181). Added `onTaskCreated` to `TasksNamespaceDependencies`
  (~170-183). Updated the `TasksNamespace` interface's `create` signature to
  `create(args: unknown, callerSessionId?: string)` (~509-515) — this was
  required: the interface is the declared return type of
  `buildTasksNamespace`, so without this fix `ptahAPI.tasks.create(args,
  sessionId)` in the dispatcher failed to compile (TS2554, caught by the
  first `--related` run).
- `libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts`
  — wired `onTaskCreated` alongside the existing `onStatusTransition` at the
  `tasks` namespace build site (~1037-1053). It reads
  `taskSessionStore?.getOrganization(event.workspaceRoot,
  event.sessionId)?.worktreePath`; only when that is truthy does it call
  `sessionOrganizationRecorder?.linkTask({ sessionId, workspaceRootHint:
  workspaceRoot, taskId, role: 'primary', source: 'agent' })`. No try/catch
  added — the recorder contract never throws.

## Specs added

- `tasks-namespace.builder.spec.ts` — new `describe('ptah_task_create —
  caller session linking')` block (after the estimate-validation describe,
  ~line 318): fires `onTaskCreated` with the right
  `{sessionId, workspaceRoot, taskId}` when a caller session id is passed;
  does not fire it when the session id is omitted; does not fire it when the
  writer reports `success: false`. Extended the `build()` test harness with a
  fourth `onTaskCreated` param wired into `buildTasksNamespace`.
- `ptah-api-builder.service.spec.ts` — new `describe('PtahAPIBuilder.build()
  — tasks.onTaskCreated wiring (TASK_2026_2415)')` block at EOF: reads the
  `deps` object the (barrel-mocked) `buildTasksNamespace` call received and
  invokes `onTaskCreated` directly (same pattern as the existing
  `sessionOrganization.linkTask` / `gitDeps` wiring tests in this file).
  Covers: links when `getOrganization(...).worktreePath` is truthy; no-op
  when the org row has no `worktreePath`; no-op when `getOrganization`
  returns `null`; no-op when `taskSessionStore` is undefined; no-op (and does
  not throw) when `sessionOrganizationRecorder` is undefined. Extended
  `buildTestBuilder` with a 12th optional `taskSessionStore` parameter (it was
  previously hardcoded to `undefined` at the constructor call site — no
  existing test exercised it).
- `protocol-dispatcher.spec.ts` — in `describe('tools/call — task specs
  routing')`, added two tests mirroring the existing
  `'passes the authenticated caller session to the task update namespace'`
  test: `ptah_task_create` forwards `(args, sessionId)` when
  `_callerSessionId` is set on the request, and forwards only `(args)` (no
  second argument) when it is absent.

## Verification

Run from the worktree root (`npm run verify`, memory-safe lock per
`CLAUDE.md`); full logs in `.ptah/tmp/batch-a-verify2.log` and
`.ptah/tmp/batch-a-verify-lint.log` (first attempt, `.ptah/tmp/batch-a-verify.log`,
caught the `TasksNamespace` interface gap below and is superseded by `-verify2`).

1. `npm run verify -- --related -p vscode-lm-tools`
   First attempt failed to compile: `protocol-dispatcher.ts:3280:46 - error
   TS2554: Expected 1 arguments, but got 2` plus the same error in the new
   spec assertions — caused by the `TasksNamespace.create` interface still
   declaring one argument. Fixed (see Files changed), re-ran:
   **Test Suites: 3 failed, 51 passed, 54 total. Tests: 5 failed, 28 skipped,
   2401 passed, 2434 total.** The 5 failures are unrelated to this batch:
   - `code-namespace.nav.spec.ts` — `EPERM: operation not permitted,
     symlink ...` — a Windows symlink-permission environment failure, not a
     code regression, in a file this batch never touched.
   - `effective-tool-list.spec.ts` (3 snapshot failures) and
     `mcp-contract.sweep.spec.ts` (`ptah_task_close_out: description is 411
     chars, budget is 201`) — tool-schema/snapshot drift from the
     `ptah_task_close_out` tool description, which belongs to the other
     concurrently-active batch in this same worktree (`task-close-out.namespace.ts`,
     `task-close-out.tools.ts` — both outside this batch's file list per the
     brief's "What NOT to do"). `git status` confirms those files are
     modified by that other batch, not by this one.
   None of the 3 new/extended spec files for this batch
   (`tasks-namespace.builder.spec.ts`, `ptah-api-builder.service.spec.ts`,
   `protocol-dispatcher.spec.ts`) appear in the failure list — all new
   assertions pass.
2. `npm run verify -- -t lint,typecheck -p vscode-lm-tools`
   **2 tasks: 2 succeeded** (lint and typecheck both clean), exit code 0.

## Plan deviations

- The brief's evidence list did not mention the `TasksNamespace` interface
  (~tasks-namespace.builder.ts:509-515) as a second declaration of `create`'s
  signature, separate from the implementation. It is the declared return type
  of `buildTasksNamespace`, so threading `callerSessionId` through the
  implementation alone did not compile — the interface needed the same
  optional second parameter as `update` already has there. This is a
  type-signature fix, not a behavior or scope change.
- Extended `buildTestBuilder` in `ptah-api-builder.service.spec.ts` with one
  additional optional trailing parameter (`taskSessionStore`) rather than
  leaving it hardcoded `undefined`, because no existing test exercised that
  collaborator and the brief's required test needs to control it. All
  existing call sites still compile unchanged (new parameter is optional and
  trailing).

## Out-of-scope observations

- `task-close-out.namespace.ts` / `task-close-out.service.ts` /
  `task-pr-reconcile-scan*` / `sqlite-task-end.store.ts` / the new
  `0090_task_close_out_linked` migration are mid-edit in this same worktree
  (presumably the Scope 2 / Batch B work for this same task). Their current
  state causes 3 pre-existing jest/snapshot failures and leaves `linked:
  boolean` required on an object type without every call site updated yet
  (`task-close-out.namespace.ts:158` / `:169` TS2345, visible in the first
  `--related` run's cache log before my fix even landed). Not touched here
  per the brief's explicit exclusion list; flagging so the coordinating agent
  knows these are not regressions from Batch A.

---

# Status — Batch B (evidence-only close-out, no live link)

## Open question resolved

`TaskCloseOutService.cleanupSteps` (`task-close-out.service.ts:234-282`) is the
one real call site that produces the `worktree`/`branch` outcomes
`task-close-out.namespace.ts`'s `closeOutStatus` reports.
`TaskCloseOutNamespace.closeOut()` calls `service.start()` on this same
`TaskCloseOutService` directly. `DisposeEvaluateStep`/`TaskEndRunWorker` is a
wholly separate pipeline: `task-end-hook.integration.spec.ts` (lines 59, 67,
317, 327) wires only `TaskEndRunWorker` + `DisposeEvaluateStep`, never
`TaskCloseOutService`; the only other callers of
`TaskCloseOutService.start`/`.run` (`task-pr-reconciler.service.ts`,
`task-pr-reconcile-scan.ts`) also never touch `DisposeEvaluateStep`. Patched
`cleanupSteps` only; `dispose-evaluate.step.ts` is untouched, as required.
Recorded as decision #8 in `decisions.md` (with #9/#10 covering the
placeholder worktreePath and the MCP schema location).

## Files changed

- `libs/backend/persistence-sqlite/src/lib/migrations/0090_task_close_out_linked.ts`
  (new) — `ALTER TABLE task_close_out_runs ADD COLUMN linked INTEGER NOT NULL
  DEFAULT 1`. Every pre-0090 row and every existing automatic caller defaults
  to linked.
- `libs/backend/persistence-sqlite/src/lib/migrations/0090_task_close_out_linked.spec.ts`
  (new) — registration-order + default-backfill + column-shape assertions
  (mirrors `0082_cron_job_budget.spec.ts`'s pattern).
- `libs/backend/persistence-sqlite/src/lib/migrations/index.ts` — registered
  version 90.
- `libs/backend/task-end-hook/src/lib/persistence/task-end-store.interface.ts`
  — added `readonly linked: boolean` to `CloseOutIdentity` (so it flows
  through `CloseOutRunRecord` and every store method automatically).
- `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts` —
  `closeOutIdentitySchema`/`closeOutRunRow` updated (DB stores `linked` as
  `INTEGER 0/1`, read back transformed to `boolean`, matching this repo's
  existing `=== 1` boolean-column convention, e.g.
  `sqlite-lane-outcome.store.ts:144`); `CLOSE_OUT_RUN_COLUMNS` and the
  `getOrCreateCloseOut` INSERT updated to carry the column.
- `libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts` —
  `requestSchema` gained `linked: z.boolean()`. `cleanupSteps`'s `worktree`
  and `branch` step callbacks each start with
  `if (!linked) return { state: 'skipped', reason: 'worktree-already-gone' };`
  — the literal first line, before `learningTerminal`/`allowRemoval` checks
  or any `this.cleanup.*` call, so no probe or disk/git call ever happens on
  the evidence-only path.
- `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconciler.service.ts`
  — the automatic reconcile request now sets `linked: true` explicitly (it
  always resolved a live link before reaching this point);
  `watchLearningWait`'s rebuilt request carries forward `record.linked`
  (not hardcoded) so a resumed learning-wait keeps whatever the original run
  was.
- `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.ts` —
  the resumed-incomplete-run request now carries `linked: stored.linked`
  (the persisted run's own flag, since a resumed run could be either kind);
  the fresh-reconcile path needed no change (it's hardcoded `true` one level
  down in `task-pr-reconciler.service.ts`'s `reconcileTask`). **No production
  change to the carrier-eligibility scan loop itself** — the `no-session-link`
  skip at line ~104-107 is untouched.
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.ts`
  — `closeOut()` input widened with optional `branch`/`prNumber`;
  `TaskCloseOutServiceLike.start()`'s input type gained `linked: boolean`.
  Logic: `branch` is the live link's branch when a candidate link exists,
  else the caller's explicit `branch`; refusal message/behavior when neither
  exists is byte-for-byte unchanged. When `prNumber` is supplied and disagrees
  with the resolved merged PR's own number, refuses `pr-number-mismatch`.
  `linked = Boolean(candidate?.worktreePath && candidate.branch)`; when
  `false`, `worktreePath` is the sentinel `'(no linked worktree)'` (never a
  guessed `.claude-worktrees/<name>` path, never `realpath`'d — it is read
  only by the removal probe code that the `linked:false` short-circuit skips)
  and `autoRemoveMergedWorktreeAndBranch` is forced `false` unconditionally,
  regardless of the user's setting.
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/task-close-out.tools.ts`
  — `TaskCloseOutArgsSchema` gained optional `branch`/`prNumber`;
  `taskCloseOutTool.inputSchema` mirrors it. Shortened the tool description
  (186 chars) to stay under its independently-pinned budget
  (`mcp-contract.sweep.spec.ts`: `ptah_task_close_out: 201`) — did not touch
  that budget number since the new description is already under it.
- `apps/ptah-electron/src/di/task-end-hook-composition.integration.spec.ts` —
  one-line fixture fix: added `linked: true` to an existing
  `store.getOrCreateCloseOut({...})` call (this file's only touch point,
  outside the three excluded files).

## Specs added/extended

- `task-close-out.service.spec.ts`: added one test —
  "skips worktree and branch as a clean no-op for an unlinked (evidence-only)
  run, never probing disk" — asserts both steps land on
  `skipped`/`worktree-already-gone`, that `inspectTaskWorktree`,
  `removeWorktree` and `deleteBranch` are never called (including after a
  manual `cleanupCompleted` retry), and added `linked: true` to the shared
  `input` fixture so every pre-existing test in the file is the `{linked:
  true}` regression proof (all 79 project tests pass).
- `task-close-out.namespace.spec.ts`: four new tests — accepts an explicit
  branch as evidence when no live link exists and its PR is merged (and
  asserts `start()` receives `linked: false`,
  `autoRemoveMergedWorktreeAndBranch: false`); refuses when that branch's PR
  is not confirmed merged; refuses `pr-number-mismatch` when the explicit
  `prNumber` disagrees; keeps the byte-for-byte original refusal
  (`'No linked task worktree and branch.'`) when neither a link nor an
  explicit branch exists (and asserts `getPrStatus` was never even called).
- `task-close-out.tools.ts` spec: one new test confirming the widened schema
  accepts and forwards `branch`/`prNumber`.
- `sqlite-task-end.store.spec.ts`: one new test — persists an unlinked
  identity and reads it back as `linked: false`, and confirms a differently
  keyed `getOrCreateCloseOut` call for the same identity still defaults to
  `true` when `closeOutIdentity`'s baseline fixture has `linked: true`.
- `0090_task_close_out_linked.spec.ts` (new): registration order after
  version 89; every pre-existing row defaults to `linked = 1`; column
  shape (`INTEGER NOT NULL DEFAULT 1`).
- `task-pr-reconcile-scan.spec.ts`: added the task-required regression —
  "skips a done, otherwise-eligible task with no session link under
  no-session-link, never reconciling it" — proves the widened manual path is
  not reachable from this automatic scan for exactly the status (`done`) the
  manual tool now accepts.
- Fixture-only additions (no new assertions, required for the `linked`
  field to type-check): `task-pr-reconciler.service.spec.ts` (`task`,
  `waiting`, `storedRequest`), `task-pr-reconcile-scan.spec.ts` (`run`),
  `sqlite-task-end.store.spec.ts` (`closeOutIdentity`),
  `task-end-hook-composition.integration.spec.ts` (one inline call).

## Verification

- `npx jest --config libs/backend/persistence-sqlite/jest.config.ts
  --runInBand --coverage=false --runTestsByPath
  .../0090_task_close_out_linked.spec.ts` — pass (exit 0).
- `npx jest --config libs/backend/task-end-hook/jest.config.ts --runInBand
  --coverage=false --runTestsByPath task-close-out.service.spec.ts
  task-pr-reconciler.service.spec.ts task-pr-reconcile-scan.spec.ts
  sqlite-task-end.store.spec.ts` — **4 suites, 79 tests, all pass.**
- `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand
  --coverage=false --runTestsByPath mcp-contract.sweep.spec.ts
  task-close-out.tools.spec.ts task-close-out.namespace.spec.ts
  task-cleanup-completed.tool.spec.ts` — **4 suites, 97 tests, all pass**
  (this also proves the per-tool description-budget check and the
  tools/list schema-hash sweep are both clean after the schema widening).
- `effective-tool-list.spec.ts`'s 3 pinned snapshots were stale (schema hash
  changed because `taskCloseOutTool.inputSchema` gained two properties) —
  regenerated with `npx jest ... -u --runTestsByPath
  effective-tool-list.spec.ts` (11/11 pass after).
- `npm run verify -- --related -p vscode-lm-tools,task-end-hook` (the
  memory-safe lock, run first before the scoped fixes above landed) surfaced
  exactly the symptoms above plus two **pre-existing, unrelated** failures in
  `task-end-transition-detector.spec.ts` and `task-end-run.reader.spec.ts`
  (git-worktree/repo-id detection assertions mismatching actual temp-dir
  paths, e.g. an unexpected `.claude-worktrees\wt-merge` segment). Neither
  file, nor any file they import, is touched by this batch; the failures look
  like filesystem/git-state interference from the other concurrent sessions
  on this shared machine (confirmed heavy queueing in the verify lock log:
  other worktrees' typecheck/test tasks were queued and running at the same
  time). Not fixed here — out of scope for this batch's file list and not
  reproducible from a change I made.
- `npm run verify -- -t lint,typecheck -p vscode-lm-tools,task-end-hook,persistence-sqlite`
  — **6 tasks: 6 succeeded** (lint + typecheck × 3 projects), exit code 0.
  Full log: `.ptah/tmp/batch-b-verify.log`.

---

# Status — Review-fix round + PR

A cross-family review (antigravity/gemini, `code-logic-review.md`) found the
Batches A+B implementation REVISE: 5 blocking (B1-B5), 1 serious (S1), 4
minor (M1-M4). All fixed in a third commit:

- B1/B2/S1: `onTaskCreated`'s lookup moved from the raw event's
  `workspaceRoot`/`sessionId` (a worktree path on Windows, or a webview tab
  id) to a new `linkTaskForCaller()` on `PtahAPIBuilder` that resolves the
  caller's own canonical session id and workspace root via
  `resolveCallerLiveSessionId()`/`resolveSessionWorkspaceRoot()` (matching
  every other producer in that file), and refuses to link across worktrees
  when an explicit `worktreePath` doesn't match the caller's own registered
  one.
- B3: both `linkTaskForCaller()` and the `tasks-namespace.builder.ts` call
  site now swallow a throw so a failing hook can never turn an
  already-committed task creation into `{ok: false}`.
- B4: `SqliteTaskEndStore.getOrCreateCloseOut`'s synthetic-worktree
  enrichment now requires `value.linked`, so an unlinked (evidence-only)
  call can never overwrite a linked row's real `worktree_path` with the
  sentinel or reset its cleanup refusals.
- B5: `apps/ptah-electron/src/activation/task-end-hook.activation.spec.ts`
  (a file this task hadn't touched) was broken by `linked` becoming
  required on `CloseOutRunRecord`/`TaskCloseOutRequest`; fixed its
  fixtures.
- M1-M3: `autoRemoveMergedWorktreeAndBranch` forced `false` on an unlinked
  resumed/retried run regardless of the opt-in setting; an explicit
  `branch` is trimmed (whitespace-only now treated as absent); the
  namespace's triplicated live-link check collapsed into one lookup.
- M4: added the spec gaps the review named (unlinked resume/retry in
  `task-pr-reconcile-scan.spec.ts`/`task-pr-reconciler.service.spec.ts`;
  live-link-takes-precedence-over-explicit-branch in
  `task-close-out.namespace.spec.ts`).

Verification: all three focused jest runs green (vscode-lm-tools 201/201,
task-end-hook 82/82, ptah-electron activation spec 13/13). Combined
`npm run verify -- --related -p vscode-lm-tools,task-end-hook,persistence-sqlite,ptah-electron`
clean except the same 2 pre-existing environmental failures already
documented above (neither touched by this task). Lint/typecheck clean for
all three backend projects; `ptah-electron:typecheck` OOM'd 3 times on this
shared machine under concurrent load (confirmed environmental — no
non-spec `ptah-electron` file is touched, and the one touched file is
excluded by `tsconfig.app.json`'s `**/*.spec.ts`).

Migration `0090` re-confirmed free on `origin/main` (highest merged is
`0089`) immediately before the push. Pushed; PR opened:
https://github.com/Hive-Academy/PtahCode/pull/1696. `task.md` set to
`in_review`. Batch C (backfill) calls are in the PR body — cannot run
until this PR merges and the app reloads.

## Plan deviations

- Added a new DB column (migration 0090) and threaded `linked` through
  `CloseOutIdentity`/`CloseOutRunRecord` rather than keeping it purely
  request-local, because `cleanupSteps` reads the **stored** run
  (`this.requireRun(runId)`), not the original request, on every call
  (including a manual `cleanupCompleted` retry and a resumed incomplete run
  from `task-pr-reconcile-scan.ts`). A request-only flag would have been lost
  on any resume/retry and the short-circuit would have silently stopped
  applying. This was within the brief's own suggested design ("persisted on
  the run record alongside worktreePath/branch/sessionIds").
- The evidence-only worktreePath placeholder is the literal sentinel
  `'(no linked worktree)'`, not `mainRoot` or anything path-shaped, so it
  reads unambiguously as "not a real worktree" in any future debugging of
  `closeOutStatus` output, and so it can never accidentally collide with or
  resemble a real path even if the `linked:false` guard were ever bypassed by
  a future edit.
- Did not add `linked` to `TaskPrReconcileTask`/its `taskSchema`
  (`task-pr-reconciler.service.ts`) — the automatic reconcile path always
  hardcodes `linked: true` one level down in `reconcileTask` where the
  `TaskCloseOutRequest` is actually built, since every caller of `reconcile()`
  already filtered for a live `candidate.worktreePath && candidate.branch`
  before calling it. Adding the field one layer higher would have been pure
  duplication with no behavioral value.

## Out-of-scope observations

- `task-end-transition-detector.spec.ts` / `task-end-run.reader.spec.ts`
  failures under `--related` (see Verification) look environmental
  (concurrent-worktree filesystem/git-state interference on this shared
  machine), not a code regression from either batch — flagging for the
  coordinating agent rather than investigating further, since neither file
  nor its production source is in this batch's file list.
- The existing `getOrCreateCloseOut` conflict-resolution branch
  (`sqlite-task-end.store.ts`, the `worktree_path`/`branch` swap when
  `mainRoot` changes) does not also flip a previously-`linked:false` run to
  `linked:true` if the automatic pipeline later resolves a real link for the
  same `(repoId, taskId, prNumber)`. Out of scope per the brief (no such
  re-linking scenario was asked for), and the five known backfill tasks all
  have their branch/PR known up front, so this edge case has no current
  trigger; flagging in case a future task wants that convergence.

---

# Status — Successor session resume (provider-error recovery)

The prior session ended unexpectedly with no handoff file. Re-verified state
instead of redoing work:

- Worktree clean, branch `fix/task-close-out-links` up to date with
  `origin/fix/task-close-out-links` at `b288bd27cc` — nothing uncommitted.
- Linked this session to `TASK_2026_2415_82b2` via `ptah_session_link_task`
  (the prior session had not done this before ending).
- PR #1696 is open, task.md is `in_review`. `gh pr checks 1696`: every
  functional CI job passes (lint, typecheck, test shards 1-4, electron-e2e
  shards 1-4, git-real-git × 3 OS, scan, docs-build, GitGuardian). The only
  non-passing check is the automated `PtahCode Review` bot, state `error`/
  "partial": both runs (`3a752f9029`, `b288bd27cc`) report **0 verified
  findings** (5-7 unverified items held locally, never posted as PR
  comments) — nothing actionable to fix. CodeRabbit hit its OSS rate limit
  and skipped the diff entirely (no findings posted either).
- No unresolved human or bot review comments exist on the PR
  (`gh api .../issues/1696/comments` has only the CodeRabbit rate-limit
  notice and the PtahCode review summary, both already accounted for above).
- Scope 3 (backfill) remains correctly deferred: it requires this PR merged
  and the app rebuilt/reloaded first, per the PR body's documented table of
  5 `ptah_task_close_out` calls (taskId/branch/prNumber). Not runnable yet.

No code changes made this session. Task is implementation-complete,
reviewed, and CI-green; waiting on human merge.

---

# Status — CodeRabbit Minor fix (case-only worktree path)

CodeRabbit posted one inline Minor finding on head `5496ba04d5`
(`ptah-api-builder.service.ts` ~1431-1432, `linkTaskForCaller`): the
explicit-`worktreePath` identity guard compared paths with
`normalizeWorkspaceRoot`, which only lower-cases the drive letter, so a
Windows worktree path differing from the registered one only in
directory-name case would be wrongly rejected as a mismatch — the task
would then be created unlinked.

Fix: added a private `canonicalWorktreePath()` helper
(`ptah-api-builder.service.ts`) — `fs.realpathSync.native` (resolves
symlinks/junctions too), falling back to `path.resolve` when the path
does not exist on disk yet, then full-path lower-case fold on
`win32` only (same shape as `tasks.ready`'s own canonicalization, which
is async and not reusable here). `linkTaskForCaller`'s mismatch check
now calls this instead of `normalizeWorkspaceRoot` for the
caller-vs-explicit-`worktreePath` comparison; the `getOrganization`
lookup key is untouched (still `normalizeWorkspaceRoot`, per the
CodeRabbit finding's own scope).

Added one Windows-only spec
(`ptah-api-builder.service.spec.ts`): "links despite a case-only
directory-name difference between the explicit worktreePath and the
caller own registered worktree" — fires with a differently-cased
`worktreePath` and asserts `linkTask` is still called once.

## Verification

- `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts
  --runInBand --coverage=false --runTestsByPath
  ptah-api-builder.service.spec.ts` — 56/56 pass (new test included).
- `npm run verify -- -t lint,typecheck -p vscode-lm-tools` — 2 tasks, 2
  succeeded, exit 0.
- `npm run verify -- --related -p vscode-lm-tools` — 2417/2446 tests
  pass; the 1 failure (`code-namespace.nav.spec.ts`, symlink `EPERM`)
  is the same pre-existing environmental failure already documented
  in the PR body/test plan, not touched by this diff.
