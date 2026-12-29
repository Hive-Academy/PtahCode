# Fix G — close-out worktree replacement

Fixed findings 3 and 7 in `sqlite-task-end.store.ts` and added regression coverage in `sqlite-task-end.store.spec.ts`.

## Changes and coverage

- Concrete replacements now include a branch correction at the same normalized path. The store still requires a linked run, linked input, a nonblank branch, a concrete path, matching identity and two pending or refused cleanup steps.
- For concrete replacements, refused worktree and branch steps return to pending with reason and detail cleared and attempts preserved. Tests cover `git-refused`, `worktree-not-clean-and-merged`, `worktree-removal-pending`, `no-task-worktree` and null reasons. Tests also verify that `pending-user-approval` and `learning-pending` remain unchanged.
- Placeholder enrichment now blocks while either cleanup step runs and sets `linked = 1` with the concrete path. Tests cover each running step and promotion of an unlinked placeholder while retaining a Git refusal. Only `no-task-worktree` refusals reset on this path.

## Focused checks

1. `npx jest --config libs/backend/task-end-hook/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.spec.ts libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.spec.ts`

   Passed, exit 0. Both suites passed, 60 tests passed and one Windows-only reconciliation test was skipped. Node warned about loading the Jest TypeScript configuration as an ES module.

2. `npx tsc --noEmit --project libs/backend/task-end-hook/tsconfig.lib.json`

   Passed, exit 0, no diagnostics.

3. `npx eslint libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.spec.ts`

   Passed, exit 0. No errors. One `max-lines` warning in the store at line 797 (897 counted lines, limit 700).
