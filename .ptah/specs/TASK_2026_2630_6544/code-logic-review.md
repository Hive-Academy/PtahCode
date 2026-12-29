Reviewed-Run: 23c827a1-3a74-4c05-afb6-0a1cf06fa559

# Code Logic Review — `TASK_2026_2630_6544`

## Scope and checks

### Scope reviewed

All 19 modified files in `git diff -- libs apps`:
- **Apps**:
  - `libs/frontend/mcp-apps-page/src/lib/components/apps-page.component.ts`
  - `libs/frontend/mcp-apps-page/src/lib/components/apps-surface-panel.component.ts`
  - `libs/frontend/mcp-apps-page/src/lib/components/space-connections-panel.component.ts`
  - `libs/frontend/mcp-apps-page/src/lib/components/apps-page-splitter.spec.ts`
- **Bots**:
  - `libs/frontend/bots-ui/src/lib/bots-page.component.ts`
  - `libs/frontend/bots-ui/src/lib/bot-editor.component.ts`
  - `libs/frontend/bots-ui/src/lib/bot-list-row.component.ts`
  - `libs/frontend/bots-ui/src/lib/bot-skills-picker.component.ts`
  - `libs/frontend/bots-ui/src/lib/tool-id-chip-input.component.ts`
  - `libs/frontend/bots-ui/src/lib/bot-delete-dialog.component.ts`
- **Analytics**:
  - `libs/frontend/dashboard/src/lib/components/dashboard-grid/dashboard-grid.component.html`
  - `libs/frontend/dashboard/src/lib/components/dashboard-grid/dashboard-toolbar.component.ts`
  - `libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.ts`
  - `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-breakdown-table.component.ts`
  - `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.html`
- **Voice**:
  - `libs/frontend/command-center/src/lib/components/command-center-page.component.css`
  - `libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts`
  - `libs/frontend/command-center/src/lib/components/command-center-start.component.ts`
- **Shared UI**:
  - `libs/frontend/ui/src/lib/foundation/page-header.component.ts`

Supporting context and unedited collaborators read in full or relevant blocks: `.ptah/specs/TASK_2026_2630_6544/review-brief.md`, `b8a-brief.md`, `b8b-brief.md`, `b8a-report.md`, `b8b-report.md`, `.ptah/specs/TASK_2026_2617_3e1b/design-spec.md`, `apps/ptah-extension-webview/tailwind.config.js`, `libs/frontend/core/src/lib/layout/layout-breakpoints.ts`, `layout-breakpoint.service.ts`, `libs/frontend/ui/src/lib/foundation/list-detail.component.ts`, `libs/frontend/ui/src/lib/patterns/form-actions/form-actions.component.ts`, `libs/frontend/ui/src/lib/patterns/table/table.component.ts`, `libs/frontend/ui/src/lib/tokens/ptah-tokens.css`, `libs/frontend/bots-ui/src/lib/bot-save-bar.component.ts`, `bot-identity-runtime-section.component.ts`, `bot-skills-tools-section.component.ts`, `bot-memory-approval-section.component.ts`, `libs/frontend/dashboard/src/lib/components/plan-limits/plan-limit-board-row.component.*`, `plan-limit-board-row.model.ts`, `usage-kpi-strip.component.ts`, `usage-top-sessions.component.ts`, `usage-worktree-list.component.ts`, `stacked-bar-chart.*`, `usage-cost-donut.component.ts`, `usage-cost-summary.component.ts`, `usage-cost-quality.component.ts`, `libs/frontend/command-center/src/lib/scene/command-scene.component.ts`, `scene-layout.ts`, `command-center-header.component.ts`, `command-rail-tabs.component.ts`, `command-dock.component.ts`, `command-overlay.component.ts`, `libs/frontend/mcp-apps-page/src/lib/components/apps-transcript.component.ts`, `apps-focus-memory.directive.ts`.

### Checks run

- **Apps Jest**: `node scripts/verify.mjs --exec --task b8-review -- npx jest --config libs/frontend/mcp-apps-page/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/mcp-apps-page/src/lib/components/apps-page-splitter.spec.ts libs/frontend/mcp-apps-page/src/lib/components/apps-page.component.spec.ts libs/frontend/mcp-apps-page/src/lib/components/apps-surface-panel.component.spec.ts libs/frontend/mcp-apps-page/src/lib/components/space-connections-panel.component.spec.ts` -> **PASS** (4 suites, 56 tests passed, exit 0).
- **Bots Jest (components)**: `node scripts/verify.mjs --exec --task b8-review -- npx jest --config libs/frontend/bots-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/bots-ui/src/lib/bots-page.component.spec.ts libs/frontend/bots-ui/src/lib/bot-editor.component.spec.ts libs/frontend/bots-ui/src/lib/bot-list-row.spec.ts libs/frontend/bots-ui/src/lib/bot-delete-dialog.spec.ts libs/frontend/bots-ui/src/lib/bot-selection-controls.spec.ts` -> **FAIL** (4 suites passed, 1 failed — `bot-selection-controls.spec.ts:261`, 101/102 passed, exit 1).
- **Bots Jest (form sections)**: `node scripts/verify.mjs --exec --task b8-review -- npx jest --config libs/frontend/bots-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/bots-ui/src/lib/bot-form-sections.spec.ts` -> **PASS** (1 suite, 22 tests passed, exit 0).
- **Dashboard Jest**: `node scripts/verify.mjs --exec --task b8-review -- npx jest --config libs/frontend/dashboard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.spec.ts libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.spec.ts libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-kpi-strip.component.spec.ts libs/frontend/dashboard/src/lib/components/dashboard-grid/dashboard-toolbar.component.spec.ts` -> **PASS** (4 suites, 76 tests passed, exit 0).
- **Command Center Jest**: `node scripts/verify.mjs --exec --task b8-review -- npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts libs/frontend/command-center/src/lib/components/command-center-start.component.spec.ts libs/frontend/command-center/src/lib/scene/command-scene.component.spec.ts` -> **PASS** (3 suites, 112 tests passed, exit 0).
- **CSS cascade comparison (`command-center-page.component.css` vs `HEAD`)**: Normalized all rules preceding the `/* Compact covers both portrait phones ... */` query against `HEAD` — prefix is byte-for-byte identical after comment/whitespace normalization (no non-compact rule changed, disappeared, or moved in the cascade).
- **`ptah_get_diagnostics`**: Timed out at 45 s (`typescript-compiler — Unavailable: TypeScript check still running after 45s`) on two attempts; full workspace `tsc` and visual Electron browser checks were not run under the review brief constraints.
- **Skill availability**: `ui-ux-designer` and `angular-frontend-patterns` are absent from the host's skill catalogue; review proceeded directly against the approved design spec and repository code.

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 5/10 |
| Assessment | NEEDS_REVISION |
| Blocking issues | 2 |
| Serious issues | 2 |
| Moderate issues | 3 |
| Failure modes found | 7 |

Score justification: 5/10 (real gaps). The diff does not merit 7–8 because two blocking correctness defects remain: a failing unit test and broken accessible chip text in `bots-ui`, and a `min-h-[320px]` stage lock inside `CommandSceneComponent` that prevents the Voice canvas from resizing to compact heights (`202 px`, `177 px`, `64 px`) and clips/occludes the scene. It is above 3–4 because the Apps one-pane preservation, Bots list-detail Back/unsaved guard, Analytics plan-limits/table scroll fixes, and Tailwind `compact:` variant handling are structurally sound and desktop layouts (`>= 640px`, height `>= 500px`) are preserved.

## Five logic questions

### 1. How does this fail silently?

- **Voice stage height lock and canvas clipping** (`libs/frontend/command-center/src/lib/scene/command-scene.component.ts:96, 480-489`; `libs/frontend/command-center/src/lib/components/command-center-page.component.css:299-302, 360-363`): `command-center-page.component.css` shrinks `.stage` to `clamp(120px, 24dvh, 210px)` in portrait and `64px` in short landscape, and `command-center-page.component.spec.ts:1213-1218` passes by string-matching the CSS file. At runtime, `<ptah-command-scene>`'s inner `#stage` keeps `min-h-[320px]`, so `ResizeObserver` never observes a height change below `320px`, the canvas remains `320 * dpr` px tall, and `.stage`'s `overflow-hidden` silently clips the bottom 117–256 px of the rendered scene (and `.stats-band` covers the entire `64px` stage in landscape).
- **Split width write if breakpoint enters `compact` mid-gesture** (`libs/frontend/mcp-apps-page/src/lib/components/apps-page.component.ts:585-591, 619-625`): `onSplitDragEnded` and `commitKeyResize` do not re-check `isCompact()`, so an in-flight drag or key resize started before transitioning to `compact` silently writes `appsSplitWidth` on pointerup/keyup/destroy.

### 2. What user action produces unexpected behaviour?

- **Toggling Hands-on or using an un-enforced provider on Voice in `compact`** (`libs/frontend/command-center/src/lib/components/command-center-header.component.ts:46-59`; `command-center-page.component.css:330-358`): When `rolePending()` or `roleUnenforced() && !handsOn()` is true, `<header>` renders a `<p role="status" class="w-full ...">`. Because `command-center-page.component.css:331` forces `flex-wrap: nowrap` on `<header>`, that `w-full` paragraph refuses to wrap and sits on the same row, pushing or crushing the header actions strip horizontally.
- **Updating an existing App connection key in short landscape Electron (`800×480`)** (`libs/frontend/mcp-apps-page/src/lib/components/space-connections-panel.component.ts:250-258`): Clicking `Update key` opens a raw `<input>` that lacks `compact:min-h-11 compact:text-base`, staying ~28 px tall with 14 px text while the create form inputs at lines 120, 133, and 144 are 44 px / 16 px.

### 3. What input data produces a wrong answer rather than an error?

- **Uninstalled skill ID or unresolved/overlapping tool ID in Bots** (`libs/frontend/bots-ui/src/lib/bot-skills-picker.component.ts:41-48`; `tool-id-chip-input.component.ts:32-40`): When a bot has a skill ID not in `installedSkills()` or a tool ID missing from `knownIds()` / overlapping with the opposite list, the DOM text concatenates with no separating space (`"missing(unavailable)"`, `"missing(unresolved)"`, `"onein both lists"`).
- **Long multi-word window labels in Plan limits at 360 px** (`libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.ts:140-146`; `plan-limit-board-row.model.ts:148-152`): `minmax(0, 1fr) minmax(2rem, 0.9fr)` allocates ~66 px to `.board-label` at 360 px, wrapping multi-word window labels across 2–3 lines rather than keeping one calm line per limit.

### 4. What happens when a dependency fails, times out, or returns a shape it should not?

- **Workspace/session catalog failure in Bots**: `BotsPageComponent.loadCatalogs()` (`bots-page.component.ts:542-566`) catches errors, sets `catalogFailed`, and guards stale responses with `catalogSequence` and `destroyRef.destroyed`. Unreadable bots render as read-only diagnostic cards without actions (`bot-list-row.component.ts:29-45`).
- **Analytics refresh or partial data failure**: `usage-dashboard.component.html:10-28, 84-114` preserves stale data with `opacity-60` and explicit status banners, and `usage-dashboard.component.html:14` gives the `partial` trigger button a 44×44 px hit target in `compact`.
- **Apps send failure**: `AppsPageComponent.send()` (`apps-page.component.ts:661-669`) restores `draft` if `session.error()` is set and the user has not typed new text.
- **Voice `getContext('2d')` null / `ResizeObserver` absent**: `CommandSceneComponent.initialize()` (`command-scene.component.ts:418-422`) emits `canvasUnavailable(true)` so the fallback `.stage-fallback` panel renders instead.

### 5. What is missing that the requirements never mentioned?

- **Automated verification of CSS `@media` rules vs component host sizes**: JSDOM unit tests (`apps-page-splitter.spec.ts:397-444`, `command-center-page.component.spec.ts:1164-1220`) do not evaluate `@media` rules or layout geometry, which allowed `CommandSceneComponent`'s `min-h-[320px]` conflict with `.stage`'s `64px`/`202px` compact height to go undetected.
- **Landscape `recent-grid` behavior on Voice start screen**: `command-center-start.component.ts:141` retains `min-[600px]:grid-cols-2` even though line 92 was updated with `compact:!grid-cols-1`.

## Numbered findings and failure modes

### 1. [Blocking] Missing space before status text in `BotSkillsPickerComponent` and `ToolIdChipInputComponent` breaks `bot-selection-controls.spec.ts`

- **Files**: `libs/frontend/bots-ui/src/lib/bot-skills-picker.component.ts:41-48`, `libs/frontend/bots-ui/src/lib/tool-id-chip-input.component.ts:32-40`
- **Concrete failure**:
  1. Wrapping `{{ skill.id }}` and `{{ id }}` in `<span class="min-w-0 truncate compact:max-w-40" ...>{{ ... }}</span>` removed the trailing whitespace text node before `@if (...) { <span>(unavailable)</span> }` / `<span>(unresolved)</span>` / `<span>in both lists</span>`. Angular template compilation strips inter-element whitespace around `@if` blocks.
  2. When rendering an unavailable skill (`missing`), an unknown tool, or an overlapping tool (`one`), `nativeElement.textContent` becomes `"missing(unavailable)"`, `"missing(unresolved)"`, and `"onein both lists"` instead of `"missing (unavailable)"`, `"missing (unresolved)"`, and `"one in both lists"`.
  3. Running `libs/frontend/bots-ui/src/lib/bot-selection-controls.spec.ts` fails at line 261 (`Expected substring: "missing (unavailable)"`, `Received string: "missing(unavailable) × Add skills "`). (`b8b-report.md:23` omitted `bot-selection-controls.spec.ts` from its Jets run.)
- **Fix**: Restore explicit whitespace before each status span (for example, `<span>&#32;(unavailable)</span>`, `<span>&#32;(unresolved)</span>`, and `<span>&#32;in both lists</span>`, or `&#32;` between the spans) and re-run `bot-selection-controls.spec.ts`.

### 2. [Blocking] Voice `#stage` `min-h-[320px]` locks canvas height and clips/occludes the scene in `compact`

- **Files**: `libs/frontend/command-center/src/lib/scene/command-scene.component.ts:94-104, 219-232, 480-489`, `libs/frontend/command-center/src/lib/components/command-center-page.component.css:299-308, 360-367`
- **Concrete failure**:
  1. In `compact`, `command-center-page.component.css:299-302` sets `.stage` to `height: clamp(120px, 24dvh, 210px); min-height: 0;` (202.56 px at 390×844; 177.6 px at 360×740), and `lines 360-363` set `.stage { height: 64px; }` at 844×390.
  2. Inside `<main class="stage ... overflow-hidden">`, `<ptah-command-scene>` renders `<div #stage class="relative h-full min-h-[320px] w-full overflow-hidden">` (`command-scene.component.ts:94-96`).
  3. Because `#stage` enforces `min-height: 320px` and `ptah-command-scene` has no `display: block; height: 100%` constraint, `stage.clientHeight` stays `320` in all `compact` viewports:
     - `CommandSceneComponent.resize()` (`lines 480-489`) sets `canvas.height = 320 * dpr` and `viewport.height = 320`.
     - Height changes within `[64px, 320px]` (including rotating between 390×844 and 844×390) never alter `stage.clientHeight`, so the `ResizeObserver` on `#stage` never updates canvas height.
     - `sceneViewport` (`lines 219-232`) computes `sceneRect` inside a 320 px box, placing spheres and overlay plates around `y ≈ 185–207 px`, while `<main class="stage">` (`overflow-hidden`) clips everything below 202 px / 177 px / 64 px. At `844×390`, `.stats-band` (`min-height: 64px`, `position: absolute; inset: 0 0 auto; z-index: 10`) covers the entire 64 px height of `.stage`, leaving 0 px of visible canvas.
- **Fix**: Give `ptah-command-scene` `display: block; height: 100%; min-height: 0;` and remove or override `min-h-[320px]` on `#stage` in `compact` (e.g., `compact:min-h-0`), and ensure that when `.stage` height in short landscape (`64px`) is entirely occupied by `.stats-band`, `sceneRect` / scene visibility handles the zero-remaining-height state cleanly rather than drawing into a 320 px clipped box.

### 3. [Serious] Compact Command Center header `flex-wrap: nowrap` breaks status banners when `rolePending()` or `roleUnenforced()` is true

- **Files**: `libs/frontend/command-center/src/lib/components/command-center-page.component.css:330-358`, `libs/frontend/command-center/src/lib/components/command-center-header.component.ts:11, 46-59`
- **Concrete failure**:
  1. `command-center-header.component.ts:11` uses `<header class="flex min-h-[60px] flex-wrap ...">` so conditional `<p role="status" class="w-full ...">` banners (`lines 46-59`, shown when `rolePending()` or `roleUnenforced() && !handsOn()` is active) wrap onto their own full-width row below the title and actions.
  2. `command-center-page.component.css:331` forces `flex-wrap: nowrap` on `ptah-command-center-header header` in `compact`.
  3. When a status banner is rendered in `compact`, the `w-full` `<p>` stays on the single horizontal flex row beside `div:first-child` and `div:nth-child(2)`, squeezing the actions strip or overflowing horizontally off the header.
- **Fix**: Keep `flex-wrap: wrap` on `header` (or wrap `div:first-child` + `div:nth-child(2)` in a dedicated non-wrapping row, or constrain `header > div:nth-child(2)` to `min-width: 0` while allowing `p[role="status"]` to wrap onto a second line with `flex: 1 0 100%`).

### 4. [Serious] `SpaceConnectionsPanelComponent` misses compact touch-target and font-size classes on inline "Update key" input

- **Files**: `libs/frontend/mcp-apps-page/src/lib/components/space-connections-panel.component.ts:249-258` (contrast with lines `120, 133, 144`)
- **Concrete failure**:
  1. The create-connection form's three raw `<input>` elements (`lines 120, 133, 144`) were updated with `compact:min-h-11 compact:text-base` for 44 px targets and 16 px font size.
  2. The inline `Update key` form's raw `<input #updateKeyField>` (`line 257`, `data-testid="space-update-key-input"`) uses `px-2 py-1 text-sm` (~28 px tall, 14 px font) without `compact:min-h-11 compact:text-base`.
  3. In short-landscape Electron (`800×480`, which matches `compact` via `(max-height: 499.98px) and (max-width: 1023.98px)`), opening App Connections and clicking `Update key` renders an undersized input.
- **Fix**: Add `compact:min-h-11 compact:text-base` to `space-update-key-input` at `space-connections-panel.component.ts:257`.

### 5. [Moderate] `AppsPageComponent` can commit `appsSplitWidth` if a breakpoint change to `compact` occurs mid-resize

- **Files**: `libs/frontend/mcp-apps-page/src/lib/components/apps-page.component.ts:551-625`
- **Concrete failure**:
  1. `onSplitPointerDown` (`line 552`), `onSplitDragMoved` (`line 570`), and `onSplitKeydown` (`line 599`) return early when `this.isCompact()` is true.
  2. `onSplitDragEnded` (`lines 585-591`) and `commitKeyResize` (`lines 619-625`) do not check `this.isCompact()`. If a resize begins in `medium`/`expanded`, mutates `layout.appsSplitWidth()`, and the viewport crosses into `compact` before mouseup/keyup/destroy, `commitAppsSplitWidth()` persists the split width during `compact`.
- **Fix**: Check `if (this.isCompact())` in `onSplitDragEnded` and `commitKeyResize` before calling `commitAppsSplitWidth()`, and reset to `drag.startStored` / `keyRunStartStored` instead of persisting.

### 6. [Moderate] `apps-page-splitter.spec.ts` stubs `AppsSurfacePanelComponent` and does not verify CSS hiding or tab-order exclusion

- **Files**: `libs/frontend/mcp-apps-page/src/lib/components/apps-page-splitter.spec.ts:49-57, 397-444`
- **Concrete failure**:
  1. The compact test (`lines 397-444`) uses `StubSurfacePanelComponent` and checks `.apps-compact-surface-open` class toggling and `app-frame` DOM identity.
  2. It does not assert that `APPS_PAGE_STYLES` includes the `display: none` rules for `.apps-layout:not(.apps-compact-surface-open) .apps-surface` and `.apps-layout.apps-compact-surface-open .apps-conversation` (contrast with the `@container` rule assertion at `lines 383-385`), nor does it exercise the real `AppsSurfacePanelComponent` Back button or an in-flight resize crossing into `compact`.
- **Fix**: Assert the compact `display: none` selectors in `APPS_PAGE_STYLES` and add a test for mid-gesture transition into `compact`.

### 7. [Moderate] `command-center-start.component.ts` `recent-grid` uses width-only `min-[600px]:grid-cols-2` at `844×390` (`compact`)

- **Files**: `libs/frontend/command-center/src/lib/components/command-center-start.component.ts:141` (compare with line `92`)
- **Concrete failure**:
  1. Line `92` adds `compact:!grid-cols-1` to override `md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]` at `844×390`.
  2. Line `141` keeps `min-[600px]:grid-cols-2` without a `compact:` override, so at `844×390` (`compact` landscape) the recent sessions grid stays 2 columns while the parent layout is 1 column. (Cards still fit horizontally at 844 px without overflow.)
- **Fix**: If single-column layout is intended across all `compact` viewports, add `compact:!grid-cols-1` at `command-center-start.component.ts:141`.

### Out-of-scope observations (outside the B8a/B8b write sets, verified in code)

- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-top-sessions.component.ts:74`: lacks an explicit `[data-guard-scroll-x]` wrapper around `<ptah-table>` (though `PtahTableComponent` provides its own `.ptah-table-scrollport.overflow-x-auto`).
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-worktree-list.component.ts:25-27, 65-68`: raw `<button data-testid="usage-worktrees-toggle">` uses `min-h-6` and worktree `<li>` rows use `py-1` without 44 px compact targets.
- `libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.ts:140-146`: at 360 px portrait, `minmax(0, 1fr) minmax(2rem, 0.9fr)` allocates ~66 px to `.board-label`, causing multi-word window labels to wrap onto 2–3 lines (no overlap or clipping).
- `libs/frontend/command-center/src/lib/components/command-center-page.component.css:323-325`: sets `min-height: 44px` on `ptah-command-rail-tabs [role='tab']` without `min-width: 44px` (safe with 4 `flex-1` tabs at >= 360 px).

## Data flow

1. **Apps compact pane & split state**:
   - `LayoutBreakpointService.isCompact` (`layout-breakpoint.service.ts:29-31`) -> `AppsPageComponent.isCompact` (`apps-page.component.ts:378`) -> template binds `[class.apps-compact-surface-open]="isCompact() && compactSurfaceOpen()"` (`line 161`), `[style.--apps-conversation-width]="isCompact() ? null : splitWidth() + 'px'"` (`line 162-164`), and `[attr.aria-valuenow]`/`[attr.aria-valuemax]` = `null` in compact (`lines 337-339`). **OK** for keeping `appsSplitWidth` out of compact layout.
   - Pane switch (`openSurface()` / `closeSurface()`, `lines 391-407`) updates in-memory `compactSurfaceOpen` signal, CSS `display: none` hides the inactive pane (`lines 132-133`), `ptah-apps-surface-panel` stays mounted (`line 353`), and `queueMicrotask` moves focus to `apps-back-to-conversation` / `apps-open-surface`. **OK** in browsers; spec relies on stub (`Moderate #6`).
   - Resize handlers (`lines 551-625`): `pointerdown`/`dragMoved`/`keydown` guard `isCompact()`, **GAP** on `onSplitDragEnded` and `commitKeyResize` (`Moderate #5`).
2. **Bots list-detail Back & unsaved-changes guard**:
   - `BotListRowComponent` emits `selectedBot` -> `BotsPageComponent.selectBot()` (`bots-page.component.ts:485-505`) -> `leaveDraft()` (`lines 471-484`) checks `store.dirty()`, awaits `coordinator.confirm(...)`, checks `workspaceGeneration`, discards if confirmed, selects bot, sets `detailOpen`.
   - `PtahListDetailComponent` (`list-detail.component.ts:12, 91`) emits `back` -> `BotsPageComponent.back()` (`lines 531-541`) -> awaits `leaveDraft()` -> sets `detailOpen(false)` only when confirmed -> `PtahListDetailComponent` restores focus (`lines 85-87`). **OK**.
   - `BotEditorComponent` save bar (`bot-editor.component.ts:72-77`): sets `position: static !important` on both `ptah-bot-save-bar` and `:host ::ng-deep ptah-bot-save-bar ptah-form-actions`, moving the bar into scroll flow above `env(safe-area-inset-bottom)`. **OK**.
   - Bot skill/tool chips (`bot-skills-picker.component.ts:41-48`, `tool-id-chip-input.component.ts:32-40`): **BROKEN** whitespace before status spans (`Blocking #1`).
3. **Analytics compact layout & tables**:
   - `dashboard-grid.component.html:11` sets `compact:p-3`; `page-header.component.ts:7-10` hides description with `compact:sr-only`; `dashboard-toolbar.component.ts:71` hides `Refresh` text with `compact:hidden` while keeping `aria-label`. **OK**.
   - `plan-limits-panel.component.ts:124-151` hides `.board-heads`, resets `--board-columns: 72px minmax(0, 1fr)`, wraps `.board-head`, spans `.board-list` across `1 / -1` with `subgrid` and `min-height: 44px` on `.board-line`. **OK** (no collision/clipping; multi-word labels wrap in 360 px).
   - `usage-breakdown-table.component.ts:137` wraps Model and Day `<ptah-table>` inside `[data-guard-scroll-x].overflow-x-auto`. **OK**.
4. **Voice compact layout & canvas**:
   - `command-center-page.component.css:284-367` stacks `.layout` with `12px` padding, shrinks `.stage`, flows `.dock` immediately below `.stage`, sets `.rail-tabs` `44px` with `overflow-x: auto`, and formats `.rail-header` / `ptah-command-center-header`.
   - `ptah-command-center-header` (`line 331`): **GAP** `flex-wrap: nowrap` breaks conditional `p[role="status"].w-full` (`Serious #3`).
   - `CommandSceneComponent` (`command-scene.component.ts:96, 480-489`): **BROKEN** `#stage` `min-h-[320px]` prevents canvas height updates and causes clipping/occlusion (`Blocking #2`).

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| Apps: one pane in compact, frame never reloads/loses state, hidden pane unfocusable, no split write | PARTIAL | `onSplitDragEnded`/`commitKeyResize` lack `isCompact()` guard; `space-update-key-input` lacks `compact:min-h-11 compact:text-base`; splitter spec uses stub and skips CSS rule assertions. |
| Bots: unsaved guard, save bar, Back work in every state; `::ng-deep` scoped to `:host` | PARTIAL | Guard, save bar, Back, and `:host ::ng-deep` work; chip truncation change broke spacing before `(unavailable)`/`(unresolved)`/`in both lists` and fails `bot-selection-controls.spec.ts`. |
| Voice: dock, stop, mic reachable at 390×844, 360×740, 844×390; consent/reduced-motion/rAF preserved; canvas size on height change | PARTIAL | Dock/stop/mic reachability, reduced motion, consent, and rAF are intact, but `#stage` `min-h-[320px]` locks canvas height at 320 px and clips/occludes stage at 390×844, 360×740, and 844×390; header `flex-wrap: nowrap` breaks conditional status `<p>`. |
| Analytics: no cut-off figure/label/reset; tables scroll in own box | COMPLETE | Plan limits headers no longer overlap; breakdown tables sit inside `[data-guard-scroll-x]` (out-of-scope `usage-top-sessions` lacks explicit marker but uses `ptah-table` scrollport). |
| No wrong width-only condition at 844×390 | PARTIAL | `command-center-start.component.ts:141` retains `min-[600px]:grid-cols-2` (`recent-grid`) at 844×390. |
| No `compact:` vs `sm:/md:/lg:/min-[...]/max-[...]` collision without `!` | COMPLETE | Verified across all 19 changed files (`command-center-start.component.ts:92` uses `compact:!grid-cols-1`). |
| No change at `>= 640px` with height `>= 500px` (except `title` for truncated text) | COMPLETE | Verified all diffs and normalized CSS prefix of `command-center-page.component.css` against `HEAD`. |
| Specs test the behavior they name | PARTIAL | `bot-selection-controls.spec.ts` fails; `apps-page-splitter.spec.ts` stubs surface panel and omits CSS `display: none` assertions; `command-center-page.component.spec.ts` asserts CSS strings, missing `#stage` `min-h-[320px]` lock. |

Implicit requirements not addressed:
- Ensuring `CommandSceneComponent` collapses or adapts `#stage` when parent `.stage` is constrained below `320px`.

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Keyboard open (`390×470`) on Apps | YES | `.apps-layout` flex column, transcript `flex: 1 1 auto; min-height: 0`, composer `shrink-0` | Verified in code; runtime visual check pending |
| Resize/rotate `compact` <-> `medium`/`expanded` mid-split-drag on Apps | NO | `onSplitDragEnded`/`commitKeyResize` lack `isCompact()` guard | Could persist `appsSplitWidth` from compact |
| `rolePending()` or `roleUnenforced()` banner in Voice `compact` | NO | `header` forced to `flex-wrap: nowrap` while banner has `w-full` | Squeezes/overflows header actions |
| Height change (`390×844` -> `844×390`) on Voice canvas | NO | `#stage` keeps `min-h-[320px]` inside `64px`/`202px` `.stage` | `ResizeObserver` does not update height; canvas clipped/occluded |
| Unavailable skill or unresolved/overlapping tool in Bots | NO | Chip span wrap stripped space before status text | Fails `bot-selection-controls.spec.ts:261`; concatenates AT text |
| Dirty draft + workspace change or Back in Bots | YES | `workspaceGeneration` check + `leaveDraft()` confirm before discard/close | None |
| Long connection names/URLs in Space Connections at 360 px | YES | `truncate` with `[attr.title]` and `flex-wrap` actions | `space-update-key-input` misses `compact:min-h-11 compact:text-base` |

## Verdict

- Recommendation: REVISE
- Confidence: HIGH
- Top risk: The Voice stage canvas stays locked at 320 px height and is clipped/occluded across `compact` viewports, and `bot-selection-controls.spec.ts` fails on the missing chip status space.
- What a robust implementation would add:
  1. Restore the separating space before `(unavailable)`, `(unresolved)`, and `in both lists` in `bot-skills-picker.component.ts` and `tool-id-chip-input.component.ts`, and re-run `bot-selection-controls.spec.ts`.
  2. Allow `ptah-command-scene` and `#stage` to shrink below 320 px in `compact` (`display: block; height: 100%; min-height: 0;` + removing/overriding `min-h-[320px]`), and handle the 64 px short-landscape stage height cleanly relative to `.stats-band`.
  3. Preserve wrapping for `p[role="status"]` banners inside `ptah-command-center-header header` in `compact`.
  4. Add `compact:min-h-11 compact:text-base` to `space-update-key-input`, guard `onSplitDragEnded`/`commitKeyResize` against `isCompact()`, and address the `apps-page-splitter.spec.ts` and `command-center-start.component.ts:141` gaps.

Verdict: REVISE
