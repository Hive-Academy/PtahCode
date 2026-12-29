# Implementation Plan - TASK_2026_2617_3e1b - Phone and narrow-width layout

Status: draft for user review (Gate 2 follows Gate 1.7). Blocked until PR 1974 is in `main`, the
v2.1.5 freeze ends and the parent session says to start.

Rules for every batch:

- One batch = one child task under this epic (`parent: TASK_2026_2617_3e1b`) = one worktree = one
  PR. The batch updates its row in the phase table of `context.md`.
- Desktop (`expanded`, at and above 1024 px) stays unchanged. Each batch attaches 1280 x 800
  before/after screenshots in dark and light.
- Visual check for each batch: the real remote client in Chromium, paired over loopback to an
  Electron test profile, at 390 x 844 in dark and light (project rule), plus the extra sizes named
  in the batch. Run only the batch's scenarios under
  `node scripts/verify.mjs --exec --task <name> -- <command>`. Never the full e2e suite.
- Checks: inner loop `npm run verify -- --related -p <projects>` and
  `npm run verify -- -t lint,typecheck -p <projects>`; after template changes
  `npm run verify -- -t typecheck-templates -p ptah-extension-webview`. PR CI is the full gate.
- Required Skills (all batches): `angular-developer`, `tailwind-css-patterns`; B1 also
  `playwright-cli`.

## Ordered batches (by user value)

| # | Batch | Depends on | Size |
| --- | --- | --- | --- |
| B1 | Breakpoints, layout-state split, viewport fixes, overflow guard scenario | - | M |
| B2 | Phone shell: top app bar, More menu, navigation drawer frame, no min-width floors | B1 | L |
| B3 | Sessions and workspaces in the navigation drawer | B2 | L |
| B4 | `medium`: drawers instead of vertical tabs, git dock as sheet / overlay | B2, B3 | M |
| B5 | Chat, composer, permission and question cards: keyboard, safe areas, targets | B2 | M |
| B6 | Canvas detail, inspector, split panes | B5 | M |
| B7 | Tasks, Reviews, Machines on phone | B2 | M |
| B8 | Apps, Bots, Analytics, Voice on phone | B2 | M |
| B9 | Settings, dialogs, menus, toasts, notification panel | B2 | M |

B5-B9 are independent of each other after B2 (B6 after B5). They can run one after another in any
order the user prefers; their write sets do not overlap except as named.

## B1 - Breakpoints, state split, viewport fixes, overflow guard

Goal: the base that every later batch uses. Small visible change (no page zoom on iOS, correct
height with the keyboard).

Write set:

- `libs/frontend/core/src/lib/layout/layout-breakpoints.ts` (new: query strings and names) and
  `layout-breakpoint.service.ts` (new: `matchMedia` signals `compact`, `medium`, `expanded`),
  exports in `libs/frontend/core/src/index.ts`.
- `apps/ptah-extension-webview/layout-breakpoints.cjs` (new, shared values) and
  `apps/ptah-extension-webview/tailwind.config.js` (screens `compact`, `medium`, `expanded`;
  variants `cq-narrow`, `cq-wide`).
- `apps/ptah-extension-webview/src/index.html` (viewport meta: `viewport-fit=cover`,
  `interactive-widget=resizes-content`).
- `apps/ptah-extension-webview/src/app/app.html`, `app.css`,
  `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts` root class:
  `100dvh` with `100vh` fallback.
- `apps/ptah-extension-webview/src/styles.css`: 16 px input font size in `compact`;
  `@media (hover: none)` rule for hover-revealed actions; 44 px compact rule for
  `ptahIconButton` / `ptahButton` (or in their directive styles in `libs/frontend/ui`).
- `apps/ptah-electron-e2e/src/mobile/` (new opt-in config `mobile.config.ts` and scenario
  `remote-overflow.mobile.ts`): launch Electron with a temp profile, enable remote access on
  loopback, pair a Chromium page (390 x 844, `isMobile`, `hasTouch`), visit each reachable
  surface and assert three things: `scrollWidth <= innerWidth`; no visible interactive element
  has its right edge past `innerWidth + 1`; the main area (`[data-test=configuration-surface-host]`
  or the active surface) lies inside the viewport. The audit proved that `scrollWidth` alone
  passes while the shell clips 82 px (`audit.md` section 5). Start from the audit capture script
  `.ptah/tmp/mobile-audit/capture.mjs` (`measure(page)`) and `lib.mjs` (local, git-ignored; copy
  the needed parts into the repository). Not part of the default e2e
  target. A `@known-overflow` list records surfaces that later batches fix; each batch removes
  its entries.

Tests:

- Unit: `layout-breakpoint.service.spec.ts` (fake `matchMedia`, all three states, change events,
  no `innerWidth` read).
- Unit: Tailwind screen values equal the TypeScript query strings (spec reads both files).
- Scenario: the overflow guard runs and reports the current known list.

Visual check: 390 x 844 shell and chat, dark and light; keyboard simulation (height 470) shows the
composer above the keyboard.

## B2 - Phone shell: top app bar and navigation drawer frame

Goal: fixes the main complaint. At 390 px the vertical tabs and the workspace sidebar are gone,
the top bar fits, and one menu opens navigation.

Write set:

- `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts` (compact top bar
  branch, hide tab strip, logo and vertical tabs in `compact`; drop `min-w-[400px]` and
  `min-w-[300px]` below `expanded`; relax `min-w-[13rem]`).
- New `libs/frontend/chat/src/lib/components/templates/shell/` components:
  `compact-top-bar.component.ts`, `shell-more-menu.component.ts`,
  `navigation-drawer.component.ts` (uses `ptah-native-drawer`), surfaces grid.
- `libs/frontend/core`: `navigation-drawer.service.ts` (open state signal, opener element for
  focus return, portal registration slot used by B3).
- `libs/frontend/chat/src/lib/components/molecules/global-config-actions.component.ts`: a menu
  presentation input for the More menu.
- `libs/frontend/chat/src/lib/components/organisms/workspace-sidebar.component.ts`: rows as
  buttons, Remove in a row menu, `compact` list mode for the drawer.

Tests: shell spec (compact branch renders top bar and no vertical tabs; expanded branch
unchanged); drawer spec (open, Escape, backdrop, focus return, closes on select); state-split spec
(compact toggles never call `toggleWorkspaceSidebar` or `persistLayout`; growing to `expanded`
restores the saved layout). Overflow guard: shell entries leave the known list.

Visual check: 390 x 844, 360 x 740, 844 x 390, dark and light: shell, top bar, More menu open,
drawer open (workspaces expanded). 1280 desktop before/after.

## B3 - Sessions and workspaces in the navigation drawer

Write set:

- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.ts` and
  `canvas-rail.component.ts`: a `drawer` presentation (full width, comfortable, no collapse);
  register the session list portal with the navigation drawer service; do not render the inline
  Rail below `expanded`.
- `canvas-rail-card.component.ts`: 44 px targets in `compact`, row actions not hover-only.
- `navigation-drawer.component.ts`: portal outlet, "Open Chat to see sessions" fallback.
- Top bar title from the active session (session title, workspace, provider).

Tests: rail board spec (drawer mode, no `setRailCollapsed` call in compact), drawer spec (portal
renders, select closes and focuses opener), canvas store spec unchanged.

Visual check: 390 x 844 dark and light: drawer with many sessions, attention groups, long titles;
844 x 390. 1280 before/after of the Rail.

## B4 - `medium` (tablet, narrow Electron window)

Write set: `electron-shell.component.ts` (`medium` branch: menu button, no vertical tabs, Git
button), git dock as `ptah-native-drawer` side right in `medium` and as full-screen sheet in
`compact`; `libs/frontend/core/src/lib/services/electron-layout.service.ts` only if a separate
`gitSheetOpen` signal belongs there (no change to saved keys).

Tests: shell spec for `medium`; git sheet open/close and focus return; state split (no
`setEditorPanelVisible` in `medium`/`compact`).

Visual check: 768 x 1024 and an 800 x 700 Electron window, dark and light; git sheet at 390 x 844.

## B5 - Chat, composer, permission and question cards

Remote approval is the main phone task, so the cards come with the chat batch (`audit.md` A6,
A7, A12).

Write set (confirm file list from `audit.md` rows of the chat surface):
`libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.ts`
(command wraps and scrolls, never `truncate` at :144; buttons wrap, 44 px in `compact`), the
question card components, the composer
(`libs/frontend/chat/src/lib/components/molecules/chat-input/chat-input.component.ts:372`, 16 px
in `compact`) and chat input molecules in `libs/frontend/chat-ui/src/lib/molecules/chat-input/`,
the canvas lane view and
transcript (`libs/frontend/canvas/src/lib/canvas-detail/`), message bubble widths
(`message-bubble.component.html:85,113` `w-[600px]` caps), dock overflow
(`canvas-detail/dock-overflow.ts` compact threshold).

Tests: composer spec (auto-grow limit in compact, 16 px font), dock overflow unit tests for 360 px.
Overflow guard: chat entries leave the known list.

Visual check: 390 x 844 and 360 x 740, dark and light, keyboard open (height 470): long
transcript, code block, tool calls, attachments, autopilot popover.

## B6 - Canvas detail, inspector, split panes

Write set: `canvas-inspector-dock.component.ts` (full-screen sheet in `compact`; today compact
only below 400 px of board width, :61), `canvas-rail-board.component.ts` split (`min-w-[360px]`
only in `expanded`; single pane in `compact`).

Tests: inspector sheet spec, split spec for `compact`.

Visual check: 390 x 844 dark and light: inspector open, split request on a phone.

## B7 - Tasks, Reviews, Machines

Write set: `libs/frontend/tasks-ui` (board columns become a single column or horizontal snap
list in `compact`; filter bar `w-[330px]` cap), `libs/frontend/review-runs-ui` (list/detail as
two levels with Back in `compact`), `libs/frontend/machines-ui` (list stacks above pane exists at
760 px; make it list/detail with Back in `compact`; readiness panel width).

Tests: component specs for compact list/detail switching. Overflow guard entries removed.

Visual check: 390 x 844 dark and light, plus 768 x 1024 dark.

## B8 - Apps, Bots, Analytics, Voice

Write set: apps page splitter (`appsSplitWidth` not used in `compact`; one pane with Back),
`libs/frontend/bots-ui`, the analytics / usage dashboard grid, the command-center (Voice) view.

Tests and visual check as B7.

## B9 - Settings, dialogs, menus, toasts

Write set: `libs/frontend/chat/src/lib/settings/` shell (navigation list and detail as two levels
in `compact`), `libs/frontend/ui/src/lib/native/modal` and `drawer` (full screen in `compact`),
popovers and menus (bottom sheet or full-width menu in `compact`),
`notification-center.component.ts` (`w-[360px]` panel full width), snackbar and settings toast
offsets (`settings-toast.component.ts:56,64` subtract desktop widths that do not exist on a
phone). Surfaces that the remote policy blocks stay blocked; the batch only fixes layout.

Tests: modal / drawer compact specs; toast position spec.

Visual check: 390 x 844 dark and light: Settings list and one detail page, a confirm dialog, a
menu, a toast, the notification panel.

## Risks

- Large shell file (`electron-shell.component.ts`, 963 lines) with glass-mode rules tied to
  pixel widths (lines 173-185). B2 adds the compact branch in new components to keep the file from
  growing.
- PR 1974 touches more than 800 files. Re-check every write set against `main` after it merges.
- The canvas row is retained and detached on other surfaces (`*ptahRetainWhile`); the session
  list portal must keep working while the canvas view is detached (B3 test).
- e2e captures need a build; each visual check runs under the verify lock, one at a time.
