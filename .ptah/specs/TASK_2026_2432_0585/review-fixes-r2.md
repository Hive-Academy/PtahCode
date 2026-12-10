# Review Fixes R2 (Phase P5b — Finding New 1)

Fixed re-review finding **New 1 (Serious)** from `code-logic-review-r2.md`: command palette selection-scoped commands (label add, label remove, status) now take their displayed state, computed patch, label precondition (`expectLabels`), and write destination (`workspaceRoot` / sibling checkout) from ONE copy — the displayed detail and its captured checkout when a detail is open, or a board row's own checkout and label baseline together when no detail is open.

## What Changed

- `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts:460-474` — Exported `TaskCheckoutTarget` and added `TaskSelectedSnapshot` (`{ task, target }`) to pair a task copy with its captured checkout identity.
- `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts:496-521` — Extended `ApplyMetadataOptions` with optional `target?: TaskCheckoutTarget` and `expectLabels?: readonly string[]` so callers that already computed a patch against a specific copy dispatch that copy's checkout and label baseline together.
- `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts:1166-1197` — Added `selectedTaskSnapshot` computed signal returning `{ task: detail, target: open.target }` from `_taskDetail()` and `_openDetailTarget()`. While a detail fetch is still in flight (`_detailLoading()`), falls back to a board row ONLY when workspace root and worktree path match `open.target` (never a promoted open-root row for an open sibling detail, and never after a failed detail load).
- `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts:2389-2412` — Updated `applyMetadata` to honour explicit `options.target` (filling `workspaceRoot` from `activeRoot()` only when `options.target.workspaceRoot` is `undefined`) and explicit `options.expectLabels` (on label patches) before falling back to `captureActionTarget` / `believedLabels`.
- `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts:2474-2490` — Guarded `believedLabels`'s board-row fallback with `sameOptionalRoot(this.activeRoot(), target.workspaceRoot)` so a cross-workspace target cannot read another workspace's board labels.
- `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts:2502-2508` — Added optional `options: ApplyMetadataOptions = {}` parameter to `updateStatus` and forwarded it to `applyMetadata`.
- `libs/frontend/tasks-ui/src/lib/components/palette/palette-entries.ts:70-108` — Added `TaskPaletteCheckoutTarget` (defined locally without service imports to preserve BR-8 / R12), added optional `target?: TaskPaletteCheckoutTarget` to `setStatus` and `setLabels`, and added required `expectLabels: readonly string[]` to `setLabels`.
- `libs/frontend/tasks-ui/src/lib/components/palette/palette-entries.ts:186-200` — Added optional `selectedTaskTarget` and `workspaceRoot` fields to `TaskPaletteContext`.
- `libs/frontend/tasks-ui/src/lib/components/palette/palette-entries.ts:459-490`, `:532-578`, `:637-641` — Added `resolveSelectedTarget` (uses explicit `selectedTaskTarget`, or derives `{ workspaceRoot, worktree: selectedTask.worktree }` from a board row when omitted), carried `target` on `setStatus` and `setLabels`, carried `expectLabels` from `selected.labels` on `setLabels`, and merged labels carried exclusively by `selected.labels` into `labelEntries` (deduplicated by `labelKey`) so a sibling detail's labels remain removable even after a board delta drops them from `knownLabels`.
- `libs/frontend/tasks-ui/src/lib/components/tasks-view.component.ts:474-506` — Replaced board-row `selectedTask` lookup with `selectedTaskSnapshot` (gated on `detailOpen()`) and passed both `selectedTask` and `selectedTaskTarget` from that single snapshot into `buildPaletteEntries`.
- `libs/frontend/tasks-ui/src/lib/components/tasks-view.component.ts:616-634` — Updated `onPaletteRun` to forward `action.target` on `setStatus` and both `action.target` and `action.expectLabels` on `setLabels`.

## Tests

### Verification runs

- **Jest** (`$env:NODE_OPTIONS='--max-old-space-size=6144'; npx jest --config libs/frontend/tasks-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath ...`): **3 suites passed, 310 tests passed, 0 failed**.
- **TypeScript** (`$env:NODE_OPTIONS='--max-old-space-size=6144'; npx tsc --noEmit --project libs/frontend/tasks-ui/tsconfig.lib.json`): **0 errors**.
- **ESLint** (`$env:NODE_OPTIONS='--max-old-space-size=6144'; npx eslint <6 changed files>`): **0 errors**, 1 pre-existing `max-lines` warning in `tasks-store.service.ts`.
- **Diagnostics** (`ptah_get_diagnostics` on the 3 modified source files): **0 diagnostics in requested files**.

### New and updated specs (6 new tests added, 2 existing label-action assertions updated)

- `libs/frontend/tasks-ui/src/lib/components/palette/palette-entries.spec.ts` (2 new, 2 updated):
  - `carries the captured checkout target and label baseline from the displayed copy on add, remove and status commands` (`:453`)
  - `derives a board row checkout target and label baseline together when no explicit detail target is passed` (`:520`)
  - Updated `adds a label the selected task does not carry` and `removes a label the task carries under a different spelling` to assert `expectLabels` and `target`.
- `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.spec.ts` (2 new):
  - `keeps selectedTaskSnapshot bound to the displayed sibling detail across board-delta promotion and never leaks the promoted row while refetching` (`:5301`)
  - `dispatches explicit target and expectLabels together for a board-row action when no detail is open` (`:5358`)
- `libs/frontend/tasks-ui/src/lib/components/tasks-view.component.spec.ts` (2 new):
  - `Finding New 1: uses the displayed sibling detail for palette label add, remove and status after a board delta promotes an open-root copy with different labels` (`:1426`) — view-to-store test covering sibling detail open → `TASKS_CHANGED_MESSAGE_TYPE` / `tasks:rows` delta promoting an open-root copy with different labels & status → palette add, palette remove (including a label dropped from board `knownLabels`), and palette status move all targeting the sibling checkout with the sibling's label baseline.
  - `Finding New 1: dispatches a board row checkout and label baseline together when no detail is open` (`:1597`)

## Decisions

- **Carry checkout target and label baseline on palette actions instead of re-deriving them in the store**
  - *Options*: (1) Re-read `selectedTaskSnapshot` in `TasksViewComponent` only and still let `TasksStore.applyMetadata` re-derive `target` and `believedLabels`, or (2) carry `{ target, expectLabels }` on `TaskPaletteAction` and forward them explicitly through `ApplyMetadataOptions`.
  - *Evidence*: `code-logic-review-r2.md` item 1 and the task brief require that displayed state, computed patch, label precondition, and write destination come from ONE copy — including when no detail is open and a palette action targets a board row. Carrying `target` and `expectLabels` on the action makes a split between patch, precondition, and checkout structurally impossible even if a board delta lands between building the entry and dispatching it.
  - *Reversible*: Yes — optional fields on `ApplyMetadataOptions` and `TaskPaletteContext` preserve existing callers.
- **Define `TaskPaletteCheckoutTarget` locally in `palette-entries.ts` instead of importing from `tasks-store.service.ts`**
  - *Options*: Import `TaskCheckoutTarget` from `../../services/tasks-store.service`, or declare structurally identical `TaskPaletteCheckoutTarget` using `TaskWorktreeRef` from `@ptah-extension/shared`.
  - *Evidence*: `palette-entries.ts:26` documents the BR-8 / R12 architectural rule that `palette-entries.ts` imports nothing from `../../services/`.
  - *Reversible*: Yes — the two interfaces are structurally identical.
- **Include labels held exclusively by `selectedTask` in `labelEntries`**
  - *Options*: Iterate only `context.knownLabels`, or merge `context.knownLabels` with `selectedTask.labels` deduplicated by `labelKey`.
  - *Evidence*: When a board delta promotes an open-root copy with different labels over a sibling row, `TasksStore.knownLabels()` (computed from `allTasks()`) drops labels unique to the sibling copy, which would make removing those labels from the open sibling detail unreachable in the palette.
  - *Reversible*: Yes — self-contained inside `labelEntries`.

## Open Items

- **Finding New 2 (bulk-refresh Moderate)**: Explicitly deferred per task instructions; untouched in this pass.
- **Pre-existing worktree changes not authored by this lane** (reported, not reverted): `.ptah/specs/TASK_2026_2434_eb52/context.md` (modified) and `.ptah/specs/TASK_2026_2432_0585/code-logic-review-r2.md` (untracked).
- **Unavailable host skills**: `ui-ux-designer` and `angular-frontend-patterns` were not listed in the host's available skills catalogue; no visual/design-language changes were needed for this state/scoping fix, and no rendered Electron session was launched.
