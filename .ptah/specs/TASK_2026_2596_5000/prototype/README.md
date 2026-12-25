# Get ready prototype

Status: revision 2. The user approved the flow at Gate 1.7; the round 2 re-check of the open review items is pending. Specification: [../design-spec.md](../design-spec.md).

## Open it

Open `index.html` in a browser. It is one file, without a server or network. Press "DEMO" (right edge, dashed) to switch the theme, reduced transparency and state, and to choose what the next check, install, cancel or step change does. The panel is not product UI.

The flow is clickable from Connect to Choose a path. Timers stand in for host work. Nothing is installed or sent.

`node capture.js` writes `screenshots/<state>-<theme>-<width>.png` and prints all checks. `--fast` skips the images and the contrast pass. Before-and-after sheets: `screenshots/compare/`; revision 0 images: `screenshots/before/`.

## Verification done

Playwright Chromium on the static file. No Electron run was made.

- 96 presets, dark and light, 1280 and 480px, with normal and reduced transparency: no script errors, no network requests, no horizontal overflow (five presets use an 85-character name), at most one primary button per view, no unnamed control, no button, link or field below 24x24px.
- Rendered text contrast on the real scene: lowest 5.05:1 dark, 4.67:1 light, 4.57:1 with reduced transparency. Limits of the method: design-spec section 9.
- 61 scripted behavior checks passed: submit guard, leave dialog, Git question, cleared codes, Home link and strip words, pending connection, opening, manual and assisted controls, lanes, Home, focus, and one keyboard path from install to Git access.
- Revision 2: 50 scripted checks for the open review items passed (see ../design-revision-2-report.md).
- Heights at 1280x800: design-spec section 7.
- 30 states captured as 120 images, plus 2 with reduced transparency. About 15 were looked at, in both themes and at both widths. Not every image was opened.
- Not tested: screen readers, 200% zoom, widths below 480px, hover and focus contrast, forced colors, Windows and macOS rendering.

## Demo-only stubs

These do not show product behavior:

- The dashed folder picker stands in for the native picker.
- `/opt/read-only` and `broken-app` only trigger the "not writable" and "could not open" states. Retry opening always succeeds.
- Test, Check again for lanes, Change order, Add instance, Add API key, Troubleshooting and all links that leave Ptah only announce or open a placeholder page.
- The settings, chat and path pages are placeholders. "Accounts unavailable" shows only its Retry and Back to setup.
- Sign-in, install and Git checks end after a fixed time with the result chosen in the demo panel.
- The lanes list is a reduced mock. Production reuses the matrix with all its controls.

## States

| Group | States |
| --- | --- |
| Connect | missing, installing, failed, stopfail, signin, waiting, ready, checking, check-failed, stale, switch, switch-workspace, switch-locked, codex-code, details, fifth-open, other, unreadable |
| Project | nofolder, folder, opening, openfail, background, finished, routefail, skipped-strip, longname |
| GitHub setup | checking, missing, installing, failed, old, signedout, manual, code, waiting, browser, expired, refused, checkfail, nogit, oldgit, signedin, plaintext, unknown-store |
| Clone | list, loading, empty, nomatch, offline, paste, badurl, nodest, selected, running, stopfail, exists, partial, noaccess, disk, openfail, consent, declined, success, readonly, inconclusive, longname, running-long |
| Create | empty, form, invalid, more-public, orgs-fail, taken, running, unknown, namesake, absent, clonefail, success, longname |
| CLI tools | default, installing, failed, guide, signin, partial, readfail, none |
| Choose a path | folder, nofolder, status-fail, openfail, longname, accounts-fail |

By clicking only: the leave dialog and its stopping, stopped and stop-failed views, clean cancel, forbidden visibility (owner `octo-locked`), load more.

In the specification but not drawn: save outcome notices, install failure variants, denied creation, stale owner, Codex below 0.177.3, Claude account repair, Copilot on Windows without winget, hosts without `cliSetup`, setup runs, knowledge base, lane editor, reorder mode.

## Project values and proposed values

Copied from the project: theme colors, state inks, glass fills, lines, sheen, shadows, scene tint and radii of `ptah-glass` and `ptah-glass-light`; spacing, type, control and icon sizes; the scene image (213 KB, embedded); lucide icon paths; vendor marks; provider names and install commands. Sources are in design-spec section 4.

Approximated or proposed (`[lane-proposed]`):

- Alpha fills use `color-mix` in place of the `oklch(var() / a)` form. The grain texture and the masked edge are not drawn.
- The reduced-transparency hatch is copied to one switch (`data-rt`). Glass effects off, software rendering and more-contrast hatches are not copied.
- Pane widths, compact strip, sticky action bar, mono text at 12px, code size, timings, sample data.
- Without a system preference for light, the page opens dark.

## Lane-introduced constraints

- `[lane-proposed]` At most one filled gold button per view.
- `[lane-proposed]` No disabled Continue; the action bar gives a short reason.
- `[lane-proposed]` Connect uses one column of rows (G5; the coordinator relayed the user's approval of the flow).
- `[lane-proposed]` No text below 12px.
- `[lane-proposed]` An icon-only button needs an accessible name and a tooltip, and never stands for an action with an outside effect.

Parity: see [../parity-inventory.md](../parity-inventory.md) and design-spec section 10. No capability is removed beyond D5.
