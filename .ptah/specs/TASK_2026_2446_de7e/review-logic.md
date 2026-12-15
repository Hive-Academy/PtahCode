# Code Logic Review — TASK_2026_2446_de7e

Reviewer: code-logic-reviewer (claude family). Scope: uncommitted diff against HEAD (`main`).

- `libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts` (`linkTaskForCaller`)
- `libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.spec.ts`
- `CLAUDE.md` (one sentence)

## Verdict: REVISE (narrow)

The auto-link fix (part 1) is correct and I approve it as written. The status relaxation
(part 2) is correct for the linked path. On the unlinked evidence path it removes the only
guard that tied a caller-supplied `branch` to the task. One Serious finding below. A small
fix closes it.

Score: 6/10. The link fix is sound and well tested. The close-out change opens a real gap
on one path. It is not 7-8 because of that gap. It is not 4-5 because the gap is narrow,
needs a wrong agent input, and has no worktree or branch removal effect.

## Evidence run

- `npx eslint` on the 4 changed source and spec files: 0 errors, 1 pre-existing `max-lines` warning.
- `npx jest --runInBand --runTestsByPath task-close-out.namespace.spec.ts ptah-api-builder.service.spec.ts -t "onTaskCreated|close-out"`:
  2 suites passed, 47 passed, 48 skipped (filter), 0 failed. Windows-only cases skip on Linux.

## Problem statement verification

1. Confirmed. `SessionOrganizationService` keys rows by `normalizeWorkspaceRoot(metadata.workspaceId)`
   (`session-organization.service.ts:12`, `resolveRoot` at `:955`). The old code looked up
   `normalizeWorkspaceRoot(sessionRoot)`. `resolveSessionWorkspaceRoot()` gives the
   caller-declared MCP root first (`getCallerWorkspaceRoot`, `ptah-api-builder.service.ts:1323`).
   For a child session that root is the worktree, so the lookup missed the row.
2. Confirmed. `effectiveTaskStatus` maps `in_progress`/`in_review` to `done` only when a
   close-out record exists (`task-status-overlay.ts`, `merge === 'close-out'`). The scan
   accepts `in_progress | in_review | done` (`task-pr-reconcile-scan.ts:102`).

## Five logic questions

1. **What happens when it fails?** `linkTaskForCaller` wraps the full body (including the
   new `await`) in `try/catch` and logs at debug. The returned promise cannot reject unless
   `logger.debug` itself throws. Task creation is already committed and returns `ok`.
2. **What does it do with unexpected input?** Blank `metadata.workspaceId` falls back to the
   session root (tested with `{}` and `'  '`). A rejected metadata read skips the link (Minor 3).
   On close-out, `backlog`, `cancelled`, invalid frontmatter refuse. Merge evidence stays mandatory.
3. **What is not handled?** The unlinked evidence path does not bind `branch` to the task (Serious 1).
4. **Concurrency?** `getCallerSessionId`/`getCallerWorkspaceRoot` are read before the `await`
   (`resolveCallerLiveSessionId()` and `resolveSessionWorkspaceRoot()` at `:1455`-`:1457`).
   After the `await`, only local values are used. AsyncLocalStorage also keeps context across
   `await`, so this is safe either way. The link is now fire-and-forget (Minor 2).
5. **Requirements gaps?** The scan only closes out tasks that have a live session link with a
   host-recorded branch. The manual path copies the scan's status set but not that precondition.

## Findings

### Serious 1 — Evidence-only close-out can mark an in-progress task done with an unrelated branch

- `task-close-out.namespace.ts:151` (status set), `:170`-`:182` (branch from caller input).
- Why: On the unlinked path, `branch` is caller input (`explicitBranch`). The only check is
  that this branch has a merged PR. Before this diff, the carrier had to be `done`, so a
  wrong branch could not change the effective task status. Now an `in_progress` task plus
  any merged branch (typo, wrong task, reused branch name) starts a close-out run. The
  close-out record is the durable fact that `effectiveTaskStatus` uses, so the task then
  shows `done` in all task lists. Memory curation and learning also run against the wrong
  PR. No worktree or branch is removed on this path (`autoRemoveMergedWorktreeAndBranch:
  linked && ...`, `UNLINKED_WORKTREE_PATH`), so the damage is status and memory, not data loss.
- The scan does not have this risk: it requires a live link with a host-recorded branch
  (`task-pr-reconcile-scan.ts:106`-`:110`). The linked manual path also uses the link's own
  branch, so it is safe.
- Suggested fix (pick one):
  - (Recommended) For the unlinked path only, accept `in_review | done`. CLAUDE.md says agents
    set `in_review` when the PR opens, and the stranded tasks in `decisions.md` D5 are
    `in_review`. Keep `in_progress` for the linked path, same as the scan.
  - Or require that the explicit `branch` or the PR title/body contains the task id before
    an `in_progress` task is accepted on the unlinked path.
- Add a spec: unlinked `in_progress` + merged explicit branch → refused (or accepted only
  with a matching task id).

### Minor 2 — The async hook is fire-and-forget; the caller's `try/catch` no longer guards it

- `tasks-namespace.builder.ts:180`-`:186` declares `onTaskCreated` as `=> void`;
  `:1272`-`:1285` calls it synchronously inside `try/catch`. `ptah-api-builder.service.ts:1065`
  now passes a function that returns a `Promise`.
- Why: TypeScript accepts this, and eslint reports nothing. The call site's `try/catch`
  cannot catch a rejection. Today this is safe only because `linkTaskForCaller` catches
  everything. A later edit that moves code out of that `try` produces an unhandled
  rejection. Also, `ptah_task_create` now returns before the link row is written. A next
  call that reads the link at once (for example `ptah_task_close_out` in the same turn) can
  miss it. This is rare because the metadata read is fast.
- Suggested fix: change the hook type to `=> void | Promise<void>` and call it as
  `void Promise.resolve(deps.onTaskCreated?.(...)).catch(() => {})`, or await it in `create`
  (bounded) so the link exists when the response returns.

### Minor 3 — A rejected metadata read skips the link instead of falling back

- `ptah-api-builder.service.ts:1458`.
- Why: When `sessionMetadata.get` rejects, the `catch` skips the link. For a main-checkout
  session the old key (`sessionRoot`) would still have worked. The spec at
  `ptah-api-builder.service.spec.ts` "skips linking ... when metadata lookup rejects" locks
  in the skip. This is a defensible choice (no guess), but it is a small regression for
  the non-child case.
- Suggested fix (optional): catch the metadata read locally and fall back to `sessionRoot`.

### Minor 4 — Untrimmed `workspaceId` passed on after a trimmed check

- `ptah-api-builder.service.ts:1459`: checks `workspaceId?.trim()` but uses the untrimmed value.
- Why: The recorder normalizes the same untrimmed value, so the keys still agree. No defect
  today. Note only.

### Note (out of scope, pre-existing)

- The manual linked path takes the first link (`links.find`, `task-close-out.namespace.ts:162`).
  The scan takes the last (`[...links].reverse().find`, `task-pr-reconcile-scan.ts:106`). With
  more than one linked session the two paths can pick a different branch. Not changed by this diff.

## Checks that pass

- **Root key.** The new key is `metadata.workspaceId` for the host-resolved live session id.
  That is host-persisted data, not caller input, and it is the same key the recorder writes
  (`session-organization.service.ts:12`). The `workspaceRootHint` passed to `linkTask` is the
  same root, so the write goes to the same row. This is more trustworthy than the old key,
  which could be the caller-declared MCP root.
- **Wrong session.** The session id comes from `resolveCallerLiveSession()` (authenticated
  caller id). Unchanged.
- **Cross-worktree link.** The explicit `worktreePath` check against the caller's own
  registered worktree (`canonicalWorktreePath`) is unchanged and still runs after the new
  lookup. The S1 spec ("does not link when an explicit worktreePath does not match") still passes.
- **Windows paths.** `normalizeWorkspaceRoot` is applied to the new key, same as the recorder.
  The Windows-only specs still exist (skipped on Linux; not run here).
- **Removal safety.** The relaxed status cannot remove a worktree or branch on the unlinked
  path. On the linked path removal still needs a confirmed merged PR plus the opt-in setting.
- **Other callers.** `onTaskCreated` has one producer (`tasks-namespace.builder.ts:1274`) and
  one consumer (`ptah-api-builder.service.ts:1065`). `closeOut` behavior change reaches only
  `ptah_task_close_out`. CLAUDE.md wording matches the new code.

## Spec quality

- The new child spec is a real regression test: `getOrganization` returns a row only for the
  main root, the caller declares the worktree root, and the spec asserts both the lookup key
  and the `workspaceRootHint`. The old code would query the worktree root and fail this spec.
- Gap: no spec covers an unlinked `in_progress` task with a merged explicit branch (the
  Serious 1 case). The new `it.each` positively accepts it, which locks in the risk.
- Gap: no spec drives `tasks.create` end to end with an async hook, so Minor 2 is not covered.

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Rate Serious 1 as Serious, not Blocking | Blocking / Serious / Moderate | Needs a wrong agent input; no data removal; but the overlay makes the wrong `done` durable | Yes |
| Approve part 1 without change | Approve / revise | Key matches the recorder's D3 rule; tests prove the child case | Yes |
