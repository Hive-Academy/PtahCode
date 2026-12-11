# Renderer Review Fixes — Phase P5b (Sibling-Worktree Routed Writes)

Task: `TASK_2026_2432_0585`
Worktree: `C:\projects\PtahCode\.claude-worktrees\task-sibling-worktrees` (`feat/task-sibling-worktrees`)
Scope: Review findings 3 (Serious) and 8 (Moderate, including list-view and detail-header Start entry points) in the Angular renderer (`libs/frontend/tasks-ui`, Electron priority host).

## Missing / Unavailable Skills
- `ui-ux-designer` — not attached in the CLI host's available skills catalogue (`ptah-core:ui-ux-designer` is registered locally in Ptah plugins, not exposed to this CLI lane); proceeded using existing `TaskCardComponent`, `TaskListComponent`, and `TaskDetailHeaderComponent` tokens, directives, and WCAG patterns in `libs/frontend/tasks-ui`.
- `angular-frontend-patterns` — not available in the host's available skills catalogue, local Ptah plugins, or `skills.sh`; proceeded using the repository's established Angular standalone signals/computed/OnPush patterns.

## Finding 3 — Pin In-Flight Edits and Detail Actions to Captured Checkout Identity (Serious)

### What changed
- `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts`:
  - Added `TaskCheckoutTarget` (`workspaceRoot` + optional `worktree`) and comparison helpers `sameOptionalRoot` / `sameCheckoutTarget` (`:460-482`).
  - Replaced `openWorktree` (which only tracked sibling opens and let board rows override it) with the signal-backed `_openDetailTarget` (`:1036-1039`), recording both sibling and open-root checkouts for the task currently displayed in the detail panel and clearing it in `closeTask` (`:1900`).
  - Updated `openTask` (`:1799-1802`), `openTaskWithTarget` (`:1809-1826`), and `loadTaskDetail` (`:1852-1892`) to take an explicit captured `TaskCheckoutTarget` instead of re-deriving from the board mid-load.
  - Updated `openArtifact` (`:2226-2256`) to resolve the root from `_openDetailTarget()` (the checkout whose content the detail panel displays), never re-deriving from `allTasks()`.
  - Updated `applyMetadata` (`:2324-2363`) to capture `target = this.captureActionTarget(taskId)` and `believedLabels(taskId, target)` (`:2398-2411`) synchronously at issue time — before awaiting the lazy schema import or entering the write queue — and to key `writeTails` per carrier via `writeQueueKey(taskId, target)` (`:3136-3140`).
  - Replaced `taskWorktree` / `taskRootParam` with `captureBoardTarget` (`:3076-3087`), `captureActionTarget` (`:3099-3105`), `rootParamFor` (`:3113-3116`), `matchesOpenDetailTarget` (`:3119-3128`), and `reloadBoardFor` (`:3148-3159`). When the detail panel is open for `taskId`, `captureActionTarget` binds edits to `_openDetailTarget().target`.
  - Updated `writeMetadata` (`:3226-3323`) to send `this.rootParamFor(target)`, preserve the captured checkout into `refreshTarget` (adopting updated worktree metadata only when the path matches), reload the board for the captured `target.workspaceRoot` via `reloadBoardFor`, and re-read the open detail only from `refreshTarget` when `matchesOpenDetailTarget` still holds.
  - Updated `refreshActiveFromPush` (`:3559-3622`) and `runBulk` / `callBulkChunk` / `reconcileAfterBulk` (`:2764-3033`) to carry captured workspace/detail targets so push and bulk refreshes never silently retarget an open detail panel or later bulk chunks.

### Tests proving it
- `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.spec.ts` (`describe('Finding 3 — checkout identity pinned at issue time')`, 6 specs):
  1. `keeps a queued sibling edit on its captured worktree when an open-root copy appears before it runs` — queues a second sibling edit while the first is in flight, delivers a `tasks:rows` delta promoting the board row to an open-root copy, and proves both `tasks:updateMetadata` calls still target `WORKTREE.path`.
  2. `keeps a queued sibling edit on its captured worktree and fails visibly when the sibling disappears` — removes the sibling row from the board while edit 2 is queued, proves edit 2 still sends `WORKTREE.path` (never falling back to `OPEN_ROOT`), returns the host refusal (`UNAUTHORIZED_WORKSPACE`), and surfaces it in `store.error()`.
  3. `never retargets a queued sibling edit when another worktree takes over the board row` — proves a queued edit stays pinned to `WORKTREE.path` when the board row switches to `WORKTREE_B`.
  4. `binds open detail-panel edits, artifact opens and post-write refreshes to the displayed sibling checkout even after an open-root copy appears` — proves `openArtifact`, `updateStatus` (`tasks:updateMetadata`), and post-write `tasks:get` all stay pinned to `WORKTREE.path`.
  5. `binds open detail-panel actions to the displayed open-root checkout even if the board later shows a sibling row for the same id` — proves the inverse direction stays pinned to `OPEN_ROOT`.
  6. `keeps a queued edit and its board refresh on the captured workspace when the active workspace switches` — proves a queued edit and its post-write `tasks:board` refresh still send `OPEN_ROOT` after switching active workspace to `OTHER_ROOT`.

## Finding 8 — Disable Start Actions on Sibling Rows with Accessible Reason (Moderate)

### What changed
- `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts`:
  - Added `SIBLING_START_DISABLED_REASON = 'Open this worktree to start the task.'` and per-card unique id counter `nextStartReasonId` (`:89-92`).
  - Added `isSibling`, `siblingStartDisabledReason`, and `siblingStartReasonId` on `TaskCardComponent` (`:1220-1224`).
  - Updated the startable card footer (`:705-875`) so sibling rows render the Start button, Assign-to-agent button, and Isolate toggle disabled, omit the agent dropdown `<ul>`, expose `title="Open this worktree to start the task."` on the controls and button group, and wire `aria-describedby` to a visible muted `<p [id]="siblingStartReasonId" data-testid="task-card-start-disabled-reason">` stating `Open this worktree to start the task.`.
  - Guarded `onStart` (`:1429-1437`) and `onIsolateToggle` (`:1304-1307`) with `if (this.isSibling()) return;`, and guarded `onCardClick` (`:1367-1373`) so clicks inside `[data-testid="task-card-actions"]` do not accidentally open the card.
- `libs/frontend/tasks-ui/src/lib/components/board/task-list.component.ts`:
  - Added `SIBLING_START_DISABLED_REASON = 'Open this worktree to start the task.'` and `nextListInstanceId` (`:119-122`), plus `siblingStartDisabledReason` (`:897`), `isSibling(task)` (`:986-988`), and `siblingStartReasonId(taskId)` (`:990-992`).
  - Added visible muted `<p [id]="siblingStartReasonId(task.id)" data-testid="task-row-start-disabled-reason">` under `task-row-main` when `group.startable && isSibling(task)` (`:542-550`).
  - Disabled `Start` (`task-row-start`, `:565-596`), `Start isolated` (`task-row-start-isolated`, `:619-641`), and `Assign to agent…` (`task-row-assign`, `:644-657`, replacing `<details>` so no agent submenu can open) for sibling rows, wiring `title` and `aria-describedby` to `siblingStartReasonId(task.id)` while keeping "Move to" status items enabled.
  - Guarded `onRowClick` (`:1124-1130`) against clicks inside `[data-testid="task-row-actions"]` (`:558`) and guarded `onStart` (`:1176-1182`) with `if (this.isSibling(task)) return;`.
- `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts`:
  - Backed `_openDetailTarget` with an Angular `signal` (`:1036-1039`) and exposed `public readonly selectedTaskIsSibling = computed(() => this._openDetailTarget()?.target.worktree !== undefined)` (`:1129-1131`) so detail-header Start gating stays bound to the captured detail checkout even across background board updates.
- `libs/frontend/tasks-ui/src/lib/components/tasks-view.component.ts`:
  - Passed `[isSibling]="store.selectedTaskIsSibling()"` to `<ptah-task-detail>` (`:332`).
- `libs/frontend/tasks-ui/src/lib/components/detail/task-detail.component.ts`:
  - Added `public readonly isSibling = input(false)` (`:341`) and forwarded `[isSibling]="isSibling()"` to `<ptah-task-detail-header>` (`:167`).
- `libs/frontend/tasks-ui/src/lib/components/detail/task-detail-header.component.ts`:
  - Added `SIBLING_START_DISABLED_REASON = 'Open this worktree to start the task.'`, `nextStartReasonId` (`:40-43`), `isSibling = input(false)` (`:245`), `siblingStartDisabledReason`, and `siblingStartReasonId` (`:265-266`).
  - Disabled `Start in chat` (`task-detail-start`, `:103-122`) when `starting() || isSibling()`, wiring `title` and `aria-describedby` to a visible muted `<p [id]="siblingStartReasonId" data-testid="task-detail-start-disabled-reason">` rendered when `startable() && isSibling()` (`:187-195`).
  - Hardened `startable` (`:272-275`) to check `task != null` (handling both `null` and `undefined` details safely) and guarded `onStart` (`:299-301`) with `if (this.isSibling() || this.starting()) return;`.

### Tests proving it
- `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.spec.ts` (`describe('TaskCardComponent — sibling worktree markers')`, 2 specs):
  1. `Finding 8: disables Start, Assign and Isolate on a sibling card with an accessible reason and never emits startTask` — verifies disabled state, `title`, `aria-describedby` linked to `task-card-start-disabled-reason` (`Open this worktree to start the task.`), omitted agent dropdown menu, and zero `startTask` or `selectTask` emissions on click.
  2. `Finding 8: keeps Start enabled on an open-root card that also has sibling copies` — verifies an open-root card carrying `siblingCopies` keeps Start enabled with no disabled-reason element and emits `startTask` normally.
- `libs/frontend/tasks-ui/src/lib/components/board/task-list.component.spec.ts` (2 specs):
  1. `Finding 8: disables Start, Start isolated and Assign on a sibling row with an accessible reason and never emits startTask` — verifies disabled state, `title`, `aria-describedby` linked to `task-row-start-disabled-reason`, omitted Assign `<details>` menu, zero `startTask` or `taskSelect` emissions on click, and enabled status move items.
  2. `Finding 8: keeps Start, Start isolated and Assign enabled on an open-root row that also has sibling copies` — verifies `siblingCopies` on an open-root row keeps all launch controls enabled and emits `startTask`.
- `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.spec.ts` (1 spec):
  1. `exposes selectedTaskIsSibling from the captured detail target across board updates and closeTask` — verifies `selectedTaskIsSibling()` tracks `_openDetailTarget`, stays `true` for an open sibling detail even after a board delta promotes the row, resets to `false` on `closeTask()`, and stays `false` for an open-root detail even if a sibling replaces the board row.
- `libs/frontend/tasks-ui/src/lib/components/detail/task-detail-header.component.spec.ts` (1 spec):
  1. `Finding 8: disables Start in chat for a sibling detail with an accessible reason and never emits startTask` — verifies disabled button, `title`, `aria-describedby` linked to `task-detail-start-disabled-reason`, zero `startTask` emissions, enabled status menu trigger, and omitted reason for non-startable statuses.
- `libs/frontend/tasks-ui/src/lib/components/detail/task-detail.component.spec.ts` (1 spec):
  1. `Finding 8: forwards isSibling to the detail header to disable Start in chat with an accessible reason` — verifies `TaskDetailComponent` threads `isSibling` into `TaskDetailHeaderComponent`.
- `libs/frontend/tasks-ui/src/lib/components/tasks-view.component.spec.ts` (1 spec):
  1. `Finding 8: disables detail Start in chat when the open task comes from a sibling worktree` — integration test proving opening a sibling row wires `store.selectedTaskIsSibling()` through `TasksViewComponent` -> `TaskDetailComponent` -> `TaskDetailHeaderComponent` and blocks `TaskStartService.start`.

## Verification Summary
- **Focused Jest (`NODE_OPTIONS=--max-old-space-size=6144`)**:
  - `npx jest --config libs/frontend/tasks-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/tasks-ui/src/lib/services/tasks-store.service.spec.ts libs/frontend/tasks-ui/src/lib/components/board/task-card.component.spec.ts libs/frontend/tasks-ui/src/lib/components/board/task-list.component.spec.ts libs/frontend/tasks-ui/src/lib/components/detail/task-detail-header.component.spec.ts libs/frontend/tasks-ui/src/lib/components/detail/task-detail.component.spec.ts libs/frontend/tasks-ui/src/lib/components/tasks-view.component.spec.ts`
  - Result: **PASS** — **6 passed, 6 total suites; 495 passed, 495 total tests** (+6 new specs in this follow-up; +14 new specs total across both renderer rounds).
- **TypeScript (`NODE_OPTIONS=--max-old-space-size=6144`)**:
  - `npx tsc --noEmit --project libs/frontend/tasks-ui/tsconfig.lib.json`
  - Result: **PASS** (exit code 0, 0 errors).
- **ESLint (`NODE_OPTIONS=--max-old-space-size=6144`)**:
  - `npx eslint libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts libs/frontend/tasks-ui/src/lib/services/tasks-store.service.spec.ts libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts libs/frontend/tasks-ui/src/lib/components/board/task-card.component.spec.ts libs/frontend/tasks-ui/src/lib/components/board/task-list.component.ts libs/frontend/tasks-ui/src/lib/components/board/task-list.component.spec.ts libs/frontend/tasks-ui/src/lib/components/detail/task-detail-header.component.ts libs/frontend/tasks-ui/src/lib/components/detail/task-detail-header.component.spec.ts libs/frontend/tasks-ui/src/lib/components/detail/task-detail.component.ts libs/frontend/tasks-ui/src/lib/components/detail/task-detail.component.spec.ts libs/frontend/tasks-ui/src/lib/components/tasks-view.component.ts libs/frontend/tasks-ui/src/lib/components/tasks-view.component.spec.ts`
  - Result: **PASS** (exit code 0; 0 errors, 4 pre-existing warnings: `max-lines` on `task-card.component.ts`, `task-list.component.ts`, and `tasks-store.service.ts`, plus `no-useless-assignment` at `task-list.component.ts:1213`).
- **`ptah_get_diagnostics`**: 0 diagnostics in all edited source files (`tasks-store.service.ts`, `task-list.component.ts`, `task-detail-header.component.ts`, `task-detail.component.ts`, `tasks-view.component.ts`).
- **Pre-existing uncommitted changes (untouched, reported only)**:
  - 8 backend files from `review-fixes-backend.md` under `libs/backend/rpc-handlers`, `libs/backend/task-specs`, and `libs/backend/vscode-lm-tools`.
  - Untracked `.ptah/specs/TASK_2026_2432_0585/code-logic-review.md`, `.ptah/specs/TASK_2026_2432_0585/review-fixes-backend.md`, and `.ptah/specs/TASK_2026_2434_eb52/`.

## Decisions
| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Bind detail-panel actions inside `TasksStore` via `_openDetailTarget` rather than threading a checkout token through all detail children | (1) Track `_openDetailTarget` signal in `TasksStore` and expose `selectedTaskIsSibling` for the header; (2) Thread a checkout token through all detail editors/relations | `TasksViewComponent` hides the board while the detail panel is open (`[class.hidden]="detailOpen()"`), and every detail write, artifact open, folder read, and refresh already flows through `TasksStore`. Backing `_openDetailTarget` with a signal exposes `selectedTaskIsSibling` reactively with a single source of truth. | Yes |
| Key `writeTails` by `(capturedRootKey, taskId)` | (1) Key by `(capturedRootKey, taskId)`; (2) Key by `taskId` only | Matches `enqueueWrite`'s stated contract ("Serialize writes to ONE carrier") so edits to the same checkout+task serialize in issue order without aliasing distinct checkouts that share a folder id. | Yes |
| Disable (rather than hide) Start/Assign/Isolate on sibling cards, list rows, and detail header with visible muted text + `aria-describedby` + `title` | (1) Disable with visible reason + `aria-describedby` + `title`; (2) Hide the controls on sibling rows; (3) Disable with `title` only | Prompt requires a disabled control with an accessible reason (`Open this worktree to start the task`), and `TaskCardComponent`'s existing a11y comments note that `title` alone is unavailable to keyboard/screen-reader users. Matching the 10px muted hint style keeps card, list row, and detail header consistent. | Yes |
| Replace `<details><summary>` with a disabled `<button>` for sibling Assign in `TaskListComponent` | (1) Render a disabled `<button>` for sibling rows and omit `<details>`; (2) Leave `<details>` with CSS pointer-events/aria-disabled | HTML `<summary>` has no native `disabled` attribute and still toggles on click/keyboard activation. Rendering a disabled `<button>` matches the card's omission of the agent menu and enforces genuine disabled semantics. | Yes |
| Pass `isSibling` via component inputs (`TasksViewComponent` -> `TaskDetailComponent` -> `TaskDetailHeaderComponent`) | (1) Input chain from `TasksViewComponent` (`store.selectedTaskIsSibling()`); (2) Read `store.selectedTaskIsSibling()` inside `TaskDetailComponent` | Matches every other header prop (`detail`, `folderHint`, `busy`, `starting`) and keeps `TaskDetailComponent`'s `FolderFacade` test double narrow and unbroken. | Yes |
| Guard card/row action clicks in `onCardClick` / `onRowClick` instead of `(click)` on non-interactive wrappers | (1) Guard `event.target.closest('[data-testid="...-actions"]')` in click handler; (2) Put `(click)` on `<label>`/`<div>` | `@angular-eslint/template/click-events-have-key-events` and `interactive-supports-focus` reject `(click)` on non-interactive elements. Guarding in the row/card handler keeps templates accessible and prevents clicks on disabled controls from opening the detail panel. | Yes |

## Open items
1. **Rendered visual verification in Electron**: This headless lane ran focused Jest, `tsc --noEmit`, and ESLint checks only (no Electron serve/build per lane rules); verify the sibling card, list row, and detail header disabled Start states visually in Electron during the next UI pass.
2. **Angular template type-checking (`ngc --noEmit`)**: Per `CLAUDE.md`, `tsc --noEmit --project libs/frontend/tasks-ui/tsconfig.lib.json` does not compile Angular templates; the coordinating agent / CI should run `typecheck-templates` (`ptah-extension-webview`) before merge.
