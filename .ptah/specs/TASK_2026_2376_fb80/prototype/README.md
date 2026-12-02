# Prototype: Add machine and Machines security (TASK_2026_2376)

## How to open
Open `index.html` in any browser (no build, no network, no backend). Styling is `assets/app.css`, generated at authoring time from the project's own Tailwind + daisyUI config and `apps/ptah-extension-webview/src/styles.css`, scanning `index.html`:

```
cd apps/ptah-extension-webview
../../node_modules/.bin/tailwindcss -c tailwind.config.js -i src/styles.css \
  --content "../../.ptah/specs/TASK_2026_2376_fb80/prototype/index.html" \
  -o ../../.ptah/specs/TASK_2026_2376_fb80/prototype/assets/app.css
```

Deep links (for screenshots): `?theme=anubis|anubis-light&width=100%|760px|400px&screen=add|machines&sim=<id>&profile=trusted|remote|strict&step=1..7&ov=scope:all,ceiling:yolo&tk=failed|pending&tkdone=1&hkp=bad|ok&perr=keyring|unreachable|plain|code&sel=<machine>&panel=cp|rv|fix`.

## Controls (top bar, prototype-only)
Theme, Width (wide / 760 sidebar / 400 narrow), Screen (Add machine / Machines), Simulate (scenario), Reset flow.

Add machine scenarios: Happy path; Host key unreadable; Tunnel key install fails (rolled back); Install fails and host unreachable during rollback; SSH-assisted pairing unavailable (manual code); OS keyring unavailable; Worker unreachable.
Machines scenarios: Populated, Loading, Empty, List load error. Populated machines cover: migrated Trusted LAN verified (`gatsby`), migrated pending first reconnect (`horus`), host key changed and blocked (`chappie`), Custom (based on Remote / VPS) not hardened (`vps-ams`), Strict with keyring unavailable and worker unreachable (`lab-strict`).

## Interactive parts
Alias validation; profile radios with live settings table; Advanced overrides with weaker-than-preset warning, Reset to preset and "Custom (based on X)" label; scan state then per-profile host-key step (Trusted show, Remote confirm, Strict paste with match/mismatch gating); tunnel key install with 5 verification steps, success, rollback and rollback-pending; explicit workspace choice (nothing preselected, All gated by override); SSH-assisted or manual 8-cell code pairing with paste support; keyring, plaintext-confirm and unreachable errors; summary; Machines list with arrow-key navigation; Change profile (with requirements), Re-verify host key (confirm or paste), Fix (tunnel key, keyring), Retry now, Remove confirmation.

## Screenshots (`screenshots/`, rendered headless Chromium via ptah_browser, file://)
Dark: add-profile-dark, add-hostkey-strict-mismatch-dark, add-workspaces-strict-dark, add-pair-keyring-error-dark, add-hostkey-remote-narrow-dark (400), add-tunnel-install-failed-strict-narrow-dark (400), machines-hostkey-changed-dark, machines-empty-narrow-dark (400), machines-migrated-pending-narrow-dark (400).
Light: add-profile-custom-light, add-tunnel-rollback-pending-light, add-summary-narrow-light (400), machines-fix-keyring-light, machines-change-profile-narrow-light (400).
Not captured as images: loading skeletons, list error, keyboard focus ring, 760px width. They are reachable in the prototype but were not rendered into screenshots; do not count them as reviewed.

## Project rules [project-rule]
- Tokens and components from `apps/ptah-extension-webview/tailwind.config.js` (themes `anubis`, `anubis-light`; `text-base-content-muted`, `text-state-*`, `surface-*`), `libs/frontend/ui` button/badge/form-control CSS (`data-ptah-button`, `data-ptah-badge`, `data-ptah-control`).
- Status is a badge, not a button (ui-ux-designer skill). One primary action per surface.
- Machine list row keyboard model: single listbox, arrow keys, from `machine-list.component.ts`.
- Remote session panes unchanged (decisions D7).

## Lane-introduced constraints
[lane-proposed] L1. Machine list rows render the state label in `text-base-content` with only the glyph coloured, because `text-state-err` on the selected row (dark, about 4.07:1) misses AA for 12px text. Inline risk phrases ("host key changed", "not hardened") use `font-semibold text-base-content`.
[lane-proposed] L2. Access mode (read-only / read-write) carries the "Saved — enforced in a later update" label as well as ceiling, lifetime and audit (D6 names only three; mode is also not enforced in Step 1).
[lane-proposed] L3. Only an override weaker than the preset changes the label to "Custom (based on X)"; a stronger override shows an "Overridden" tag and keeps the preset name.
[lane-proposed] L4. Mixed-case labels; stepper becomes a wrapped row below 768px.

## Deviations
- Local Inter/Cinzel/JetBrains Mono font files are not copied; the prototype falls back to the system font stack. Layout widths of text may differ slightly from the app.
- Glyph icons are Unicode (✓ ✕ ⚠ ○ ●), not the app's icon set; implement with the existing icon components.
- Narrow Machines view stacks the list above the detail; the real app's narrow return-to-list behaviour (parity inventory) stays as is.
- Prototype helper buttons ("Paste matching", "Paste mismatching") exist only to demo the Strict check; they are not product UI.

## Parity mapping
See `../design-spec.md` section 11.

## Revision 1

The prototype was rewritten for the Gate 1.7 review (`../review-design.md`, verdict REVISE). The
specification for this revision is `../design-spec.md` §14. The click-test results, the screenshot list
and the contrast measurements for this revision are in `revision-1-evidence.md`. Earlier text in this
README that names the 14 old screenshots or the `hkp`, `perr`, `tk`, `tkdone` parameters is out of date.
The old screenshots were deleted.

| Finding | Change |
| --- | --- |
| F1 (Blocking) workspaces and pairing | Pre-pair `workspace list` with loading/ready/empty/unavailable/stale states and stable IDs; "All" = explicit list; exact copyable `pair --workspace … --ttl 10m` command; storage preflight; grant validated before the credential is stored; mismatch self-revokes with "revoked" / "cleanup failed" outcomes. |
| F2 (Blocking) Connected while unmet | Four independent states (host trust, tunnel key, credential storage, connectivity); "Connected" only after revalidation + reconnect; shared settings editor with draft vs saved, Reset, kept overrides, host validation. |
| F3 (Serious) stale host-key check, migration | Check snapshot invalidates on any edit; distinct trust states; horus migration auto-pins and establishes the worker ID. |
| F4 (Serious) tunnel enforcement, rollback | Enrolled machine becomes its own row; Remote skip/failure → Not hardened; persisted cleanup pending reopened by Fix; retry can fail then succeed; fragment labelled illustrative; removal via alias identity. |
| F5 (Serious) keyring and async | Copy from the effective storage setting; preflight; cleanup-failure outcome; "Check keyring again" (no transfer); async results bound to the active operation; Back/Cancel disabled while busy; distinct connection errors. |
| F6 (Serious) Keep crosswalk | Row-level crosswalk for all 26 Keep rows (spec §14.5); Add Cancel returns to Machines; locked-alias Re-pair runs trust/tunnel prerequisites first. |

Deep links in the page script: `screen`, `sim`, `simm`, `list`, `sel`, `panel`, `profile`, `ov`, `step`,
`repair`, `alias`, `tk=0`, `ws=0`, `mobile=0`.

### Lane-proposed constraints (for Gate 1.7)

- L1–L4 from round 0 are kept unchanged.
- L5: a "Not hardened" or "Cleanup pending" row state shows even when the effective settings allow the
  missing item, so the state of the machine is always visible.
- L6: the Security card uses the four-state layout (host trust, tunnel key, credential storage,
  connectivity) with a separate "Current workspace grant" card.
