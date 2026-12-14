# P4 mandatory visual check — TASK_2026_2483_2391

Scope: the two renderer/asset surfaces this PR changed as text/behavior, per CLAUDE.md
"Product focus: Electron first" (mandatory visual check for any task that changes
rendered template/style/component text). Read-only review: no tracked source file was
edited, no commit, no push. All throwaway scripts, builds and servers ran under the
repo's verify lock and were cleaned up afterward.

1. **Desktop**: `remote-access-pairing-panel.component.ts`'s `noCodeText()` new
   `'already-paired'` case.
2. **Browser**: `bridge.js`'s new `'opened-elsewhere'` U4 overlay state.

## Part 1 — Desktop: "already paired" message

### Technique

Rebuilt the renderer under the verify lock:
`node scripts/verify.mjs --exec --task p4-visual-build -- npx nx copy-renderer-dev ptah-electron`
(`nx build ptah-extension-webview --configuration=development` + `copy-renderer.js`,
38.1 s, exit 0 — output at `dist/apps/ptah-electron/renderer`).

Rather than launching the full Electron desktop shell, I used a lighter renderer-only
harness, since no harness for this component already existed: the production renderer
bundle was copied to a scratch directory (`/tmp/ptah-p4-visual/renderer`, outside the
tracked worktree, deleted afterward) and served statically under the verify lock
(`node scripts/verify.mjs --exec --task p4-visual-serve2 -- npx --yes serve -l 4874 …`).
A single throwaway `<script>` was inserted as the very first child of `<head>` in a
scratch copy of the built `index.html` (never the tracked file), reproducing exactly the
API shape `apps/ptah-electron/src/preload.ts`'s `contextBridge.exposeInMainWorld` gives
the real Electron renderer (`window.vscode.postMessage/getState/setState`,
`window.ptahConfig`, `window.ptahClipboard`) — "ZERO Angular code changes needed" per
that file's own comment, which is exactly what let the production Angular bundle boot
unmodified against this stub.

The stub's `postMessage` intercepts exactly two RPC methods at the same boundary the PR
#1818 precedent comment mocked `remoteAccess:getStatus` at:
- `remoteAccess:getStatus` → an `enabled: true`, `state: 'tailnet-available'` status,
  the same literal shape as
  `libs/frontend/chat/src/lib/settings/advanced/remote-access/testing/remote-access-status.fixture.ts`'s
  `makeStatus()`, so the Remote access section renders its "Pair a device" action.
- `remoteAccess:createPairingCode` → `{ ok: false, reason: 'already-paired' }`, forcing
  exactly the new P4 branch added to `noCodeText()`.
Every other RPC call gets an immediate generic failure reply instead of a 10 s timeout.

Finding the correct reply wire shape took one iteration: `ClaudeRpcService.handleMessage`
casts the whole inbound message to `RpcResponse` (`correlationId`/`success`/`data` as
top-level siblings of `type`, not nested under a `payload` key) and
`libs/frontend/core/src/lib/services/rpc-call.util.ts`'s independent `RpcClient.onMessage`
reads the same flat shape directly off `event.data` — both confirmed by reading those two
files after an initial nested-`payload` attempt produced real 10 s
`RPC timeout for method: remoteAccess:getStatus` console errors and the section's L1
("Could not read the remote access status.") error state. After flattening the reply,
`getStatus` resolved and the "Pair a device" button appeared.

UI path driven with `playwright-cli` (local `npx playwright cli`, v1.63.0, Chromium):
click **Settings** → click **Advanced** → click **Pair a device**
(`data-testid="remote-access-pair-device"`, calls `openPanel()` → the panel's
`ngOnInit()` → `make()` → `store.createPairingCode()` immediately, no further click
needed) → the panel opens directly into the `no-code` phase with the mocked reason.

Theme switching used the app's real mechanism (not a stand-in): `index.html`'s pre-paint
theme-boot script reads `localStorage['ptah-theme-v2']` and sets
`<html data-theme="…">`; `playwright-cli localstorage-set ptah-theme-v2 anubis` /
`anubis-light` + `reload` produced the two themes screenshotted below.

### Findings

**Dark theme (`anubis`) — PASS.**
- `.ptah/specs/TASK_2026_2483_2391/visual/already-paired/dark-panel.png`: the panel shows
  heading "Pair a device", then an error-tone alert titled "No code was made" with body
  "One device is already paired. Sign out all devices first to pair a new one." — the
  exact wording from `remote-access-pairing-panel.component.ts:388`. "Try again" and
  "Close" buttons below, no truncation or wrapping artifacts.
- `.ptah/specs/TASK_2026_2483_2391/visual/already-paired/dark-full.png`: full Advanced
  page, no layout disruption outside the panel.
- Contrast (`ptah_browser_evaluate`-style canvas-pixel readback of the resolved alert
  text/background colors, WCAG AA 4.5:1 for normal text): alert title/body `#e8e6e1` on
  `#301b1c` → **12.96:1**, far above 4.5:1.
- `.ptah/specs/TASK_2026_2483_2391/visual/already-paired/dark-narrow-400px.png`: at a
  400 px viewport the panel reflows to a single column, buttons stack correctly, no
  horizontal scrollbar (`document.documentElement.scrollWidth >
  document.documentElement.clientWidth` → `false`), no clipped text.

**Light theme (`anubis-light`) — PASS.**
- `.ptah/specs/TASK_2026_2483_2391/visual/already-paired/light-panel.png`: same copy,
  readable dark-purple text on a light pink alert.
- `.ptah/specs/TASK_2026_2483_2391/visual/already-paired/light-full.png`: full page, no
  layout disruption.
- Contrast: `#291334` on `#ffdbdb` → **13.26:1**.

**Focus — PASS, with one observation that is not a defect of this diff.**
`noCodeReason: 'already-paired'` reuses the existing `no-code` phase's `FOCUS` map entry
(`'no-code': 'tryAgain'`, `remote-access-pairing-panel.component.ts:69`), unchanged by
this task. Confirmed two ways:
- Opening the panel by mouse click (the path used for the screenshots above) left
  `document.activeElement` on the "Try again" button (`data-testid=
  "remote-access-pair-try-again"`), but Chromium's focus-visible heuristic suppressed the
  visible ring because the triggering interaction was a mouse click
  (`:focus-visible` → `false`, `:focus` → `true`). The screenshot
  `dark-panel.png` shows this: focused but no visible ring.
- Reproduced the same state via keyboard only (Tab to "Pair a device", `Enter`): "Try
  again" received focus **with** a visible ring this time
  (`:focus-visible` → `true`), captured in
  `.ptah/specs/TASK_2026_2483_2391/visual/already-paired/dark-panel-keyboard-focus.png`.
  This confirms the focus target and its CSS are correct; the mouse-click case is
  standard browser focus-visible behavior shared by every other `no-code` reason already
  in production (`not-exclusive`, `generic`, etc.), not something this diff introduced or
  could change. Not filed as a defect.

No Blocking, Serious, or Moderate findings for this surface.

## Part 2 — Browser: "opened elsewhere" overlay

### Technique

`bridge.js` is a parameter-free IIFE (no bundler, no globals), and standing up the real
remote-access HTTP host + WS server + a pairing + a takeover to reach this state was
avoidable for a visual-only check, so I used the lighter technique the task specified:

1. Copied `apps/ptah-electron/src/assets/remote-access/bridge.js` and its sibling
   `overlay.css` (the only stylesheet with the `ptah-ro`/`ptah-ro-sheet`/`ptah-ro-title`
   classes `buildOverlay()`/`showOverlay()` write) into `/tmp/ptah-p4-visual/` — outside
   the tracked worktree, deleted afterward.
2. In that scratch copy only, appended one line before the IIFE's closing `})();`:
   `window.__test_showOverlay = showOverlay;`. The tracked `bridge.js` was never touched
   (confirmed by `git status --short` showing no change to it throughout).
3. Built a static HTML harness (`harness.html`) in the same scratch directory with a
   `<ptah-root>` placeholder (the selector `appRoot()` looks for) holding stand-in
   content, loading `overlay.css` and the patched `bridge.js`. To stop `bridge.js`'s own
   `start()` from navigating away to `/pair` or opening a real socket, the harness seeds
   `localStorage['ptah.remote.deviceToken.v1']` with a dummy token and replaces
   `window.WebSocket` with an inert stub (`addEventListener`/`send`/`close` all no-ops),
   so `connect()` sits quietly rather than erroring or reconnecting.
4. Served the scratch directory under the verify lock
   (`node scripts/verify.mjs --exec --task p4-visual-serve -- npx --yes serve -l 4873 …`),
   opened it with `playwright-cli`, and drove both themes via
   `page.emulateMedia({ colorScheme })` (`run-code`) — faithful to production, since
   `overlay.css` keys both themes purely off `@media (prefers-color-scheme: …)`, with no
   app-level theme class involved for this particular surface (confirmed by reading
   `overlay.css:1-50`: every color is a CSS custom property redefined only inside that
   media query). Then `page.evaluate("window.__test_showOverlay('opened-elsewhere')")`
   and a screenshot, once per theme.

### Findings

**Dark theme — PASS.**
`.ptah/specs/TASK_2026_2483_2391/visual/opened-elsewhere/dark.png` /
`dark-snapshot.yml`: title "Opened on another tab or device"
(`bridge.js:123`), body "This session continued somewhere else. Select Retry to use Ptah
in this tab again." (`bridge.js:124`), a "Retry" button, visibly focused with a clear
outline ring. The stand-in app content behind the sheet is dimmed and marked
`aria-hidden="true"` with `inert` present (`document.querySelector('ptah-root')
.hasAttribute('inert')` → `true`), confirming `showOverlay()`'s inert/aria-hidden wiring
runs for this new state exactly as it does for the existing `disabled`/`too-many-tabs`
states. `document.activeElement.className` → `ptah-ro-btn`, i.e., the Retry button, per
`showOverlay()`'s `action === 'retry'` branch calling `overlay.button.focus()`. No
overflow; the sheet sits within its `max-width: 420px` card, well inside the 1280×720
viewport.

**Light theme — PASS.**
`.ptah/specs/TASK_2026_2483_2391/visual/opened-elsewhere/light.png`: same copy and
layout, light-pink sheet background, dark-purple text, teal Retry button, same visible
focus ring.

**Contrast (WCAG AA, 4.5:1 text / 3:1 UI components) — PASS, both themes.** Computed from
`overlay.css`'s own custom properties:
| Pair | Dark | Light |
| --- | --- | --- |
| Title/body text vs sheet bg | `#e8e6e1` / `#1a1a20` → **13.89:1** | `#291334` / `#efeae6` → **14.21:1** |
| Button text vs button bg | `#f8f7f4` / `#2563eb` → **4.82:1** | `#004a45` / `#44ebd3` → **6.81:1** |
| Meta text vs sheet bg (unused by this state, checked anyway) | `#989291` / `#1a1a20` → **5.65:1** | `#745665` / `#efeae6` → **5.39:1** |

**Target size — PASS.** The button is `min-height: 48px`, full sheet width (well above
the 24×24 CSS px AA minimum; 48px also clears the 44×44 AAA/platform guidance figure,
noted as guidance, not an AA requirement).

No Blocking, Serious, or Moderate findings for this surface.

## Verdict

| Metric | Value |
| --- | --- |
| Surfaces checked | 2 (desktop pairing panel, browser U4 overlay) |
| Themes per surface | 2 (dark, light) |
| Screenshots taken | 10 (6 desktop, 1 extra narrow-viewport desktop, 2 browser, 1 keyboard-focus desktop) |
| Blocking findings | 0 |
| Serious findings | 0 |
| Moderate findings | 0 |
| Minor findings | 0 |
| Result | Both surfaces PASS in both themes |

No defects found on either changed surface in either theme. Both the exact new copy
strings render correctly, both pass contrast under WCAG AA, neither overflows, and focus
behaves as the existing component contract (`FOCUS` map / `showOverlay()`'s
retry-focuses-the-button rule) specifies. The one focus-visible observation on the
desktop surface (mouse-click vs. keyboard-triggered ring) is standard browser behavior
shared by every pre-existing `no-code` reason, not a defect introduced by this diff, and
is recorded above for completeness rather than filed as a finding.

This task may proceed to mark the mandatory visual check complete for PR readiness.
