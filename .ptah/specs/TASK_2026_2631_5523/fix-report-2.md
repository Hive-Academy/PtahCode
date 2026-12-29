# B6 Fix Report — Round 2

## Summary

Addressed the round-2 review findings in `.ptah/specs/TASK_2026_2631_5523/review-independent-2.md` within the authorized write set, with focused Jest, TypeScript, ESLint, and Prettier checks passing after the final edit.

## Changes per Item

### A. Narrow desktop board (<400 px) rail & compact-only Session details opener
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-inspector-dock.component.ts`:
  - Changed `injectCanvasInspectorDockState` `dockShown` to `sources.focusedId() !== null && !breakpoints.isCompact()` so a non-compact viewport keeps the rail eligible even when the board is `< 400 px`.
  - Updated the rail template guard back to `@if (dockShown() && !compactSheetOpen() && !isCompactViewport())` and `occupiedWidth()` to match `dockShown() && !isCompactViewport()`, keeping the desktop rail visible on narrow non-compact boards until the compact details sheet opens, while still suppressing the rail in compact viewports (`breakpoints.isCompact()`).
  - Updated `restoreDetailsFocus()` so the `[data-details-trigger]` fallback only runs when `this.breakpoints.isCompact()` is `true`; non-compact narrow boards restore focus to the rail via `focusRailExpand()`.
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-focus-area.component.ts` & `canvas-rail-board.component.ts`:
  - Removed the `showDetailsOpener` input and its binding on `<ptah-canvas-focus-area>`.
  - Restored the CSS-only `hidden shrink-0 justify-end border-b border-surface-border px-2 compact:flex` wrapper around `[data-details-trigger]` so the `'Session details'` opener row displays only in compact viewports (`toggleDetailsRequested` still emits the real button element).
- Tests updated/added:
  - `libs/frontend/canvas/src/lib/canvas-rail/canvas-focus-area.component.spec.ts`: verifies `hidden` + `compact:flex` classes, 44 px classes (`min-h-11`, `min-w-11`), and emission of the real button element.
  - `libs/frontend/canvas/src/lib/canvas-rail/canvas-inspector-dock.component.spec.ts`: verifies narrow desktop boards keep `[data-inspector-rail]` and `56 px` `occupiedWidth` until `expandInspector` opens `[data-compact-sheet]`, and restore the rail on close.
  - `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.spec.ts`: restored `split and the compact sheet start from the rail with no separator`, and updated the narrow-board / compact-opener test to assert that a `380 px` board in a `1024 px` `expanded` viewport keeps `[data-inspector-rail]`, keeps the opener row `hidden`, opens `[data-compact-sheet]` from `[data-inspector-expand]`, restores focus to `[data-inspector-expand]` on close, and switches to `[data-details-trigger]` (`compact:flex`, `min-h-11`, `min-w-11`) in a `compact` viewport.

### B. Failed Git handoff & scoped rollback
- `libs/frontend/chat/src/lib/services/change-set/change-set-actions.service.ts`:
  - Added `CompactGitOpenOptions` and `CompactGitBridge.beginOpen(options)` returning `{ commit, rollback }` scoped to the captured `handler`, monotonic `openSeq`, and optional `handler.sessionId()` (plus `wasOpen === false`).
  - If no handler is registered, `handler.open(...)` returns `false`, or loading/navigating `@ptah-extension/git-ui` throws, `openInDock()` rejects and only rolls back (`handler.close({ restoreFocus: false })`) when the opening is still the same unclosed session—preventing a late import failure from request A from closing a newer Git sheet opened by request B (e.g. after Back + toolbar reopen).
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-git-section.component.ts`:
  - Changed `reviewChanges()` to await `this.changeSetActions.openScm({ returnToDetailsTrigger: true })` and emit `reviewRequested` only after acceptance (guarded against component destruction); on refusal/rejection, details remain open and focus is preserved.
- `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts`:
  - Added `compactGitSessionId` incremented on compact Git open/close/forced-dismiss transitions and exposed via `CompactGitBridge.register({ ..., sessionId: () => this.compactGitSessionId, focus: () => this.focusCompactGitBack() })`.
  - Deferred focusing `compactGitBackBtn` on `returnToDetailsTrigger` handoffs until `attempt.commit()`, and supported `closeCompactGit({ restoreFocus: false })` on async rollback so failed imports keep focus inside the still-open details sheet.
- Tests updated/added:
  - `libs/frontend/chat/src/lib/services/change-set/change-set-actions.service.spec.ts`: covers missing handler, refused `open()`, and scoped rollback where request A fails after Back + toolbar reopen B without closing B.
  - `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-git-section.component.spec.ts`: asserts `reviewRequested` is emitted only after `openScm({ returnToDetailsTrigger: true })` resolves and is not emitted when `openScm` rejects.
  - `libs/frontend/chat/src/lib/components/templates/electron-shell.compact.spec.ts`: asserts failed/refused `Review changes` transitions keep `[data-compact-sheet]` open, keep `[data-testid="compact-git-sheet"]` absent, and preserve focus on the `Review changes` button.

### C. Originating focus return & second open request preservation
- `libs/frontend/chat/src/lib/components/organisms/transcript/chat-transcript.component.ts`:
  - Added a capture-phase click listener on the transcript host to capture the clicked `[data-testid="turn-summary-review-all"]` or `[data-testid="turn-summary-file-action"]` button (falling back to `activeElement` inside the transcript) and pass it to `ChangeSetActionsService.review(changeSet, opener)` / `openFile(changeSet, path, opener)`.
- `libs/frontend/chat/src/lib/services/change-set/change-set-actions.service.ts`:
  - Forwarded `opener` through `openInDock(..., opener ? { opener } : undefined)` and skipped calling `handler.open(...)` when `handler.isOpen()` is already `true`.
- `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts`:
  - Reserved `[data-details-trigger]` lookup strictly for `options?.returnToDetailsTrigger`.
  - For action requests with `opener`, uses `options.opener` (or active non-body element); toolbar opens still fall back to `[data-testid="compact-more-menu-button"]`.
  - Guarded `openCompactGit` with `if (this.compactGitOpen()) return true;` so a second open request while compact Git is already open preserves the original `compactGitOpener` and does not refocus `compactGitBackBtn`.
- Tests updated/added:
  - `libs/frontend/chat/src/lib/components/organisms/transcript/chat-transcript.display.spec.ts`: asserts `review` and `openFile` receive the originating `turn-summary-review-all` and `turn-summary-file-action` button elements.
  - `libs/frontend/chat/src/lib/components/templates/electron-shell.compact.spec.ts`: asserts transcript `review(changeSet, transcriptBtn)` followed by a second `openFile(changeSet, 'src/a.ts', secondTranscriptBtn)` while open preserves focus inside the Git sheet and returns focus on Back to `transcriptBtn` (not `[data-details-trigger]` or `secondTranscriptBtn`).

### D. Optional: closing details when toolbar opens compact Git
- **Skipped (write-set / architecture boundary)**: `CompactGitBridge` is not exported from `libs/frontend/chat/src/index.ts` (outside the allowed write set), and injecting `ChangeSetActionsService` in `CanvasInspectorDockComponent` pulls `ChangeSetStore` into the canvas-rail dependency graph, breaking canvas unit-test `TabManagerService` mocks with `this.tabManager.activeTabSessionId is not a function`. Recorded below as a follow-up.

### E. Review test fixes
- `libs/frontend/chat/src/lib/components/templates/electron-shell.compact.spec.ts`: replaced the local-signal test with `AppShellInspectorStubComponent` rendering the real `SessionInspectorComponent` and `InspectorGitSectionComponent`, clicking the real `'Review changes'` button, and asserting `[data-compact-sheet]` closes only on accept, `[data-testid="compact-git-sheet"]` alone remains, desktop `editorPanelVisible` stays `false`, and Back restores focus to `[data-details-trigger]`.
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.spec.ts`: updated the compact split transition test (`keeps a split through compact while showing one pane and a details sheet`) to set `width.set(1500)` (`splitStacked() === false`, above the `1440 px` stacking threshold) before `openBeside('b')` so the transition into `844 px` compact actually crosses the threshold while asserting `'stacked'` is not announced.
- `libs/frontend/chat/src/lib/services/change-set/change-set-actions.service.spec.ts`: added `expect(openCompact).toHaveBeenCalledTimes(1)` after the second request (`await service.review(CHANGE_SET, secondOpener)`).

## Focused Verification Results

- **Canvas Jest** (`node scripts/verify.mjs --exec --task b6-fix2-canvas -- npx jest --config libs/frontend/canvas/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/canvas/src/lib/canvas-rail/canvas-focus-area.component.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-inspector-dock.component.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.spec.ts`, `.ptah/tmp/b6-fix2-canvas.log`): exit `0` — 4 passed suites, 267 passed tests.
- **Chat Jest** (`node scripts/verify.mjs --exec --task b6-fix2-chat -- npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/change-set/change-set-actions.service.spec.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-git-section.component.spec.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/session-inspector.component.spec.ts libs/frontend/chat/src/lib/components/organisms/transcript/chat-transcript.display.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.compact.spec.ts`, `.ptah/tmp/b6-fix2-chat.log`): exit `0` — 5 passed suites, 95 passed tests.
- **TypeScript** (`npx tsc --noEmit --project libs/frontend/canvas/tsconfig.lib.json` and `libs/frontend/chat/tsconfig.lib.json`, `.ptah/tmp/b6-fix2-static.log`): exit `0` for both (`TSC_CANVAS:0`, `TSC_CHAT:0`).
- **ESLint** (`npx eslint <14 changed files>`, `.ptah/tmp/b6-fix2-static.log`): exit `0` (0 errors, 38 pre-existing warnings in large/spec files).
- **Prettier** (`npx prettier --check <14 changed files>`, `.ptah/tmp/b6-fix2-static.log`): exit `0` (`All matched files use Prettier code style!`).

## What Is Left / Follow-ups

- **Item D & compact shell top bar inertness while details sheet is open**: closing the board's details sheet when compact Git opens from the toolbar (or making the compact top bar inert while the details sheet is open) requires exporting a lightweight compact modal/Git state signal from `@ptah-extension/core` or `@ptah-extension/chat` (`index.ts`) without pulling `ChangeSetStore` into `libs/frontend/canvas`.
- **Missing skills**: neither `ui-ux-designer` nor `angular-frontend-patterns` was available in the session's skill list or workspace.
- **Rendered Electron / paired-phone check**: not run per task's no-build/serve/e2e constraint.
