# B6 Fix Report — Round 3

## Summary

Simplified the compact Git handoff so the sheet opens only after `@ptah-extension/git-ui` loads and `ReviewNavigationService` is resolved, removing the pre-open rollback, `openSeq`, `compactGitSessionId`, deferred focus, and `restoreFocus: false` rollback path.

## Changes

### 1. `libs/frontend/chat/src/lib/services/change-set/change-set-actions.service.ts`
- **`CompactGitHandler` & `CompactGitBridge`**:
  - Removed `focus` and `sessionId` from `CompactGitHandler`.
  - Removed `openSeq` and `beginOpen` (`commit` / `rollback`) from `CompactGitBridge`.
  - Simplified `CompactGitHandler.close` and `CompactGitBridge.close` to take no options (`() => void`).
- **`ChangeSetActionsService.openInDock` (compact branch)**:
  1. Checks `compactGit?.hasHandler`; throws `Error(failureText)` if missing.
  2. Awaits `import('@ptah-extension/git-ui')`.
  3. Resolves `ReviewNavigationService` via `this.injector.get(git.ReviewNavigationService)`. If the dynamic import or injector lookup throws, logs via `console.error` via `throwCompactOpenFailure` and throws `Error(failureText, { cause })` without opening the sheet.
  4. Calls `compactGit.open(compactOptions)`; if it returns `false`, throws `Error(failureText)` without calling `navigate`.
  5. Calls `navigate(navigation)`; if it throws, logs via `console.error` via `throwCompactOpenFailure` and throws `Error(failureText, { cause })`.
- Desktop (non-compact) `openInDock`, VS Code `executeCommand`, and `InspectorGitSectionComponent` (`reviewChanges()` awaits `openScm({ returnToDetailsTrigger: true })` before emitting `reviewRequested`) remain unchanged.

### 2. `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts`
- Removed `compactGitSessionId` and all increments on open/close/breakpoint/folder/surface transitions.
- Simplified `compactGitBridge.register(...)` to `{ isOpen, open, close }` (removed `focus` and `sessionId`).
- Updated `openCompactGit` to focus `compactGitBackBtn` immediately via `afterNextRender` whenever opening (removed the `!options?.returnToDetailsTrigger` deferred-focus condition and `focusCompactGitBack()`), while keeping the `if (this.compactGitOpen()) return true;` guard so overlapping opens preserve the first opener and do not refocus Back.
- Updated `closeCompactGit()` to remove the `options?: { readonly restoreFocus?: boolean }` parameter and `restoreFocus === false` early-return branch while preserving opener return focus and clearing `compactGitOpener`.

### 3. `libs/frontend/canvas/src/lib/canvas-rail/canvas-inspector-dock.component.ts`
- Verified via search that no removed member (`beginOpen`, `openSeq`, `compactGitSessionId`, `CompactGitHandler`, `CompactGitBridge`) is referenced in `libs/frontend/canvas`; no edits required.

### 4. Specs Updated
- `libs/frontend/chat/src/lib/services/change-set/change-set-actions.service.spec.ts`:
  - Removed tests for `sessionId`-scoped rollback and `close({ restoreFocus: false })`.
  - Updated existing compact routing test to reflect `open()` being called on a second open while already open (handler keeps the first opener).
  - Added controllable deferred `@ptah-extension/git-ui` import mock and tests for:
    - **(a)** import rejection -> promise rejects with `Error(failureText, { cause })`, sheet never opened, `navigate` not called.
    - **(b)** overlapping requests during a pending import -> when resolved, sheet opens once and preserves the first opener while both navigate; when rejected, both promises reject, `open()` is never called, and no failed sheet is opened.
    - **(c)** promise resolves only after `open()` sets the sheet open and `navigate()` runs (`open -> navigate -> resolved`).
- `libs/frontend/chat/src/lib/components/templates/electron-shell.compact.spec.ts`:
  - Replaced the synchronous `mockSelectComparison` throw in the inspector failure check with a deferred `@ptah-extension/git-ui` import rejection test, verifying `[data-testid="compact-git-sheet"]` is never opened, `[data-compact-sheet]` remains open, `.electron-shell-body` never becomes `inert`, and focus stays on `Review changes`.
  - Verified pending import resolves -> `[data-testid="compact-git-sheet"]` opens, `[data-compact-sheet]` closes on accept, and `[data-testid="compact-git-back"]` receives immediate focus.
  - Added overlapping transcript action checks during a pending import (resolves -> one sheet opened, Back restores focus to the first transcript opener; rejects -> both promises reject, no failed sheet left, shell body not `inert`).

## Verification

All checks ran after the final edit (`npx prettier --write` on the two spec files):

- **Focused Chat Jest specs** (`node scripts/verify.mjs --exec --task b6-fix3 -- npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/change-set/change-set-actions.service.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.compact.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.review-dock.spec.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-git-section.component.spec.ts`):
  - **PASS** — 4 suites passed, 49 tests passed (exit code `0`), logged in `.ptah/tmp/b6-fix3-final.log`.
- **TypeScript (`tsconfig.lib.json`)**:
  - `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` — **PASS** (exit code `0`).
  - `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.lib.json` — **PASS** (exit code `0`).
- **ESLint** (`npx eslint` on all 4 modified files):
  - **PASS** — 0 errors, 1 pre-existing `max-lines` warning on `electron-shell.component.ts` (exit code `0`).
- **Prettier** (`npx prettier --check` on all 4 modified files):
  - **PASS** — all matched files use Prettier code style (exit code `0`).
- **Notes / Unmet Requirements**:
  - Lane skills `ui-ux-designer` and `angular-frontend-patterns` are not present in this session's available skills list; this task involved TypeScript state/focus-timing refactoring only with no UI/design changes.
  - `libs/frontend/chat/tsconfig.spec.json` and rendered Electron/Playwright visual runs were not part of the authorized check list.
