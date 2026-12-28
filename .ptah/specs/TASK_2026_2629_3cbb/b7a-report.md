# B7a report

## Files changed

- `tasks-view.component.ts`, `tasks-view.component.spec.ts`: compact spacing for the view bar and disk row; the filter takes its own row; Back returns focus to the task row that opened detail, covered by a regression test.
- `task-board-header.component.ts`: tighter compact header; icon controls retain accessible names; raw Manage controls gain 44 px touch targets.
- `board/task-board.component.ts`, `board/task-board.component.spec.ts`: compact horizontal snap scroller within the board viewport, with `overflow-x-auto` and `overflow-y-hidden`; test pins the guard classes.
- `board/task-column.component.ts`, `board/task-column.component.spec.ts`: populated lanes use 88% width and snap at their host element in compact. Empty Cancelled rail keeps its existing narrow state. Existing sizing test now checks the exact desktop class.
- `filter/task-filter-bar.component.ts`, `filter/task-filter-bar.component.spec.ts`: full-width compact search, a Filters disclosure with active facet count, 44 px raw targets, and a disclosure test. The options remain in the same flex row on desktop through `display: contents`.
- `detail/task-detail.component.ts`: narrower compact padding and wrapping in the existing single-column detail grid. Metadata remains below the reader in that layout.

## Decisions

- **Compact layout via CSS; transient disclosure state via a signal.** The approved design and `LayoutBreakpointService` define compact as width below 640 px, or height below 500 px while narrower than 1024 px. This is reversible without migrating saved state; desktop layout and saved state paths were not edited.
- **Use the existing Change status path.** The card already has a clickable menu in `board/task-card.component.ts:352-380`; the detail header also has a status menu. Adding a second selector would duplicate that action. Reversible if touch review finds the dropdown unusable; touch behavior needs the visual check below.
- **Collapse filter options by default in compact.** This reserves task height while active chips stay visible and individually removable; the Filters button announces the active count. The choice is reversible by changing the transient default.
- The detail header already moves focus to its Back control on open (`detail/task-detail-header.component.ts:283-290`). The parent now returns focus to the opening row on Back.

## List mode at 390 px (read-only)

- `board/task-list.component.ts:864` defaults its separate `compact` input to false; `tasks-view.component.ts:279-297` does not bind it. At phone width the list still renders description and all metadata (`task-list.component.ts:379-540`) and the visible Start text (`:600-603`). The title is squeezed between the fixed ID, checkbox and action group (`:269-318`, `:561-618`) and truncates early.
- The group disclosure is a raw button inside a `min-h-10` header (`task-list.component.ts:185-197`), so its touch target is below the required 44 px. The row action menu's raw options (`:619-670`) likewise lack compact 44 px sizing. These need an edit to the read-only list file.

## Checks

- Focused Jest, six scoped specs: exit 0, 6 suites and 185 tests passed. An earlier run exited 1 because a pre-existing test used substring matching for `flex-none`; the new `compact:flex-none` class matched it. The exact-class assertion and final run pass.
- `npx tsc --noEmit --project libs/frontend/tasks-ui/tsconfig.lib.json`: exit 0.
- `npx eslint` on the 10 changed source/spec files: exit 0, two warnings in existing code (`task-board.component.ts:196` unused assignment; filter bar already exceeded the 700-line limit). The Nx module-boundary rule also reported no cached ProjectGraph.
- `npx prettier --check` on those files: exit 0.
- Final `ptah_get_diagnostics`: no edited source errors. It reports 11 existing cross-project/spec errors, including `tasks-view.component.spec.ts:86`, which was also present in the first diagnostics pass before the test edit. The scoped library TypeScript check above passes.

## Remaining work and visual review

- The visible detail header button says “Board” rather than “Back” (`detail/task-detail-header.component.ts:75-88`). Its accessible name is “Back to board”. The header file is outside this lane's write set; change its visible text there.
- The detail breadcrumb truncates long folder IDs (`detail/task-detail-header.component.ts:89-95`) and has no full-name title. That header file is outside the write set; add wrapping or a full-name presentation there.
- In Electron, check 390 x 844 and 360 px in both themes: at least half of the height remains for tasks; the next lane peeks into view; horizontal swipes snap while each lane scrolls vertically; the Cancelled rail stays usable; the existing card status menu opens by tap; filter menus, chips, header menu and detail actions remain inside the right edge. Check 1280 x 800 desktop for unchanged layout. This CLI lane did not build or run a visual scenario, as instructed.
