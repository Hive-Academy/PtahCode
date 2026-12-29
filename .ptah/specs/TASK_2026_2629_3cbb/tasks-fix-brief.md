# Tasks fix round (B7a and B7c)

Worktree: the directory that holds this task folder. Edit only `libs/frontend/tasks-ui` and this task folder.

## Objective

Fix the eight findings in `tasks-logic-review.md` (same folder). Read it first: it gives file, line, failure and fix.
The working tree holds your B7a work and the B7c work of another agent (`board/task-list.component.ts`, `detail/task-detail-header.component.ts`). Keep both.

## Required result

1. **Row and card menus open by tap on iOS Safari.** A tap on a `<button>` there gives it no focus, so a `:focus-within` dropdown never opens.
   Use explicit open state in `task-list.component.ts` and in `task-card.component.ts` ("Change status"): toggle on click, `aria-expanded`, close on pick, outside tap and Escape.
   Escape closes the menu first and does not clear the selection. Focus returns to the trigger. One menu is open at a time.
   Check the other `.dropdown` uses in `tasks-ui` (facet menus, `Manage`, `Views`): `<details>` is fine, `:focus-within` only is not.
2. **Filter count** counts each active filter once. In `compact`, an active text search shows the match count and a way to clear without opening Filters.
3. **Focus return** from detail works after a status change, Escape and a Command Palette open. Store the task ID, not the DOM node.
   Escape in detail closes the detail first and keeps a hidden board selection. Desktop gets the same correction, because the fault is not a layout matter.
4. **Header** never passes the right edge at 360 px or at 200 % text zoom. One row at normal zoom is the target.
5. **44 px** for each control the finding names, including the ones outside the first write set: `task-view-menu.component.ts:157` and its panel buttons,
   `task-folder-files.component.ts:141,208`, `task-metadata-editor.component.ts:101`.
6. **Landscape 844 x 390**: Views, search and Filters share one row; at least 180 px stay for the board or list; each menu stays inside the viewport and scrolls.
   Facet menus never pass the right edge at 360 px.
7. **List row at 360 px** fits with 44 px buttons: move the status to line 3 or shorten Start to its icon with the accessible name kept. The task ID stays on one line.
   Focus order follows the visual order, or the difference stays inside one line.
8. **Specs** for all of the above that jsdom can test. Remove assertions that pass without the behavior.

At 1024 px and wider the layout does not change. Never put `compact:` and `sm:/md:/lg:/min-[...]/max-[...]` classes for one property on one element without `compact:!`.
Do not add 44 px classes to `ptahButton`, `ptahIconButton`, `ptahInput` or `ptahSelect`: the shared CSS does that on another branch.
Keep every capability, output, `data-testid` and accessible name.

## Checks

Never run `npm run verify`, `nx`, a build, `serve` or e2e. From the worktree root:

- `node scripts/verify.mjs --exec --task b7-fix -- npx jest --config libs/frontend/tasks-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`
- `npx tsc --noEmit --project libs/frontend/tasks-ui/tsconfig.lib.json`
- `npx eslint <changed files>` and `npx prettier --check <changed files>`

Never run `git commit`, `git push`, `git stash`, `git restore`, `git checkout`, `git reset`, `git clean` or a `gh` command.

## Deliverable

`tasks-fix-report.md` in this folder, created early as a skeleton: per finding what changed with file and line, or why nothing changed; checks with exit codes;
decisions; visual check list. No home paths, account names or email addresses: the repository is public. Reply `WROTE: <path>` and one line.
