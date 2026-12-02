# Visual check (Electron, after-fix state only)

Build: `nx build-dev ptah-electron` + `nx copy-renderer-dev ptah-electron`, current working
tree (the 3-file fix, uncommitted). Launched
`node_modules/electron/dist/electron.exe dist/apps/ptah-electron/main.mjs --remote-debugging-port=9334`,
attached with Playwright `chromium.connectOverCDP`. Theme forced to `data-glass="off"`,
`data-theme="light"` (Anubis Light, non-glass) via `document.documentElement.setAttribute`.
Settings > Providers page.

## Finding 1 — modal vs drawer backdrop

| Overlay | Trigger | `background-color` | `backdrop-filter` | classes |
|---|---|---|---|---|
| Modal | "Add Ptah CLI instance" | `rgba(0, 0, 0, 0.6)` | `blur(2px)` | `cdk-overlay-backdrop cdk-overlay-dark-backdrop ptah-modal-backdrop cdk-overlay-backdrop-showing` |
| Drawer | aria-label "Kimi Code: Connected. ... Open connection details." | `rgba(0, 0, 0, 0.6)` | `blur(2px)` | `cdk-overlay-backdrop cdk-overlay-dark-backdrop ptah-drawer-backdrop cdk-overlay-backdrop-showing` |

**PASS.** Both backdrops now compute to the identical `rgba(0, 0, 0, 0.6)` + `blur(2px)`,
matching the shared `:is(.ptah-modal-backdrop, .ptah-drawer-backdrop)` rule.
Screenshots: `screenshots/modal-backdrop-after-anubislight.png`,
`screenshots/drawer-backdrop-after-anubislight.png`.

## Finding 2 — popover shift ("Reassign main agent")

Trigger: aria-label "Change main agent: provider, model and effort" (`ptah-select` /
`PtahRichSelectComponent`). `.cdk-overlay-pane` `getBoundingClientRect()` polled every 15ms
from the moment the pane first exists (frame 0 proxy) and again after a further 320ms.

| Sample | x | y | width | height |
|---|---|---|---|---|
| At insertion | 58 | 8 | 352 | 395 |
| +320 ms | 58 | 8 | 352 | 395 |

**PASS.** No shift at all between insertion and settle — identical rect on both reads.
Screenshot: `screenshots/popover-reassign-after.png`.

## Not done (budget cap hit mid-check)

A true **before** comparison (reverting the 3 files, rebuilding, relaunching Electron, then
restoring the fix and rebuilding again) was not completed: each `nx build-dev` +
`nx copy-renderer-dev` cycle took ~1.5 + ~3.5 minutes, and the session's usage budget was
flagged as exhausted after the after-state checks above. The visual-review.md numbers already
establish the pre-fix baseline independently (modal `rgba(0,0,0,.32)` no blur vs drawer
`rgba(0,0,0,.6)`+`blur(2px)`; popover pane moving 6-12px ~250ms after insert), so the after-state
numbers above are read against that documented baseline rather than a freshly reproduced one.

Electron (PID 26508, port 9334) was verified as the process this check launched (matched by
exact command line) and was stopped; port 9334 confirmed free afterward. No other process was
touched.
