# B6 Review Fix Report

## Summary

Resolved all six confirmed review findings from `.ptah/specs/TASK_2026_2631_5523/review-independent.md` within the authorized write set, with focused Jest specs covering every finding.

## Changes per Finding

1. **HIGH 1 — Narrow desktop board (<400 px) Session details opener**
   - `libs/frontend/canvas/src/lib/canvas-rail/canvas-focus-area.component.ts`: added `showDetailsOpener = input(false)` and rendered the 44 px minimum (`min-h-11 min-w-11`) `[data-details-trigger]` "Session details" bar whenever `showDetailsOpener()` is `true`.
   - `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.ts`: bound `[showDetailsOpener]="compactSheet()"` on `<ptah-canvas-focus-area>`, matching the exact condition (`breakpoints.isCompact() || (width > 0 && width < 400)`) that suppresses the inspector rail while leaving wide desktop boards unchanged.

2. **HIGH 2 — Compact inspector "Review changes" routing**
   - `libs/frontend/chat/src/lib/services/change-set/change-set-actions.service.ts`: added root-provided `CompactGitBridge` and updated `ChangeSetActionsService.openInDock()` so compact viewports (`LayoutBreakpointService.isCompact()`) open the shell's compact Git sheet via `CompactGitBridge` without calling `ElectronLayoutService.setEditorPanelVisible(...)` (preserving desktop layout state and persistence), rolling back via `compactGit.close()` if loading `@ptah-extension/git-ui` fails. Desktop and VS Code paths are unchanged.
   - `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts`: registered `compactGitOpen` open/close/state handlers with `CompactGitBridge` (cleaned up on destroy) and added `openCompactGitFromAction()` preferring `[data-details-trigger]` as the return-focus opener.
   - `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-git-section.component.ts`, `session-inspector.component.ts`, `session-inspector.component.html`: added `reviewRequested` output emitted when `Review changes` is activated.
   - `libs/frontend/canvas/src/lib/canvas-rail/canvas-inspector-dock.component.ts`: bound `(reviewRequested)="handOffToCompactGit()"` on the sheet inspector to close `detailsOpen` synchronously in compact without stealing focus back to `[data-details-trigger]`, leaving only the compact Git sheet open.

3. **MEDIUM 3 — Omit "Open beside" from compact card menu**
   - `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.ts`: wrapped `[data-action="open-beside"]` in `@if (!breakpoints?.isCompact())` so compact menus exclude it from the DOM, initial focus (`focusMenuItem(0)`), and arrow-key navigation while desktop keeps it.
   - `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.ts`: removed the now-unused `::ng-deep ptah-canvas-rail [data-action='open-beside']` media rule.

4. **MEDIUM 4 — Focus return to real Session details opener after touch/Escape**
   - `libs/frontend/canvas/src/lib/canvas-rail/canvas-focus-area.component.ts`: changed `toggleDetailsRequested` to `output<HTMLElement>()` and emitted the `#detailsTrigger` button reference on click.
   - `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.ts` & `canvas-inspector-dock.component.ts`: passed the opener through `toggleDetails(opener?: HTMLElement)` and stopped capturing arbitrary active elements such as `document.body` or composer inputs when `opener` is omitted (only capturing `[data-details-trigger]` inside `root()`).

5. **MEDIUM 5 (bounded) — Single named modal dialog & inert board siblings**
   - `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-inspector.component.ts` & `session-inspector.component.html`: added `ownsModal = input(true)` so `presentation="sheet"` omits duplicate `role="dialog"` / `aria-modal="true"` when `[ownsModal]="false"` is passed by a modal parent, while standalone callers retain default `true`.
   - `libs/frontend/canvas/src/lib/canvas-rail/canvas-inspector-dock.component.ts`: passed `[ownsModal]="false"` on `<ptah-session-inspector presentation="sheet">` so `[data-compact-sheet]` (`role="dialog"`, `aria-modal="true"`, `aria-label="Session details"`) is the sole modal owner, and simplified `isCanvasInspectorTabbable`.
   - `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.ts`: moved `[attr.inert]="compactSheetOpen() ? '' : null"` to the outer `.flex-1.flex-col` content wrapper so both `@if (notice())` (including `Dismiss notice`) and `[data-testid="rail-pane-container"]` (alongside `<ptah-canvas-rail>` when expanded) are inert while the details sheet is open.

6. **LOW 6 — Visible-split pane labels and announcements**
   - `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.ts`: switched `paneLabel()`, `focus()`, the `announceReplaced` effect branch, the stacked/side-by-side announcement effect, and `onTabKey()` from `splitDisplayed()` to `splitVisible()`.

## Tests Added / Extended

- `libs/frontend/canvas/src/lib/canvas-rail/canvas-focus-area.component.spec.ts`: verifies `showDetailsOpener` visibility, 44 px classes (`min-h-11 min-w-11`), and emitting the real button element.
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-inspector-dock.component.spec.ts`: verifies focus return to the passed opener after close and Escape even when focus remained on another input, single modal dialog ownership, and `handOffToCompactGit()` closing `detailsOpen` without stealing focus.
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.spec.ts`: verifies narrow desktop (`1024` px viewport / `380` px board) opener visibility, open/close/reopen, and widening restoration; real `[data-details-trigger]` focus restoration after close and Escape with focus on an unrelated input; fully loaded `SessionInspectorComponent` with a board `notice` exposing one `"Session details"` modal and inerting `Dismiss notice` and board panes until close; and compact-to-expanded transition test asserting `Focused session: b` in compact and both original session IDs/sides (`Top session: a`, `Bottom session: b, active`) after widening.
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.spec.ts`: verifies at compact breakpoint that the CDK `OverlayContainer` menu omits `open-beside`, initially focuses `rename`, and skips `open-beside` on arrow navigation, while desktop retains `open-beside` as first focused item.
- `libs/frontend/chat/src/lib/services/change-set/change-set-actions.service.spec.ts`: verifies compact Electron routing of `openScm`, `review`, and `openFile` through `CompactGitBridge` (including failure rollback) without touching `setEditorPanelVisible`.
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-git-section.component.spec.ts` & `session-inspector.component.spec.ts`: verifies `reviewRequested` emission and `[ownsModal]="false"` omitting nested dialog/modal attributes.
- `libs/frontend/chat/src/lib/components/templates/electron-shell.compact.spec.ts`: verifies paired phone (`isElectron=true`, `isRemoteClient=true`, `compact`) routing of `openScm()` to `compact-git-sheet` with `editorPanelVisible` initially `false` and untouched through widen-to-expanded.

## Focused Verification Results

- Canvas Jest (`node scripts/verify.mjs --exec --task b6-fix -- npx jest --config libs/frontend/canvas/jest.config.ts --runInBand --coverage=false --runTestsByPath ...`, `.ptah/tmp/b6-fix-canvas.log`): exit 0 — 4 passed suites, 266 passed tests.
- Chat Jest (`node scripts/verify.mjs --exec --task b6-fix-chat -- npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath ...`, `.ptah/tmp/b6-fix-chat.log`): exit 0 — 4 passed suites, 78 passed tests.
- TypeScript (`npx tsc --noEmit --project libs/frontend/canvas/tsconfig.lib.json` and `libs/frontend/chat/tsconfig.lib.json`, `.ptah/tmp/b6-fix-static.log`): exit 0 for both projects.
- ESLint (`npx eslint <17 changed files>`, `.ptah/tmp/b6-fix-static.log`): exit 0 (0 errors, 56 pre-existing warnings in large/spec files).
- Prettier (`npx prettier --check <17 changed files>`, `.ptah/tmp/b6-fix-static.log`): exit 0.

## Open / Follow-up Items

- **Shell top bar inertness while details sheet is open**: intentionally left untouched per task scope (Finding 5 bounded); needs follow-up if the compact shell top bar should be made inert when the board's details sheet is open.
- **Skill availability**: `ui-ux-designer` was present locally and read; `angular-frontend-patterns` was unavailable in local and skills.sh search results.
- **Rendered browser/Electron visual check**: not run per task's no-serve/build/e2e constraint.
