# Visual Review - TASK_2026_2443_4054 (PR #1791, GitHub #1732)

Scope: Settings > Providers connection cards "Antigravity (subscription)", "Antigravity (API)", "Codex (subscription)", "Codex (API)". Look-only review. No key was entered, no Save/Activate/Delete/Sign in was pressed, no other tool's token file was read.

## Environment

- Build: `node scripts/verify.mjs --exec --task electron-visual -- npx nx run-many -t build-dev,copy-renderer -p ptah-electron` (7 tasks, all succeeded, 1 cached; log `.ptah/tmp/visual-build.log`).
- Launch: `node apps/ptah-electron/scripts/launch.js --remote-debugging-port=9333` (NODE_ENV=development, so the "Ptah Dev" profile). Driven with Playwright `chromium.connectOverCDP` from the worktree `node_modules`. App closed at the end.
- Viewport: the window opened at 645x738 and Electron refused `Browser.setWindowBounds`, so screenshots use Playwright viewport emulation of 1400x1000. Narrow-width layout was not reviewed beyond the 645x738 native window (only seen once in the drawer, no defect). The audit width is a sample, not a support contract.
- Themes: dark = `anubis`, light = `anubis-light`, set via the app's Change theme menu. Original theme `ptah-glass` was restored (verified).
- Dev build detail: DevTools opened docked on launch; the dev build's own state (not production data) was used. The host sat in a worktree under the repo so a chat send failed with an app-install-folder error; unrelated to this PR.
- No prototype comparison: no `prototype/` image was compared (the task has a `prototype/` folder but the request was a look-only functional review).

## Screenshots (all under `.ptah/tmp/visual/`)

| File | Shows |
| --- | --- |
| 00-initial.png / 01-settings.png | App on first load / Settings while catalog still loading |
| 02-theme-menu.png | Theme menu |
| 03-dark-providers.png | Dark Providers page (same as dark-01) |
| dark-01-providers-grid.png, light-01-providers-grid.png | Full card grid, both pairs side by side, Main agent area (dark; light is scrolled to the grid) |
| dark-codexapi-tab1-overviewusedby.png, light-... | Codex (API) drawer, Overview |
| dark-codexapi-tab2-credentials.png, light-... | Codex (API) Credentials, captured while "Checking for a stored key..." |
| dark-codexapi-tab2-credentials-settled.png, light-... | Codex (API) Credentials after the check settled (key block) |
| dark-codexapi-tab3-modelstiers.png, light-... | Codex (API) Models and Tiers |
| dark-codexsub-tab1..3-*.png, light-... | Codex (subscription): Overview, Credentials (ChatGPT sign-in block), Models and Tiers |
| dark-agyapi-tab1..3-*.png, light-... | Antigravity (API): Overview, Credentials (Gemini key block), Models and Tiers |
| dark-agysub-tab1..3-*.png, light-... | Antigravity (subscription): Overview, Credentials, Models and Tiers |
| *-focus.png (8) | Each drawer after a keyboard Tab sweep |
| light-agyapi-focus-settled.png | Visible focus ring on the first tab, settled |
| dark-result.json, light-result.json | Raw drawer text, focus stops, console log |

## Check 2: Codex (API) card at startup - PASS

- The Codex (API) card is present at startup (host runs native Codex; capability timing is fine).
- Card text: "Codex (API) / API key · No key saved · Used by 0", status "Needs API key", action "Add API key", tag "API key". Dark and light identical.
- No "Could not read the stored Codex API key" and no "unavailable" text anywhere on the page or in the drawers, in either theme.
- Drawer header: "API key · No key stored"; Overview shows status "Needs API key", Credential "API key · No key saved".
- Credentials tab ends in "No API key saved. Codex (API) needs a key to run." with input, Save key (disabled), Save without activating (disabled), Cancel. See defect 1 for the delay.

Card names verified exactly: "Antigravity (subscription)", "Antigravity (API)", "Codex (subscription)", "Codex (API)". Each pair sits in adjacent grid slots. Antigravity (subscription) reads "Not checked", Codex (subscription) "Connected / ChatGPT".

## Checks per area

- Readability: all text readable in both themes; no clipped or overlapping text found at 1400 px. The drawer overflow probe found no overflowing elements in any drawer tab, both themes.
- Status as text: every status is text plus a dot (Needs API key, Connected, Not checked, Not installed). Not colour-only.
- Buttons labelled: drawer buttons have accessible names (Close panel, Show API key, Check connection, tabs).
- Focus: Tab stays inside the drawer (trapped, cycles back to the first tab). Rings are visible (2 px outline; summary elements use the browser default ring). On Escape, focus returned to the opening card button for all four cards, both themes.
- Main agent: the "Main agent" panel (Claude (subscription), Operational, Model opus tier, Effort medium) is visible and readable in both themes. The "Change" picker was not opened.
- "Used by" rows: Codex (subscription) shows "1 active route / Codex CLI / Uses this sign-in / Active (Codex CLI)". Other three show "0 active routes / Not used yet".

## Defects

| # | Severity | Component (likely) | Screenshot | Detail |
| --- | --- | --- | --- | --- |
| 1 | Moderate | Codex (API) drawer, Credentials, API key block | dark-codexapi-tab2-credentials.png | The block shows "Checking for a stored key..." for about 4 to 5 seconds (polled once per second) before resolving to "No API key saved". Reproduced in both themes. No error, but the input and actions are absent during the wait. Could be a first-call app-server probe; not investigated in code. |
| 2 | Moderate | Codex (API) key block, show/hide toggle | dark-codexapi-tab2-credentials-settled.png | The "Show API key" eye (24x24, meets the 24 px AA minimum) sits alone on its own line below the helper text, detached from the input. In Antigravity (API) the same eye is inside the input (light-agyapi-tab2-credentials.png). Inconsistent between the two API cards. |
| 3 | Moderate | Antigravity (API) Models and Tiers | dark-agyapi-tab3-modelstiers.png | With no key, each tier shows "Couldn't load models from gemini-api: add an API key for gemini-api in Settings." This exposes an internal provider id and says "in Settings" while the user is already in the drawer that has the key field. Should point to the Credentials tab. |
| 4 | Minor | Drawer overview, "Used by in workspace" heading | codexapi-tab1 (dark/light) | The heading reads "Used by in workspace" with no workspace name between the words (a name is expected; likely an empty interpolation in this dev profile). Present in all four drawers. |
| 5 | Minor | Cross-link notes in Credentials | dark-codexsub-tab2-credentials.png | No space between the sentence and its link: "...moved to the Codex (API) connection.Open Codex (API)". Same for Antigravity ("...Antigravity (API) connection.Open Antigravity (API)"). |
| 6 | Minor | Codex (API) Credentials, "Open Codex (subscription)" link | dark-codexapi-tab2-credentials-settled.png | Link is indented and sits on its own line under the sentence, and link styling differs across drawers (amber underlined, blue underlined, plain dark text with no underline). |
| 7 | Minor | Disabled "Save key"/"Save without activating" | light-codexapi-tab2-credentials-settled.png | Disabled text is low contrast in the light theme (visibly faint). It is a disabled state, so exempt from WCAG contrast, but "Save without activating" has no border and reads as plain text. Contrast not measured numerically. |

No Critical or Serious defect found.

Observation, not a defect: right after a Tab press, one screenshot (light-agyapi-focus.png) caught the tab panels mid cross-fade (overlapping text). The settled capture (light-agyapi-focus-settled.png) is clean, so this is a transition frame, not a layout bug.

## Console errors

Collected `error`, `warning` and `pageerror` from the renderer while loading Settings, switching themes and opening and closing all four drawers in both themes: none (0 entries). Startup messages emitted before the listener attached (page reload came first, listener attached after navigation start) were not captured beyond two INFO lines from LoggingService; the first reload listener run (logs0.json) also had none.

## Not checked

- Narrow widths and the Main agent "Change" picker.
- Hover and active states, light-theme contrast ratios (numeric), and the dark/light prototype comparison.
- Buttons that need a credential or consent (Save key, Sign in with ChatGPT, Check connection) were deliberately not pressed.
- Whether a real stored Codex key renders the masked hint (no key exists in this dev profile and none was entered).

## Verdict

APPROVE (Moderate/Minor only). Key acceptance check passes: the Codex (API) card is shown at startup with a "No key saved / Needs API key" state and no read-error text.
