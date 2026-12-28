# Tasks fix round report

## Findings

1. **Card and row actions on touch:** Added explicit, shared menu state in `libs/frontend/tasks-ui/src/lib/components/board/task-action-menu.ts:1`. The status and agent menus in `board/task-card.component.ts:363,856` and the actions menu in `board/task-list.component.ts:643` now toggle on click with `aria-expanded`. A pick, outside pointer tap, or Escape closes the open menu; Escape restores trigger focus before the row's selection handler runs. The menu state allows one open menu at a time. Facet, Manage, and Views use `<details>` or explicit state; their menus no longer depend on `:focus-within` alone.
2. **Filter count and compact search:** `filter/task-filter-bar.component.ts:651` counts `chips().length` once, including warning and archived chips. The compact search row at `:378` shows the match count and Clear while the filter options are collapsed.
3. **Detail focus return:** `tasks-view.component.ts:432,453,457,640,706` stores the opening task ID, including Command Palette opens, and finds the current card or row after closing detail. Escape closes detail through the same path before touching board selection. A workspace change clears the saved ID.
4. **Header width:** `task-board-header.component.ts:72,134` lets controls wrap as needed and hides the visible Manage label in compact while retaining its accessible name. Normal phone width can keep one row when it fits; text zoom can wrap rather than overflow.
5. **44 px controls:** Added compact minimum height to the metadata disclosure (`detail/task-detail.component.ts:311`), warning and archived labels (`filter/task-filter-bar.component.ts:483,497`), Views disclosure and panel buttons (`filter/task-view-menu.component.ts:155,167`), folder breadcrumbs and file rows (`detail/task-folder-files.component.ts:141,208`), and label removal (`detail/task-metadata-editor.component.ts:103`). Shared button, icon button, input, and select styles were left to their own CSS.
6. **Short landscape and menu bounds:** `filter/task-filter-bar.component.ts:194` clamps facet menus to the viewport and limits menu height to 50dvh. Its landscape layout lets Views, search, and Filters share a row. The card, row, Views, and Manage menus also have compact height limits and internal scrolling (`board/task-card.component.ts:374,864`, `board/task-list.component.ts:653`, `filter/task-view-menu.component.ts:195`, `task-board-header.component.ts:137`). Rendered board height still needs a visual check.
7. **Narrow list row and focus order:** `board/task-list.component.ts:332,595` keeps the task ID on one line, hides Start text in compact while keeping its accessible name, and places actions after rollup in visual order to follow DOM tab order. Rendered fit at 360 px and 200% text zoom still needs a visual check.
8. **Regression specs:** Expanded `board/task-card.component.spec.ts`, `board/task-list.component.spec.ts`, `filter/task-filter-bar.component.spec.ts`, and `tasks-view.component.spec.ts` for menu click/close/focus, single filter counting, compact search controls, facet viewport position, recreated card and list focus, Escape selection, and Command Palette. Removed the facet assertion that could pass while the panel remained closed. Earlier B7a and B7c specs remain intact.

## Checks

| Check | Exit | Result |
| --- | ---: | --- |
| Focused Jest, eight task UI suites with `scripts/verify.mjs --exec --task b7-fix` | 0 | 389 tests passed |
| Focused Jest, final card and filter suites after added cases | 0 | 171 tests passed |
| `npx tsc --noEmit --project libs/frontend/tasks-ui/tsconfig.lib.json` | 0 | Passed after source changes |
| `npx eslint` on 14 changed source/spec files | 0 | Four existing warnings: max-lines in card, list, and filter; no-useless-assignment in list |
| `npx prettier --check` on 14 changed source/spec files | 0 | Passed |
| `git diff --check` | 0 | Passed |
| Ptah diagnostics on 10 requested source files | 0 requested errors | 11 existing errors reported in sibling specs/shared files |

An initial focused Jest run failed on assertions that matched `compact:flex-none` as `flex-none` and counted duplicated visible text. The assertions were corrected and the focused suites passed. The browser tool had no active rendered session. No build or serve command was run, as required by the brief.

## Decisions

- A shared menu controller keeps the card and list actions mutually exclusive and handles document level outside taps and Escape consistently. Native `<details>` remains for existing facet, Manage, and Views controls.
- Compact viewport rules handle the short landscape case; no layout rule was added for widths at or above 1024 px.
- The B7c list and detail header work already in this worktree was preserved.

## Visual check list

- In Electron, check board and list at 360 px in both themes: header stays within the viewport, card and row menus open by tap, all named controls have 44 px targets, task ID remains on one line, and tab order follows the rows.
- At 200% text zoom, check the header wraps without horizontal overflow and list controls remain reachable.
- At 844 × 390, check Views, search, and Filters share one row; at least 180 px of board/list remains; every menu stays inside the viewport and scrolls.
- At 1024 px and wider, compare the board, list, filters, and detail layout against the prior desktop behavior.
