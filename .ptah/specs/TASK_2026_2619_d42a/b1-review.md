# Code Logic Review — `TASK_2026_2619_d42a` (B1, commit 9b72555b54)

Reviewed-Run: becafe41-9afd-4563-896a-c1dda3659581

## Summary

| Metric              | Value          |
| ------------------- | -------------- |
| Overall score       | 4/10           |
| Assessment          | NEEDS_REVISION |
| Blocking issues     | 1              |
| Serious issues      | 2              |
| Moderate issues     | 8              |
| Failure modes found | 11             |

Scope: every non-doc file in `git show 9b72555b54 --stat`, read in full (`remote-client.ts`
read in full, including `measureLayout`). Context: `b1-brief.md`, `batch-1-report.md`,
`TASK_2026_2617_3e1b/audit.md` (A2, A9). Checks I ran myself:

- Jest `layout-breakpoint.service.spec.ts`: 7/7 pass. Jest `layout-breakpoints.parity.spec.ts`: 2/2 pass.
- `npx tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.spec.json`: exit 0. This
  run does not cover the guard; see M8.
- A scratch PostCSS + Tailwind 3.4.19 compile of the real `tailwind.config.js`, run with
  and without the new `screens` block (script in `/tmp`, outside the repo). It shows the
  Blocking issue below.

Why 4 and not 5-6: the one Blocking issue is a desktop layout regression on shipping
surfaces. The brief's hard rule was "desktop must not change". Why not 2-3: the service,
viewport meta, the dvh change and the shell `h-full` swap are sound on desktop. The
Blocking issue has a contained fix.

## Five logic questions

### 1. How does this fail silently?

- **Tailwind drops arbitrary min/max variants with no build error.** Object screens in `apps/ptah-extension-webview/tailwind.config.js:15-23` make Tailwind 3.4 stop emitting every `min-[…]:`, `max-[…]:` and `max-sm:`-style utility. The only signal is a build warning: "The `min-*` and `max-*` variants are not supported with a `screens` configuration containing objects" (`node_modules/tailwindcss/lib/corePlugins.js:399-406`). The build passes, the parity spec passes, and desktop layouts change (see B1).
- **The guard passes while it is blind.** It records every failure on a `KNOWN_OVERFLOW` surface as a "known overflow" annotation and passes (`remote-overflow.guard.ts:111-118`). All 10 surfaces are in the map today. So any of these turns into a pass: a missing main host (`(c) … not found`, `:90-93`), a tab click that did not navigate, or a blank or crashed surface.
- **The offender filter exempts most surfaces.** `inLegitimateScroller` (`remote-client.ts:505-510`) treats any ancestor with computed `overflow-x: auto` as a horizontal scroller. CSS computes `overflow-x: auto` for every `overflow-y-auto` element. Once B2 fixes the host width, controls pushed sideways inside an in-viewport `overflow-y-auto` panel are exempt from check (b). See S2.

### 2. What user action produces unexpected behaviour?

- A desktop user opens Reviews or Machines (`inbox-layout`) at 1280 px. The leading column never appears, because `min-[1200px]:block` is gone. When the user opens a detail, the list column disappears, so the split view collapses to one pane (B1).
- A user shrinks the Electron Git child window (min 720x400, `git-window.ts:24-25`) to less than 500 px tall. It becomes `compact`, and every text input and textarea jumps to 16 px (M1).
- A touch user sees the lane-event actions revealed by `@media (hover: none)`. They stay `pointer-events-none` (`lane-event-row.component.html:32`), so the first tap passes through to the row (M4).
- A phone in landscape with a notch gets a non-zero `safe-area-inset-left`. `<main>` adds left padding, but `.electron-shell-root` stays `w-screen` (100vw), so the right edge of the shell, including navbar actions, is clipped by `main { overflow: hidden }` (M5).

### 3. What input data produces a wrong answer?

- A fractional viewport width in (639.98, 640) or (1023.98, 1024), or a height in (499.98, 500) with a width of 640-1023.98, matches none of the three queries. Browser zoom and non-integer device pixel ratios produce such widths. `LayoutBreakpointService` then falls back to `expanded` (`layout-breakpoint.service.ts:59-60`), and no `compact:`/`medium:`/`expanded:` utility applies (M2).
- A shell environment that sets `PTAH_SETTINGS_DIR`, `PTAH_SESSIONS_DB_PATH`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `PTAH_CONFIG_PATH` or `PTAH_MCP_INTENT_PATH` leaks into the guard's Electron process (`remote-client.ts:302-313` spreads `process.env`). The app then reads and writes those real locations, which the bwrap tmpfs mounts do not cover (M7).

### 4. What happens when a dependency fails?

- **`seedWorkspace` fails partway**, for example when `createScratchRepo` or git fails. `seed` stays `undefined` in the guard, so `base` (`remote-client.ts:221`) and the scratch repo leak (m2).
- **`launchIsolated` fails after `_electron.launch` succeeds**, for example on a `waitForSelector` timeout. `electronCtx` stays `undefined`, so `finally` never closes the app. `seed.cleanup()` then deletes the HOME that the running Electron process still uses (m3).
- **`remoteAccess:getStatus` returns a non-loopback state.** The guard asserts only after `enable` and after the phone has paired (`remote-overflow.guard.ts:140-145`). bwrap hides the tailscaled socket, so the order is defence in depth only (m1).
- **`matchMedia` is missing.** The service correctly returns `expanded` (spec `:233-250`).

### 5. What is missing that the requirements never mentioned?

- A compile-level test that the Tailwind config still emits arbitrary min/max variants. The parity spec reads the config object and never compiles it.
- A pin on the third copy of the compact query in `styles.css:4433-4434` (M3).
- Touch gating (`pointer: coarse` / `hover: none`) for the iOS zoom fix, so that narrow desktop windows keep their sizes (M1).
- Safe-area padding for fixed overlays (snackbars, toasts, `ptah-update-dialog` outside `<main>`) now that `viewport-fit=cover` lays the page under the insets (M6).
- Typecheck coverage for the guard (M8).

## Failure modes

### Arbitrary min/max Tailwind variants vanish

- Trigger: any renderer build with `theme.extend.screens` containing `{ raw }` objects.
- Symptom: 51 class usages in 17 non-spec files stop producing CSS, including at desktop widths.
- Evidence: `tailwind.config.js:15-23`; `corePlugins.js:337` (`areSimpleScreens = every(v => typeof v === "string")`) and `:399-406` (returns `[]`). Scratch compile: with B1 screens, only `sm/md/lg/compact/medium/expanded` rules were emitted. Without them, `.min-\[1200px\]\:w-80`, `.max-\[560px\]\:hidden` and `.max-md\:hidden` were emitted too.
- Current handling: a build warning only.
- Recommendation: see B1.

### Ratchet swallows non-overflow failures

- Trigger: navigation does not reach the surface, the host is missing, or the renderer goes blank.
- Symptom: the run is green and records a misleading `known-overflow` annotation.
- Evidence: `remote-overflow.guard.ts:90-93,111-118,151-153,163,187-194`.
- Current handling: any failure on a listed surface becomes an annotation.
- Recommendation: see S1.

### Scroll-container exemption hides reflow failures

- Trigger: a control overflows inside an `overflow-y-auto` panel that sits inside the viewport.
- Symptom: check (b) passes, the ratchet reports "remove X from KNOWN_OVERFLOW", and the surface still pans sideways.
- Evidence: `remote-client.ts:498-510,538-541`.
- Current handling: the nearest computed `overflow-x: auto|scroll` ancestor exempts the control.
- Recommendation: see S2.

### iOS zoom rule hits desktop windows

- Trigger: an Electron child window (Git window min 720x400, display window min 360 wide) or any VS Code-style narrow webview below 640 px wide, or below 500 px tall at under 1024 px wide.
- Symptom: inputs, selects and textareas render at 16 px instead of their designed sizes (for example the composer's `text-[13px]`). Dense `input-xs` and `select-xs` controls may clip text vertically.
- Evidence: `styles.css:4432-4440`; `git-window.ts:24-25`; `display-window.ts:38-39`.
- Current handling: gated on viewport size only.
- Recommendation: see M1.

### Breakpoint gap

- Trigger: a fractional viewport size between the `.98` maxima and the next minimum.
- Symptom: the service reports `expanded`, and no breakpoint utility applies.
- Evidence: `layout-breakpoints.ts:10-14`; `layout-breakpoint.service.ts:56-61`.
- Current handling: falls back to `expanded`.
- Recommendation: see M2.

The other failure modes are covered under M3-M8 and m1-m3.

## Blocking issues

### B1. Object screens disable every arbitrary `min-[…]` / `max-[…]` variant, which regresses desktop

- File: `apps/ptah-extension-webview/tailwind.config.js:15-23`
- Scenario: every build. Tailwind 3.4.19 sets `areSimpleScreens = false` when any screen is an object (`corePlugins.js:337`), and the `min`/`max` `matchVariant` then returns `[]` (`:399-406`). I reproduced this with the real config.
- Impact on desktop (1024 px and wider):
  - `libs/frontend/ui/src/lib/surfaces/inbox-layout.component.ts:38`: the leading aside is `hidden min-[1200px]:block`, so it never shows.
  - `inbox-layout.component.ts:47,56`: the list and detail panes lose their `min-[768px]:block` split. With a detail open, the list is `hidden` at every width. This affects Reviews (`review-runs-page.component.ts`) and Machines (`machines-view.component.ts`).
  - `review-runs-page.component.ts:52`: `min-[1024px]:p-6` is lost.
  - `memory-curator-ui/.../graph-minimap.component.ts:27`: the minimap stays `hidden`.
  - `tasks-ui/.../task-board-header.component.ts:70`: the spacer stays `hidden`.
  - `command-center-start.component.ts:141` loses its rule.
  - Onboarding loses its `max-[480px]`, `max-[560px]`, `max-[720px]`, `min-[561px]` and `min-[721px]` rules.
  - `machine-overview.component.ts:145`: `max-[767px]:inline-flex` is lost.

  The commit message claims "Desktop at 1024 px and wider is unchanged", which is false.
- Fix: remove `theme.extend.screens`. Register the three breakpoints as variants in the existing plugin next to `row-split`, for example `addVariant('compact', '@media (max-width: 639.98px), (max-height: 499.98px) and (max-width: 1023.98px)')`. Do the same for `medium` and `expanded`, ideally reading the strings from a shared CommonJS module so the parity holds by construction. Then extend the parity spec to read the variants from the plugin handler (it already does this for `cq-*`). Add one spec that compiles a raw snippet through `tailwindcss` with the real config and asserts that `min-[1200px]:block`, `max-[560px]:hidden`, `md:flex` and `compact:hidden` all emit rules.

## Serious issues

### S1. The ratchet turns navigation and host failures into passes

- File: `apps/ptah-electron-e2e/src/mobile-guard/remote-overflow.guard.ts:90-93,111-118`
- Scenario: a tab selector matches but does not switch the surface, the `Refactor the checkout` session does not open (`:163`), or the renderer is blank. Every surface is in `KNOWN_OVERFLOW`, so the failure, including "(c) main surface host not found", becomes an annotation. The guard stays green, and the measurement may belong to the previous surface, so attribution is wrong. The same happens later: when B2 fixes `chat-empty`, a broken `tasks` navigation still reads as "known overflow".
- Impact: the guard is green regardless of what it measured. Later batches will trust a ratchet that never verified it reached each surface.
- Fix: before measuring, wait for a surface-specific marker (an active tab `aria-selected=true`, or a surface testid) and fail hard if it is absent. Treat `mainHost.found === false` as a hard failure outside the ratchet. Optionally record which checks ((a), (b), (c)) a known surface fails, so that a change in failure kind is visible.

### S2. Check (b) exempts every control inside an `overflow-y-auto` panel

- File: `apps/ptah-electron-e2e/src/support/remote-client.ts:498-510,538-541`
- Scenario: `getComputedStyle(p).overflowX` is `auto` for any element with `overflow-y: auto` and `overflow-x: visible` (CSS overflow computation rule). Surface bodies commonly use `overflow-y-auto`, for example `inbox-layout.component.ts:38,47,56`. After B2 narrows the host to the viewport, a fixed-width toolbar or table inside such a panel overflows it. Check (a) passes because the panel scrolls, not the document. Check (b) exempts the controls because the panel lies inside the viewport. Check (c) passes. Audit A9 ("No reflow; primary actions and text cut") is exactly this class of defect. The guard then demands "remove tasks from KNOWN_OVERFLOW" while the surface still needs sideways panning.
- Impact: a false negative for the main defect class the epic is fixing.
- Fix: count an ancestor as a legitimate horizontal scroller only when its declared horizontal overflow is intentional. For example, require `overflowX` in `auto|scroll` and `overflowY` not `auto|scroll`, or an opt-in attribute such as `data-h-scroll` on tab strips and code blocks. Alternatively, also fail when a scroller has `scrollWidth > clientWidth + 1` unless it carries the opt-in marker. Also consider asserting on the `unreachable` "clipped-x" list, which `measureLayout` already computes and nobody reads.

## Moderate and minor issues

- **M1. The 16 px rule is size-gated, not touch-gated.** `apps/ptah-extension-webview/src/styles.css:4432-4440`. It applies in desktop Electron child windows: the Git window at less than 500 px tall (`git-window.ts:24-25`, min height 400), the display window at less than 640 px wide (`display-window.ts:38`, min width 360), and any narrow webview host. The rule also matches `input[type=submit|button|reset|file|number|search]`, so narrow number steppers and `input-xs`/`select-xs` (24 px tall) can clip. Fix: wrap the rule in `@media (pointer: coarse)` as well, or `(hover: none)`, and exclude `[type=hidden|submit|button|reset|file]`.
- **M2. The queries have sub-pixel gaps.** `libs/frontend/core/src/lib/layout/layout-breakpoints.ts:10-14`. The intervals (639.98, 640), (1023.98, 1024) and height (499.98, 500) match nothing. The service falls back to `expanded` (`layout-breakpoint.service.ts:59-60`) even for a 639.99 px phone viewport. Fix: in the service, derive the state as `expanded ? 'expanded' : compact ? 'compact' : 'medium'` and use complementary queries, for example `medium` = `not all and (max-width: 639.98px)` …, or use range syntax `(width < 640px)` (Chromium 104+, Safari 16.4+) so the queries have no gaps.
- **M3. A third copy of the compact query is unpinned.** `styles.css:4433-4434` duplicates the compact string. `layout-breakpoints.parity.spec.ts` checks only the TS file against the Tailwind config, so a change to the breakpoints leaves the iOS rule on the old query. Fix: have the parity spec read `styles.css` and assert that it contains `LAYOUT_BREAKPOINT_QUERIES.compact`, or generate the block from the variant.
- **M4. The hover reveal leaves `pointer-events-none` controls dead.** `styles.css:4443-4448` together with `libs/frontend/chat/src/lib/components/molecules/lane-event/lane-event-row.component.html:32`, which uses `pointer-events-none … group-hover:pointer-events-auto`. On touch the actions look tappable, but the first tap hits the row. Fix: add `.pointer-events-none.group-hover\:pointer-events-auto { pointer-events: auto; }` inside the same `(hover: none)` block. I found no element whose `opacity-0` must stay hidden for state reasons. `changed-file-tree.component.ts:261` (`[class.opacity-0]="!isFocusedRow(row)"`) is a reveal-on-hover affordance, so showing it on touch is intended.
- **M5. Landscape safe-area combined with `w-screen` clips the right edge.** `app.html:12` (`w-screen … ptah-safe-area`) and `electron-shell.component.ts:227` (`w-screen`). The shell root is 100vw wide but starts after `padding-left: env(safe-area-inset-left)`, so `main { overflow: hidden }` cuts the right inset width (about 47 px on notched iPhones). Fix: make `.electron-shell-root` `w-full` in compact (or in general; the host is already `width: 100%`). The change is a no-op on desktop.
- **M6. Fixed overlays sit under the insets.** `index.html:7-10` sets `viewport-fit=cover`, but `ptah-update-dialog` (`app.html:61`, outside `<main>`) and fixed snackbars and toasts get no safe-area offset, so on iOS they can sit under the home indicator or the notch. Fix: add the insets to fixed overlay containers in B2, or record that this is deferred.
- **M7. The guard inherits path-override variables from the shell.** `apps/ptah-electron-e2e/src/support/remote-client.ts:302-313`. The app reads `PTAH_SETTINGS_DIR` (51 reads), `PTAH_SESSIONS_DB_PATH`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_HOME`, `KIMI_CODE_HOME`, `PTAH_CONFIG_PATH` and `PTAH_MCP_INTENT_PATH`. A developer who sets any of these points the sandboxed app, including the persisted `remoteAccess:enable` state, at real data outside the tmpfs mounts. Fix: delete these keys, or set them under `seed.home`, before launch.
- **M8. The guard is not typechecked anywhere.** `apps/ptah-electron-e2e/tsconfig.spec.json:9-19` does not include `src/mobile-guard/**` or `mobile-guard.config.ts`, so the CI `typecheck` target never covers the guard. The batch report's e2e `tsc` pass does not cover it either. Fix: add both paths to `include`.
- m1. The safety assertion runs late. `remote-overflow.guard.ts:140-145` checks `state`/`exposure`/`tailnetUrl` after `enable`, after the pairing code is created and after the phone has paired. Fix: check status inside `pairRemoteClient` right after `getStatus` and throw before `createPairingCode`.
- m2. `remote-client.ts:221-229`: when `seedWorkspace` throws after `mkdtempSync`, `base` and the scratch repo leak. Fix: wrap the body in try/catch and remove `base` and the repo on error.
- m3. `remote-client.ts:325-343`: when `launchIsolated` fails after launch, `app` is never closed. Fix: wrap the steps after launch in try/catch and call `app.close()` before rethrowing.
- m4. The unit specs stub `matches` per query string (`layout-breakpoint.service.spec.ts:21-67`), so no test exercises the query semantics: mutual exclusion, gaps, or a 390x844 or 932x430 classification. The parity spec catches drift between the TS file and the Tailwind config, but not drift in `styles.css` (M3) and not the compile regression (B1).

## Data flow

1. `index.html` viewport meta: OK. Desktop Chromium ignores `viewport-fit` and `interactive-widget`.
2. `<main class="h-dvh … ptah-safe-area">` (`app.html:12`): OK on desktop. dvh equals vh in Electron, the insets are 0, and preflight plus the explicit rule make the box border-box. On a landscape phone, see M5.
3. `ptah-electron-shell` host (`display:block; height:100%`, `electron-shell.component.ts:125-129`), then `.electron-shell-root h-full` (`:227`): OK. `<main>` has a definite height, and the glass `padding: 8px` stays inside a border-box root, so the height equals the old 100vh. The Git child window bootstraps `GitWindowComponent` with its own `h-screen` host (`git-window.component.ts:19`) and never renders the shell, so it is unaffected.
4. `app.css` `:host` and `.vscode-main-container` `100vh` → `100dvh`: OK, with a fallback.
5. Tailwind config → generated CSS: **broken** (B1).
6. `styles.css` B1 block: the safe-area rule is OK. The 16 px rule has a gating gap (M1) and is unpinned (M3). The hover rule leaves a pointer-events gap (M4).
7. `LayoutBreakpointService`: matchMedia → `resolve()` → signal. Listeners are removed on root `DestroyRef`. It reads no `innerWidth`. OK apart from the gap fallback (M2). The browser targets (ES2022, Electron and current mobile browsers) all support `MediaQueryList.addEventListener` (Safari 14+). The repo has no browserslist that targets iOS 13, so no `addListener` fallback is needed.
8. Guard: wrapper (bwrap, tmpfs) → env check → seed → launch (env leak, M7) → pair over 127.0.0.1. `BIND_HOST = '127.0.0.1'` (`remote-access.constants.ts:6`), OK. Then navigate (unverified, S1) → measure (exemption too broad, S2) → ratchet (swallows failures, S1) → cleanup (leaks, m2 and m3).

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| Breakpoint constants and type | COMPLETE | Sub-pixel gaps (M2) |
| `LayoutBreakpointService` signals, cleanup, matchMedia-only, `expanded` fallback | COMPLETE | — |
| Tailwind screens plus `cq-narrow`/`cq-wide` | PARTIAL | The screens break arbitrary min/max variants (B1) |
| Parity spec | PARTIAL | Does not cover `styles.css` or the compile (M3, m4) |
| Viewport meta, dvh, safe-area | COMPLETE | Landscape `w-screen` clip (M5), fixed overlays (M6) |
| Shell `h-full` | COMPLETE | — |
| 16 px compact inputs | PARTIAL | Hits desktop child windows (M1) |
| Hover-none reveal | PARTIAL | `pointer-events` gap (M4) |
| Desktop at 1024 px and wider unchanged | MISSING | B1 |
| Guard: opt-in, not in default e2e | COMPLETE | `playwright.config.ts:20-21` matches `src/specs/**/*.spec.ts` only |
| Guard: sandbox refusal, loopback only, no Tailscale RPC | COMPLETE | Late assertion (m1), env leak (M7) |
| Guard: ratchet (a known surface that passes fails the run) | PARTIAL | Implemented (`:119-121`), but it swallows navigation and host failures (S1) |
| Guard: offender filter | PARTIAL | False negatives through `overflow-y-auto` (S2). The A2 82 px clip is still caught by (c), because the host's right edge (about 448) is greater than 391 |
| Guard typechecked | MISSING | M8 |

Implicit requirements not addressed: touch gating of phone-only typography; safe-area for fixed overlays; temp-dir and process cleanup on setup failure.

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Width of 1024 px or more with a small height (1200x400) | YES | `expanded` wins, and compact needs a width under 1024 | — |
| Width 639.99 | NO | No query matches | Falls back to `expanded` (M2) |
| Height exactly 500 at 800 wide | YES | `medium` (min-height 500px) | — |
| Overlap between compact, medium and expanded | YES | Mutually exclusive by construction | — |
| `matchMedia` missing | YES | `expanded` | — |
| Several MQL change events on one resize | YES | Each event re-resolves from the current `.matches` | — |
| Hidden or checkbox inputs under the 16 px rule | PARTIAL | Checkbox, radio, range and color are excluded | hidden, submit, button, file and number are not (M1) |
| Guard run outside bwrap | YES | Env check throws | Easy to bypass by setting the variable. Accepted as an accident guard |
| `~/.ptah` absent | YES | tmpfs skipped; HOME is a temp dir anyway | Custom path variables leak (M7) |
| Setup failure part-way | NO | — | Leaks (m2, m3) |

## Decisions

- Decision: classify the Tailwind object-screens regression as Blocking, not Serious. Options: Serious (visible error on a likely path) or Blocking. Evidence: the brief's hard rule ("Desktop must not change"), the commit message's claim, and a reproduced compile that drops `min-[1200px]`/`min-[768px]` rules used by Reviews and Machines at desktop widths. Reversible: yes.

## Verdict

- Recommendation: REVISE
- Confidence: HIGH for B1 (reproduced by compiling the real config). MEDIUM for S1 and S2, which come from reading the code; the guard was not run.
- Top risk: the new `{ raw }` screens silently remove 51 arbitrary min/max utilities, which collapses the desktop split view on Reviews and Machines and changes other desktop layouts.
- What a robust implementation would add: breakpoints registered as plugin variants with a compile-level Tailwind spec; complementary or range-syntax queries with no gaps; touch-gated typography; a hover-none rule that also restores pointer events; guard navigation verified per surface, with a missing host as a hard failure; an opt-in horizontal-scroller marker in place of the computed `overflow-x` heuristic; a scrubbed environment and cleanup on setup failure; the guard included in `tsconfig.spec.json`.
