# Implementation report — TASK_2026_2427_53c6 (Batch A: P2.B4 badge, Batch B: P3.B4 doctor dialog)

Executor: frontend-developer subagent. Skills loaded: angular-developer, angular-frontend-patterns.
No git operations were run. All edits are in the worktree `C:\projects\PtahCode\.claude-worktrees\task-cleanup-screens`.

## Tasks completed

- **Batch A (P2.B4 remainder)**: the "merged (git)" card badge.
- **Batch B (P3.B4)**: `TaskDoctorBatchDialogComponent` with the "Fix task files" group only, the Manage menu entry, the store methods for `tasks:hygienePlan|Apply|Undo|Diff`, and the `tasks:hygieneProgress` subscription.

## Files

All paths are under `C:\projects\PtahCode\.claude-worktrees\task-cleanup-screens\libs\frontend\tasks-ui\src\lib\`.

- MODIFIED `components/board/task-card-badges.component.ts`: adds the `mergedEvidence` input and the `ptahBadge tone="ok" appearance="outline" size="xs"` badge. The badge has the `GitMerge` icon and the text "merged (git)". It sits after the duplicate badge. Its `title` and `aria-label` read "Shown as Done because commit {sha7} on main cites this task. task.md is unchanged."
- MODIFIED `components/board/task-card-badges.component.spec.ts`: 3 new tests. They cover the hidden state (undefined and null), the tone and appearance, the order after the duplicate badge, and the title and aria-label text with a 7-character sha.
- MODIFIED `components/board/task-card.component.ts`: passes `[mergedEvidence]="task().mergedEvidence"`. The card input is `TaskSpecSummary`, and `TaskSpecSummary.mergedEvidence?` already exists (`libs/shared/src/lib/types/task-spec.types.ts:163`). The backend sets it in `TaskIndexService.project`, so no new field was added.
- MODIFIED `components/task-maintenance-dialog.component.ts`: adds `DIALOG_FOCUSABLE`, `hygieneErrorText()` and `TaskDoctorBatchDialogComponent`, next to `TaskSweepDialogComponent`. `TaskMaintenanceDialogComponent` now renders the doctor dialog from a new `hygiene` input and has 5 new outputs.
- MODIFIED `components/task-maintenance-dialog.component.spec.ts`: 14 new dialog tests.
- MODIFIED `components/task-board-header.component.ts`: adds the Manage item "Review stale tasks…" after "Tidy finished…". It has the `ListChecks` icon and `aria-haspopup="dialog"`, and it is disabled under `busy() || !canWrite()`. Its title is "Preview task-file repairs and tasks to retire". A new `openHygiene` output is added. The summary aria-label now reads "Manage tasks: reindex, registry, tidy finished, review stale tasks, excluded folders".
- MODIFIED `components/task-board-header.component.spec.ts`: 3 new tests (menu position and label, disabled rules, emit and menu close).
- MODIFIED `services/tasks-store.service.ts`: adds the exported types `TaskHygienePhase`, `TaskHygieneState` and `TaskHygieneDiff`. It adds a `hygiene` read-only signal and the methods `planHygiene()`, `applyHygiene(rowIds)`, `undoHygiene(batchId)`, `hygieneDiff(batchId)` and `closeHygiene()`. Progress handling is private. A session counter drops replies that arrive after the dialog closed or after a rescan. The timeout is 120 s for plan and apply.
- MODIFIED `services/tasks-store.service.spec.ts`: a new `TasksStore doctor batch (hygiene)` describe with 7 tests.
- MODIFIED `services/tasks-changed-feed.service.ts` (**outside the stated write set, see Plan deviations**): now also handles `TASKS_HYGIENE_PROGRESS_MESSAGE_TYPE`, through a new `listenHygieneProgress()`.
- MODIFIED `services/tasks-changed-feed.service.spec.ts`: 1 new test.
- MODIFIED `components/tasks-view.component.ts` (**outside the stated write set, see Plan deviations**): wires `(openHygiene)` and the dialog's inputs and outputs to the store (8 binding lines).

## Stack observed

- Angular `~22.2.7` (root `package.json`). Standalone components with OnPush, `input()`/`output()`, `signal`/`computed`/`linkedSignal`, and `inject()`. The patterns follow `task-maintenance-dialog.component.ts` and `task-board-header.component.ts`.
- State lives in the root `TasksStore` (`services/tasks-store.service.ts`), with RPC through `ClaudeRpcService.call(method, params, { timeout })`. Push messages reach the lazily loaded store through the eager `TasksChangedFeed` (`listenRaw` pattern).
- Styling uses Tailwind/DaisyUI with `@ptah-extension/ui` directives (`ptahButton`, `ptahBadge`, `ptahCheckbox`) and `lucide-angular` icons. All icons were checked in `node_modules/lucide-angular/icons/lucide-icons.d.ts`.

## Design fidelity (design-spec §3.1, §3.4, §5, §6 of TASK_2026_2412_64ac)

- Modal: `max-w-3xl`. The lead names `{targetBranch}` in `font-mono`, and switches to the "Changes are committed on a new branch…" text while applying.
- One group, "Fix task files": a `role="group"` with a sticky header and an `h4`. The `ptahCheckbox` select-all is indeterminate when only some rows are selected, and the header shows "N of M selected" (`num tabular-nums`). Rows show repairs first, then adoptions, oldest first. A row is a `div` with a `grid-cols-[24px_1fr]` grid and an `h-6 w-6` checkbox cell. Each row shows: ID and title (adoptions add a neutral outline "new task.md" badge), the evidence line, the "What will change" line (one `<span>` per change, `font-mono text-[11px]`), and a `<details>` "Preview task.md" with `proposedText` in a `<pre>`.
- Selection starts from `defaultSelected` and resets per plan (`linkedSignal` over a reference-stable `plan` computed, so progress pushes do not reset it).
- Row checkboxes have `aria-label="Fix {id}"` and `aria-describedby="<changes-id> <evidence-id>"`. The changes line comes first, as the batch asks; the evidence line is added per §5.
- X1 notice (`CirclePause` icon): "{t} task(s) move to a finished status. Close-out runs this starts: {n}." It adds "(at most {queueCap} at a time)" when the hook is enabled and t > 0. `n = closeOutHookEnabled ? min(t, queueCap) : 0`, the same rule the host uses (`task-hygiene-batch.service.ts:266`). It updates live with the selection, and Apply points at it with `aria-describedby`.
- Footer: "{k} of {total} selected", Cancel (ghost), and "Apply {k} change(s)" (primary, disabled at 0).
- States: Scanning, Empty, Populated, Applying, Success, Partial failure and Error, as specified. Two departures:
  - The Scanning text omits "({n} commits)": the count is only known once the plan arrives.
  - The Success summary omits the retirement parts ("tasks retired", "Retired tasks never start close-out", the Show archived hint). P3 has no retirement rows, so the line reads "● {a} applied · {a} task files fixed".
- Focus:
  - First focus goes to the group checkbox. When there is no group checkbox it goes to the first enabled footer control.
  - Focus is set again only when the phase changes, or when Undo removes its own button. A `focusKey` computed ensures this, so a progress push never moves focus.
  - Tab and Shift+Tab are trapped with `DIALOG_FOCUSABLE`. Elements inside a collapsed `<details>` are excluded; its `summary` stays.
  - Toggling a checkbox keeps focus (tested).
  - Escape closes in every phase, including applying. On destroy, focus returns to the opener.
- Badge (§3.4): `appearance="outline"`, never soft, because of the AA note in §5.

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| The dialog reads one `TaskHygieneState` input from the store and keeps only the row selection locally | Many inputs, or a smart component that injects the store | The sweep dialog is presentational with store inputs. One immutable state value keeps tasks-view wiring small | yes |
| The dialog is hosted inside `TaskMaintenanceDialogComponent`, like the sweep dialog | Render it directly in tasks-view | The sweep dialog pattern in the same file | yes |
| Undo result text: "Undid this batch: commit {sha7} on branch {b} was discarded. Nothing reached main." | — | Spec §6 gives no Undo result string; the text follows §8 Q3 (Undo discards the commit before merge) | yes |
| Error-code text in `HYGIENE_ERROR_TEXT`. Only GIT_HISTORY_UNREADABLE uses the spec copy verbatim; the other 9 codes are new copy in the same style. An unknown code shows the host message | — | Spec §3.1 Error row covers only the git case | yes |
| "Open pull request #n" is an anchor, only for an `http(s)` `prUrl` | — | Same guard as `task-card.component.ts` `HTTP_URL` | yes |
| No board reload after apply or undo | — | The host commits in a separate worktree, and the board changes only after the merge (spec Success copy) | yes |

## Plan deviations

1. **`services/tasks-changed-feed.service.ts` was changed (outside the write set).** `MessageRouterService` builds its handler map once, from `MESSAGE_HANDLERS`, at bootstrap. `TasksStore` is lazy and cannot register itself (see the store constructor comment). The only way to receive `tasks:hygieneProgress` without editing `app.config.ts` was to add the type to the already-registered `TasksChangedFeed`. It relays the type through a separate `listenHygieneProgress()`, so `tasks:changed` consumers are unaffected (tested). The store validates the payload (`parseHygieneProgress`).
2. **`components/tasks-view.component.ts` was changed (outside the write set).** Without it, the header output and the dialog are not connected to anything. The change adds 8 binding lines and no new logic.
3. **Kinds that are not rendered:** rows with kind `merged`, `superseded` or `artifacts` are filtered out (`FIX_KINDS`). Apply sends only the selected Fix rows. Retirement groups are P4. A test pins that a `merged` row is not rendered, and that a plan with only such rows shows the Empty state.

## States covered

Scanning (`role=status`, `aria-live=polite`, skeleton with `motion-reduce:animate-none`), Empty, Populated, Applying (`role=progressbar` with `aria-valuenow/max`), Success (commit or PR delivery), Partial failure (●/○/■ glyphs plus words), Undone, Undo error and Diff error (`role=alert`), and Error (`role=alert`, Close and Scan again). New controls carry the project's `focus-visible:outline` focus ring, including the preview `summary`.

## Verification (from the worktree; logs in `.ptah/tmp/`)

- `npx jest --config libs/frontend/tasks-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath` on task-card-badges, task-maintenance-dialog, task-board-header, tasks-changed-feed, tasks-store, task-card and tasks-view specs: **7 suites passed, 417 tests passed** (`jest-all.log`).
- `npx tsc --noEmit --project libs/frontend/tasks-ui/tsconfig.lib.json`: **exit 0**.
- `npx eslint <12 changed files>`: **exit 0, 0 errors**. Lint shows 3 `max-lines` warnings:
  - `task-maintenance-dialog.component.ts` is 1357 lines (was 478). The batch asked for the dialog in the same file.
  - `task-card.component.ts` and `tasks-store.service.ts` were already over the limit before this batch.
  - `@nx/enforce-module-boundaries` was skipped ("No cached ProjectGraph").
- `npx prettier --write` was run on all changed files.
- `tsconfig.spec.json` typecheck has errors in `tasks-store.service.spec.ts:80` (`makeBoard` missing `excluded`) and `task-card.component.spec.ts:141,987`. These lines were not touched in this batch and appear to predate it (not confirmed against main).
- **Not run (by instruction):** Angular template compile (`npm run verify -- -t typecheck-templates -p ptah-extension-webview`) and the Electron visual review. The coordinator should run the template typecheck, because the new templates are compiled only by `ngc`/CI build.

## Out-of-scope observations

- `task-card.component.ts:445` has a doubled comment opener (`<!-- Label chips.        <!-- Label chips. …`). It is harmless in HTML, but it predates this batch and was left as is.
- Design §3.1 suggests making the sweep dialog use the shared `DIALOG_FOCUSABLE`. That is not done; it is not part of acceptance.
- `task-maintenance-dialog.component.ts` is now well over `max-lines`. A follow-up could move `TaskDoctorBatchDialogComponent` into its own file.

## Open questions

- None blocking. The coordinator should confirm that touching `tasks-changed-feed.service.ts` and `tasks-view.component.ts` is acceptable. The alternative is a `MESSAGE_HANDLERS` entry in `apps/ptah-extension-webview/src/app/app.config.ts`, which would make the store eager.
