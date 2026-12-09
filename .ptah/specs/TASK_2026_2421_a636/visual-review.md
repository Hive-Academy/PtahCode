VERDICT: ISSUES

# Visual review - TASK_2026_2421_a636 (CLI onboarding guide)

Status: BEFORE (main checkout) and AFTER (worktree dev build) both captured. One Serious defect (first load shows "Could not check" for three cards until Re-check). No Blocking defect.

## Environment

- BEFORE: main checkout `C:\projects\PtahCode`, port 9333, renderer built 2026-12-06.
- AFTER: worktree `C:\projects\PtahCode\.claude-worktrees\cli-onboarding-guide`, fresh dev build, launched with `node apps/ptah-electron/scripts/launch.js --remote-debugging-port=9334 <worktree>`, driven over CDP (playwright-core). One Electron instance. Closed at the end (no process on port 9334 remains).
- Window 629x735 in both passes (narrow layout only; other widths NOT tested). Dark = `ptah-glass`, light = `ptah-glass-light`.
- Machine state: Claude Code and Codex installed and signed in; Kimi installed (v2.8.1); Copilot not installed; Antigravity installed (`agy` on PATH, sign-in "not verified"); Cursor not installed.
- Navigation (same as BEFORE): top bar Setup -> "Review your connection and settings" -> Get ready. Settings -> Providers -> Connect provider -> GitHub Copilot -> Continue (wizard step 2 of 5, Credential).
- Hard rules kept: no "Install for me", "Sign in", "Use a terminal instead", "Use <provider>" or Continue-on-main-connection click. Only Re-check, Cancel, `<details>` toggles, radio selection, Tab focus and wizard Continue (provider choice step) were used. No source edit, no git, no rebuild.

## Screenshots (all under `screenshots/`)

| Screen | BEFORE | AFTER |
| --- | --- | --- |
| Get ready, top (dark / light) | `before-ready-dark.png`, `before-ready-light.png` (+ `-full`) | `after-ready-dark.png`, `after-ready-light.png` (+ `-full`; both only show the viewport because the shell scrolls internally) |
| Provider cards, each (dark / light) | none (only Claude Code card existed) | `after-ready-claude-*`, `after-ready-codex-*`, `after-ready-antigravity-*`, `after-ready-copilot-*`, `after-ready-kimi-*` (`-dark.png` / `-light.png`) |
| Missing card (Copilot) expanded (dark / light) | none | `after-ready-copilot-help-viewport-dark.png`, `after-ready-copilot-help-viewport-light.png`. `after-ready-copilot-missing-help-*.png` are clipped by the scroller; use the viewport pair. |
| Keyboard focus on "Install for me" | none | `after-ready-focus-installforme-light.png` |
| Selecting Copilot / Kimi as main connection | none (only 2 options on main) | `after-ready-select-copilot-cli-*`, `after-ready-select-copilot-lower-*`, `after-ready-select-kimi-cli-*`, `after-ready-select-kimi-lower-*` |
| Wizard Credential step, Copilot (dark / light) | `before-wizard-copilot-dark.png`, `before-wizard-copilot-light.png` (+ `-full`) | `after-wizard-copilot-dark.png`, `after-wizard-copilot-light.png` (+ `-full`) |

Signed-out card close-up: NOT captured. No CLI on this machine is signed out (Antigravity shows "Not verified", the others are ready or missing). The signed-out and Codex in-app sign-in layouts were not rendered; see "Could not check".

## Checks

| Check | Result |
| --- | --- |
| All 5 cards render (Claude Code, Codex, Antigravity, Copilot, Kimi) | Pass. All five `ready-<id>-panel` sections render; the connection list shows five radio choices (BEFORE had two). |
| Readable in dark and light | Pass. Text, chips, code rows, links and the primary button are legible in both themes (viewed: Copilot expanded, wizard, select shots, Antigravity and Copilot panels). |
| Overflow / clipping | Pass at 629px. Scripted scan of every panel and of the wizard dialog found no element wider than its box; the long command rows fit. |
| Buttons labelled | Pass. "Install for me", "How to install", "Re-check", and every copy button has an `aria-label` ("Copy macOS and Linux (Terminal) command", etc.). |
| Keyboard focusable | Pass. Tab order in the Copilot card: Install for me, 4 copy buttons, official guide link, Troubleshooting, Re-check. Each stop has a 2px solid outline (rgb(110,74,0) in light). |
| Install log area aria-live | Source-verified only: `cli-setup-guide.component.ts:88` has `aria-live="polite"`, and the status lines use `role="status"` (lines 83, 139). The log area exists only while an install runs, which I may not start, so it was not rendered. |
| Codex shows in-app sign-in as primary | Source-verified only: `provider-panel.component.ts` (~line 332-360) renders `ptah-codex-sign-in-block` first and the CLI guide below it. Codex is signed in here, so the block is hidden and was not rendered. |
| "Install for me" present for a missing CLI with a native installer | Pass. Copilot (missing): primary button "Install for me" (100x32) in the Get ready card (inside "Help with GitHub Copilot") and in the wizard Credential step. |
| Select Copilot, then Kimi as main (selection only) | Works, with caveats. Each radio selection opens a confirm panel: "Use <provider> as your main connection? This ends running chat sessions in this workspace. Saved to: This workspace." with "Use <provider>" and "Cancel". Nothing is saved until "Use ..." is pressed, so Claude Code stays "Main connection" and the other cards keep "Not your main connection". I did not press "Use ..." (it would change the user's setting and end sessions) and did not press Continue. I pressed Cancel at the end. Continue after a confirmed selection is therefore NOT verified. The first Copilot selection briefly showed a status "Where to save is not loaded yet. You cannot change the connection until it loads." (see defect 3). |
| Wizard Copilot step | Pass. BEFORE had one sentence and a clipped "C" pill. AFTER shows the install guide, 4 copy rows, docs link, Troubleshooting, "Check again", and a disabled Continue until the CLI is found. No clipped or truncated button. This resolves the BEFORE minor item. |
| Target size | Copy buttons render 20x20 in the Get ready card (28x28 class `h-7 w-7` in the wizard). Passes WCAG 2.5.8 through the spacing exception (rows are far apart); noted as defect 5. |

## Defects

1. [Serious] First load shows "Could not check" for Antigravity, Copilot and Kimi. On opening Get ready the three new cards showed the chip "Could not check", Installed "Unknown", and "Ptah could not ask this computer about <name>." with a "Help with <name>" disclosure. It stayed that way for over 40 s with no user action. Pressing Re-check immediately fixed it (Antigravity "Not verified", Copilot "Not installed", Kimi "Ready"). The host log shows detection ran at startup and found Kimi, so the data existed. A first-time user would see a failure on a healthy machine. Component: `libs/frontend/onboarding/src/lib/ready/provider-readiness.store.ts` (`sessionReadiness`, `recheckProviderSessions`, and the initial load of `auth.providerSessionRow`). Fix: run `recheckProviderSessions(true)` (or `auth.refreshAuthStatus()`) once on store start, and map a missing row while `authLoaded` is true and no read failed to the "checking" state, not "error". The derive function is `provider-readiness.derive.ts` (`deriveProviderSessionReadiness`). Screenshot: `after-ready-antigravity-*`/`-copilot-*`/`-kimi-*` were taken after Re-check; the failing state is visible in my Get ready capture text only, so re-capture it after the fix.
2. [Moderate] In the "Could not check" state the card says "Ptah could not ask this computer ..." while the help block shows only "Help with <name>" and no Re-check button inside the card (`provider-panel.component.ts`, `view().state === 'error'` block shows "Press Re-check" but the Re-check button is at the page bottom, below five cards). Fix: add a per-card "Re-check" button in the error block (`data-testid="ready-error-block"`).
3. [Moderate] Selecting a provider radio can show "Where to save is not loaded yet. You cannot change the connection until it loads." as a status on the first attempt, while the radio still appears selected (Claude Code radio is unchecked and Copilot checked, but Claude is still "Main connection"). The radio and the saved state disagree until the confirm panel appears a few seconds later. Component: `libs/frontend/onboarding/src/lib/ready/connection-choice.component.ts` and `connection-choice.store.ts`. Fix: disable the radios until the save scope has loaded, or keep the radio on the saved provider until the user confirms.
4. [Minor] The polite live region keeps announcing "Kimi Code is ready." while Copilot is selected, and the confirm panel ("Use Copilot as your main connection?") has no `role`/live announcement. Component: `connection-choice.component.ts`. Fix: give the confirm panel `role="group"` with `aria-labelledby` on its question, and move focus to it on open.
5. [Minor] Copy icon buttons are 20x20 in the Get ready cards (24 minimum in the AA criterion is met only through the spacing exception). Component: `libs/frontend/onboarding/src/lib/ready/command-copy-row.component.ts`. Fix: use the same `h-7 w-7` size as the wizard rows.
6. [Minor] Settings -> Providers lists Antigravity as "Not checked" while the lanes table, one screen down, lists it as "Installed", and Get ready says "Not verified / agy is on your PATH". Three wordings for one fact. Component: `libs/frontend/chat/src/lib/settings/providers/` provider connection row. Fix: share one label for "installed, sign-in not verified".
7. [Minor] Wizard Credential step: the intro line ("Install the Copilot CLI. Launch `copilot` ... then choose Check again.") sits flush left with less inset than the step header and the guide text below it. Component: `libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.ts`. Fix: apply the same horizontal padding to the intro paragraph.

## Could not check

- Signed-out card layout, Codex in-app sign-in as primary, and the running install log area (no CLI is signed out here; installers must not run).
- Continue after confirming Copilot or Kimi as main connection (would change user settings).
- Widths other than 629px; the "slow", "stale" and "installing" states.

## First-load re-capture (after 3827b8486b)

- Build: dist main.mjs 20:22, renderer 20:27, both after commit 3827b8486b (20:21). Launched with `--remote-debugging-port=9339`, driven over CDP (playwright-core). No install, sign-in or settings control was clicked.
- Screenshots: `screenshots/after-firstload-fix-early.png` (about 0.4 s after opening Get ready) and `screenshots/after-firstload-fix-settled.png` (about 10.7 s).
- Early (0.4 s): Claude Code "Checking" (Installed, Signed in rows also "Checking"); Codex "Ready"; Antigravity "Could not check"; GitHub Copilot "Could not check"; Kimi Code "Could not check".
- Settled (10.7 s): Claude Code "Ready" (signed in); Codex "Ready" (0.172.0); Antigravity, GitHub Copilot and Kimi Code still "Could not check" ("Ptah could not ask this computer about <name>.").
- Result: FAIL. The three provider-session cards show "Could not check" from first paint and never move to a real state without a manual Re-check. They never show "Checking". The first-load defect (Serious) is not fixed in this build.

## Cold-start re-capture (after d0e1764246)

- Build: commit d0e1764246 at 20:49:25; dist main.mjs 20:49:52, renderer index.html 20:54:10 (both newer). Fresh cold launch with `--remote-debugging-port=9340` (9339 showed a stale listener entry, so 9340 was used), driven over CDP (playwright-core). Path: top bar Setup -> "Review your connection and settings" -> Get ready, about 25 s after process start. Only navigation clicks; no Re-check, Install for me, Sign in or settings control was used.
- Screenshots: `screenshots/after-coldstart-fix-early.png` (0.4 s after Get ready opened), `screenshots/after-coldstart-fix-6s.png` (6.4 s), `screenshots/after-coldstart-fix-settled.png` (15.3 s).

| Card | 0.4 s (early) | 6.4 s | 15.3 s (settled) |
| --- | --- | --- | --- |
| Claude Code | Checking | Ready | Ready |
| Codex | Ready | Ready | Ready |
| Antigravity | Checking | Not verified (agy on PATH) | Not verified |
| GitHub Copilot | Checking | Not installed (How to install) | Not installed |
| Kimi Code | Checking | Ready (kimi 2.8.1, signed in) | Ready |

- "Could not check" appeared in none of the three captures. The transition from Checking to a real state happened before 6.4 s; the 6 s capture was already settled, so the exact moment is not recorded.
- Verdict: PASS. The first-load defect (Serious) is fixed in this build.
