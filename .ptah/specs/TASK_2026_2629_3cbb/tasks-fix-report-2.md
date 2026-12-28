# Tasks fix round 2

## Changes

- **Item 1 — row/card lifecycle:** `libs/frontend/tasks-ui/src/lib/components/board/task-action-menu.ts:35` closes an owned menu whose trigger has left the document, releasing its document listeners through `closeTaskActionMenu` at line 23. `task-list.component.ts:927` and `task-card.component.ts:1055` run that cleanup after renders; their existing destroy hooks also close owned menus. `task-list.component.ts:645-656,948-957` keys each row menu by status and task ID, so a row recreated in another group renders closed immediately. Coverage: `task-list.component.spec.ts:125,155,180` and `task-card.component.spec.ts:97`.
- **Item 2 — focus and activation:** `task-action-menu.ts:97,111` adds and removes a capture-phase `focusin` listener using the existing containment check. Focus leaving the menu closes it; focus within it preserves item activation. Coverage: `task-list.component.spec.ts:198,216,233` for Tab, pointer tap, and keyboard activation.

## Focused checks

Output: `.ptah/tmp/b7-fix2.log`.

- `node scripts/verify.mjs --exec --task b7-fix2 -- npx jest --config libs/frontend/tasks-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/tasks-ui/src/lib/components/board/task-list.component.spec.ts libs/frontend/tasks-ui/src/lib/components/board/task-card.component.spec.ts` — final run passed: 2 suites, 192 tests. An earlier run failed the moved-row assertion; the status-aware key fixed it.
- `npx tsc --noEmit --project libs/frontend/tasks-ui/tsconfig.lib.json` — passed, exit 0.
- `npx eslint libs/frontend/tasks-ui/src/lib/components/board/task-action-menu.ts libs/frontend/tasks-ui/src/lib/components/board/task-list.component.ts libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts libs/frontend/tasks-ui/src/lib/components/board/task-list.component.spec.ts libs/frontend/tasks-ui/src/lib/components/board/task-card.component.spec.ts` — exit 0, 0 errors, 3 warnings (two file-length warnings and one unused-assignment warning in existing component code).
- `npx prettier --write` on those five changed files — completed.

## Clarifications Needed

None.

## Limitations

No visual check was needed for this logic and specs round, per the brief. The local skill catalog listed `ui-ux-designer`; `angular-developer`, `tailwind-css-patterns`, and `angular-frontend-patterns` were unavailable.
