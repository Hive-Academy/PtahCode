# B4 Implementation Report - Tablet and narrow window (`medium`, 640-1023 px, height >= 500)

## Summary of Changes

1. **Medium top bar & navigation drawer (`libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts`, `libs/frontend/core/src/lib/layout/navigation-drawer.service.ts`)**
   - Added a `44x44` menu button (`ptahIconButton`, `size="lg"`, `label="Open navigation"`, `[attr.aria-expanded]="navDrawer.isOpen()"`, `data-testid="medium-nav-menu-button"`) at the left of the desktop top bar when `breakpoints.isMedium()` is true.
   - Adjusted the navbar height to `h-10 medium:h-12` (keeping `.h-10` and desktop `expanded` 40px height intact) and hid the `PtahCode` logo text below `expanded` (`hidden expanded:inline`) so the icon tab strip and actions fit comfortably in `medium`.
   - Kept `[showSurfaces]="breakpoints.isCompact()"` on `<ptah-navigation-drawer>` so the navigation drawer opens in `medium` without the surfaces grid while showing workspaces and the sessions outlet.
   - Scoped the inline `ptah-workspace-sidebar`, the `Workspaces` vertical `ptah-sidebar-tab`, the docked `.electron-git-dock` + resize handle + detached git rail, and the `Git` vertical `ptah-sidebar-tab` to `breakpoints.isExpanded()`, so none render in `medium` or `compact`.
   - Updated `NavigationDrawerService` so any breakpoint transition (`prevBreakpoint !== next`, including `medium -> expanded` and `medium -> compact`) closes the drawer with `{ restoreFocus: false }`.

2. **Medium right-side Git overlay drawer & review handoff (`libs/frontend/chat/src/lib/components/templates/shell/medium-git-drawer.component.ts`, `electron-shell.component.ts`, `libs/frontend/chat/src/lib/services/change-set/change-set-actions.service.ts`)**
   - Added `MediumGitDrawerComponent` (`ptah-medium-git-drawer`) wrapping `ptah-native-drawer` (`side="right"`, `widthClass="w-[min(90vw,560px)] max-w-full ptah-medium-git-drawer"`, `ariaLabel="Git"`), reusing CDK Dialog modal semantics, focus trap, Escape, backdrop click dismissal, lazy `@ptah-extension/git-ui` dock loading, error banner, and Retry action.
   - Added a `44x44` Git button (`ptahIconButton`, `size="lg"`, `label="Git"`, `aria-haspopup="dialog"`, `[attr.aria-expanded]="mediumGitOpen()"`, `data-testid="medium-git-button"`) to the `medium` top bar when `layout.hasWorkspaceFolders()` is true; opening and closing restores focus to `mediumGitOpener` (or `medium-git-button`).
   - Added in-memory `mediumGitOpen` signal (starts `false`, never persisted) and `openMediumGit` / `closeMediumGit` handlers without calling `toggleWorkspaceSidebar()`, `setEditorPanelVisible()`, `toggleEditorPanel()`, `persistLayout()`, or `setRailCollapsed()`.
   - Extended `CompactGitBridge` registration in `ElectronShellComponent` and `ChangeSetActionsService.openInDock` (`isOverlayBreakpoint()` using `isBelowExpanded()`) so inspector and transcript review handoffs (`openScm`, `review`, `openFile`) open the `medium` Git overlay without mutating `editorPanelVisible`, enforcing the same stale-request `compactGitEpoch` and `isCurrent` guards across view/surface changes, shell navigation, and breakpoint transitions.
   - Transitioning out of `medium` (including growing to `expanded`) bumps `compactGitEpoch`, closes `mediumGitOpen` and `navDrawer` without focusing removed openers, and restores the saved desktop layout unchanged.

3. **Tests**
   - Added `libs/frontend/chat/src/lib/components/templates/electron-shell.medium.spec.ts` covering `medium` top bar, menu button, hidden vertical tabs/sidebar/docked git, min-width floor removal, navigation drawer without surfaces grid, `medium` Git overlay modal/focus-trap/Escape/backdrop/focus-return, inspector and transcript handoffs with epoch guards, `medium -> expanded` transition preserving saved desktop state, and layout spies.
   - Added `medium` handoff and epoch guard tests to `libs/frontend/chat/src/lib/services/change-set/change-set-actions.service.spec.ts`.
   - Added `showSurfaces = false` test to `libs/frontend/chat/src/lib/components/templates/shell/navigation-drawer.component.spec.ts`.
   - Added `medium -> expanded` and `medium -> compact` auto-close tests to `libs/frontend/core/src/lib/layout/navigation-drawer.service.spec.ts`.
   - Updated `LayoutBreakpointService` mock in `libs/frontend/chat/src/lib/components/templates/electron-shell.spaces-tab.spec.ts` with `isMedium`, `isExpanded`, and `isBelowExpanded`.

## What Was Not Done and Why

- **Inline canvas Rail removal in `medium` (`libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.ts`)**: `libs/frontend/canvas/**` is outside the B4 write set (`context.md` / task write set). `NavigationDrawerComponent` renders its `Sessions` portal outlet and placeholder in `medium`; routing the canvas board's `usesDrawerRail` to `isBelowExpanded()` remains scoped to `libs/frontend/canvas` if scheduled separately.
- **Top-bar Setup/Theme relocation into a More menu in `medium`**: Kept the desktop top-bar icon actions in place per the B4 task scope and write set (which excludes `global-config-actions.component.ts` and `shell-more-menu.component.ts`), while dropping `min-w-[13rem]` via `medium:min-w-0` and hiding the `PtahCode` text label below `expanded`.
- **Visual/e2e screenshots, builds, `ngc` template typecheck, and `nx`/`npm run verify` runs**: Prohibited for this CLI lane per task rules (`CLAUDE.md` lane rules).

## Verification Results (after final edits)

1. **Focused Jest specs (`libs/frontend/chat`)**:
   - Command: `node scripts/verify.mjs --exec --task b4 -- npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/templates/electron-shell.medium.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.compact.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.spaces-tab.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.activity-placement.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.review-dock.spec.ts libs/frontend/chat/src/lib/services/change-set/change-set-actions.service.spec.ts libs/frontend/chat/src/lib/components/templates/shell/navigation-drawer.component.spec.ts`
   - Result: PASS — 7 suites, 65 tests passed, 0 failed.
2. **Remaining `electron-shell*.spec.ts` suites (`libs/frontend/chat`)**:
   - Command: `node scripts/verify.mjs --exec --task b4 -- npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/templates/electron-shell.apps-tab.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.config-gate.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.machines-tab.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.command-center-tab.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.view-transition.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.remote-access-toast.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.setup-badge.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.notification-center.spec.ts`
   - Result: PASS — 8 suites, 77 tests passed, 0 failed (note: ran prior to final type-only tweak in `electron-shell.medium.spec.ts`, with no subsequent production or sibling spec edits).
3. **Focused Jest specs (`libs/frontend/core`)**:
   - Command: `node scripts/verify.mjs --exec --task b4 -- npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/layout/navigation-drawer.service.spec.ts libs/frontend/core/src/lib/layout/layout-breakpoint.service.spec.ts`
   - Result: PASS — 2 suites, 14 tests passed, 0 failed.
4. **TypeScript typecheck**:
   - `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`: PASS (exit code 0).
   - `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json`: PASS (exit code 0).
   - `ptah_get_diagnostics` on all 9 changed files: 0 errors in all 4 production files and 4 of 5 spec files (`electron-shell.medium.spec.ts`, `electron-shell.spaces-tab.spec.ts`, `change-set-actions.service.spec.ts`, `navigation-drawer.service.spec.ts`); 2 pre-existing `layoutStub` implicit-any errors on lines 30/39 of `navigation-drawer.component.spec.ts`.
5. **ESLint & Prettier**:
   - `npx eslint` on all 9 changed files: PASS — 0 errors (5 pre-existing warnings: `max-lines` in `electron-shell.component.ts` and `no-non-null-assertion` in `electron-shell.spaces-tab.spec.ts`).
   - `npx prettier --check` on all 9 changed files: PASS — "All matched files use Prettier code style!".
