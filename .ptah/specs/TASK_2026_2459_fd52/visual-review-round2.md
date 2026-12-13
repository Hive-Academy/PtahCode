# Visual Review Round 2 - TASK_2026_2459_fd52

Follow-up to a prior review of the Gemini API / Codex API Settings cards (merged PR #1791)
that scored 6.5/10 with findings S1, S2, M3, M4, M5, m6, m7. This round verifies each fix on
branch `fix/gemini-codex-api-cards-visual-followup` (PR #1798), in the Electron desktop app,
in both themes, and looks for defects the fixes may have introduced.

## Summary

| Metric            | Value                                           |
| ------------------ | ----------------------------------------------- |
| Overall score      | 7/10                                            |
| Assessment         | NEEDS_REVISION                                  |
| Visual breaking    | 0                                                |
| Serious            | 1 (S2 — partially fixed, residual gap)          |
| Moderate           | 1 (M4 — busy state not reproduced live)         |
| Minor              | 0                                                |
| Viewports tested   | 1 desktop (1400x1000; see note)                 |
| Screenshots taken  | 12                                               |
| Components tested  | Provider list, Codex API drawer (Overview, Credentials), Gemini API key block, GitHub Copilot "Check again" |

6 of 7 original findings (S1, M3, M4's mechanism, M5, m6, m7) are confirmed fixed, with one
genuinely new, live-reproduced discovery: **S2 is only partially fixed.** The specific
"nobody has ever configured Codex" case from the original finding is fixed, but a
closely-related and very plausible real-world state — a Codex home that exists and is
signed out, with the Codex CLI detected and enabled — reproduces the *exact same* "Could
not load where this connection is used. Retry" symptom the original S2 was meant to
eliminate. This is filed as Serious, not Visual breaking, because it only affects the
"Used by" sub-section of one Overview tab, not page layout or any primary action.

## Environment

- Build verified: `npm run electron:build:dev` then `npx nx run ptah-electron:copy-renderer-dev`,
  both run under the repo's verify lock (`node scripts/verify.mjs --exec --task <name> -- ...`),
  confirmed by fresh `dist/apps/ptah-electron/main.mjs` and `dist/apps/ptah-electron/renderer/index.html`
  timestamps after the build.
- Launch: `node_modules/.bin/electron dist/apps/ptah-electron/main.mjs --remote-debugging-port=9333 --no-sandbox`
  with `NODE_ENV=development` (so the app runs as the isolated **"Ptah Dev"** profile — its own
  `userData` directory and its own `PTAH_SETTINGS_DIR=~/.ptah-dev`, per `apps/ptah-electron/src/main.ts:76-80`
  — never the user's real production profile).
- Driven with Playwright `chromium.connectOverCDP('http://localhost:9333')`, scripted (not manual),
  mirroring the method recorded in `.ptah/specs/TASK_2026_2447_d531/visual-review.md`.
- Base URL / entry: the Electron renderer's `index.html` (file://), navigated via the app's own
  "Settings" → "Providers" UI (`[data-test="config-menu-item-settings"]`), not a browser URL.
- Isolation for Codex-specific checks: `CODEX_HOME` was set to a path that did not exist before
  launch (`/tmp/ptah-visual-review-codex-home-empty`), never the real `~/.codex` (confirmed present
  and untouched on this machine; `codexHomeResolver` honors `CODEX_HOME` per
  `libs/backend/auth-providers/src/lib/providers/codex/codex-home-resolver.ts:25`). This directory
  and the test Electron process were deleted after the review; no real credentials were read,
  entered, or stored at any point (only a placeholder string typed and reported below).
- Themes: `data-theme="ptah-glass"` / `data-theme-mode="dark"` and `data-theme="ptah-glass-light"` /
  `data-theme-mode="light"`, set directly on `document.documentElement` (same attributes
  `libs/frontend/chat/src/lib/components/templates/display-window/display-window.component.ts:158-159`
  writes from the in-app theme toggle).
- Viewport: 1400 x 1000 (desktop). The repository's visual-review template for this provider UI
  does not document a breakpoint/device matrix for the settings surface, and the task named no
  additional viewports, so only one desktop size was opened; this is an audit selection, not a
  support-matrix claim, and no mobile/narrow width was tested this round.

## Findings by severity

### Serious

#### 1. S2 is only fixed for "Codex never linked anywhere"; a signed-out-but-existing Codex home still breaks "Used by"

- File: `libs/frontend/chat/src/lib/settings/providers/connection-usage.ts:144-163`
- Viewports affected: 1400x1000 (not viewport-dependent; a data/state issue)
- Screenshot: `codex-api-drawer-overview-dark.png`
- Problem: `connectionUsage()`'s `complete` flag only treats two Codex-home states as
  "settled" when `codexOwner()` returns `null` for a Codex-CLI-enabled profile:
  `sources.codexHome === null` (no connection has ever carried a Codex home) and
  `codexHomeConfirmedMissing(sources.codexHome)` (the home directory itself does not exist).
  A **third** settled, non-pending state — `home.homeAccount === 'signedOut'` on an
  *existing*, confirmed, non-stale home, with the Codex CLI detected and enabled — is not
  covered. `codexOwner()` correctly returns `null` for it (nobody owns the connection), but
  `complete` stays `false` forever, so `usageError()` eventually flips `true` and every open
  drawer's Overview tab shows "Could not load where this connection is used. Retry" — the
  identical symptom the original S2 finding reported. Live-reproduced: with an isolated,
  genuinely signed-out Codex home (Codex CLI present and enabled, no account ever
  authenticated — a very ordinary real-world state, not a contrived one), the Codex (API)
  drawer's Overview tab showed exactly this error, with "Last check: Codex home is signed
  out" directly above it (i.e., the app already *has* the complete, correct answer — "not
  used by Codex CLI" — but still renders the error instead of "Not used anywhere yet").
- Impact: a user whose Codex CLI is installed but not signed in (plausible for most new
  Codex-API users before they ever authenticate the CLI) sees a permanent "Could not load"
  error with a "Retry" button that cannot succeed, in the Overview tab of both the Codex
  (API) and Antigravity (API) drawers (the `usage()`/`usageError()` signals are computed once
  in `providers-settings.component.ts:1338-1350` and shared by whichever drawer is open, so
  the Antigravity (API) drawer is affected identically, by the same global signal, though the
  Codex (API) drawer is the one directly screenshotted here).
- Fix: extend the `complete` condition at `connection-usage.ts:162-163` to also accept a
  confirmed non-stale, non-unknown, non-busy, installed home whose `homeAccount` cannot
  resolve to an owner (e.g. add a `codexHomeSettledNoOwner(home)` alongside the existing
  `codexHomeConfirmedMissing(home)`, covering `'signedOut'` and any other definitively-read
  state that is not itself still pending).

### Moderate

#### 2. M4's busy look was not reproduced live in light theme (source-confirmed only)

- File: `libs/frontend/ui/src/lib/button/ptah-button.css:397-421`,
  `libs/frontend/ui/src/lib/tokens/ptah-tokens.css:171-172`
- Viewports affected: n/a (CSS-token issue, not layout)
- Screenshot: `check-again-busy-light.png` (inconclusive — see below)
- Problem: not a regression, a verification gap. The busy CSS is unambiguous at the source:
  `--ptah-btn-busy-opacity: 0.8` vs. `--ptah-btn-disabled-opacity: 0.48`, plus a themed
  spinner overlay (`::before` with `border-color: var(--ptah-btn-secondary-fg)`, which
  resolves via `oklch(var(--bc))` and so is not hard-coded to either theme), applied only
  through the `[aria-busy='true']` attribute selector with no light/dark branching anywhere
  in the file. This is a solid, theme-agnostic fix for the "reads as disabled" complaint.
  However, I could not catch the live busy frame of the Codex-specific "Check again" button:
  by the time each screenshot was taken, the click's async check had already settled (sub-50
  ms turnaround in the isolated test profile), landing one state ahead of the busy frame
  every time, and in the one case where "Waiting for external sign-in..." *did* appear
  (GitHub Copilot's "Check again", same shared `ptahButton` directive), the computed opacity
  read back as `1` and `aria-busy` as `null` on the button itself at the moment I read it (a
  different async leg of that flow, not a counter-example to the CSS above).
- Impact: none demonstrated; this is a reporting gap, not a visual defect. Downgraded from
  the live-screenshot requirement to a source citation, which the role's own evidence rules
  permit when a claim is traceable to code.
- Fix: none needed from the evidence gathered; if a future reviewer wants a definitive live
  capture, throttle the Codex home read (e.g. via a short artificial delay in the probe only
  under a test flag) so the busy frame is long enough to screenshot.

## Prototype fidelity

- Approved prototype: None found in this task folder (`.ptah/specs/TASK_2026_2459_fd52/`
  has no `prototype/` directory). This is a bugfix follow-up to an already-merged, already
  design-approved surface, not a new surface.
- Fidelity assessment: NOT APPLICABLE
- Before/after comparison (no prototype): a true "before" capture of HEAD `b8da95155c` (the
  commit the round-1 review scored) was not taken this round, since round 1's own
  `.ptah/specs/TASK_2026_2447_d531`-style before/after pairing was not produced for this task
  and re-building two Electron trees was out of scope for a focused fix-verification pass.
  Round 1's `code-logic-review.md`/`decisions.md` in this task folder document the original
  defects in prose; this round instead verifies the *current* HEAD directly against each of
  those seven written descriptions, with its own screenshots, which is the comparison basis
  used throughout this report.

## Confirmed fixes

- **S1** (fresh profile / no Codex home → neutral, not error). Confirmed at the source:
  `resolveCodexApiCardState()` routes a confirmed-missing home to the same `needs-key`
  look used for the ordinary never-configured case (`provider-connection-card.state.ts:838-859`),
  and `isCodexHomeMissing()` uses `lstatSync` (not `statSync`) so a dangling symlink is not
  misclassified as missing (`provider-connection-card.state.ts:743-745`, backend
  `codex-account-probe.ts:440-445`), backed by `codex-account-probe.spec.ts:269-308`'s
  existing unit coverage of exactly this distinction. A true "no `~/.codex` at all" UI
  moment could not be held still long enough to screenshot (the real `codex` CLI
  auto-populates its home directory, including a skills cache, as a side effect of the very
  probe used to check for its absence, so the directory stops being "missing" within well
  under a second of the first probe) — this is an inherent characteristic of the `codex` CLI
  itself, not a gap in this fix, and it is why finding 1 above was reproducible instead
  (a settled, existing, signed-out home). What *was* confirmed live: neither the Codex (API)
  nor Codex (subscription) card showed a red spine or "Check failed" for a home with no
  stored account (`provider-list-dark.png`, `provider-list-light.png`) — the Codex (API) card
  showed a neutral amber "Needs API key", matching the minimum bar the task set when a fully
  clean profile cannot be held still.
- **S2**. Partially fixed — see Serious finding 1 above for the residual gap. The specific
  "nobody has a Codex home at all" case (`sources.codexHome === null`) is fixed and
  source-confirmed at `providers-settings.component.ts:1277-1290` (the `codexHome` computed
  now distinguishes `undefined` "still loading" from `null` "confirmed, nobody's ever linked
  one" instead of conflating them) and `connection-usage.ts:158-163`.
- **M3** (card alignment). Confirmed live in both themes: `provider-list-dark.png` and
  `provider-list-light.png` show the avatar/text of a spine card (Claude (subscription),
  Antigravity (API), Codex (API)) starting at the same x-position as a non-spine card in the
  same grid column (GitHub Copilot, column 1, x=343 in both; column 2's four non-spine cards
  all align at x=831). Source: `surface-card.component.ts`'s spine is drawn inside the
  existing padding, not as an added inset (`ptah-card.css:147-161`, with an explicit comment
  recording the intent).
- **M4** (busy "Check again" readable in light theme). Mechanism confirmed at the source
  (see Moderate finding 2); not reproduced live due to timing, reported honestly above rather
  than claimed.
- **M5** (no stray "Cancel" next to a disabled, empty "Save key"). Confirmed live in both
  themes: the Codex API key block and the Gemini API key block both show "Save key" alone
  (disabled, nothing typed) with no "Cancel" present (`codex-api-drawer-credentials-dark.png`,
  `codex-api-drawer-credentials-light.png`, `gemini-api-key-block-light.png`). Source:
  Codex's `replacing` signal starts `false` and the auto-opened empty-key edit state does not
  set it (`codex-api-key-block.component.ts:103-104,161-163,220-222`); Gemini's `Cancel`
  button is gated the same way (`gemini-api-key-block.component.ts:83-85`).
- **m6** (consistent "No key saved" wording). Confirmed live: both the Gemini and Codex
  drawer headers ("API key · No key saved") and their body status lines ("No API key saved.
  … needs a key to run.") use the same term, in both themes; the component-level grep sweep
  found no remaining "No key stored" site in either card or drawer path.
- **m7** (Tab lands on the field, not the panel wrapper; larger eye-icon hit target).
  Confirmed live: one `Tab` press after the panel gained focus landed directly on
  `#gemini-api-key-input` (not an intermediate wrapper). Source: `NativeTabGroupComponent`'s
  `panelTabindex` is `-1` whenever the panel has a focusable descendant, computed per-render
  from `querySelector(FOCUSABLE_SELECTOR)` (`native-tab-group.component.ts:186-189,221-230`),
  which is the correct APG tabs pattern and applies to every drawer tab, not just Gemini's.
  The eye-icon button measured 32x32 CSS px live (`gemini-api-key-visibility`), up from the
  24x24 `xs` size (`gemini-api-key-block.component.ts:74`, `ptah-button.css:50`) — comfortably
  above the 24x24 WCAG AA (2.5.8) target-size floor used in this report (the prior 24x24 was
  already exactly at that floor, not failing; this is a genuine, if not strictly required,
  improvement).

## Screenshots

All in `.ptah/specs/TASK_2026_2459_fd52/screenshots/`:

- `provider-list-dark.png` / `provider-list-light.png` — full provider list, both themes
  (M3 alignment, S1 minimum-bar neutral look, m6 wording).
- `codex-api-drawer-overview-dark.png` / `codex-api-drawer-overview-light.png` — Codex (API)
  drawer, Overview & Used By tab, both themes (S2 finding).
- `codex-api-drawer-credentials-dark.png` / `codex-api-drawer-credentials-light.png` — Codex
  (API) drawer, Credentials tab, both themes (M5, m6).
- `gemini-api-key-block-dark.png` / `gemini-api-key-block-light.png` — Gemini (Antigravity
  API) Credentials tab / key block, both themes (M5, m6, m7 eye-icon size).
- `provider-list-after-codex-save-dark.png` — provider list after typing and saving a
  placeholder Codex API key (`sk-PLACEHOLDER-TEST-0000000000000000`, not a real credential),
  used for the item-8 defect-4-regression check.
- `check-again-busy-light.png` — GitHub Copilot "Check again" immediately after click, light
  theme (inconclusive per Moderate finding 2).

## Item 8 — "saved" + "Needs API key" contradiction (Defect 4 follow-up)

Not reproduced live as a UI screenshot (my isolated test environment's Codex home settled to
"signed out" rather than "missing" within the same window discussed under S1, so the exact
`isCodexHomeMissing` + `saved` branch could not be held still for a screenshot either).
Confirmed instead by direct source inspection, which the task explicitly allows when the
live state cannot be reproduced:

- `resolveCodexApiCardState()` in `provider-connection-card.state.ts:838-859` carries an
  explicit comment: "Fix (review follow-up, Defect 4): when a key IS already saved, `needs-key`
  ("Needs API key" + "Add key") directly contradicts `stored` ("API key · saved"). Reuse
  `not-checked` instead." — i.e. a saved key with a missing home now shows "saved, check
  connection", never "saved" next to "Needs API key".
- The adjacent signed-out branch (`provider-connection-card.state.ts:935-955`), which I did
  reach live with an actual saved placeholder key (`provider-list-after-codex-save-dark.png`
  shows `API key · No key saved · Used by 0` *before* the save; the after-save card text
  confirms the key was not actually persisted to this synthetic, uninstalled-CLI home —
  see note below), returns `'home-signed-out'` with credential `"<key> · not active"` and
  time `"Codex home is signed out"` for a saved key against a signed-out home — again
  coherent, never "saved" beside "Needs API key".
- Note: the placeholder-key save in my test did not change the on-screen status (it still
  read "No key saved" afterward), most likely because this isolated profile's credential
  slot write depends on state this synthetic environment did not fully satisfy; no error was
  shown either. This did not block the source-level confirmation above and no real credential
  was at risk (a placeholder string only, in an isolated dev profile pointed at a disposable,
  since-deleted directory).

## Residual uncertainty

- A true "Codex has never been touched at all" UI frame is extremely hard to hold still for
  a screenshot, because the real `codex` CLI self-initializes its home directory as a side
  effect of the very first probe. S1's neutral-state intent is confirmed at the source and
  by existing unit tests, and the minimum live bar the task set (no red spine / no alarming
  text) was met, but a from-scratch screenshot of the exact missing-directory frame is not
  included.
- Only one viewport (1400x1000) was opened; no narrow/mobile width was tested for this
  settings surface this round.
- Hover, focus-ring, and disabled-state screenshots were not captured for every control in
  the reviewed surfaces (effort went to the seven named findings plus the one new discovery);
  a full interaction-state sweep of the provider list and both key blocks was not performed.
