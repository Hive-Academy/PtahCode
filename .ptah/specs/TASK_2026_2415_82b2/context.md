# Context

## Problem
Merged tasks get no close-out when no session link with worktreePath+branch exists. See
root causes (a)/(b)/(c) in the originating request. Scope: (1) link at creation, (2) explicit
close-out from merged PR evidence without a live worktree, (3) backfill 5 merged tasks.

## Coordination
TASK_2026_2412_64ac (Phase 0, separate live session, not merged) owns:
`apps/ptah-electron/src/activation/task-end-hook.activation.ts` (~:142),
`libs/backend/session-organization/src/lib/session-auto-link.service.ts` (~:332),
`libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts` (~:114),
`tasks-namespace.builder.ts` `ready()` (~:922-926, ~:1189), new `PrReconcileScanStatusHolder`.
This task avoids those; merge origin/main once Phase 0 lands and re-check for overlap before PR.

## Evidence gathered (orchestrator research, before delegating)

### Scope 1 — link at creation
- `protocol-dispatcher.ts:3277` `case 'ptah_task_create'` calls `ptahAPI.tasks.create(args)` with
  **no caller session id**. Compare `case 'ptah_task_update'` (:3286-3296), which already does
  `const sessionId = getCallerSessionId()?.trim(); ... ptahAPI.tasks.update(args, sessionId)`.
  This asymmetry is root cause (a): the dispatcher already has `getCallerSessionId()` available,
  `create` just never uses it.
- `tasks-namespace.builder.ts`: `create(args)` is at :1101-1178; `update(args, callerSessionId?)`
  is at :1180-1222 and already calls `deps.onStatusTransition?.(...)` on certain transitions
  (:1215-1217). `TasksNamespaceDependencies.onStatusTransition` is declared around :171. `create`
  has no equivalent hook today.
- `ptah-api-builder.service.ts`: constructor already injects
  `sessionOrganizationRecorder?: ISessionOrganizationRecorder` (has `.linkTask(...)`, never
  throws, see `session-organization-recorder.interface.ts:46-52`) and `taskSessionStore?` (narrow
  port exposing `listTaskLinks`/`getOrganization`, ~:619-629). The `tasks` namespace is built at
  :1037-1046 and already wires `onStatusTransition: (event) => this.taskTransitions?.notify(event)`.
- `ptah_session_start` with an explicit `taskId` **already works end-to-end**: do not touch it.
  `SessionSpawnerService.recordOrganization` (:2300-2324) calls
  `recorder.recordAgentStartedSession({ sessionId, workspaceRoot, worktreePath, branch, taskId })`,
  and `SessionOrganizationStore.recordAgentStartedSession` (store.ts:899-922) sets
  worktreePath/branch AND writes the task link in one transaction when `taskId` is given. Verified
  by reading both; no change needed here.
- Read confirms the data model: a task link row is `{sessionId, taskId, role, source}` only
  (`SessionOrganizationService.linkTask`, store `writeTaskLink`); worktreePath/branch live on the
  **session's own** organization row (`upsertOrganization`/`recordWorktree`). Every consumer that
  needs "task -> worktreePath/branch" joins `listTaskLinks(root, taskId)` with
  `getOrganization(root, sessionId)` per session id — see
  `apps/ptah-electron/src/activation/task-end-hook.activation.ts:110-117` and
  `apps/ptah-electron/src/di/task-end-hook-composition.ts:423-443` (`createSessionLinkPort`).
  So linking is correct as long as (a) a `{sessionId,taskId}` row exists and (b) that session's
  own org row already has worktreePath+branch (true for any session started in a worktree).

### Scope 2 — explicit close-out from merged evidence
- `task-close-out.namespace.ts:141-149` is the hard refusal to fix: no `branch`/`prNumber`
  override path exists yet.
- `CloseOutPrStatusPort.prStatus(mainRoot, branch)` (`pr-status.port.ts:48-50`) is branch-only;
  implementation `createCloseOutPrStatusPort` (`task-end-hook-composition.ts:554-583`) calls
  `GitInfoService.readPrStatus` which filters `gh pr list` by head branch
  (`github-pr-status.reader.ts`, `selectBranchPr`) — there is no by-number lookup today. Decision
  (logged below): accept an explicit `branch` for the evidence-only path; treat an accompanying
  `prNumber` as a cross-check against the resolved PR's `number`, not a second lookup mechanism.
  Adding a real by-number `gh pr view <n>` reader is out of scope (new GitInfoService surface,
  larger blast radius) unless the implementer finds it's trivially already available.
- `close-curate.step.ts:300-322` already degrades gracefully: zero linked sessions ->
  `{state:'skipped', reason:'no-linked-sessions'}`, not an error. No change expected here.
- `decide-disposal.spec.ts:104-107` shows `harvestOutcome: 'manual-only'` already passes P11
  (`'skipped/eligible-report-only'`) — harvest's manual-only skip is already benign.
- `dispose-evaluate.step.ts:160-166`: zero worktree candidates records
  `blocked(survey.linksComplete ? 'no-linked-worktree' : 'precondition-unverifiable', mode)` —
  this is the one that must become a benign `skipped/worktree-already-gone` for the evidence-only
  path, **without** changing it for every other zero-candidate run (the automatic status-hook and
  the background PR-reconcile scan must keep reporting `blocked/no-linked-worktree` exactly as
  today — Phase 0's D3 forbids mass-grading ~90 git-only merged tasks).
- Namespace's `outcome()` helper (`task-close-out.namespace.ts:81-95`) already passes an internal
  `state: 'skipped'` straight through as external `skipped` (not mapped to `blocked`/`succeeded`),
  with `retryable: false`. So recording the dispose step as `skipped/worktree-already-gone`
  internally is sufficient to make the external `closeOutStatus` report a clean no-op — no
  namespace-level outcome-mapping change needed for this part.
- **Open question for the implementer to resolve first (cheap, bounded read), and record in
  decisions.md**: `DisposeEvaluateStep` (used by `TaskEndRunWorker`, the automatic status-hook
  pipeline) and `TaskCloseOutService.cleanupSteps` (its own worktree/branch removal logic used by
  the manual tool and the PR-reconcile scan via `closeOut.run(request)`/`closeOut.start(...)`)
  looked, from a partial read, like they might be two different implementations sharing step
  names. Read `task-close-out.service.ts` in full, `task-end-run-worker.ts`, and
  `task-end-hook.integration.spec.ts` to confirm which pipeline actually produces the
  `worktree`/`branch` (dispose) outcomes that `ptah_task_close_out_status` reports, and patch
  the "no live link -> skip, never block, never touch disk" short-circuit at that single real
  call site only. Do not duplicate the guard into both systems.
- Dispose must **never** attempt any filesystem/git probe on the evidence-only path (no guessing
  a `.claude-worktrees/<name>` path from the branch name) — short-circuit before any probe runs,
  keyed off an explicit signal threaded from the namespace call (e.g. a `linked: boolean` field on
  the request), not off `sessionIds.length === 0` alone (that already occurs, rarely, on resumed
  runs and must keep its current `blocked` semantics there).
- `autoRemoveMergedWorktreeAndBranch` must always be `false` on the evidence-only path regardless
  of the user setting — there is nothing to remove, and the task explicitly forbids any deletion
  on this path.

## Decisions ladder entries
See decisions.md.
