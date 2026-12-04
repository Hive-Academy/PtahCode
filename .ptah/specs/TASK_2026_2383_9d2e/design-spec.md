# Design Specification - Review run detail pane (TASK_2026_2383_9d2e)

Surface: Electron Reviews page, run-detail pane (`libs/frontend/review-runs-ui`). Design system: the project's own
(`@ptah-extension/ui`, `apps/ptah-extension-webview/tailwind.config.js`, `libs/frontend/ui/src/lib/tokens/ptah-tokens.css`);
authoritative, nothing re-derived. No new tokens are introduced anywhere in this document.
Prototype: `prototype/index.html` (open with `#state=failed&theme=dark&w=1280`).

Tags: `[project-rule]` = already true in the repo, with source. `[lane-proposed]` = introduced by this design (listed again in `prototype/README.md`).

## 1. Audience and goals

- Operator running PR reviews in Electron. Question order when opening a run: did it work, and if not why, and when can it run again, what did it cost, which lens or lane is to blame, what did it find.
- Goals: (1) cause of every stop in words, with reset time, without reading logs; (2) key numbers as tiles and charts, not one muted line; (3) a detail pane that is wider than today at every window width >= 1200 px and never narrower at 768-1199 px; (4) zero parity loss (section 10).
- Non-goals: model-pool state (D2), `lane_outcome_records` (D3), unfilled `ReviewRun` fields (D4), walkthrough/artifact content (placeholders stay).

## 2. Current-state evidence

| Evidence | Source |
| --- | --- |
| Detail pane is the fluid third pane of `ptah-inbox-layout`; leading 240 px from 1200 px, list 340 px from 768 px, both fixed by page inputs | `review-runs-page.component.ts` `[leadingWidth]=240 [listWidth]=340`; `inbox-layout.component.ts` (tiers at `min-[768px]`, `min-[1200px]`) |
| Page capped at 1600 px, padding 4 / 6 | `review-runs-page.component.ts` `max-w-[1600px] p-4 min-[768px]:p-6` |
| Today's detail width = W - 48 - 240 - 340 - 32 (>= 1200 px): 1280 -> 620, 1600 -> 940 (cap binds), 1920 -> 940 | arithmetic from the two lines above |
| Every statistic is muted text; coverage is a `xs` meter; failure is one `alert-error` sentence; lens `error` text is raw (`status-failed: usage-limit (resets at ...)`) | `review-run-detail.component.ts` lines 35-37, 43-53, 65, 79 |
| Container-queries plugin is not installed, so pane tiers are viewport media queries; intrinsic grids (`auto-fit minmax`) are the only width-adaptive tool inside the pane | comment in `inbox-layout.component.ts`; `ptahCardGrid` uses the same technique `[project-rule]` |
| Contrast measured by the project: `base-content-muted` >= 4.5:1 on every theme, state inks documented as tuned for `surface-1/2` | `tailwind.config.js` comments, `base-content-muted.spec.ts` |

Corrections to the task appendix (verified in source): `ptah-status` lives in `libs/frontend/ui/src/lib/badge/status.component.ts` and takes `status: PtahStatus` ('running'|'queued'|'pending'|'needs-review'|'warning'|'failed'|'offline'|'completed'|'online'), `label`, `appearance` ('pill'|'inline'|'dot'), `size`. The older `ptah-ui-status-badge` is a different, simpler component; do not use it. `ptah-timer`, `ptah-relative-time`, `ptah-countdown` exist in `libs/frontend/ui/src/lib/time/`.

## 3. Layout and information hierarchy

### 3.1 Order (top to bottom) and why it changed

| # | Block | New component | Shown when | Justification |
| --- | --- | --- | --- | --- |
| 1 | Header: back (< 768), title, subline, status, action bar | `review-run-header` | always | Identity first; actions stay with identity. Unchanged order. |
| 2 | Rerun error | inline `ptah-alert` | rerun error | next to the button that caused it |
| 3 | Run failure callout | `ptah-alert tone=error` | `run.failure` | Req 6.4: first content after header for failed runs. Now names stage, human code label, sanitized message, code in mono. |
| 4 | Retry notice | badge + text in the same callout group | `headRetry` | Belongs to the failure story; was loose text. |
| 5 | Cause summary | `review-cause-summary` | any stage with `stop`/`error`, or a note | Req 2.6; answers "which lanes, why, when again" before any number. Grouped by cause so five lanes on one limit are one row. |
| 6 | GitHub status sync | `review-status-sync` | `statusSync` present | Pending/failed = warning row in the cause area (PR checks stale = action-relevant). Written = quiet fact in the meta row. |
| 7 | Meta row | `ptah-description-list` density compact | always | Queued / started / completed / deadline (in contract, never displayed), and "GitHub status: written". Collapses to 2 columns. |
| 8 | Stat tiles (4) | `review-run-summary` | always | Duration, Tokens, Cost, Lens coverage. |
| 9 | Charts (2) | `review-run-summary` | lens records | Lens outcomes (donut + legend), per-lens duration (meters). |
| 10 | Partial note + coverage notes | note + `ptah-disclosure` | partial / notes | Partial note stays visible; notes mono list collapses behind a disclosure (default closed when > 4 notes). |
| 11 | Stages | `review-stage-card` grid | always | Pipeline order. |
| 12 | Lenses | `review-lane-card` grid + weaker-evidence badge | lens records | Per-lens lane, model, verdict, cause. |
| 13 | Findings | unchanged `ptah-review-findings-panel` | always | Unchanged. |
| 14 | Placeholders | unchanged text | always | Parity 44/45. |

Change from the requested order: the meta row (7) sits between cause summary and tiles because the attempt timing explains the duration tile and the deadline explains a "Run deadline reached" cause. Everything else follows the requested order.

### 3.2 Pane geometry (window width W; Electron desktop)

Page cap `max-w-[1600px]` becomes `max-w-[1920px]` (page padding unchanged: 16 px below 768, 24 px from 768; see 3.2.1).

| W (px) | Panes shown | List width | Leading | Detail outer / inner (inner = outer - 2 x 20 pane padding) | Today's detail outer |
| --- | --- | --- | --- | --- | --- |
| < 768 (e.g. 500) | one pane (list or detail) | full | none | W - 32 / W - 72 | same |
| 768 | list + detail | 280 | none (repo select in list header) | 768 - 32 - 280 - 16 = 440 / 400 | 364 |
| 1024 | list + detail | 300 | none (repo select) | 1024 - 48 - 300 - 16 = 660 / 620 | 620 |
| 1280 | list + detail | 320 | none (repo select) | 1280 - 48 - 320 - 16 = 896 / 856 | 620 |
| 1600 | list + detail | 320 | none (repo select) | 1600 - 48 - 320 - 16 = 1216 / 1176 | 940 |
| 1920 | leading + list + detail | 320 | 208 | 1920 - 48 - 208 - 320 - 32 = 1312 / 1272 | 940 |

Rules `[lane-proposed]`:
- Page `hasLeading` is true only from 1800 px (signal from `matchMedia('(min-width: 1800px)')`); below that the repository filter is the existing `ptahSelect` in the list header (same `store.setRepoFilter`). At 1800 the detail inner width is 1166 against 1374 at 1799 - the dip is accepted because 1166 still exceeds the 856 px of a 1280 window.
- List width is bound to a viewport-tier signal: 280 (768-1023), 300 (1024-1279), 320 (>= 1280). 768-1023 uses page padding 16 so the detail gains 16 px.
- The three signals live in one small helper `review-pane-tier.ts` inside review-runs-ui (no shared-lib change). If `ptah-inbox-layout` later gets container tiers, the helper is deleted (flagged in section 12).
- Widening claim check (task 5.1/5.2): 768 +76, 1024 +40, 1280 +276, 1600 +276, 1920 +372 px of outer width vs today.

#### 3.2.1 Intrinsic grids (no breakpoints inside the pane)

Every grid is `display:grid; gap` with `grid-template-columns: repeat(auto-fit, minmax(min(<min>, 100%), 1fr))` written as a literal Tailwind arbitrary class so JIT finds it `[project-rule: ptahCardGrid uses the same form]`.

| Grid | Min track | Class | Columns at inner 400 / 620 / 856 / 1176 / 1272 |
| --- | --- | --- | --- |
| Stat tiles (4) | 9rem | `grid-cols-[repeat(auto-fit,minmax(min(9rem,100%),1fr))]` | 2 / 4 / 4 / 4 / 4 |
| Charts (2) | 20rem | `grid-cols-[repeat(auto-fit,minmax(min(20rem,100%),1fr))]` | 1 / 1 / 2 / 2 / 2 |
| Stage cards | 17rem | `grid-cols-[repeat(auto-fit,minmax(min(17rem,100%),1fr))]` | 1 / 2 / 3 / 4 / 4 |
| Lens cards | 22rem | `grid-cols-[repeat(auto-fit,minmax(min(22rem,100%),1fr))]` | 1 / 1 / 2 / 3 / 3 |
| Cause rows, meta | one column list / `ptah-description-list` 1 -> 2 columns via the same technique (min 14rem) | | |

No horizontal scroll at any width because every track is `min(..., 100%)` and text uses `min-w-0 break-words`; mono ids use `break-all`.

### 3.3 Wireframes

Legend: `[S]` ptah-status, `(c)` cause badge, `##` tile, `~~` chart.

**1920 (leading + list + detail 1312)**

```
+--------+--------------+-----------------------------------------------------------------------+
| Repos  | Runs         | #1482 Add lane pool selection             [Failed]   [Rerun dry] (Rerun live)
| 208    | 320          | org/repo . a1b2c3d4e5 . Poll                                          |
|        |              | [!] Failed in Lanes: No lane available - message (lane-unavailable)   |
|        |              | [i] Retry after 18:05 (in 1h 12m)                                     |
|        |              | Why lanes stopped - 6 lenses                                          |
|        |              |  (c Usage limit) security, performance  resets 18:00 (in 1h 12m)      |
|        |              |  (c Auth) correctness ... (c Timeout) tests ... (c No lane with room) ... |
|        |              | [!] GitHub status not updated - Bot authentication refused. Retry 18:05 |
|        |              | Queued 14:02 . Started 14:02 . Completed 14:11 . Deadline 14:32       |
|        |              | ## Duration  ## Tokens  ## Cost   ## Lens coverage   (4 across)        |
|        |              | ~~ Lens outcomes (donut+legend)  ~~ Lens duration (meters)  (2 across) |
|        |              | Stages: [card][card][card][card]  (4 across, 2 rows)                  |
|        |              | Lenses: [card][card][card]  (3 across)                                |
|        |              | Findings panel . Walkthrough placeholder . Artifacts placeholder      |
+--------+--------------+-----------------------------------------------------------------------+
```

**1600 and 1280 (list + detail; detail 1216 / 896)**: same blocks; at 1600 stages 4 across, lenses 3; at 1280 stages 3, lenses 2, charts 2, tiles 4. Repository `select` sits above the list.

**1024 (detail 660)**: tiles 4 across (compact value size), charts 1 across (stacked), stages 2, lenses 1, meta row 2 columns.

**768 (list 280 + detail 440)**: tiles 2x2, charts stacked, stages 1, lenses 1, action buttons wrap under title, cause rows wrap detail line under label.

**< 768 (single pane)**: header gets the `All runs` back button; everything one column except tiles (2x2). Focus moves to the title on open (parity 46).

## 4. Components and tokens (exact selectors and inputs)

Only `@ptah-extension/ui` exports, plus `lucide-angular` icons already used by review-runs-ui (`review-bot-identity.component.ts`).

| Element | Component | Inputs / usage | Source |
| --- | --- | --- | --- |
| Run status | `ptah-status` | `[status]="statusInk(run.status)" [label]="reviewStatusLabel(run.status)" appearance="pill" size="sm"`. Map: queued->queued, running->running, succeeded->completed, partial->needs-review, failed->failed, superseded->warning, skipped->pending, interrupted->warning. Glyph shape differs per ink (not colour alone). Replaces the hand-made dot badge (kept `data-testid="review-detail-state"` on the wrapper). | `badge/status.component.ts`; the parity row says "may become `ptah-status`" |
| Stage / lens status | `ptah-status` | `size="sm" appearance="inline"`, label = existing `label(status)` | same |
| Buttons | `button[ptahButton]` | dry run `variant="primary"`, live `variant="ghost"` (one primary per surface) | existing; skill rule |
| Callouts | `ptah-alert` | run failure: `tone="error" title="Failed in {Stage}" headingLevel="3" live="assertive"`; retry/stop: `tone="warning"`; status sync: `tone="warning"` / `"error"`; legacy/info notes: `tone="info" compact`. Body is projected content; secondary text inside uses `text-base-content`, never `text-base-content-muted` (see contrast 8.3). | `foundation/alert.component.ts` |
| Stat tiles | `ptah-stat` | `appearance="surface" layout="tile" size="sm" headingLevel="3"`; `[value]` string or number; `[unit]`; `[accuracy]="'lower-bound'"` for `tokensPartial`/`costPartial`; `[accessibleValue]` = `UsageFigure.srText`; `[placeholder]="'—'"` with `[value]=""` for unknown; `[hint]`; `[loading]` while loading. `[valueFormat]` unused (existing formatters keep the grouping rules). | `charts/stat.component.ts` |
| Coverage ring in tile | `ptah-ring` in the `[ptahStatMedia]` slot | `[value]="done" [max]="total" label="Completed lenses" size="inline" [tone]="'ok'|'warn'|'err'" [centerOnly]="true"`; running: `[indeterminate]="true"` | `charts/ring.component.ts` |
| Lens outcomes | `ptah-donut` | `[segments]` = succeeded (`var(--state-ink-done)`), partial/interrupted (`var(--state-ink-need)`), failed (`var(--state-ink-err)`), in progress (`var(--state-ink-idle)`); zero segments omitted; `label="Lens outcomes"` `centerCaption="lenses"`; always with a visible legend `<ul>` "label count" next to it | `charts/donut.component.ts`, `PtahChartSegment.color` takes a CSS colour |
| Per-lens duration | `ptah-meter` per lens (comparative: all share `max` = slowest lens) | `[value]="durationMs" [max]="slowest" [label]="lensName" [valueText]="'94 s'" [tone]="'ok'|'warn'|'err'|'neutral'" size="xs" [showValue]="true"`; unknown duration: `[indeterminate]="true"` + `valueText="unknown"` (running) or no bar + text "unknown" | `charts/meter.component.ts` (a bar-chart component does not exist; composed, not new) |
| Chart cards | `ptah-surface-card` | `variant="card" density="comfortable" ariaLabel="..."` | `surfaces/surface-card.component.ts` |
| Meta row | `ptah-description-list` | `[items]` term/value/mono, `density="compact" [divided]="false" ariaLabel="Attempt timing"` | `patterns/description-list` |
| Times | `ptah-relative-time [value]` + `title` with local absolute | relative text, absolute in tooltip | `time/relative-time.component.ts` |
| Elapsed | `ptah-timer` | running: `[startedAt]="run.startedAt" format="compact" label="Elapsed time"`; finished: `[startedAt] [endedAt]`; null start: `unknownReason="Not started"` | `time/timer.component.ts` |
| Reset countdown | `ptah-countdown` | `[deadline]="stop.resetAt" format="compact" size="sm" label="Resets in"`; expired state reads "reset"; |  `time/countdown.component.ts` |
| Cause / note chips | `span[ptahBadge]` | `appearance="soft" size="xs" [tone]` (tone per table 5.1) containing a `lucide-angular` icon and the label | `badge/badge.directive.ts` |
| Disclosure | `ptah-disclosure` | `label="Coverage notes ({n})"`, `size="sm"` | `patterns/disclosure` |
| Empty / loading / error | `ptah-state-panel state="empty"`, `ptah-skeleton`, `ptah-stat [loading]`, `ptah-alert tone="error"` | see 6 | existing |
| Layout | `ptah-inbox-layout` | inputs `[hasLeading]` (signal), `[leadingWidth]=208`, `[listWidth]` (signal) | existing; no change to the lib |

Surface and ink tokens `[project-rule]`: pane `surface-1`; tiles and cards `surface-2` (tile via `ptah-stat`, cards via `surface-2 rounded-box`); text `text-base-content`, secondary `text-base-content-muted`; state inks `text-state-run|need|err|done|idle`; borders `border-state-need` for fallback notes (existing usage). No `surface-3` text (see 8.3).

Typography `[project-rule]` roles from `tailwind.config.js` (`text-ptah-section-title`, `text-ptah-label`, `text-ptah-hint`, `text-ptah-code`): section headings `text-ptah-section-title`; card titles `text-sm font-semibold`; meta `text-ptah-hint`; ids and models `font-mono text-ptah-code`.

No new shared-lib component is needed. Not available and therefore composed: (a) horizontal bar chart -> stacked `ptah-meter`; (b) cause chip -> `ptahBadge` + icon; (c) key-value tiles -> `ptah-stat`.

## 5. Causes and notes

### 5.1 Cause classes (backend field `StageRecord.stop.cause`, proposed G3; renderer maps enum -> presentation)

| Class (enum) | Label (visible) | Icon (lucide) | Tone | Detail line |
| --- | --- | --- | --- | --- |
| `usage-limit` | Usage limit | `Gauge` | warn | "Resets 18:00 (in 1h 12m)" / "Reset time unknown" / after reset: "Limit reset at 18:00" |
| `auth` | Lane sign-in failed | `KeyRound` | err | "The lane's provider rejected its credentials." |
| `timeout` | Lane timed out | `TimerOff` | err | "No result before the lane time limit (15 min)." |
| `deadline` | Run deadline reached | `Hourglass` | err | "The review deadline passed before the lane finished." |
| `no-room` | No lane with room | `Ban` | warn | "Every lane was at its limit when this stage started." |
| `output-missing` | No output produced | `FileX` | err | "The lane ended without writing a result." |
| `output-invalid` | Output was invalid | `FileWarning` | err | "The result did not match the expected format." plus sanitized text if provided |
| `source-mutated` | Source changed during review | `ShieldAlert` | err | "The lane modified the checkout, so its result was discarded." |
| `lane-failed` | Lane failed | `CircleX` | err | sanitized message when provided |
| unmatched (`other` / renderer fallback when only `error` exists) | Other | `CircleQuestionMark` | warn | sanitized `error` text, never hidden |
| note: ran without limit check | Ran without a limit check | `ShieldOff` | warn | "Usage limits could not be checked for this lane." |
| note: model substituted (G2) | Model substituted | `Replace` | info | "Requested {requested}, ran {ran}." only when the ran model is known and differs |

Copy rules: labels are sentence case, no code names. Detail lines are short, never raw reason strings. Raw `error` text appears only for `lane-failed`, `output-invalid` (sanitized, 160 chars, `title` for the rest) and `other`.
Colour is never the only cue: each class has its own icon shape and the label word; tone only picks badge tint. SR text = "{label}. {detail}".

### 5.2 Run failure code labels (`ReviewFailureCodeSchema`, one per value)

checkout-missing "Checkout missing" . head-missing "Head commit missing" . git-timeout "Git timed out" . git-failed "Git command failed" . command-scope "Command outside allowed scope" . github-auth "GitHub authentication failed" . github-rate-limit "GitHub rate limit reached" . github-http "GitHub request failed" . diff-too-large "Diff too large" . publication-blocked "Publication blocked" . lane-unavailable "No lane available" . lane-timeout "Lane timed out" . lane-failed "Lane failed" . prompt-too-large "Prompt too large" . schema-invalid "Output format invalid" . persistence "Results could not be saved" . unknown "Unknown failure". Stage labels: discovery "Discovery", context "Context", lanes "Lanes", verification "Verification", publication "Publication", other "Review".
Callout title: "Failed in {Stage}". Body: "{Code label}. {message}" and the raw code in mono `({code})` (parity row 11 keeps stage + message + code).

### 5.3 Cause summary behaviour

- Heading `h3` "Why lanes stopped" + count badge "{n} of {m} lenses".
- One row per (cause class, resetAt) group: badge, lane list (mono, comma-separated, `break-words`), detail line, `ptah-countdown` for usage-limit rows with a future reset.
- Order: usage-limit, auth, timeout, deadline, no-room, output-missing, output-invalid, source-mutated, lane-failed, other, then notes (ran without limit check, model substituted).
- Alert tone: `error` when the run failed, otherwise `warning`. Non-lens stages (triage, verification) contribute their cause class and reset only (text stays masked by the backend, risk row in task-description).
- Hidden when there is nothing to say (no stop, no error, no note).

### 5.4 GitHub status sync (G1) states

| State | Condition | Presentation |
| --- | --- | --- |
| absent | no row (dry run / old run) | nothing |
| written | `pending=false`, no error | meta row item "GitHub status": `ptah-status status="completed" appearance="inline" label="Written"` + description, `syncedState` |
| waiting | `pending=true`, no error | `ptah-alert tone="info" compact` "GitHub status is waiting to be written." + retry time |
| retrying | `pending=true`, error | `ptah-alert tone="warning"` title "GitHub status not updated" + kind label + "Retry at 18:05" |
| failed | `pending=false`, error | `ptah-alert tone="error"` title "GitHub status could not be written" + kind label |
Kind labels (from sanitized summary or an architect-chosen persisted kind): "Bot authentication refused", "GitHub rate limit reached", "Timed out talking to GitHub", else "Status sync failed". PR checks note: "PR checks on GitHub may be out of date."

## 6. Interaction and state map

| State | Header | Failure / cause | Tiles | Charts | Cards |
| --- | --- | --- | --- | --- | --- |
| Empty (no run) | n/a: `ptah-state-panel state="empty"` body "Select a run to see its stats, lanes and failure causes." | | | | |
| Loading (`loadState=loading`) | real header (run known) | none | 4x `ptah-stat [loading]="true"` | two `ptah-skeleton` blocks | skeleton rows; wrapper `role="status"` "Loading run details..." |
| Error (`loadState=error`) | real header | `ptah-alert tone="error" live="assertive"` "Run details are unavailable." + `Retry` ghost button emits `retry` | none | none | none |
| Queued | status `queued` | none (no failure callout) | Duration "Not started" (placeholder, SR "not started"), tokens/cost "—" (SR unknown), coverage "—" | hidden | stage cards `queued`; no lens cards until records |
| Running | status `running` | none | Duration `ptah-timer` live; tokens/cost "—" hint "Counted as lanes finish"; coverage "{done} finished" + indeterminate ring | outcomes incl. "In progress"; duration meters: finished lenses bars, running lenses indeterminate "running" | running cards show `ptah-status running`, duration "running" (never "0s") |
| Succeeded | completed | none | all known | all | all |
| Partial | needs-review | warning cause summary + note "Coverage limited. Unchecked paths are not claimed clean." | known; tokens/cost may carry "≥" | all | causes on failed/interrupted lenses |
| Failed | failed | error callout first, then cause summary, then status sync | known or "—" | outcomes (mostly failed) | causes on every failed card |
| Legacy (no usage, no pools, no stop, no ranModels) | as stored | cause summary falls back to `error` text as "Other" (only when `error` exists) | tokens/cost "—" unknown | outcomes from `status`; duration meters from `durationMs` | family-only line; no lane line; no usage line |

Interactions: Escape closes (parity 2). Cards are static (not buttons); the only controls are header buttons, back button, disclosure, retry. Hover/focus: tile `detail` tooltip via `ptah-stat [detail]` for partial usage ("some stages did not report all usage"), keyboard reachable `tabindex=0` (component behaviour). Reduced motion: ring/meters indeterminate respect `prefers-reduced-motion` (component behaviour `[project-rule]`; no extra animation introduced).

## 7. Tiles, charts and unknown handling

| Tile | Value | Unknown / in progress | Accessible text |
| --- | --- | --- | --- |
| Duration | `ptah-timer` compact ("9m 12s"); source `completedAt - startedAt` | no `startedAt` -> "Not started"; running -> live elapsed; no `completedAt` on finished -> "—" | "Duration 9 minutes 12 seconds" / "Duration unknown" |
| Tokens | `tokensDisplay` text split into value "412,380" + unit "tokens", accuracy `lower-bound` when `tokensPartial` | "—" | `UsageFigure.srText` (parity 19-22) |
| Cost | `costDisplay` ("$1.8420", "≥ $1.84"), accuracy from `costPartial` | "—" | `UsageFigure.srText` |
| Lens coverage | "5 of 7" unit "lenses completed" + ring | no lens record or >= 16 stages: "Lens count unavailable" (parity 17); running: "{n} finished" | "5 of 7 lenses completed" |

Chart text alternatives: donut has legend `<ul>` ("Succeeded 3 · Partial or interrupted 1 · Failed 2 · In progress 0 is omitted") and `aria-label` "Lens outcomes: 3 succeeded, 1 partial, 2 failed"; duration meters each expose `label` + `valueText` ("security 94 seconds", "performance unknown"); a visually hidden `<p>` at the card level states the slowest lens. The meter group is `role="group" aria-label="Lens duration in seconds"`.

## 8. Accessibility and contrast

### 8.1 Rules
- Heading outline: `h2` pane title (existing), `h3` for blocks (cause summary, stats, charts, Stages, Lenses, Findings), `h4` inside cards if needed.
- Every chart: visible legend and text alternative with the same numbers (above). Unknown reads "unknown" (`UsageFigure.srText` / `accessibleValue`).
- Cause never by colour alone: label word + unique icon + (for status) unique glyph shape from `ptah-status`.
- Failure callout `live="assertive"` only on first render of a failed run; other callouts `live="off"` (no announcement storms). Loading wrapper `role="status"`.
- Targets: buttons 28 px high (`ptahButton` default) `[project-rule]`; countdown/tiles are not interactive except the tooltip.
- Keyboard: tab order header actions -> callouts (static) -> disclosure -> findings. Focus ring from tokens `[project-rule]`. Focus management unchanged (parity 46, 47).

### 8.2 Criterion
WCAG 2.2 AA (1.4.3 text 4.5:1, large text 3:1; 1.4.11 non-text marks 3:1). The project states `base-content-muted` is held at 4.5:1 on all themes (`tailwind.config.js`), so AA is the project bar. Measurement: sRGB relative luminance, OKLCH tokens converted to sRGB, `surface-1` = 88% `base-200` over `base-100`, `surface-2` = `base-200`, `surface-3` = 86% `base-300` over `base-200` (from `styles.css` `--surface-*`), callout fill = 16% tone over `surface-1` (the glass alert rule `styles.css` `.alert:is(...)`). Glass scenes are translucent, so a flat surface is the stated approximation; the visual review must spot-check one scene (see section 12).

### 8.3 Measured pairs (ratio : 1)

| Pair | ptah-glass (dark, default) | ptah-glass-light | anubis (dark) | anubis-light | Result |
| --- | --- | --- | --- | --- | --- |
| `base-content` on surface-1 | 14.26 | 14.21 | 14.01 | 14.41 | pass |
| `base-content-muted` on surface-1 / surface-2 | 11.87 / 11.70 | 7.93 / 7.85 | 5.71 / 5.66 | 5.46 / 5.39 | pass |
| `state-run` text on surface-1 / 2 | 8.34 / 8.22 | 6.68 / 6.60 | 4.75 / 4.71 | 5.49 / 5.42 | pass |
| `state-need` on surface-1 / 2 | 8.87 / 8.74 | 5.25 / 5.20 | 6.23 / 6.18 | 5.28 / 5.21 | pass |
| `state-err` on surface-1 / 2 | 7.65 / 7.54 | 6.37 / 6.30 | 4.64 / 4.60 | 5.55 / 5.47 | pass |
| `state-done` on surface-1 / 2 | 9.63 / 9.49 | 6.13 / 6.06 | 5.30 / 5.25 | 5.17 / 5.10 | pass |
| `state-idle` on surface-1 / 2 | 11.87 / 11.70 | 5.62 / 5.56 | 6.88 / 6.82 | 4.79 / 4.73 | pass |
| state inks on surface-3 | 6.67-10.34 | 5.01-5.95 (need 4.68) | run 4.17, err 4.07 | idle 4.39 | anubis fails -> rule: no ink text on surface-3; cards/tiles are surface-2 |
| callout text `base-content` on 16% err / warn / info / ok fill | 11.25 / 10.42 / 10.73 / 10.34 | 11.44 / 12.84 / 11.45 / 11.53 | 12.47 / 11.12 / 11.50 / 11.39 | 11.47 / 12.61 / 12.42 / 12.57 | pass |
| callout text `base-content-muted` on 16% err fill | 9.36 | 6.39 | 5.09 | 4.35 | anubis-light fails -> rule: callout text uses `base-content` |
| ink icon on its 16% fill (err / warn / info / ok) | 6.03 / 6.48 / 6.28 / 6.98 | 5.13 / 4.75 / 5.38 / 4.97 | not needed | not needed | pass (>= 3 required for icons) |
| Chart segment marks (state inks) vs surface-1 | min 8.34 | min 5.25 | min 4.64 | min 4.79 | pass 1.4.11 (>= 3) |
| Tone hues as marks (`--wa` in light) vs surface-1 | | warn 1.85 | | | fail -> rule: chart marks use state inks, never raw tone hues |
| Solid daisyUI `alert-error` (content on error) | | | 3.87 | 4.12 | fail -> rule: do not use a solid error fill; use `ptah-alert` as styled by the glass rule (tinted) |

Counting: all `ptah-glass*` pairs pass as shown. Anubis pairs are recorded because the repo ships them; the two failures are avoided by the rules above, not ignored.

## 9. Copy (all strings)

Header: "All runs" (back, aria "Close run details"), "PR #{n} {title|review}", "{owner}/{name} . {sha10} . Poll|Manual", tooltip "Attempt {id}", status labels `reviewStatusLabel` (Completed / Partial coverage / Failed / Running / Queued / Superseded / Skipped / Interrupted). Buttons: "Rerun dry run" (title "A dry run creates a local preview. CodeRabbit stays enabled."), "Rerun live" (title "A live rerun can publish comments. CodeRabbit stays enabled."), error "Rerun could not be started." Confirm dialog unchanged.
Failure: title "Failed in {Stage}"; body per 5.2; retry notices "Automatic retries stopped", "Retry after {HH:MM}" (24 h local) + countdown "in 1h 12m".
Cause summary: heading "Why lanes stopped"; count "{n} of {m} lenses"; each class per 5.1; "Reset time unknown"; "Resets {HH:MM} (in {x})"; "Limit reset at {HH:MM}"; notes per 5.1.
Status sync: per 5.4; "PR checks on GitHub may be out of date."
Meta row terms: "Queued", "Started", "Completed", "Deadline", "GitHub status". Unknown value: "—" (SR "unknown").
Tiles: labels "Duration", "Tokens", "Cost", "Lens coverage"; hints "Counted as lanes finish" (running), "Some stages did not report all usage" (partial), "Not started" (queued); coverage "{n} of {m} lenses completed", "Lens count unavailable", "{n} finished".
Charts: titles "Lens outcomes", "Lens duration"; legend "Succeeded", "Partial or interrupted", "Failed", "In progress"; duration unknown "unknown", running "running".
Partial note: "Coverage limited. Unchecked paths are not claimed clean." Coverage disclosure: "Coverage notes ({n})".
Sections: "Stages", "Lenses", "Findings"; empty "Stage history unavailable.", "Lens records unavailable."; stage labels as today (`stageLabel`), "Earlier lens try ({scope})"; "lane default"; "Family: {x}"; "Family: {x} . Verifier family: {y|Unavailable}"; "{n} runs"; badge "Weaker evidence . same-family verification".
Placeholders unchanged: "Walkthrough preview unavailable.", "Artifact list unavailable."
Loading "Loading run details..."; error "Run details are unavailable." + "Retry"; empty "Select a run to see its stats, lanes and failure causes."

## 10. Parity mapping (52 inventory rows; the inventory header says 48, the table has 52)

| # | Capability | New location |
| --- | --- | --- |
| 1 | labelled region | `review-run-detail` root `aside role=region` (unchanged) |
| 2 | Escape closes | root `keydown` (unchanged) |
| 3 | All runs back button | `review-run-header` |
| 4 | Title with sr-only PR, tabindex -1 | `review-run-header` |
| 5 | Subline + attempt tooltip | `review-run-header` |
| 6 | Status badge | `review-run-header`, `ptah-status` |
| 7, 8, 10 | Rerun buttons and error | `review-run-header` action bar |
| 9 | Live confirm dialog | `review-run-detail` (unchanged) |
| 11 | Failure alert | failure callout (block 3) |
| 12, 13 | Retry notices | block 4, inside failure group |
| 14, 15 | Loading / load error | section 6 states |
| 16-18 | Coverage heading, count, meter | Lens coverage tile (ring replaces meter; `ptah-meter` stays for per-lens duration) |
| 19-22 | Usage text, partial marker, formats, unknown | Tokens and Cost tiles; `review-usage-format.ts` unchanged |
| 23 | Partial note | block 10, visible always on partial |
| 24 | Coverage notes | block 10 disclosure |
| 25 | Stages + "unavailable" | Stages section |
| 26 | Stage grid columns | redefined: 3.2.1 |
| 27, 28 | Stage card label mapping | `review-stage-card` |
| 29 | Status label + seconds | `review-stage-card` (seconds kept) |
| 30 | Usage line + "N runs" | `review-stage-card` / `review-lane-card` |
| 31-33 | Lane line, family-only, nothing for lane-less | cards (unchanged helpers `review-stage-lane.ts`) |
| 34 | Fallback notes | cards, left border `border-state-need` kept |
| 35 | Stage error | card cause chip; raw text only for lane-failed / output-invalid / other |
| 36 | Lenses + "unavailable" | Lenses section |
| 37 | Lens grid columns | redefined: 3.2.1 |
| 38-40 | Lens card content, family line, fallback and error | `review-lane-card` |
| 41 | Weaker evidence badge | Lenses section header, only from findings |
| 42, 43 | Findings states, partial coverage input | unchanged |
| 44, 45 | Placeholders | unchanged |
| 46, 47 | Focus handling | unchanged |
| 48 | Third-pane hosting | page inputs per 3.2 |
| 49 | Page cap and padding | 1920 cap; padding 16 / 24 |
| 50 | Single-pane below 768 | unchanged (`detailOpen`) |
| 51 | Input / output wiring | unchanged |
| 52 | Empty state | `ptah-state-panel state="empty"`, new body copy |

Proposed removals: none.

## 11. Decisions

| # | Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| DS1 | Repositories pane shows only from 1800 px; below that a `ptahSelect` in the list header carries the filter | keep leading from 1200 / from 1400 / never | detail inner width at 1280: 856 vs 620; at 1600 detail 1216 vs 940. Answers the open question (earlier than 1400) | yes |
| DS2 | Cap raised 1600 -> 1920 | keep / raise / remove | at 1920 detail is 1312 vs 940; removing the cap leaves unbounded line lengths on ultrawide | yes |
| DS3 | Intrinsic `auto-fit minmax` grids, not viewport breakpoints inside the pane | container queries (plugin absent) / viewport tiers / intrinsic grids | `inbox-layout.component.ts` comment; `ptahCardGrid` precedent | yes |
| DS4 | Per-lens duration = stacked `ptah-meter` sharing a max | new bar chart / sparkline / meters | no bar chart in `charts/index.ts`; sparkline is a trend not a comparison | yes |
| DS5 | Coverage = ring in a stat tile; outcomes = donut with legend | meter kept / ring only / donut only | ring answers "how complete", donut answers "what outcome"; meter reused for duration | yes |
| DS6 | D5 (live lane `limitState`) is NOT shown | show per cause row / show in header / omit | current-state data next to historic data invites misreading; needs another RPC read in the pane; omitted until requested | yes (follow-up: chip "now at limit" in the usage-limit row) |
| DS7 | Stage card duration stays seconds ("42s"); run Duration tile uses compact ("9m 12s") | compact everywhere / seconds everywhere | parity row 29 says seconds; tile needs minutes | yes |
| DS8 | Cause summary groups by (class, resetAt) | one row per lane / grouped | five lanes on one limit would repeat the same sentence five times | yes |
| DS9 | Charts use state-ink variables, not tone hues, for marks | tone hues | light-theme warn hue 1.85:1 on surface-1 | yes |
| DS10 | `ptah-status` replaces the hand-made dot badge for run and stage state | keep dot | shape glyph per ink, component exists, parity row 6 allows it | yes |
| DS11 | Coverage notes collapse into a disclosure when > 4 | always open | long mono lists pushed stages down; parity 24 allows "may collapse" | yes |
| DS12 | GitHub status written = quiet meta item; only waiting / retrying / failed = callout | always a callout | status is information, not an action (skill rule) | yes |

## 12. Open questions and clarifications

`## Clarifications Needed`: none blocking. For the architect (not the user):
1. Field shapes: `StageRecord.stop {cause, resetAt}`, `StageRecord.ranModels`, `ReviewRun.statusSync {state, syncedState, pending, retryAt, error, kind?}`; this design assumes `cause` uses the enum in 5.1 and that `kind` (auth | rate-limit | timeout | other) is persisted or derived backend-side (D7).
2. `stop` must be derived for stored legacy rows too, so older runs get labels; the renderer falls back to "Other" + sanitized `error` only when `stop` is absent.
3. Status sync on dry runs: design shows nothing when the row is absent (matches 4.4).
4. Shared-lib follow-up (not part of this task): container-query tiers in `ptah-inbox-layout` would remove `review-pane-tier.ts` (flagged "avoidable later").
5. Visual review must check one glass scene (pyramid) for callout and card legibility because glass fills are translucent.

## 13. Implementation handoff (libs/frontend/review-runs-ui, keep every file small)

| File | Responsibility | Approx. size |
| --- | --- | --- |
| `components/review-run-detail.component.ts` | thin shell: region, Escape, focus, confirm dialog, state switch (loading/error/ready), composes children | < 120 lines |
| `components/detail/review-run-header.component.ts` | back, title, subline, `ptah-status`, rerun actions and error | < 90 |
| `components/detail/review-failure-callout.component.ts` | run failure + retry notices + code/stage label maps (`review-failure-labels.ts`) | < 90 |
| `components/detail/review-cause-summary.component.ts` | grouped rows, countdown, notes | < 120 |
| `components/detail/review-cause-presentation.ts` | enum -> label, icon, tone, detail copy (table 5.1), pure | < 80 |
| `components/detail/review-status-sync.component.ts` | states of 5.4 | < 80 |
| `components/detail/review-run-summary.component.ts` | meta row, 4 tiles, charts, partial note, coverage disclosure | < 140 (split `review-run-charts.component.ts` if > 120) |
| `components/detail/review-run-metrics.ts` | pure: duration, outcome counts, lens count, donut segments, meter rows | < 80, unit-tested |
| `components/detail/review-stage-card.component.ts` | one stage card | < 90 |
| `components/detail/review-lane-card.component.ts` | one lens card | < 90 |
| `components/review-pane-tier.ts` | viewport signals: `hasLeading`, `listWidth` | < 40 |
| `review-runs-page.component.ts` | bind tier signals, cap 1920, repo `ptahSelect` in list header when leading hidden | small diff |

Tests: pure functions (`review-run-metrics`, `review-cause-presentation`) get unit specs; existing RD-spec cases keep their `data-testid`s (`review-detail-state`, `review-detail-coverage`, `review-detail-lens-count(-unavailable)`, `review-detail-usage`, `review-detail-coverage-notes`, `review-detail-stages`, `review-detail-lenses`, `review-stage-usage`, `review-stage-lane`, `review-stage-family`, `review-stage-fallback`, `review-detail-rerun`). New testids: `review-cause-summary`, `review-cause-row-{cause}`, `review-status-sync`, `review-tile-{duration|tokens|cost|coverage}`, `review-chart-outcomes`, `review-chart-duration`.
Template check after implementation: `npm run verify -- -t typecheck-templates -p ptah-extension-webview`.
