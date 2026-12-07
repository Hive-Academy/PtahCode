# Visual Review - TASK_2026_2403_92eb (Command Center right rail, PR 2, plus PR 1 dock)

**Verdict: ISSUES.** Spec conformance of the rendered states is PASS (section A), but the design-quality audit requested by the user (section B, below) finds the rail does not hold together: one systemic empty-state problem, hand-rolled controls where shared `@ptah-extension/ui` primitives exist, and a broken left alignment grid. Large parts remain unreached without a live provider.

## Environment

- Electron only. Built from this worktree: `build-dev` + `copy-renderer-dev` for `ptah-electron`
  under `scripts/verify.mjs --exec` (log: `.ptah/tmp/electron-visual-build.log`, both tasks passed).
- Launched `dist/apps/ptah-electron/main.mjs` from the worktree with `--remote-debugging-port=9333`;
  driven over CDP with Playwright `connectOverCDP`. Renderer URL confirmed to be this worktree's `dist`.
- Window resizing via `Browser.setWindowBounds` is not supported by Electron's CDP, so widths use
  `Emulation.setDeviceMetricsOverride` (viewport 1500, 780, 520 wide x 950). Rail container widths:
  1404 px (rail 440 px, side-by-side), 674 px and 414 px (stacked, <= 720 px).
- Themes: dark `ptah-glass`, light `anubis-light` (switched by `data-theme`).
- Reached state: Command Center route (Voice nav), "New session" (idle, root node only, no provider).
- Screenshots: `visual/` (37 files). Names: `rail-root-<theme>-<tab>-1500[-aside].png`,
  `rail-stacked-<width>-<theme>-<tab>[-view].png`, `dock-dark-focus.png`.

## Findings

| ID | Severity | Screen | Theme | Finding vs spec | Screenshot |
|---|---|---|---|---|---|
| VR-01 | Minor | Rail header row 1, empty | both | When `Updated` has no value the right cell shows a bare `—` with no "Updated" label (spec §2 says `Updated <relative>`; the `—` fallback is specified, the label is not). Its box is 14 px tall vs the 16 px row (text itself not clipped; header still 112 px). | rail-root-dark-live-1500-aside.png |
| VR-02 | Minor | Work / Stats / Display empty states | both | Inconsistent alignment: Work empty copy is left-aligned at 12 px (13.65:1 dark) under its "Delegated work 0" heading; Stats and Display empty copy is centered at 14 px. Spec §1 type roles say body 0.875rem for empty-state sentences, so Work's 12 px sentence is below the stated role. | rail-root-dark-work-1500-aside.png, rail-root-dark-stats-1500-aside.png |
| VR-03 | Minor | Header row 1 right cell and light theme | light | Muted caption `—` (11 px) measures 4.49:1 by pixel sampling (AA 4.5:1 for normal text; within sampling error, decorative placeholder). All other measured text >= 5.5:1 light, >= 9.2:1 dark. Track only. | rail-root-light-live-1500-aside.png |
| VR-04 | Note | Header row 4 root | both | "Work None delegated": label and value read as one phrase with only a 4 px gap and weight difference. Matches spec (label+value rows) but is easy to misread. | rail-root-dark-work-1500-aside.png |

No other deviations found.

## Spec checks (root node, idle session)

| Check | Result | Evidence |
|---|---|---|
| Header fixed 7rem | PASS: 112 px on all 4 tabs, both themes, at 1500, 780, 520 | measured `.rail-header` height |
| 4 stable rows, no wrapping, `—` for missing | PASS: rows 16/24/16/16 px, no clipped visible text; missing Provider/Elapsed/Updated show `—` (+ sr-only "not available") | MEAS output; screenshots |
| Header flat (no border/background) | PASS: border 0, background transparent | computed style |
| Tabs Live/Work/Stats/Display, sticky 2.5rem | PASS: 40 px, outside the scroll region | measured |
| Single scroll region; Live fills height | PASS: `.rail-scroll.live` 650 px tall (1500); only `.rail-scroll`, empty `.rail-notices`, the Live transcript scroller and empty state are scroll candidates; no nested overflowing scroller; no horizontal overflow | scroller scan |
| Stacked layout (container <= 720) | PASS: header 112, tabs 40, Live region 448 px (28rem), other tabs shrink to content (max 32rem), no doc-level horizontal scroll | rail-stacked-780-*, rail-stacked-520-* |
| Display tab does not auto-open the Display window | PASS: switching to Display left a single renderer window/target | CDP target list |
| Empty states copy | PASS: "No delegated work yet...", "Stats appear after the first turn.", "Nothing displayed yet. Tables, charts and files the agent shows appear here." |  |
| Contrast (AA 4.5:1 normal) | PASS (see VR-03) | pixel sampling with sharp, screenshot-based |

## PR 1 dock (Command Center page)

Rendered, no deviation seen: dock with composer, Narrate button (disabled, "A voice provider is missing."
with "Open Voice settings"), mic mode selector, voice output controls (Pause/Skip disabled, Mute, Status,
Start new, Stop work), footer hints, in dark and light at 1500 and wrapping to two rows at 780/520.
All 34 visible controls are >= 24x24 CSS px (smallest: theme toggle 34x24, notifications 24x24; dock
controls 32 px high, Narrate 40 px). Screenshots: rail-root-*-live-1500.png, rail-stacked-780-*-view.png,
dock-dark-focus.png (Tab focus stop). Not compared pixel-for-pixel with `prototype/index.html`.

## Not reached (needs a live provider or session data) - NOT faked

- Header with a child session, SDK subagent or CLI lane selected (kind label, provider mark, Task row, Elapsed/`Ran`, long-task ellipsis, state colors).
- Empty-state Brief card and the "Show orchestrator" button (needs a non-root selected node with no conversation).
- Work tab with rows: flat list, 2-line rows, selected bar/tint, absence of state color edge and scroll fade.
- Stats and Display cards (session stats, node stats, display card list, detached "window is open", error row).
- Live transcript (rail chrome, 20 rem clamp "Show more", pending-input card and 45% notice slot, lane scroller).
- Caption strip and speaking states of voice output (no voice provider configured).
- Hover/pressed states, long-text and RTL stress, loading/skeleton states; only default and one keyboard-focus stop were captured.
- Pixel comparison against `rail-prototype/index.html` was not done (Electron-only rule; prototype not loaded in a window). Fidelity here is judged against the written spec numbers.

## Cleanup done

- Electron instance (PID 27344 and child) started by this review was terminated; no other Electron instances touched.
- Scratch workspace folder `.ptah/tmp/ev-scratch-ws` deleted; exploration screenshots deleted.
- Remaining and not removable from here: the app's recent-workspace entry for `ev-scratch-ws` and the one idle Command Center session created via "New session" live in the machine's shared dev app data. Remove them from the app's workspace list / sessions panel if desired.
- Driver scripts remain in `.ptah/tmp/ev-*.cjs` (untracked, outside source). `dist/` is git-ignored. No source, commit, push or stash performed.

---

# Section B - Design-quality audit (user feedback: "layout does not hold together, shared components not used, layout not elegant")

Method: rendered build (dark + light, Electron) against the prototype rendered in a separate Electron
window (`visual/proto-*.png`, rail 520 px), plus source read of every rail component. Rows marked
"source" could not be rendered (needs live data, see "Not reached") and are verified from the template only.
Component paths are under `libs/frontend/command-center/src/lib/components/` unless stated.

## B1. What `@ptah-extension/ui` exports that the rail should use

`button` (PtahButtonDirective, `ptahIconButton`, tooltip), `badge` (`ptahBadge`, `ptah-status`),
`card` (`ptahSurface`, `ptah-section-header` with `size="group"`), `foundation` (`ptah-alert`,
`div[ptahListRow]` with title/meta/current, `ptah-state-panel` empty|error|loading with optional action,
`ptah-status-badge`, `ptah-skeleton`, `ptah-spinner`), `surfaces` (`ptah-stat-card size="dense"`),
`patterns` (`ptah-description-list`, `disclosure`, `inline-confirm`, `card-grid`), `native` (`ptah-native-tab-group`).
Already used correctly in the rail: `ptahButton` (live panel, display), `ptahBadge` (tab count, display card),
`ptah-provider-mark` / `ptah-monogram-tile`, lucide at 14 px (`h-3.5 w-3.5`) consistently for state icons.

## B2. Findings

| ID | Sev | Systemic | Screen / theme | Problem | Cause (file:line) | Fix | Screenshot |
|---|---|---|---|---|---|---|---|
| DQ-01 | Serious | YES | Live, root, idle; dark + light; 1500 and stacked | The rail's Live empty state is the full chat hero: 48 px logo, 26 px "Orchestrator ready", 28 px "$0.00", uppercase tracked eyebrows "PLAN" / "SPEND 7D", four circular launchers. Violates rail-spec §1 type scale ("no uppercase tracked eyebrows"), is far busier than the prototype's one sentence, leaves ~150 px dead space above it, and at stacked 780 the logo is cut. It is also the first thing a user sees. | `libs/frontend/chat/src/lib/components/molecules/setup-plugins/chat-empty-state-screen.component.ts:61-66` rendered through `ptah-session-embed chrome="rail"` (`command-live-panel.component.ts:113-124`); rail chrome token does not cover the empty state | In the `rail` chrome variant, render a compact empty state: `<ptah-state-panel state="empty" body="Start a command to see live agent output.">` (ui foundation), with the four launchers as a `ptahButton variant="ghost" size="sm"` row with lucide icons (Sparkles, RefreshCw, CheckCircle2, ScanSearch at 14 px) only if kept. Drop Plan/Spend (they duplicate the stage). | rail-root-dark-live-1500-aside.png, rail-root-light-live-1500.png, rail-stacked-780-dark-live-view.png; target: proto-dark-none-live.png |
| DQ-02 | Serious | YES | Work / Stats / Display empty; both themes | Three empty states, three looks: Work is left-aligned 12 px text indented to x=20 px under a heading at x=12 px (breaks the 12 px grid); Stats and Display are centered 14 px, no icon, no action; none looks finished. | `command-work-list.component.ts:115` (`<li class="p-2 text-xs">`); `command-center-page.component.html:320` (`<p class="text-center text-sm">`); `command-rail-display.component.ts` empty branch | One pattern for all tabs and the Live empty state: `<ptah-state-panel state="empty" [title] [body]>` with a lucide icon (ListTodo, BarChart3, Monitor at 20 px) inside a 24 px (`space-6`) block, optional ghost `ptahButton` action ("Open Display window" is not offered when empty). | rail-root-dark-work-1500-aside.png, ...stats..., ...display... |
| DQ-03 | Moderate | YES | Tab bar; both | Hand-rolled tab strip (`<button role="tab">` with a 200-char Tailwind string, `glass-glow` pill) while `ptah-native-tab-group` exists in `@ptah-extension/ui`. The 1 px divider under the tab bar (`command-center-page.component.css:14`) is imperceptible on the glass surface in dark, so header, tabs and panel do not read as three bands as in the prototype (proto has a visible hairline). Active glow also bleeds past the 40 px bar. | `command-rail-tabs.component.ts:62-88`; css:14 | Evaluate `ptah-native-tab-group` (keep roving tabindex + count badge); either way make the divider `border-base-content/15` and swap `glass-glow` for the prototype's 1 px border + tint. | rail-root-dark-live-1500-aside.png vs proto-dark-orch-work.png |
| DQ-04 | Moderate | no | Work heading; both | Two badge systems in one rail: Work count uses raw daisyUI `badge badge-ghost badge-sm`, tab count uses `ptahBadge count`. Different height, radius, font. | `command-work-list.component.ts:41-45` vs `command-rail-tabs.component.ts:84` | `<span ptahBadge count>` | rail-root-dark-work-1500-aside.png |
| DQ-05 | Moderate | YES (source) | Work rows | Hand-rolled row `<button>` grid with raw `text-[11px]`, `min-h-11`, absolute selected bar, `hover:bg-base-300`; `div[ptahListRow]` (title, meta, current) exists. Also raw `<h2 class="text-sm font-semibold">` instead of `ptah-section-header size="group"`. Not rendered (no delegated work reachable). | `command-work-list.component.ts:39-110` | Use `ptahListRow [title] [meta] [current]` with the provider mark as leading slot and state icon trailing; heading via `ptah-section-header`. If the slots are missing, add them to ui rather than hand-rolling. | none (unreached); target proto-dark-orch-work.png |
| DQ-06 | Moderate | YES (source) | Stats | Hand-rolled `<dl>` grid with scoped CSS and raw `<h3>`; page template has a second raw `<h3>` for "This session" and a raw `<p>` empty state. | `command-node-stats.component.ts:35-80`; `command-center-page.component.html:305-320` | `ptah-section-header size="group"` + `ptah-description-list` (or `ptah-stat-card size="dense"` grid) + `ptah-state-panel`. | none (unreached); target proto-dark-orch-stats.png |
| DQ-07 | Moderate | no | Notices | Session-pointer warning is a raw bordered `<p class="rounded-lg border border-warning p-2 text-xs">`; `ptah-alert` exists. Radius, padding and 12 px size also differ from other rail text. | `command-center-page.component.html:232` | `<ptah-alert tone="warning">` | none (not triggerable) |
| DQ-08 | Moderate | no | Header; both | Label/value hierarchy is weak and icon-less: "Provider", "Elapsed", "Work" are muted but the same size and near the same weight as values, so "Work None delegated" reads as one run-on phrase (VR-04); only state has an icon. Prototype labels are heavier than values and Provider shows the provider mark. Missing "Updated" label when empty (VR-01). | `command-rail-header.component.ts:177-216` | Give labels a fixed 4 px gap and `font-medium text-base-content` vs value `text-base-content-muted`-inverse as in proto, or add 14 px lucide leading icons (Cpu for Provider, Clock for Elapsed, ListChecks for Work) matching the 14 px state icon; render `Updated —` not bare `—`. | rail-root-dark-work-1500-aside.png vs proto-dark-orch-work.png |
| DQ-09 | Minor | no | Work footnote, tab labels | Raw `text-[11px]` / `text-xs` mix (spec roles: caption 11 px/label 12 px are valid but should come from tokens, not arbitrary values). | `command-work-list.component.ts:108,122` | Use the `--ptah-type-*` role classes. | n/a |

## B3. Layout verdict: patch or restructure?

The shell (fixed 112 px header, 40 px tab bar, one scroll region, stacked fallback) is sound and measured
correct; it does NOT need restructuring. What fails the "holds together" test is the **panel content layer**:
four tabs have four different gutters, empty states and heading treatments, and the Live panel imports a
page-sized hero. Proposed structure, one `rail-panel` contract used by all tabs:

```
.rail-panel                      padding-inline 12px, padding-block 12px, gap 16px
  ptah-section-header (group)    optional, 14/20 600, count via ptahBadge
  content                        ptahListRow list | ptah-description-list | display cards | transcript
  ptah-state-panel (empty)       24px block padding, 20px lucide icon, 14px body, optional ghost ptahButton
```

Header: keep the four rows, add icon/weight hierarchy (DQ-08). Live empty: state-panel, not the chat hero (DQ-01).
Making DQ-01 and DQ-02 share `ptah-state-panel` removes the three inconsistent empty states in one change.

## B4. Where the build falls short of the prototype (side by side)

- Prototype empty Live: one centered sentence under the header; build: hero with eyebrows and 28 px numerals (DQ-01).
- Prototype has a visible hairline under the tabs and a flat bordered active tab; build has an invisible divider and a glowing pill (DQ-03).
- Prototype header row 3 shows the provider mark + name, row 1 shows "Updated 2s ago"; the build shows `—` for both at idle (data-dependent; the layout itself matches).
- Prototype Work rows, Stats grid, Display cards, Show more clamp: not comparable, build states unreachable.
- Prototype screenshots: `visual/proto-*.png` (8 files, rendered in a standalone Electron window at rail width 520).

## B5. Reached vs unreached for this section

Verified by screenshot: DQ-01, DQ-02, DQ-03, DQ-04, DQ-08. Verified from source only: DQ-05, DQ-06, DQ-07, DQ-09.
Chat-UI consistency (rail vs main chat transcript) could not be checked because no transcript was reachable.
The Section A "PASS" statements remain true for geometry and contrast; they do not contradict B.
