Reviewed-Run: 896acd6b-6d04-4764-860b-0de9121a8e48

# Code Logic Re-Review — Tasks fix round (B7a and B7c)

## Checks Run

- Focused Jest (`node scripts/verify.mjs --exec --task b7-rereview -- npx jest --config libs/frontend/tasks-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath ...` on all 12 modified component spec suites): exit 0, 12 suites passed, 469 tests passed (jsdom only).
- `ptah_get_diagnostics` on the 10 modified/new source files: 0 errors in requested files (11 pre-existing errors in sibling spec files and `libs/shared`).

## Prior Findings Status

| Finding | Fixed | Evidence |
| --- | --- | --- |
| 1. Touch `:focus-within` dropdowns on list/card actions | Yes (see New Findings 1–2) | `libs/frontend/tasks-ui/src/lib/components/board/task-action-menu.ts:11-107`, `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts:357-376,836-867,1038-1053`, `libs/frontend/tasks-ui/src/lib/components/board/task-list.component.ts:636-655,921-949` |
| 2. Filter `activeControlCount` double-counting & compact search | Yes | `libs/frontend/tasks-ui/src/lib/components/filter/task-filter-bar.component.ts:375-392,651,992-1004` |
| 3. Detail focus return (status move, Escape, Command Palette) | Yes | `libs/frontend/tasks-ui/src/lib/components/tasks-view.component.ts:432,452-476,558-562,643-645,706-714,721-729` |
| 4. Header `compact:flex-nowrap` 360 px overflow | Yes | `libs/frontend/tasks-ui/src/lib/components/task-board-header.component.ts:72,125-135,239` |
| 5. Raw interactive controls below 44 px in `compact` | Yes | `libs/frontend/tasks-ui/src/lib/components/detail/task-detail.component.ts:310-312`, `libs/frontend/tasks-ui/src/lib/components/filter/task-filter-bar.component.ts:482-498`, `libs/frontend/tasks-ui/src/lib/components/filter/task-view-menu.component.ts:155-163,167`, `libs/frontend/tasks-ui/src/lib/components/detail/task-folder-files.component.ts:141,208`, `libs/frontend/tasks-ui/src/lib/components/detail/task-metadata-editor.component.ts:103` |
| 6. `844x390` landscape toolbar & dropdown height/bounds | Yes | `libs/frontend/tasks-ui/src/lib/components/filter/task-filter-bar.component.ts:160,194-224,320-329`, `libs/frontend/tasks-ui/src/lib/components/board/task-list.component.ts:654`, `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts:375,865`, `libs/frontend/tasks-ui/src/lib/components/filter/task-view-menu.component.ts:195`, `libs/frontend/tasks-ui/src/lib/components/task-board-header.component.ts:137`, `libs/frontend/tasks-ui/src/lib/components/detail/task-detail-header.component.ts:167` |
| 7. List row 360 px fit & visual/DOM focus order | Yes | `libs/frontend/tasks-ui/src/lib/components/board/task-list.component.ts:283,303,332-350,426,534,583,595,633` |
| 8. Regression specs for modified behaviors | Yes | `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.spec.ts:67-95`, `libs/frontend/tasks-ui/src/lib/components/board/task-list.component.spec.ts:91-123`, `libs/frontend/tasks-ui/src/lib/components/filter/task-filter-bar.component.spec.ts:82-160`, `libs/frontend/tasks-ui/src/lib/components/tasks-view.component.spec.ts:1332-1361,1773-1796,1892-1903,1920-1958,1990-2021`, `libs/frontend/tasks-ui/src/lib/components/board/task-board.component.spec.ts:70-80` |

## New Findings

### 1. Serious — `TaskListComponent` row removal or re-render leaves `task-action-menu` open on detached DOM and leaks document listeners

- **File**: `libs/frontend/tasks-ui/src/lib/components/board/task-action-menu.ts:11-33,46-106`; `libs/frontend/tasks-ui/src/lib/components/board/task-list.component.ts:263,922,943-949`
- **Detail**:
  1. `TaskListComponent` passes `this` (the single list component instance) as `owner` for every `@for` row (`kind = task.id`) and only calls `closeOwnedTaskActionMenu(this)` when `TaskListComponent` itself is destroyed (`task-list.component.ts:922`).
  2. When a row's `Task actions` menu is open and the row is removed (filter change or group collapse) or moved to another status group (`tasks:changed` push or status update), Angular destroys the old row DOM without destroying `TaskListComponent`.
  3. If the row is **removed**, `openMenu()` stays set with a detached `container`/`trigger`/`panel` and all four capture-phase document listeners (`pointerdown`, `click`, `keydown`, `scroll`) remain attached; the next `Escape` keypress anywhere is swallowed (`preventDefault()` + `stopPropagation()`) while doing nothing visible.
  4. If the row **moves** to another group and is recreated for the same `task.id`, `isTaskActionMenuOpen(this, task.id)` still returns `true`, so the recreated row renders visibly open (`display: flex`, `aria-expanded="true"`) while `openMenu` still references the old detached `container`/`trigger`/`panel`. Clicking any option in the recreated menu fails `!oldContainer.contains(target)` in `onOutside` on `pointerdown` and closes the menu before `click` can run the action, and `Escape` attempts to focus the detached old trigger.
- **Fix**: Close the open menu in `TaskListComponent` whenever `groups()` updates and the tracked row's trigger is no longer connected (or guard `current.container.isConnected` and close/clean up via an `effect()` in `TaskListComponent` / connection check).

### 2. Moderate — `task-action-menu` stays open when desktop keyboard `Tab` or `Arrow*` moves focus away

- **File**: `libs/frontend/tasks-ui/src/lib/components/board/task-action-menu.ts:77-106`; `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts:357,836`; `libs/frontend/tasks-ui/src/lib/components/board/task-list.component.ts:636`
- **Detail**:
  1. Previously, DaisyUI `.dropdown` (`:focus-within`) closed the menu automatically at desktop width when keyboard focus moved outside `.dropdown` (for example, pressing `Tab` past the last item or using `ArrowDown`/`ArrowUp`/`ArrowLeft`/`ArrowRight` in `TaskBoardComponent` / `TaskListComponent`).
  2. `task-action-menu.ts` registers `pointerdown`, `click`, `keydown` (`Escape`), and `scroll`, with no `focusin` check. Moving focus elsewhere by keyboard leaves the previous card/row menu open over neighboring content until a click, scroll, or `Escape`.
- **Fix**: Register a capture-phase `focusin` listener on `document` alongside `pointerdown`/`click` using the same `!container.contains(target)` check (`focusin` does not fire on iOS Safari tap-without-focus, so touch behavior is unaffected while desktop `Tab`/`Arrow*` navigation closes the menu).

Verdict: REVISE
