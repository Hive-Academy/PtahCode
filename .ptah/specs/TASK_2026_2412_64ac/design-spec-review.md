# Design Spec Review — TASK_2026_2412_64ac (Gate 1.7)

Reviewed: `design-spec.md`, `prototype/index.html`, `prototype/README.md`, `prototype/screenshots/` (15 captures), against approved `task-description.md`, `context.md` (U1–U10), and existing components/tokens in `libs/frontend/tasks-ui`, `libs/frontend/chat`, `libs/frontend/ui`, and `apps/ptah-extension-webview`.

## Verdict

**REVISE** — Strong minimal-surface design and accurate token/contrast work, but three Serious issues must be fixed before implementation: `Merged on main` defaults to selected (violating 0e.11 opt-in / U1), the K1 class change targets `<section>` instead of the `<ptah-task-column>` Angular host (breaking K1.1), and reusing `TaskSweepDialogComponent`'s button-only focus trap leaks keyboard focus on checkboxes.

## Render check

Opened `file:///C:/projects/PtahCode/.claude-worktrees/task-staleness-phase0/.ptah/specs/TASK_2026_2412_64ac/prototype/index.html` in headless Chromium (`ptah_browser_navigate` + `ptah_browser_screenshot` at `1440×900`):

1. **Dark (`anubis`) — `?surface=doctor&state=partial`**: Rendered cleanly with zero horizontal overflow (`dlg` box `768×648` px), matching `prototype/screenshots/dark-doctor-partial-wide.png`. Group indeterminate checkboxes, per-row diff tokens, X1 notice, and footer counts all render legibly.
2. **Light (`anubis-light`) — `?surface=board&state=k1-wide&theme=light`**: Rendered cleanly with zero horizontal board scroll (`5 × 252 px` expanded lanes + `58 px` Cancelled rail), matching `prototype/screenshots/light-board-k1-wide.png`.
3. **Dark (`anubis`) — `?surface=doctor&state=partial-failure`**: Live DOM renders the post-apply lead (`"Changes are written to C:\projects\PtahCode\.ptah\specs..."`), confirming the saved `prototype/screenshots/dark-doctor-partial-failure.png` predates that fix (see Finding 6).
4. **Saved 400 px captures (`dark-doctor-partial-narrow.jpg`, `light-board-k1-narrow.jpg`)**: Inspected directly. Dialog wraps without horizontal overflow; K1 board keeps 220 px minimum lane width and scrolls horizontally as required by K1.2.
5. **Contrast spot-check** (measured via Chromium computed OKLCH/sRGB values against `design-spec.md §5`):
   - `state-info` ink on `surface-3`: measured **4.23:1** (`anubis`, fails AA — justifies `neutral` worktree badge) / **5.08:1** (`anubis-light`). Exact match to spec (`4.23` / `5.08`).
   - `state-ok` ink on 10% soft fill vs `surface-2` outline: measured soft **4.70:1** (`anubis`) / **4.41:1** (`anubis-light`, fails AA — justifies `outline` merged badge); outline on `surface-2` **5.25:1** (`anubis`) / **5.09:1** (`anubis-light`, spec `5.10`). Verified.
   - `base-content-muted` on `surface-1` / `surface-2` / `surface-3`: measured **5.71 / 5.65 / 5.07** (`anubis`) and **5.48 / 5.39 / 5.06** (`anubis-light`), within 0.01 of spec (`5.72 / 5.66 / 5.08` and `5.47 / 5.39 / 5.05`). Verified.
   - `base-content` on `surface-2`: measured **13.89:1** (`anubis`) / **14.21:1** (`anubis-light`). Exact match.
   - `primary-content` on `primary`: measured **4.82:1** (`anubis`) / **6.81:1** (`anubis-light`, 8-bit canvas quantization of OKLCH vs `6.99:1` float confirmed in `apps/ptah-extension-webview/tailwind.config.js:250`). Verified.

**Open questions check (`design-spec.md §8`)**: Confirmed none of the three open questions blocks the design itself — row diffs render whatever the host plan returns, X1 copy already covers both hook-suppression and `queueCap` chunking, and per-card "Restore from archive" already covers unretire if batch undo cannot revert retirement.

## Findings

1. **[Serious] `Merged on main` group defaults to selected, turning an opt-in batch into opt-out mass carrier edits**
   - **Location**: `design-spec.md §3.1` (`:53`), `§9` (`:235`: `Selection is component-local (signal<Set<string>>, default all)`), `prototype/index.html:60-63, 73-74`, `dark-doctor-partial-wide.png`.
   - **Evidence**: `context.md:23` (U1: "Merged-but-not-done tasks: rely on the overlay plus git-ID reconcile; no mass carrier edit") and `task-description.md:174` (0e.11: "0e applies to merged-but-not-done carriers only as an opt-in batch; U1 keeps the overlay as the default"). The audit found ~90 merged-but-not-done carriers (`task-description.md:6-7`). Defaulting selection to `all` pre-checks the entire `Merged on main` group whenever a user opens "Review stale tasks…" to run 0c carrier repairs or retire superseded backlog tasks, causing unintended mass carrier edits unless the user manually unchecks the group.
   - **Fix**: Default `Merged on main` rows (merged-but-not-done carriers) to **unchecked** on open (e.g., drive initial selection from a per-group/per-row `defaultSelected: boolean` flag from the plan, `false` for `merged`) and note in the group hint that it is opt-in / unselected by default.

2. **[Serious] K1 lane-width spec modifies `<section>` instead of the `<ptah-task-column>` Angular host, so K1.1 will not work in the app**
   - **Location**: `design-spec.md §3.4` (`:138-140`), `§9` (`:239`: `board/task-column.component.ts:67 + spec :229-230 | — | class change only`).
   - **Evidence**: In `libs/frontend/tasks-ui/src/lib/components/board/task-board.component.ts:70-75`, the flex container `<div class="flex h-full items-stretch gap-3 overflow-auto p-4">` wraps `<ptah-task-column>` host elements, not `<section>`. `libs/frontend/tasks-ui/src/lib/components/board/task-column.component.ts:30-69` has no `host` layout binding (no `flex-1` and no `display: contents`). Because `<ptah-task-column>` is a blockified flex item with default `flex: 0 1 auto`, putting `min-w-[220px] flex-1 basis-0` only on the inner `<section>` (`:67`) leaves `<ptah-task-column>` shrink-wrapped to `220px` and fails K1.1 ("expanded columns shall share the available width"). The prototype (`prototype/index.html:205-206`) hid this because `<section class="lane">` was rendered directly inside `.lanes`.
   - **Fix**: Specify host-element sizing on `TaskColumnComponent` (e.g., `host: { '[class]': "collapsed() ? 'block h-full w-[58px] flex-shrink-0' : 'block h-full min-w-[220px] flex-1 basis-0'" }` with inner `<section class="flex h-full w-full flex-col min-h-0 ...">`, or `host: { class: 'contents' }` if preserving `<section>` as the flex item while verifying `tasks-view.component.spec.ts:2056` and `task-column.component.spec.ts:225-239`).

3. **[Serious] Reusing `TaskSweepDialogComponent` focus trap breaks keyboard trapping and initial focus on checkbox rows**
   - **Location**: `design-spec.md §3.1` (`:83-85`), `§5` (`:191-192`), `§9` (`:235`).
   - **Evidence**: `design-spec.md:83-85` directs reusing focus placement and Tab trapping from `TaskSweepDialogComponent` (`libs/frontend/tasks-ui/src/lib/components/task-maintenance-dialog.component.ts:179-214`). That component defines `const FOCUSABLE = 'button:not([disabled])'` (`:26`), which only worked because the sweep dialog has no `<input>` controls. `TaskDoctorBatchDialogComponent` places group and row `<input type="checkbox">` controls before any `<button>`. Reusing `FOCUSABLE` skips all checkboxes on open and allows `Shift+Tab` from the first checkbox to escape the modal dialog (`event.target === focusables[0]` evaluates false when `focusables[0]` is a `<button>`).
   - **Fix**: Specify a dialog focusable selector that includes enabled inputs (e.g., `'input:not([disabled]), button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'`).

4. **[Moderate] Wrapping candidate rows in `<label>` conflicts with the interactive `superseded_by` `<button>` inside the row**
   - **Location**: `design-spec.md §5` (`:197`: "label wraps the row") vs `§3.1` (`:62`: target ID link button inside row).
   - **Evidence**: Putting a `<button>` inside a `<label>` associated with a checkbox is non-conforming interactive-content nesting and risks toggling selection when the user clicks or activates the `superseded_by` task link. Notably, `prototype/index.html:90-96` used `<div class="cand">` rather than `<label>`.
   - **Fix**: Keep the candidate row container as a `<div>` and meet SC 2.5.8 (`24×24 px`) either by sizing the checkbox hit target to `h-6 w-6` (matching `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts:213`) or by associating `<label [for]>` only with the non-button title/ID line.

5. **[Moderate] No expandable preview of the exact proposed carrier text for 0c repairs/adoptions**
   - **Location**: `design-spec.md §3.1` (`:64-65`) vs `task-description.md` 0c.1–0c.2 (`:115-119`).
   - **Evidence**: `task-description.md:115-117` requires the doctor plan to list each non-canonical carrier with its defect and "the exact proposed carrier text", and 0c.2 adoptions create a brand-new `task.md`. `design-spec.md:65` renders only compact diff tokens (`+ frontmatter`, `status: backlog (inferred)`) with no way for the user to inspect the exact generated frontmatter/carrier text before confirming.
   - **Fix**: Add a collapsed per-row disclosure (`<details>` "Preview task.md", `font-mono text-xs bg-surface-2`) on 0c repair and adoption rows (or document explicitly that exact-text preview is inspected only via MCP/CLI plan output).

6. **[Minor] Two saved screenshots in `prototype/screenshots/` predate micro-fixes in `prototype/index.html`**
   - **Location**: `prototype/screenshots/dark-doctor-partial-failure.png` and `prototype/screenshots/dark-filter-archived-board-wide.png`.
   - **Evidence**: `dark-doctor-partial-failure.png` still shows `"Nothing changes until you apply..."` in the post-apply result state (fixed in live `prototype/index.html:128`), and `dark-filter-archived-board-wide.png` wraps `"Replaced by"` onto two lines on the archived card (fixed via `white-space:nowrap` in `prototype/index.html:183`).
   - **Fix**: Re-capture those two screenshots when updating the prototype for Finding 1.

7. **[Minor] Small markup, accessibility, and edge-case copy details**
   - **Focus-ring utility tuple** (`design-spec.md:196`): writes `focus-visible:outline-2 outline-offset-2 outline-base-content`, omitting `focus-visible:outline` (needed for `outline-style: solid`) and `focus-visible:` prefixes; align with the repo pattern `focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-content` (`task-board-header.component.ts:124`, `task-card.component.ts:368`).
   - **Manage `<summary>` accessible label** (`task-board-header.component.ts:125`): currently reads `"Manage tasks: reindex, registry, tidy finished, excluded folders"`; note updating it in §3.1/§9 to include `"review stale tasks"`.
   - **Tooltip/copy pluralization & zero-worktree edge case**:
     - `design-spec.md:128`: `"also in {n} worktree(s)"` tooltip template is singular (`{path} (branch {branch})`); specify listing all sibling entries when `n > 1`.
     - `design-spec.md:156`: missing-folder copy (`"Task folder not found in this checkout or any worktree"` / `"Looked in the main checkout and {n} worktree(s)"`) should handle `n === 0` and the case where `git worktree list` failed AND the task was not found in main (so it does not falsely claim worktrees were searched).
   - **Prototype `Clear` button state** (`prototype/index.html:217`): hardcoded `disabled` even when `Show archived` is checked (`dark-filter-archived-board-wide.png`); `design-spec.md:111` correctly specifies that `Clear` turns `Show archived` off.

## Lane-introduced constraints

- **Missing host skills**: The lane policy specifies `ui-ux-designer` and `angular-frontend-patterns` for UI/design review, but neither skill is available in this Antigravity CLI host's skill catalogue (available skills: `agy-customizations`, `antigravity-guide`, `conversations`, `run-workflow`, `swarm_monitor`, `swarm_pane`). Reported per skill-use rules; independent permitted review proceeded using the repository's own design tokens, components, and requirements.
- **Read-only design-gate scope**: No `npm`, `nx`, build, serve, or Electron runtime checks were run (prohibited by task scope). Visual verification was performed against the static `prototype/index.html` over `file://` in headless Chromium (`ptah_browser_*`), cross-checked against live Angular source files and Tailwind/CSS tokens.
- **Prototype build constraint** (inherited from author lane, `prototype/README.md:54-56`): No Tailwind compile was permitted during prototype authoring, so `proto.css` hand-wrote Tailwind utilities and checkbox dimensions; all referenced tokens and components were independently verified against `apps/ptah-extension-webview/tailwind.config.js`, `apps/ptah-extension-webview/src/styles.css`, and `libs/frontend/ui`.

## Proposed removals

None. Every existing control, dialog, drawer section, filter, card badge/crumb/menu, collapsed 58 px rail, list view, and inspector row is preserved; all proposed UI changes are additive.
