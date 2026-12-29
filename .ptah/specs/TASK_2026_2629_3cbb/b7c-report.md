# B7c report

All items of the brief are done. The in-app visual check in Electron, `typecheck-templates` and the independent review have not run.

## Files changed

All paths are in `libs/frontend/tasks-ui/src/lib/components/`.

| File | Effect in `compact` |
| --- | --- |
| `board/task-list.component.ts` | Row re-flow, visible status, 44 px group disclosure, menu options, checkbox and rollup |
| `board/task-list.component.spec.ts` | Four new tests in `phone layout`. Prettier also reformatted two existing lines |
| `detail/task-detail-header.component.ts` | "Back" text, wrapping folder ID, own row for the actions, 44 px status options |
| `detail/task-detail-header.component.spec.ts` | Three new tests. Prettier also reformatted one existing assertion that was not formatted at `HEAD` |

## Task list on a phone

- Line 1 is the title at full width. It shows two lines and then truncates. The full name stays in the DOM text and in `title`.
- Line 2 is the checkbox, ID, status, Start and the row menu. Status is a new badge (`task-row-status`) that only `compact` shows.
- Line 3 is the type, updated date, sub-task rollup and worktree badges. The write spinner, validation warning and bulk outcome also go here, so a status change does not move the controls in line 2.
- Description, estimate, labels, dependencies and executor use `compact:sr-only`. They leave the view but stay available to screen readers.
- The group disclosure is at least 44 x 44 px. The options of the row menu are 44 px high.
- The agent list in the row menu wraps long names. At its desktop width it would pass the right edge of a phone.
- The checkbox keeps its 16 px look. Its own hit area grows to 44 x 44 px, so a near miss does not open the task.

## Task detail header on a phone

- The button reads "Back" in `compact` and "Board" elsewhere. The accessible name stays "Back to board".
- The folder ID wraps. The breadcrumb also has the full folder name as its `title`.
- Start and Change status take their own row, aligned right. Status options are 44 px high.
- The status menu is limited to 50 % of the viewport height and scrolls, for a phone in landscape.

## Checks

| Check | Result |
| --- | --- |
| Focused Jest: list, detail header, detail and tasks-view specs | exit 0, 4 suites, 180 tests passed |
| `tsc --noEmit` with `tsconfig.lib.json` | exit 0 |
| `eslint` on the four files | exit 0, two warnings that existed before: `max-lines` and an unused `moved` assignment in `task-list.component.ts` |
| `prettier --check` on the four files | exit 0 |
| `tsc --noEmit` with `tsconfig.spec.json` (extra, not in the brief) | exit 2 |

- The spec type check fails in code that this change does not touch. The only error in my files is `task-list.component.spec.ts:43`, in the existing `makeGraph` helper. The others are in other specs and in `libs/shared`.
- ESLint skipped the Nx module-boundary rule because no project graph was cached. No imports changed.
- Neither `tsc` run compiles Angular templates. The coordinator must run `typecheck-templates`.

### Layout probe

I also rendered the two components outside the app, in headless Chromium with the compiled Tailwind stylesheet. The probe used one temporary spec file in `board/`, now deleted, and temporary files in `.ptah/tmp`. It does not replace the visual check.

- 360 x 800, 390 x 844 and 844 x 390: no horizontal overflow, and both open menus stay inside the viewport.
- 360 x 800: the whole second line fits, including Start. A tap 21 px from the checkbox center hits the checkbox; a tap 24 px away hits the row.
- 1280 x 800: the title and actions stay on one line, and the phone status badge is not shown. I did not compare it with a build of `HEAD`. Every added layout class has the `compact:` prefix, except `hidden` on the two phone-only elements.

## Decisions

All are reversible.

- **CSS only, with flex order.** The desktop DOM order stays, and no text is duplicated except the status and "Back".
- **No fixed row height exists.** The list renders 25 rows per group and then offers more. It has no virtual scroll, so taller rows are safe. Keyboard and selection code did not change.
- **Rollup and worktree badges stay visible.** The rollup is an action. The detail view does not show the worktree badges.
- **Hidden metadata is all in the detail view.** The sources are `task-detail.component.ts` (estimate, executor, labels, relations) and `task-folder-overview.component.ts` (description).

## Left out

- `ptahButton` and `ptahIconButton` controls (Start, row menu trigger, group plus, Show more, Back, Change status) are still below 44 px here. The brief assigns them to the parallel shared CSS change.
- In `compact`, focus goes from the checkbox to the rollup and then to Start, but Start is shown above the rollup. A fix needs a DOM change that also affects desktop.

## Visual check list

Check in Electron, in both themes:

1. List mode at 390 x 844 and 360 px: long and short titles, a pending row, a refused row, and a sibling worktree row.
2. The same rows after the shared 44 px button change is merged. By my estimate, line 2 then has about 5 px left at 360 px. If it does not fit, the actions wrap to the right of the next line.
3. The row menu on the first and last row, with Assign to agent open.
4. The header with and without Start, with the status menu open, also at 844 x 390.
5. List and detail header at 1280 x 800 against `main`.
6. On a real iPhone, if available: the row menu opens on tap. It depends on focus, and the probe used Chromium only.
