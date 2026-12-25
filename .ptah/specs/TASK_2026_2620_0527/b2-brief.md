# B2 brief — phone shell: top app bar and navigation drawer frame

Task `TASK_2026_2620_0527`, child of `TASK_2026_2617_3e1b`. Branch `feat/mobile-b2-shell`
(stacked on B1, `feat/mobile-responsive-shell`). Work in the current worktree.

## Read first

- `.ptah/specs/TASK_2026_2617_3e1b/design-spec.md` sections 2, 4, 7 and 8.
- `.ptah/specs/TASK_2026_2617_3e1b/implementation-plan.md` section "B2".
- `.ptah/specs/TASK_2026_2617_3e1b/decisions.md` (rows 15-23).
- B1 base: `libs/frontend/core/src/lib/layout/` (`LayoutBreakpointService`) and the
  `compact:` / `medium:` / `expanded:` variants in
  `apps/ptah-extension-webview/tailwind.config.js`.

## Goal

At 390 px the two vertical tabs and the inline workspace sidebar are gone, the top bar fits, and
one menu button opens a navigation drawer. The layout at 1024 px and wider does not change.

## Write set

- `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts` (+ spec): a
  `compact` branch with the compact top bar; no tab strip, logo or vertical tabs in `compact`;
  the `min-w-[400px]` and `min-w-[300px]` floors apply only at `expanded` (the glass rule
  `min-width: 384px` too); relax `min-w-[13rem]`.
- New files under `libs/frontend/chat/src/lib/components/templates/shell/`:
  `compact-top-bar.component.ts`, `shell-more-menu.component.ts`,
  `navigation-drawer.component.ts` (on `ptah-native-drawer`, side left, width
  `min(88vw, 360px)`, safe-area padding), surfaces grid, and their specs.
- `libs/frontend/core`: `navigation-drawer.service.ts` (+ spec, export): in-memory open state,
  opener element for focus return, and a portal registration slot that B3 uses.
- `libs/frontend/chat/src/lib/components/molecules/global-config-actions.component.ts`: a menu
  presentation input for the More menu.
- `libs/frontend/chat/src/lib/components/organisms/workspace-sidebar.component.ts`: rows are
  buttons, Remove is in a row menu (not hover-only), a `compact` list mode for the drawer.
- `apps/ptah-electron-e2e/src/mobile-guard/remote-overflow.guard.ts`: keep the guard correct for
  the new navigation at 390 px (it must open the drawer to reach surfaces), and remove from
  `KNOWN_OVERFLOW` only the entries that this batch really fixes.

Not in B2: the session list in the drawer (B3), `medium` drawers and the git sheet (B4), chat and
permission cards (B5). The drawer shows "Open Chat to see sessions" where the session list goes.
In `compact`, "Git" in the More menu must still open the git view full screen with a Back button,
with the smallest change that works; it must not call `setEditorPanelVisible` or
`toggleEditorPanel`. If that needs more than a small change, leave "Git" out and say so.

## Rules

- State: drawer and sheet state is memory only. No `compact` or `medium` path calls
  `toggleWorkspaceSidebar`, `setEditorPanelVisible`, `toggleEditorPanel`, `setRailCollapsed`, or
  writes the saved layout. A spec proves it.
- One element never sets the same property with both `compact:`/`medium:`/`expanded:` and
  `sm:`/`md:`/`lg:`/`min-[…]`/`max-[…]` (the named variants lose). Replace the old one, or use
  `compact:!…`.
- Do not build the hidden branch twice: heavy retained content (chat, canvas) stays one instance
  when the width changes.
- `compact` targets are at least 44 x 44 px. No hover-only action. Icon buttons have labels.
- Remote policy does not change. Add folder shows only when
  `isAvailableRemotely('workspace:addFolder')`. A refused workspace switch shows the existing
  text "This workspace is unavailable remotely." and keeps the current workspace.
- Do not touch `libs/backend/remote-access` or workspace handlers.
- Signals, `OnPush`, standalone components. Follow the existing code style.
- Tests first where possible: write the failing spec, then the code.

## Checks (focused only)

Do not run `npm run verify` or `nx`. Do not build or run e2e. Use:

`node scripts/verify.mjs --exec --task b2-impl -- npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`

`npx tsc --noEmit --project <project>/tsconfig.lib.json` and `npx eslint <changed files>`.

## Forbidden

`git commit`, `git push`, any `gh pr` command, branch changes, edits outside the write set
(report them instead), and writing home directory paths or account names into any file (the
repository is public).

## Report

Write `.ptah/specs/TASK_2026_2620_0527/batch-1-report.md`: files changed, specs and their exit
codes, what was left out and why.
