# Tasks, second and last fix round

Source: `tasks-logic-review-2.md`, "New Findings". Work only in `libs/frontend/tasks-ui`, in this worktree.

1. **Serious.** An open row menu must close, and its document listeners must be removed, when its row is removed or recreated (filter, group collapse, status move). A recreated row must show a closed menu, and the next Escape must not be swallowed. Cards in `task-card.component.ts` need the same guarantee.
2. **Moderate.** Close the open menu when keyboard focus leaves its container (capture-phase `focusin` on `document`, same containment check). A tap on a menu item must still run its action.

Add one spec for each case: row removed, row moved to another group, Escape after removal, Tab out of the menu, and item activation by pointer and by keyboard.

Rules: no git commit, push, stash, restore, reset or checkout; no `gh`, `npm run verify`, `nx`, build or e2e. Run the board and list specs with `node scripts/verify.mjs --exec --task b7-fix2 -- npx jest --config libs/frontend/tasks-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, then `npx tsc --noEmit --project libs/frontend/tasks-ui/tsconfig.lib.json` and `npx eslint <changed files>`.

Deliverable: `tasks-fix-report-2.md` in this folder: `file:line` for each item, commands with results, open points.
