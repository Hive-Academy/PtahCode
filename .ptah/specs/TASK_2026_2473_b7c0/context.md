# Context — deferred findings from pull request 1819

Both findings come from the PtahCode review bot on PR 1819 (task `TASK_2026_2469_028c`).
Each was deferred there because its fix lives outside that task's write set and needs its
own tests. Neither loses data.

## Finding 1 — a deterministic bad reference is reported as a retryable failure (Minor)

- Bot finding `01M9T9VCTH9TZNMY4V24J0JQ6H`, head `225f5de677`.
- `github-pr-status.reader.ts:480` calls `assertSafeRef(branch)`, and `git-ref-guard.ts:50`
  throws `GitInvalidRefError` for a reference that contains whitespace or other forbidden
  characters. The Electron adapter (`apps/ptah-electron/src/di/task-hygiene-git.adapter.ts`,
  near line 584) maps every thrown error to `{ kind: 'unknown', lookupFailed: true }`.
- `closeOut` honors that flag and answers `retryable-failure`, although a retry of the same
  input always fails the same way. The automatic scan has the same problem: it schedules a
  continuation that can never succeed.
- Fix at the boundary, once, for both callers: classify `GitInvalidRefError` as a
  deterministic failure, separate from a transient one. A caller's invalid branch then takes
  the normal fallback or refusal path, and the scan stops scheduling a continuation for it.
- Do not duplicate the git reference rules in the zod schema of the tool. One boundary owns
  that validation.
- Tests: an invalid caller branch through the Electron adapter, and the transient cases of
  `task-close-out.namespace.spec.ts` must stay green.

## Finding 2 — an existing run keeps its first worktree path on a manual retry (Minor)

- Bot finding `01M9T8NY166BRZFCWSWF17B8TG`, head `2cef45bbc2`.
- `recordMerge` keys a run by `(repoId, taskId, prNumber)` and keeps the stored
  `worktreePath` of the first run (`sqlite-task-end.store.ts:197, 214`), unless that value was
  a main-root placeholder. A manual retry therefore cannot move an existing run to a
  replacement worktree, even when the namespace resolves the newer path.
- Effect: cleanup inspects the old path. When that path is gone, the worktree step reports
  `already-removed` while the replacement worktree stays. A missed cleanup, no data loss.
- Fix: accept a verified replacement worktree for an existing linked run whose cleanup is
  still pending. Preserve completed steps and refuse to change the target of an active
  cleanup. Test the retry through the store with a concrete old path.
- Every removal stays guarded: inspection must match path, branch, clean and merged
  (`task-close-out.service.ts:339-355`).

## Covered

Both findings are fixed by TASK_2026_2524_f5ce (finding 1: `GitInvalidRefError` is no longer reported as a retryable lookup failure; finding 2: an existing close-out run accepts a replacement worktree while its worktree and branch steps are still pending).
