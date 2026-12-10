# Batch Report: P4.B4 (Task Retirement Queue — Renderer)

Status: completed

## Files changed

- `libs/frontend/tasks-ui/src/lib/services/task-views.service.ts` — added `showArchived` boolean comparator to `FILTER_FIELD_EQUALS`.
- `libs/frontend/tasks-ui/src/lib/services/task-views.service.spec.ts` — added `showArchived` equality assertions in `taskFilterEquals`.
- `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts` — added unfiltered `archivedCount`; excluded archived rows from `totalIndexed`, `totalCount`, `statusCounts`, `doneCount`, `activeCount`, `estimateBuckets`, `board().total`, and `filteredEmpty` while `showArchived` is off; added `restoreTask(taskId)` calling `tasks:hygieneRestore` with captured P5b checkout targeting and post-restore board/detail refresh; reordered `FILE_LINK_OPENER` before `ClaudeRpcService` so optional store probes fail fast without instantiating `LoggingService`.
- `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.spec.ts` — added `TasksStore — archived rows and restore` suite covering F10 counts/filtering, all-archived empty state, 0e.8 graph retention, and 0e.9 restore + refresh/error handling.
- `libs/frontend/tasks-ui/src/lib/components/filter/task-filter-bar.component.ts` — added "Show archived" checkbox (`data-testid="task-filter-archived"`) after "Warnings only", muted `({n})` hidden count when off and `archivedCount > 0`, optional `archivedCount` input with `TasksStore.archivedCount()` fallback, and removable active chip.
- `libs/frontend/tasks-ui/src/lib/components/filter/task-filter-bar.component.spec.ts` — added `show archived toggle` suite.
- `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts` — added dashed border (`border-dashed`, no opacity drop) and neutral outline `archived` badge with `Archive` icon; added "Replaced by `<id>`" crumb (`CornerLeftUp` icon) linking to resolving targets and non-interactive for dangling targets; added "Restore from archive" status-menu item emitting `restoreTask` and invoking `TasksStore.restoreTask`; preserved all P5b sibling worktree behaviors.
- `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.spec.ts` — added `TaskCardComponent — archived card and restore (0e.7, 0e.9)` suite.
- `libs/frontend/tasks-ui/src/lib/components/task-doctor-batch-dialog.component.ts` — replaced P3 fix-only filtering with 4 ordered non-empty groups (`fix`, `merged`, `superseded`, `artifacts`), per-group select-all/indeterminate/deselect, `defaultSelected` initialization across all groups, `openTask` output for superseded target links, retired/fixed result counts, and exhaustive `formatDoctorBatchEvidence(evidence: DoctorBatchEvidence)` with `never` check (Blocking Finding 1).
- `libs/frontend/tasks-ui/src/lib/components/task-doctor-batch-dialog.component.html` — rendered all 4 groups with sticky headers, retirement group hints, per-variant evidence markup (`merged (git)` badge/sha/date/subject/PR, `Replaced by` target button, `Found` artifacts), `num tabular-nums` on all dialog counts, retired+fixed success summary, and post-merge "Show archived" note.
- `libs/frontend/tasks-ui/src/lib/components/task-doctor-batch-dialog.component.spec.ts` — updated P3 placeholder assertions and added P4.B4 tests for retirement groups, default opt-in selection, per-row evidence, keyboard focus preservation on row/group checkbox toggle, `superseded` target link, `num tabular-nums` counts, retired+fixed applied summary, and exhaustive `DoctorBatchEvidence` handling.

## Acceptance → test names

- **0e.7 / F10 (archived hidden by default, filter toggle, counts exclude archived while off, all-archived workspace not `filteredEmpty`)**:
  - `TasksStore — archived rows and restore › excludes archived rows from counts and board totals while showArchived is off (F10)`
  - `TasksStore — archived rows and restore › treats an all-archived workspace as empty rather than filteredEmpty while showArchived is off`
  - `TaskFilterBarComponent › show archived toggle › is unchecked by default and advertises the hidden archived count when off`
  - `TaskFilterBarComponent › show archived toggle › hides the archived count when zero or while showArchived is on`
  - `TaskFilterBarComponent › show archived toggle › treats showArchived as active so Clear resets it and renders a removable chip`
  - `taskFilterEquals › separates every scalar facet`
  - `TaskCardComponent — archived card and restore (0e.7, 0e.9) › gives an archived card a dashed border, neutral outline archived badge, and no opacity drop`
  - `TaskCardComponent — archived card and restore (0e.7, 0e.9) › renders a navigable "Replaced by" crumb when supersededBy resolves and emits selectTask`
  - `TaskCardComponent — archived card and restore (0e.7, 0e.9) › renders a non-interactive "Replaced by" crumb when supersededBy is dangling`
- **0e.8 (relations pointing at archived tasks remain in graph)**:
  - `TasksStore — archived rows and restore › keeps archived tasks in the derived graph so relations pointing at them resolve (0e.8)`
- **0e.9 UI (per-card Restore from archive calling `tasks:hygieneRestore` and refreshing)**:
  - `TaskCardComponent — archived card and restore (0e.7, 0e.9) › offers "Restore from archive" only on archived cards and invokes TasksStore.restoreTask`
  - `TasksStore — archived rows and restore › restoreTask calls tasks:hygieneRestore and refreshes the board on success (0e.9)`
  - `TasksStore — archived rows and restore › restoreTask surfaces typed host failures without reloading the board`
- **0e.1–0e.3 / 0e.11 / 0e.12 / X1 (doctor dialog retirement groups, opt-in default selection, per-row evidence, keyboard focus, `num tabular-nums`)**:
  - `TaskDoctorBatchDialogComponent › retirement-only plan: renders only non-empty retirement groups, unselected by default`
  - `TaskDoctorBatchDialogComponent › populated: renders Fix task files (repairs first) followed by retirement groups with per-row evidence`
  - `TaskDoctorBatchDialogComponent › keeps keyboard focus on the toggled group checkbox and row checkbox across retirement groups`
  - `TaskDoctorBatchDialogComponent › emits openTask when clicking a superseded target link in a retirement row`
  - `TaskDoctorBatchDialogComponent › uses num tabular-nums on dialog counts`
  - `TaskDoctorBatchDialogComponent › success: reports retired and fixed counts separately and shows the Show archived note`
- **Code-logic-review Finding 1 (Blocking — exhaustive `DoctorBatchEvidence` handling)**:
  - `TaskDoctorBatchDialogComponent › formatDoctorBatchEvidence handles every DoctorBatchEvidence variant exhaustively (Finding 1)`
- **P5b preservation (sibling worktrees, captured checkout identity, disabled Start on sibling rows)**:
  - All existing `TasksStore — sibling worktree rows` and `TaskCardComponent` P5b specs continue to pass unchanged.

## Verification

1. **Typecheck** (`NODE_OPTIONS=--max-old-space-size=6144`):
   - Command: `npx tsc --noEmit --project libs/frontend/tasks-ui/tsconfig.lib.json`
   - Result: Exit code 0 (0 errors).
2. **Focused Jest** (`NODE_OPTIONS=--max-old-space-size=6144`):
   - Command: `npx jest --config libs/frontend/tasks-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/tasks-ui/src/lib/services/task-views.service.spec.ts libs/frontend/tasks-ui/src/lib/services/tasks-store.service.spec.ts libs/frontend/tasks-ui/src/lib/components/filter/task-filter-bar.component.spec.ts libs/frontend/tasks-ui/src/lib/components/board/task-card.component.spec.ts libs/frontend/tasks-ui/src/lib/components/task-doctor-batch-dialog.component.spec.ts`
   - Result: 5 passed / 5 suites, 430 passed / 430 tests (0 failed, 10.012 s).
3. **ESLint** (`NODE_OPTIONS=--max-old-space-size=6144`):
   - Command: `npx eslint <all 11 changed files including task-doctor-batch-dialog.component.html>`
   - Result: Exit code 0 (0 errors, 3 pre-existing `max-lines` warnings on `task-card.component.ts`, `task-filter-bar.component.ts`, and `tasks-store.service.ts`).
4. **Ptah diagnostics**:
   - `ptah_get_diagnostics` on all 10 changed `.ts` files reported 0 errors in all source files and 0 errors on any newly added/edited spec lines (only 4 pre-existing errors in untouched spec lines under `tsconfig.spec` strict checks).

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Edit `task-doctor-batch-dialog.component.ts` (+ `.html`, `.spec.ts`) instead of `task-maintenance-dialog.component.ts` | Edit `task-maintenance-dialog.component.ts` / edit `task-doctor-batch-dialog.component.ts` + `.html` | `TaskDoctorBatchDialogComponent` was already split into `task-doctor-batch-dialog.component.ts` with external `task-doctor-batch-dialog.component.html` (`batches.md` also notes `(+ templates)` and prompt explicitly directed editing where the dialog actually lives) | yes |
| Optional `tryInjectTasksStore()` fallback in `TaskFilterBarComponent`, `TaskCardComponent`, and `TaskDoctorBatchDialogComponent` | Require parent template wiring (outside write set) / optional `TasksStore` injection with explicit inputs/outputs | Parent components (`tasks-view.component.ts`, `task-column.component.ts`, `task-maintenance-dialog.component.ts`) are outside P4.B4's write set; optional store injection lets live Electron runtime read `archivedCount()`, invoke `restoreTask()`, and open superseded targets while keeping standalone specs independent of `FILE_LINK_OPENER` | yes |
| Render a removable `Include archived` chip when `showArchived` is on | Checkbox only / checkbox + removable chip | Matches `hasValidationIssues` ("Warnings only") in `task-filter-bar.component.ts` so every active facet that enables "Clear" is visibly reflected and individually removable in the chip row | yes |
| Place the `archived` badge inline beside `<ptah-task-card-badges>` in `task-card.component.ts` | Modify `task-card-badges.component.ts` / wrap in `task-card.component.ts` | `task-card-badges.component.ts` is outside P4.B4's write set; wrapping preserves `data-testid="task-card-meta"` and keeps the badge on the meta row | yes |
| Inject `FILE_LINK_OPENER` before `ClaudeRpcService` in `TasksStore` | Leave order / swap two field initializers | Prevents `ClaudeRpcService` → `LoggingService` instantiation and console spam when standalone component specs optionally probe `TasksStore` without `FILE_LINK_OPENER` | yes |

## Open items

- **Missing host skills**: `ui-ux-designer` and `angular-frontend-patterns` are not listed in this CLI host's skill catalogue; implementation followed the repository's `CLAUDE.md`, `design-spec.md`, `implementation-plan.md`, and existing component conventions.
- **All-archived workspace filter-bar visibility (`tasks-view.component.ts:177`, outside write set)**: `tasks-view.component.ts:177` currently gates the view/filter bar on `@if (store.totalIndexed() > 0)`. Because `totalIndexed()` now excludes archived rows while `showArchived` is off, an all-archived workspace has `totalIndexed() === 0` and `archivedCount() > 0`, which hides the filter bar and its "Show archived (N)" toggle until line 177 is updated to `@if (store.totalIndexed() > 0 || store.archivedCount() > 0)`. Recommended coordinator follow-up outside P4.B4's write set.
- **Template typecheck & visual review**: Per lane verification rules, `npm run verify -- -t typecheck-templates -p ptah-extension-webview` and Electron visual screenshots (light/dark) were not run by this lane and remain with the coordinator.
