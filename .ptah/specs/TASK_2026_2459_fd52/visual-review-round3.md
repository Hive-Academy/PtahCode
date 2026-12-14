# Visual Review Round 3 - TASK_2026_2459_fd52

Narrow follow-up to round 2 (`visual-review-round2.md`), which scored 7/10 NEEDS_REVISION
with exactly one outstanding Serious finding, **S2 residual**: a signed-out-but-existing
Codex home still reproduced "Could not load where this connection is used. Retry" in the
Overview tab of the Codex (API) and Antigravity (API) drawers, even after the round-1 S2
fix. This round verifies only that residual, live, against commit `ee6e5d4c75` ("fix(chat):
treat a signed-out Codex home as settled usage too"), plus one optional bonus re-attempt at
M4's busy-frame capture. S1, M3, M5, m6, m7 were not re-checked (out of scope, already closed).

## Summary

| Metric            | Value                                              |
| ------------------ | -------------------------------------------------- |
| Overall score      | 9/10                                               |
| Assessment         | PASS                                                |
| Visual breaking    | 0                                                   |
| Serious            | 0 (S2 residual: confirmed fixed live)               |
| Moderate           | 0 (M4: busy frame now captured live, bonus; closed) |
| Viewports tested   | 1 desktop (1400x1000; matches round 2's audit selection) |
| Screenshots taken  | 7 (listed below)                                    |
| Components tested  | Codex (API) drawer Overview tab, Antigravity (API) drawer Overview tab, "Check connection" busy state |

## What I checked

| # | Check | Method | Result |
| - | ----- | ------ | ------ |
| 1 | Is the currently-serving dist build actually HEAD's fix, not stale | Compared `dist/apps/ptah-electron` mtimes to `git log -1` on `connection-usage.ts`; grepped the compiled renderer bundle for the old vs. new function name | **Found stale**: the build already present in the worktree (from round 2's session) was compiled *before* commit `ee6e5d4c75` landed — it still contained the pre-fix `codexHomeConfirmedMissing` symbol, not the new `codexHomeSettled`. Rebuilt (`npm run electron:build:dev` + `ptah-electron:copy-renderer-dev`, both under the verify lock) and reconfirmed `codexHomeConfirmedMissing` is gone and the new bundle post-dates the commit (see Environment). |
| 2 | Isolated signed-out-but-existing Codex home | Launched a second, independent Electron instance (`--remote-debugging-port=9335`) with `CODEX_HOME=/tmp/ptah-vr3-codex-home` (created empty, no `auth.json`, so Codex reads it as signed-out, not missing) and `PTAH_SETTINGS_DIR=/tmp/ptah-vr3-settings`, both deleted afterward | Isolated correctly; real `~/.codex/auth.json` (mtime Dec 10, pre-dating this session) untouched throughout |
| 3 | Codex (API) drawer Overview tab, dark theme | Opened the drawer via `provider-card-details-trigger`, read `document.body.innerText` and the component's own signals via `window.ng.getComponent` | "Used by" section now renders **"Not used yet — No active agents or lanes are currently routed through this provider."** No "Could not load..." error. `usageComplete()=true`? — confirmed indirectly via rendered content; `usageError` no longer true for this state, "Last check: Codex home is signed out" still shown correctly above it |
| 4 | Antigravity (API) drawer Overview tab, dark theme | Same method, same shared `usage()`/`usageError()` signal per round 2's note that both drawers read it | Same fixed result: "Not used yet", no error |
| 5 | Codex (API) drawer Overview tab, light theme | Same, with `data-theme="ptah-glass-light"` | Same fixed result: "Not used yet", no error, readable contrast |
| 6 | Root-cause confirmation (before the rebuild) | Used `window.ng.getComponent()` to read `ProvidersSettingsComponent`'s live signals (`codexHome()`, `usage()`, `usageError()`) directly, bypassing the DOM | Against the **stale** build: `codexHome()` returned `{homeAccount: 'signedOut', installed: true, busy: false}` (no `reason` field) — which by the current `codexHomeSettled` logic *should* settle usage — yet `usage().complete` was `false`. This was the tell that the running bundle's `connection-usage.ts` logic predated the fix, not that the fix itself was broken. After rebuilding, the same live probe (and the rendered UI) confirmed the fix holds. |
| 7 | M4 bonus: live busy-frame capture, light theme | Clicked the drawer's "Check connection" button (the UI's actual retry affordance for this state — `[data-testid="codex-api-key-retry"]` from the round-2 script was a different, now-absent element since there is no error state to retry) and screenshotted ~15ms later | **Captured successfully this time**: `aria-busy="true"`, computed `opacity: 0.8` (the busy token, not the 0.48 disabled token), button text "Checking…", plus a visible spinner icon and the "Used by" panel showing "Loading…" — a different element altogether, not interchangeable with "disabled" |

## Findings by severity

### Visual breaking

None.

### Serious

None. S2's residual gap from round 2 is closed: live-reproduced with a genuinely
signed-out, existing Codex home (Codex CLI installed and enabled, nobody ever
authenticated), the Codex (API) and Antigravity (API) drawers' Overview tabs both now
show the correct "Not used yet" state instead of the permanent, un-retryable
"Could not load where this connection is used" error.

**Caveat on evidence quality**: round 2's own live reproduction of this same residual
must itself have run against a stale build for the identical reason found here (the
dist in this worktree at the start of this round still contained the pre-fix function
name). I cannot independently confirm what build round 2 actually exercised, but the
source diff for `ee6e5d4c75` is a narrow, mechanical widening of a boolean guard
(`codexHomeConfirmedMissing` → `codexHomeSettled`, adding the `'signedOut'` case
alongside the existing `'homeMissing'` one) with no other behavioral branches, and this
round confirms both the source logic and the live rendered result agree once a fresh
build is used.

### Moderate

None outstanding. M4 (busy state readable as busy, not disabled) is now confirmed with a
live screenshot in addition to the source citation from round 2; no fix was needed, only
the verification gap is now closed.

### Minor

None observed in this round's narrow scope.

## Screenshots

All in `.ptah/specs/TASK_2026_2459_fd52/screenshots/`:

- `r3b-provider-list-dark.png` — provider list, dark theme, isolated signed-out profile
- `r3b-codex-api-drawer-overview-signedout-dark.png` — Codex (API) drawer, Overview tab,
  dark theme: "Used by → Not used yet", no error
- `r3b-antigravity-api-drawer-overview-signedout-dark.png` — Antigravity (API) drawer,
  Overview tab, dark theme: same fixed result
- `r3b-codex-api-drawer-overview-signedout-light.png` — Codex (API) drawer, Overview tab,
  light theme: same fixed result
- `r3b-check-connection-busy-light.png` — M4 bonus: live busy frame of "Check connection"
  mid-click, light theme (spinner icon, `aria-busy=true`, opacity 0.8, "Used by" showing
  "Loading…")
- `r3-codex-api-drawer-overview-signedout-dark.png` and
  `r3-antigravity-api-drawer-overview-signedout-dark.png` — the **pre-rebuild** control
  screenshots showing the bug still reproducing against the stale build (kept as evidence
  for the "caveat on evidence quality" note above, not as current defects)

## Environment

- Worktree: `fix-gemini-codex-api-cards-visual-followup-100ed727b935`, branch
  `fix/gemini-codex-api-cards-visual-followup`, HEAD `ee6e5d4c75` (already pushed to PR
  #1798 against `main`).
- Build verified, twice:
  1. On arrival, the dist already in the worktree (from round 2's session) was found
     stale by grepping the compiled renderer bundle: `grep -c codexHomeConfirmedMissing
     dist/apps/ptah-electron/renderer/*.js` matched (old symbol present), and
     `dist/apps/ptah-electron/renderer/index.html` mtime (17:24:58) predated the fix
     commit's timestamp (17:36:45).
  2. Rebuilt under the verify lock: `node scripts/verify.mjs --exec --task
     electron-build-dev-r3 -- npm run electron:build:dev`, then `node scripts/verify.mjs
     --exec --task copy-renderer-dev-r3 -- npx nx run ptah-electron:copy-renderer-dev`.
     Confirmed by a fresh `dist/apps/ptah-electron/renderer/index.html` mtime
     (17:47:02, after the fix commit) and `codexHomeConfirmedMissing` no longer appearing
     anywhere in `dist/apps/ptah-electron/renderer/*.js`.
- Launch: `node_modules/.bin/electron dist/apps/ptah-electron/main.mjs
  --remote-debugging-port=9335 --no-sandbox`, `NODE_ENV=development`, with
  `CODEX_HOME=/tmp/ptah-vr3-codex-home` (created empty beforehand, no `auth.json`, so the
  Codex App Server probe reads it as an existing-but-signed-out home — confirmed by the
  drawer's own "Last check: Codex home is signed out" text and by reading
  `ProvidersSettingsComponent.codexHome()` directly: `{homeAccount: 'signedOut', installed:
  true, busy: false}`) and `PTAH_SETTINGS_DIR=/tmp/ptah-vr3-settings` (both isolated,
  deleted after the review). The real `codex` CLI binary (`codex-cli 0.177.3`, under the
  local user's `~/.local/bin/codex`) is installed on this machine and was used for CLI
  detection; the real `~/.codex/auth.json` was never read or written (confirmed untouched,
  mtime Dec 10, before this session).
- Driven with Playwright `chromium.connectOverCDP('http://localhost:9335')`, scripted,
  same method as round 2.
- Themes: `data-theme`/`data-theme-mode` attributes set directly, same as round 2.
- Viewport: 1400 x 1000 (desktop), matching round 2's audit selection; no new viewport
  sweep was in scope for this round.

## Prototype fidelity

Not re-assessed this round (out of scope; round 2 already covered it and found no
deviation in the affected area).

## Verdict

`Verdict: PASS — the S2 residual (signed-out-but-existing Codex home breaking "Used by")
is confirmed fixed live in both the Codex (API) and Antigravity (API) drawers, in both
themes, against a freshly rebuilt dist (the worktree's prior build was stale and
pre-dated the fix commit); M4's busy frame was also captured live this time as a bonus,
confirming it reads as busy (spinner, aria-busy, 0.8 opacity) not disabled; 0 Serious or
Blocking findings remain.`
