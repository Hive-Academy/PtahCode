Reviewed-Run: 3c26f96e-fa6d-4d20-9d8b-f80e515bb29f

# Code Logic Review — Tasks on a phone (B7a and B7c)

## Scope and Checks

Reviewed all 14 modified files under `libs/frontend/tasks-ui` against `b7a-brief.md`, `b7c-brief.md`, `b7a-report.md`, `b7c-report.md`, `tasks-review-brief.md`, and `.ptah/specs/TASK_2026_2617_3e1b/design-spec.md` (sections 4.4–4.6, 6, 7, 8), plus sibling components (`task-card.component.ts`, `task-view-menu.component.ts`, `task-bulk-bar.component.ts`, `task-folder-files.component.ts`, `task-metadata-editor.component.ts`, `tasks-store.service.ts`, `task-view-mode.service.ts`).

Changed files inspected in full:
- `libs/frontend/tasks-ui/src/lib/components/tasks-view.component.ts` (+ `.spec.ts`)
- `libs/frontend/tasks-ui/src/lib/components/task-board-header.component.ts`
- `libs/frontend/tasks-ui/src/lib/components/board/task-board.component.ts` (+ `.spec.ts`)
- `libs/frontend/tasks-ui/src/lib/components/board/task-column.component.ts` (+ `.spec.ts`)
- `libs/frontend/tasks-ui/src/lib/components/board/task-list.component.ts` (+ `.spec.ts`)
- `libs/frontend/tasks-ui/src/lib/components/filter/task-filter-bar.component.ts` (+ `.spec.ts`)
- `libs/frontend/tasks-ui/src/lib/components/detail/task-detail.component.ts`
- `libs/frontend/tasks-ui/src/lib/components/detail/task-detail-header.component.ts` (+ `.spec.ts`)

Checks executed in this review:
- Focused Jest (`node scripts/verify.mjs --exec --task b7-review -- npx jest --config libs/frontend/tasks-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath ...` on all 8 component spec suites): exit 0, 8 passed, 260 tests passed (jsdom only — does not compute CSS media queries or visual layout).
- `npx tsc --noEmit --project libs/frontend/tasks-ui/tsconfig.lib.json`: exit 0.
- `npx eslint` on the 8 changed source `.ts` files: exit 0 (4 warnings in existing/pre-existing code: `task-board.component.ts:196`, `task-list.component.ts:797`, `task-list.component.ts:1249`, `task-filter-bar.component.ts:895`).
- `npx prettier --check` on the 8 changed source `.ts` files: exit 0.
- `ptah_get_diagnostics` on the 8 changed source `.ts` files: 0 errors in the requested files; 11 pre-existing errors in sibling specs (`task-card.component.spec.ts:141,987`, `task-list.component.spec.ts:42`, `tasks-view.component.spec.ts:86`, `task-views.service.spec.ts:83`, `tasks-store.service.spec.ts:79`) and `libs/shared`.
- Not run (forbidden in lane): `typecheck-templates` (`ngc`), Electron build/serve, or live visual verification at 360/390/844/1280 px.

No `compact:` + `sm:/md:/lg:/min-[...]/max-[...]` collision on the same element was found in `libs/frontend/tasks-ui/src/lib/components/`. Layout classes at `1024px+` (`expanded`) are preserved via `compact:` / `display: contents` scoping, except where behavioral defects below affect all widths or touch hosts.

---

## Findings

### 1. Blocking — List row actions menu (`Task actions`) relies on CSS `:focus-within` and fails to open on touch devices without button focus-on-tap

- **File**: `libs/frontend/tasks-ui/src/lib/components/board/task-list.component.ts:632-812` (sibling gap in `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts:352-382` and `:831-914`)
- **Concrete failure**:
  1. In `task-list.component.ts:632-645`, `Task actions` uses DaisyUI's CSS-only `<div class="dropdown dropdown-end">` with `<button type="button" ptahIconButton ... (click)="$event.stopPropagation()">`. DaisyUI `.dropdown` reveals `.dropdown-content` via `:focus-within`.
  2. On mobile WebKit / iOS Safari, tapping a `<button>` does not move DOM focus to the button, so `:focus-within` never matches and tapping `Task actions` does not open the menu at all — blocking `Move to` (status change), `Start isolated`, and `Assign to agent…` in list mode on iPhone.
  3. Even in browsers that focus on tap, tapping `Task actions` a second time does not close the menu, and pressing `Escape` does not close the menu — `TaskListComponent.onKeyDown` (`:1236-1241`) intercepts `Escape` and emits `escapePressed`, which clears the selection in `TasksViewComponent` while leaving the dropdown open.
  4. On Kanban cards (`task-card.component.ts:352-382`), the `Change status` menu uses the same `:focus-within` `.dropdown` (and its raw `<button>` menu items lack `compact:min-h-11`). `b7a-brief.md` item 2 required checking whether the existing status-change menu is reachable by touch and reporting if a file outside the write set needed fixes; `b7a-report.md` assumed `task-card.component.ts:352-380` already worked by tap.
- **Fix**: Replace `<div class="dropdown dropdown-end">` in `task-list.component.ts:632` with explicit signal-backed open/close state (matching `task-detail-header.component.ts:142-168`: toggle on click, close on `Escape` before `escapePressed`, close on outside click/`focusout`, close on pick) or native `<details class="dropdown dropdown-end">` with `Escape` handling. Flag `task-card.component.ts:352-382` for the same touch fix plus `compact:min-h-11` on menu buttons.

---

### 2. Serious — `TaskFilterBarComponent.activeControlCount` double-counts `Warnings only` and `Show archived`

- **File**: `libs/frontend/tasks-ui/src/lib/components/filter/task-filter-bar.component.ts:584-589`, `:930-941`, `:323-326`
- **Concrete failure**:
  1. In `chips()` (`:930-941`), enabling `hasValidationIssues` appends a `'issues'` chip (`Only: with warnings`) and enabling `showArchived` appends an `'archived'` chip (`Include: archived`).
  2. `activeControlCount` (`:584-589`) computes `this.chips().length + Number(this.filter().hasValidationIssues) + Number(this.filter().showArchived)`.
  3. Toggling `Warnings only` sets `chips().length` to `1` and `Number(hasValidationIssues)` to `1`, so the `Filters` button renders `Filters (2)` when 1 filter is active; enabling both `Warnings only` and `Show archived` renders `Filters (4)` when 2 filters are active.
  4. Additionally, when only free-text search (`task-filter-text`) is active in `compact`, `activeControlCount()` is `0` while `task-filter-count` (`:485-495`) and `task-filter-clear` (`:497-511`) are hidden inside `#task-filter-options` (`display: none`), so a phone user typing a search query gets neither a match count nor a `Clear` button without first expanding `Filters`.
- **Fix**: Remove `+ Number(this.filter().hasValidationIssues) + Number(this.filter().showArchived)` from `activeControlCount()` (`:584-589`) so it counts `this.chips().length` once (plus `1` if `this.filter().text.trim().length > 0` if text is meant to count, or surface `task-filter-count` and `Clear` outside `#task-filter-options` in `compact`).

---

### 3. Serious — Focus return on closing detail fails after status change, on `Escape`, and on Command Palette opens

- **File**: `libs/frontend/tasks-ui/src/lib/components/tasks-view.component.ts:429`, `:448-468`, `:630-632`, `:693-714`
- **Concrete failure**:
  1. **Status change while in detail**: `onOpenTask` (`:448-454`) caches the DOM node `this.openingRow`. If the user opens a task, changes its status in `TaskDetailHeaderComponent`, and `TasksStore` reloads the board, the task moves to another column/group. Angular destroys the original `<ptah-task-card>` / list row and creates a new one in the target column/group. Clicking `Back` runs `onCloseTask()` (`:463`), where `row.isConnected` is `false`, so focus is silently dropped to `document.body`.
  2. **Closing via `Escape`**: `onDetailEscape` (`:706-714`) calls `onBoardEscape()` (`:693-699`), which calls `this.store.closeTask()` directly (`:698`) instead of `this.onCloseTask()`. Pressing `Escape` in detail never returns focus to `openingRow` and leaves `this.openingRow` stale. (Also, if the user had checked a task on the board before opening detail, `onBoardEscape()` clears the hidden board's selection on the first `Escape` instead of closing detail.)
  3. **Opening via Command Palette**: `onPaletteRun` (`:631`) calls `this.store.openTask(action.taskId)` instead of `this.onOpenTask(action.taskId)`, leaving `this.openingRow` stale from an earlier open (clicking `Back` focuses the previous task's row instead of the one just opened) or `null`.
- **Fix**: Store `openingTaskId: string | null` (set in both `onOpenTask` and `onPaletteRun('openTask')`, cleared in `onCloseTask` and on workspace change), route detail-closing in `onBoardEscape()` through `this.onCloseTask()`, and in `onCloseTask()` query `[data-task-id]` matching `openingTaskId` inside `afterNextRender` so focus still lands on the row even after a status change recreated it in another column/group.

---

### 4. Serious — `TaskBoardHeaderComponent` `compact:flex-nowrap` overflows past the right edge at 360 px

- **File**: `libs/frontend/tasks-ui/src/lib/components/task-board-header.component.ts:72-74`
- **Concrete failure**:
  1. `<div class="flex flex-wrap items-center gap-2 compact:flex-nowrap compact:gap-1">` forces `Kanban`, `List`, `Commands` (44 px from shared compact CSS), `Manage` (`btn-sm` with visible `"Manage"` label + ellipsis icon), and `New Task` (44 px) onto a single non-wrapping line in `compact`.
  2. At a 360 px viewport (with `compact:px-2` = 16 px padding, 344 px available) or at 200% text zoom (`design-spec.md` §8), the five controls exceed 344 px and `compact:flex-nowrap` forces `New Task` past the right edge instead of wrapping.
- **Fix**: Remove `compact:flex-nowrap` so the control group can wrap within 360 px (and optionally hide `"Manage"` text via `<span class="compact:hidden">Manage</span>` while keeping its `aria-label`, matching `Commands` and `New Task`, so it fits cleanly on one row at normal zoom).

---

### 5. Serious — Raw interactive controls below 44 px touch target in `compact`

- **File**: `libs/frontend/tasks-ui/src/lib/components/detail/task-detail.component.ts:310-314`; `libs/frontend/tasks-ui/src/lib/components/filter/task-filter-bar.component.ts:417-449`
- **Concrete failure**:
  1. In `task-detail.component.ts:310-314`, the `Edit metadata` disclosure `<summary class="cursor-pointer select-none rounded-btn py-1 text-base-content-muted ...">` is a raw interactive element (~24 px tall) in the B7a write set and was not given `compact:min-h-11`.
  2. In `task-filter-bar.component.ts:417-449`, the `<label class="flex cursor-pointer items-center gap-1">` wrappers for `Warnings only` and `Show archived` wrap `ptahCheckbox` (16–20 px; the shared 44 px CSS applies to `ptahButton`, `ptahIconButton`, `ptahInput`, `ptahSelect`, not `ptahCheckbox`) without `compact:min-h-11`, unlike `<label class="... compact:min-h-11">` in `TaskFacetMenuComponent:161`.
  3. Out-of-write-set sibling controls on the same surface also remain below 44 px in `compact` and were not listed in either report: `task-view-menu.component.ts:157` (`Views` `<summary>` and its panel raw buttons), `task-folder-files.component.ts:141,208` (`min-h-8` breadcrumbs and `min-h-9` file rows), `task-metadata-editor.component.ts:101` (12 px label remove button).
- **Fix**: Add `compact:flex compact:min-h-11 compact:items-center` to `<summary>` at `task-detail.component.ts:311` and `compact:min-h-11` to the two `<label>` elements at `task-filter-bar.component.ts:417,430`; record the out-of-write-set files for follow-up.

---

### 6. Serious — `844x390` landscape toolbar stacking and dropdown height/horizontal overflow in `compact`

- **File**:
  - `libs/frontend/tasks-ui/src/lib/components/tasks-view.component.ts:210-211` and `libs/frontend/tasks-ui/src/lib/components/filter/task-filter-bar.component.ts:305`
  - `libs/frontend/tasks-ui/src/lib/components/board/task-list.component.ts:648`
  - `libs/frontend/tasks-ui/src/lib/components/filter/task-filter-bar.component.ts:156`
- **Concrete failure**:
  1. At `844x390` landscape (which matches `compact` via `(max-height: 499.98px) and (max-width: 1023.98px)`), `<ptah-task-filter-bar class="... compact:w-full compact:flex-none">` forces `Views` onto row 1, `task-filter-text` (`compact:w-full`) onto row 2, and `Filters` onto row 3 even though 844 px of horizontal space is available. Combined with the 48 px shell bar, ~53 px board header, and ~28 px `From disk` rail, top chrome consumes ~293 px of 390 px, leaving ~97 px (~45 px with 1 active chip) for the board/list.
  2. In `task-list.component.ts:648`, `.dropdown-content` grows to ~386 px for startable tasks (`compact:[&_button]:min-h-11` across `Start isolated`, `Assign to agent…`, and 6 statuses) with no `compact:max-h-[50dvh] compact:overflow-y-auto compact:flex-nowrap` (unlike `task-detail-header.component.ts:167`), overflowing a 390 px landscape viewport.
  3. In `task-filter-bar.component.ts:156`, `TaskFacetMenuComponent`'s `ul.dropdown-content` uses `max-h-72` (288 px, overflowing `844x390` landscape) and left-aligned `.dropdown` with `w-[min(15rem,calc(100vw-1rem))]` (240 px). When `#task-filter-options.is-open` wraps menus onto rows on a 360–390 px screen, menus positioned on the right half (`Executor`, `Structure`, `Relations`) open 240 px rightward from their trigger and extend past the right edge of the viewport.
- **Fix**: Cap height on both `task-list` (`:648`) and `task-facet-menu` (`:156`) dropdowns with `compact:max-h-[50dvh] compact:flex-nowrap compact:overflow-y-auto`, constrain/position `task-facet-menu` popovers within the viewport on narrow widths (e.g. viewport-clamped popover or CDK overlay), and avoid forcing `Views`, search, and `Filters` onto three separate rows when `compact` viewport width is >= 640 px (landscape).

---

### 7. Moderate — `TaskListComponent` Line 2 width pressure at 360 px and visual/focus order split

- **File**: `libs/frontend/tasks-ui/src/lib/components/board/task-list.component.ts:297, 326, 337, 528, 589`
- **Concrete failure**:
  1. At 360 px viewport (`334px` inner width after `compact:px-3` and `border-l-2`), Line 2 (`order-2` + `order-3`) packs checkbox (`32px` net with `-ml-3`), `task.id` (`~114px` for `TASK_2026_2629_3cbb`), `task-row-status` (`~72px`), `task-row-actions` (`Start` + `Task actions`, ~110–126 px once shared 44 px button CSS is applied), plus `24px` of `gap-x-2` = ~352–368 px > 334 px. Because `task.id` has `compact:min-w-0 compact:shrink compact:break-all`, it crushes into multi-line character breaks (or pushes actions onto another wrap line at 200% zoom).
  2. Visual `compact:order-*` puts `task-row-actions` (`order-3`, Line 2) above `task-row-rollup` (`order-6`, Line 3), while DOM order keeps `task-row-rollup` before `task-row-actions`, so Tab focus jumps from Line 2 down to Line 3 (`rollup`) and back up to Line 2 (`Start` / `Task actions`).
- **Fix**: Either hide the `"Start"` text label in `compact` (keeping `aria-label`, matching `task-board-header`) or move `task-row-status` to Line 3 (`meta`), and verify Line 2 fit against the shared 44 px button CSS in Electron.

---

### 8. Moderate — Unit specs miss the modified behaviors and bugs above

- **File**:
  - `libs/frontend/tasks-ui/src/lib/components/filter/task-filter-bar.component.spec.ts:68-83`
  - `libs/frontend/tasks-ui/src/lib/components/tasks-view.component.spec.ts:1871-1880`
  - `libs/frontend/tasks-ui/src/lib/components/board/task-board.component.spec.ts:9-17`
- **Concrete failure**:
  1. `task-filter-bar.component.spec.ts:68-83` only passes `{ statuses: ['done'] }`, never testing `hasValidationIssues` or `showArchived` (missing Finding 2), and asserts `at(host, 'facet-menu-status') !== null`, which passes even before `toggle.click()` because CSS `display: none` keeps the element in the DOM.
  2. `tasks-view.component.spec.ts:1871-1880` only tests clicking `task-detail-back` on an unchanged Kanban card, missing `Escape`, status changes inside detail, list mode, and Command Palette opens (Finding 3).
  3. `task-board.component.spec.ts:9-17` only checks 3 of the 6 added classes (omitting `compact:snap-x` and `min-w-0`), while `task-board-header.component.spec.ts`, `task-column.component.spec.ts`, and `task-detail.component.spec.ts` have no new assertions covering their compact changes.
- **Fix**: Add regression tests covering `activeControlCount` with `hasValidationIssues` and `showArchived`, focus return across `Escape` / status change / list mode / Command Palette, and header/detail compact behavior.

Verdict: REVISE
