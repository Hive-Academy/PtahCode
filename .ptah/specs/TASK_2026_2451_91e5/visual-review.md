# Visual review — TASK_2026_2451_91e5 (Electron)

## Verdict

**PASS** — 8/10.

Both jobs were performed in a real Electron window.

- **Job 1 (TASK card):** captured for the first time, in `anubis` and `anubis-light`, at both
  sides of the 380 px container boundary and in six states. Every value the design spec
  predicts for the card, the four flattened panels, the drawer and the preview is confirmed
  against the running build. 0 visual-breaking, 0 serious.
- **Job 2 (glass contrast):** measured. **All six glass combinations clear the 3:1 non-text
  floor.** `--elev-block-ink` measures **4.93:1** on `ptah-glass` and **3.60:1** on
  `ptah-glass-light` against the plane the card actually sits on. The spec's conditional
  remediation (raising the dark mix 55 % → 60 %) **is not needed**; no change was made.

Findings: 0 visual-breaking, 0 serious, 1 moderate (pre-existing, not introduced by this
commit), 2 minor. Nothing blocks merge.

The score is 8 rather than 9-10 because one alignment defect is visible inside the card at
the wide dock and the shipped token set does not match the number the design spec and the
commit message both state; it is not 7 because every measured value in the restyle itself —
ink, fill, offset, boundary, flattened panels, preserved fills, state transitions, text and
state-ink contrast — matched the specification exactly, in four theme families.

---

## Environment

| Item | Value |
| --- | --- |
| Build under review | commit `ccb5b72313`, worktree head `d3b94fb082` |
| Main bundle | `dist/apps/ptah-electron/main.mjs` (13 Dec 00:59) — **not rebuilt**, mtime unchanged |
| Renderer bundle | `dist/apps/ptah-extension-webview/browser` (13 Dec 01:00) — **not rebuilt**, mtime unchanged |
| Launch | `node apps/ptah-electron/scripts/launch.js --user-data-dir=<worktree>/.ptah/tmp/2451-electron-profile --remote-debugging-port=9345 --disable-gpu --disable-gpu-compositing --disable-software-rasterizer --no-sandbox` |
| Profile | `<worktree>/.ptah/tmp/2451-electron-profile` (isolated, created for this review) |
| CDP | `http://127.0.0.1:9345`, driven by Playwright `chromium.connectOverCDP` |
| Electron PIDs | launcher `208174`, main `208182` (first attempt: launcher `203837`, main `203855`) |
| Window | `Emulation.setDeviceMetricsOverride` 1480 × 920; dock 300 / 336 / 460 px |
| Themes | `anubis`, `anubis-light`, `ptah-glass` × {temple, aurora, ember}, `ptah-glass-light` × {temple, aurora, ember} |
| Scripts | `.ptah/tmp/2451-electron/{probe,explore,test-seed,review,measure,recompute,final,glasscheck,hover-glass,restore}.cjs`, `seedlib.cjs`; raw data `review.json`, `measure.json`, `contrast.json`, `final.json`, `hover-glass.json` |
| Logs | `.ptah/tmp/2451-electron.log` (first attempt), `.ptah/tmp/2451-electron2.log` |

### One precondition had to be met before anything could render

`dist/apps/ptah-electron/renderer/` **did not exist**. `apps/ptah-electron/src/activation/post-window.ts:88`
loads `path.join(__dirname, 'renderer', 'index.html')`, so the first launch loaded
`chrome-error://chromewebdata/` and showed nothing. See `## Decisions` below. I ran
`node apps/ptah-electron/scripts/copy-renderer.js`, a pure copy-and-patch script that
compiles nothing, to materialise that directory from the already-current webview build, and
**removed the directory again at the end**, so `dist/` is byte-for-byte as I found it.

### What was seeded (temporary, in-memory) and what was restored

The fresh profile holds one session with no linked task, so `SessionTaskReader.state()` was
`null` and the TASK section rendered nothing. Seeding used the app's own objects through
`window.ng`, with no RPC, no agent and no persistence:

- `ng.getComponent(<ptah-inspector-task-section>)` → the component-scoped `SessionTaskReader`.
  `reader.state`, `reader.preview` and `reader.progress` (own instance properties) were
  replaced with plain functions returning a fabricated `TaskSectionData` (`in_progress`,
  10 documents, 2 directories, 2 reviews, `progress {done:4,total:7,source:'batches.md'}`,
  a worktree resolution with `otherWorktreeCount: 2`, 2 related tasks). Each replacement reads
  the **real** `reader.settled` signal first, so Angular's reactivity drives them.
  Originals were kept on `window.__2451`.
- Theme switching used **only** `data-theme`, `data-theme-mode`, `data-glass`,
  `data-glass-mode` and `data-scene` on `<html>`.
- `InspectorDockController.preview(w)` (the transient drag draft) for dock width. For the two
  wide-dock glass captures only, `localStorage['ptah.inspector-dock-width.v1']` was set to
  `460` and then restored to its original `null`.

**Restore verified** (`restore.cjs`): attributes back to `ptah-glass` / `dark` / `on` / `dark` /
`temple`; `window.__2451` deleted; `reader.state()` null again and no task card in the DOM;
dock draft cleared; device-metrics override cleared (viewport back to the native 645 × 738);
and a full `localStorage` diff against the pre-seed snapshot (`ls-snapshot.json`) reporting
**`{added: [], removed: [], changed: []}`**.

**Cleanup:** PIDs `208182` then `208174` were signalled by explicit PID after confirming both
command lines contained the isolated profile path; port 9345 is closed and no process on that
profile remains. No other process was signalled. The only Electron-family process still
running is `/opt/Ptah/chrome_crashpad_handler`, which belongs to the user's installed app and
was never touched. `dist/apps/ptah-electron/renderer/` removed; `main.mjs` and
`browser/index.html` mtimes unchanged.

---

## Captures

65 PNGs in `.ptah/specs/TASK_2026_2451_91e5/screenshots/electron/`. The ones that carry a
finding or a measurement:

| State | Theme | Container | Offset | File |
| --- | --- | --- | --- | --- |
| TASK section, resting | anubis | 449 px | 4 px | `task-card-anubis-w460-resting.png` |
| TASK section, resting | anubis-light | 449 px | 4 px | `task-card-anubis-light-w460-resting.png` |
| TASK section, resting | anubis | 325 px | 3 px | `task-card-anubis-w336-resting.png` |
| TASK section, resting | anubis-light | 325 px | 3 px | `task-card-anubis-light-w336-resting.png` |
| Worktree + source + related revealed | anubis / anubis-light | 449 px | 4 px | `task-card-anubis-details-open.png`, `task-card-anubis-light-details-open.png` |
| Documents + Folders drawers open, preview visible | anubis / anubis-light | 449 px | 4 px | `task-card-anubis-docs-open.png`, `task-card-anubis-light-docs-open.png` |
| Digest error strip (`status: 'error'`) | anubis / anubis-light | 449 px | 4 px | `task-card-anubis-error-strip.png`, `task-card-anubis-light-error-strip.png` |
| Hover | anubis / anubis-light | 449 px | 4 px | `task-card-anubis-hover.png`, `-hover-fill.png`, light equivalents |
| Focus-within (branch chip focused via Tab) | anubis / anubis-light | 449 px | 4 px | `task-card-anubis-focus.png`, `task-card-anubis-light-focus.png` |
| Card, glass | ptah-glass × temple/aurora/ember | 326 px | 3 px | `task-card-ptah-glass-{temple,aurora,ember}.png` |
| Card, glass | ptah-glass-light × temple/aurora/ember | 326 px | 3 px | `task-card-ptah-glass-light-{temple,aurora,ember}.png` |
| Card, glass, wide dock | ptah-glass, ptah-glass-light | 450 px | 4 px | `task-card-ptah-glass-temple-w460.png`, `task-card-ptah-glass-light-temple-w460.png` |
| Card at `INSPECTOR_MIN_WIDTH` | ptah-glass temple | 290 px | 3 px | `task-card-ptah-glass-temple-dock-min.png` |
| Whole window (scene visibility evidence) | ptah-glass × 3 scenes | — | — | `glass-window-ptah-glass-{temple,aurora,ember}.png` |
| Dock-sized plates used for pixel sampling | all 8 theme/scene combinations | — | — | `measure-dock-*.png`, `final-dock-*.png` |
| 4× magnified card corners (edge + offset) | 6 combinations | — | — | `zoom-edge-tl-*.png`, `zoom-shadow-*.png` |

---

## TASK card findings

### Conformance confirmed against `design-spec.md`

Every row measured live through CDP on the running build, at container 449 px unless noted.

| Spec requirement | anubis (dark) | anubis-light | Verdict |
| --- | --- | --- | --- |
| Card fill is a wash, not a plane | `oklch(0.925095 0.00705 88.6451 / 0.02)` → renders `#17171a`, a **1.04:1** step off the rail | `oklch(0.23574 0.066 313.189 / 0.035)` → `#f2efee`, **1.07:1** | ✅ exactly the spec's 2 % / 3.5 % and 1.04 / 1.07 |
| 1 px ink edge | `1px` `oklch(0.593655 0.0075 15.2758)` = **`#837d7d`** | `1px` `oklch(0.60681 0.035 4.78198)` = **`#957a7f`** | ✅ identical to the spec's predicted hexes |
| Solid zero-blur offset shadow | `… 4px 4px 0px 0px` | `… 4px 4px 0px 0px` | ✅ |
| 3 px offset at ≤ 380 px container | 325 px → `3px 3px 0px 0px` | 325 px → `3px 3px 0px 0px` | ✅ boundary behaves as specified; also 290 px → 3 px, 450 px → 4 px |
| `rounded-box` kept per theme | 12 px | 16 px | ✅ the per-theme radius difference is preserved |
| Hover fill | 2 % → **3.5 %** (`#17171a` → `#19191d`) | 3.5 % → **7 %** (`#f2efee` → `#ede9e9`) | ✅ |
| Focus-within swaps to ink-strong | border + shadow → `oklch(0.704135 0.00735 39.7322)`, offset stays 4 px | → `oklch(0.458382 0.0474 344.145)`, 4 px | ✅ including the repeated narrow-container rule |
| Digest metrics well flattened | `background-color: rgba(0, 0, 0, 0)`, border `…/0.14` kept | same | ✅ |
| Digest error strip flattened | `rgba(0, 0, 0, 0)`, hairline kept | same | ✅ captured in the `error-strip` shots |
| Worktree + source detail lines flattened | `rgba(0, 0, 0, 0)` ×2, hairline kept | same | ✅ captured revealed in `details-open` |
| Documents drawer **keeps** `--surface-3` | `oklch(0.259365 0.0207655 284.872)` | `oklch(0.919214 0.00614 54.5612)` | ✅ |
| Document preview **keeps** `--surface-1` | `oklch(0.216631 0.0111986 285.43)` | `oklch(0.944387 0.00664 60.8401)` | ✅ visible in `docs-open`: rail → card → drawer → preview reads as four distinct depths |
| No horizontal overflow | dock `scrollWidth === clientWidth` at 300 / 336 / 460 | same | ✅ |

The absence card (`data-testid="task-absent"` / `task-carrier-missing`) shares the class
string and was not reachable from a ready digest; see `## Not captured`.

### Findings

| ID | Severity | State + theme | Screenshot | What is wrong | What the spec expects |
| --- | --- | --- | --- | --- | --- |
| V1 | Moderate | Resting, container 449 px and 290 px, both themes and both glass themes | `task-card-anubis-w460-resting.png`, `task-card-anubis-light-w460-resting.png`, `task-card-ptah-glass-temple-dock-min.png` | In the 4-up metrics grid, the label **"Pending you" wraps to two lines** while "Decisions", "Questions" and "Entries" stay on one, so its value `1` sits a full line below `6`, `2` and `14`. With the well's fill removed, that ragged baseline is now the most conspicuous thing inside the card — the hairline box no longer visually groups the four cells. Same wrap at 290 px in the 2×2 layout. | `design-spec.md` `## Intent`: "Nothing else changes — no DOM node … no density switch". The commit does **not** touch `.task-stats` (`inspector-task-section.component.ts:1639`, `:1681`), so this is **pre-existing** and not introduced here. Recorded because the flattening makes it newly visible. Fix belongs in a follow-up: give `.task-stat` labels a consistent two-line box, or align the values to a shared baseline. |
| V2 | Minor | All themes | `apps/ptah-extension-webview/src/styles.css:254-265`, `:268-280` | The shipped CSS defines **eight** new custom properties — `--surface-block-fill`, `--surface-block-fill-hover`, `--elev-block-ink`, `--elev-block-ink-strong`, `--elev-block-shadow`, `--elev-block-shadow-sm`, **`--elev-block-shadow-strong`**, **`--elev-block-shadow-strong-sm`**. The design spec's `## Tokens` table names six, and the commit message for `ccb5b72313` says "Six new custom properties". No visual consequence; the two extra names are what the focus rules use. | Reconcile the authority document and the commit record with the shipped token set, or fold the two `-strong` shadows back into literal declarations as the spec wrote them (`design-spec.md` `## TASK card`, the `.task-block-card:has(:focus-visible)` block). |
| V3 | Minor | All themes | `inspector-task-section.component.ts` inline styles, opaque-fallback block | The implementation widened the opaque-surface fallback to `@media (prefers-reduced-transparency: reduce), (prefers-contrast: more)`; the spec's CSS block names only `(prefers-contrast: more)`. | Benign and arguably better — it matches the gate at `styles.css` `STY:3986`, which keys the dock's glass tile rewrites on *both* preferences. Recorded only so the spec text and the code agree. Verified in the running app that **neither** preference is active here (`prefers-reduced-transparency: no-preference`, `prefers-contrast: no-preference`), so the measured values are the glass-on path, not this fallback. |

Nothing clips, nothing overlaps, nothing overflows, nothing is unreachable, and no element in
the card lost a visible focus indicator.

---

## Glass contrast measurement

### Method

`--elev-block-ink` is mixed with `oklch(var(--b1))`, so it resolves to an **opaque** colour and
needs no compositing model. Two independent reads were taken and cross-checked:

1. `getComputedStyle(card).borderTopColor`, converted oklch → sRGB.
2. The **rendered block-shadow band** — the 3-4 px zero-blur offset is the ink laid flat over
   the backdrop, so its pixels *are* the ink. Sampled from a dock-sized `Page.captureScreenshot`
   with `sharp`, taking the modal colour of the band.

The two agree to the byte in all four theme families (`#837d7d`, `#957a7f`, `#858887`,
`#837d94`), which is the strongest available check that the measurement is sound.

"What is behind the card" was read as real composited pixels from the same screenshot, in the
12 px section gutter 6 px clear of the card's left border and 9 px clear of the shadow's outer
edge, sampled on every scanline beside the card. Two contaminants were identified and excluded
by position rather than by value: the dock's leading-edge **resize grip** at x ≈ 5-7 px
(`#929190` dark / `#7d6e81` light) and the accent drag indicator at x ≈ 1 px.

### The finding that settles it: the scene does not reach the dock

`glass-window-ptah-glass-temple.png` shows the temple scene painting normally at the window's
outer edges, and the `temple-bg.webp` asset loads (`2752 × 1536`, verified by an in-page
`Image`), so glass is genuinely rendering despite `--disable-gpu`. But inside the inspector
dock, **1800 sampled gutter pixels beside the card returned a single distinct colour** in every
glass theme — `#16191d` on `ptah-glass`, `#f7f3fd` on `ptah-glass-light`, equal to each theme's
`--b1`. The scene reads through the dock not at all; an opaque plane sits between them. The
`aside[data-inspector-dock][data-glass-surface='chrome']` element itself computes
`background-color: rgba(0,0,0,0)` and `backdrop-filter: none`, so the plane is painted by an
ancestor I did not identify — but 1.4.11 is about the composite, and the composite is flat.

Consequently the spec's stated hazard — "a 6 % content veil over an 18 % base, under a 70 %
tint, plus grain and a sheen line" and "the brightest patch that falls under the rail" — **does
not arise for this card**. Temple, aurora and ember produce byte-identical gutter samples.

### Results

| Theme | What is actually behind the card | Ink | Measured ink contrast | vs 3:1 | Method |
| --- | --- | --- | --- | --- | --- |
| `ptah-glass` + temple | `#16191d`, flat (1800 samples, 1 distinct colour) | `#858887` | **4.93:1** | ✅ pass | shadow-band pixels + computed oklch, agreeing |
| `ptah-glass` + aurora | `#16191d`, identical to temple | `#858887` | **4.93:1** | ✅ pass | same |
| `ptah-glass` + ember | `#16191d`, identical to temple | `#858887` | **4.93:1** | ✅ pass | same |
| `ptah-glass-light` + temple | `#f7f3fd`, flat | `#837d94` | **3.60:1** | ✅ pass | same |
| `ptah-glass-light` + aurora | `#f7f3fd`, identical | `#837d94` | **3.60:1** | ✅ pass | same |
| `ptah-glass-light` + ember | `#f7f3fd`, identical | `#837d94` | **3.60:1** | ✅ pass | same |
| `ptah-glass` + temple, dock at `INSPECTOR_MIN_WIDTH` 300 px | `#16191d`, flat | `#858887` | **4.93:1** | ✅ pass | same |
| `anubis` (control) | `#131317` | `#837d7d` | **4.58:1** | ✅ pass | spec predicted 4.56 |
| `anubis-light` (control) | `#faf7f5` | `#957a7f` | **3.67:1** | ✅ pass | spec predicted 3.67 |

Worst adjacent case — where the card's edge abuts the neighbouring inspector section's own
surface rather than the dock plane:

| Theme | Adjacent surface | Ink contrast | vs 3:1 |
| --- | --- | --- | --- |
| `ptah-glass` | `#23262a` | 4.25:1 | ✅ |
| `ptah-glass-light` | `#e5e2ed` | **3.09:1** | ✅ pass, thinnest margin measured (+0.09) |
| `anubis` | `#1a1a20` | 4.28:1 | ✅ |
| `anubis-light` | `#efeae6` | 3.28:1 | ✅ |

**Conclusion for the orchestrator: no change is required.** The dark `--elev-block-ink` mix
stays at 55 %. The spec's `## Glass mode` item (b) can be moved from *unverified* to
*verified, passing*, and the glass-only override block it sketches should not be added. I made
no code change.

### Text and state-ink contrast inside the card (WCAG 2.2 AA, 4.5:1 for text)

Measured against the **rendered** card fill, not a computed approximation.

| Tier | anubis resting | anubis hover | anubis-light resting | anubis-light hover |
| --- | --- | --- | --- | --- |
| `text-base-content` | 14.34 | 14.05 | 14.84 | 14.09 |
| `--bcm` muted | 5.84 | 5.72 | 5.63 | 5.34 |
| `--state-ink-run` (the `In Progress` pill, 11 px) | **4.86** | 4.77 | **5.66** | 5.37 |
| `--state-ink-need` | 6.38 | 6.25 | 5.44 | 5.17 |
| `--state-ink-err` | **4.75** ← dark floor | **4.66** | 5.71 | 5.42 |
| `--state-ink-done` | 5.43 | 5.32 | 5.32 | 5.05 |
| `--state-ink-idle` | 7.05 | 6.90 | **4.93** ← light floor | **4.69** |

Every tier clears 4.5:1 in every state, including hover. The design review's flag on the
status-pill text is **resolved**: `#3b82f6` on the new fill measures 4.86:1, above both the
floor and the 4.60:1 it measured on the old `bg-surface-2` card. The tightest number anywhere
is `--state-ink-err` on the dark hover fill at **4.66:1** — a 0.16 margin, which is why the
spec's 2 % cap on the dark fill should not be relaxed later without re-measuring.

On glass the pill measures 8.83:1 (`ptah-glass`, `#93bdff`) and 6.74:1 (`ptah-glass-light`,
`#2449b0`).

**Target size (AA 2.5.8, 24 × 24 CSS px):** all five interactive targets inside the card pass —
branch chip 204.2 × 24, worktree pill 109.8 × 24, "Show 2 related tasks" 63.6 × 24, Documents
disclosure 201.5 × 58, Folders disclosure 192.5 × 58. The 11 px pill text is below the 16 px
figure sometimes quoted for body copy; that figure is vendor guidance, not an AA minimum, and
is reported here as guidance only.

---

## Not captured, and why

- **Plan-limit provider items.** Out of scope by instruction; already covered by the webview
  Playwright harness in `screenshots/after/`. Not re-run.
- **The absence / carrierless card** (`task-absent`, `task-carrier-missing`). It shares the
  `task-block-card` class string with the task card, and its own nested panel (the absence
  context box, `TSK:570`) is one of the four flattened panels. Reaching it requires
  `state.status === 'unknown'` plus a resolved `absence()`, which the seeding route does not
  produce from a ready digest. The three sibling flattened panels were all confirmed
  transparent, and the card recipe is a single class, so the risk left here is small — but it
  is unverified in the app.
- **A glass capture with a brighter patch under the rail.** Not reachable: the dock plane is
  opaque, so no scene patch can fall under the card at any window size.
- **`prefers-contrast: more` / `prefers-reduced-transparency: reduce` rendering.** Confirmed
  inactive in this environment; the opaque-fallback branch was not exercised.
- **The dock resize interaction itself.** Width was driven through `InspectorDockController`
  rather than by dragging the grip; a real drag was not performed.
- One method caveat worth recording: switching `data-theme` to a glass theme resets the dock's
  **draft** width back to the default 336 px. Because `preview()` sets a deliberately transient
  draft, this is almost certainly an artefact of how I drove the width rather than a user-facing
  bug — a committed width preference survived the same switch. Not filed as a finding; flagged
  so nobody re-derives it as one.

---

## Decisions

**D1 — Materialise `dist/apps/ptah-electron/renderer/` with the existing copy script.**
Options: (a) run `node apps/ptah-electron/scripts/copy-renderer.js`; (b) report the whole review
NOT PERFORMED. Evidence: `post-window.ts:88` loads `__dirname/renderer/index.html` and that
directory was absent, so the first launch rendered `chrome-error://chromewebdata/` with
`hasNg: false` and no Angular app; `copy-renderer.js` compiles nothing — it recursively copies
the already-current `dist/apps/ptah-extension-webview/browser` and patches `index.html`'s base
href and CSP, and it is the same step `nx serve` and `nx package` run. Neither named build
artifact was regenerated (mtimes verified before and after). Chose (a). Reversible, and
reversed: the directory was removed at the end, so `dist/` is exactly as I found it. Recreate
it with `node apps/ptah-electron/scripts/copy-renderer.js` if the app is to be run again.

**D2 — Seed through `reader.state` rather than through a real `session:linkTask` RPC.**
Options: (a) replace the three reader signals in memory; (b) link a real task through the RPC
surface so a genuine `tasks:getDigest` fills the card. Evidence: (b) writes session
organisation state and would have exercised code paths outside this restyle's scope, while
(a) touches one component-scoped service instance and leaves no trace — confirmed by a
`localStorage` diff showing zero changes and by the component being destroyed with its patch at
the end. The restyle under review is container-only CSS, so fabricated content exercises it
identically. Chose (a). Fully reversible; restore verified.

**D3 — Derive the ink from rendered shadow pixels as well as from `getComputedStyle`.**
Options: (a) trust `borderTopColor`; (b) trust pixels; (c) take both and require agreement.
Evidence: Chrome serialises the `color-mix(in oklch, …)` result as `oklch(…)`, which a naive
`rgb()` parser silently misreads — an early pass of this review produced garbage contrast
figures for exactly that reason. Chose (c); the two agree to the byte in all four theme
families. Reversible (measurement only).

---

## Verdict detail

- **Recommendation: APPROVE.** The restyle lands exactly as specified in the running Electron
  app, in four theme families, at both sides of the 380 px container boundary, across resting,
  hover, focus-within, error and drawer-open states.
- **Confidence: HIGH** for everything captured. The measurement method is self-checking (two
  independent reads of the ink agreeing to the byte, and nine of the spec's own predicted
  figures reproduced to within 0.02).
- **Key concern:** none that blocks. The one thing worth an orchestrator decision is V2 — the
  design spec and the commit message both claim six new custom properties while the CSS ships
  eight, which leaves the authority document wrong about its own token surface.
- **Follow-ups:** V1 (the "Pending you" wrap, pre-existing) and the unverified absence-card
  variant under `## Not captured`.
