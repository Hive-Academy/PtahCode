# Review brief: Tasks on a phone (B7a and B7c)

Review only. Change no product file. Worktree: the directory that holds this task folder.

- Diff: `git diff -- libs/frontend/tasks-ui`. B7a (board, columns, filter bar, header, view, detail) was written by Codex. B7c (list, detail header) was written by Claude.
- Requirements: `b7a-brief.md`, `b7c-brief.md` in this folder, and `.ptah/specs/TASK_2026_2617_3e1b/design-spec.md` sections 4.4 to 4.6, 6, 7, 8.
- Reports of the authors: `b7a-report.md`, `b7c-report.md`. Check the claims, do not trust them.

`compact` = `(max-width: 639.98px), (max-height: 499.98px) and (max-width: 1023.98px)`. So 844x390 is compact although it is wider than 768 px.
A foundation change on another branch gives every `ptahButton`, `ptahIconButton`, `ptahInput` and `ptahSelect` 44 px in `compact`. Do not report those.

## Look for

1. Lost capability: any filter, saved view, bulk action, status change, drag and drop, menu item, output, `data-testid` or accessible name that desktop had and that no longer works at any width.
   The filter bar has the largest diff: compare it with `HEAD` item by item.
2. State: the phone view choice (column, sheet open, list or board) must not write a saved desktop preference, and must survive a rotate and a workspace switch. Check effects that write signals, and stale state after a task leaves a column.
3. Focus and keyboard: sheet open and close, Back from detail, focus on an element that is hidden, Escape order, `inert` or `aria-hidden` left behind.
4. Landscape 844x390, and the change between breakpoints while a sheet, menu or drag is open.
5. `compact:` and `sm:/md:/lg:/min-[...]/max-[...]` on the same property of one element without `!`: the older variant wins in this Tailwind build.
6. Any change at 1024 px or wider. There must be none.
7. Specs that pass without testing the behavior they name.

## Checks

Never run `npm run verify`, `nx`, a build, `serve` or e2e. Focused tests only:
`node scripts/verify.mjs --exec --task b7-review -- npx jest --config libs/frontend/tasks-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`.
Never run a git command that changes the tree, index, stash or branch, and no `gh` command.

## Deliverable

`tasks-logic-review.md` in this folder, created early as a skeleton. First line: the `Reviewed-Run:` value from your task, copied as it is.
Then scope and checks, then numbered findings: severity (Blocking, Serious, Moderate, Minor), file and line, concrete failure (steps and wrong result), fix.
Report only failures you can show in the code. Last line: `Verdict: APPROVED` or `Verdict: REVISE`. No home paths, account names or email addresses: the repository is public.
