# Code review UI fixes - TASK_2026_2458_c54c (P1 remote browser access)

Source: `code-review-ui.md` (12 findings). This round fixed all 12 findings in the allowed UI files.
No finding was rejected. One backend follow-up is open (finding 1, see "Backend follow-up").

Abbreviations: B9 = `libs/frontend/chat/src/lib/settings/advanced/remote-access/`,
B8 = `apps/ptah-electron/src/assets/remote-access/`, BS = `apps/ptah-electron/src/remote-access/browser/`.

## Finding → fix → test

| # | Finding | Fix (file:line) | Regression test |
| --- | --- | --- | --- |
| 1 | A failed replacement leaves a usable code with no Cancel | B9 `remote-access-pairing-panel.component.ts:465-492`: after a failed create reply, or no reply (the panel calls `store.refresh()` first), the panel reads the host status. If `pairing.state === 'active'`, it shows P1H with "Cancel code". It shows P7 only when no code is active. | B9 `remote-access-pairing-panel.component.spec.ts:159` (`check-unknown` and no reply: P1H, no Close button, Cancel code calls `cancelPairingCode`) |
| 2 | The manual trust checkbox survives a withdrawal or a clear | B9 `remote-access-section.component.ts:596-602` (a change of host `origin`/`exclusiveConfirmed` resets the draft through `resetAddressDraft`, `:669`), `:507-509` (a successful save unchecks the box), `:424-425` (withdraw/clear unchecks the box before the RPC) | B9 `remote-access-section.component.spec.ts:517`: one mounted section, S4 → S5 → withdraw → S4 (box unchecked, Confirm disabled) → S5 → clear (field empty, box unchecked) |
| 3 | An out-of-date removal command can come back | B9 `remote-access-section.component.ts:520-525` (the reply is dropped if the status revision changed or the state is no longer S5), `:628,:638` (a reply older than the current revision gives no offer), `:186-195` `shownOffer` (shown only in S5, not in edit mode, and not when it is older than the status), `remote-access-section.component.html:304` | B9 `remote-access-section.component.spec.ts:413` (newer S5 push before the R1 reply), `:431` (S10C push before the R1 reply) |
| 4 | A late create reply can show an ended code again | B9 `remote-access-pairing-panel.component.ts:437-443,494-515` (end pushes during P0 are recorded; a host-wide end or a status that already ended this issuance, matched by `expiresAt`, is classified before the plaintext is set), `:524-531` (one late `cancelled` push of the replaced code is ignored), `:570-575` (a terminal status for another `expiresAt` is about the replaced code and is ignored), `:584-585` (the host report of the shown code ends that wait) | B9 `remote-access-pairing-panel.component.spec.ts:175` (consumed end and status arrive before the deferred reply: P5, code never shown), `:196` (late `cancelled` push and `canceled/replaced` status of the old code keep the new code) |
| 5 | Opening S13 cancels pairing | B9 `remote-access-section.component.ts:229-232`: `showDevices` no longer hides during S13, so U2 stays mounted with its code. Only "Turn off and sign out" closes the panel (`confirmOff`). | B9 `remote-access-section.component.spec.ts:191` (Cancel and Escape: code stays, one create call, no cancel call) |
| 6 | Real suspended status shows as setup in progress | B9 `remote-access-view.ts:133-135`: `local-only` with `newConnectionsPaused` is S10, after the conflict check (S10C wins). The tailnet URL is null in the host shape. Fixture `testing/remote-access-status.fixture.ts:40-50` `suspendedStatus()` uses the host shape. | B9 `remote-access-view.spec.ts:21-23` (host shape → S10, conflict → S10C); `remote-access-section.component.spec.ts:181` (host shape: "Suspended", S10 alert, no tailnet block, no manual steps) |
| 7 | An established connection counts as a failed upgrade | B8 `bridge.js:531-540` (the close handler captures `authed` before `onClose` clears it), `:576-577` (a close of a working connection resets the run), `:753` (a session 200 counts only after a socket that never got `auth:ok`), `:605-624` (session check only for 1001/1005/1006 or a close before `auth:ok`; an authenticated close with another code reconnects with backoff) | BS `bridge.spec.ts:492` (working connection + 5 failed upgrades = 6 sockets before O3), `:508` (authenticated 1000: no session check) |
| 8 | A stalled retry can bypass the ten-minute limit | B8 `bridge.js:270-273,632-669`: a separate outage timer starts with the outage, aborts the session check, drops the socket, and shows O4 at minute ten. Late callbacks are ignored (`settle`, `:690-698`; `stopped`). It is cleared on success (`resetRetryState`), terminal stop, `/pair`, reload and Retry. The session timeout stays armed while a 401 body is read (`:735-748`). B8 `pair.js:265-279,293-308`: the U3 timeout stays armed while the 200 body is read; a stalled body releases the form into F10. | BS `bridge.spec.ts:518` (silent socket after a retry → O4 at minute ten, late close ignored), `:538` (stalled 401 body → O4, token kept); BS `pair.spec.ts:327` (stalled 200 body → F10, form enabled, no token, no navigation) |
| 9 | An old tab can delete a newly paired token | B8 `bridge.js:543-560`: `onUnauthorized(reason, attemptedToken)` gets the token of the failed socket or session check. If storage now holds a different token, the bridge keeps it and connects again with it. It deletes only the token that failed. | BS `bridge.spec.ts:623` (late 4401), `:635` (late session 401) with shared storage |
| 10 | Keyboard focus is lost when confirmations close | B9 `remote-access-section.component.ts:86-94` `CONFIRM_OPENER`, `:388-393` (Cancel/Escape focus the new opener), `:404` (after sign-out), `:412` (address field after "Change and sign out"), `:429` (after withdraw/clear), `focusIfLost` (moves focus only if it fell to the body). `remote-access-section.component.html:73,175,413,498-500,549` add `data-focus-key`. | B9 `remote-access-section.component.spec.ts:461` (change, withdraw, clear: Cancel and Escape), `:478` (address field focus), `:498` (sign-out: Cancel, Escape, confirm) |
| 11 | P6 can stay paused after a resume | B9 `remote-access-section.component.html:531-532`: the Devices row shows "Resume pairing" only while U2 is closed, so one Resume action shows. B9 `remote-access-pairing-panel.component.ts:553-557`: in P6, a status with `pause === null` (resumed elsewhere or expired, as `statusView` clears it) closes the panel. | B9 `remote-access-pairing-panel.component.spec.ts:214`; `remote-access-section.component.spec.ts:223` (one Resume, P6 closes when the pause ends) |
| 12 | The accessible code text is selectable | B9 `remote-access-pairing-panel.component.ts:91-95,167-170`: the row is `role="img"` with `aria-label` = spelled code (design 4.2 "`aria-label` spells it"). No sr-only text remains. `user-select: none` is on the whole row and on the code. | B9 `remote-access-pairing-panel.component.spec.ts:135` (row and code CSS), `:141` (row has only the hidden visual code as text and an accessible name; the spelled text is not in the DOM text) |

## Rejected findings

None.

## Backend follow-up (not done in this lane)

- Finding 1, host side: `libs/backend/remote-access/src/lib/service/remote-access-status.ts` `issue()`
  cancels the previous code only when it reaches `issue()`. A replacement that fails before it
  (`check-unknown`, `not-exclusive`) leaves the old code active. The UI now shows P1H with
  "Cancel code" in that case. For an atomic guarantee, the host must cancel the previous code
  when a create request starts, or invalidate it in the same step. This lane did not edit
  `libs/backend/**`.

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Correlate one code issuance by `expiresAt` | Add an issuance ID to the contract (backend + shared change); use `expiresAt` | `remote-access-status.ts` `end()` keeps `expiresAt` on `canceled/locked/expired/consumed`; no ID field in `RemoteAccessStatusView` | Yes |
| An authenticated close with a non-table, non-ambiguous code (for example 1000) reconnects with backoff, with no session check | Session check; reconnect; stop | R-P1-24 (task-description.md about lines 1010-1016) limits the session check to ambiguous cases; design 6.2 has no row for it | Yes |
| P6 closes (not a new state) when the pause ends | Close; go to P0 | A successful panel Resume already closes the panel (`resume()`) | Yes |
| The S13 confirm keeps the Devices row and U2 | Hide the row; keep it | design-spec.md 3.1 item 6 / line 32 (Devices row shows "whenever the switch is on, in every on state"); 4.1 (only Cancel/Done/confirmed disable end the code) | Yes |

## Verification (focused, each under `node scripts/verify.mjs --exec`)

- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`: pass.
- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath`
  pairing panel, section and view specs: 3 suites, 115 tests pass.
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath`
  `bridge.spec.ts pair.spec.ts asset-parity.spec.ts`: 3 suites, 85 tests pass.
- `npx eslint` on all 12 changed files: pass, no output.
- This lane did not run the tests against the code before the fix, because the rules do not let it run git. Each new test
  checks the behavior that the finding describes. By code reading, each test fails with the code
  before the fix.
- The coordinator must run the template compile
  (`npm run verify -- -t typecheck-templates -p ptah-extension-webview`), because both component templates changed.
- Not changed: `vscode.service.ts`, `electron-shell.component.ts`, the toast spec, `advanced-settings.component.ts`.
- Not verified at runtime: rendered Electron UI, selection behavior in Chromium, focus with a real screen reader.

## Changed files

- B9 `remote-access-pairing-panel.component.ts`, `remote-access-pairing-panel.component.spec.ts`
- B9 `remote-access-section.component.ts`, `remote-access-section.component.html`, `remote-access-section.component.spec.ts`
- B9 `remote-access-view.ts`, `remote-access-view.spec.ts`, `testing/remote-access-status.fixture.ts`
- B8 `bridge.js`, `pair.js`
- BS `bridge.spec.ts`, `pair.spec.ts`
