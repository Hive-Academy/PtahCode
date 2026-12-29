# Prototype - P1 remote access UI (U1 to U4), revision 2

Open the four HTML files in any browser. All states of `../design-spec.md` (revision 2) show
side by side. The external `proto.js` adds:

- "Toggle dark / light" (both themes).
- Isolated view: add `#<state-id>` to the URL (for example `u3-pair-page.html#F6`,
  `u4-overlay.html#O3`, `u1-settings.html#S10`). Only that state shows, at the window width.
  Use it for the 360 px and 200% zoom checks of U3 and U4.
- Local transitions (`data-goto`): U1 S3 (switch off to S13 and Cancel, Sign out to S14, busy,
  success), U1 S5 (change, withdraw, clear confirmations; recheck R1, R2 with the explicit
  check, R3), U2 flow (Pair a device, P0, P1, New code, Cancel, expiry, paused, Resume), U4
  flow (O5 Retry to O1).
- U1 S4 and S4M address field: validation errors, canonical origin (port 443 omitted), and the
  exclusive-use checkbox that binds to the valid origin and resets on each edit.
- U3 forms: `preventDefault()`, the code field clears at dispatch, F2 shows, then an outcome.
  No network request.

| File | Surface | States |
| --- | --- | --- |
| `u1-settings.html` | U1 Settings > Advanced section | L0, L1, S0 to S16 with S2F, S4M, S4V, S8-off, S9A to S9C, S10C, S14R, S15A to S15C, S3@320 |
| `u2-pairing.html` | U2 inline pairing panel | Flow, P0 to P10 with P1L, P1H, P1@320 |
| `u3-pair-page.html` | U3 `/pair` page at 360 px | F1 to F16 (F11 retired) |
| `u4-overlay.html` | U4 overlay, X1 placeholder | Flow, O1 to O14 with O8-again, O2-wide, X1 |

Notes: theme values are hex conversions of the Anubis and Anubis Light themes. Sample values
(host `my-laptop.tail1234.ts.net`, ports 8443 and 51901, code `7K3M-Q9XD`) are examples only.
The U3 file has no inline script, inline style, event attribute, form `action`, or field
`name`, so it is inert without script (as R-P1-33 and design-spec 5.2 require of the real
page). No screenshots were captured. Visual review of the real UI happens in Electron only.

## Lane-introduced constraints

- [lane-proposed] Host fields "proposed for architecture" in design-spec section 7 (`mode`,
  `newConnectionsPaused`, `conflict`, `blockedReason`, `funnelPort`, `setupFailed`,
  `exposure`, `manual.discovered`, `pairing` metadata, `pause`, `lastPaired`, create error
  codes, recheck reply). Each has a fallback when absent.
- [lane-proposed] "Suspended" is a display label only, for `tailnet-available` with
  `newConnectionsPaused` (DS-5, DS-6).
- [lane-proposed] DS-9 scoped danger color pair on the component host. Global tokens unchanged.
- [lane-proposed] DS-11 neutral status badges with an ink glyph.
- [lane-proposed] F16 banner copy for `?reason=auth-timeout`, P1H, P10, S2F, S4M, S8-off copy.
- [lane-proposed] Status numbers 401 (F6) and 429 (F7) for `/api/pair` are proposals.
- [lane-proposed] Pairing code shown as `XXXX-XXXX`, not the brief's "6-digit" (DS-1).
- [lane-proposed] No "Check again" button. Fix steps say "quit and reopen Ptah" (DS-7). Quitting keeps tailnet devices paired, subject to the next preflight. Loopback-paired browsers must pair again (D-42).
- [project-rule] Pairing page header policy and no inline script: `task-description.md` R-P1-33.
