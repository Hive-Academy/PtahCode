# Prototype: Gemini API and Codex API connection cards (#1732)

Spec: [../design-spec.md](../design-spec.md). Gate 1.7 input (lane-review mode).

## Open

Open `index.html` directly (`file://`). No network, no build, no backend. All data is mocked in the page script.

URL parameters for direct states: `theme=light`, `w=400|784|1168|1920`, `g=<G-row>`, `c=<C-row>`,
`main=<provider id>`, `drawer=<provider id>`, `tab=overview|credentials|models`, `confirm=A|B|C|D|E|F|G|H|I`,
`pending=save|activate|remove|signin`, `edit=replace|new`, `draft=<text>`, `codexRole=0`, `fail=1`.

## Interactive parts

| Control | What it shows |
| --- | --- |
| Theme | `ptah-glass` (dark, renderer default) / `ptah-glass-light` |
| Width | page container 400 / 784 / 1168 / 1920 px (one column below 54 rem, pairs per row at 1168, 3 tracks at 1920) |
| Gemini API state | every row of design-spec §6.1 (G1-G13; G5 and G12 come from "Main agent" = Gemini API) |
| Codex API state | every row of design-spec §6.2 (C1-C18, C10n = C10 without a key; C6 and C13 come from "Main agent" = Codex API). Each row carries the home kind (`chatgpt`, `apiKey`, `signedOut`, `unknown`) and the Ptah activation marker |
| Antigravity used / OpenAI Codex pinned to a role | the D-14 "selected" condition (a user selection; the Codex CLI system lane alone never counts) |
| Simulate save failure | the §10.1 save-failure alert (entry kept, focus to the field) |
| Main agent | pair-aware active-first sort, Active / blocked states (G12, C13, O3) |
| Filter | name or id filter, no-match message |
| Card click / inline action | opens the drawer. Check connection / Check again / Retry run in place (Checking…, then the result) and return focus to the card trigger; other actions open Credentials (C7 Retry re-reads the home and opens confirm A, F or H for it; toolbar "C7 re-read home" picks the read; never A unless the read is `chatgpt`). While confirm B is open the underlying "Sign in with ChatGPT" is hidden, so the confirm is the only filled primary button. C9 shows OpenAI Codex "Not installed" with Check again (O6) |
| Gemini API drawer | key lifecycle: enter, reveal (`aria-pressed`), Enter to save, replace, cancel (focus to Replace key), remove with confirm G (focus to key field) |
| Codex API drawer | save / activate with the confirm for the home (A ChatGPT, F API account, H signed out; unknown stores only), "Save without activating" on a ChatGPT home, remove C / D / I, C12 confirm E → C17 "Using active account" (no saved key shown), "Stop using the active account", link to agent behaviour on OpenAI Codex |
| OpenAI Codex drawer | D-14 alert or pointer row; API or unknown home: "Sign in with ChatGPT" opens confirm B (no-key and unknown variants); signed-out home: "Sign-in required", sign-in without confirm; unknown: Retry |
| Antigravity drawer | CLI sign-in block plus D-14 alert or pointer row "moved to the Gemini API connection" |

Shared-home walk-through: set Codex API state to C2, open Codex API, Activate key → confirm A → C3 → C5 (OpenAI Codex turns
"Home uses an API key"). Open OpenAI Codex → Sign in with ChatGPT → confirm B → C2 again. From C5: Remove key → confirm C →
C15 (OpenAI Codex "Sign-in required"). From C12: "Use the active API account" → confirm E → C17; or save a key → confirm F.

## Screenshots (rendered in the Ptah Electron host browser, `ptah_browser_*`)

Legend / caption sentence for every grid shot: "Pairs: by default the API card comes first, then its sign-in card. The
active card leads its pair, also when it is the sign-in card, and that pair moves to the top."

| File | Theme | Width | State | Rev |
| --- | --- | --- | --- | --- |
| `screenshots/grid-dark-1168.png` | dark | 1168 | G4, C2, main = Claude (Subscription); both D-14 hints (OpenAI Codex hint comes from the Setup role pin, not the CLI lane) | r2 |
| `screenshots/grid-light-1168-codex-blocked.png` | light | 1168 | G7 rejected, C5 ready, main = OpenAI Codex blocked (O3): status on its own full-width line | r2 |
| `screenshots/grid-dark-1168-codex-signed-out.png` | dark | 1168 | C15 signed-out home (result of confirm C): Codex API "Needs API key", OpenAI Codex O5 "Sign-in required" | r2 new |
| `screenshots/grid-dark-400-gemini-blocked.png` | dark | 400 | G8 agy missing + main = Gemini API (G12), C7; narrow layout, blocked line under the action row | r2 |
| `screenshots/drawer-codex-api-confirm-activate-dark.png` | dark | 1168 | C2 ChatGPT home, confirm A; link row to OpenAI Codex behaviour | r2 |
| `screenshots/drawer-codex-api-confirm-f-api-home-light.png` | light | 1168 | C12 save with an entry, confirm F (API home; names the current account and the new payer) | r2 new |
| `screenshots/drawer-codex-api-c7-retry-api-home-light.png` | light | 1168 | C7 Retry on an `apiKey` re-read home: confirm F, not A (S-5) | r3 new |
| `screenshots/drawer-openai-codex-confirm-b-no-key-dark.png` | dark | 1168 | C12, OpenAI Codex sign-in, confirm B no-key variant; underlying sign-in button hidden, one filled primary (M-5) | r3 re-taken |
| `screenshots/drawer-codex-api-active-account-confirmed-light.png` | light | 1168 | C17 after confirm E (clicked): no masked hint, no "API key saved" | r2 new |
| `screenshots/drawer-gemini-api-dark.png` | dark | 1168 | Gemini API Credentials, key stored | r1 (unchanged surface) |
| `screenshots/drawer-gemini-api-empty-light.png` | light | 1168 | Gemini API Credentials, no key, entry form | r1 (unchanged surface) |

Removed in r2: `drawer-codex-api-active-not-saved-light.png` (stale link copy; C12 now shown in the confirm F shot).

Captured in the Ptah Electron host browser with `ptah_browser_navigate` (headless, viewport 1168x760) and
`ptah_browser_screenshot`. Not captured: 784 and 1920 widths, the embedded sidebar width, confirms H and I, the
save-failure alert and the in-place card check; the switchers and URL parameters cover them.

## Tokens and deviations

- Colours are the literal theme values from `apps/ptah-extension-webview/tailwind.config.js` (`ptah-glass`,
  `ptah-glass-light`); spacing, type, control heights and the card grid come from
  `libs/frontend/ui/src/lib/tokens/ptah-tokens.css`.
- Deviation 1: handwritten CSS instead of a Tailwind build of the renderer config. Reason: the renderer config calls
  `createGlobPatternsForDependencies` (Nx project graph), and this task forbids running `nx`. The CSS reproduces the
  component classes the spec names (`ptah-surface-card`, `ptahBadge`, `ptahButton`, `ptah-field`, `ptah-alert`).
- Deviation 2: glass blur, grain and backdrop are not reproduced; surfaces use `base-100/200/300`.
- Deviation 3: the key field keeps its label raised and shows the placeholder at rest. Production uses `ptah-field`
  with the floating-label rule (`docs/design-system/settings/README.md`).
- Deviation 4: icons are inline SVG copies of lucide `Info`, `AlertTriangle`, `Eye`.

## Lane-introduced constraints

- [lane-proposed] Pair order constant (API card first by default; the active card leads its pair) and pair-aware active-first sort (design-spec §4.1).
- [lane-proposed] Blocked status on its own full-width line under the provenance at every width (§4.2).
- [lane-proposed] Non-secret Codex activation marker and confirm-E flag decide the owner and C17 (§6.2, §9).
- [lane-proposed] "Stop using the active account" on C17 (§10.1).
- [lane-proposed] Card below 26 rem: status / action / badge row moves under the provenance line (§4.2).
- [lane-proposed] Codex "Save key" activates only after the confirm for the home (A, F, H); "Save without activating" on a ChatGPT home only (§9, Q-1).
- [project-rule] One inline action per card; status is text, not a button (`provider-connection-card.component.ts` doc comment).
- [project-rule] `ptah-field` floating label and `ptah-select` in Settings (`docs/design-system/settings/README.md`).

## Parity

Every moved row of [../parity-inventory.md](../parity-inventory.md) maps to a place in design-spec §14. No capability is removed. The dashboard (design-spec §11) is spec-only reuse of the existing account and plan-limit cards; this prototype has no dashboard frame.
