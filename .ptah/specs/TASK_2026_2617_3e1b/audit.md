# Audit - TASK_2026_2617_3e1b - Phone and narrow widths (baseline at 7db3ce0c1a)

Sources: `visual-audit.md` (measured in the real remote client: Electron test profile, Remote
access on loopback, Chromium paired at `http://127.0.0.1:47821/pair` with `isMobile`, `hasTouch`,
DPR 3) and a static code review. Screenshots are local only, in `audit/` (git-ignored). Raw
measurements: `.ptah/tmp/mobile-audit/results*.json` (local).

Severity: Blocker = a task cannot be done; High = a task is hard or unsafe; Medium = a visible
defect with a workaround; Low = polish.

## 1. Main findings

1. At 390 and 360 px the top-bar tab strip is **0 px wide**. No main surface (Chat, Voice, Tasks,
   Reviews, Apps, Bots, Machines, Analytics) can be opened from the phone.
2. The main area has a 400 px minimum and starts at x = 48 (after the Workspaces vertical tab).
   On every surface 82 px (390) or 112 px (360) of content is cut off on the right. The page does
   not scroll; the shell clips. A `scrollWidth` check alone does not find this.
3. The vertical strips take permanent width: Workspaces tab 32 px + Sessions rail (56 px
   collapsed) + the Git tab (off screen). With a session open, the transcript and composer get
   about 230 px of 390.
4. The open Workspaces sidebar is in the layout flow. It pushes the main area to x = 276 and
   leaves 114 px (390) or 84 px (360) visible.
5. The git dock opens fully off screen (its tab is at x = 440 on a 390 px screen).
6. The permission card cuts the command to one line ("git push..."). On a phone the user
   approves a command they cannot read.
7. Almost no control reaches 44 x 44 px. Top-bar icons are 32 x 32, the bell is 24 x 24, rail and
   message actions are 16-20 px (below the 24 px WCAG 2.2 AA minimum).
8. The shell uses `100vh` (`h-screen`), has no safe-area insets and no `viewport-fit=cover`. The
   composer textarea is 13 px, so iOS zooms on focus.
9. Tablet 768 and phone landscape 844 x 390 work better (main area 672-748 px) but keep the
   vertical strips, the in-flow Workspaces sidebar (444-520 px left) and a git dock that pushes
   chat to 384-440 px.
10. Desktop 1280 x 800 is usable; it is the baseline that must not change.

## 2. Findings table

`shell` = `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts`.
Overflow = how far the furthest element reaches past the viewport (px). Small = controls under
44 px (under 24 px) / all controls. Unreach. = controls whose center is off screen, clipped or
covered.

| # | Sev | Surface | Viewports | Problem | Measured (390x844) | Source (file:line) | Screenshot |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A1 | Blocker | Top bar | 390, 360 | Tab strip squeezed to 0 px; no surface reachable | tablist width 0 | shell:264 (`min-w-0 overflow-x-auto`), shell:401 (`min-w-[13rem] shrink-0`), shell:238-250 (logo + name) | canvas-empty-390x844-dark |
| A2 | Blocker | Shell, all surfaces | 390, 360 | Main area min width 400 px from x = 48; right side clipped | overflow 82 (112 at 360); visible 342 px | shell:541 (`min-w-[400px]`), glass rule shell:181-185 (384 px) | tasks-390x844-dark |
| A3 | Blocker | Git dock | 390, 360, 768, 844 | Dock and its tab off screen at phone width; pushes chat on tablet | tab at x = 440; dock 300 px off screen | shell:550-596 (`min-w-[300px]` at 558), shell:632-638 | git-dock-390x844-dark |
| A4 | Blocker | Workspaces sidebar | 390, 360 | Opens in flow, main area pushed to x = 276 | visible 114 px (84 at 360) | shell:518-524 (`shrink-0`), `workspace-sidebar.component.ts:54-57` | workspaces-open-390x844-light |
| A5 | High | Chat | 390, 360 | Transcript and composer about 230 px wide: two vertical tabs, Rail, inspector strip docked | host 342 px, transcript about 230 | `sidebar-tab.component.ts:59-64` (`w-8`), `canvas-rail.component.ts:298-301`, `canvas-rail-board.component.ts:83` (auto-collapse only to 56 px), `canvas-inspector-dock.component.ts:154-161` | chat-session-390x844-dark |
| A6 | High | Permission card | all phone | Command cut to one line, 10 px mono | 45 small (2 under 24) | `libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.ts:144` (`truncate`) | permission-card-390x844-dark |
| A7 | High | Question card | 390, 360 | Clipped by A2; 5 options under 24 px | 46 small (5) | question card in chat-ui, clipped by shell:541 | question-card-390x844-dark |
| A8 | High | Session inspector | 390, 360 | Opens at full host width, clipped on the right | 25 small (5) | `canvas-inspector-dock.component.ts:61` (compact below 400 px of the board only), :183 | session-inspector-390x844-dark |
| A9 | High | Tasks, Reviews, Apps, Bots, Machines, Analytics, Voice, Setup, Marketplace, Thoth | 390, 360 | No reflow; primary actions and text cut | overflow 82-243; cut text up to 15 (Analytics) | shell:541 plus fixed page layouts (for example `tasks-ui/.../task-filter-bar.component.ts:287`, `machines-ui/.../readiness-panel.component.ts:58`) | machines-390x844-dark, apps-390x844-dark, analytics-390x844-dark |
| A10 | High | Settings | 390, 360, 768 | Content reaches 517 px past the edge; 7 controls under 24 px | overflow 517 | settings shell in `libs/frontend/chat/src/lib/settings/` | settings-390x844-dark |
| A11 | High | Touch targets, all | all phone | Top bar 32 x 32, bell 24 x 24, row actions 16-24 px | 19-91 small per surface | shell top bar (`ptahIconButton` default), `notification-center.component.ts`, `canvas-rail-card.component.ts` | dialog-previous-sessions-390x844-dark |
| A12 | Medium | Composer | all phone | 13 px textarea: iOS zoom on focus | - | `libs/frontend/chat/src/lib/components/molecules/chat-input/chat-input.component.ts:372` (`text-[13px]`) | chat-keyboard-390x470-dark |
| A13 | Medium | Shell height | all phone | `100vh`, no safe areas, no `viewport-fit=cover`, no `interactive-widget` | 0 safe-area rules | `apps/ptah-extension-webview/src/index.html:7`, `app.html:12`, `app.css:3,10`, shell:227 | chat-keyboard-390x470-dark |
| A14 | Medium | Notifications | 390 | Permission raised on another surface shows only a small bell badge; bell partly cut at the right edge | 26 small | `notification-center.component.ts:35` (`w-[360px]` panel) | toast-permission-390x844-dark, notification-panel-390x844-dark |
| A15 | Medium | Menus (theme, model) | 390 | Menus open over a clipped host; 17 theme items under 24 px | 61 small (17) | theme toggle, model selector popovers | menu-theme-390x844-dark, menu-model-390x844-dark |
| A16 | Medium | Workspaces sidebar | all | Row is a clickable `div` (no role, no keyboard); Remove is hover-only (`opacity-0`, revealed by `:hover`) and 20 x 20 | 3 under 24 | `workspace-sidebar.component.ts:45-47,78-84,102-113` | workspaces-open-390x844-dark |
| A17 | Medium | Tablet / landscape | 768, 844 | Vertical strips stay; open Workspaces leaves 444-520 px; git dock leaves 384-440 px | - | shell:518-638 | workspaces-open-768x1024-dark, git-dock-768x1024-dark |
| A18 | Low | Transcript, git dock | all | Hover-revealed chevrons and row actions with no touch equivalent | hover-only 2-5 | tool rows, git-ui change rows | chat-session-390x844-dark |
| A19 | Low | Toasts, names | 390 | Snackbar and notice titles cut ("Session una..."); workspace name cut | 5 cut | `notification-snackbar.component.ts:22`, `settings-toast.component.ts:56,64` (offsets subtract desktop widths) | toast-on-setup-390x844-dark |
| A20 | Low | Dialog | 390 | Previous-sessions modal is full screen (good) but its row actions are 24 px | 37 small | `previous-sessions-modal.component.html:22` | dialog-previous-sessions-390x844-dark |

## 3. Remote policy observations (not worked around)

- Settings opens in the remote client. Which actions the host refuses there was not exercised.
- Marketplace "Apps & MCP servers" shows "This action works only on the desktop."
- Remote access management is inert in a remote client by design
  (`libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access.store.ts:87-95`).
- Add folder from a phone depends on `workspace:addFolder` being allowed remotely
  (`electron-layout.service.ts:766-767`).

## 4. Limits of this audit

- Keyboard was simulated by a smaller viewport (390 x 470, 360 x 420). Real iOS and Android
  behavior and notch safe areas were not tested on devices.
- Permission and question cards were injected as client messages; no model ran.
- Contrast, focus order and interaction states were not measured.
- Only the 390 dark images and one light image were inspected by eye; the rest were measured.

## 5. Consequence for the automated check

The roots use `overflow: hidden`, so `document.scrollingElement.scrollWidth` stays equal to the
viewport while content is clipped. The guard in B1 must also assert that no visible interactive
element has its right edge past `innerWidth` and that the main area is inside the viewport. The
capture base is `.ptah/tmp/mobile-audit/capture.mjs` (`measure(page)`) with `lib.mjs`.
