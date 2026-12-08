# Fix round report: TASK_2026_2427_53c6 (review-logic findings 1, 2, 4, 5, plus the split)

Executor: frontend-developer subagent. Skill loaded: angular-developer. No git operations were run.
All paths are under `C:\projects\PtahCode\.claude-worktrees\task-cleanup-screens\libs\frontend\tasks-ui\src\lib\`.

## Fixes

| Finding | Fix | Spec |
|---|---|---|
| #1 progress from another batch | At apply start, `applyHygiene` records the expected total in `progress.total` and clears a latched batch id. `onHygieneProgress` drops a push whose `total` differs. The first push it accepts latches its `batchId`, and later pushes with another id are dropped. After the reply the phase leaves `applying`, so it ignores every later push. | `tasks-store.service.spec.ts`: "ignores progress of another batch: other total, then other batch id", "expects the capped total when close-out caps finishing rows" |
| #2 apply timeout or transport drop | New local error kind `TaskHygieneApplyUnconfirmed` (`code: 'APPLY_UNCONFIRMED'`, `targetBranch` from the plan). The store exports it with `TaskHygieneError = TasksHygieneError \| TaskHygieneApplyUnconfirmed`. `applyHygiene` uses it for a non-success RPC result and for a thrown error. A typed host refusal is passed through as before. `hygieneErrorText` renders it as "Apply did not report back" / "The batch may still have completed. Check branch {targetBranch} before you scan again." The shared contract is unchanged. | store: "an apply with no reply is unconfirmed and names the branch, not a rollback"; dialog: "error: an unconfirmed apply names the branch to check" |
| #4 stale diff after Undo | Undo success also sets `diffError: null`. The template hides the diff panel and the diff error while `undoneCommitSha` is set. | store: the extended "undoes and diffs an applied batch" test (a failed diff, then Undo clears `diff` and `diffError`); dialog: "after undo: a diff that lands late is not shown" |
| #5 plan with only rows that are not fixable | When `plan.rows.length > 0` and no row is repair or adopt, the dialog shows the neutral line "No task file needs fixing. Other cleanup arrives in a later update." (`data-testid="tasks-doctor-none-fixable"`). The footer still offers only Close, so Apply cannot be reached. The zero-row empty state is unchanged. | dialog: "only rows a later update handles: neutral line, no Apply". The old "empty" test now uses `plan([])` |
| Split | `TaskDoctorBatchDialogComponent` and its helpers (`DIALOG_FOCUSABLE`, `FIX_KINDS`, `DEFECT_LABELS`, `HYGIENE_ERROR_TEXT`, `hygieneErrorText`, `HTTP_URL`) moved to `components/task-doctor-batch-dialog.component.ts`. Its template is in `task-doctor-batch-dialog.component.html`. The original file imports the component and has no doctor-only imports left. The doctor tests moved to `task-doctor-batch-dialog.component.spec.ts`. The maintenance spec is now identical to `main`. | — |
| Duplicated comment | `components/board/task-card.component.ts:446`: `<!-- Label chips.        <!-- Label chips. Colour…` became `<!-- Label chips. Colour…`. The duplicate existed on `main` before this task. | — |

## Files

- CREATED `components/task-doctor-batch-dialog.component.ts`: 386 lines (no eslint max-lines warning)
- CREATED `components/task-doctor-batch-dialog.component.html`: 613 lines (the template, formatted with Prettier)
- CREATED `components/task-doctor-batch-dialog.component.spec.ts`: 403 lines, 17 tests
- MODIFIED `components/task-maintenance-dialog.component.ts`: 500 lines (it was 1498). Doctor code was removed, imports were trimmed, and `TaskDoctorBatchDialogComponent` is imported from the new file.
- MODIFIED `components/task-maintenance-dialog.component.spec.ts`: 313 lines. The doctor `describe` moved out, and the file is identical to `main` again.
- MODIFIED `services/tasks-store.service.ts`: `TaskHygieneApplyUnconfirmed`, `TaskHygieneError`, `expectedHygieneTotal`, progress batch latch, apply error mapping, Undo clears `diffError`
- MODIFIED `services/tasks-store.service.spec.ts`: 3 new tests, and 1 test extended (10 tests in the hygiene describe)
- MODIFIED `components/board/task-card.component.ts`: removed the duplicated comment text
- `tasks-view.component.ts` and `src/index.ts` did not change. `tasks-view` imports only `TaskMaintenanceDialogComponent`, and the doctor dialog was never exported from the lib barrel.

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| The expected progress total is `rowIds.length` minus the finishing rows over `queueCap` when the close-out hook is on. The brief asked for plain `rowIds.length`. | `rowIds.length` exactly; mirror the host cap rule | The host emits `total = toApply.length` after the X1.2 cap (`libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts:306-365`). With a plain `rowIds.length`, a capped batch would drop every real push. The dialog already mirrors the same rule for its X1 count. | yes |
| The batch id is latched from the first matching push. It is not derived from `plan.targetBranch`. | Parse the stamp from the branch name; latch | The branch naming (`hygieneBranchName(stamp)`) is a backend detail and not part of the shared contract | yes |
| The template moved to `templateUrl`. | Keep it inline (about 1000 lines in one file); `templateUrl` | An inline template keeps the file over the 700-line `max-lines` warning (`eslint.config.mjs:529`). The repo already uses `templateUrl` (for example `libs/frontend/chat/src/lib/components/templates/chat-view.component.ts`), and `jest-preset-angular` resolves it (the specs pass). | yes |
| The unconfirmed-apply error is a local store type. The shared `TasksHygieneErrorCode` was not extended. | Extend the shared union; local union | The host never sends this code. Changing the shared contract is outside this batch. | yes |
| `DIALOG_FOCUSABLE` is no longer exported. | Keep the export; make it module-private | Only the doctor dialog uses it, so nothing needs to share it | yes |

## Verification

- `npx tsc --noEmit --project libs/frontend/tasks-ui/tsconfig.lib.json`: exit 0 (`.ptah/tmp/fix-tsc.log`)
- `npx tsc --noEmit --project libs/frontend/tasks-ui/tsconfig.spec.json`: 13 errors, none in lines this round changed. Examples: `tasks-store.service.spec.ts(80,3)` missing `excluded`, `task-list.component.spec.ts`, `tasks-view.component.spec.ts`, and BigInt errors in `libs/shared`. These come from the spec tsconfig typing, and Jest does not report them (`.ptah/tmp/fix-tsc-spec.log`).
- `npx jest --config libs/frontend/tasks-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath` with the doctor, maintenance, store and task-card specs: 4 suites, 327 tests passed (`.ptah/tmp/fix-jest.log`). After Prettier rewrote the HTML, the doctor spec and `tasks-view.component.spec.ts` were run again: 2 suites, 89 tests passed (`.ptah/tmp/fix-jest2.log`).
- `npx eslint` on all changed files, including the HTML template: exit 0, 0 errors. 2 max-lines warnings that predate this round: `task-card.component.ts` (963) and `tasks-store.service.ts` (1577) (`.ptah/tmp/fix-eslint.log`).
- Not run: the `typecheck-templates` target (`ngc --noEmit`). The brief allows only the three focused commands. The coordinator should run `npm run verify -- -t typecheck-templates -p ptah-extension-webview`, because the template moved to an external file and gained new `@if (... && ...; as x)` expressions.

## Out-of-scope observations

- `tasks-store.service.ts` is far over the 700-line max-lines warning (1577 counted lines). A sibling-file split, like the `tab-persistence.ts` pattern, would be a separate task.
