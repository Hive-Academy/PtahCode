# Design Spec - TASK_2026_2617_3e1b - Phone and narrow-width layout

Status: draft for user review (Gate 1.7). No product code exists for it yet.
Evidence: `audit.md` (consolidated findings), `visual-audit.md` (measured remote-client results).
Design system: the existing themes (`ptah-glass`, `ptah-glass-light` and the other DaisyUI
themes in `apps/ptah-extension-webview/tailwind.config.js`), the surface tokens
(`bg-surface-0/1/2`, `border-surface-border`), the spacing tokens (`--ptah-space-*`) and the
existing primitives in `libs/frontend/ui` (`ptahIconButton`, `ptahButton`, `ptah-native-drawer`,
`ptah-native-modal`, `ptah-native-popover`). No new visual language.

## 1. Goals and non-goals

Goals:

1. A phone at 360-430 px width shows one column with no horizontal scroll of the page.
2. Navigation (workspaces, sessions, surfaces) takes no permanent width on a phone.
3. The top bar fits at 360 px and keeps every action reachable.
4. Chat, composer, permission cards and question cards work with the on-screen keyboard open.
5. Every touch target on a phone is at least 44 x 44 px (WCAG 2.5.5 AAA size; Apple HIG 44 pt).
6. Desktop layout at and above 1024 px is unchanged, pixel for pixel, apart from bug fixes.
7. A phone session never changes the saved desktop layout.

Non-goals: the separate PWA (TASK_2026_858_f7b9 Phase 3), the VS Code host, new features,
gestures that conflict with the browser (no edge-swipe to open a drawer in the first version).

## 2. Breakpoint system

One set of named widths, defined once and used in CSS, Tailwind and (only for behavior) in
TypeScript.

| Name | Media condition | Typical devices | Layout |
| --- | --- | --- | --- |
| `compact` | `(max-width: 639.98px)`, or `(max-height: 499.98px) and (max-width: 1023.98px)` | phone portrait 360-430; phone landscape 844x390 (short height) | Phone shell (section 4) |
| `medium` | `(min-width: 640px) and (max-width: 1023.98px) and (min-height: 500px)` | tablet portrait 768, narrow Electron window 800-1023 | Desktop top bar with icon tabs, drawers instead of side panels (section 5) |
| `expanded` | `(min-width: 1024px)` | desktop, Electron default | Unchanged desktop layout |

Reasons:

- 640 and 1024 are the existing Tailwind `sm` and `lg` boundaries. The shell already hides tab
  labels below 1024 (`electron-shell.component.ts:215`). The Electron main window has
  `minWidth: 800` (`apps/ptah-electron/src/windows/main-window.ts:52`), so only the remote client
  reaches `compact`; a narrow Electron window reaches `medium`.
- Phone landscape is wide but short. The height clause puts it in `compact`, because the phone
  shell keeps vertical chrome small (one 48 px bar) and the desktop row does not.

Implementation rules:

- Source of truth: one TypeScript module in `libs/frontend/core` (for example
  `layout-breakpoints.ts`) exports the three query strings. `tailwind.config.js` reads the same
  values (a small shared JSON or CJS file that both can import) and adds them as named screens:
  `compact:`, `medium:`, `expanded:` (raw media queries). The default Tailwind screens stay, so
  no existing class changes meaning.
- Layout and visibility use CSS only (`compact:hidden`, `expanded:flex`, media queries in
  component styles). This keeps the first paint correct before Angular runs.
- Behavior that CSS cannot express (modal semantics of a drawer, `inert`, focus return, closing
  a drawer when the width grows) reads a `LayoutBreakpointService` that wraps `matchMedia` with
  the same query strings. It never measures `window.innerWidth` and never polls.
- Inner components react to their container, not to the viewport, because the same component can
  render in a drawer, a sheet or a split pane. Use container queries with named variants added
  through `addVariant` in `tailwind.config.js`, as the existing `row-split` variant does
  (`tailwind.config.js:165`): `cq-narrow` `@container (max-width: 479.98px)` and `cq-wide`
  `@container (min-width: 720px)`. No new npm dependency.

## 3. Navigation patterns for the phone (comparison)

Inputs: 8 surfaces (Chat, Voice, Tasks, Reviews, Apps, Bots, Machines, Analytics), plus the
global actions (Setup, Thoth/Marketplace, Settings, theme, notifications), plus two lists
(workspaces, sessions). The main phone task is to watch sessions, answer permission and question
cards and send messages (remote use). Session switching is the most frequent navigation.

| Criterion (390 x 844) | P1 Top app bar + one navigation drawer | P2 Bottom tab bar + top app bar | P3 Current tab strip, scrolled, + two drawers |
| --- | --- | --- | --- |
| Permanent chrome height | 48 px + top safe area | 48 px top + 56 px bottom + bottom safe area (34 px on iPhone) = about 138 px | 40-48 px |
| Chrome with keyboard open | 48 px | bottom bar must hide, else about 90 px less for the transcript | 40-48 px |
| Taps to switch session | 2 (menu, row) | 2 (Sessions tab, row) | 2 (strip tab, row), drawer on the other side |
| Taps to switch surface | 2 (menu, surface) | 1 for 4 surfaces, 2 for the rest (More) | 1, but most tabs are off screen and icon-only |
| Discoverability | medium (one menu button, labelled) | high | low (hidden tabs, unlabelled icons) |
| Conflict with composer | none | two bars stacked at the bottom of chat | none |
| One mental model for navigation | yes (one place) | split (tabs + lists) | no (strip + left drawer + right drawer) |
| Change to desktop code | small (new compact shell branch) | medium | smallest |
| Risk | low | medium (keyboard, safe areas, z-order with toasts) | low, but does not fix the complaint |

Recommendation: **P1, top app bar plus one navigation drawer.** It gives the transcript the most
height, it has one place for all navigation (which answers the complaint that the two vertical
sidebars take space), and it does not stack a second bar under the composer. P2 is the
alternative if the user wants one-tap surface switching more than transcript height. P3 is
rejected: it keeps the problems of the audit.

## 4. Phone shell (`compact`)

### 4.1 Wireframe (390 x 844, chat)

```
+--------------------------------------+  <- env(safe-area-inset-top)
| [=]  Fix login bug          [bell][:] |  48 px top app bar
|      ptah-code - Claude              |  (title + subtitle)
+--------------------------------------+
|                                      |
|  transcript (full width)             |
|                                      |
|  [permission card, full width]       |
|                                      |
+--------------------------------------+
| [composer, full width, auto-grow]    |
+--------------------------------------+  <- env(safe-area-inset-bottom)
```

### 4.2 Top app bar

- Height 48 px plus `env(safe-area-inset-top)`. One row. `bg-surface-1`, bottom border token.
- Left: menu button (44 x 44, `ptahIconButton`, label "Open navigation", `aria-expanded`,
  `aria-controls` the drawer). On a surface with a parent level (for example a review run
  detail, a machine detail, the no-folder configuration surfaces), the left button is Back.
- Center: title. On Chat: the active session title (truncated with an ellipsis, full title in the
  accessible name), subtitle "workspace - provider". On other surfaces: the surface name. A tap
  on the title on Chat opens the drawer with the session list in view.
- Right: the voice indicator when voice is active, then the notification bell (44 x 44, with its
  count), then the More menu (44 x 44, label "More actions"). The More menu holds: Setup (with
  its attention count), Thoth / Marketplace (the `ptah-global-config-actions` items), Settings,
  theme toggle, and "Git" when a workspace is open. Items are 48 px rows.
- The PtahCode logo and name do not show in `compact`.
- The tab strip does not show in `compact`. Surfaces move to the drawer (4.3).

### 4.3 Navigation drawer (workspaces + sessions + surfaces in one)

Closed by default on every load and every surface change in `compact`.

```
+-------------------------------+
| Navigation                [x] |  header, 48 px
| [v] ptah-code  * running      |  workspace switcher (one row)
|   (expands: workspace list,   |
|    Add folder if allowed)     |
| [ + New session ]             |
|-------------------------------|
| Sessions          [filter]    |
|  > Needs you (2)              |
|    card                       |  session list (scrolls)
|    card                       |
|  > Running (1) ...            |
|-------------------------------|
| [Chat][Voice][Tasks][Reviews] |  surfaces, 2 rows x 4,
| [Apps][Bots][Mach.][Analyt.]  |  icon + label, 56 px each
+-------------------------------+
```

- Opens from the left. Width `min(88vw, 360px)`. Full height inside the safe areas.
- Built on the existing `ptah-native-drawer` (CDK Dialog), which already gives a modal dialog
  (`role="dialog"`, `aria-modal`), focus trap, Escape to close, backdrop click to close and
  focus return to the opener. The rest of the app is `inert` while it is open.
- Focus on open: the active session row when the session list shows, else the workspace
  switcher. Focus on close: the menu button that opened it (also after a session is selected).
- Selecting a workspace, a session or a surface closes the drawer.
- The workspace switcher is one row (active workspace name, liveness dot). It expands in place
  to the workspace list (radio rows, 48 px). Remove workspace is in a row menu (`...`), not a
  hover-only button. Add folder shows only when the remote policy allows it
  (`VSCodeService.isAvailableRemotely('workspace:addFolder')`); no policy is changed.
- The session list is the same session list the canvas Rail shows today (groups, filters, cards,
  attention counts), in a full-width "drawer" mode: comfortable density, no collapse button, no
  56 px collapsed variant. Architect note: the Rail lives inside the canvas injector
  (`CanvasStore` is scoped to `OrchestraCanvasComponent`). The canvas registers its session list
  as a CDK `TemplatePortal` in a root navigation service, and the shell drawer renders it in a
  portal outlet, so no second store exists. Before the first visit to Chat (the canvas row is
  not built yet) the drawer shows "Open Chat to see sessions".
- Surfaces: 2 rows x 4 tiles (icon + label). The Machines tile keeps its approvals badge. With
  no folder open, only Bots and Machines show (design-spec D12 of TASK_2026_858_f7b9).
- Motion: 200 ms slide; none under `prefers-reduced-motion: reduce`.
- Android back / browser back: not bound in the first version (router risk). Escape and the
  close button cover keyboard users; the backdrop covers touch.

### 4.4 One panel at a time

On a phone nothing docks beside the chat.

- Git: opened from More > Git. It shows full screen over the chat, as a sheet with a top bar
  (Back, "Git", actions). The chat stays alive under it. The desktop `editorPanelVisible` flag is
  not used for this.
- Canvas inspector / details: already has a compact sheet below 400 px
  (`canvas-inspector-dock.component.ts:61`); it becomes full screen in `compact`.
- Canvas split panes: one pane only in `compact`; the split control hides.
- Dialogs and drawers from other surfaces become full screen in `compact` (the previous-sessions
  modal already does this below `sm`, `previous-sessions-modal.component.html:22`).

### 4.5 Viewport height, keyboard and safe areas

- Replace `h-screen` / `100vh` on the shell root (`app.html:12`, `app.css:3,10`,
  `electron-shell.component.ts:227`) with `100dvh` (fallback `100vh`). The composer then stays
  above the on-screen keyboard on iOS Safari and Android Chrome.
- Add `viewport-fit=cover` to the viewport meta (`index.html:7`) and pad the top bar, the
  composer area and the drawer with `env(safe-area-inset-*)`.
- Add `interactive-widget=resizes-content` to the viewport meta so Android Chrome resizes the
  layout viewport with the keyboard.
- Inputs use 16 px font size in `compact`, so iOS does not zoom on focus.

### 4.6 Touch and hover

- Minimum target 44 x 44 px in `compact` for every button, tab, row and icon button. The
  `ptahIconButton` and `ptahButton` directives get a compact-size rule, so components do not
  change one by one.
- No action is hover-only. Under `@media (hover: none)` hover-revealed actions show (or move to a
  row menu). Example: the workspace Remove button (`workspace-sidebar.component.ts:109`,
  `opacity-0` with `:hover` only).
- Tooltips are not the only label of a control on touch devices.

## 5. Tablet and narrow window (`medium`)

- Top bar: the desktop bar stays, with icon-only tabs (exists today below 1024 px). The logo
  name hides. The global action group drops its `min-w-[13rem]` floor; Setup and theme move into
  a More menu so that tabs plus actions fit at 640 px.
- A menu button at the left of the top bar opens the same navigation drawer as in `compact`
  (without the surfaces grid, because the tab strip shows). The `Workspaces` and `Sessions`
  vertical tabs (`ptah-sidebar-tab`) do not show in `medium`.
- The canvas Rail does not render inline in `medium`; the session list is in the drawer.
- Git dock: a right-side overlay drawer (`ptah-native-drawer`, side right, width
  `min(90vw, 560px)`), not a docked column. The `Git` vertical tab does not show; Git is a top-bar
  button.
- The chat column has no `min-width` floor in `compact` and `medium`.

## 6. Desktop (`expanded`)

No change. The vertical tabs, the resizable workspace sidebar, the inline Rail and the docked git
column stay as they are. Each batch proves this with a 1280 x 800 before/after screenshot pair in
dark and light, and the existing desktop e2e scenarios for the changed surface.

## 7. Saved state: desktop and phone are separate

Facts:

- The desktop layout (`workspaceSidebarVisible`, widths, `editorVisible`) is saved through
  `VSCodeService.setState(LAYOUT_STATE_KEY)` (`electron-layout.service.ts:1297-1308`). In Electron
  this goes to the host. In the remote browser client the bridge saves it in the browser's own
  `localStorage` (`apps/ptah-electron/src/assets/remote-access/bridge.js:209-232`), so a phone
  already has its own copy.
- The canvas board state (`railCollapsed` and others) is saved per workspace in `localStorage`
  (`canvas-layout-persistence.service.ts:233,385`): per device too.
- A narrow Electron window (`medium`) shares both with the desktop.

Rules:

1. Drawer open state in `compact` and `medium` is a signal in memory. It is never saved and
   starts closed.
2. In `compact` and `medium` no code path calls `toggleWorkspaceSidebar()`,
   `setEditorPanelVisible()`, `toggleEditorPanel()` or `setRailCollapsed()`. The compact UI uses
   its own signals (`navDrawerOpen`, `gitSheetOpen`).
3. When the width grows back to `expanded`, the drawers close and the saved desktop state shows
   again, unchanged.
4. A unit test proves rules 2 and 3 (layout service and canvas store spies).

## 8. Accessibility

- Drawers and sheets: modal dialog semantics, focus trap, Escape, backdrop, focus return (CDK
  Dialog through `ptah-native-drawer`).
- Top bar title is a heading-level label for the surface; the menu button carries
  `aria-expanded`.
- Focus ring tokens stay (2 px solid focus color, 2 px offset).
- Workspace rows become buttons (today a clickable `div` without a role,
  `workspace-sidebar.component.ts:78-84`).
- Text zoom to 200 % at 390 px must not create horizontal scroll of the page.

## 9. Open items for the architect (decide in the batch, no user input needed)

- Exact names and file for the breakpoint module and the shared Tailwind screen file.
- Portal versus a shared session-list component for the drawer (section 4.3 note).
- Whether the git sheet reuses the lazy dock component as is or needs a compact header input.
