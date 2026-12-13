# Visual review P1 - Remote access settings (TASK_2026_2458_c54c, PR #1792)

**Verdict: PASS (with one serious, non-section-local finding to track)**

## Environment
- Real Electron app (dist/apps/ptah-electron/main.mjs), Playwright `_electron.launch`, isolated HOME / user-data-dir / PTAH_DB_PATH (all removed afterwards, app closed).
- Settings > Advanced > Remote access. Remote access enabled once; it bound `127.0.0.1` only (`BIND_HOST`, libs/backend/remote-access/src/lib/remote-access.constants.ts:6). Tailscale is absent, so no tailscale command was run.
- Themes: `anubis` (dark) and `anubis-light` set via the axe-helper attributes (no theme switch driven through the UI; Glass theme not covered). Windows: 1400, 900 and 600 px wide. Scripts: .ptah/tmp/visual-p1/run.cjs, raw log log.json.
- Not reachable here: pairing panel, non-empty device list, tailnet-active state, error alerts (S15*), toasts. Tailscale-active states are unreviewed.

## Findings
| # | Severity | State | Description | Likely cause |
|---|---|---|---|---|
| 1 | Serious | Enabled, no Tailscale, dark | axe `color-contrast` 2.94:1 on the "Set up Tailscale by hand" info alert (title and body #e8e6e1 on #3b82f6; needs 4.5:1). The orange warning alert next to it is dark text on solid orange and reads as loud. Light theme passes axe. Shared alert fills, not section CSS. | libs/frontend/ui/src/lib/foundation/alert.component.ts:19-22 (tone classes); used at remote-access-section.component.html:251,256,273 |
| 2 | Minor | Enabled | Two stacked solid alerts (info and warning) fire together when Tailscale is absent. The warning "Tailnet path unavailable: Tailscale changes the Host header" is odd with "Tailscale is not installed" and may be redundant or misleading in this state. Check the intended precedence. | remote-access-section.component.html:251 vs 273 |
| 3 | Minor | Off and enabled, dark | The "Preview" badge glyph `i` renders as a thin bar. | .ra-glyph, remote-access-section.component.css (~line 33) |
| 4 | Minor | Enabled | Helper text "Enter the tailnet address to allow remote browsers." sits very close to the Devices row, and the disabled "Confirm address" button is low contrast (expected for disabled). | remote-access-section.component.html |
| 5 | Info | All | The Download Tailscale link is a 32 px tall button-like link and is fine. The toggle is 32x20 (meets the 24 px AA target-size minimum). The section's own controls are all at least 24 px. | n/a |

## Checks with no defect
- Layout: no horizontal overflow at 1400, 900 or 600 px (document and section scrollWidth equal clientWidth). At narrow widths the form-section stacks (aside above fields) and the rows reflow (see 22-narrow900-enabled-*.png). Code/command boxes scroll internally (`ra-scroll`) instead of clipping.
- Alignment and spacing match sibling sections (same `ptah-form-section` grid, 2-column aside/fields, border-bottom divider, `--ptah-*` gap tokens).
- Semantics: toggle is `role=switch` with a `<label for>` and `aria-describedby="remote-access-status"`; the status is `role=status`. The headings use h3 like siblings.
- Focus order (enabled): switch, Copy loopback URL, Download link, Copy command, Tailnet address input, (exclusive checkbox), Pair a device, Sign out. It is logical, and every stop has a visible ring (2 px solid). The switch and input show a focus box-shadow or border rather than an outline (outline none), which is visible in focus-enabled-dark-0/1.png.
- axe (section scoped): off state 0 violations in dark and light. Enabled: light 0, dark 1 (finding 1).

## Screenshots (.ptah/tmp/visual-p1/)
- Off: 10-default-off-dark.png, 10-default-off-light.png (plus `-section` crops)
- Narrow: 11-narrow900-off-{dark,light}.png, 12-narrow600-off-dark.png
- Enabling: 20-enabling-dark.png
- Enabled (Tailscale absent, manual command hint): 21-enabled-{dark,light}.png, 22-narrow900-enabled-{dark,light}.png
- Focus: focus-off-*.png, focus-enabled-{dark,light}-{0,1}.png
- Device list shows empty ("0 paired, 0 connected now.") in the enabled shots, with Pair a device and Sign out all devices buttons.
