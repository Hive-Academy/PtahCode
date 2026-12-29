# B3 brief: sessions and workspaces in the navigation drawer

Task `TASK_2026_2621_80a8`, child of `TASK_2026_2617_3e1b`. Branch `feat/mobile-b3-drawer-sessions`
(stacked on B2, PR #2032). Work in the current worktree.

## Read first

- `.ptah/specs/TASK_2026_2617_3e1b/implementation-plan.md` section "B3".
- `.ptah/specs/TASK_2026_2617_3e1b/design-spec.md` sections 4, 5 and 7.
- `.ptah/specs/TASK_2026_2617_3e1b/decisions.md` rows 8, 12, 16, 20, 22, 23.
- `libs/frontend/core/src/lib/layout/navigation-drawer.service.ts` (portal slot) and
  `libs/frontend/chat/src/lib/components/templates/shell/navigation-drawer.component.ts`.

## Write set

- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.ts` and
  `canvas-rail.component.ts`: a `drawer` presentation (full width, comfortable, no collapse);
  register the session list portal with `NavigationDrawerService`; do not render the inline Rail
  below `expanded`. `canvas-rail-card.component.ts`: 44 px targets in `compact`, row actions not
  hover-only. The canvas session list stays one instance with one `CanvasStore`.
- `navigation-drawer.component.ts`: portal outlet; keep the "Open Chat to see sessions" fallback.
  Selecting a session closes the drawer and returns focus to the opener.
- Phone top bar title from the active session (session title, workspace, provider).
- Refused remote workspace switch: today `ElectronLayoutService` logs the `workspace:switch`
  error and keeps no signal, and the drawer closes on row click. Show the existing text
  "This workspace is unavailable remotely.", keep the current workspace, keep the user informed.
- Specs for all of the above. Rail board spec: drawer mode, no `setRailCollapsed` call in compact.

## Rules

- Layout at 1024 px and wider does not change.
- Drawer and sheet state is memory only. No `compact` or `medium` path calls
  `toggleWorkspaceSidebar`, `setEditorPanelVisible`, `toggleEditorPanel`, `setRailCollapsed`, or
  writes the saved layout.
- One element never sets the same property with both `compact:`/`medium:`/`expanded:` and
  `sm:`/`md:`/`lg:`/`min-[...]`/`max-[...]`.
- `compact` targets are at least 44 x 44 px. No hover-only action. Icon buttons have labels.
- Do not touch `libs/backend/remote-access` or workspace handlers. Remote policy does not change.
- Signals, `OnPush`, standalone components. Follow the existing code style.
- Electron is the priority host.

## Checks (focused only)

Do not run `npm run verify` or `nx`. Do not build or run e2e. Use:

`node scripts/verify.mjs --exec --task b3-impl -- npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`

`npx tsc --noEmit --project <project>/tsconfig.lib.json` and `npx eslint <changed files>`.

## Forbidden

`git commit`, `git push`, any `gh pr` command, branch changes, edits outside the write set
(report them instead; a small needed edit in `core` for the refusal signal is allowed and must
be listed), and writing home directory paths or account names into any file (the repository is
public).

## Report

Write `.ptah/specs/TASK_2026_2621_80a8/batch-1-report.md`: files changed, specs and their exit
codes, what was left out and why.
