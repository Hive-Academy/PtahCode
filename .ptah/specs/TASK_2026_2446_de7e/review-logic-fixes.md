# Code Logic Re-review (fix round) — TASK_2026_2446_de7e

Reviewer: code-logic-reviewer. Scope: uncommitted diff against HEAD (`main`) of
`task-close-out.namespace.ts` (+ spec), `tasks-namespace.builder.ts` (+ spec),
`ptah-api-builder.service.ts` (+ spec) and `CLAUDE.md`. Inputs: `review-logic.md`,
`batch-1-fix-report.md`.

## Verdict: APPROVED

All four findings are closed. The fixes add no new defect. Score: 8/10. It is not 9-10
because two small follow-up gaps stay (see "Residual notes"). It is not 6-7 because the
Serious path is now closed with a spec that proves zero PR queries and zero starts.

## Evidence run

- `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath`
  on the 3 changed specs: 3 suites passed, 232 passed, 2 skipped (Windows-only), 0 failed.
  Log: `.ptah/tmp/review-logic-fixes.log`.
- I did not run `tsc` or `eslint` again. The fix report shows both pass (eslint: 2 existing
  `max-lines` warnings).

## Per-finding status

### Serious 1 — Evidence-only close-out of an in_progress task: CLOSED

- `task-close-out.namespace.ts:169`-`:176`: the refusal `!linked && task.status === 'in_progress'`
  is after `linked` is computed (`:169`) and before `explicitBranch` is read (`:179`) and
  before `getPrStatus` (`:185`). No PR query and no `service.start` occur on this path.
- The linked `in_progress` path still runs: `linked` is true, so the guard is skipped, the
  link's own branch is used, and `start` gets `linked: true`.
- The status set `CLOSE_OUT_STATUSES` (`:6`) is `in_progress | in_review | done`, the same as
  `task-pr-reconcile-scan.ts:102`. `backlog`, `cancelled` and invalid frontmatter still refuse.
- Specs: "refuses an unlinked in_progress task before checking the explicit branch" asserts
  the refusal, `getPrStatus` not called, `start` not called. "accepts a merged PR for a linked
  in_progress task" asserts `linked: true`, `branch: 'task-branch'`. `it.each(done, in_review)`
  covers the unlinked accept and the open-PR refusal. A new backlog spec covers the status gate.
- `CLAUDE.md` wording ("without a session link, in_review or done") matches the code.

### Minor 2 — Fire-and-forget async hook: CLOSED

- `tasks-namespace.builder.ts:186`: hook type is now `=> void | Promise<void>`.
- `:1275`-`:1285`: the call is `void Promise.resolve(deps.onTaskCreated?.(...)).catch(...)`.
  A rejection goes to `deps.logger?.debug?.(...)`. The outer `try/catch` still catches a
  synchronous throw. `Promise.resolve(undefined)` is safe when the hook is absent.
- The `.catch` handler uses only optional calls (`logger?.debug?.`), so it cannot throw a
  second rejection. `ptah_task_create` cannot fail from the hook.
- Wiring: `ptah-api-builder.service.ts:1065` passes `this.linkTaskForCaller(event)`, which now
  returns the promise. `logger: this.logger` is passed to the namespace (`:1090`).
- Spec: "handles a rejected onTaskCreated promise after a committed create" asserts
  `result.ok === true`, one hook call, and `debug` called with the error after `setImmediate`.
  The existing B3 spec still covers a synchronous throw.
- Accepted design: creation still returns before the link row is written. The fix report
  states this. The race with an immediate `ptah_task_close_out` stays rare (one metadata read).

### Minor 3 — Rejected metadata read skipped the link: CLOSED

- `ptah-api-builder.service.ts:1458`-`:1468`: the metadata read has its own `try/catch`. On
  rejection it logs at debug and keeps `root = sessionRoot`, which is the pre-change key.
- Wrong-session risk: none. `liveSessionId` comes from `resolveCallerLiveSessionId()` (host
  resolved). The metadata read uses that same id. The fallback key is the old behavior.
- Cross-worktree risk: none. The explicit `worktreePath` check against the caller's own
  registered worktree (`canonicalWorktreePath`) still runs after the lookup, for both keys.
  If the fallback key misses the row, `callerWorktreePath` is undefined and the link is
  skipped with a debug log. It does not guess.
- Specs: "links using the session root when metadata lookup rejects" asserts the fallback
  key and `workspaceRootHint: MAIN_ROOT`. The S1 mismatch spec still passes.

### Minor 4 — Untrimmed workspaceId: CLOSED

- `:1461`: `metadata?.workspaceId?.trim() || sessionRoot`. The trimmed value is used for the
  lookup and for `workspaceRootHint`. The child spec feeds `' ${MAIN_ROOT} '` and asserts the
  trimmed value in both places. Blank or missing `workspaceId` falls back (`it.each` spec).

## New-defect check

- Outer `try/catch` in `linkTaskForCaller` still wraps the full async body, so the promise
  does not reject. The `!root` guard replaces the old `!sessionRoot` guard with the same effect.
- AsyncLocalStorage context: caller id and root are read before the `await`. Only locals are
  used after it. Safe.
- Order detail (not a defect): an unlinked `in_progress` task with no repo identity returns
  `retryable-failure` before the new refusal. No PR query or start occurs, so this is harmless.

## Residual notes (not blocking)

- Pre-existing: the manual linked path picks the first link (`links.find`); the scan picks the
  last. Unchanged by this diff.
- The rejected-hook spec proves the `.catch` runs. It does not install an
  `unhandledRejection` listener. The `debug` assertion is sufficient proof that the rejection
  is handled.

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Approve without re-running tsc/eslint | Re-run / rely on fix report | Fix report shows exit 0; jest re-run here passes; diff adds no new types beyond the hook union | Yes |
| Accept non-awaited link as designed | Require await / accept | Rejection is now handled; race window is one metadata read | Yes |
