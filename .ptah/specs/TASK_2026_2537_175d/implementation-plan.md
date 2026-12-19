# Implementation plan — Segmented plan-limit bar option

Task: TASK_2026_2537_175d. Visual reference: V4 prototype of TASK_2026_2492_b6ba.
Evidence: `research-a-component-data.md` (A) and `research-b-settings-tokens.md` (B).

Path short forms:

- `CU` = `libs/frontend/chat-ui/src/lib/molecules/session`
- `PL` = `CU/plan-limits`
- `CH` = `libs/frontend/chat/src/lib`

## Recommendation in one sentence

Adapt the deleted `InspectorLimitsLedgerComponent` (restore it from `1ad6876c5a^`, then add a
per-provider disclosure, real tokens and the accessibility fixes), and let a persisted,
inspector-only "Dials / Bars" toggle in the PLAN LIMITS header select it, with the dials as the
default.

Name convention: the code keeps the existing term "ledger" (`LEDGER_SEGMENTS`,
`InspectorLimitsLedgerComponent`). The user sees the label "Bars".

> [!IMPORTANT]
> **Ptah already had this design. This work is closer to a restore than to a new feature.**
> Until commit `1ad6876c5a` (2026-12-16), `InspectorLimitsLedgerComponent` drew one row per
> limit window with ten segments (`cell.filledSegments`), state inks on a `data-state`
> attribute, and a dashed outline for unconfirmed windows. The V4 prototype that the user likes
> is the prototype of that same component: V4 is "concept D, Ledger" of TASK_2026_2492_b6ba, and
> the ledger was built from it. The prototype did not invent a new design. It reproduced one that
> Ptah shipped in a branch and then withdrew.

### Reuse of the deleted ledger, measured at `1ad6876c5a^`

The file has 319 lines: template lines 32–140, styles lines 141–295, class lines 297–319. The
spec has 12 test cases.

| Part | Reuse | What must change |
|---|---|---|
| Data contract (`InspectorLimitProvider`, `InspectorLimitCell`, `LEDGER_SEGMENTS`) | As is | Nothing. No field is missing (Part 0.4). |
| Provider head, account chip, family headings (template) | As is | Nothing |
| Window row: segment loop, `data-state`, `data-window-key`, tooltip, `aria-label`, percent or placeholder, flag glyph (template lines 57–85) | As is, inside the button | Add the action: `(click)`, `aria-expanded`, `aria-controls`. Today the row is a button with no click, no `aria-expanded`, no `aria-controls` and no key handler. |
| Usage rows, reason line, owner lines, extra tiles (template lines 86–139) | Content as is | Move the usage rows, owner lines and extra tiles into a per-provider detail panel with `[id]` and `[hidden]`, as in V4. The reason line stays visible. In the old design the full ledger was the open state, so these lines were always visible. |
| Row grid, segment, flag and state-ink CSS | As is, except tokens | Replace the 9 uses of bare `var(--base-content)` and `var(--base-content-muted)` with the fallback form (A5). |
| Unconfirmed CSS (lines 254–258) | As is if Q1 = (c) | The old ledger draws one dashed outline around the full track and keeps the fill. That is Q1 option (c). The V4 prototype draws a dashed outline on each segment (option b). Q1 decides. |
| Disclosure chevron and detail-panel CSS | Not present | Copy from the dials (`inspector-limits-dials.component.ts`). |
| Class: `providers` input, `reasonLine()`, `segments`, `usageHasRows` | As is | Add `sessionId`, `StatsTileExpansionState`, panel IDs, `toggle()` and Escape, copied from the dials class (lines 427–502). |
| Spec (12 cases) | The row, segment, ink, usage and reason cases | Rewrite the cases that expect always-visible detail. Add disclosure, `hidden` and Escape cases. |
| `libs/frontend/chat-ui/src/index.ts` export | Restore the removed line | Nothing else |

Summary: the data contract, the row markup, the segment rule and most of the CSS come back as
they were. The changes are a per-provider disclosure, the token fallbacks, the unconfirmed style
choice (Q1) and the spec. None of the changes comes from a change of the data shape.

## Part 0 — Why the ledger was removed, and why this is different now

### 0.1 The record

| Fact | Evidence |
|---|---|
| On 2026-12-15 the user chose "concept C closed, concept D opened": a chip strip (Ticker, V3) as the closed state, and the segmented-bar Ledger (V4) as the opened state. | `/home/abdo/projects/PtahCode/.ptah/specs/TASK_2026_2492_b6ba/context.md:13–26` |
| Commit `047db7fcf5` (2026-12-16 11:26) built both. The ledger was the opened state of one section-level disclosure. | commit message |
| Review fixes `5e2da60b07`, `8c387997af`, `86a6a7b915` and `2adb5c823d` changed the ledger. They closed every review and CI finding (sourceless meter, usage-only reading, segment floor, `ui-class-audit` rule). | commit messages and `git show --stat` |
| The before-and-after capture showed the closed strip only: "the scenario captures the closed strip, never the ledger". | `TASK_2026_2492_b6ba/before-after.md:94` |
| The review listed five defects. All five are defects of the strip: no percent sign on a chip, the `5h = 100` chip, a truncated provider name, a heavy `No source n/a` chip, no source line in the closed state. "The new strip is far shorter and harder to read." | `before-after.md:71–89` |
| "The user judged the pair above and decided. The strip and the ledger are withdrawn. PLAN LIMITS now follows prototype V2." | `before-after.md:98–102` |
| Commit `1ad6876c5a` (2026-12-16 13:06) deleted the strip, the ledger and the section-level disclosure, and added the dials. Its message gives the reason: "The user chose prototype V2 for the PLAN LIMITS section." | commit message |
| PR #1865 (merged 2026-12-16): "this revision replaces an earlier 'chips closed / ledger open' design that the user rejected after review." | `gh pr view 1865` |

The ledger existed in the branch for about 100 minutes. It never reached `main` on its own.

### 0.2 The answer — ESTABLISHED

- **Why it went (established 2026-12-19):** a deliberate product decision by the user. The user
  confirmed through the parent session that the move to the charts was his own decision, and
  that he agreed at that time to keep the chart form only. The removal in `1ad6876c5a` was not a
  defect fix. The record above agrees: he rejected the "strip closed, ledger open" design as one
  package, and the recorded reasons were readability defects of the strip.
- **What he wants now, in his words:** "a simple toggle beside the title, which shows either the
  pie-chart form or the progress-bar form". He does not want to replace anything again. Thus
  the dials stay the default, the toggle is purely additive, and no existing view changes.
- **Not because it was broken.** Each review and CI finding on the ledger was fixed before the
  deletion. No open defect of the ledger is recorded.
- **Not because it duplicated the dials.** The dials did not exist yet. The dials replaced the
  ledger in the same commit.
- **Not because of performance, accessibility or data.** No such finding is recorded.
- **The one recorded cost of the ledger is height.** For the ten-window sample, the Ledger needs
  444 CSS pixels, the Dials need 366 and the Ticker needs 178
  (`TASK_2026_2492_b6ba/context.md:24–26`).

### 0.3 Why it is different now

1. The user now asks for the segmented bars by name, after he saw the V4 prototype again.
2. The request is an opt-in view. The dials stay the default, so the 2026-12-16 decision for the
   default view stands.
3. The strip, which carried all five recorded defects, does not come back. In the ledger rows
   the percent has its sign (`72%`), there is no `=` glyph, the provider name sits on its own
   line, and "No source" is a muted row, not a chip.
4. The height cost is real. The toggle makes the user choose it. The plan states it as risk R8.

### 0.4 Does the old code fit the current data?

Yes, with small gaps.

- `PlanLimitsStore` and `libs/shared/src/lib/types/plan-limit.types.ts` have no change since
  `1ad6876c5a` (`git diff --stat 1ad6876c5a HEAD`).
- `inspector-limit-presentation.ts` changed by 16 lines only: comment text, a missing-API-key
  reason rule and spend tiles in the usage tiles. All are additive.
- Each of the 20 fields that the ledger reads (`provider.providerId`, `account`, `families`,
  `ownerDetails`, `reason`, `usage`, `extraTiles`, `cell.filledSegments`, `flagGlyph`,
  `percentText`, `placeholder`, `state`, `tooltip`, `ariaLabel`, `windowKey` and others) is still
  declared in `inspector-limit-presentation.ts`.

The gaps are in the view, not in the data:

1. The ledger rows are `<button>` elements with no action. In the old design the section-level
   disclosure opened the full ledger. That disclosure is gone. A focusable button with no action
   is not acceptable.
2. The ledger has no `sessionId` input, no `StatsTileExpansionState` and no per-provider detail
   panel. The dials have all three.
3. The ledger styles use `var(--base-content)` and `var(--base-content-muted)` with no fallback,
   in 9 places.
   No declaration of these names exists, so the ink falls back to the inherited color.
4. The ledger spec tests the old lanes contract (section disclosure, strip). The e2e fixtures
   now point at the dial markup (`2d6376d84d`).

### 0.5 Restore, adapt or write new — recommendation: ADAPT

- **Not restore as-is**, because of gaps 1–4 above.
- **Not write new**, because the old row markup, the segment loop, the `data-state` inks, the
  family headings, the usage rows and the reason line already passed one review and CI round
  against the same data shape.
- **Adapt:** restore the file and its spec from `1ad6876c5a^`, then close gaps 1–4 and apply
  B3–B6.

## Part A — Findings

### A1. The sidebar and the component that draws the dials

| Item | Name | Evidence |
|---|---|---|
| Sidebar | `SessionInspectorComponent` (`ptah-session-inspector`), input `stats = input<SessionStatsInputs \| null>(null)` | `CH/components/organisms/session-inspector/session-inspector.component.ts:96,154,174` |
| Mount of the limits section | `<ptah-inspector-limits-lanes>` when `s?.limits` exists | `session-inspector.component.html:155,222–228` |
| Section | `InspectorLimitsLanesComponent`, inline template and styles. Inputs: `limits: StatsLimitViewModel` (required), `sessionId: string \| null` (default `null`). No outputs. It owns the heading, the count, the legend and the refresh notice. | `CU/inspector-stats/inspector-limits-lanes.component.ts:16–45,63–100` |
| Dials | `InspectorLimitsDialsComponent` (`ptah-inspector-limits-dials`). One file with inline template and styles. Inputs: `providers = input.required<readonly InspectorLimitProvider[]>()`, `sessionId = input<string \| null>(null)`. No outputs. SVG rings use `stroke-dasharray`. | `PL/inspector-limits-dials.component.ts:16–25,53–133,303,344,427–502` |
| Other users of the selector | None. One production call of the dials (lanes, line 40). The stats summary uses different tiles (`ptah-plan-limit-tile`, `ptah-lane-usage-tile`). | A §Renderer item 6 |

The Electron path is `apps/ptah-extension-webview/src/app/app.html:54–59` → electron shell →
app shell → orchestra canvas → `canvas-rail-board` → `canvas-inspector-dock` →
`ptah-session-inspector` (A §Renderer items 1–2).

### A2. The data source

1. `PlanLimitsStore.snapshot` (`libs/frontend/core/src/lib/services/plan-limits.store.ts:167–182`)
   holds a `PlanLimitsSnapshot | null`. It pulls with RPC `provider:getPlanLimits` and applies the
   push message `planLimits:changed`.
2. `injectSessionStatsSource` (`CH/services/session-stats/session-stats-source.ts:249–325`) calls
   `buildStatsLimitViewModel` (`PL/stats-limit-view-model.ts`) and supplies `limits`.
3. The lanes component maps `ProviderLaneLimitModel[]` to `InspectorLimitProvider[]`. Each provider
   has families of `InspectorLimitCell` values (`PL/inspector-limit-presentation.ts:34–80,187–249,366–419`).
4. The shared types are `PlanLimitsSnapshot`, `PlanLimitOwnerSnapshot` and `PlanLimitWindow` in
   `libs/shared/src/lib/types/plan-limit.types.ts:152–159,247–323`. The state comes from
   `classifyWindow` in `libs/shared/src/lib/utils/plan-limits/window-state.ts`.

### A3. Prototype field → real field

| Prototype field | Real field | Evidence |
|---|---|---|
| Provider name, logo | `provider.label`, `provider.card.providerId` → `ptah-provider-mark` | `PL/inspector-limit-presentation.ts:400–404` |
| Family heading (for example "Gemini Models") | `PlanLimitWindow.group` → `families[].group` | A §field map |
| Window key and label | `cell.windowKey`, `cell.label`, `cell.shortLabel` | `plan-limit.types.ts:41–54` |
| Percent used | `cell.percent` (`null` when unknown), `cell.percentText` | `inspector-limit-presentation.ts:46–47,230–231` |
| Ten segments | `cell.filledSegments` (0–10), `LEDGER_SEGMENTS = 10` | `inspector-limit-presentation.ts:31,213–223` |
| State (ok, near limit, limit reached, not confirmed, no source) | `cell.state` (`healthy`, `warning`, `at-limit`, `unconfirmed`, `muted`), from `PlanWindowState` | `inspector-limit-presentation.ts:103–130`, `window-state.ts:21–29` |
| State flag glyph | `cell.flagGlyph` (▲, ■; empty for healthy) | `inspector-limit-presentation.ts:205–208,233` |
| Reset time | `reset.short`, `reset.full`, `resetFacts` | `plan-limit-tiles.ts:581–595` |
| Source (provider-api, provider-unofficial) | `usedSource`, `resetSource`, `sourceChips` | A §field map |
| Tooltip and accessible name | `cell.tooltip`, `cell.ariaLabel` | `inspector-limit-presentation.ts:236–248` |
| "No source" row, "the count is unknown, not zero" | `cellWithoutWindow` (synthetic stand-in) | `inspector-limit-presentation.ts:306–327` |

**Prototype fields with no real source: 2. Both are DROPPED from this task.** No field of the
bar itself is missing. No phase, acceptance item, test or tooltip in this plan shows them. The
bars use the existing `cell.tooltip` and `cell.ariaLabel` text. These two fields come back only
if the user asks for new plumbing.

1. **Account handle or email** (prototype: "abdo@work"). It does not exist. The owner key is a
   hash. `provider.account` is a short chip from the owner-key suffix, not an email. The
   snapshot account holds the plan type only (`plan-limit.types.ts:152–159,272`).
   Plumbing it would take:
   - a new optional field (for example `accountLabel`) on `QuotaOwnerRef` or
     `PlanLimitOwnerSnapshot` in `libs/shared/src/lib/types/plan-limit.types.ts`;
   - a change in each backend plan-limit reader to read the account identity from the provider
     login (UNCERTAIN: each provider gives it in a different way, and some give none);
   - a privacy decision, because an email is personal data: an opt-in, no email in logs or
     telemetry, and a redaction rule;
   - a pass-through in `buildStatsLimitViewModel` and the presentation module.
   Size: L. It crosses shared, backend and renderer.
2. **Time of the last refused request** (prototype: "The provider refused the last request at
   20:38"). It does not exist. `OwnerLimitEvidence` holds `observedAt`, `source` and an
   optional `pattern` (`plan-limit.types.ts:67–80`). It has no request identifier and no
   request time. The classifier can also make an exhaustion from usage alone
   (`window-state.ts:144–165`), so `observedAt` is not a refusal time. Plumbing it would take:
   - a capture of the refusal (HTTP 429 or a limit message) at the place where each CLI or SDK
     adapter gets the error (UNCERTAIN: the location is not mapped in this round);
   - a new field (for example `lastRefusalAt`) on `OwnerLimitEvidence`;
   - a change to the `planLimits:changed` broadcaster so it pushes the new field;
   - new tooltip text in the presentation module.
   Size: L. It crosses the provider adapters, shared, backend and renderer.

### A4. Display settings and an existing toggle

| Pattern | Storage | Evidence |
|---|---|---|
| Inspector width (per-surface view preference) | `InspectorDockWidthStore`, root service, read-only signal, `localStorage` key `ptah.inspector-dock-width.v1`, storage-event listener for other documents, reset removes the key | `CH/services/session-inspector/inspector-dock-width.store.ts:8–9,35–106` |
| Inspector open or closed | `InspectorOpenStateService`, in-memory map by tab ID, no durable key | `CH/services/session-inspector/inspector-open-state.service.ts:11–52` |
| Stats summary compact or expanded | Local `signal(true)` in the component | `CU/session-stats-summary.component.ts:173–174` |
| Provider detail open or closed | `StatsTileExpansionState`, injected optionally in chat-ui with a local fallback | `PL/stats-tile-expansion.state.ts:17–72` |
| Glass effects (app-wide setting) | `ThemeService`, host state plus `localStorage` mirror `ptah-glass-effects` | `libs/frontend/core/src/lib/services/theme.service.ts:80,219–311` |

A per-surface view preference uses a root signal store over `localStorage`. An app-wide setting
uses `ThemeService` and host state.

### A5. Design tokens

| Prototype name | Status | Note |
|---|---|---|
| `--state-ink-done`, `--state-ink-need`, `--state-ink-err` | EXIST in the four Ptah themes and in stock light and dark | Ptah themes: `apps/ptah-extension-webview/tailwind.config.js:203–206,281–284,336–339,381–384`. Stock themes: `apps/ptah-extension-webview/src/styles.css:431–455` |
| `--state-ink-idle` | EXISTS in the four Ptah themes. NOT SET in the stock themes | `apps/ptah-extension-webview/src/styles.css:433`. Use `var(--state-ink-idle, var(--dial-muted))` as the dials do (`inspector-limits-dials.component.ts:194`). |
| `--surface-border`, `--surface-block-fill`, `--surface-block-fill-hover` | EXIST | `styles.css:251–271,3791–3818` |
| `--ptah-space-1` to `--ptah-space-4`, `--ptah-space-6` | EXIST | `libs/frontend/ui/src/lib/tokens/ptah-tokens.css:11–15` |
| `--ptah-space-5` | INVENTED | Use `--ptah-space-4` or `--ptah-space-6`. The prototype does not use it. |
| `--base-content`, `--base-content-muted` | INVENTED (no declaration anywhere) | Use `var(--base-content, oklch(var(--bc)))` and `var(--base-content-muted, oklch(var(--bcm, var(--bc))))` as the dials do (`inspector-limits-dials.component.ts:194,215`). The deleted ledger used the bare names. Do not copy that. |
| `--rounded-btn`, `--ptah-duration-fast`, `--ptah-ease-standard` | EXIST | B §Token audit |

The theme is set by `data-theme` and `data-theme-mode` on the document root
(`theme.service.ts:271–291`). The state color must go on a `data-state` attribute, not on a bound
class name, because the `ui-class-audit` rule cannot prove a class expression safe
(`tools/ui-class-audit/`, commit `1ad6876c5a` message).

### A6. Defects found in the current dials (not caused by this task)

1. The detail panel is in `@if (open)` (`inspector-limits-dials.component.ts:133`). When the panel
   is closed, `aria-controls` (line 108) points to an ID that is not in the DOM.
2. The window buttons set `aria-expanded` (lines 53, 87) but not `aria-controls`.
3. No Escape handler closes an open provider detail.

**Tracked, out of scope here.** These defects are in TASK_2026_2539_59dd. This task does not
change the dials, because the user asked that nothing existing be replaced or altered. The new
bars component must not copy these defects.

## Part B — Plan

### B1. Where the toggle lives — recommendation: a persisted view preference

Store the choice in a new root signal store over `localStorage`. Copy the
`InspectorDockWidthStore` pattern: a read-only signal, a guarded read and write, a value check,
and a `storage` event listener.

- Key: `ptah.inspector-limit-view.v1`. Values: `dials` (default) or `bars`. Any other value
  reads as `dials`.
- File: `PL/inspector-limit-view.store.ts`, `providedIn: 'root'`.
- The lanes component injects the store. This follows the local precedent of
  `StatsTileExpansionState`, which chat-ui components inject in the same folder.

Reasons:

- The user asks for an option. An option that resets at each restart or at each tab change does
  not meet the request. Local view state (`signal`) does that.
- The inspector width is the nearest precedent: a view preference of the same sidebar, stored in
  `localStorage`. The app-wide `ThemeService` and host-state path is for appearance settings of
  the full app, and it needs RPC and host changes. That is too much for one sidebar view.
- Two inspectors in split view read the same signal, so they stay the same.

UNCERTAIN: `localStorage` of the Electron renderer stays after a restart, because the
`InspectorDockWidthStore` relies on it. The plan does not test this separately.

### B2. A separate component, adapted from the deleted ledger

Restore `InspectorLimitsLedgerComponent` (`ptah-inspector-limits-ledger`) to
`PL/inspector-limits-ledger.component.ts` from `1ad6876c5a^`, then adapt it (Part 0.5). After the
adaptation it has the same inputs as the dials:
`providers = input.required<readonly InspectorLimitProvider[]>()` and
`sessionId = input<string | null>(null)`.

Reasons for a separate component, not a display mode of the dials:

- The dials file is already 561 lines with an inline template and styles. A second layout in the
  same file makes it twice as large and mixes two style sets.
- The data model is already shared. Both views read `InspectorLimitCell`, so no logic is copied.
- The deleted ledger already draws ten segments, `data-state` inks, families, usage rows and
  the reason line, against the same data shape (Part 0.4).
- `InspectorLimitsLanesComponent` selects the view with `@switch`. The dials stay unchanged.

Risk: the provider detail markup (owner lines, usage rows, extra tiles) is in both views. A
shared detail component would change the dials, so it is out of scope (risk 7).

### B3. Ten segments and the percent

Use the existing rule (`inspector-limit-presentation.ts:213–223`). Do not compute it again in
the template.

| Reading | Lit segments | Shown text |
|---|---|---|
| State `limit-reached` | 10 | the percent |
| 100 percent, state not `limit-reached` | 9. The inspector caps a non-reached display at 99 percent (A §Current state). | `99%` |
| 90–99 percent | 9 | the percent, `warning` ink from 90 percent |
| 10–89 percent | floor(percent / 10) | the percent |
| 1–9 percent | 0 | the percent, for example `3%` |
| 0 percent | 0 | `0%` |
| Unknown (`percent === null`) | 0 | an em dash, `muted` ink |

Floor is acceptable for the real data. A lit segment always means "at least ten full percent", and
only a reached limit fills the bar. A full bar never means 95 percent. The percent text is always
next to the bar, so 1–9 percent does not read as zero. Open question Q2 gives the alternative.

### B4. Unconfirmed and missing readings

| Case | Drawing | Accessible name (from `cell.ariaLabel`) |
|---|---|---|
| Not confirmed, aged, estimate only (`unconfirmed`) | Every segment has a 1 px dashed outline in the idle ink. Lit segments keep a fill in the idle ink. The percent shows. The flag shows the not-confirmed glyph. | "Antigravity, Gemini Models, Weekly, 72 percent used, not confirmed" |
| Unknown percent (`muted`) | Ten empty segments, em dash, muted ink | "…, usage unknown, …" |
| No usage source (`cellWithoutWindow`) | Label "No source", ten empty segments, em dash, muted ink | "{provider}, no usage source, the count is unknown, not zero" |

The prototype CSS makes unconfirmed segments hollow, also the lit ones
(`03-css-new.html:39`). Then a 72 percent unconfirmed reading looks empty. The plan keeps the fill
and adds the dashed outline. Open question Q1.

The dashed outline is in addition to color, so the state does not depend on color alone. The
`flagGlyph` gives a third cue.

### B5. Accessibility

- **Rows.** Each window row is a native `<button type="button">`. Its accessible name is
  `cell.ariaLabel`: window, reading and state in words. All children (indicator, label, segments,
  percent, flag) are `<span>` or `<i>` with `aria-hidden="true"`. No child is focusable or
  interactive. The segments do not get `role="meter"`, because a meter role on or in a button is
  not valid. The button name already gives the reading.
- **Disclosure.** Every trigger of a provider (each row and the chevron button) sets
  `[attr.aria-expanded]="open"` and `[attr.aria-controls]="panelIdOf(provider.id)"`. The detail
  panel is always in the DOM with `[id]` and `[hidden]="!open"`. Do not use `@if (open)`, so
  `aria-controls` always points to an element (see A6).
- **Keyboard.** Tab moves between the triggers. Enter and Space work through the native button.
  Escape on a trigger or in the open panel closes the panel and moves the focus to the trigger
  that opened it. This copies `attention-permission-actions.component.ts:94–100,134–139`.
- **Toggle.** The header has a group (`role="group"`, `aria-label="Plan limit view"`) with two
  native buttons, "Dials" and "Bars". Each has `aria-pressed`. The group is outside every row, so
  no interactive element is inside another one.
- **Legend.** The lanes legend changes with the view. Bars: "Each segment is ten percent used. A
  dashed outline means the reading is not confirmed. A dash means usage is unknown. Select a
  provider for details."
- **Change announcement.** No live region is necessary. The pressed state of the toggle tells the
  change.

### B6. Themes

- Use only the tokens of A5, with the fallbacks given there.
- State ink on the row through `[attr.data-state]`: `healthy` → `--state-ink-done`, `warning` →
  `--state-ink-need`, `at-limit` → `--state-ink-err`, `unconfirmed` →
  `var(--state-ink-idle, var(--dial-muted))`, `muted` → the muted content fallback.
- Empty segment: `--surface-border`. Lit segment: `currentColor`.
- Focus ring: `outline: 2px solid var(--base-content, oklch(var(--bc)))`.
- No hard-coded color. Capture the Ptah Glass Light and Ptah Glass themes in the visual check.
  Also check one stock theme, because `--state-ink-idle` is not set there.

### B7. Phases

All checks use the project names `@ptah-extension/chat-ui`, `@ptah-extension/chat` and
`@ptah-extension/webview-e2e-harness`. The coordinator runs the checks. CLI lanes run only
`npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`,
`npx tsc --noEmit --project <tsconfig>` and `npx eslint <changed files>`.

#### Phase 1 — Bars component, not wired, no user-visible change (approved scope, 2026-12-19)

Files (nothing else):

- `PL/inspector-limits-ledger.component.ts` (`InspectorLimitsLedgerComponent`): restored
  unchanged from `1ad6876c5a^` in one commit, then adapted in the next commit (the four gaps of
  Part 0.4 and the decided Q1 style)
- `PL/inspector-limits-ledger.component.spec.ts`: restored, then rewritten for the new layout
- `PL/inspector-limit-presentation.spec.ts`: new mapping cases only

Not in Phase 1 (moved to Phase 2): the `view` input and `@switch` in
`InspectorLimitsLanesComponent`, and the `index.ts` export. The dials file does not change in
any phase.

Acceptance:

- No row is a button. Each provider panel has exactly one disclosure button.
- No style uses `--base-content` or `--base-content-muted` without the fallback.
- No tooltip, name or detail line shows an account email or a last-refusal time (A3, dropped).
- Ten segments match `cell.filledSegments` for 0, 5, 18, 41, 95, 99 percent, reached and unknown.
- The not-confirmed row has the dashed outline and keeps its lit segments.
- The no-source row shows "No source" and the em dash.
- `aria-controls` always matches an `id` in the DOM. `hidden` follows `aria-expanded`.
- Escape closes the panel and returns the focus to the trigger.
- No user-visible change, because the default view stays `dials`.

Checks (focused only, as the parent ordered; no `npm run verify`, no `nx`, no build, no e2e):

- `npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath <the two specs and the presentation spec>`
- `npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json` and `tsconfig.spec.json`
- `npx eslint <changed files>`

#### Phase 2 — The persisted toggle and the visual check

Files:

- New `PL/inspector-limit-view.store.ts` and `PL/inspector-limit-view.store.spec.ts`
- `CU/inspector-stats/inspector-limits-lanes.component.ts`: inject the store, add the toggle
  group in the header, change the legend text with the view. The `view` input from Phase 1
  becomes an optional override for tests and previews.
- `CU/inspector-stats/inspector-limits-lanes.component.spec.ts`: toggle, `aria-pressed`, legend
- `libs/frontend/webview-e2e-harness/src/lib/scenarios/plan-limits/plan-limits-visual.e2e.spec.ts`:
  add one bars scenario with its own selectors. Commit `2d6376d84d` points the fixtures at the
  dial markup.
- Optional: the design preview `plan-limits-rail.shot.ts` (changed in `1ad6876c5a`)

Acceptance:

- The choice stays after a reload and is the same in two split-view inspectors.
- A bad stored value reads as `dials`.
- The visual check passes in both themes at the narrow dock width (336 px) and the wide width
  (448 px).

Checks:

- `npm run verify -- --related -p @ptah-extension/chat-ui,@ptah-extension/webview-e2e-harness`
- `npm run verify -- -t lint,typecheck -p @ptah-extension/chat-ui,@ptah-extension/webview-e2e-harness`
- `npm run verify -- -t typecheck-templates -p ptah-extension-webview`
- Mandatory visual check under the lock, plan-limits scenario only, both themes:
  `node scripts/verify.mjs --exec --task limits-bars-visual -- <plan-limits scenario command>`.
  Put the before and after images in a PR comment.

#### Phase 3 — REOPENED with new content (2026-12-19, after the user reviewed the real app)

The first Phase 3 (a shared detail panel plus the dials accessibility fixes) was dropped, because
the user asked that nothing existing be altered. The user then ran the real app and rejected the
result. His words: "the main idea is more numbers stats, more charts, progress bars and less
text, and now what I see is the opposite of that, even charts and spaces with each column is not
respected". He asked for both views to be elevated. **This authorizes changes to the dials.**

The earlier phases were verified only against a two-provider fixture. The real reading has five
providers and model families, which no fixture produced.

Three defects, confirmed in the source:

| ID | Defect | Evidence |
|---|---|---|
| D1 | A provider that reports model families takes the whole grid row, so the columns break. | `inspector-limits-dials.component.ts:31` sets `cell-wide` from `provider.hasFamilies`; the style block has `grid-column: 1 / -1` and `max-width: none`. |
| D2 | The open panel describes every window twice in prose: once as `cell.tooltip`, once as an owner line. One provider produced six paragraph lines. | `inspector-limits-dials.component.ts:133–174`; the owner sentence is built at `stats-limit-view-model.ts:129`. |
| D3 | The family name is printed three times: the heading, the template prefix and the label inside the tooltip. | Rendered text: "Gemini Models · Antigravity (#7855) · Gemini Models · Weekly. 72% used, ..." |

Fix, in both views:

1. Delete `cell-wide`. Every provider cell keeps the same grid track. A provider with families
   stacks a compact family caption and its dials inside its own cell.
2. Replace the prose paragraphs with aligned stat rows that share their columns:
   window, ten-segment mini bar, percent, reset, source. The row is not interactive and carries
   `cell.ariaLabel` as hidden text.
3. Add structured fields to `InspectorLimitCell` (`usedText`, `resetShort`, `sourceShort`,
   `groupLabel`, `plainLabel`) and change `ProviderLaneLimitModel.ownerDetails` from a sentence to
   a structured `OwnerLimitDetailRow`, so a view can align it instead of printing it.
4. Print the family caption once, and drop an owner row whose window is already drawn.
5. New design-preview fixture state `families`: Antigravity with two groups and four windows, the
   reading the user saw. `FIVE_STATE_OWNERS` becomes `PREVIEW_STATE_OWNERS`.

Also folded in, because the same block is rewritten: the dials panel moves from `@if (open)` to
`[hidden]`, so `aria-controls` always names an element that exists. That closes defect 1 of
TASK_2026_2539_59dd; its Escape defect stays in that task.

Files: `inspector-limit-presentation.ts`, `inspector-limits-dials.component.ts`,
`inspector-limits-ledger.component.ts`, `stats-limit-view-model.ts` and its types,
`plan-limits-cards.fixtures.ts`, both design-preview shots, and the specs of each.

Checks: the focused three, then the Electron capture of the `families` state in both themes.

### B8. Risks

1. **Dangling `aria-controls`.** If the bars copy the dials, the A6 defect copies too. Phase 1
   prevents it.
2. **`ui-class-audit`.** A bound state class fails the audit. Use `data-state`.
3. **Undefined tokens.** `--base-content` and `--base-content-muted` have no declaration. The
   deleted ledger used the bare names. Use the fallback form.
4. **Idle ink in stock themes.** `--state-ink-idle` is not set in stock light and dark. Keep the
   fallback.
5. **Narrow width.** A 1 px dashed outline on a 6 px high segment can be hard to see at 336 px.
   The visual check must look at it. If it is not clear, put one dashed outline around the full
   track, as the deleted ledger did (Q1 option c).
6. **e2e selectors.** The plan-limits harness points at the dial markup. The bars need their own
   selectors and must not break the dial scenario.
7. **Detail drift.** The provider detail markup is in two files: the dials and the bars. A shared
   component would change the dials, so it is out of scope. A later task can merge them.
8. **Height.** For the ten-window sample the ledger needs 444 CSS pixels and the dials need 366
   (`TASK_2026_2492_b6ba/context.md:24–26`). The bars view is taller. The toggle makes this the
   user's choice. The dials stay the default (Q3).
9. **A withdrawn design comes back.** The user withdrew the "strip closed, ledger open" design on
   2026-12-16 (Part 0). This plan brings back the ledger rows only, as an opt-in view, and not the
   strip. Before Phase 1, the user confirms that this is what he wants (R3 report).

## Decisions (2026-12-19, approved by the user through the parent session)

| ID | Decision |
|---|---|
| Q1 | Not-confirmed window: a dashed outline on each segment. Lit segments stay filled. The prototype's hollow look is rejected, because a 72 percent reading must not look empty. |
| Q2 | CORRECTED 2026-12-19 (Command Center message after phase 2): 1–9 percent lights ONE segment, so an active window never draws as empty. 0 percent and unknown readings stay empty. Floor applies from 10 percent. Implemented in `inspector-limit-presentation.ts` (the `filledSegments` rule), which only the ledger reads; the dials do not read `filledSegments`, so they do not change. The earlier approval had confirmed floor (0 segments); this correction replaces it. |
| Q3 | Default view: Dials. |
| Q4 | Toggle location: the PLAN LIMITS header only, beside the section title. |
| Q5 | Toggle scope: the session inspector sidebar only. |
| Q6 | CHANGED 2026-12-19: Phase 3 is dropped. The dials defects (A6) are tracked in the follow-up task TASK_2026_2539_59dd and are out of scope here. This task does not touch `inspector-limits-dials.component.ts`. This task has 2 phases. |
| Q7 | DECIDED 2026-12-19 by the user's own words: YES. The ledger rows come back as an opt-in view, without the chip strip. He wants "a simple toggle beside the title" that shows either the pie-chart form or the progress-bar form, and nothing replaced. |
| Name | FINAL 2026-12-19: the component keeps its restored name `InspectorLimitsLedgerComponent` (`ptah-inspector-limits-ledger`, file `PL/inspector-limits-ledger.component.ts`). The user sees the label "Bars". The first Phase 1 commit `4f09f720a1` used the name `InspectorLimitsBarsComponent`. The parent then asked for a restore-then-adapt history, so commit `e7d76c0064` restores the ledger unchanged and the next commit moves the reviewed code onto it and deletes the bars files. History is not rewritten. |
| Phase 1 scope | Add the component and its spec only. Do not change `InspectorLimitsLanesComponent`: no `view` input and no `@switch` yet (moved to Phase 2). No user-visible change. |
| Height | RECORDED 2026-12-19: ten windows need about 444 px as the ledger and about 366 px as the dials (`TASK_2026_2492_b6ba/context.md:24–26`). This is acceptable because the ledger view is opt-in and the dials stay the default. |
| e2e (gap 4) | No e2e selector tests the old ledger layout (commit `2d6376d84d` moved the fixtures to the dials). The name `'ledger-open'` at `plan-limits-visual.e2e.spec.ts:239` is only a screenshot file name in a dials scenario. It stays, because a change would alter a dials test. Ledger e2e selectors come in Phase 2. |
| Disclosure | One disclosure button for each provider panel, never two. The window rows are not buttons. Each row gives its accessible name (`cell.ariaLabel`) as text, and its visual parts are `aria-hidden`. This replaces the "each row is a button" text in B5. |

## Option record (no open questions; all decided on 2026-12-19, see "Decisions" above)

| ID | Question | Options | Suggested default |
|---|---|---|---|
| Q1 | How to draw a not-confirmed window? | (a) Dashed outline on each segment, lit segments keep a fill. (b) As the prototype: dashed and hollow, also the lit ones. (c) One dashed outline around the full track, normal fill. | (a) |
| Q2 | How to fill 1–9 percent? | (a) Floor: 0 lit segments, the number shows. (b) Light one segment for any value above 0, floor above 10. (c) Round to the nearest ten. | (b), changed from (a): an active window must not draw as empty. Only the ledger reads `filledSegments`. |
| Q3 | What is the default view? | (a) Dials, the bars are opt-in. (b) Bars. | (a) |
| Q4 | Where is the toggle? | (a) "Dials / Bars" in the PLAN LIMITS header only. (b) Also in the Settings page. (c) Settings page only. | (a) |
| Q5 | What does the toggle change? | (a) The session inspector only. (b) Also the plan-limit tiles of the stats summary. | (a) |
| Q6 | Fix the dials accessibility defects (A6) in this task? | (a) Yes, as Phase 3. (b) No, in a separate BUGFIX task. | (a) |
| Q7 | The ledger rows were withdrawn on 2026-12-16 together with the chip strip (Part 0). Bring back the ledger rows only, as an opt-in view? | (a) Yes, ledger rows only, opt-in, no strip. (b) Yes, and make the bars the default. (c) No, keep the dials only. | (a) |

The two dropped fields of A3 (account email, last-refusal time) are not open questions of this
task. They need a separate task with new plumbing if the user asks for them.
