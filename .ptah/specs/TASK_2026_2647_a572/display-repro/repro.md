# Display repro: remote browser client (TASK_2026_2647)

## Method

- Spec: `apps/ptah-electron-e2e/src/remote-continuity/display-repro.measure.ts`.
- Command: `bash apps/ptah-electron-e2e/scripts/run-remote-continuity.sh display-repro.measure.ts`
  (bwrap and the verify lock). The config `testMatch: ['**/*.measure.ts']` selects the spec.
- Result of run 3: 1 passed (4.0 min). Raw JSON: line `DISPLAY_REPRO_RESULT` in
  `.ptah/tmp/display-repro.log`.
- Host: the built `dist/apps/ptah-electron`, temporary HOME, `PTAH_E2E=1`,
  `PTAH_E2E_REMOTE_PUSH=1`, remote access `local-only` on 127.0.0.1:47821. No Tailscale. No model calls.
- Seed (invented data only):
  - `docs/report.md`: a heading, a list, a relative image `img/chart.png` and an https image
    `https://example.com/badge.png`.
  - One artifact on disk in `<userData>/artifacts/<id>/metadata.json` and `<id>/1/index.html`.
    userData is `<tmp>/home/.config/Ptah Dev`.
  - One session "Display repro report link and artifact". Its last assistant message has the link
    `[docs/report.md](docs/report.md)` and a fenced block `ptah-ui display release`. Before that
    message, the turn has a `mcp__ptah__ptah_artifact_publish` tool call. Its result names the same artifact.
- Remote contexts: phone 390x844 (mobile, touch, DPR 3) and desktop 1280x800.
- Probe: an init script records the outbound `rpc:call` frames and the `rpc:response` messages
  (`success`, `error`, `errorCode`). The host side reads `BrowserWindow.getAllWindows()` before
  and after each action.

## Results

The same failure occurs at both sizes. Each Display action sends `displayWindow:open`.
The host refuses the call, and the page shows one error snackbar.

### Step 2. Click the docs/report.md link

- The link renders as `<a href="#" data-ptah-file-href="docs/report.md" class="ptah-file-link">`.
- Visible error (snackbar, `role="alert"`): **"Could not open the Display window."**
  The second label is "Session unavailable" (the screen cuts it to "Session u..."). The next line
  shows the workspace name. Screen reader text:
  "Attention needed: Could not open the Display window. in ptah-e2e-git-3Utgj9".
- Refused RPC: `displayWindow:open` → `success:false`, error **"This action works only on the desktop."**,
  errorCode **`HOST_ONLY`**.
- The file does not show in the remote page. No `file:viewContent` call occurs.
- Desktop window effect: none. BrowserWindow count stays 1 → 1.
- Screenshots: `2-link-phone.png`, `2-link-desktop.png` (before: `1-session-phone.png`,
  `1-session-desktop.png`).

### Step 3. Push `artifact:published` for the open tab

- Before the push, the page already shows the reply card "Invented release dashboard"
  (Open, Full screen). The card comes from the transcript publish tool call.
- After the push: the card stays. Its "Created" time changes to the push time. The page does not
  open an artifact view and shows no iframe. The page sends 2 RPC calls:
  - `settings:get` (key `display.autoOpenArtifacts`) → error **"This action is unavailable remotely."**,
    errorCode **`REMOTE_FORBIDDEN`**. The client then uses the default (auto-open on).
  - `displayWindow:open` (auto-open) → **"This action works only on the desktop."**, **`HOST_ONLY`**.
- Visible error: the same snackbar, **"Could not open the Display window."**
- Click **Open** on the card: `displayWindow:open` → `HOST_ONLY`. The page shows the same snackbar
  again and no iframe.
- Click **Full screen** (desktop size): `displayWindow:open` → `HOST_ONLY`. The page shows no
  viewer. At phone size, the snackbar covers the Full screen button and the click times out
  after 10 s.
- No `ptah-artifact:` URL loads in the remote page, so the console shows no error for that scheme.
- Desktop window effect: none. The BrowserWindow count stays 1.
- Screenshots: `3-push-phone.png`, `3-open-phone.png`, `3-fullscreen-phone.png`,
  `3-push-desktop.png`, `3-open-desktop.png`, `3-fullscreen-desktop.png`.

### Step 4. Click the ptah-ui display chip

- The fence renders inline ("Release checklist", stats Reviewers 2, Open items 3) with the chip
  "In display / Open in display".
- Click "Open in display": `displayWindow:open` → **"This action works only on the desktop."**,
  **`HOST_ONLY`**. The page shows the same snackbar ("Could not open the Display window.").
- Desktop window effect: none. The BrowserWindow count stays 1.
- Screenshots: `4-chip-phone.png`, `4-chip-desktop.png`.

### Step 5. Reload the remote page

- The reload restores the session and the same tab id.
- `artifacts:list` → `success:true`, `{"artifacts":[]}` at both sizes. The pushed record does not
  come back from the host. The seeded session is not live in `SessionLifecycleManager`, and the
  handler returns an empty list in that case.
- The reply card still shows, because the transcript tool result restores it, not
  `artifacts:list`. The page shows no error after the reload.
- Screenshots: `5-reload-phone.png`, `5-reload-desktop.png`.

### Step 6. Control: the Electron desktop window

- The window opened on onboarding. The spec clicked "back to chat", resized the window to 1280x860
  and opened the same session.
- Click docs/report.md: no RPC failure and no error. BrowserWindow count goes from 1 to 2
  (`renderer/index.html?ptahWindow=display`). The Display window shows "Display · 2" with
  tabs "Release checklist" and "report.md". The report renders ("Invented quarterly report",
  the list).
- Push `artifact:published` (desktop tab id): no RPC failure. The Display window shows
  "Display · 3" with an iframe `ptah-artifact://<id>/index.html`
  (`data-testid="artifact-viewer-frame"`). The seeded HTML renders. The card Open action works
  the same way.
- Screenshots: `6-session-electron.png`, `6-link-electron.png`, `6-link-display-window-0.png`,
  `6-push-electron.png`, `6-push-display-window-0.png`, `6-open-electron.png`,
  `6-open-display-window-0.png`.

## Summary of refused methods (remote client)

| Action | Method | error | errorCode |
| --- | --- | --- | --- |
| File link, card Open, card Full screen, chip, auto-open | `displayWindow:open` | This action works only on the desktop. | HOST_ONLY |
| Auto-open setting read on publish | `settings:get` | This action is unavailable remotely. | REMOTE_FORBIDDEN |

Visible text for each refusal: "Could not open the Display window." (snackbar, labelled
"Session unavailable").

## Limits of this repro

- Light theme: no screenshot. The probe found no button with a "theme" label or title.
  The spec did not open settings to change the theme.
- The host accepts one paired client ("already-paired"). The desktop size reuses the phone's
  stored pairing. Both sizes therefore use the same tab id.
- Remote access binds the fixed dev port 47821. This run waited 12 x 10 s for another
  isolated run to release the port. Two harness runs cannot overlap.
- The https image in report.md was rendered only in the Electron Display window. No check was
  made of its load result there.
