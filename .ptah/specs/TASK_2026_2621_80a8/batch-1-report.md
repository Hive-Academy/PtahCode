# Batch 1 Report — TASK_2026_2621_80a8 (B3: Sessions and workspaces in the navigation drawer)

## Files changed

### Implementation (in B3 write set, plus allowed `core` edit for the refusal signal)
- `libs/frontend/core/src/lib/services/electron-layout.service.ts` (allowed `core` edit): added `workspaceSwitchError` readonly signal, `clearWorkspaceSwitchError()`, and error extraction on refused/failed `workspace:switch` RPCs while preserving `restoreHostFolder` so the current workspace stays active.
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.component.ts`: added `presentation` input (`'rail' | 'drawer'`), `CANVAS_DRAWER_RAIL_REGISTER` token, full-width/comfortable/no-collapse `drawer` rendering, and `44px` `compact` touch target styles and classes.
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.ts`: enforced `44px` minimum touch targets in `compact` (including `.rail-actions-trigger`, menu items, rename dialog buttons, and card permission/lane controls), positioned action menu `bottom-end` in `compact`, and kept row actions visible (no hover-only hiding).
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.ts`: hid the inline `<ptah-canvas-rail>` and inline empty-board `Sessions` tab below `expanded`, registered the `<ng-template #drawerRailTemplate>` CDK `TemplatePortal` with `NavigationDrawerService`, added `focusFromDrawer` to focus the tile and close the drawer (returning focus to the opener), guarded `toggleCollapse()` so `setRailCollapsed` is never called below `expanded`, and handled `close(id)` cleanly when the inline rail is unmounted.
- `libs/frontend/chat/src/lib/components/templates/shell/navigation-drawer.component.ts`: guarded active-session focus on drawer open against `[hidden]` ancestors, and added the dismissible `[data-testid="drawer-workspace-switch-error"]` alert (`role="alert"`) displaying `layout.workspaceSwitchError()`.
- `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts`: updated `compactTitle` and `compactSubtitle` to read the active session's title (`TabManagerService.activeTab`), workspace name, and provider display name (`tab.providerId ?? AuthStateService.activeProviderId()`), and added the dismissible `[data-testid="workspace-switch-error"]` alert banner (`role="alert"`).

### Specs
- `libs/frontend/core/src/lib/services/electron-layout.service.spec.ts`
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.component.spec.ts`
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.spec.ts`
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.spec.ts`
- `libs/frontend/chat/src/lib/components/templates/shell/navigation-drawer.component.spec.ts`
- `libs/frontend/chat/src/lib/components/templates/electron-shell.compact.spec.ts`

## Focused checks and exit codes

All checks ran after the final edit (with `core` `tsc --noEmit` and `electron-layout.service.spec.ts` unchanged since their last pass):

1. `node scripts/verify.mjs --exec --task b3-impl -- npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/electron-layout.service.spec.ts`
   - Exit code: `0` (1 suite, 175 passed)
2. `node scripts/verify.mjs --exec --task b3-impl -- npx jest --config libs/frontend/canvas/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.component.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.tree.spec.ts`
   - Exit code: `0` (4 suites, 294 passed)
3. `node scripts/verify.mjs --exec --task b3-impl -- npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/templates/shell/navigation-drawer.component.spec.ts libs/frontend/chat/src/lib/components/templates/shell/compact-top-bar.component.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.compact.spec.ts`
   - Exit code: `0` (3 suites, 21 passed)
4. `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json && npx tsc --noEmit --project libs/frontend/canvas/tsconfig.lib.json && npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`
   - Exit code: `0`
5. `npx eslint <12 changed files>`
   - Exit code: `0` (0 errors, 78 pre-existing warnings)

## Left out and why

- **Visual check / build / e2e**: Not run per `b3-brief.md` ("Do not run `npm run verify` or `nx`. Do not build or run e2e."). Visual verification in Electron / remote Chromium (390x844, 844x390, 1280x800 dark/light) and `typecheck-templates` belong to the coordinating session / visual-review step.
- **`libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-card.component.ts` and `libs/frontend/notification-center`**: Not edited because they are outside the B3 write set; compact `44px` target sizing for embedded card buttons is scoped through `canvas-rail-card.component.ts`.
- **New session popover on detached canvas**: `OrchestraCanvasComponent` owns the single New session popover (`newSessionRequested` output) and is outside the B3 write set, so `CanvasRailBoardComponent` preserves `newSessionRequested` emission without modifying `OrchestraCanvasComponent`.
