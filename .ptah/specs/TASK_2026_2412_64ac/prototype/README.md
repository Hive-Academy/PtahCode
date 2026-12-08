# Prototype - TASK_2026_2412_64ac (phase 0 UI)

Visual contract for `../design-spec.md`. Static, no backend, never imported by app code.

## How to open

Open `index.html` directly in a browser (works offline, no server). URL parameters jump to a state:
`?surface=doctor|drawer|filter|board|inspector&state=<state>&theme=light&sidebar=1`.

## Screens and states

| Tab | Surface (target file) | States |
|---|---|---|
| 1 Review stale tasks | New `TaskDoctorBatchDialogComponent` in `task-maintenance-dialog.component.ts` | populated, partial (selection), scanning (loading), empty, applying (progress), partial-failure, success, error |
| 2 Excluded folders | Existing drawer, new "Pull-request check" block (0a.7) | populated, never-scanned, no-skips |
| 3 Show archived | `task-filter-bar.component.ts` checkbox + archived card in Cancelled lane | archived-hidden, archived-shown |
| 4 Board + worktree badge | `task-column.component.ts` (K1) + `task-card.component.ts` badges | k1-wide, before-k1 (today's fixed 220px lanes) |
| 5 Inspector TASK | `inspector-task-section.component.ts` | from-worktree, from-main-after-merge, missing, worktree-list-failed |

Interactive: surface tabs, state select, theme toggle (anubis / anubis-light), sidebar-width container
toggle, per-row and per-group checkboxes in the doctor dialog (group checkbox goes indeterminate; footer
counts, X1 sentence and confirm label update live), "Preview task.md" disclosures on repair rows, the
dialog focus trap (Tab / Shift+Tab wrap, inputs included), Show archived checkbox and its Clear button.

Revise round 1 (Gate 1.7): retirement groups start unselected (only "Fix task files" is pre-selected);
the dialog says changes are committed on a hygiene branch in its own worktree and the result shows the
branch, commit and a "View changes" / "Open pull request" action (`success` shows the PR form,
`partial-failure` the commit form); board lanes are wrapped in `.col-host`, which models the
`<ptah-task-column>` host element sized in PR #1692.

## Screenshots (`screenshots/`)

Captured with `ptah_browser_navigate` (file:// URL) + `ptah_browser_screenshot`, headless Chromium.

| File | Viewport | Theme | State |
|---|---|---|---|
| dark-doctor-partial-wide.png | 1440x900 | dark | partial selection, X1 notice |
| light-doctor-partial-wide.png | 1440x900 | light | partial selection |
| dark-doctor-partial-narrow.jpg | 400x900 | dark | narrow, no horizontal overflow |
| dark-doctor-loading.jpg | 1440x900 | dark | scanning |
| dark-doctor-applying.jpg | 1440x900 | dark | applying with progress |
| dark-doctor-partial-failure.png | 1440x900 | dark | result with applied / skipped / failed |
| light-doctor-empty.jpg | 1440x900 | light | nothing to retire |
| dark-drawer-counters.jpg / light-drawer-counters.jpg | 1440x900 | both | skip counters |
| dark-filter-archived-board-wide.png | 1440x900 | dark | Show archived on, archived card, all six lanes expanded (horizontal scroll, see K1 note) |
| dark-board-k1-wide.jpg / light-board-k1-wide.png | 1440x900 | both | K1 shared width, worktree + merged badges |
| light-board-k1-narrow.jpg | 400x900 | light | lanes keep 220px min, board scrolls |
| dark-inspector-from-worktree.jpg / light-inspector-missing.jpg | 1440x900 | both | resolved / missing copy |

Re-captured in revise round 1: `dark-doctor-partial-wide.png` (list scrolled to the unselected Merged on
main group), `light-doctor-partial-wide.png` (a task.md preview open; taken before the preview chevron was
added), `dark-doctor-partial-failure.png` (delivery notice). Captured before round 1 and now stale in the
lead copy or default selection: `dark-doctor-partial-narrow.jpg`, `dark-doctor-loading.jpg`,
`dark-doctor-applying.jpg`, `light-doctor-empty.jpg`; `dark-filter-archived-board-wide.png` predates the
Replaced-by nowrap and Clear fixes. The live prototype is the reference for these.

Not captured as separate files (available in the prototype): success, error, never-scanned, no-skips,
archived-hidden, before-k1, from-main-after-merge, worktree-list-failed, sidebar-width toggle.

## Assets and deviations

- `assets/themes.css`: generated at authoring time from `apps/ptah-extension-webview/tailwind.config.js`
  (`anubis`, `anubis-light`) with daisyUI 4.12.24 `convertColorFormat`, i.e. the same values the app compiles.
- `assets/ptah-tokens.css`, `ptah-badge.css`, `ptah-button.css`: verbatim copies from `libs/frontend/ui`.
- `assets/daisyui-*.css`: daisyUI 4.12.24 prebuilt component CSS from `node_modules/daisyui/dist`.
- `assets/proto.css`: surface tokens copied from `apps/ptah-extension-webview/src/styles.css:167-183`, plus
  hand-written equivalents of the Tailwind utilities the spec names.
- **Deviation**: no Tailwind compile. The lane brief forbade npm/nx/build, so utilities are hand-written in
  `proto.css`, and checkbox sizing/edge is forced there because daisyUI's size modifiers are not in its
  prebuilt component CSS. Values still come from the project tokens.
- **Deviation**: the card mock shows the task ID on the header row; the real card header row holds the
  selection checkbox and status menu. Only the meta-row badges are the new contract.
- Icons are inline SVG copies of the lucide glyphs the app already imports (`GitBranch`, `GitMerge`,
  `Archive`, `Copy`, `CornerLeftUp`, `AlertTriangle`, `CirclePause`).

## Lane-introduced constraints

none

## Project rules applied

- `[project-rule]` Badge text carries the meaning; tone only supports it (`libs/frontend/ui/src/lib/badge/badge.directive.ts:7`).
- `[project-rule]` Status is a badge, not a button; the card's open target routes the action (`task-card.component.ts:444-453` comment).
- `[project-rule]` 24px minimum target for controls on the card (SC 2.5.8, `task-card.component.ts:198-201`).
- `[project-rule]` One primary action per surface; destructive or secondary actions use ghost (`TaskSweepDialogComponent`, `task-maintenance-dialog.component.ts:120-151`).

## Parity mapping

No `parity-inventory.md` exists in the task folder. Nothing is removed: the sweep dialog, the excluded
folder list, every filter-bar control, every card badge, and the inspector's existing rows stay as they are.
The new elements are additive (see design-spec.md "Parity decisions").
