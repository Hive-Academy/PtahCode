# Design spec: plan limits component (Analytics card + chat-sidebar dense variant)

Task: TASK_2026_2402_3d80. Host: Electron renderer only. Design system: existing Ptah tokens
(`libs/frontend/ui/src/lib/tokens/ptah-tokens.css`), DaisyUI theme `anubis` (+ light theme), `ptahBadge`,
`ptah-meter`, `ptah-sparkline`, `ptah-provider-mark`, `ptahTooltip`, `ptah-state-panel`. No new chart library,
no new token, no new colour.

Status of the prototype: not produced. This task asked for a specification only. The ui-ux-designer rules require
an interactive prototype and Gate 1.7 before implementation starts; the coordinator must either run that gate on
the wireframes below or explicitly waive it.

## 0. What is wrong today (evidence)

| Symptom | Source |
|---|---|
| Windows hidden: `MAX_MINI_ROWS = 2`, "+N more in Details" | `plan-limits/provider-limit-card.view-model.ts:39`, `.component.ts` |
| One decorative ring for the "primary" window, bars secondary | `provider-limit-card.view-model.ts:433-451` |
| Rows not grouped by pool; two Antigravity pools collapse | same, plus `lane-state.ts:391-400`, `lane-tiles.ts:296` |
| Window maps keyed by `window.key` only (pool collision) | `plan-tile-view.model.ts:34-45`, `plan-window.model.ts:187` |
| Absolute reset time only inside the Details popover | card VM `details` |
| Dates: "today 15:10 CEST" / "Thu 8 Oct 09:00 CEST" (long, zone noise) | `formatLocalAbsolute` |
| Two parallel renderers (dashboard card, chat-ui lane tile) with different logic | both dirs |
| No pace, no history, no usage-only state | n/a |

## 1. Information hierarchy

Per provider card, top to bottom, strongest first:

1. Identity: provider mark + name, account/plan line (muted), "Selected" badge.
2. Worst state of the card (one badge: At limit / Near limit / Stale / OK is implicit, no badge).
3. Pools (only when the provider has them) then windows. A window row answers, in order:
   how full (bar + %), when does it free up (relative first, absolute second), how fast am I burning (pace).
4. Per-window exceptions only (source differs from card source, window stale).
5. Footer: card-level source badge, "updated 3m ago", Details button (ghost, secondary), optional action.

Rule: a fact that is true for the whole card (source, observation time) appears once in the footer, not on each
row. A row shows it only when it deviates.

## 2. Data model for the shared view model

New pure module `libs/shared/src/lib/utils/plan-limits/limits-view.ts` (no Angular, no clock reads; `now` and
`time` are parameters, like `plan-limit-format.ts`). Exported from the `utils/plan-limits` barrel.

```ts
export type LimitsDensity = 'comfortable' | 'dense';
export type LimitTone = 'ok' | 'warn' | 'err' | 'neutral';

export interface LimitBadgeVm {
  readonly id: 'at-limit'|'near-limit'|'stale'|'reset-passed'|'usage-unknown'|'selected'|'in-use'
              |'official'|'unofficial'|'estimated'|'live'|'from-error'|'usage-only';
  readonly text: string;            // visible text, from section 6
  readonly tone: 'neutral'|'accent'|'info'|'ok'|'warn'|'err';   // PtahBadgeTone
  readonly icon: 'octagon-alert'|'triangle-alert'|'clock'|'shield-check'|'shield-question'|'sigma'|'radio'|'info'|null;
  readonly title: string;           // tooltip + accessible description (full sentence)
}

export interface PaceVm {
  readonly elapsedPercent: number;          // 0..100, window progress
  readonly deltaPoints: number;             // used% - elapsed%, signed, rounded
  readonly state: 'under' | 'on' | 'ahead';
  readonly text: string;                    // "On pace" | "12 pts under pace" | "18 pts ahead of pace"
  readonly projectedLimitText: string|null; // "limit in ~1h 40m" only when it lands before the reset
  readonly estimated: boolean;              // inputs include an estimated/unknown start
}

export interface LimitRowVm {
  readonly id: string;                      // `${modelScope ?? ''}|${window.key}` (never key alone)
  readonly label: string;                   // "5 hours", "Weekly", "Monthly", "Weekly · Opus"
  readonly percent: number | null;          // clamped 0..100 for the bar; null = no bar
  readonly valueText: string;               // "62%" | "1,200 / 5,000 req" | "No reading"
  readonly remainingText: string | null;    // "38% left" | "3,800 req left"
  readonly tone: LimitTone;
  readonly stripes: boolean;                // estimated value -> striped bar
  readonly resetRelative: string | null;    // "Resets in 2h 14m"
  readonly resetAbsolute: string | null;    // "Today 17:40"
  readonly resetTitle: string | null;       // full local + ISO, section 4.4
  readonly updatedText: string | null;      // only when this row deviates from the card (> 5 min older)
  readonly updatedTitle: string | null;
  readonly badges: readonly LimitBadgeVm[]; // state badges + deviating source badge
  readonly pace: PaceVm | null;
  readonly history: readonly number[] | null; // used% samples inside the current window, >= 3 or null
  readonly ariaLabel: string;               // full sentence, section 8
  readonly ariaValueText: string;
}

export interface LimitPoolVm {
  readonly key: string;                     // pool key ('antigravity/gemini') or 'default'
  readonly heading: string | null;          // "Gemini Models"; null for unpooled providers
  readonly active: boolean;                 // the pool of the lane/selected model
  readonly badges: readonly LimitBadgeVm[]; // 'in-use', worst-state rolled up
  readonly rows: readonly LimitRowVm[];
  readonly missing: boolean;                // pool known for the provider but no window reported
}

export function buildLimitPools(input: {
  providerId: string;
  windows: readonly PlanLimitWindow[];
  status?: ProviderAccountUsageStatus;
  now: number;
  time: LocalTimeOptions;
  activePoolKey?: string | null;            // modelPoolKeyForModel(laneModel)
  history?: ReadonlyMap<string, readonly number[]>;   // by LimitRowVm.id, optional
  density: LimitsDensity;
}): readonly LimitPoolVm[];
```

Also export `formatResetAbsolute`, `formatUpdatedAgo`, `computePace` (all pure, unit tested). Move
`dashboard/.../plan-limits/format-elapsed.ts` into shared (`formatElapsed`) and delete the dashboard copy.

Pool rules (fixes the Antigravity bug at the data layer):

- Row identity is `${modelScope ?? ''}|${key}` everywhere (rows, history map, track-by, tests).
- Pool of a window = `normalizeModelPoolWindow` / `modelPoolKeyForGroup(window.group)`; no pool -> key `default`,
  `heading: null`.
- A provider with entries in `MODEL_POOLS` (today: Antigravity) ALWAYS returns one `LimitPoolVm` per
  `modelPoolKeys(providerId)`, even with no window. A pool without windows has `missing: true` and two
  placeholder rows (`5 hours`, `Weekly`) with `percent: null`, `valueText: 'No reading'`, tone `neutral`.
  Never collapse to the worst pool and never cap rows.
- Pool order: add `order: number` to `ModelPool` in `model-pools.ts` (Gemini = 0, Claude and GPT = 1);
  the `active` pool is NOT moved, so the layout stays stable; it is highlighted instead (section 5.2).
- Heading text: the window's `group` when present, else `ModelPool.label`
  ("Gemini Models", "Claude and GPT models").
- Row order inside a pool: `five_hour`, `weekly`, `weekly_model`, `monthly`, `other`, `overage`; ties by label.

## 3. Colour thresholds (existing tokens, one source of truth)

Tone = engine state, never a second set of numbers in the UI. Use `classifyWindow` + `NEAR_LIMIT_PERCENT` (90) +
`FRESHNESS_MS` (900 000 ms = 15 min) from `evidence-precedence.ts`.

| Window state (`PlanWindowState`) | Bar tone (`ptah-meter` tone) | Bar token | State badge | Value text colour |
|---|---|---|---|---|
| `ok` (used < 90) | `ok` | `success` | none | `base-content` |
| `near-limit` (90 <= used < 100) | `warn` | `warning` | Near limit | `base-content` |
| `limit-reached` (active exhaustion or 100) | `err` | `error` | At limit | `base-content` |
| `aged` | tone of the underlying % but `opacity-60` | as above | Stale | `base-content-muted` |
| `estimate-only` | tone of % + `stripes` | as above | Estimated (source) | `base-content` |
| `reset-usage-unknown`, `usage-unknown`, `not-confirmed` | `neutral`, no fill (track only) | `--ptah-meter-track` | Reset passed / Usage unknown / (none) | `base-content-muted` |

Pace marker (see 4.6) is a 2 px tick on the bar at `elapsedPercent` using the existing `ptah-meter` `[marker]`
input, no new colour. Pace text colour: `ahead` -> `warning` text ONLY when also `near-limit`; otherwise
`base-content-muted`. (Reason: error red measures 3.84:1 on base-100, below the 4.5:1 text threshold, so red and
green are never used as text colour; they only fill bars and badges that carry an icon and a word.)

Contrast measured (dark theme `anubis`, base-100 `#131317`, WCAG 2.2; sRGB relative luminance):

| Pair | Ratio | Criterion | Result |
|---|---|---|---|
| success `#16a34a` bar on base-100 | 5.62:1 | 1.4.11 non-text >= 3:1 | pass |
| warning `#f97316` bar on base-100 | 6.61:1 | 1.4.11 | pass |
| error `#dc2626` bar on base-100 | 3.84:1 | 1.4.11 | pass (not allowed as text) |
| base-content `#e8e6e1` on base-100 | 14.86:1 | 1.4.3 >= 4.5:1 | pass |
| base-content-muted on base-100 | 6.06:1 (tuned token, `base-content-muted.spec.ts`) | 1.4.3 | pass |
| `#e8e6e1` text on success fill | 2.64:1 | 1.4.3 | FAIL: never put light text on a raw success fill; badges use `ptahBadge` tones only |
| `#e8e6e1` text on error fill | 3.87:1 | 1.4.3 | FAIL for small text: same rule, badge text comes from `ptahBadge` tone CSS |

Light theme (DaisyUI cupcake values in `tailwind.config.js:291-301`) pairs are NOT measured in this spec. The
implementer must add the card's pairs to the existing contrast spec pattern
(`series-tokens.contrast.spec.ts` / `badge.a11y.spec.ts`) for both themes and fail the build on < 3:1 (bars) or
< 4.5:1 (text). Anything that fails is fixed by choosing another existing token, not by a new colour.

Provider accent (`provider-accent.ts`) is decorative only: 3 px left border + mark tint on the card. Identity is
always the name in text.

## 4. Formats

All local time, 24-hour, `h23`, English weekday/month names (as `wallClockParts` already does). The zone
abbreviation is NOT in visible text; it is in the tooltip. `now` and `timeZone` are injected.

### 4.1 Absolute reset / instant (`formatResetAbsolute(instant, now, time)`)

Compare calendar days in the target zone (not 24 h deltas):

| Case | Format | Example |
|---|---|---|
| same day as now | `Today HH:mm` | `Today 17:40` |
| next calendar day | `Tomorrow HH:mm` | `Tomorrow 09:00` |
| previous day | `Yesterday HH:mm` | `Yesterday 23:10` |
| within the next 2..6 days | `Ddd HH:mm` | `Fri 09:00` |
| later (or earlier than yesterday), same year | `Mon D, HH:mm` | `Dec 12, 09:00` |
| other year | `Mon D, YYYY, HH:mm` | `Jan 3, 2027, 09:00` |
| invalid / missing | `null` (row omits the part, never prints "unknown") | |

### 4.2 Relative

Reuse `formatRelative` (minute precision, `3h 10m`, `1d 21h`). Row text:

- future: `Resets in 2h 14m`; under a minute: `Resets in <1m`; >= 1 day: `Resets in 1d 21h`.
- past (`resetsAt <= now`): `Reset passed` + badge `Reset passed` (the value shown is the last observation).
- unknown reset: no reset line; row shows `Reset time unknown` in muted text only when the window is not `usage-unknown`.
- Row line = `{relative} · {absolute}` joined with a middle dot, e.g. `Resets in 2h 14m · Today 17:40`.

### 4.3 Observation age (`formatUpdatedAgo`)

`formatElapsed` rules, extended: `< 1 min` -> `Updated just now`; `3m` -> `Updated 3m ago`; `1h 5m` -> `Updated 1h ago`
(hours only above 60 min); `>= 24 h` -> `Updated 2d ago`; missing -> hidden. Card footer shows the newest
`observedAt` of its windows. A row shows its own `updatedText` only when it is more than 5 min older than the card
value (it then also carries the `Stale` badge if > `FRESHNESS_MS`).

### 4.4 Tooltip / aria detail (`resetTitle`, `updatedTitle`)

`Fri, Dec 5, 2026, 17:40 CEST (2026-12-05T16:40:00Z)`. Weekday and month names English, zone abbreviation via
`LocalTimeOptions.zoneNameLocale`, ISO in UTC. Tooltip trigger is the reset line itself (focusable, `tabindex=0`).

### 4.5 Numbers

`percent` shown as integer (`Math.round`), `62%`; `<1%` for 0 < x < 0.5 on estimated/real values, `0%` only for a
real 0. Amount windows (`used.kind === 'amount'`): `1,200 / 5,000 req` using `Intl.NumberFormat('en-US')`, unit
appended as given (`req`, `tokens`, `$` prefix when unit is currency, `$12.40 / $50`). Bar percent = amount/limit,
guarded for limit <= 0 (no bar, `valueText` only). Always `tabular-nums` and right-aligned.

### 4.6 Pace (`computePace`)

Inputs: `used%`, `now`, `resetsAt`, `durationMins`, `lastResetAt`.

- start = `lastResetAt` ?? (`resetsAt` - `durationMins` x 60 000); if neither derivable -> `pace = null`
  (no marker, no text; tooltip on the row says "Pace needs the window start").
- `elapsed% = clamp((now - start) / (resetsAt - start) x 100, 0, 100)`. If `resetsAt <= now` -> `pace = null`.
- `delta = round(used% - elapsed%)`. State: `|delta| <= 10` -> `on` ("On pace"); `delta > 10` -> `ahead`
  ("{delta} pts ahead of pace"); `delta < -10` -> `under` ("{|delta|} pts under pace").
- `projectedLimitText`: only if `elapsed% >= 10` and `used% > 0`; rate = `used% / elapsedMs`;
  `msToFull = (100 - used%) / rate`; show `limit in ~{formatRelative-span}` iff `now + msToFull < resetsAt`.
  Otherwise null. Never shown when `limit-reached`.
- `estimated: true` when the used value source is `estimated` or the start came from `durationMins` alone; text
  prefix `~`.
- Display: marker tick on the bar (all densities) + one text line (comfortable) or tooltip (dense). Marker text
  alternative is the pace text (aria).

### 4.7 Sparkline and history fallback

Contract today: `PlanLimitWindow` carries one reading, and no per-window history exists in the snapshot (nothing
in shared or the backends exposes samples), so the spec defines an optional input:

- `history: readonly number[] | null` per row (used% samples inside the current window, oldest first, max 24).
- Render `ptah-sparkline` (`size="xs"`, `area`, tone = row tone mapped to chart tone, label
  `"{label} usage trend, latest {n}%"`) in a fixed 4.5 rem slot at the right of the pace line, ONLY when
  `history.length >= 3`.
- Fallback when null or < 3 points: render nothing, no placeholder, no reserved width (pace line is already
  right-aligned badges only). Pace marker + text still tell the story, so no row ever shows an empty chart.
- v1 source (optional, in scope only if cheap): `PlanLimitsStore` appends each pushed snapshot's used% per row id
  in memory, cleared when `lastResetAt`/`resetsAt` changes, capped at 24. If the implementer skips it, the
  component ships with `history` always null; the VM and component tests cover provided history either way.
- Persisting history in the ledger is a backend change and out of scope; record as follow-up.

## 5. Layout and wireframes

### 5.1 Row anatomy (shared by every variant)

CSS grid, three columns, identical for every row so bars align across rows and cards:

```
comfortable:  grid-template-columns: 6rem minmax(0,1fr) 3.5rem;  column-gap: var(--ptah-gap-inline);
dense:        grid-template-columns: 4.75rem minmax(0,1fr) 2.75rem;  column-gap: var(--ptah-gap-label);
```

```
line 1  [label (truncate, title)] [ptah-meter bar, size sm, marker = pace tick] [62%  tabular, right]
line 2  .   [Resets in 2h 14m · Today 17:40 (truncate)]            [badges, right, nowrap, shrink-0]
line 3  .   [38% left · 18 pts ahead of pace · limit in ~1h 40m]   [sparkline 4.5rem, if history]
```

- Lines 2 and 3 start in column 2 so text sits under the bar, not under the label. Badges are right-aligned.
- Label column never wraps (`truncate`); full label in `title` and `ariaLabel`.
- Reset line priority when width is short: badges > relative > absolute. Use a container query on the card
  (`container-type: inline-size`): below 22 rem the ` · Today 17:40` part is hidden (tooltip keeps it); below
  16 rem line 3 moves into the tooltip.
- Row vertical rhythm: 4 px between lines, 12 px between rows (`--ptah-space-1` / `--ptah-space-3`). Row has a
  fixed minimum height per line so a late-arriving badge or pace line does not push siblings: lines 2 and 3
  reserve `min-height: 1rem` each when the card is in `comfortable` density (rows without data render
  `&nbsp;`-equivalent empty block, `aria-hidden`).
- Dense merges lines 2 and 3: `38% left · resets in 2h 14m` left, badges right; pace is the marker + tooltip +
  a 1-glyph indicator (`▲` ahead, `▼` under, none on pace) after the percent. No sparkline in dense.
- Typography: label `text-xs` `base-content-muted` (selected pool: `base-content`); value `text-xs font-semibold`
  `tabular-nums`; meta `text-[11px] leading-4` muted. All numerals `font-variant-numeric: tabular-nums`.

### 5.2 Analytics card: single-pool provider (Claude, Codex, Kimi, OpenCode Go, Ollama Cloud)

Card: `ptahSurface`, 3 px left border = `providerAccent`, padding `--ptah-surface-pad`, min width 20 rem.

```
+-----------------------------------------------------------------+
| [mark] Claude              Max 20x · a6b0     [Selected] [Near limit] |
| ---------------------------------------------------------------- |
| 5 hours   [########################----|---]  96%   |
|           Resets in 0h 48m · Today 17:40      [Near limit]       |
|           4% left · 22 pts ahead of pace · limit in ~35m  ~~~~   |
|                                                                  |
| Weekly    [#########-------|-------------]   41%                 |
|           Resets in 3d 4h · Fri 09:00                            |
|           59% left · On pace                                     |
|                                                                  |
| Weekly · Opus [####--|---------------]   18%                    |
|           Resets in 3d 4h · Fri 09:00                            |
|           82% left · 14 pts under pace                           |
| ---------------------------------------------------------------- |
| [Official]  Updated 3m ago                  [Details]            |
+-----------------------------------------------------------------+
```

`|` inside bars = pace marker. `~~~~` = optional sparkline slot (only with history). Header badges: `Selected`
(accent) then worst-state badge (Near limit / At limit / Stale; nothing when OK). Footer: source badge left,
"Updated ..." muted, Details ghost `xs` button right (popover keeps `ptah-description-list`: owner, plan, key
suffix, zone, per-window sources, ISO times, notes).

Amount window example (OpenCode Go monthly): row 1 `Monthly  [bar]  $12.40 / $50` — column 3 widens to
`auto` with `min-width: 3.5rem` only when `valueText` is an amount; keep right alignment and let the amount push
into the bar column (bar `minmax(0,1fr)`); label column unchanged.

### 5.3 Analytics card: Antigravity (two pools, always both)

Card spans one grid cell like others (taller); on >= 1100 px wide Analytics, a provider with pools may use
`grid-column: span 2` with the two pools side by side (`@container` >= 40 rem: `grid-template-columns: 1fr 1fr`,
gap `--ptah-gap-group`); below that they stack. Both pools always render.

```
+-----------------------------------------------------------------------------+
| [mark] Antigravity            Google AI Pro · c91f            [Selected]    |
| --------------------------------------------------------------------------- |
| GEMINI MODELS                 [In use]  | CLAUDE AND GPT MODELS  [At limit] |
| 5 hours [####-|--------]  32%           | 5 hours [##########|]  100%       |
|         Resets in 3h 02m · Today 20:10  |         Resets in 1h 20m · Today 18:28 |
|         68% left · On pace              |         At limit · resets Today 18:28   |
| Weekly  [##--|---------]  14%           | Weekly  [#####-|-----]   52%      |
|         Resets in 5d 2h · Wed 14:00     |         Resets in 5d 2h · Wed 14:00     |
|         86% left · 12 pts under pace    |         48% left · On pace              |
| --------------------------------------------------------------------------- |
| [Unofficial]  Updated just now                                   [Details]   |
+-----------------------------------------------------------------------------+
```

Stacked (narrow) form: pool heading row = `heading` (uppercase `text-[11px] tracking-wide` muted, `role=heading
level 4`) left, pool badges right; a 1 px `--surface-border` rule between pools. Active pool (the lane/selected
model's pool) gets `In use` badge, heading in `base-content`, and a 2 px left rule in the provider accent; the
other pool is never hidden or reordered. Pool with `missing: true`:

```
| CLAUDE AND GPT MODELS                               [No reading] |
| 5 hours [-------------------------]  --   (empty track, no fill) |
| Weekly  [-------------------------]  --                          |
```

Antigravity source note: `provider-unofficial` -> card source badge `Unofficial`; rows inherit and show no
source badge.

### 5.4 Analytics card: usage only (Grok, and any provider with `no-usage-source`)

No bars, no zero percentages. Header badge `Usage only` (neutral, info icon).

```
+-----------------------------------------------------------------+
| [mark] Grok                                       [Usage only]  |
| ---------------------------------------------------------------- |
| (i) Grok does not report plan limits. Showing this session's use. |
|                                                                  |
|  Cost          Tokens          Cache read                        |
|  $0.0123       14.2k           8.1k                              |
|  est. API rates  in 5.9k · out 8.3k                              |
| ---------------------------------------------------------------- |
| [Local]  Updated 3m ago                          [Details]       |
+-----------------------------------------------------------------+
```

- Three `ptah-stat`-style cells (`ptahStat` from `libs/frontend/ui/src/lib/charts/stat.component.ts`; label
  `text-[11px]` muted over value `text-sm font-semibold tabular-nums`). Cost cell caption states basis:
  `est. API rates` or `covered by subscription` (from the usage basis when available; if the basis is unknown,
  no caption). Cache cell hidden when value undefined. Cost undefined -> `Cost unavailable` muted (never `$0`).
- Input `usage?: { costUsd?: number; inputTokens?: number; outputTokens?: number; cachedTokens?: number;
  requests?: number; basis?: 'api-rates'|'subscription'|'unknown'; scope: 'session'|'range'; rangeLabel?: string }`.
  Ollama Cloud (`requests`) shows `Requests` instead of Cost/Tokens (existing `PlanLimitUsage.requests` contract).
- Source badge: `Local` when `usage.source = 'local-cli'`, `Provider API` otherwise (neutral).
- Same variant is used for: `no-usage-source`, `unsupported-auth/config`, `api-key-no-subscription-quota`
  (with the specific reason sentence instead of "does not report plan limits", reusing
  `plan-limit-reason-labels.ts`). If neither windows nor usage exist: empty state (section 7).

### 5.5 Chat sidebar dense variant (300-360 px)

Same `ptah-plan-limit-card` with `density="dense"`: no surface chrome (flat, 1 px bottom rule), no left accent
border (a 6 px provider-accent dot before the name), header on one line, footer collapses into the header.

```
+--------------------------------------------------+   <- 320 px
| [mark] Antigravity  #c91f      [Unofficial] [i]  |
| GEMINI MODELS                          [In use]  |
| 5 hours [###-|-------]  32%                      |
|         68% left · resets in 3h 02m              |
| Weekly  [#--|--------]  14% ▼                    |
|         86% left · resets in 5d 2h               |
| CLAUDE AND GPT MODELS                [At limit]  |
| 5 hours [##########|]  100%                      |
|         0% left · resets in 1h 20m   [At limit]  |
| Weekly  [####-|------]  52%                      |
|         48% left · resets in 5d 2h               |
| Updated just now                                 |
+--------------------------------------------------+
```

- Header: mark, name, `#acct` chip (existing `account-chip`), source badge right, `i` = tooltip trigger
  (focusable) with owner details; `Selected` replaced by the sidebar's own selection concept (`In use` pool badge).
- Absolute reset times live in the tooltip of the reset text (`resetTitle`); the visible form is relative only.
- Row width budget at 320 px minus 24 px padding: 4.75 rem label + bar + 2.75 rem % (see 5.1). Badges on line 2
  replace nothing: the relative text truncates first.
- Usage-only in sidebar: one line, `Usage only · $0.0123 · 14.2k tok` + info tooltip; reuse the lane usage values
  already computed by `lane-usage-tile` (do not recompute cost).
- Expand/collapse behaviour of the existing stats tile (`stats-tile-expansion.state.ts`) is kept: collapsed shows
  the header + the worst row of the active pool only; expanded shows all pools. The collapsed summary is the only
  place where rows may be omitted, and never in the Analytics card.

### 5.6 Page grid (Analytics)

`ptah-plan-limits-panel` keeps `ptah-section-header` ("Plan limits", count, refresh) and renders cards with
`display:grid; grid-template-columns: repeat(auto-fill, minmax(min(20rem,100%),1fr)); gap: var(--ptah-gap-field)`.
Pool providers add class `plan-limit-card--wide` -> `grid-column: span 2` when the container is >= 44 rem, else 1.
Order: selected provider first, then `limit-reached`, `near-limit`, available, aged, unknown (existing
`STATE_ORDER`), then usage-only cards last. Providers with no reading and no usage become compact one-line cards
(replaces `provider-limit-chip`): mark, name, reason text, action link (`Sign in` / `Open Settings`), height 40 px.

## 6. Badge catalogue

All badges: `ptahBadge size="xs"`, icon (lucide, `size-2.5`, `aria-hidden`) + word. Colour never carries meaning
alone. Status badges are non-interactive (not buttons). Tooltip via `ptahTooltip`; badge host `tabindex="0"`,
`role="group"`, `aria-label` = `title`.

| id | Text | Tone | Icon | Where | `title` (tooltip / aria) |
|---|---|---|---|---|---|
| at-limit | At limit | err | octagon-alert | row + card header (worst) | "Limit reached. Resets {relative} at {absolute}." |
| near-limit | Near limit | warn | triangle-alert | row + card header | "{n}% used; at or above 90%." |
| stale | Stale | neutral | clock | row (aged) | "Last reading {updatedTitle}; older than 15 minutes." |
| reset-passed | Reset passed | neutral | clock | row | "The window reset after the last reading; usage is unknown until the next update." |
| usage-unknown | No reading | neutral | info | row/pool | "The provider did not report usage for this window." |
| selected | Selected | accent | none | card header | "Selected for chat." |
| in-use | In use | accent | none | pool heading (sidebar + analytics) | "The model in this session draws from this pool." |
| official | Official | ok | shield-check | footer / header | "Reported by the provider's documented API." (`provider-api`) |
| unofficial | Unofficial | neutral | shield-question | footer / header | "Read from an undocumented provider source; may change." |
| estimated | Estimated | neutral | sigma | footer / row (deviation) | "Calculated locally from observed usage." Bar striped. |
| live | Live | neutral | radio | row (deviation) | "Observed on a live response." (`stream-event`) |
| from-error | From error | neutral | info | row (deviation) | "Parsed from a limit error message." (`error-derived`) |
| usage-only | Usage only | neutral | info | card header | "This provider reports no plan limits; usage is local." |

Mapping `PlanLimitSource` -> id: `provider-api` official, `provider-unofficial` unofficial, `estimated` estimated,
`stream-event` live, `error-derived` from-error. Per-field source differences (used vs reset) go to the Details
popover (`formatSourceChips`), the card shows the source of `used`. Max badges per row: 2 (state first; if more,
drop source badges to tooltip). Card header: `Selected` + worst-state only.

## 7. States

| State | Analytics | Sidebar |
|---|---|---|
| Loading (first fetch) | 2 skeleton cards (`ptah-skeleton`): header block + 3 rows of label/bar/% skeletons, same grid so no layout jump; `aria-busy="true"` on the section, `role="status"` text "Loading plan limits" (sr-only) | one skeleton row |
| Refreshing | existing refresh button spinner; data stays; no skeleton | dim `Updated` text to `Updating...` |
| Empty (no providers connected) | `ptah-state-panel`: "No plan limits yet", body "Connect a provider to see its usage windows.", action `Open Settings` (ghost) | single muted line "No provider limits" |
| Provider no reading | compact one-line card with reason from `plan-limit-reason-labels.ts` and action | message row (existing `provider-limit-message`) |
| Partial pool | Antigravity pool `missing` placeholder (5.3) | same |
| Stale | rows keep last values, `opacity-60` on bars, `Stale` badges, footer `Updated 2h ago` | same |
| Cooldown / retry | card `notice` paragraph under header (existing `notice`), warning icon + text | tooltip on `i` |
| Fetch error with data | `refresh-failed-notice` banner above the grid (kept), cards remain | footer text "Refresh failed" + tooltip |
| Fetch error, no data | `ptah-state-panel` tone err: "Couldn't load plan limits" + `Retry` (primary, the only primary action) | message row + retry link |
| Auth rejected / not signed in | card with reason sentence + `Open Settings` ghost action; no bars | message row |

## 8. Accessibility

- Card: `<article aria-labelledby="{id}-title">`; pool: `<section role="group" aria-labelledby="{id}-heading">`
  (heading is `h4`-level text with `role="heading" aria-level="4"`).
- Bar: `ptah-meter` renders the `meter` role with `aria-valuemin/max/now` and `aria-valuetext`; set
  `label` = row `ariaLabel`, `valueText` = `ariaValueText`. Row `ariaLabel` is one sentence:
  `"Gemini Models, 5 hours: 32% used, 68% left. Resets in 3h 02m, Today 20:10. Updated 3m ago. On pace."`
  `ariaValueText`: `"32% used, 68% left"`. Placeholder rows: `"Claude and GPT models, 5 hours: no reading"`.
- Pace marker is `aria-hidden`; its meaning is in `ariaLabel`. Sparkline carries its own `role="img"` label.
- Tooltips: triggers (reset line, badges, `i`) are `tabindex="0"`, open on focus and hover, Escape closes; every
  tooltip text is also available as `aria-label`/`aria-describedby`. The Details button toggles the popover with
  `aria-expanded` and returns focus to the button on close.
- Focus ring: existing `focus-visible:outline outline-base-content`; never removed.
- Colour never alone: badge icon + word; bar state also in text (`At limit`, `Near limit`); stripes for estimated.
- Motion: bar fill transitions only under `prefers-reduced-motion: no-preference` (`ptah-meter [animate]` bound
  to the media query); skeleton pulse follows the same rule.
- Live region: the section has one `aria-live="polite"` sr-only line announcing worst-state changes only
  ("Claude 5 hours: near limit"), not every percent tick.
- Hit targets: Details and action buttons keep `ptahButton size="xs"` (24 px control height token); badges are
  not click targets.
- Contrast: section 3 table; the implementer extends the contrast spec for both themes.

## 9. Component breakdown

Principle: one pure builder in `libs/shared`, one presentational component family in `libs/frontend/ui`
(both `dashboard` and `chat-ui` already depend on `ui` and `shared`; `dashboard` -> `chat-ui` but not the
reverse, so the shared UI cannot live in `dashboard`). Hosts keep thin adapters.

### New

| File | Purpose |
|---|---|
| `libs/shared/src/lib/utils/plan-limits/limits-view.ts` (+ `.spec.ts`) | `buildLimitPools`, `computePace`, `formatResetAbsolute`, `formatUpdatedAgo`, row/badge/pace types; barrel export |
| `libs/shared/src/lib/utils/plan-limits/format-elapsed.ts` | moved from dashboard (`formatElapsed`), reused by `formatUpdatedAgo` |
| `libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.ts` (`ptah-plan-limit-card`) | inputs: `vm: PlanLimitCardVm`, `density`; outputs: `action`, `detailsOpen`; owns header, footer, Details popover, container query |
| `.../plan-limit-pool.component.ts` (`ptah-plan-limit-pool`) | pool heading + badges + rows, `missing` placeholder, side-by-side layout |
| `.../plan-limit-row.component.ts` (`ptah-plan-limit-row`) | the 3-column grid row, meter + marker, reset/pace/badges, optional sparkline |
| `.../plan-limit-usage-only.component.ts` | usage-only body (3 stats + reason line), dense one-liner |
| `.../plan-limit-skeleton.component.ts` | loading skeleton matching row geometry |
| `.../plan-limit-badges.ts` | `LimitBadgeVm` -> `ptahBadge` mapping, icon registry (lucide `OctagonAlert`, `TriangleAlert`, `Clock`, `ShieldCheck`, `ShieldQuestion`, `Sigma`, `Radio`, `Info`) |
| `libs/frontend/ui/src/lib/plan-limits/index.ts` | export + add to the `ui` barrel |

`PlanLimitCardVm` (in shared next to the builder): `{ id, providerId, title, accountLine, selected, status:
LimitBadgeVm | null, sourceBadge: LimitBadgeVm | null, pools: LimitPoolVm[], usageOnly: UsageOnlyVm | null,
notice: string | null, updatedText: string | null, updatedTitle: string | null, details: PtahDescriptionItem[],
action: {kind, label, providerId} | null, empty: {reason: string, action} | null }`. `PtahDescriptionItem` is a
`ui` type: define the card VM's `details` in `ui` (`PlanLimitCardVm` lives in `ui` and imports `LimitPoolVm`
from shared) to keep `shared` free of UI types.

### Changed

| File | Change |
|---|---|
| `libs/frontend/dashboard/.../plan-limits/plan-limits-panel.component.ts` | keeps data (`PlanLimitsStore`, `now` tick, `LOCALE_ID`), grid, header, loading/empty/error states; maps owners -> `PlanLimitCardVm` via the adapter below; uses `ptah-plan-limit-card`; removes chips |
| `libs/frontend/dashboard/.../plan-limits/provider-limit-card.view-model.ts` | REWRITTEN as thin adapter `toPlanLimitCardVm(owner, ctx)`: title/account line/notice/action/details from `plan-owner.model` + `groupProviderAccounts`; windows via `buildLimitPools`; no `MAX_MINI_ROWS`, no ring, no `miniRows` |
| `libs/frontend/chat-ui/.../plan-limits/provider-lane-limit-tile.component.ts` | template replaced by `<ptah-plan-limit-card density="dense">`; keep its public input/outputs used by `stats-*` |
| `libs/frontend/chat-ui/.../plan-limits/lane-tiles.ts` (`:296` area) | provider tile windows come from `buildLimitPools(..., activePoolKey)`; stop using the worst-pool-only result for the provider tile |
| `libs/shared/src/lib/utils/plan-limits/lane-state.ts:391-400` | unchanged for lane indicators; add exported helper (or reuse `modelPoolKeyForModel`) so the tile can compute `activePoolKey`; narrowing at `:167-170` stays for lane alerts |
| `libs/shared/src/lib/utils/plan-limits/model-pools.ts` | add `order` to `ModelPool` |
| `libs/frontend/dashboard/.../provider-account-card/plan-window.model.ts:187`, `plan-tile-view.model.ts:34-45` | window map key -> `${modelScope ?? ''}|${key}` (bug fix, even where still used by Settings) |

### Deleted (after `ptah_get_dependents` confirms no other consumer)

- `libs/frontend/dashboard/.../plan-limits/provider-limit-card.component.ts` and `.spec.ts`
- `libs/frontend/dashboard/.../plan-limits/provider-limit-chip.component.ts`
- `libs/frontend/dashboard/.../plan-limits/format-elapsed.ts` and `.spec.ts` (moved)
- the card/ring/mini-row parts of `provider-limit-card.view-model.ts` and their spec cases
- sidebar window rendering helpers in `plan-limit-tiles.ts` (`windowMeter`) and `plan-window-detail.component.ts`
  only if nothing else imports them; otherwise leave and list in the batch report.

`plan-tile-view.model.ts`, `plan-window.model.ts`, `plan-accounting.model.ts`, `provider-accent.ts` stay (used by
Settings provider cards); do not delete or fork them.

No `V2`, no legacy shims: the old card, chip and mini-row paths are removed in the same change.

## 10. Tests the implementer must cover

Shared (`limits-view.spec.ts`, `format` specs; fixed `now`, `timeZone: 'UTC'` and `'Europe/Berlin'`):

1. Pools: Antigravity with 4 windows -> 2 pools in Gemini, Claude-and-GPT order, each with `five_hour` and
   `weekly`; headings use `group`; no row dropped (cap removed).
2. Antigravity with only Gemini windows -> second pool `missing: true`, two placeholder rows, `percent: null`.
3. Antigravity with `activePoolKey = 'antigravity/claude-gpt'` -> that pool `active` + `in-use` badge, order unchanged.
4. Row identity: two windows with the same `key` and different `modelScope` produce distinct ids and distinct rows.
5. Unpooled provider (Claude) -> one pool, `heading: null`, order five_hour, weekly, weekly_model, monthly.
6. Tone/state: 0, 89.9, 90, 99, 100, active exhaustion; aged (> 15 min); estimated (stripes); reset passed;
   usage unknown (never 0%).
7. Amount windows: `1,200 / 5,000 req`, currency, `limit <= 0` guard, percent clamp 0..100.
8. `formatResetAbsolute`: same day, tomorrow, yesterday, +2..+6 days (`Fri 09:00`), +7 days (`Dec 12, 09:00`),
   other year, DST boundary day (Europe/Berlin 2027-03-28), midnight edge (23:59 vs 00:00 in zone), invalid
   input -> null; zone differs from UTC day.
9. `formatUpdatedAgo`: 0 s, 59 s, 3 m, 59 m, 61 m, 25 h, future instant (clock skew) -> "just now".
10. `computePace`: on/ahead/under boundaries at +/-10, start from `lastResetAt`, from `durationMins`, neither -> null,
    `resetsAt <= now` -> null, elapsed < 10% -> no projection, projection after reset -> null, estimated flag.
11. Row `updatedText` only when > 5 min older than the card value; stale badge when > 900 000 ms.
12. Source badge mapping for all five sources; per-row source badge only on deviation; max 2 badges.
13. Accessible strings: `ariaLabel` exact sentence for a normal row, a placeholder row, an at-limit row.
14. History: `< 3` points -> `null`; reset-aware trimming is covered in the store spec if the optional sampling ships.

Components (Angular TestBed, `ui` lib):

15. Row renders `role="meter"` with `aria-valuenow`, `aria-valuetext`, label; marker present only when pace exists.
16. Row layout classes: 3-column grid, label has `truncate` + `title`, value has `tabular-nums`, badges `nowrap`.
17. Pool: `missing` renders placeholder rows with empty track; heading `role="heading"` level 4; `In use` badge.
18. Card (comfortable): Selected + worst-state header badges; footer shows source badge, "Updated", Details button
    toggles `aria-expanded`; Details popover contains absolute times.
19. Card usage-only: no meter elements rendered; shows `Usage only` badge, cost/tokens; `Cost unavailable` when
    cost undefined; Ollama shows requests; basis caption variants.
20. Dense: no sparkline, no line 3, relative-only reset text, absolute only in `title`; pace glyph.
21. Sparkline: rendered only when `history.length >= 3`, with label; nothing otherwise (no reserved element).
22. States: loading skeleton has `aria-busy`; empty `ptah-state-panel`; error-with-data keeps cards and shows the
    refresh-failed notice; error-without-data shows Retry as the only primary button.
23. A11y: badge tooltip triggers focusable; keyboard Tab order header badges -> rows' reset triggers -> Details;
    `badge.a11y.spec.ts`-style axe check for both themes; contrast pairs from section 3 asserted for
    `ok`/`warn`/`err` bars in `anubis` and the light theme.
24. Reduced motion: `animate` false when `prefers-reduced-motion: reduce`.

Host integration:

25. `plan-limits-panel.component.spec.ts`: Antigravity card shows both pools and 4 meters; Grok card shows the
    usage-only body; ordering (selected, limit-reached, ..., usage-only last); wide-card class for pool providers.
26. `provider-lane-limit-tile.component.spec.ts` (sidebar): Antigravity tile shows both pools with the lane's pool
    `In use`; a lane with unknown model shows both pools with none active (no worst-pool collapse); Grok tile
    shows the one-line usage-only form; collapsed state shows the worst row of the active pool.
27. Regression: `lane-state` narrowing for lane alerts unchanged (existing `lane-state.spec.ts` stays green).

Gates after implementation: focused checks per the repo rule (jest for the touched specs, `tsc --noEmit`,
eslint on changed files); coordinator runs `npm run verify -- -t typecheck-templates -p ptah-extension-webview`
and an Electron screenshot review of Analytics (populated, empty, loading, error, both themes, ~360 px sidebar).

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| Shared builder in `libs/shared`, components in `libs/frontend/ui` | components in `chat-ui` (dashboard may import it) / in `dashboard` (chat-ui cannot) / in `ui` | `chat-ui` does not import `dashboard`; `dashboard` imports `chat-ui`; both import `ui` and `shared` | yes (move files) |
| Bar tone follows engine state (90% near, 100% limit), no extra visual 75% band | add a 75% amber band / keep engine thresholds | a second threshold would disagree with the "Near limit" badge and `classifyWindow`; pace marker supplies the early warning | yes |
| Red/green never used as text colour | allow coloured text | error `#dc2626` on `#131317` measures 3.84:1 (< 4.5:1) | yes |
| Source and "Updated" shown once in footer, per row only on deviation | per-row badges always | reduces badge noise at 6 rows; keeps right-alignment stable | yes |
| Sparkline optional and driven by an optional `history` input; no placeholder when absent | build history store now / require backend ledger | no per-window history exists in `PlanLimitWindow` or the snapshot; ledger persistence is backend work | yes |
| Zone abbreviation moved to tooltip; short day formats | keep "today 15:10 CEST" | user asked for `Today 17:40` / `Fri 09:00` / `Dec 12, 09:00`; zone remains discoverable | yes |
| Pools ordered by `ModelPool.order` (Gemini first), active pool highlighted not moved | move active pool first | stable layout between sessions; matches the user's stated order | yes |
| Collapsed sidebar summary may omit rows; Analytics never | never omit | sidebar space; existing expansion state kept | yes |

## Open items for the coordinator (not blocking the spec)

1. Gate 1.7 prototype was not built (spec-only request). Light-theme contrast pairs are unmeasured (section 3).
2. Whether Grok cost basis (`api-rates` vs `subscription`) is available to the Analytics card depends on the
   backend-fix phase (persisted basis is currently lost, `provider-session-usage-capture.ts:59-64`); the UI
   shows no basis caption until it is.
3. Optional in-memory history sampling in `PlanLimitsStore` is stretch; the component works without it.
