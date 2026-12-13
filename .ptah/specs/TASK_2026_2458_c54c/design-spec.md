# Design Specification - TASK_2026_2458_c54c (P1 remote access UI: U1 to U4)

Revision 3 (Gate 1.7 revise round 2, final). Source of requirements: `task-description.md` revision 3
(approved, the source of truth) and `decisions.md` D8. Review input: `design-spec-review.md`
(round 1: 12 findings, round 2: 2 partial findings). Visual design system: the existing Anubis (dark) and Anubis Light themes
(`apps/ptah-extension-webview/tailwind.config.js`) with the Ptah tokens in
`libs/frontend/ui/src/lib/tokens/ptah-tokens.css`. No global token or theme value changes.
One scoped color pair (DS-9) is local to the new component. Prototypes:
`prototype/u1-settings.html`, `u2-pairing.html`, `u3-pair-page.html`, `u4-overlay.html`
(shared `proto.css`, `proto.js`). They are review-only. Visual review of the real UI happens
in Electron only (R-P1-27, D-37).

## Revision 3 changes

| Round 2 finding | Change | Requirement IDs |
| --- | --- | --- |
| 1 Quit promise and loopback revocation | Every quit helper now reads: "Quitting keeps tailnet devices paired. Browsers paired through ‘This computer only’ must pair again." (DS-7, S13, 3.4 step 1, P1L). Tailnet devices survive a quit only when the preflight at the next start finds no loss of trust; otherwise S12 shows with its reason. P1L adds the loopback consequence. The S13 disable warning is unchanged | R-P1-34, R-P1-17, R-P1-28, D-06, D-42 |
| 2 Startup causes without optional fields | Section 7.1 derives the cause from approved data only: `status` (`blocked` = Funnel, root, or unreadable store, R-P1-28), the enable result or the retained startup notice, store errors with path (R-P1-30), and the port of `localUrl`. S11 always shows "Port <n> is in use" with the configured local port. `blocked` routes to S9A/S9B (Funnel, with inspection steps), S9C (root) or S15A (path and S14R action). No generic "see the notice" fallback remains. No new host status | R-P1-04, R-P1-26, R-P1-28, R-P1-30, SEC-14, SEC-21 |
| Implementation notes (trivial items only) | F16 no longer claims the device is still paired. A terminal local-only result ends S2. Without recheck data, no removal command shows | R-P1-24, R-P1-28, R-P1-07 |

## Revision 2 changes

| Finding | Change | Requirement IDs |
| --- | --- | --- |
| 1 Pairing code out of status and clipboard | The code comes once, in the reply of the explicit "Pair a device" / "New code" request. Only the open U2 panel holds it, in component memory. Status pushes carry metadata only. "Copy code" is removed. URL copy stays. The panel clears the code at once on consumption (also before a failed save), lock, replacement, cancel, expiry, disable, restart, and automatic sign-out. A manual "Sign out all devices" keeps an unconsumed code. New state P1H for a code that the panel cannot show again. Section 4.3 lists the no-secret surfaces | SEC-05, SEC-16, R-P1-15, R-P1-19, R-P1-30, R-P1-31, R-P1-34 |
| 2 No native submission, clear submitted code | U3 form has no `action`, `method="post"`, and no `name` on any field, so a native submit sends no field data and never uses GET. `pair.js` calls `preventDefault()` and a same-origin `fetch` with `POST`, `application/json`, body `{code, label?}`. The code field is cleared at dispatch, for every outcome. No state renders the code, the token, or a hash. The prototype follows the same rules and simulates the submit locally (`proto.js`) | R-P1-09 RT-03, R-P1-16, R-P1-30, R-P1-33, SEC-05, SEC-08, SEC-16 |
| 3 Stale check is not loss of trust | Exactly the six approved statuses (section 3.2). "Suspended" is a display label only (S10). Stale managed check: "New connections are paused. Existing connections stay open." No sign-out. Proven conflict: new S10C (local-only conflict, code removed, URL hidden, S12 only after the saved sign-out, S15 on save failure). Replaced mapping: S8. Manual trust works without a readable CLI. The `exclusivity` enum is removed. Section 7 lists `mode`, `newConnectionsPaused`, `conflict` as "proposed for architecture", with a fallback when a field is absent | R-P1-04, R-P1-28, R-P1-29, R-P1-34, SEC-24 |
| 4 Close table | Section 6.2 maps each close code and session reply. 4401 `auth-timeout` keeps the token and opens `/pair?reason=auth-timeout` (F16), no retry. Other 4401 reasons and RT-04 401 delete the token and keep the exact reason. 4400 reloads once, then O9. 1009 shows O8, then reloads once. 4408 backoff (O2). 4410 / 4429 go to O5 / O6 also before auth. Only ambiguous failures run the session check. O3 text is "Cannot open the live connection to Ptah". O2 no longer says that messages are safe | R-P1-11, R-P1-18, R-P1-24, R-P1-25, D-45 |
| 5 Pairing response map | Section 5.4 maps every reply. F11 (HTTP "remote access off") is removed: unreachable is F10. New F13 (403 address not allowed, no try counted), F14 (413 / 415 / other: "Could not send pairing details. Reload and try again."), F15 (storage write fails after 200). 401 and 429 for F6 / F7 are marked as proposals. F1 = no reason. Recognized reasons show a fixed banner. F12 shows only after the storage write succeeds | R-P1-09 RT-02/03, R-P1-16, R-P1-30, SEC-02, SEC-03, SEC-06, SEC-08 |
| 6 Blocked startup and recovery | New S9C (root), S9A / S9B (Funnel on Ptah's port / Funnel elsewhere that targets the local port), S2F (apply or verify failed, local-only outcome), S8-off (unresolved exposure while off, with S16), S16 now has "command failed" and "handler remains", S15C is blocking with the path and the restart risk, S14R puts the file replacement in the confirmation | R-P1-03, R-P1-07, R-P1-28, R-P1-30, SEC-14, SEC-21 |
| 7 Manual setup and trust withdrawal | Section 3.3 has all eight reasons with fix, command + Copy, and confirmation. The command shows after the version step, in all eight. The download link is in the spec. S4M covers a manual mapping that the preflight found. The checkbox binds to the validated canonical origin, resets on edit, and shows port 443 without the port. All R-P1-29 validation errors. S5C: change, clear, withdraw, each with the sign-out warning. S5R: recheck match, unreadable status with explicit confirmation, changed target refusal ("The mapping changed. Check it in Tailscale."). The offer clears on any status change. S8 stays inspection-only | R-P1-06, R-P1-07, R-P1-08, R-P1-29, R-P1-34, SEC-20 |
| 8 Controls in every state | The Devices row (counts, Pair a device, Sign out all devices, Resume pairing during a pause) shows whenever the switch is on, in every on state, also after U2 closes. Local pairing (P1L) shows the labeled loopback URL and the manual steps. A tailnet code is never made without confirmation (P7). S13 always confirms. Fix steps say "quit and reopen Ptah" (revision 3: keeps tailnet devices only, D-42) and name the sign-out of a switch off | R-P1-02, R-P1-15, R-P1-19, R-P1-20, R-P1-26, R-P1-29, R-P1-30, SEC-06, D-06 |
| 9 Danger contrast | DS-9: scoped danger pair on the component host, 6.04 / 7.02 / 7.76 (dark) and 6.12 / 7.35 / 8.69 (light) for rest / hover / active. Banner ratios on the base-200 fill. Status badges use neutral text with an ink glyph (ink text on tinted fill fails in dark: 4.19) | NFR-09, R-P1-02, R-P1-19, R-P1-26 |
| 10 U3 at 360 px and by keyboard | Grid tracks shrink to 100%. `u3-pair-page.html#F6` (any state ID) shows one state alone at the window width, for the 360 px and 200% zoom check. Inputs and button are 48 px in the spec and the CSS. Code input class order fixed (28 px). IDs are unique per state. Focus after rejection per section 5.5 | R-P1-16, R-P1-26, NFR-09 |
| 11 Desktop contract and transitions | "Wrong tries" and pips are removed. Section 7 names the source of each fact (pause deadline, paired label, P7 reason). UI-local states (loading, making, confirm, busy, copied) are separate from host facts. New L0 / L1 (loading, read failure, Retry) and P0 (making a code). S17, P9, O13 are now "S3 @320", "P1 @320", "O2 @wide". `proto.js` adds local transitions: confirm, cancel, pause and resume, error recovery, submit | R-P1-15, R-P1-20, R-P1-26, R-P1-30, R-P1-31, SEC-06, NFR-05 |
| 12 Insertion point and a11y handoff | Section 3.0: one new `<section>` in `advanced-settings.component.ts` after `<ptah-vscode-lm-config>` (line 191) and before the Fine-tuning section (line 195), outside the group loop (line 210). The remote guard runs before the component exists, so no status request. Status uses the `[status]` slot (`setting-row.component.ts:46`), not the plain-text hint. U2 focus rules (4.4). U4: named dialog, focusable title, contained focus, restore, one live region without the retry seconds, no nested alert (6.1) | R-P1-26, R-P1-31, NFR-09 |

## 0. Decisions

| # | Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| DS-1 | The pairing code is `XXXX-XXXX` (8 Crockford base32 characters), not 6 digits | 6 digits (brief) / 8 characters | R-P1-15, SEC-05 (line 1361), `decisions.md` D16 | Yes |
| DS-2 | U1 is one section in the Advanced tab, from existing `ptah-ui` parts. U2 is inline in U1 | New tab / modal / inline | R-P1-26, section 9, D-15 | Yes |
| DS-3 | U3 uses a system font stack, no web fonts, no images | Inter via `/fonts` / system stack | R-P1-33 pairing policy: `default-src 'none'`, no `font-src` | Yes |
| DS-4 | U3 and U4 follow `prefers-color-scheme` (Anubis dark, Anubis Light) | Fixed dark / follow OS | No app theme exists before auth | Yes |
| DS-5 | The UI maps exactly the six approved host statuses to display labels (3.2). "Suspended" and "Paused" are display labels, not host statuses | Seven statuses (revision 1) | R-P1-28 status list | Yes |
| DS-6 | A stale managed check shows S10 ("Suspended"): new connections paused, existing ones open, no sign-out. A proven conflict shows S10C and a sign-out | One "Suspended" state for both (revision 1) | R-P1-34 managed check (180 s, "An unknown result alone does not bump the epoch"), loss of trust list, test 9 | Yes |
| DS-7 | No "Check again" button for Tailscale classification in P1. Fix steps say "quit and reopen Ptah", with the helper "Quitting keeps tailnet devices paired. Browsers paired through ‘This computer only’ must pair again." | Add a button / say "turn off and on" | R-P1-26 lists no such control. A switch off signs out all devices (R-P1-02). A normal quit is not a loss of trust for tailnet devices (R-P1-34), but the listener stops, so loopback-paired devices are revoked (D-42). At the next start the preflight (R-P1-28) can still find a loss of trust and sign out tailnet devices (S12) | Yes, P4 can add |
| DS-8 | U4 is plain DOM plus one bridge stylesheet, not Angular | Angular component | It must show before Angular boots | Yes |
| DS-9 | Danger buttons in U1 use a scoped color pair set on the `ptah-remote-access-setting` host (CSS custom properties `--ptah-btn-danger-bg`, `-bg-hover`, `-bg-active`, `-fg`, plus a 1 px border in `--ptah-state-err`). Global tokens stay | Use the existing pair (3.87 dark) / change the global token | NFR-09 AA; review finding 9; `ptah-tokens.css:129-143` | Yes |
| DS-10 | The plaintext code exists in the UI only as the reply of the explicit create request, held by the open U2 panel | Code in status push (revision 1) | SEC-05 ("only on PA's request"), R-P1-31 | Yes |
| DS-11 | Status badges use `ptahBadge` tone `neutral` (base-content text) with a leading glyph in the state ink | Ink text on tinted fill | Dark ink-on-tint err 4.19, info 4.21 (section 2) | Yes |
| DS-12 | U4 is always `role="dialog"` (never `alertdialog`) with one polite live region | `alertdialog` + nested `role="alert"` (revision 1) | Review finding 12: no double announcement | Yes |

## 1. Component reuse map

| Need | Existing component or class | File |
| --- | --- | --- |
| Section heading, description | `ptah-form-section` (`heading`, `description`, `wide`, `divider`, `icon`) | `libs/frontend/ui/src/lib/patterns/form-section/form-section.component.ts` |
| Pattern to copy | `CodexSandboxSettingComponent`: load / error / retry, `SettingsBusyDisabledDirective`, fixed host-error-free messages, focus ring class | `libs/frontend/chat/src/lib/settings/advanced/codex-sandbox-setting.component.ts` |
| Switch row | `ptah-setting-row` with `input[type=checkbox][ptahToggle]` (`role="switch"`). Status goes in the projected `[status]` slot (line 46). The `hint` input takes plain text only (lines 48-49), so it holds no badge and no live region | `libs/frontend/ui/src/lib/patterns/setting-row/setting-row.component.ts`, `form-controls/toggle.directive.ts` |
| Buttons | `button[ptahButton]` `primary`, `secondary`, `ghost`, `link`, `danger`; `size="sm"`; `busy` | `libs/frontend/ui/src/lib/button/button.directive.ts` |
| Text input | `input[ptahInput]` in `ptah-field` (label, hint, invalid) | `form-controls/input.directive.ts`, `surfaces/field.component.ts` |
| Exclusive-use checkbox | `ptahCheckbox` | `form-controls/checkbox.directive.ts` |
| Notices | `ptah-alert` (`tone`, `live`, `title`, `alertAction` slot) | `libs/frontend/ui/src/lib/foundation/alert.component.ts` |
| Status chips | `span[ptahBadge]` tone `neutral` plus an ink glyph (DS-11) | `libs/frontend/ui/src/lib/badge/badge.directive.ts` |
| Confirmations | `ptah-inline-confirm` (`tone="danger"`, focus on Cancel, Esc cancels, restores focus), with the DS-9 pair | `libs/frontend/ui/src/lib/patterns/inline-confirm/inline-confirm.component.ts` |
| Countdown | `ptah-countdown` (`deadline`, `urgentBelowMs` 60000, role `timer`, live text only on state change, `(expired)`) | `libs/frontend/ui/src/lib/time/countdown.component.ts` |
| URL and command copy | `button[ptahButton]` plus the clipboard API, toast "Copied" | `libs/frontend/chat/src/lib/settings/feedback/settings-save-feedback.service.ts` |
| Device counts | text in the Devices `ptah-setting-row` `[status]` slot | as above |
| U5 toast | existing toast, text only | (no design work) |

Tokens (all existing): `--ptah-gap-field`, `--ptah-gap-controls`, `--ptah-gap-heading`,
`--ptah-surface-pad`, `--ptah-radius-control`, `--ptah-radius-surface`, `--ptah-text-*`,
`--ptah-state-ok|warn|err|info`, `--surface-2`, `--surface-border`, `--surface-border-strong`,
`--ptah-control-edge`, `--ptah-link`, `--ptah-countdown-*`. The code value uses the mono role
enlarged to 1.75rem with `letter-spacing: 0.12em` (local style).

## 2. Contrast (measured)

Criterion: WCAG 2.2 AA. Text 4.5:1. Large text, UI edges, focus indicators and glyphs 3:1.
Ratios use the theme values as sRGB hex (prototype `proto.css`) and WCAG relative luminance.
Fills: page `base-100` (`--b1`), cards, banners and alerts `base-200` (`--b2`).

| Pair | Dark | Light |
| --- | --- | --- |
| base-content on base-100 / base-200 | 14.86 / 13.89 | 15.92 / 14.21 |
| muted text on base-100 / base-200 | 6.05 / 5.65 | 6.04 / 5.39 |
| primary-content on primary (primary button) | 4.82 | 6.81 |
| err ink on base-200 (inline confirm message, field error) | 4.60 | 5.47 |
| warn / ok / info ink on base-200 (alert icon and title glyphs) | 6.18 / 5.25 / 4.71 | 5.21 / 5.09 / 5.42 |
| Banner and alert text (base-content on base-200) | 13.89 | 14.21 |
| Banner and alert secondary text (muted on base-200) | 5.65 | 5.39 |
| Status badge text (DS-11: base-content on 8% neutral tint over base-100 / base-200) | 12.41 / 11.45 | 13.59 / 12.17 |
| Status badge glyph ink on the neutral tint (err / info / ok / warn) | 4.11 / 4.21 / 4.70 / 5.52 | 5.23 / 5.18 / 4.87 / 4.98 |
| Rejected: ink text on 10% ink tint over base-200 (err / info / ok / warn) | 4.19 / 4.21 / 4.64 / 5.41 | 4.67 / 4.70 / 4.45 / 4.55 |
| Danger button, existing global pair rest / hover / active | 3.87 / 3.57 / 3.27 (fail) | 5.08 / 4.35 / 3.79 (fail) |
| Danger button, DS-9 scoped pair rest / hover / active | 6.04 / 7.02 / 7.76 | 6.12 / 7.35 / 8.69 |
| DS-9 danger border (`--ptah-state-err`) on base-200 | 4.60 | 5.47 |
| Focus ring (base-content, 2 px, offset 2 px) on base-100 / base-200 | 14.86 / 13.89 | 15.92 / 14.21 |
| Link (`--ptah-link`) on base-100 | 8.81 | 6.28 |

DS-9 values (hex for review; implement as oklch on the component host):

| Variable | Dark | Light |
| --- | --- | --- |
| `--ptah-btn-danger-bg` | `#b91c1c` | `#b4232a` |
| `--ptah-btn-danger-bg-hover` | `#a51d1d` | `#a3122a` |
| `--ptah-btn-danger-bg-active` | `#991b1b` | `#8f1022` |
| `--ptah-btn-danger-fg` | `#f8f7f4` | `#faf7f5` |

The dark danger fill against base-200 is 2.68. The 1 px `--ptah-state-err` border (4.60)
gives the 3:1 edge. Busy state keeps the same pair and adds the spinner. Rules: status text
never uses a raw fill color as text. Status is never color alone: each state has a word and
a glyph (dot, `!`, `i`, check). The Electron visual review measures the real component again.

## 3. U1 - Settings > Advanced > Remote access (preview)

### 3.0 Insertion point and guard

- File: `libs/frontend/chat/src/lib/settings/advanced-settings.component.ts`. Add one
  `<section data-glass-surface="content" data-testid="remote-access-section">` after
  `<ptah-vscode-lm-config ... />` (line 191) and before the Fine-tuning `<section>` (line 195).
  It is outside the `@for (group of fineTuningGroups)` loop (line 210) and outside every
  `ptah-advanced-settings-group` (line 223). The section appears once.
- The Codex sandbox control is not in this file. It is in
  `settings/providers/connection-drawer/codex-agent-behavior.component.ts:14-15`. U1 copies its
  pattern only.
- Guard, evaluated before the component exists:
  `@if (isRemoteClient) { X1 placeholder } @else if (isElectron) { <ptah-remote-access-setting /> }`.
  `isRemoteClient` comes from the bridge config flag (R-P1-10). A remote client never creates
  the component, so it never sends a status request (R-P1-31). The VS Code webview shows
  neither.

### 3.1 Layout (one `ptah-form-section`, `wide`, `divider`)

1. Heading "Remote access" plus badge "Preview" (`neutral`, glyph `i`). Description:
   "Open Ptah in a browser on another device over your Tailscale network. Only devices you pair can connect."
2. Switch row: label "Allow remote access" (`<label for>`), status in the `[status]` slot
   (badge + one line, `role="status"`), switch on the right.
3. Address block (only when an address exists): "Open this address on your other device" +
   `<code>` + Copy (secondary); "This computer only" + loopback URL + Copy (ghost).
4. Notices (`ptah-alert`, in the precedence order below).
5. Manual steps (3.3), in the states that need them.
6. Devices row, shown whenever the switch is on (all states except L0, L1, S0, S1, S8-off,
   S9A to S9C, S11, S15A to S15C): label "Devices", `[status]` "<n> paired, <m> connected now." (updates within 2 s,
   R-P1-20), actions "Pair a device" (primary), "Sign out all devices" (secondary). During a
   pause the row also shows "Pairing is paused until <time>." and "Resume pairing"
   (secondary). This row stays when U2 closes.
7. U2 panel opens below the Devices row, inline (section 4).

Notice precedence (top first): store errors (S15), blocked (S9x), conflict (S10C), unresolved
exposure (S8), setup failure (S2F), suspended (S10), signed-out notice (S12), removal result
(S16), recheck offer (S5R).

### 3.2 Host status to display label

| Host status (R-P1-28) | Display label (badge, glyph) | States |
| --- | --- | --- |
| `stopped` | "Off" (no badge) | S0, S8-off, S11, S15B, S15C |
| `checking` | "Starting" (no badge, `aria-busy`) | S1 |
| `local-only` | "Running on this computer only" (neutral, dot) | S2, S2F, S4, S4M, S6, S10C |
| `tailnet-available` | "Available on your tailnet" (ok glyph, dot) | S3, S5 |
| `tailnet-available` + `newConnectionsPaused` (proposed) | "Suspended" (warn glyph, `!`) | S10 |
| `exposure-unresolved` | "Needs attention" (warn glyph, `!`) | S8 |
| `blocked` | "Blocked" (err glyph, `!`) | S9A, S9B, S9C, S15A |

If `newConnectionsPaused` is absent, S10 does not render and S3 shows. The UI never computes
freshness from timestamps.

### 3.3 States and exact copy

UI-local states (not host facts):

| State | Copy and controls |
| --- | --- |
| L0 Loading | Switch disabled, `[status]` "Loading remote access status..." (`role="status"`). No Devices row |
| L1 Read failed | `ptah-alert` error, polite: "Could not read the remote access status." Action "Try again" (secondary). Switch disabled |

Host states:

| State | Status line | Other copy and controls | Requirement |
| --- | --- | --- | --- |
| S0 Off | "Off. Nothing is listening for remote devices." | Switch off. No Devices row | R-P1-01, R-P1-02 |
| S1 Starting | "Starting. Checking Tailscale and your tailnet address..." | Switch disabled, `aria-busy="true"` | R-P1-28 |
| S2 Local only, pending | neutral + "Setting up your tailnet address..." | Loopback URL ("This computer only"). Devices row | R-P1-02 |
| S2F Setup failed | neutral + "Tailnet address not set up." | alert warning (polite) "Ptah could not set up the tailnet address" / "Ptah ran its Tailscale command but could not confirm the result. Remote devices cannot connect. This computer still can." Then the manual steps (3.4). If cleanup was skipped, S8 and S16 replace this alert | R-P1-07, R-P1-28 |
| S3 Tailnet available | ok + "Tailscale is ready." | URL block, Devices row | R-P1-02, R-P1-07 |
| S4 Manual setup | neutral + the reason line of 3.4 | alert info "Set up Tailscale by hand" / "Ptah cannot control Tailscale here. Do the steps below, then confirm the address." Manual steps. Loopback URL. Devices row (local pairing only, P1L) | R-P1-06, R-P1-08, R-P1-29, SEC-20 |
| S4M Manual mapping found | neutral + "Ptah found a mapping that you added." | alert info "Port 8443 already forwards to this computer" / "You or another tool added this mapping. Ptah does not own it and will never remove it. To use it, confirm the address below." Steps 3 (address, prefilled) and confirmation only | R-P1-28 step 3, R-P1-29 |
| S5 Manual address confirmed | ok + "Using the address you confirmed." | URL block. Address actions (ghost): "Change address", "Withdraw confirmation", "Clear address". "Remove the mapping you added" (ghost) + hint "To remove the mapping you added, check it first. Ptah never removes a mapping you made yourself." Devices row | R-P1-07, R-P1-08, R-P1-29 |
| S5C Change, withdraw, clear | (unchanged) | Inline confirm, danger. Change: "Changing the address signs out all paired devices." confirm "Change and sign out". Withdraw: "Withdrawing this confirmation signs out all paired devices and stops tailnet access." confirm "Withdraw and sign out". Clear: "Clearing the address signs out all paired devices and stops tailnet access." confirm "Clear and sign out". Cancel on each | R-P1-29, R-P1-34 item 2 |
| S5R Removal recheck | (unchanged) | See 3.5 | R-P1-07 |
| S6 Permission denied | neutral + "Ptah is not allowed to control Tailscale." | S4 layout, reason `permission-denied` | R-P1-06 |
| S8 Exposure unresolved | warn + "Tailnet access is stopped." | alert warning (assertive) "Unresolved exposure: tailnet port 8443 may still forward to this computer" / "Ptah did not change it, because it could not confirm that the mapping is still its own." Steps: (1) "Look at what port 8443 does now." + `tailscale serve status` + Copy; (2) "Port 8443 should forward only to http://127.0.0.1:51901. If it forwards somewhere else or has other paths, leave it or fix it in Tailscale yourself." Footnote "Ptah shows no removal command here, because it cannot be sure the mapping is the one it made." No `off` command. No copy for one. Devices row if the switch is on | R-P1-07, R-P1-28, D-46 |
| S8-off Exposure while off | "Off." + warn badge "Needs attention" | Same alert and steps as S8, title prefix "Remote access is off." Shows S16 (skipped, with reason). No Devices row | R-P1-07 off-state cleanup |
| S9A Blocked: Funnel on Ptah's port | err + "Remote access is stopped." | alert error (assertive) "Tailscale Funnel is on for port 8443" / "Funnel makes this port reachable from the public internet. Ptah does not run while Funnel is on." Steps: `tailscale serve status` + Copy; "Turn Funnel off for port 8443 in Tailscale. Then turn remote access on again." Switch off | R-P1-28, SEC-14 |
| S9B Blocked: Funnel targets Ptah | err + "Remote access is stopped." | alert error (assertive) "Tailscale Funnel forwards to Ptah" / "A Funnel on port <m> forwards to Ptah's local port 51901. That makes Ptah reachable from the public internet." Steps: `tailscale serve status` + Copy; "Turn off the Funnel that forwards to http://127.0.0.1:51901. Then turn remote access on again." Switch off | R-P1-28, SEC-14 |
| S9C Blocked: root | err + "Remote access cannot start." | alert error (assertive) "Remote access cannot start as root" / "Remote access cannot start as root. Run Ptah as a regular user." Switch off. No URL. No steps | SEC-21, D-18 |
| S10 Suspended (stale managed check) | warn "Suspended" + "New connections are paused. Existing connections stay open." | alert warning (polite) "Ptah could not check port 8443 recently" / "New devices and new tabs cannot connect until a check passes. Ptah checks again every minute. Paired devices stay signed in." URL block stays, with the line "New connections are paused." Devices row stays. "Pair a device" stays enabled: it runs a fresh check and shows P1 or P7 | R-P1-34 managed check, test 9 |
| S10C Conflict (proven) | neutral + "Tailnet access is stopped." | alert error (assertive) "Something else is serving on port 8443" / "Ptah signed out all devices and stopped tailnet access, because another handler can read their sign-in. Remove it in Tailscale. Ptah checks again every minute." Steps: `tailscale serve status` + Copy. No tailnet URL until a check passes again. Any open U2 code clears (P10). S12 shows only after the sign-out is saved. On save failure, S15B replaces this state | R-P1-28, R-P1-34, SEC-24 |
| S11 Port in use | "Off." + `role="alert"` line "Port 51901 is in use. Remote access did not start." | Helper "Close the program that uses port 51901, then turn remote access on again." Switch off. With a record or live mapping, S12 (reason port in use) follows the saved sign-out | R-P1-04 |
| S12 Devices signed out | (any) | alert warning (polite, dismissible) "Devices were signed out: <reason>" / "Every device must pair again." Reasons: "something else is serving on port 8443", "the tailnet address changed", "remote access was turned off", "port 51901 is in use by another program" | R-P1-34 |
| S13 Turn off | (unchanged) | Inline confirm, danger, always (also with zero devices): "Turning off remote access signs out all paired devices." Confirm "Turn off and sign out", Cancel. Helper "Quitting keeps tailnet devices paired. Browsers paired through ‘This computer only’ must pair again." | R-P1-02, D-06, D-42 |
| S14 Sign out all | (unchanged) | Inline confirm, danger: "Sign out all devices?" Confirm "Sign out all devices", Cancel. Helper "Each device shows the pairing page and needs a new code. A pairing code that is still active stays valid." Busy while waiting. Success (alert success, polite) "All devices were signed out." only after the host reports the save | R-P1-19 |
| S14R Replace unreadable store | (unchanged) | Inline confirm, danger: "Replace the unreadable device file with an empty one? Its contents are lost, and all devices are signed out." Confirm "Replace and sign out", Cancel | R-P1-30 |
| S15A Store unreadable | err "Blocked" | alert error (assertive) "Paired device data cannot be read" + path (mono) + "Remote access is blocked, and every device is refused. The file stays unchanged until you replace it." Action "Sign out all devices" (opens S14R) | R-P1-30 |
| S15B Sign-out not saved | "Off." | alert error (assertive) "Sign-out was not saved" / "Remote access is off, and all devices are refused. Ptah repeats the sign-out the next time remote access starts." | R-P1-03, R-P1-30 |
| S15C Both saves failed (blocking) | "Off." | alert error (assertive, not dismissible) "Sign-out and settings could not be saved" + path + "All devices are refused until Ptah quits. After a restart, devices can work again, because Ptah could not save the sign-out. Fix the permissions of the file above before you restart Ptah." Switch disabled | R-P1-30 |
| S16 Removal result | (any) | alert warning (polite). Four variants: "Removal failed: the command failed" / "Ptah ran the command to remove its tailnet address, and the command failed. Check port 8443 with `tailscale serve status`." "Removal failed: port 8443 still has a handler" / "Ptah ran the command, and port 8443 still forwards somewhere. Check it with `tailscale serve status`." "Removal skipped: mapping changed" / "Ptah did not remove port 8443, because it no longer matches what Ptah created." "Removal skipped: status unknown" / "Ptah did not remove port 8443, because it could not read Tailscale's status." S16 skipped always comes with S8 or S8-off | R-P1-07 |

### 3.4 Manual setup block (all eight non-ready reasons)

Ordered list (R-P1-08). The same three steps appear for every reason. Only step 1 changes.

1. Reason and fix step (table below). For `not-installed` and `version-too-old`, step 1
   is "Install or update Tailscale to 1.52 or later." with the link "Download Tailscale"
   (`https://tailscale.com/download`, opens the system browser, sr-only "Opens tailscale.com
   in your browser"). Under step 1, one helper line: "After you fix this, quit and reopen
   Ptah, and Ptah sets up the address itself. Quitting keeps tailnet devices paired. Browsers paired through ‘This computer only’ must pair again." (D-42: the
   listener stops at quit, so loopback-paired devices are revoked)
2. "Run this command in a terminal:" + `tailscale serve --bg --https=8443 http://127.0.0.1:51901`
   + Copy. It shows after step 1 in all eight reasons. The matching `off` command shows only
   after the recheck (3.5).
3. "Confirm the tailnet address" (below).

| Reason | Status line | Fix step |
| --- | --- | --- |
| `not-installed` | "Tailscale is not installed." | "Install or update Tailscale to 1.52 or later." + Download Tailscale |
| `version-too-old` | "Tailscale is too old." | "Install or update Tailscale to 1.52 or later." + Download Tailscale |
| `not-running` | "Tailscale is not running." | "Start Tailscale on this computer." |
| `logged-out` | "Tailscale is signed out." | "Sign in to Tailscale on this computer." |
| `needs-machine-auth` | "This computer needs approval in your tailnet." | "Approve this computer in the Tailscale admin console." |
| `permission-denied` | "Ptah is not allowed to control Tailscale." | Linux: "Allow your account to control Tailscale. Run this in a terminal:" + `sudo tailscale set --operator=$USER` + Copy. macOS and Windows: "Run Tailscale commands in a terminal opened as administrator." Ptah never runs these |
| `https-disabled` | "HTTPS is off for your tailnet." | "Turn on HTTPS certificates in the Tailscale admin console." |
| `unknown` | "Ptah could not read Tailscale's status." | "Check that Tailscale works, or set it up by hand with the steps below." |

Address field (step 3): `ptahInput`, label "Tailnet address", `type="text"`, `inputmode="url"`,
`autocomplete="off"`, `spellcheck="false"`, placeholder `https://my-laptop.tail1234.ts.net:8443`,
hint "Use https, the Tailscale name of this computer, and the port. No path or IP address."
Prefilled from `Self.DNSName` and the tailnet port when the status is readable. Validation
(R-P1-29) runs on blur and on Confirm. Error text (`ptah-field` invalid, one at a time, in
this order):

| Rule | Error text |
| --- | --- |
| Scheme is not `https` | "Use an address that starts with https://." |
| User info present | "Remove the part before @." |
| IP literal | "Use the Tailscale name, not an IP address." |
| Uppercase letters | "Use lowercase letters only." |
| Trailing dot | "Remove the dot at the end of the name." |
| Fewer than two labels, or a character other than letters, digits, hyphens | "Use a name with at least two parts, like my-laptop.tail1234.ts.net." |
| Path, query, or fragment | "Remove everything after the port." |
| Port outside 1-65535 | "Use a port from 1 to 65535." |

Canonical display: a valid origin shows in its canonical form under the field ("Ptah will use:
https://my-laptop.tail1234.ts.net:8443"). Port 443 shows without the port
(`https://my-laptop.tail1234.ts.net`).

Exclusive-use checkbox (`ptahCheckbox`): disabled until the field is valid. Its text uses the
canonical values: "Port 8443 on my-laptop.tail1234.ts.net serves only Ptah. I will not serve
other content there while devices are paired." For port 443: "Port 443 on ...". Any edit of the
field unchecks it. "Confirm address" (primary) is enabled only with a valid field and a
checked box. Until confirmation, helper (`role="status"`): "Enter the tailnet address to allow
remote browsers." No tailnet URL and no tailnet code before confirmation (R-P1-29).

### 3.5 Removal recheck (S5R)

"Remove the mapping you added" starts a fresh status read by Ptah (desktop RPC). The button is
busy during the read. The result shows one of three alerts. Any later status push clears it.

| Result | Copy and controls |
| --- | --- |
| R1 Match (one handler at `/` of 8443, target `http://127.0.0.1:51901`) | alert info "Check before removing" / "Ptah read your Tailscale settings: port 8443 forwards only to http://127.0.0.1:51901. You can run this command yourself:" + `tailscale serve --bg --https=8443 http://127.0.0.1:51901 off` + Copy |
| R2 Status unreadable | alert warning "Ptah cannot read Tailscale's status" / "Check the mapping yourself first." Step 1 `tailscale serve status` + Copy. Step 2 `ptahCheckbox` "I checked: port 8443 forwards only to http://127.0.0.1:51901." Only after the box is checked: the `off` command + Copy |
| R3 Target changed | alert warning "The mapping changed. Check it in Tailscale." / "Port 8443 no longer forwards only to http://127.0.0.1:51901. Ptah shows no removal command." `tailscale serve status` + Copy. No `off` command |

Ptah never runs `off` for a manual mapping.

### 3.6 Interaction rules

- One primary action per state: "Pair a device" when the Devices row shows and no manual
  confirmation is pending. In manual setup "Confirm address" is the primary, and "Pair a device"
  is secondary.
- Status is text and badge, never a button. Copy buttons are `secondary` or `ghost`.
- The switch turns on at once (UI-local "Starting"); the real state comes from the host push.
- Copy shows toast "Copied", and the button label reads "Copied" for 2 s.
- Each switch off opens S13 first. While S13 is open the switch keeps its old value.

### 3.7 Accessibility

- Focus order: switch, address Copy buttons, notice actions, manual steps (Copy, field,
  checkbox, Confirm), address actions, Devices actions, then U2.
- The switch row `[status]` holds `role="status"` (polite). Error and blocked alerts use
  `ptah-alert live="assertive"`. A live region updates only when the state value changes,
  never on a 60 s recheck with the same result. Device counts are not in a live region.
- Switch: `role="switch"`, `aria-describedby` = status id, plus the confirm id while open.
- Inline confirm: focus on Cancel, Esc cancels, focus returns to the opener.
- Desktop controls keep the 32 px `sm` height (not a touch surface).
- Reduced motion: the Starting spinner becomes text only.

### 3.8 Responsive

Settings width 320 to 720 px. At 26 rem or more `ptah-setting-row` puts the control on the right;
below it stacks. URL and command cards scroll horizontally (`overflow-x:auto`,
`white-space:nowrap`) with Copy beside them. Buttons wrap with `--ptah-gap-controls`.
"S3 @320" in the prototype is S3 at 320 px, with the same IDs and copy as S3.

## 4. U2 - Inline pairing code panel

### 4.1 Code handling (DS-10)

- "Pair a device" and "New code" call the desktop-only create RPC. Its reply holds
  `{ code, expiresAt, kind: 'tailnet' | 'loopback', url }` once. The panel keeps `code` in a
  component signal only. No store, no status push, no `getState`, no log, no toast holds it.
- Status pushes carry pairing metadata only (section 7).
- The panel clears the shown code at once when a push reports: consumed (also before a failed
  save, P8), locked, replaced, canceled, expired, disabled, restarted, or a sign-out other than
  the manual "Sign out all devices". After a manual sign-out the code stays (R-P1-19).
- Closing the panel ("Cancel" or "Done") cancels an active code on the host. A window reload
  loses the plaintext. P1H then shows.
- No "Copy code" action. The code has `user-select: none` so it does not go into clipboard
  history by accident. The URL keeps its Copy action.

### 4.2 States

Card: `--surface-2`, `--ptah-radius-surface`, `--ptah-surface-pad`. Heading "Pair a device"
(`tabindex="-1"`, stable id). The card replaces the "Pair a device" button while open.

| State | Source | Content and copy | Requirement |
| --- | --- | --- | --- |
| P0 Making a code | UI-local | `role="status"` "Making a code..." with spinner. Focus on the heading | R-P1-15 |
| P1 Active (tailnet) | create reply + push | "On the other device, open this address and enter the code." URL + Copy. Code `7K3M-Q9XD` (mono 1.75rem, `aria-label` spells it, not in a live region). "Time left" `ptah-countdown` (MM:SS) and a 4 px meter (`aria-hidden`). Buttons "New code" (secondary), "Cancel" (ghost). Sr-only status "Pairing code ready. It expires in 5 minutes." | R-P1-15, SEC-05 |
| P1L Active (this computer only) | create reply | As P1, but the label reads "This computer only" with the loopback URL, and a note: "This code works only in a browser on this computer. To pair another device, set up the tailnet address first." Second line: "A browser paired here must pair again after Ptah quits or remote access stops." + link "Show the setup steps" (moves focus to the manual steps) | R-P1-15, R-P1-29, D-42 |
| P1H Code not shown | push (active, no plaintext) | alert info "A code is active, but Ptah shows each code only once" / "Make a new code, or cancel this one." Buttons "New code" (primary), "Cancel code" (ghost). Countdown stays | SEC-05 |
| P2 Under a minute | push / countdown | Countdown urgent (warn ink). Live text "Less than 1 min left", once | R-P1-15 |
| P3 Locked | push | Code cleared. alert warning "This code is locked" / "Someone entered a wrong code 5 times. Make a new code." "New code" (primary), "Close" | SEC-06 |
| P4 Expired | `(expired)` + push | Code cleared. alert info "The code expired" / "Codes last 5 minutes. Make a new one when the other device is ready." "New code", "Close" | R-P1-15 |
| P5 Paired | push (`lastPaired.label`) | Code cleared. alert success "New device paired: <label>" / "<n> paired, <m> connected now." "Pair another device", "Done". Same label as the U5 toast | R-P1-20 |
| P6 Paused | push (`pause.resumesAt`) | Code cleared. alert warning (assertive) "Pairing is paused" / "Too many wrong codes were entered. Pairing resumes at <time>. If the wrong codes were yours, you can resume it now." "Resume pairing" (primary), "Close". After Close, the Devices row keeps "Resume pairing" | SEC-06, R-P1-16, R-P1-30 |
| P7 No code | create error code | alert error "No code was made" + body by reason: `not-exclusive` "Ptah could not confirm that port 8443 serves only Ptah. Check it with `tailscale serve status`, then try again."; `check-unknown` "Ptah could not read Tailscale's status, so it made no code for the tailnet address. Try again in a minute."; `manual-unconfirmed` "Confirm the tailnet address and that it serves only Ptah, then try again."; `store-unreadable` "Paired device data cannot be read. See the notice above."; `paused` shows P6. "Try again", "Close" | R-P1-15, R-P1-29, R-P1-34 |
| P8 Save failed | push (consumed, save failed) | Code cleared. alert error "Pairing failed: the device store cannot be written" + path + "The other device got no sign-in. Fix the file or its permissions, then make a new code." "New code" (primary), "Close" | R-P1-30 |
| P10 Code canceled by Ptah | push (canceled: disable, trust lost, restart) | Code cleared. alert info "The code was canceled" / "Tailnet access stopped, so Ptah canceled the code." | R-P1-15, R-P1-34 |
| P1 @320 | (P1) | P1 at 320 px, same IDs and copy | - |

Rules: one code at a time. "New code" replaces the old code at once and resets the countdown.

### 4.3 No-secret surfaces

The code, the token, and token hashes never appear in: status pushes, `getState` /
`setState`, logs, diagnostics export, replay recordings, toasts, notices, document titles, test
snapshots (tests use a dummy code and assert its absence from these outputs), or the U3 page
after dispatch (SEC-16).

### 4.4 Focus

- Open: focus the heading (P0). When the reply arrives: P1 / P1L focus the URL Copy button;
  P1H, P3, P4, P8 focus "New code"; P5 focus "Done"; P6 focus "Resume pairing"; P7 focus
  "Try again"; P10 focus the Devices "Pair a device" button after the panel closes.
- Close: focus returns to "Pair a device".
- The countdown announces only state changes (component behavior).

## 5. U3 - Standalone `/pair` page

### 5.1 Files and policy

Served by the host: `/pair` (HTML), `/pair.css`, `/pair.js`. No Angular, no inline script,
no inline style, no event attributes, no web fonts, no remote image. Header policy (R-P1-33):
`default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`.

### 5.2 Form contract (inert without script)

- `<form id="pair-form" method="post" novalidate>`. No `action`. No `name` on any field, so a
  native submit carries no field data and never uses GET. `form-action 'none'` also blocks it.
- `<noscript>` line: "Pairing needs JavaScript. Turn it on for this address."
- `pair.js` on `submit`: `event.preventDefault()`. Read the code and the label. Clear the code
  field at once (`value = ''`), before the request. Disable the form (F2). Then:
  `fetch('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(label ? { code, label } : { code }), credentials: 'same-origin', cache: 'no-store', redirect: 'error' })`.
- The code field stays empty after every outcome (success, failure, network error, timeout).
  The label field keeps its value.
- The reply token goes only to `localStorage` for this origin. It is never rendered, put in a
  URL, logged, or copied. No state shows the code, the token, or a hash.

### 5.3 Layout (360 px baseline, mobile first)

Single column, `max-width: 28rem`, centered, padding 24 px 20 px, gap 20 px. `<main>`: brand
line "Ptah" (20/600, 4 px gold bar via `::before`, decoration); `<h1>` "Pair this device" (22/28);
optional banner; form: (1) label "Pairing code" + input (48 px high, 28 px mono, centered,
uppercase, `letter-spacing:0.14em`, placeholder `XXXX-XXXX`) + hint (14/20 muted) "Open Ptah on
your computer, go to Settings, Advanced, Remote access, then choose Pair a device."; (2) label
"Device name (optional)" + input (48 px, 16 px text, max 40 characters, placeholder "My phone");
(3) full-width primary button "Pair this device" (48 px). Base text 16 px, line height 24 px.
Spacing between controls 16 px.

Code input: `type="text" inputmode="text" autocapitalize="characters" autocomplete="off"
autocorrect="off" spellcheck="false" maxlength="9" enterkeyhint="go"`. `pair.js` uppercases,
drops spaces, and inserts the hyphen after the fourth character. The host normalizes
look-alikes. Name: `autocomplete="off"`, `enterkeyhint="done"`. The code field has `autofocus`
only when no banner shows.

### 5.4 States and response map

| State | Trigger | Copy and behavior | Requirement |
| --- | --- | --- | --- |
| F1 Form | no `reason` | h1 "Pair this device", hint | R-P1-16 |
| F2 Submitting | dispatch | Code field already empty, fields disabled, button "Checking..." with spinner, sr-only status "Checking the code" | R-P1-16 |
| F3 Expired | `?reason=expired` | banner warn (`role="status"`) "Session expired. Pair this device again." | R-P1-16, F7 |
| F4 Signed out | `?reason=revoked` | banner warn "Signed out from the desktop." | R-P1-16, R-P1-19 |
| F5 Not paired | `?reason=invalid`, `?reason=auth-required`, or an unknown value | banner info "This device is not paired." Never echoes the query value | R-P1-16 |
| F16 Sign-in timed out | `?reason=auth-timeout` | banner info "Ptah took too long to sign in this device. Try opening Ptah again." Button "Open Ptah" (secondary, link to `/`) above the form. The form stays for a new pairing | R-P1-11, R-P1-24 |
| F6 Code not accepted | 401 (proposed number) for wrong, expired, used, locked | Error under the code field, `role="alert"`, `aria-invalid="true"`: "Code not accepted. Ask for a new code on the desktop." Uniform: no count, no hint which check failed. Local check without a request for fewer than 8 characters: "Enter the 8 characters from the desktop." | R-P1-16, SEC-06 |
| F7 Paused | 429 (proposed number) | banner warn (`role="alert"`) "Pairing is paused. Try again later." Distinct from F6 | R-P1-16, SEC-06 |
| F8 Storage blocked on load | storage probe fails before submit | banner err (`role="alert"`) "This browser blocks site storage. Allow it for this address to pair." Form disabled. No request | R-P1-16, SEC-08 |
| F9 Not saved on desktop | 503 | banner err (`role="alert"`) "Pairing failed. Ask for a new code." | R-P1-30 |
| F10 Cannot reach desktop | network error, timeout, 502, 504 | banner err (`role="alert"`) "Cannot reach Ptah on the desktop. Check your connection and try again." | R-P1-24 wording |
| F13 Address not allowed | 403 | banner err (`role="alert"`) "This address is not allowed by the desktop." Hint: "Open Ptah with the address shown in Settings on your computer." No try counted (host rule) | RT-03, SEC-03, SEC-06 |
| F14 Could not send | 413, 415, any other status | banner err (`role="alert"`) "Could not send pairing details. Reload and try again." | RT-03 |
| F15 Storage write failed | 200, then `localStorage.setItem` throws | banner err (`role="alert"`) "This browser did not save the sign-in. Allow site storage for this address, then ask for a new code." Form enabled. The code was used. No navigation | R-P1-16, SEC-08 |
| F12 Success | 200 and the storage write succeeded | h1 "Paired"; banner info "This device is paired. Opening Ptah..."; then navigate to `/` | R-P1-16, SEC-08 |

F11 (revision 1, "Remote access is off" from an HTTP reply) is removed. A stopped listener
is F10. Close 4410 belongs to U4 (O5). The status numbers 401 and 429 for F6 and F7 are
proposals for architecture. The page keys on the reply class, and an architecture renumber
changes only the map.

### 5.5 Accessibility and touch

- Real `<label for>`. Error text linked with `aria-describedby`. `<h1>` is the only heading.
- IDs are unique per page instance. The prototype prefixes them per state (`f6-code`).
- Order: code, name, submit. Enter on either field submits.
- Focus after a reply: F6, F9, F10, F14 focus the code field. F7, F13, F15 focus the banner
  (`tabindex="-1"`). F12 moves no focus.
- Touch: inputs 48 px, button 48 px, 16 px between controls.
- Zoom: text 16 px minimum except the 14 px hint. Layout reflows at 360 px and at 200% zoom
  with no horizontal scroll.

## 6. U4 - Connection overlay and remote placeholder

### 6.1 Overlay

- Owned by the bridge (DS-8): `<div id="ptah-remote-overlay" role="dialog" aria-modal="true"
  aria-labelledby="ptah-ro-title" aria-describedby="ptah-ro-body">` on `document.body`, with its
  own stylesheet (values as 5.3). The app root gets `inert` and `aria-hidden="true"`.
- Title `<h2 id="ptah-ro-title" tabindex="-1">`. On open, focus moves to the title, or to the
  primary button in an action state. Focus stays inside (the app is inert). On close, focus
  returns to the element that had focus before the open, or to `<main>` if it is gone.
- One live region: a visually hidden `<p role="status" aria-live="polite">` inside the
  dialog. It gets "<title>. <body>" once per state change after the first open. The retry
  seconds sit in a separate meta line with `aria-hidden="true"`, outside the live region. No
  `alertdialog`, no nested `role="alert"` (DS-12).
- At 600 px or narrower: bottom sheet (full width, 16 px margin, radius 16 px). Wider:
  centered, max width 420 px. Scrim `--b1` at 82%. Buttons full width, 48 px. Escape does
  nothing. Reduced motion stops the spinner.
- No tokens, URLs with tokens, device names, or counts in any state (SEC-08, R-P1-31).

| State | Title | Body | Action | Trigger |
| --- | --- | --- | --- | --- |
| O1 Connecting | "Connecting to Ptah" | "Opening a secure connection to your computer." | none | first connect |
| O2 Reconnecting | "Reconnecting" | "The connection dropped. Ptah tries again automatically. Actions that were in progress may have failed." meta "Next try in <n> s" | none | 4408, ambiguous failure with 200 / network / 5xx |
| O3 Live connection refused | "Cannot open the live connection to Ptah" | "Ptah answers, but the live connection was refused. Check that you opened the same address you paired with." | "Retry" | 5 failed upgrades with a 200 check |
| O4 Cannot reach desktop | "Cannot reach Ptah on the desktop" | "Ptah did not answer for 10 minutes. Check that your computer is on, Ptah is open, and Tailscale is connected on both devices." | "Retry" | 10 minutes without a reconnect |
| O5 Remote access off | "Remote access is off on the desktop" | "Turn it on again in Ptah on your computer, then retry." | "Retry" | 4410 (also before auth) |
| O6 Too many tabs | "Too many open Ptah tabs for this device" | "Close other Ptah tabs on this device, then retry." | "Retry" | 4429 (also before auth) |
| O7 Address not allowed | "This address is not allowed by the desktop" | "Open Ptah with the address shown in Settings on your computer." | "Reload" | session check 403 |
| O8 Message too large | "Message too large" | "That message was too large to send. Shorten it or attach less." meta "Reloading..." (first time) | none, then "Reload" | 1009 |
| O9 Protocol error | "Something went wrong" | "Ptah and this browser disagree on the connection. Reload the page. If it keeps happening, update Ptah on the desktop." | "Reload" | second 4400 |
| O10 Signed out | "Signed out from the desktop" | "Pair this device again to keep using Ptah." | "Pair again" (link) | 4401 / 401 `revoked` |
| O11 Expired | "Session expired" | same body | "Pair again" (link) | 4401 / 401 `expired` |
| O14 Not paired | "This device is not paired" | same body | "Pair again" (link) | 4401 / 401 `invalid`, `auth-required` |
| O12 Connected | "Connected" | "Loading the latest state from your computer." | none | first successful reconnect (reload) |
| O2 @wide | (O2) | O2 at 1200 px, same IDs and copy | - | - |

### 6.2 Close and session map (R-P1-11, R-P1-24, D-45)

| Event | Bridge action | Overlay |
| --- | --- | --- |
| 4401 `auth-timeout` | Keep the token. Open `/pair?reason=auth-timeout`. No automatic retry. No session check | none (navigation, F16) |
| 4401 `expired`, `revoked`, `invalid`, `auth-required` | Delete the token. Open `/pair?reason=<exact reason>`. No session check | O11 / O10 / O14 for the moment before the navigation |
| 4400 | First time in this tab: reload once (per-tab flag). Second time: show O9 | O9 after the reload |
| 1009 | Show O8, then reload once. A second 1009 after that reload: O8 with "Reload", no automatic reload | O8 |
| 4408 | Reconnect with backoff (1 s start, 30 s max, jitter) | O2 |
| 4410 | No automatic retry | O5 |
| 4429 | No automatic retry | O6 |
| Ambiguous (1001, 1005, 1006, failed upgrade with no code, close before `auth:ok` without a table code) | `GET /api/session` with the bearer token | by reply below |
| Session 200 | Reconnect with backoff. After 5 consecutive failed upgrades with a 200 check: stop | O2, then O3 |
| Session 401 + reason | As 4401 with that reason (delete token, except `auth-timeout`) | as 4401 |
| Session 403 | No automatic retry | O7 |
| Session network error, 502, 503, 504 | Retry with the same backoff | O2 |
| 10 minutes without a successful reconnect | Stop automatic retries | O4 |
| First successful reconnect | Reload the page (P1) | O12 |
| RPCs in flight at close | Fail each at once with a transport error | (no overlay change) |

### 6.3 Remote read-only placeholder (X1)

When `isRemoteClient` is true, the 3.0 guard renders a heading "Remote access"
(`ptah-form-section`, no badge) and one `<p>` `text-base-content-muted`: "Manage remote access on
the desktop". No switch, counts, URL, status, device names, command, or link. No RPC call, also
not through batched pushes (R-P1-31).

## 7. Data the UI needs from the host

Approved by the requirements: `status` (six values, R-P1-28), `tailscaleState` (R-P1-06 enum),
`localUrl`, `tailnetUrl | null` (null unless verified or confirmed and not in conflict),
`pairedCount`, `connectedCount` (R-P1-20), the "Devices were signed out: <reason>" notice
(R-P1-34), removal results "failed" / "skipped" with reason (R-P1-07), store errors with path
(R-P1-30), pause with resume (SEC-06), the paired device label (R-P1-17, R-P1-20).

Proposed for architecture (the UI stays usable when a field is absent):

| Field | Values | Used by | If absent |
| --- | --- | --- | --- |
| `mode` | `'managed' \| 'manual' \| null` | S3 vs S5 copy | Derive from `manual.origin` presence |
| `newConnectionsPaused` | boolean (managed origin outside the 180 s window) | S10 | S10 does not render. S3 shows |
| `conflict` | `{ port } \| null` | S10C | Only S12 shows after the sign-out |
| `blockedReason` | `'funnel-ptah-port' \| 'funnel-local-target' \| 'root' \| 'store-unreadable'` | S9A, S9B, S9C, S15A | Cause from 7.1 (enable result, startup notice, store error). Never a generic notice |
| `funnelPort` | number | S9A vs S9B | 7.1: Funnel port equal to the tailnet port gives S9A, another port gives S9B. No port: S9A/B combined copy (7.1) |
| `setupFailed` | boolean | S2F | S2 ends on a terminal `local-only` result with manual steps (R-P1-28): S4 shows. Otherwise S2 stays until the next push |
| `portInUse` | number \| null | S11 | 7.1: S11 with the port of `localUrl` (the configured local port). The line "Port <n> is in use" always shows |
| `exposure` | `{ tailnetPort, localPort, whileOff }` | S8, S8-off | S8 text without numbers |
| `manual` | `{ origin \| null, exclusiveConfirmed, discovered }` | S4M, S5 | S4 without the S4M alert |
| `pairing` | `{ state: 'none' \| 'active' \| 'locked' \| 'expired' \| 'consumed' \| 'save-failed' \| 'canceled', expiresAt?, canceledBy?: 'user' \| 'replaced' \| 'disable' \| 'trust-lost' \| 'restart' \| 'sign-out' }`. Metadata only, never the code | U2 | Panel clears the code on any pairing push it cannot classify |
| `pause` | `{ resumesAt } \| null` (the global pause deadline, SEC-06) | P6, Devices row | "Pairing is paused." without a time |
| `lastPaired` | `{ label }` from the saved device record | P5, U5 | "New device paired" without a label |
| create RPC reply | `{ code, expiresAt, kind, url }` once | P1, P1L | - |
| create RPC error code | `'not-exclusive' \| 'check-unknown' \| 'manual-unconfirmed' \| 'store-unreadable' \| 'paused'` | P7 variants | Generic P7 body "Ptah could not make a code. Try again." |
| recheck RPC reply | `'match' \| 'unreadable' \| 'changed'` (UI-local lifetime) | S5R | No removal command shows. The command and its confirmation bind to the checked port and target |

### 7.1 Startup cause without the proposed fields

The cause of a failed enable or start comes from approved data only. No new host status is
necessary.

1. Source. A manual enable: the enable RPC result names the cause. An automatic start: the host
   keeps a startup notice with the cause until the desktop reads the status. Both use the
   approved causes: port in use (R-P1-04), and for `blocked` Funnel, root, or unreadable store
   (R-P1-28), with the port or path when the host has one (store errors with path, R-P1-30).
2. Local port. S11 takes `<n>` from the port of `localUrl`, which is the configured local port
   of this instance (packaged or dev, R-P1-04).

| Cause | State | Copy without the optional fields |
| --- | --- | --- |
| Port in use | S11 | `role="alert"` "Port <n> is in use. Remote access did not start." + helper "Close the program that uses port <n>, then turn remote access on again." Switch off. S12 follows when a sign-out was saved |
| Funnel, port equals the tailnet port | S9A | Full S9A copy and steps |
| Funnel, other port | S9B | Full S9B copy and steps, with "port <m>" |
| Funnel, port unknown | S9A/B | Title "Tailscale Funnel exposes Ptah" / "A Funnel makes Ptah reachable from the public internet. Ptah does not run while Funnel is on." Steps: `tailscale serve status` + Copy; "Turn off every Funnel on port 8443 or that forwards to http://127.0.0.1:<n>. Then turn remote access on again." Switch off |
| Root | S9C | Full S9C copy |
| Unreadable store | S15A | Full S15A copy with the path, action "Sign out all devices" (opens S14R) |
| `blocked` with no cause yet | S1 | Keep "Starting..." with the switch disabled until the cause arrives. Do not show a generic notice |

UI-local only (never from the host): L0, L1, P0, open confirmations, busy flags, "Copied",
validation errors, the R2 checkbox.

## 8. Developer handoff checklist

| Item | Done when | Requirement |
| --- | --- | --- |
| One section in `advanced-settings.component.ts` between lines 191 and 195, remote guard first | X1 in a remote client, no status RPC in its log | R-P1-26, R-P1-31 |
| `ptah-remote-access-setting` with L0, L1, S0 to S16 from a fake status | spec renders each state | R-P1-26 |
| Six statuses mapped per 3.2. "Suspended" only with `newConnectionsPaused` | S3, S10 | R-P1-28, R-P1-34 |
| Status in the `[status]` slot, not the hint | a11y check | NFR-09 |
| Devices row in every on state, Resume pairing during a pause | S2 to S10C | R-P1-20, R-P1-30 |
| S13 always confirms | zero-device test | R-P1-02, D-06 |
| DS-9 pair on the component host, global tokens unchanged | measured in Electron | NFR-09 |
| Manual steps for all eight reasons, command after step 1, validation table, canonical 443 | S4, S6, 3.4 | R-P1-08, R-P1-29 |
| Change / withdraw / clear with sign-out warning | S5C | R-P1-29, R-P1-34 |
| Removal recheck R1 / R2 / R3, offer cleared on push, never in S8 | S5R, S8 | R-P1-07 |
| Blocked states S9A, S9B, S9C, S15A; S2F; S8-off with S16. Cause routing per 7.1 with every optional field absent, S11 with the `localUrl` port | fakes | R-P1-28, SEC-14, SEC-21 |
| Conflict S10C: code cleared, no URL, S12 after save, S15B on failure | fake | R-P1-34 |
| U2 code only from the create reply, no copy, cleared per 4.1 | dummy-code tests (4.3) | SEC-05, SEC-16 |
| U2 states P0 to P10, focus per 4.4 | spec | R-P1-15, SEC-06 |
| `/pair` form inert without script, POST JSON, code cleared at dispatch | 5.2 | R-P1-16, R-P1-33 |
| `/pair` response map 5.4, storage write before F12 | fake fetch | R-P1-16, SEC-08 |
| Overlay map 6.2, dialog a11y 6.1 | bridge tests | R-P1-11, R-P1-24 |
| Remote placeholder text exactly "Manage remote access on the desktop" | 6.3 | R-P1-31 |
| Remote yolo selection: not a UI of this task (U6, P2) | n.a. | D8, R-P1-21 |
| Electron visual review of U1 / U2. U3 / U4 in an Electron window on the loopback URL | review | R-P1-27 |

## 9. Gate 1.7

The prototype uses theme hex values (not the shipped CSS) and covers the states above.
`proto.js` adds local transitions (section 10). No screenshots were captured by this lane.
Lane-introduced constraints are in `prototype/README.md`. Implementation starts after the
reviewer accepts the prototype.

## 10. Prototype interactions (review only)

- Theme toggle (all pages).
- `data-goto` buttons switch states inside one flow (`.flow`): U1 switch off to S13 and Cancel
  back, Sign out to S14 to success, manual field to S5, S5 change / withdraw / clear confirm
  and cancel, recheck R1 / R2 / R3; U2 Pair a device to P0 to P1, Cancel, expiry, pause to
  Resume; U4 Retry to O2.
- U3: each form calls `preventDefault()`, clears the code field, shows F2, then a scripted
  outcome per form (`data-outcome`). No network request.
- Isolated view: open `u3-pair-page.html#F6` (any state ID, also `u4-overlay.html#O3`). Only
  that state shows, at the window width. Set the window to 360 px, or zoom to 200%.
