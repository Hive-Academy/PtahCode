# B2 Implementation Report (`TASK_2026_2620_0527`)

## Skills Verified

- `ui-ux-designer`: present at `.claude/skills/ui-ux-designer/SKILL.md`
- `angular-frontend-patterns`: present at `.claude/skills/angular-frontend-patterns/SKILL.md`
- `angular-developer`: present at `.claude/skills/angular-developer/SKILL.md`
- `tailwind-css-patterns`: present at `.claude/skills/tailwind-css-patterns/SKILL.md`
- Missing skills: none

## Files Changed and Added

### Modified (within B2 write set)

- `libs/frontend/core/src/lib/layout/index.ts` — exported `NavigationDrawerService` and `NavigationDrawerCloseOptions`.
- `libs/frontend/chat/src/lib/components/molecules/global-config-actions.component.ts` — added `presentation` (`'icons' | 'menu'`) and `itemSelected` output; renders 48 px `menuitem` rows with visible labels and inline Setup attention/running indicators in `menu` mode.
- `libs/frontend/chat/src/lib/components/molecules/global-config-actions.component.spec.ts` — added unit spec for `menu` presentation.
- `libs/frontend/chat/src/lib/components/organisms/workspace-sidebar.component.ts` — converted workspace rows to native `<button type="button">` siblings (no nested buttons / no clickable `div`), added `mode` (`'sidebar' | 'compact'`) and `workspaceSelected` output, put `Remove workspace` inside a `...` row menu in `compact` mode (44 x 44 trigger) and revealed `.remove-btn` on `:focus-within` / `@media (hover: none)` in `sidebar` mode, gated Add Folder on `isAvailableRemotely('workspace:addFolder')`, and added optional `workspaceSwitchError` alert rendering.
- `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts` — added `compact` top-bar branch (`ptah-compact-top-bar`), omitted tab strip, logo, vertical tabs (`ptah-sidebar-tab`), inline `ptah-workspace-sidebar`, and docked git panel in `compact`, kept a single `<ptah-app-shell>` instance across breakpoint changes, scoped `min-w-[400px]` / `min-w-[300px]` and the glass `min-width: 384px` rule to `expanded` (`>= 1024px`), relaxed `min-w-[13rem]` in `medium` (`medium:min-w-0`), mounted `<ptah-navigation-drawer>`, and added an in-memory full-screen `compact` Git sheet (`compactGitOpen`) with a 44 x 44 Back button without calling `setEditorPanelVisible` or `toggleEditorPanel`.
- `apps/ptah-electron-e2e/src/mobile-guard/remote-overflow.guard.ts` — updated 390 x 844 navigation to open the navigation drawer (`compact-nav-menu-button` -> `nav-surface-*`) and More menu (`compact-more-menu-button` -> `config-menu-item-settings`), and removed `'chat-empty': 'B2'` from `KNOWN_OVERFLOW`.

### Added (within B2 write set)

- `libs/frontend/core/src/lib/layout/navigation-drawer.service.ts` + `navigation-drawer.service.spec.ts`
- `libs/frontend/chat/src/lib/components/organisms/workspace-sidebar.component.spec.ts`
- `libs/frontend/chat/src/lib/components/templates/shell/compact-top-bar.component.ts` + `compact-top-bar.component.spec.ts`
- `libs/frontend/chat/src/lib/components/templates/shell/shell-more-menu.component.ts` + `shell-more-menu.component.spec.ts`
- `libs/frontend/chat/src/lib/components/templates/shell/navigation-drawer.component.ts` + `navigation-drawer.component.spec.ts`
- `libs/frontend/chat/src/lib/components/templates/shell/navigation-drawer-surfaces.component.ts` + `navigation-drawer-surfaces.component.spec.ts`
- `libs/frontend/chat/src/lib/components/templates/electron-shell.compact.spec.ts`

## Focused Checks and Exit Codes

All checks below ran after the final code edit:

1. **Core unit tests** (`node scripts/verify.mjs --exec --task b2-impl -- bash -c "npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/layout/layout-breakpoint.service.spec.ts libs/frontend/core/src/lib/layout/navigation-drawer.service.spec.ts && ..."`):
   - `libs/frontend/core/src/lib/layout/layout-breakpoint.service.spec.ts`: PASS (7/7)
   - `libs/frontend/core/src/lib/layout/navigation-drawer.service.spec.ts`: PASS (5/5)
   - Exit code: `0`
2. **Chat unit tests** (same chained `verify.mjs` invocation, 18 suites, 124 tests):
   - `libs/frontend/chat/src/lib/components/molecules/global-config-actions.component.spec.ts`: PASS
   - `libs/frontend/chat/src/lib/components/organisms/workspace-sidebar.component.spec.ts`: PASS
   - `libs/frontend/chat/src/lib/components/organisms/workspace-sidebar.dev-link.spec.ts`: PASS
   - `libs/frontend/chat/src/lib/components/templates/shell/navigation-drawer-surfaces.component.spec.ts`: PASS
   - `libs/frontend/chat/src/lib/components/templates/shell/shell-more-menu.component.spec.ts`: PASS
   - `libs/frontend/chat/src/lib/components/templates/shell/compact-top-bar.component.spec.ts`: PASS
   - `libs/frontend/chat/src/lib/components/templates/shell/navigation-drawer.component.spec.ts`: PASS
   - `libs/frontend/chat/src/lib/components/templates/electron-shell.compact.spec.ts`: PASS (6/6)
   - `libs/frontend/chat/src/lib/components/templates/electron-shell.activity-placement.spec.ts`: PASS
   - `libs/frontend/chat/src/lib/components/templates/electron-shell.apps-tab.spec.ts`: PASS
   - `libs/frontend/chat/src/lib/components/templates/electron-shell.command-center-tab.spec.ts`: PASS
   - `libs/frontend/chat/src/lib/components/templates/electron-shell.config-gate.spec.ts`: PASS
   - `libs/frontend/chat/src/lib/components/templates/electron-shell.machines-tab.spec.ts`: PASS
   - `libs/frontend/chat/src/lib/components/templates/electron-shell.notification-center.spec.ts`: PASS
   - `libs/frontend/chat/src/lib/components/templates/electron-shell.remote-access-toast.spec.ts`: PASS
   - `libs/frontend/chat/src/lib/components/templates/electron-shell.review-dock.spec.ts`: PASS
   - `libs/frontend/chat/src/lib/components/templates/electron-shell.setup-badge.spec.ts`: PASS
   - `libs/frontend/chat/src/lib/components/templates/electron-shell.view-transition.spec.ts`: PASS
   - Exit code: `0`
3. **Tailwind parity check** (`node scripts/verify.mjs --exec --task b2-impl -- npx jest --config apps/ptah-extension-webview/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-extension-webview/src/app/layout-breakpoints.parity.spec.ts`):
   - `apps/ptah-extension-webview/src/app/layout-breakpoints.parity.spec.ts`: PASS (5/5)
   - Exit code: `0`
4. **TypeScript type-checks**:
   - `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json`: Exit code `0`
   - `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`: Exit code `0`
   - `npx tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.json`: Exit code `0`
   - `npx ngc --noEmit --project libs/frontend/core/tsconfig.lib.json`: Exit code `0`
   - `npx ngc --noEmit --project libs/frontend/chat/tsconfig.lib.json`: Exit code `0` (0 errors; 0 warnings in changed/new files)
5. **ESLint** (`npx eslint` across all 18 modified and added `.ts` files):
   - Exit code: `0` (0 errors, 1 pre-existing `max-lines` warning on `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts`).

## What Was Left Out and Why

1. **Exposing `workspace:switch` refusal error from `ElectronLayoutService`**:
   - `libs/frontend/core/src/lib/services/electron-layout.service.ts` is outside the B2 write set, so it was not modified.
   - `ElectronLayoutService.restoreHostFolder` already reverts `_activeWorkspaceIndex` when `workspace:switch` is refused remotely, keeping the current workspace. However, `ElectronLayoutService.debouncedWorkspaceSwitch` currently only logs `result.error` to `console.error` without storing it in a signal.
   - `WorkspaceSidebarComponent` checks an optional `workspaceSwitchError` signal on `ElectronLayoutService` and renders it in `[data-testid="workspace-switch-error"]` (tested with `"This workspace is unavailable remotely."`), so wiring a `workspaceSwitchError` signal in `ElectronLayoutService` (clearing on next switch and setting `result.error` on refusal) is a small follow-up outside B2's write set.
2. **Out-of-scope epic batches**:
   - Session list `TemplatePortal` registration in the drawer (B3; the drawer currently renders `"Open Chat to see sessions"`).
   - `medium` drawers and `medium` git drawer (B4), chat/permission cards (B5), and other surface-specific mobile fixes (B6-B9).
3. **Builds and e2e execution**:
   - Excluded per brief rules (`Do not build or run e2e`); `apps/ptah-electron-e2e/src/mobile-guard/remote-overflow.guard.ts` was verified with `tsc --noEmit` and `eslint` only, not executed against Electron.

## Fix round 1

### Skills Verified

- `ui-ux-designer`: present at `.claude/skills/ui-ux-designer/SKILL.md`
- `angular-frontend-patterns`: present at `.claude/skills/angular-frontend-patterns/SKILL.md`
- Missing skills: none

### Fixes Applied

1. **Finding 1 (Compact Git sheet modal)**: added `CdkTrapFocus` (`cdkTrapFocus`) on `[data-testid="compact-git-sheet"]` in `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts`, marked `<ptah-compact-top-bar>` and `.electron-shell-body` `inert` while `compactGitOpen()` is true, handled Escape both inside the sheet and via `document:keydown.escape` (guarded by `!event.defaultPrevented`), and restored focus to `[data-testid="compact-more-menu-button"]` via `afterNextRender` after `inert` clears on close.
2. **Finding 2 (Close overlays on leaving `compact`)**: updated `libs/frontend/core/src/lib/layout/navigation-drawer.service.ts` to close the navigation drawer with `{ restoreFocus: false }` whenever transitioning out of `compact` (including `compact` -> `medium` and `compact` -> `expanded`) or growing to `expanded`, and cleared `compactGitOpener` when `compactGitOpen` closes on `!isCompact()` / no-folder transitions in `electron-shell.component.ts`.
3. **Finding 5 (`openCompactGit()` closes navigation drawer)**: updated `openCompactGit()` in `electron-shell.component.ts` to call `this.navDrawer.close({ restoreFocus: false })` if the drawer is open.
4. **Finding 6 (Workspace row menu keyboard/outside-click handling)**: updated `libs/frontend/chat/src/lib/components/organisms/workspace-sidebar.component.ts` so opening a row menu focuses `[data-testid="workspace-row-remove-menuitem"]`, clicking anywhere outside `[role="menu"]` and its active trigger closes the menu, and pressing Escape closes the menu (stopping propagation before any parent drawer) and returns focus to the row's `[data-testid="workspace-row-menu-trigger"]`.
5. **Finding 7 (Drop `radiogroup`/`radio`)**: removed `role="radiogroup"` and `role="radio"` / `aria-checked` from `workspace-sidebar.component.ts` and marked the active workspace `<button>` with `aria-current="true"` in both `sidebar` and `compact` modes.
6. **Finding 9 (`aria-controls` on open drawer content)**: moved `id="ptah-navigation-drawer"` onto the drawer content root inside `<ptah-native-drawer>` in `libs/frontend/chat/src/lib/components/templates/shell/navigation-drawer.component.ts`, and bound `[attr.aria-controls]="navDrawer.isOpen() ? drawerPanelId : null"` in `libs/frontend/chat/src/lib/components/templates/shell/compact-top-bar.component.ts`.
7. **Finding 3 (Remove unused `workspaceSwitchError` hook)**: removed the unused `workspaceSwitchError` alert/computed hook from `workspace-sidebar.component.ts` and its stub/test from `workspace-sidebar.component.spec.ts` (deferred to B3 per decision 22).

### Files Modified

- `libs/frontend/core/src/lib/layout/navigation-drawer.service.ts`
- `libs/frontend/core/src/lib/layout/navigation-drawer.service.spec.ts`
- `libs/frontend/chat/src/lib/components/templates/shell/compact-top-bar.component.ts`
- `libs/frontend/chat/src/lib/components/templates/shell/compact-top-bar.component.spec.ts`
- `libs/frontend/chat/src/lib/components/templates/shell/navigation-drawer.component.ts`
- `libs/frontend/chat/src/lib/components/templates/shell/navigation-drawer.component.spec.ts`
- `libs/frontend/chat/src/lib/components/organisms/workspace-sidebar.component.ts`
- `libs/frontend/chat/src/lib/components/organisms/workspace-sidebar.component.spec.ts`
- `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts`
- `libs/frontend/chat/src/lib/components/templates/electron-shell.compact.spec.ts`

(Note: `apps/ptah-extension-webview/src/styles.css` and `libs/frontend/core/src/lib/layout/layout-breakpoints.ts` show concurrent unstaged edits already present in the worktree and were not modified by this round.)

### Focused Checks and Exit Codes

All checks below ran after the final code edit:

1. **Core & Chat unit tests** (`node scripts/verify.mjs --exec --task b2-fix-final -- bash -c "npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/layout/layout-breakpoint.service.spec.ts libs/frontend/core/src/lib/layout/navigation-drawer.service.spec.ts && npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/molecules/global-config-actions.component.spec.ts libs/frontend/chat/src/lib/components/organisms/workspace-sidebar.component.spec.ts libs/frontend/chat/src/lib/components/organisms/workspace-sidebar.dev-link.spec.ts libs/frontend/chat/src/lib/components/templates/shell/navigation-drawer-surfaces.component.spec.ts libs/frontend/chat/src/lib/components/templates/shell/shell-more-menu.component.spec.ts libs/frontend/chat/src/lib/components/templates/shell/compact-top-bar.component.spec.ts libs/frontend/chat/src/lib/components/templates/shell/navigation-drawer.component.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.compact.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.activity-placement.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.apps-tab.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.command-center-tab.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.config-gate.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.machines-tab.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.notification-center.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.remote-access-toast.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.review-dock.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.setup-badge.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.view-transition.spec.ts"`):
   - Core: 2 suites, 13/13 tests passed (`navigation-drawer.service.spec.ts`, `layout-breakpoint.service.spec.ts`)
   - Chat: 18 suites, 128/128 tests passed (including `compact-top-bar.component.spec.ts`, `navigation-drawer.component.spec.ts`, `workspace-sidebar.component.spec.ts`, `electron-shell.compact.spec.ts`)
   - Exit code: `0`
2. **TypeScript & Angular template type-checks**:
   - `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json`: Exit code `0`
   - `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`: Exit code `0`
   - `npx ngc --noEmit --project libs/frontend/core/tsconfig.lib.json`: Exit code `0`
   - `npx ngc --noEmit --project libs/frontend/chat/tsconfig.lib.json`: Exit code `0` (0 errors; 0 warnings in changed files)
   - Note: `npx tsc --noEmit --project libs/frontend/core/tsconfig.spec.json` failed with exit code `2` due to pre-existing type errors in unrelated spec files (`auth-state.service.spec.ts`, `autopilot-state.service.spec.ts`, `codex-readiness.service.spec.ts`, `mock-rpc-service.ts`, and `libs/shared` BigInt target checks; per `CLAUDE.md`, frontend `tsconfig.spec.json` is not a CI gate).
3. **ESLint** (`npx eslint` across all 10 modified `.ts` files):
   - Exit code: `0` (0 errors; 1 pre-existing `max-lines` warning on `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts`).

