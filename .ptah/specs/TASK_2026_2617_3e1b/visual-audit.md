# Visual audit: phone and narrow widths through the remote client (TASK_2026_2617_3e1b)

HEAD 7db3ce0c1a. Current state only; no product code changed.

## Summary

| Metric | Value |
|---|---|
| Overall score (phone) | 2/10 (desktop 1280x800 is usable; the gap to 3-4 is that primary navigation is absent on phone) |
| Assessment | REJECTED |
| Visual breaking | 7 |
| Serious | 6 |
| Moderate / minor | 2 |
| Viewports | 390x844, 360x740, 844x390, 768x1024, 1280x800, plus 390x470 and 360x420 (keyboard) |

The sizes are an audit sample, not a support contract. Dark = `ptah-glass`, light = `ptah-glass-light`.

## Method

- Build (once, under the verify lock): `node scripts/verify.mjs --exec --task mobile-audit -- bash -c 'npx nx run ptah-electron:build-dev && npx nx run ptah-electron:copy-renderer-dev'`
- Capture: `AUDIT_HEADLESS=0 bash .ptah/tmp/mobile-audit/run.sh <script>.mjs <log>` for `capture.mjs`, then `capture2.mjs`, then `capture3.mjs`; `python3 -I .ptah/tmp/mobile-audit/report.py` writes this file. `--ozone-platform=headless` made Electron exit at launch, so a real window was used.
- **Reusable base for an automated overflow check:** `.ptah/tmp/mobile-audit/capture.mjs` (`measure(page)`) with `lib.mjs` (seed, launch, pair).
- Isolation: temp HOME, XDG dirs, user-data-dir and `PTAH_DB_PATH`; `NODE_ENV=development` so the dev ports are used (47821); `run.sh` uses `bwrap` to hide the Tailscale CLI and socket and the real `~/.ptah*`. `tailscale serve status` matched its pre-run value.
- Pairing (real): `remoteAccess:enable`, then `remoteAccess:createPairingCode {scope:'loopback'}` from the Electron window; Playwright Chromium (`isMobile`, `hasTouch`, DPR 3) opened `http://127.0.0.1:47821/pair` and submitted the code. State was `local-only`. Screenshots are saved at CSS scale.
- Seed: git scratch repo (long paths, long branch, staged and unstaged changes) and 5 JSONL sessions (long title, table, code block, long URL, Bash tool call).
- Themes were switched by setting `data-theme`, `data-theme-mode`, `data-glass-mode`, not through the toggle.
- Permission and question cards were injected as `message` events in the client page (no model ran). Their answer round trip was not tested.

### Limits
- I looked at contact sheets of the 390 dark shots and one light shot. Other images were captured and measured but not inspected by eye.
- Not done: contrast ratios, keyboard focus order, hover/active/disabled/loading states, performance, real iOS or Android browsers, safe areas on a notched device.
- The keyboard test only shrinks the viewport. On iOS the keyboard does not shrink `100vh`, so this does not prove real-device behaviour.
- "Unreachable" is a heuristic (centre point off screen, clipped or covered); with a menu or dialog open it counts the covered background too.
- The sessions "sidebar" in this build is the canvas Sessions rail; see that section.
- No toast/snackbar other than the boot "Embedding model" notice was produced.

## Static checks
- Viewport meta: `width=device-width, initial-scale=1` (`apps/ptah-extension-webview/src/index.html:7`). No `viewport-fit=cover`, no `interactive-widget`.
- Safe areas: 0 `safe-area-inset` rules in loaded stylesheets.
- `h-screen` (100vh): `main` in `apps/ptah-extension-webview/src/app/app.html` and `.electron-shell-root` in `electron-shell.component.ts`; also `height: 100vh` in `app/app.css:3,10`. 15 `dvh` values exist, in modals and popovers.
- Touch: 0 `pointer: coarse` rules; 5 `(hover: ...)` media queries.
- Only shell breakpoint: `@media (max-width: 1023px)` at `electron-shell.component.ts:215`, which hides tab labels and nothing else.

## Remote policy observations
- Settings opens in the remote client, including the Providers and Advanced sections. Which actions the host refuses was not exercised.
- Marketplace "Apps & MCP servers" answers "This action works only on the desktop."
- Remote access management is inert in remote clients by design (`remote-access.store.ts`). No policy was worked around.

## Top 15 problems

Paths: `shell` = `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts`.

| # | Severity | Problem (element) | Source | Screenshot |
|---|---|---|---|---|
| 1 | Blocker | Nav tablist is 0px wide at 390 and 360: Chat, Voice, Tasks, Reviews, Apps, Bots, Machines, Analytics cannot be tapped | shell:264 (`min-w-0 overflow-x-auto`) squeezed by shell:401 (`min-w-[13rem] shrink-0`) and the logo | canvas-empty-390x844-dark |
| 2 | Blocker | Main host has a 384-400px minimum from x=48: 82px (390) and 112px (360) clipped on every surface | shell:541 (`min-w-[400px]`) | tasks-390x844-dark |
| 3 | Blocker | Git toggle tab sits at x=440, off screen; the opened dock (300px at x=440) is completely invisible | shell:558 (`min-w-[300px]`), `ptah-sidebar-tab` | git-dock-390x844-dark |
| 4 | Blocker | Open Workspaces sidebar is in flow: host moves to x=276, leaving 114px visible (84px at 360) | shell body row; `ptah-workspace-sidebar` | workspaces-open-390x844-dark |
| 5 | High | Permission card truncates the command ("git push...") on a phone, so approval is blind | `libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.ts` | permission-card-390x844-dark |
| 6 | High | Transcript and composer get about 230px of 390: two vertical tabs, session rail and clipped inspector strip stay docked | `sidebar-tab.component.ts`, `canvas-rail.component.ts`, `canvas-inspector-dock.component.ts` | chat-session-390x844-dark |
| 7 | High | Settings, Analytics, Machines, Apps, Reviews, Marketplace, Setup, Thoth, Voice do not reflow: primary actions and text are cut | shell:541 plus fixed layouts in each page | machines-390x844-dark, apps-390x844-dark |
| 8 | High | Session inspector opens at full host width and is clipped on the right | `canvas-inspector-dock.component.ts`, `ptah-session-inspector` | session-inspector-390x844-dark |
| 9 | High | Almost every control is under 44px; top bar 32x32 icons, bell 24x24, session row actions 24x24 | shell top bar, `ptah-notification-center`, previous-sessions modal | dialog-previous-sessions-390x844-dark |
| 10 | High | Controls under the 24px AA minimum: Dense cards 16px wide, copy/report buttons 20x20, workspace remove 20x20 (see `<24` column) | `ptah-canvas-rail`, message actions | chat-session-390x844-dark |
| 11 | Medium | Composer textarea is 13px: iOS zooms on focus | `libs/frontend/chat/src/lib/components/molecules/chat-input/chat-input.component.ts` | chat-keyboard-390x470-dark |
| 12 | Medium | Shell uses `h-screen`/100vh, no safe-area insets, no `viewport-fit=cover`: composer can sit under the browser bar or keyboard (static finding, not device-verified) | `app.html`, shell template, `index.html:7` | chat-keyboard-390x470-dark |
| 13 | Medium | Permission raised while on another view shows only a small bell badge | `ptah-notification-center` | toast-permission-390x844-dark |
| 14 | Low | Hover-revealed content in transcript and git dock has no touch equivalent (see hover-only lists) | tool row chevrons, git-ui change rows | chat-session-390x844-dark |
| 15 | Low | Snackbar and notice titles truncate ("Session una..."), workspace name truncates | `ptah-notification-snackbar`, `ptah-workspace-sidebar` | toast-on-setup-390x844-dark |

Fix direction: below about 768px, move navigation to a bottom bar or menu, drop the host and dock minimum widths, make both sidebars and the dock overlay drawers, and give the permission card a wrapped, scrollable command.

## Prototype fidelity
- Approved prototype: None. Fidelity: NOT APPLICABLE. No before/after comparison: this is a baseline audit.

## Verdict
REJECT for phone use. Confidence HIGH for layout findings (measured in the real remote client), LOW for keyboard and safe-area behaviour. Key concern: on a phone the user cannot reach any navigation tab.

## Measurements per surface

"Overflow" is how far the furthest element reaches past the viewport. The document scroll value is 0 almost everywhere because the roots use `overflow-hidden`: content is clipped, not scrollable, so a `scrollWidth` check alone misses every defect here. Raw data: `.ptah/tmp/mobile-audit/results*.json`.

### pairing

Host pairing page, not the Angular renderer. No layout defect measured.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | light | 0 (0) | - | 0 (0) / 3 | 0 | 0 | 0 | - |

Detail at 390x844 light: sidebars/tabs: ws -, vertical tabs -, git dock -, nav tablist - (x+w).

### toast-on-setup

First screen after pairing (Setup redirect, fresh HOME not signed in). Real snackbar "Embedding model is unavailable"; its title truncates.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark | 82 (0) | 48+384 (342) | 34 (1) / 34 | 0 | 5 | 10 | toast-on-setup-390x844-dark.png |
| 390x844 | light | 82 (0) | 48+384 (342) | 35 (1) / 35 | 0 | 6 | 12 | toast-on-setup-390x844-light.png |
| 360x740 | dark+light | 112 (0) | 48+384 (312) | 35 (1) / 35 | 0 | 7 | 15 | toast-on-setup-360x740-{dark,light}.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `lucide-angular.size-3.shrink-0 r=396`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Cut text: `"Get ready" 1/56`; `"acme-storefront-web-application" 90/192`; `"Project" 1/41`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### canvas-empty

Chat tab, no session open. Navigation tabs have zero width on phone.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark+light | 82 (0) | 48+384 (342) | 19 (0) / 20 | 0 | 0 | 8 | canvas-empty-390x844-{dark,light}.png |
| 360x740 | dark+light | 112 (0) | 48+384 (312) | 19 (0) / 20 | 0 | 1 | 9 | canvas-empty-360x740-{dark,light}.png |
| 844x390 | dark+light | 0 (0) | 48+748 (748) | 19 (0) / 20 | 0 | 0 | 0 | canvas-empty-844x390-{dark,light}.png |
| 768x1024 | dark+light | 0 (0) | 48+672 (672) | 19 (0) / 20 | 0 | 0 | 0 | canvas-empty-768x1024-{dark,light}.png |
| 1280x800 | dark+light | 0 (0) | 48+1184 (1184) | 19 (0) / 20 | 0 | 0 | 0 | canvas-empty-1280x800-{dark,light}.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,400+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `ptah-sidebar-tab r=472`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### dialog-previous-sessions

Full-screen dialog below 640px; fits. Row actions 24x24.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark+light | 82 (0) | 48+384 (342) | 37 (0) / 42 | 0 | 0 | 14 | dialog-previous-sessions-390x844-{dark,light}.png |
| 360x740 | dark+light | 112 (0) | 48+384 (312) | 37 (0) / 42 | 0 | 3 | 14 | dialog-previous-sessions-360x740-{dark,light}.png |
| 844x390 | dark+light | 0 (0) | 48+748 (748) | 37 (0) / 42 | 0 | 0 | 20 | dialog-previous-sessions-844x390-{dark,light}.png |
| 768x1024 | dark+light | 0 (0) | 48+672 (672) | 37 (0) / 42 | 0 | 0 | 16 | dialog-previous-sessions-768x1024-{dark,light}.png |
| 1280x800 | dark+light | 0 (0) | 48+1184 (1184) | 37 (0) / 42 | 0 | 0 | 16 | dialog-previous-sessions-1280x800-{dark,light}.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `ptah-sidebar-tab r=472`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### chat-session

Loaded seeded session. Two side tabs, the session rail and the off-screen inspector strip leave about 230px for the transcript and composer.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark+light | 816 (0) | 48+384 (342) | 41 (2) / 44 | 2 | 1 | 13 | chat-session-390x844-{dark,light}.png |
| 360x740 | dark+light | 846 (0) | 48+384 (312) | 41 (2) / 44 | 2 | 2 | 14 | chat-session-360x740-{dark,light}.png |
| 844x390 | dark+light | 658 (0) | 48+748 (748) | 45 (3) / 47 | 2 | 1 | 0 | chat-session-844x390-{dark,light}.png |
| 768x1024 | dark+light | 438 (0) | 48+672 (672) | 42 (2) / 44 | 2 | 0 | 2 | chat-session-768x1024-{dark,light}.png |
| 1280x800 | dark+light | 238 (0) | 48+1184 (1184) | 46 (3) / 47 | 2 | 1 | 1 | chat-session-1280x800-{dark,light}.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `code.language-ts r=1206 (in scroller)`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Hover-only: `div.ml-auto.flex.h-4.gap-1`; `lucide-angular[tool-chevron].w-3.h-3.flex-shrink-0.text-base-content-muted`
- Cut text: `"Default (recommended)" 71/135`
- Squeezed text: `"payment-method-selector.component.ts" 72px wide`; `"Added aria labels and keyboard support" 69px wide`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### chat-keyboard

Composer focused, viewport height reduced (simulation only). Composer stayed visible; textarea 13px.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x470 | dark+light | 816 (0) | 48+384 (342) | 41 (2) / 44 | 2 | 1 | 13 | chat-keyboard-390x470-{dark,light}.png |
| 360x420 | dark+light | 846 (0) | 48+384 (312) | 41 (2) / 44 | 2 | 2 | 14 | chat-keyboard-360x420-{dark,light}.png |

Detail at 390x470 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `code.language-ts r=1206 (in scroller)`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Hover-only: `div.ml-auto.flex.h-4.gap-1`; `lucide-angular[tool-chevron].w-3.h-3.flex-shrink-0.text-base-content-muted`
- Cut text: `"Default (recommended)" 71/135`
- Squeezed text: `"payment-method-selector.component.ts" 72px wide`; `"Added aria labels and keyboard support" 69px wide`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### workspaces-open

Sidebar is in flow (220px) and pushes the 384px-min host off screen; no overlay or backdrop.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark+light | 1044 (0) | 276+384 (114) | 44 (3) / 47 | 2 | 2 | 27 | workspaces-open-390x844-{dark,light}.png |
| 360x740 | dark+light | 1074 (0) | 276+384 (84) | 44 (3) / 47 | 2 | 3 | 31 | workspaces-open-360x740-{dark,light}.png |
| 844x390 | dark+light | 590 (0) | 276+520 (520) | 45 (3) / 47 | 2 | 1 | 0 | workspaces-open-844x390-{dark,light}.png |
| 768x1024 | dark+light | 666 (0) | 276+444 (444) | 45 (3) / 47 | 2 | 2 | 1 | workspaces-open-768x1024-{dark,light}.png |
| 1280x800 | dark+light | 450 (0) | 276+956 (956) | 48 (4) / 50 | 2 | 2 | 1 | workspaces-open-1280x800-{dark,light}.png |

Detail at 390x844 dark: sidebars/tabs: ws 8+220, vertical tabs 236+32,668+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=660`; `ptah-session-inspector.block.h-full.shrink-0 r=660`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Hover-only: `div.ml-auto.flex.h-4.gap-1`; `lucide-angular[tool-chevron].w-3.h-3.flex-shrink-0.text-base-content-muted`
- Cut text: `"acme-storefront-web-application" 129/209`; `"Default (recommended)" 71/135`
- Squeezed text: `"payment-method-selector.component.ts" 72px wide`; `"Added aria labels and keyboard support" 69px wide`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### menu-theme

Theme popover fits.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark+light | 816 (0) | 48+384 (342) | 61 (17) / 64 | 2 | 1 | 18 | menu-theme-390x844-{dark,light}.png |
| 360x740 | dark+light | 846 (0) | 48+384 (312) | 61 (17) / 64 | 2 | 2 | 19 | menu-theme-360x740-{dark,light}.png |
| 844x390 | dark+light | 658 (0) | 48+748 (748) | 65 (18) / 67 | 2 | 1 | 10 | menu-theme-844x390-{dark,light}.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `code.language-ts r=1206 (in scroller)`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Hover-only: `div.ml-auto.flex.h-4.gap-1`; `lucide-angular[tool-chevron].w-3.h-3.flex-shrink-0.text-base-content-muted`
- Cut text: `"Default (recommended)" 71/135`
- Squeezed text: `"payment-method-selector.component.ts" 72px wide`; `"Added aria labels and keyboard support" 69px wide`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### menu-model

Composer model menu; fits horizontally, long list is cut by its own max height.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark+light | 816 (0) | 48+384 (342) | 41 (2) / 44 | 2 | 1 | 38 | menu-model-390x844-{dark,light}.png |
| 360x740 | dark+light | 846 (0) | 48+384 (312) | 41 (2) / 44 | 2 | 2 | 14 | menu-model-360x740-{dark,light}.png |
| 844x390 | dark+light | 658 (0) | 48+748 (748) | 45 (3) / 47 | 2 | 1 | 39 | menu-model-844x390-{dark,light}.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `code.language-ts r=1206 (in scroller)`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Hover-only: `div.ml-auto.flex.h-4.gap-1`; `lucide-angular[tool-chevron].w-3.h-3.flex-shrink-0.text-base-content-muted`
- Cut text: `"Default (recommended)" 71/135`
- Squeezed text: `"payment-method-selector.component.ts" 72px wide`; `"Added aria labels and keyboard support" 69px wide`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### git-dock

Dock starts at x=440 on phone: entirely off screen. Toggle tab is also off screen. Phone images also show the model menu left open from the previous step.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark+light | 816 (0) | 48+384 (342) | 91 (18) / 94 | 5 | 13 | 88 | git-dock-390x844-{dark,light}.png |
| 360x740 | dark+light | 846 (0) | 48+384 (312) | 91 (18) / 94 | 5 | 14 | 88 | git-dock-360x740-{dark,light}.png |
| 844x390 | dark+light | 362 (0) | 48+440 (440) | 86 (18) / 89 | 5 | 10 | 62 | git-dock-844x390-{dark,light}.png |
| 768x1024 | dark+light | 438 (0) | 48+384 (384) | 91 (18) / 94 | 5 | 13 | 90 | git-dock-768x1024-{dark,light}.png |
| 1280x800 | dark+light | 222 (0) | 48+876 (876) | 95 (19) / 97 | 5 | 13 | 88 | git-dock-1280x800-{dark,light}.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,748+32, git dock 440+300, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `code.language-ts r=1206 (in scroller)`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Hover-only: `div.ml-auto.flex.h-4.gap-1`; `lucide-angular[tool-chevron].w-3.h-3.flex-shrink-0.text-base-content-muted`; `ptah-changed-file-row-actions.flex.shrink-0.items-center.gap-0.5`
- Cut text: `"Default (recommended)" 71/135`; `"Refactor the checkout payment method sel" 137/312`; `"acme-storefront-web-application" 84/192`
- Squeezed text: `"payment-method-selector.component.ts" 72px wide`; `"Added aria labels and keyboard support" 69px wide`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### tasks

Right edge cut (empty-state text).

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark+light | 82 (0) | 48+384 (342) | 26 (0) / 26 | 0 | 0 | 12 | tasks-390x844-{dark,light}.png |
| 360x740 | dark+light | 112 (0) | 48+384 (312) | 26 (0) / 26 | 0 | 1 | 13 | tasks-360x740-{dark,light}.png |
| 844x390 | dark+light | 0 (0) | 48+748 (748) | 26 (0) / 26 | 0 | 0 | 5 | tasks-844x390-{dark,light}.png |
| 768x1024 | dark+light | 0 (0) | 48+672 (672) | 26 (0) / 26 | 0 | 0 | 5 | tasks-768x1024-{dark,light}.png |
| 1280x800 | dark+light | 0 (0) | 48+1184 (1184) | 26 (0) / 26 | 0 | 0 | 5 | tasks-1280x800-{dark,light}.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `ptah-sidebar-tab r=472`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### reviews

Filters and Runs card cut on the right.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark+light | 82 (0) | 48+384 (342) | 23 (0) / 23 | 0 | 0 | 7 | reviews-390x844-{dark,light}.png |
| 360x740 | dark+light | 112 (0) | 48+384 (312) | 23 (0) / 23 | 0 | 1 | 8 | reviews-360x740-{dark,light}.png |
| 844x390 | dark+light | 0 (0) | 48+748 (748) | 23 (0) / 23 | 0 | 0 | 0 | reviews-844x390-{dark,light}.png |
| 768x1024 | dark+light | 0 (0) | 48+672 (672) | 23 (0) / 23 | 0 | 0 | 0 | reviews-768x1024-{dark,light}.png |
| 1280x800 | dark+light | 0 (0) | 48+1184 (1184) | 23 (0) / 23 | 0 | 0 | 0 | reviews-1280x800-{dark,light}.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `ptah-sidebar-tab r=472`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### apps

Composer and Send clipped on the right.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark+light | 82 (0) | 48+384 (342) | 17 (0) / 18 | 0 | 0 | 8 | apps-390x844-{dark,light}.png |
| 360x740 | dark+light | 112 (0) | 48+384 (312) | 17 (0) / 18 | 0 | 1 | 9 | apps-360x740-{dark,light}.png |
| 844x390 | dark+light | 0 (0) | 48+748 (748) | 17 (0) / 18 | 0 | 0 | 0 | apps-844x390-{dark,light}.png |
| 768x1024 | dark+light | 0 (0) | 48+672 (672) | 17 (0) / 18 | 0 | 0 | 0 | apps-768x1024-{dark,light}.png |
| 1280x800 | dark+light | 0 (0) | 48+1184 (1184) | 17 (0) / 18 | 0 | 0 | 0 | apps-1280x800-{dark,light}.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `ptah-sidebar-tab r=472`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### bots

Info banner and empty card cut.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark+light | 82 (0) | 48+384 (342) | 17 (0) / 17 | 0 | 0 | 7 | bots-390x844-{dark,light}.png |
| 360x740 | dark+light | 112 (0) | 48+384 (312) | 17 (0) / 17 | 0 | 1 | 8 | bots-360x740-{dark,light}.png |
| 844x390 | dark+light | 0 (0) | 48+748 (748) | 17 (0) / 17 | 0 | 0 | 0 | bots-844x390-{dark,light}.png |
| 768x1024 | dark+light | 0 (0) | 48+672 (672) | 17 (0) / 17 | 0 | 0 | 0 | bots-768x1024-{dark,light}.png |
| 1280x800 | dark+light | 0 (0) | 48+1184 (1184) | 17 (0) / 17 | 0 | 0 | 0 | bots-1280x800-{dark,light}.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `ptah-sidebar-tab r=472`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### machines

"Add machine" primary button clipped.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark+light | 82 (0) | 48+384 (342) | 18 (0) / 18 | 0 | 0 | 7 | machines-390x844-{dark,light}.png |
| 360x740 | dark+light | 112 (0) | 48+384 (312) | 18 (0) / 18 | 0 | 1 | 9 | machines-360x740-{dark,light}.png |
| 844x390 | dark+light | 0 (0) | 48+748 (748) | 20 (1) / 20 | 0 | 0 | 0 | machines-844x390-{dark,light}.png |
| 768x1024 | dark+light | 0 (0) | 48+672 (672) | 20 (1) / 20 | 0 | 0 | 0 | machines-768x1024-{dark,light}.png |
| 1280x800 | dark+light | 0 (0) | 48+1184 (1184) | 20 (1) / 20 | 0 | 0 | 0 | machines-1280x800-{dark,light}.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `ptah-sidebar-tab r=472`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### analytics

Header, range controls, cards and limits table cut.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark+light | 82 (0) | 48+384 (342) | 37 (0) / 37 | 0 | 15 | 7 | analytics-390x844-{dark,light}.png |
| 360x740 | dark+light | 112 (0) | 48+384 (312) | 37 (0) / 37 | 0 | 16 | 11 | analytics-360x740-{dark,light}.png |
| 844x390 | dark+light | 0 (0) | 48+748 (748) | 37 (0) / 37 | 0 | 2 | 0 | analytics-844x390-{dark,light}.png |
| 768x1024 | dark+light | 0 (0) | 48+672 (672) | 37 (0) / 37 | 0 | 3 | 0 | analytics-768x1024-{dark,light}.png |
| 1280x800 | dark+light | 0 (0) | 48+1184 (1184) | 37 (0) / 37 | 0 | 2 | 0 | analytics-1280x800-{dark,light}.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `span r=416`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Cut text: `"Antigravity" 6/76`; `"Claude identity unavailable" 69/187`; `"No recent reading" 28/102`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### voice

Header controls cut.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark+light | 82 (0) | 48+384 (342) | 22 (0) / 22 | 0 | 0 | 8 | voice-390x844-{dark,light}.png |
| 360x740 | dark+light | 112 (0) | 48+384 (312) | 22 (0) / 22 | 0 | 1 | 9 | voice-360x740-{dark,light}.png |
| 844x390 | dark+light | 0 (0) | 48+748 (748) | 22 (0) / 22 | 0 | 0 | 0 | voice-844x390-{dark,light}.png |
| 768x1024 | dark+light | 0 (0) | 48+672 (672) | 22 (0) / 22 | 0 | 0 | 0 | voice-768x1024-{dark,light}.png |
| 1280x800 | dark+light | 0 (0) | 48+1184 (1184) | 22 (0) / 22 | 0 | 0 | 0 | voice-1280x800-{dark,light}.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `ptah-sidebar-tab r=472`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### settings

Section tabs and provider cards cut.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark+light | 517 (0) | 48+384 (342) | 82 (7) / 90 | 0 | 5 | 8 | settings-390x844-{dark,light}.png |
| 360x740 | dark+light | 547 (0) | 48+384 (312) | 82 (7) / 90 | 0 | 6 | 16 | settings-360x740-{dark,light}.png |
| 844x390 | dark+light | 45 (0) | 48+748 (748) | 82 (7) / 90 | 0 | 5 | 4 | settings-844x390-{dark,light}.png |
| 768x1024 | dark+light | 121 (0) | 48+672 (672) | 82 (7) / 90 | 0 | 4 | 0 | settings-768x1024-{dark,light}.png |
| 1280x800 | dark+light | 0 (0) | 48+1184 (1184) | 82 (7) / 90 | 0 | 5 | 0 | settings-1280x800-{dark,light}.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `button[provider-card-details-trigger].absolute.cursor-pointer.focus-visible:-outline-offset-2.focus-visible: r=395`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Cut text: `"Antigravity" 48/76`; `"Codex (API)" 48/81`; `"Workspace model: Claude (subscription) /" 242/277`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### setup

Stepper and cards cut.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark | 82 (0) | 48+384 (342) | 33 (8) / 33 | 0 | 3 | 8 | setup-390x844-dark.png |
| 768x1024 | dark | 0 (0) | 48+672 (672) | 33 (8) / 33 | 0 | 3 | 0 | setup-768x1024-dark.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `ptah-sidebar-tab r=472`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Cut text: `"Connect" 1/48`; `"Project" 1/41`; `"CLI tools" 1/50`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### marketplace

Own 64px icon rail plus workspace tab; cards cut. Apps and MCP card says "This action works only on the desktop."

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark | 82 (0) | 48+384 (342) | 34 (1) / 34 | 0 | 0 | 7 | marketplace-390x844-dark.png |
| 768x1024 | dark | 0 (0) | 48+672 (672) | 34 (1) / 34 | 0 | 0 | 0 | marketplace-768x1024-dark.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `ptah-sidebar-tab r=472`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### thoth

Memory cards and tab strip cut.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark | 243 (0) | 48+384 (342) | 33 (3) / 44 | 0 | 1 | 7 | thoth-390x844-dark.png |
| 768x1024 | dark | 0 (0) | 48+672 (672) | 35 (3) / 44 | 0 | 0 | 0 | thoth-768x1024-dark.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `ptah-sidebar-tab r=472`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Cut text: `"no upcoming runs" 104/122`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### electron-window

Electron BrowserWindow itself (desktop host, not remote). Compare widths with the remote rows. App min window is 800x600; the audit lowered it to reach these sizes.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark | 82 (0) | 48+384 (342) | 19 (0) / 20 | 0 | 0 | 8 | electron-window-390x844-dark.png |
| 360x740 | dark | 112 (0) | 48+384 (312) | 19 (0) / 20 | 0 | 1 | 9 | electron-window-360x740-dark.png |
| 844x390 | dark | 0 (0) | 48+748 (748) | 19 (0) / 20 | 0 | 0 | 0 | electron-window-844x390-dark.png |
| 768x1024 | dark | 0 (0) | 48+672 (672) | 19 (0) / 20 | 0 | 0 | 0 | electron-window-768x1024-dark.png |
| 1280x800 | dark | 0 (0) | 48+1184 (1184) | 19 (0) / 20 | 0 | 0 | 0 | electron-window-1280x800-dark.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,400+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `ptah-sidebar-tab r=472`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### sessions-rail-toggled

Canvas "Sessions" rail expanded or collapsed (rail-collapse-toggle). On phone the toggle did not visibly change the measurements. No separate app-shell "Toggle Sessions panel" button exists once a session tile is open.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark+light | 816 (0) | 48+384 (342) | 41 (2) / 44 | 2 | 1 | 13 | sessions-rail-toggled-390x844-{dark,light}.png |
| 360x740 | dark+light | 846 (0) | 48+384 (312) | 41 (2) / 44 | 2 | 2 | 14 | sessions-rail-toggled-360x740-{dark,light}.png |
| 844x390 | dark+light | 362 (0) | 48+748 (748) | 43 (2) / 44 | 2 | 0 | 1 | sessions-rail-toggled-844x390-{dark,light}.png |
| 768x1024 | dark+light | 438 (0) | 48+672 (672) | 42 (2) / 44 | 2 | 0 | 2 | sessions-rail-toggled-768x1024-{dark,light}.png |
| 1280x800 | dark+light | 0 (0) | 48+1184 (1184) | 43 (2) / 44 | 2 | 0 | 1 | sessions-rail-toggled-1280x800-{dark,light}.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `code.language-ts r=1206 (in scroller)`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Hover-only: `div.ml-auto.flex.h-4.gap-1`; `lucide-angular[tool-chevron].w-3.h-3.flex-shrink-0.text-base-content-muted`
- Cut text: `"Default (recommended)" 71/135`
- Squeezed text: `"payment-method-selector.component.ts" 72px wide`; `"Added aria labels and keyboard support" 69px wide`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### session-inspector

"Expand session details" replaces the chat; its right part is clipped.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark+light | 82 (0) | 48+384 (342) | 25 (5) / 31 | 2 | 2 | 9 | session-inspector-390x844-{dark,light}.png |
| 360x740 | dark+light | 112 (0) | 48+384 (312) | 25 (5) / 31 | 2 | 3 | 12 | session-inspector-360x740-{dark,light}.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `div[Session details].absolute.inset-0.z-50.overflow-y-auto r=432`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Hover-only: `div.ml-auto.flex.h-4.gap-1`; `lucide-angular[tool-chevron].w-3.h-3.flex-shrink-0.text-base-content-muted`
- Cut text: `"Default (recommended) +1 earlier" 103/191`; `"Branch" 1/41`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### settings-advanced

Cards and descriptions cut; section tab strip scrolls.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark | 200 (0) | 48+384 (342) | 65 (25) / 76 | 0 | 1 | 7 | settings-advanced-390x844-dark.png |
| 360x740 | dark | 230 (0) | 48+384 (312) | 65 (25) / 76 | 0 | 2 | 24 | settings-advanced-360x740-dark.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `ptah-sidebar-tab r=472`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Cut text: `"Launches a saved multi-step workflow scr" 254/257`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### permission-card

Injected client-side. Command truncated to "git push..." so the user approves without reading it; Allow/Deny under 44px.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark+light | 816 (0) | 48+384 (342) | 45 (2) / 48 | 2 | 2 | 14 | permission-card-390x844-{dark,light}.png |
| 360x740 | dark+light | 846 (0) | 48+384 (312) | 45 (2) / 48 | 2 | 3 | 19 | permission-card-360x740-{dark,light}.png |
| 844x390 | dark+light | 658 (0) | 48+748 (748) | 55 (6) / 57 | 2 | 2 | 3 | permission-card-844x390-{dark,light}.png |
| 768x1024 | dark+light | 438 (0) | 48+672 (672) | 46 (2) / 48 | 2 | 1 | 1 | permission-card-768x1024-{dark,light}.png |
| 1280x800 | dark+light | 238 (0) | 48+1184 (1184) | 56 (6) / 57 | 2 | 1 | 1 | permission-card-1280x800-{dark,light}.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `code.language-ts r=1206 (in scroller)`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Hover-only: `div.ml-auto.flex.h-4.gap-1`; `lucide-angular[tool-chevron].w-3.h-3.flex-shrink-0.text-base-content-muted`
- Cut text: `"git push --set-upstream origin feature/v" 58/258`; `"Default (recommended)" 71/135`
- Squeezed text: `"payment-method-selector.component.ts" 72px wide`; `"Added aria labels and keyboard support" 69px wide`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### question-card

Injected client-side. Fits; 11px option descriptions.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark+light | 816 (0) | 48+384 (342) | 46 (5) / 49 | 2 | 1 | 15 | question-card-390x844-{dark,light}.png |
| 360x740 | dark+light | 846 (0) | 48+384 (312) | 46 (5) / 49 | 2 | 2 | 15 | question-card-360x740-{dark,light}.png |
| 844x390 | dark+light | 658 (0) | 48+748 (748) | 53 (7) / 55 | 2 | 2 | 2 | question-card-844x390-{dark,light}.png |
| 768x1024 | dark+light | 438 (0) | 48+672 (672) | 47 (5) / 49 | 2 | 0 | 1 | question-card-768x1024-{dark,light}.png |
| 1280x800 | dark+light | 238 (0) | 48+1184 (1184) | 54 (7) / 55 | 2 | 2 | 0 | question-card-1280x800-{dark,light}.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `code.language-ts r=1206 (in scroller)`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Hover-only: `div.ml-auto.flex.h-4.gap-1`; `lucide-angular[tool-chevron].w-3.h-3.flex-shrink-0.text-base-content-muted`
- Cut text: `"Default (recommended)" 71/135`
- Squeezed text: `"payment-method-selector.component.ts" 72px wide`; `"Added aria labels and keyboard support" 69px wide`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### toast-permission

Permission raised while on Tasks: only the bell badge changed, no snackbar captured.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark+light | 82 (0) | 48+384 (342) | 26 (0) / 26 | 0 | 0 | 12 | toast-permission-390x844-{dark,light}.png |
| 360x740 | dark+light | 112 (0) | 48+384 (312) | 26 (0) / 26 | 0 | 1 | 13 | toast-permission-360x740-{dark,light}.png |
| 844x390 | dark+light | 0 (0) | 48+748 (748) | 26 (0) / 26 | 0 | 0 | 5 | toast-permission-844x390-{dark,light}.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `ptah-sidebar-tab r=472`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`

### notification-panel

Panel fits; action buttons about 24-32px tall.

| viewport | theme | overflow past viewport px (doc scroll) | main host x+w (visible w) | small <44 (<24) / controls | hover-only | cut text | unreachable | screenshot |
|---|---|---|---|---|---|---|---|---|
| 390x844 | dark+light | 82 (0) | 48+384 (342) | 32 (0) / 32 | 0 | 3 | 16 | notification-panel-390x844-{dark,light}.png |
| 360x740 | dark+light | 112 (0) | 48+384 (312) | 32 (0) / 32 | 0 | 4 | 17 | notification-panel-360x740-{dark,light}.png |

Detail at 390x844 dark: sidebars/tabs: ws -, vertical tabs 8+32,440+32, git dock -, nav tablist - (x+w).
- Culprits: `button[machines-tab].tab.gap-1.5.no-drag.whitespace-nowrap r=419 (in scroller)`; `button[Analytics].tab.gap-1.5.no-drag.whitespace-nowrap r=459 (in scroller)`; `div[configuration-surface-host].flex-1.min-h-0.min-w-[400px].overflow-hidden r=432`; `ptah-sidebar-tab r=472`
- Small targets: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`; `button[Apps].tab.gap-1.5.no-drag.whitespace-nowrap 40x32`
- Cut text: `"Refactor the checkout payment method sel" 170/307`; `"acme-storefront-web-application" 110/189`; `"acme-storefront-web-application" 174/189`
- Unreachable: `button[Chat].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Voice].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Tasks].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`; `button[Reviews].tab.gap-1.5.no-drag.whitespace-nowrap clipped-x by div.tabs.tabs-lifted.electron-tabs.no-drag (scrollable)`
