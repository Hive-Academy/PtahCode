# Design spec: plan-limit card visual refinement

Task: TASK_2026_2460_0bf2. Host: Electron renderer only (`apps/ptah-extension-webview`). Themes: `anubis`
(dark), `anubis-light`, plus the glass constraints of TASK_2026_2451_91e5.

This is a refinement on top of `TASK_2026_2402_3d80/design-spec.md` ("S2402") and
`TASK_2026_2451_91e5/design-spec.md` ("S2451"). It replaces nothing it does not name.

## 0. What stays, what this spec overrides

| Source | Stays valid (cited, not restated) | Overridden here |
|---|---|---|
| S2402 section 2 | data model, `buildLimitPools`, pool rules, row identity `${modelScope}\|${key}` | adds 2 optional VM fields (section 11) |
| S2402 section 3 | tone thresholds (90 near, 100 at limit), `classifyWindow`, aged = `opacity-60` bar, estimate = stripes | pace text turns `text-warning` when near-limit: REMOVED (section 4) |
| S2402 section 4 | every format (reset, relative, updated-ago, numbers, pace) | amount windows show percent in the value column (section 6.2) |
| S2402 section 5 | row lines 1-3, container-query truncation order, never cap rows, both Antigravity pools always shown | 5.3 `grid-column: span 2` side-by-side pools (P6); 5.4 table and stat cells (P1); 5.5 dense header and footer (section 8) |
| S2402 section 6 | badge catalogue (ids, text, tone, icon, `title`) | badge font size and weight (section 4) |
| S2402 sections 7, 8 | states table, every aria contract | deltas listed in section 7.4 |
| S2451 | block-shadow wrapper `.plan-limit-block` / `.provider-card`, 8 tokens, glass section, 5 px stack clearance | nothing. Not reverted, not edited |

No new chart library, no new design token, no new colour. Where this spec re-points an existing token inside a
component scope (section 4, badge), it is flagged as a Decision with a fallback.

## 1. One anatomy (P1)

Every card, every provider class, both densities, has exactly four zones in this order. A zone is never
omitted; an empty zone keeps its height (section 5.3) so siblings stay aligned.

```
+-- card ------------------------------------------------------+
| ZONE 1  HEADER   mark . title . [chip]                [Selected] |
|                  account line (muted)                           |
| ZONE 2  METRIC   <primary number>  caption             [status] |
| ZONE 3  BODY     pools -> rows     |  usage rows               |
|                  (notice, when present, is the last body item)   |
|---------------------------------------------------------------|
| ZONE 4  FOOTER   [source] Updated 3m ago             [Details]   |
+---------------------------------------------------------------+
```

| Property | Comfortable | Dense | Source |
|---|---|---|---|
| Container | `ptahSurface` `surface-1`, `rounded-ptah-surface`, `p-ptah-surface`, 3 px left border = provider accent | `.plan-limit-block` / `.provider-card` from S2451, no left border (6 px accent dot kept), card itself `p-0` | existing |
| Radius | `--ptah-card-radius` (0.75rem) | `--ptah-card-radius-inset` (0.5rem), on the S2451 wrapper | `ptah-tokens.css:419,423` |
| Padding | `--ptah-surface-pad` (1rem) | `--ptah-space-2` (0.5rem), on the wrapper | `:28`, `:12` |
| Header badges | `Selected` only | none (selection is the pool `In use` badge, S2402 5.5) | S2402 5.5 |
| Status badge | Zone 2, right | Zone 2, right | moved from header, section 2.1 |
| Footer | border-top, source badge, updated text, Details button | same line: source badge, updated text, info icon (tooltip) in place of Details | section 8 |

### 1.1 Why the status badge moves from the header to Zone 2

The header already carries mark, name, account chip and `Selected`. At the 280 px rail (content 238 px, section
9) a 70 px `Near limit` badge leaves the title about 30 px. The status describes the number beside it, so it
belongs there. The usage-only badge (`Usage only`) moves with it, so a usage-only card and a limit card have the
same right-hand slot occupied by the same kind of thing: a state label.

### 1.2 Usage-only body folded into the anatomy

The usage-only body is rows in the SAME 2-column geometry as limit rows (label column, then content starting at
the bar's left edge). The reason sentence is the first body item; there are no stat cells and no table.

```
comfortable                                           dense
Zone 2  $0.0123   est. API rates          [Usage only]   $0.0123  est. API rates   [Usage only]
Zone 3  (i) Grok does not report plan      Zone 3  (i) Grok does not report ... (1 line)
            limits. Showing local usage.            Tokens     14.2k
        Tokens      14.2k                           Cache read 8.1k
                    last 24 hours   <- caption
        Cache read  8.1k
```

Rules:

1. The cost (or requests) cell is PROMOTED to Zone 2 (section 2.2) and is NOT repeated in the body. Remaining
   `PlanLimitUsageCell`s become usage rows: label in column 1 (`text-xs font-normal text-base-content-muted`),
   value in column 2 (`text-xs font-semibold tabular-nums text-base-content`, left aligned, so it starts where
   a bar starts on a limit card), caption on a second line in column 2 (`text-xs font-normal
   text-base-content-muted`, comfortable only).
2. The reason sentence: `text-xs font-normal text-base-content-muted`, info icon `size-3` (`aria-hidden`),
   `line-clamp-2` comfortable, `line-clamp-1` dense, full text in the DOM (screen readers read all of it) and in
   `title`. It is body item 0, with the same row gap as rows.
3. If the card has no cells and no spend rows, the body is the reason sentence only. The body is not
   padded: the card is shorter, but Zone 1, 2 and 4 stay at the same Y as a card with the same header.

### 1.3 The 6-column spend table: it becomes rows (decision)

Options considered: (a) keep the table, (b) rows, (c) move behind the Details popover.

| Option | Verdict | Reason |
|---|---|---|
| (a) table | rejected | 6 columns x 12 px numerals need about 300 px; the dense content box is 238 px and the Analytics card is 288 px at its 20 rem floor. Today it wraps or clips and is the single biggest cause of the "different object" look. |
| (c) behind Details | rejected | For an API-key owner the spend IS the card's only data. Hiding it leaves a card with a reason sentence and nothing else, which violates "never invent data, show what exists". |
| (b) rows | CHOSEN | One row per period (Today, 7 days, 30 days), in the usage-row geometry above. |

Spend row, comfortable:

```
Today       $1.23                       <- label (muted) | cost (semibold; "Not priced"/"-" muted normal)
            In 5.9k . Out 8.3k . Cache read 1.2k . Cache write 0.4k   <- col 2, muted, wraps at " . "
7 days      >= $8.10                    <- lower bound keeps its ">=" glyph + sr-only "at least"
            In ...
```

- Row = `<div role="group" [attr.data-period]="row.key">` holding `<dt>` (label), `<dd>` (cost), `<dd>` (meta),
  inside one `<dl>`; the `<dl>` sits in a `role="group"` wrapper with `aria-label="{title} API-key spend by
  period"` (replaces the `<caption class="sr-only">`).
- The meta line spells each figure with its word ("In", "Out", "Cache read", "Cache write"), which replaces the
  column headers. Same data, same formatting (`COMPACT` in the view model); no new figure.
- Dense: only line 1 (label and cost) is rendered; the meta line moves into the row `title` and the Zone 4 info
  tooltip. `spendNote` (the `>=` explanation) is rendered under the rows, `text-xs font-normal
  text-base-content-muted`, comfortable only; dense puts it in the info tooltip.
- Test ids kept: `plan-limit-spend` (now the wrapper), `plan-limit-spend-cost`, `plan-limit-spend-note`,
  `data-period`.

## 2. Primary metric (P2)

### 2.1 Decision: the worst window's percent USED, as a plain number, no ring

| Choice | Decision | Why |
|---|---|---|
| used vs remaining | USED | The bar fills with used; the 90/100 thresholds (S2402 section 3) are used-percent; the value column already says `62%` used. Remaining stays as the muted secondary text `38% left` (S2402 4.5). One direction everywhere. |
| ring vs number | NUMBER, no `ptah-ring` anywhere in the family | A ring encodes the same percent a bar next to it already encodes, and S2402 section 0 removed exactly that decorative ring. The ring's centre text uses its own sizes (`text-[0.625rem]`, `text-sm`, `text-[length:...]`), which would add a 4th size to the scale. |

Ring rule (so the question is closed): a `ptah-ring` is allowed in the plan-limit family only when the value it
shows has no bar anywhere on the same card. That never happens (every percent has a row bar), so the family
ships without a ring. It stays in the library for other surfaces.

### 2.2 Zone 2 specification

```
62%  used . 5 hours                                   [Near limit]
^^^  ^^^^^^^^^^^^^^                                    ^^^^^^^^^^^
number  caption                                        status badge (S2402 6)
```

| Part | Classes | Notes |
|---|---|---|
| Container | `flex min-w-0 items-baseline justify-between gap-ptah-inline` (`--ptah-gap-inline`) , `min-height: 2rem` | one line, fixed height |
| Number | `text-2xl font-semibold leading-8 tabular-nums text-base-content` | the ONLY text-2xl in the family; `font-variant-numeric: tabular-nums` (already via class); no `slashed-zero`, no `letter-spacing` change, no count-up animation |
| Percent sign | same span, same size | `62%`, integer via `Math.round`, `<1%` rule of S2402 4.5 |
| Caption | `min-w-0 truncate text-xs font-normal text-base-content-muted` | `title` carries the full text |
| Status badge | `ptah-plan-limit-badge` (unchanged ids) | `shrink-0` |

Number colour is always `text-base-content`; the state is carried by the bar and the badge (S2402 3: "value
text colour base-content"). Only `aged`, `estimate-only` rules of S2402 3 apply: aged number is
`text-base-content-muted`.

Relationship to the secondary rows: the number is the value of the row it names, repeated, not summed or
averaged. The caption names that row (`used . {row.label}`; comfortable with pools adds `. {pool.shortLabel}`,
e.g. `used . 5 hours . Claude and GPT`; dense omits the pool name because the pool heading is directly below).
All rows stay visible (S2402 section 2: never capped). Size relationship: number 24 px vs row value 12 px
semibold = 2x, and the number is the only element above 14 px on the card.

Worst row selection (`pickPrimaryRow`, pure, in `limits-view.ts`): over every pool, rows with `percent !== null`
and `state` not in (`placeholder`, `disabled`, `usage-unknown`, `reset-usage-unknown`, `not-confirmed`); highest
`percent`; tie: `limit-reached` before `near-limit` before the rest; remaining tie: first in pool order. The
engine state, not a second threshold, decides ties. `percent` here is the bar fill, which a reached window
carries in full whatever it measured, so a reached window heads the card ahead of every measured percentage.
The reading itself stays in `measuredPercent`, and the case table below prints the state, not that reading,
whenever the two disagree.

Metric slot content by case (no data is invented):

| Case | Number | Caption | Number colour |
|---|---|---|---|
| Limit provider, at least one percent row | worst row percent | `used . {label}` | base-content (muted when row `aged`) |
| Amount window (OpenCode Go `$12.40 / $50`) | percent derived as today (`amount/limit`) | `used . Monthly` | base-content |
| All rows without percent (reset passed, usage unknown, missing pools) | `-` (en dash glyph U+2014) | `No reading` | muted |
| Window `limit-reached` with `percent === null` | `-` | `At limit . {label}` | muted |
| Window `limit-reached` whose own reading stops short of the limit (`measuredPercent < 100`) | `-` | `At limit . {label}` | muted |
| Usage-only, cost known | cost cell `value` (`$0.0123`) | cell caption (`est. API rates`, `covered by subscription`) or `Cost` when none | base-content |
| Usage-only, cost unavailable | `-` | `Cost unavailable` | muted |
| Usage-only, Ollama requests | requests value (`1.2k`) | `Requests . {range}` | base-content |
| API-key spend | `rows[0].cost` with `>= ` prefix when `lowerBound` (sr-only `at least`) | `Today . API key spend` | base-content; muted when `costMuted` |
| Usage-only, nothing at all | `-` | `No usage recorded` | muted |

`PlanLimitCardVm.primary` carries `{ value, caption, muted, title, ariaText }` (section 11). The shared helper
builds the limit case; the host adapters build the usage-only cases from data they already compute.

## 3. Colour tokens for text (part of P3)

Exactly two text colours in the whole family:

| Role | Class | Token |
|---|---|---|
| Full contrast | `text-base-content` | DaisyUI `--bc` |
| Muted | `text-base-content-muted` | tuned `--bcm`, `base-content-muted.spec.ts` |

Forbidden in plan-limit files: `text-warning`, `text-error`, `text-success`, `text-base-content/NN`,
`opacity-*` on text, `text-[color:...]`, `text-primary`. `opacity-60` stays ONLY on the bar of an aged row
(S2402 3). Semantic colour lives in bar fills and `ptahBadge` tones, never in text (S2402 3 already barred red
and green text; this removes the one `text-warning` exception).

## 4. Type scale (P3)

Three sizes, two weights, whole family (ui, dashboard panel, chat-ui plan-limits dir).

| Size | Class | px / leading | Used for |
|---|---|---|---|
| L | `text-2xl leading-8` | 24 / 32 | primary metric only |
| M | `text-sm leading-5` | 14 / 20 | card title |
| S | `text-xs leading-4` | 12 / 16 | everything else |

| Weight | Class | Used for |
|---|---|---|
| Strong | `font-semibold` (600) | primary metric, card title, pool heading, row value, badge text, spend/usage values |
| Normal | `font-normal` (400) | row label, meta lines, captions, account line, notice, footer text, reason sentence |

`font-medium`, `uppercase`, `tracking-wide`, `italic`, `font-bold` are forbidden in the family.

### 4.1 Role table

| Role | Size | Weight | Colour | Numerals |
|---|---|---|---|---|
| Card title | M | strong | base-content | - |
| Account line / chip | S | normal (chip `font-mono`) | muted | - |
| Primary metric | L | strong | base-content | `tabular-nums` |
| Metric caption | S | normal | muted | `tabular-nums` |
| Pool heading | S | strong | base-content (active pool) / muted (other) | - (sentence case, was uppercase) |
| Row label | S | normal | muted (active pool: base-content) | - |
| Row value (`62%`) | S | strong | base-content (muted when no percent) | `tabular-nums`, right aligned |
| Meta line (reset, pace, remaining) | S | normal | muted | `tabular-nums` |
| Usage-row value | S | strong | base-content (muted when `muted`) | `tabular-nums` |
| Notice | S | normal | base-content | - |
| Footer text | S | normal | muted | - |
| Badge | S | strong | tone ink from `ptahBadge` | - |

Badge note: `ptahBadge size="xs"` reads `--ptah-text-caption-size` (0.6875rem, 11 px) and
`--ptah-text-caption-weight` (500) (`ptah-badge.css:19-21`), which would be a 4th size and 3rd weight.
`PlanLimitBadgeComponent` therefore sets, in its own `:host` styles, `--ptah-text-caption-size: 0.75rem;
--ptah-text-caption-weight: 600;`. This re-points two existing tokens inside one component scope; no token is
added and the global badge is untouched. Badge height (`--ptah-badge-h-xs`) is unchanged (16 px box, 12 px text
fits `--ptah-text-caption-leading` 1rem). Fallback if review rejects the scoped override: leave the badge at its
11 px / 500 contract and record it as the single documented exception.

### 4.2 Mapping of every current size

| Current | Where today | New |
|---|---|---|
| `text-[11.5px]` | `lane-usage-tile` lane name | S, strong (`text-xs font-semibold`) |
| `text-[11px]` | row meta/pace/reset lines, pool heading empty text, usage cell label, spend table, stats-tile messages, `provider-card` message, `plan-window-row`, extra tiles | S normal (`text-xs`, meta `leading-4`) |
| `text-[10.5px]` | pool group heading in `provider-card` (`uppercase font-medium`), `lane-subtotal` rows, `lane-usage` detail/table, `stats-tile.styles` detail line | S normal; group heading S strong sentence case |
| `text-[10px]` | `.account-chip`, stats-tile source chips, plan-limit-tile footer | S normal (chip `font-mono`) |
| `text-xs` (34) | labels, values, footer, notice | S (value strong, rest normal) |
| `text-sm` (3) | card title, usage cell value, spend cost | M for the title; usage/spend value becomes S strong; the cost headline becomes L in Zone 2 |
| `.plan-limit-line` `leading-4` | meta lines | unchanged (S leading) |
| `ptah-ring` centre sizes | not used | n/a |

## 5. Spacing scale (P4)

All values are existing tokens. Tailwind utilities `gap-ptah-*` map to the same properties; component styles use
`var(...)`.

### 5.1 Scale

| Level | Comfortable | Dense | Token |
|---|---|---|---|
| Card padding | 1rem | 0.5rem (S2451 wrapper) | `--ptah-surface-pad` / `--ptah-space-2` |
| Zone to zone (header, metric, body, footer) | 0.75rem | 0.5rem | `--ptah-space-3` / `--ptah-space-2` |
| Header inner (title to account line) | 0 (leading only) | 0 | - |
| Pool to pool | 0.75rem gap + 1 px rule + 0.75rem padding-top (about 25 px) | 0.5rem + rule + 0.5rem (about 17 px) | `--ptah-space-3` / `--ptah-space-2`, rule `--surface-border` |
| Pool heading to first row, row to row | 0.75rem | 0.5rem | `--ptah-space-3` / `--ptah-space-2` |
| Line to line inside a row | 0.25rem | 0.25rem | `--ptah-space-1` |
| Column gap in a row | 0.5rem | 0.25rem | `--ptah-gap-inline` / `--ptah-gap-label` |
| Footer padding-top | 0.5rem, rule above | 0.5rem, rule above | `--ptah-space-2`, `--surface-border` |
| Grid gap (Analytics) | 1rem | n/a | `--ptah-gap-field` (unchanged) |
| Rail stack gap | n/a | 0.5rem (unchanged, S2451 5 px clearance) | S2451 |

Replaces `--ptah-gap-group` (1.5rem) between pools and `gap-3`/`gap-2` literals in card, pool, row.

### 5.2 Fixed geometry that makes bars align

| Element | Value |
|---|---|
| Row grid | comfortable `6rem minmax(0,1fr) 3rem`; dense `4.75rem minmax(0,1fr) 3rem`. Column 3 is FIXED, never `auto` (today `minmax(3.5rem,auto)` lets one long value shift that row's bar). |
| Header | `min-height: 2.25rem` comfortable (20 + 16, so a missing account line does not shrink it); dense `min-height: 1.25rem` |
| Zone 2 | `min-height: 2rem` both densities |
| Row line 1 | 16 px (S leading); bar vertically centred |
| Row line 2, line 3 | `min-height: 1rem` each (existing S2402 5.1); dense has one merged line |
| Footer | `min-height: 1.75rem` comfortable (24 px button + rule), dense 1.25rem; `margin-top: auto` |

### 5.3 Vertical rhythm in the Analytics grid

Sibling cards in one grid row share Y positions down to the first pool row: header 36 + gap 12 + metric 32 + gap
12 = bars at the same offset on every card. Row pitch is 56 px content + 12 px gap = 68 px comfortable (dense
36 + 8 = 44 px), so row N of every card is on the same line. Cards stretch to the tallest sibling
(`h-full`); the footer sits on the card bottom (`mt-auto`). A card with fewer rows ends with empty space above
its footer, never with a shifted bar.

## 6. Row and bar (P5)

### 6.1 Bar

| Property | Value | Source |
|---|---|---|
| Component | `ptah-meter size="sm"` in every plan-limit row, both densities, and the chat-ui `plan-limit-tile` inspector variant (was `md`) | `meter.component.ts` `TRACK_H.sm` = `h-1.5` (6 px) |
| Height | 6 px (`h-1.5`). `track="thin"` (3 px) in the `provider-card` fallback path is removed | one height |
| Radius | `rounded-full` on track and fill (meter default) | meter |
| Track | `var(--ptah-meter-track)` + inset edge `var(--ptah-meter-track-edge)`: dark 16% `--bc` mix, light 6% mix with a 50% `--bc` edge | `ptah-tokens.css:335-355` |
| Placeholder / no-reading track | same classes as the meter track: `h-1.5 rounded-full bg-[var(--ptah-meter-track,...)] shadow-[inset_0_0_0_0.0625rem_var(--ptah-meter-track-edge,transparent)]` (today it omits the edge, so it vanishes in light theme) | meter template |
| Tone | S2402 section 3 table, unchanged (`ok` success, `warn` warning at >= 90, `err` error at limit, `neutral` track only) | `classifyWindow`, `NEAR_LIMIT_PERCENT` |
| Aged | fill `opacity-60`, number muted (S2402 3) | unchanged |
| Estimated | stripes via `--ptah-meter-stripe-bar` / `-gap` | unchanged |
| Pace marker | `marker` input, 2 px tick, `--ptah-meter-marker` | unchanged |

### 6.2 Row value column

Column 3 shows the PERCENT when `percent !== null` (`62%`, S of strong), else `-` (muted). An amount window's
`$12.40 / $50` moves to the start of line 3: `$12.40 of $50 . 76% left . On pace` using a new
`LimitRowVm.amountText` (section 11). `No reading` moves from column 3 to line 2 (the existing reset fallback
slot). This is what lets column 3 stay a fixed `3rem`.

### 6.3 Aria contract (delta only)

The meter already provides: `role="meter"` (`barRole` default), `aria-valuemin/max/now`, `aria-valuetext` from
`valueText`, `aria-label` from `label`, `aria-hidden` marker. Row `ariaLabel` / `ariaValueText` sentences of S2402
8 are unchanged. Delta:

1. Zone 2 number and caption are plain text, no role, no `aria-hidden`; DOM order is header, metric, body, so a
   screen reader hears `62% used, 5 hours, Near limit` before the rows.
2. The status badge moved from header to Zone 2; it keeps `role="group"` + `aria-label` (badge component).
3. The empty track keeps `role="img"` + `aria-label`; it now also carries the edge shadow (visual only).
4. Spend table to description list (section 1.3): the `caption` becomes the wrapper `aria-label`; the column
   headers become words inside the meta line.
5. `barRole` stays `meter` in cards and `progressbar` in the chat-ui stats tile (unchanged; not unified, see
   Decisions D9).

### 6.4 Themes and motion

- Dark / light: every colour is a token above; there is no per-theme branch in plan-limit CSS. The track
  switches itself (`ptah-tokens.css:345` dark, `:352-355` light edge).
- Glass: all text sits on the card fill (`surface-1` or the S2451 wash), never on the bare scene. The card adds
  no translucent fill, no `backdrop-filter`, no shadow of its own. Bar fills are opaque tone colours. Glass
  contrast of the S2451 wrapper stays UNVERIFIED until the S2451 Electron measurement; this spec adds one
  capture: the Zone 2 number and a track at `ptah-glass` + `temple` and `ptah-glass-light` + `aurora`.
- Reduced motion: the meter fill transition has `motion-reduce:transition-none` and `[animate]` is bound to
  `prefers-reduced-motion`; skeleton pulse uses `motion-reduce:animate-none`; S2451 card `transition: none`.
  The Zone 2 number never animates (no count-up). Under `prefers-contrast: more` the S2451 opaque `--surface-2`
  rule applies unchanged.

## 7. Contrast (measured pairs)

Criterion: WCAG 2.2 SC 1.4.3 (text 4.5:1, large text 3:1; the 24 px semibold number is large) and 1.4.11
(graphics 3:1). Pairs re-used from S2451 (measured there on the same fills) and S2402 3 (same tokens); this spec
changes size and weight, not colours, so those ratios hold.

| Pair | Dark | Light | Floor | Source |
|---|---|---|---|---|
| base-content on resting block fill | 14.30 | 14.86 | 4.5 | S2451 |
| muted on resting block fill | 5.83 | 5.63 | 4.5 | S2451 |
| weakest badge ink on resting / hover fill | 4.74 / 4.59 (`err`) | 4.94 / 4.61 (`idle`) | 4.5 | S2451 |
| success / warning / error bar on base-100 | 5.62 / 6.61 / 3.84 | to be added to the contrast spec | 3.0 | S2402 3 |
| Zone 2 number (large text) | 14.30 | 14.86 | 3.0 | S2451 |
| bar fill vs `--ptah-meter-track` (dark, hand-computed, approximate) | success about 3.5, warning about 4.2, error about 2.4 | not computed | 3.0 | this spec |

Finding: the `error` fill against the dark track is about 2.4:1, below 3:1. Mitigation without a new colour: at
limit the fill is 100% so no fill/track boundary exists, the value is also text (`100%`) and a badge with icon
and word, and the track has an edge in light theme. Implementer: add the fill-vs-track pairs for both themes to
`series-tokens.contrast.spec.ts`; if `err` at < 100% fails, raise `--ptah-meter-track` alpha in the dark block of
`ptah-tokens.css:345` only (value change of an existing token, not a new token), and record it.

## 8. Dense is the same anatomy scaled down (P-dense)

Dense removes lines and shrinks spacing; it does not change type sizes (the scale is shared) or reorder zones.

| Aspect | Comfortable | Dense |
|---|---|---|
| Header | mark `sm`, title M, account line, `Selected` | accent dot, mark `sm`, title M, `#acct` chip (S mono) |
| Zone 2 | number + caption + badge | identical, caption without pool name |
| Row | 3 lines (label/bar/value; reset + badges; remaining + pace + optional sparkline) | 2 lines (label/bar/value; `Resets in 3h 02m` + badges). `% left` and pace move to tooltip, pace glyph after the value as today |
| Pool heading | S strong + badges | same |
| Footer | source badge, `Updated 3m ago`, Details button | source badge, `Updated 3m ago`, info icon (tooltip of owner details) right |
| Usage-only | reason (2 lines), usage rows with captions, spend rows with meta | reason (1 line), usage rows, spend rows line 1 only |
| Spacing | section 5.1 comfortable column | section 5.1 dense column |

Dense footer is a change: today it is a lone `Updated ...` span and the source badge and info icon sit in the
header. Moving them gives the header room (section 1.1) and gives dense a real Zone 4.

## 9. Rail width budget

Rail 280-440 px, harness captures 280, 360, 440. `ILL` section `px-3` (24 px) then S2451 wrapper chrome (2 x 8
padding + 2 x 1 border = 18 px); the 3 px block shadow draws into the right padding.

| Rail | Card outer | Content box | Bar width (content - 4.75rem - 3rem - 2 x 4 px) |
|---|---|---|---|
| 280 | 256 | 238 | about 106 px |
| 360 | 336 | 318 | about 186 px |
| 440 | 416 | 398 | about 266 px |

At 280: header = 20 px mark + 8 + title + chip (about 36); the title keeps about 140 px. Zone 2 = number (about
56 px for `100%`) + badge (about 70) + gaps leaves about 90 px for the caption, enough for `used . 5 hours`
(about 85 px); longer captions truncate with `title`. A row meta line with a badge at 280 can wrap to two lines
(relative text wraps at ` . `, badge never shrinks): accepted, S2402 5.1 priority holds (badge, relative,
absolute). The harness must capture every wireframe state in section 10 at all three widths.

## 10. Wireframes

Notation: `[####----]` bar, `|` pace tick, `.` is a middle dot, `(i)` info glyph, `>=` lower bound.
Comfortable width shown at about 320 px card (content 288 px); dense at 280 rail (content 238 px).

### 10.1 Limit provider (Claude, single pool)

```
COMFORTABLE                                            DENSE (280 rail)
+-------------------------------------------------+    +----------------------------------+
|# [mark] Claude              [Selected]          |    | o [mark] Claude  #a6b0           |
|#        Max 20x . a6b0                          |    |                                  |
|#                                                |    | 96%  used . 5 hours   [Near limit]|
|# 96%   used . 5 hours          [Near limit]     |    |                                  |
|#                                                |    | 5 hours [########|-]  96%        |
|# 5 hours   [##########|---]   96%               |    |         Resets in 0h 48m [Near]  |
|#           Resets in 0h 48m . Today 17:40       |    |                                  |
|#           4% left . 22 pts ahead . limit ~35m  |    | Weekly  [####-----]    41%       |
|#                                                |    |         Resets in 3d 4h          |
|# Weekly    [#####-----|---]   41%               |    |                                  |
|#           Resets in 3d 4h . Fri 09:00          |    | Weekly Opus [##---]    18%       |
|#           59% left . On pace                   |    |         Resets in 3d 4h          |
|#                                                |    |----------------------------------|
|# Weekly Opus [##---|-----]    18%               |    | [Official] Updated 3m ago   (i)  |
|#           Resets in 3d 4h . Fri 09:00          |    +----------------------------------+
|#           82% left . 14 pts under pace         |
|# ----------------------------------------------- |
|# [Official] Updated 3m ago          [Details]   |
+-------------------------------------------------+
 # = 3 px provider accent border
```

### 10.2 Antigravity (two pools, equal width, stacked)

```
COMFORTABLE (same width as the Claude card)            DENSE
+-------------------------------------------------+    +----------------------------------+
|# [mark] Antigravity          [Selected]         |    | o [mark] Antigravity  #c91f      |
|#        Google AI Pro . c91f                    |    |                                  |
|#                                                |    | 100%  used . 5 hours  [At limit] |
|# 100%  used . 5 hours . Claude and GPT [At limit]|   |                                  |
|#                                                |    | Gemini Models            [In use]|
|# Gemini Models                          [In use]|    | 5 hours [###|-----]    32%       |
|# 5 hours   [###|-------]   32%                  |    |         Resets in 3h 02m         |
|#           Resets in 3h 02m . Today 20:10       |    | Weekly  [#|-------]    14%       |
|#           68% left . On pace                   |    |         Resets in 5d 2h          |
|# Weekly    [#|---------]   14%                  |    | ---------------------------------|
|#           Resets in 5d 2h . Wed 14:00          |    | Claude and GPT models   [At limit]|
|#           86% left . 12 pts under pace         |    | 5 hours [##########|]  100%      |
|# ---------------------------------------------- |    |         Resets in 1h 20m [At limit]|
|# Claude and GPT models                [At limit]|    | Weekly  [#####|----]   52%       |
|# 5 hours   [##########|]  100%                  |    |         Resets in 5d 2h          |
|#           Resets in 1h 20m . Today 18:28       |    |----------------------------------|
|#           At limit                  [At limit] |    | [Unofficial] Updated just now (i)|
|# Weekly    [#####|-----]   52%                  |    +----------------------------------+
|#           Resets in 5d 2h . Wed 14:00          |
|#           48% left . On pace                   |
|# ---------------------------------------------- |
|# [Unofficial] Updated just now      [Details]   |
+-------------------------------------------------+
Missing pool (both densities):  Claude and GPT models        [No reading]
                                5 hours [---------------]     -
                                Weekly  [---------------]     -
```

### 10.3 Usage-only (Grok; API-key owner)

```
COMFORTABLE (Grok)                                     DENSE
+-------------------------------------------------+    +----------------------------------+
|# [mark] Grok                                    |    | o [mark] Grok  #3fa2             |
|#        Local CLI                               |    |                                  |
|#                                                |    | $0.0123  est. API rates [Usage only]|
|# $0.0123   est. API rates       [Usage only]    |    |                                  |
|#                                                |    | (i) Grok does not report plan ...|
|# (i) Grok does not report plan limits. Showing  |    |                                  |
|#     local usage.                               |    | Tokens      14.2k                |
|#                                                |    | Cache read  8.1k                 |
|# Tokens       14.2k                             |    |----------------------------------|
|#              last 24 hours                     |    | [Local] Updated 3m ago      (i)  |
|# Cache read   8.1k                              |    +----------------------------------+
|# ---------------------------------------------- |
|# [Local] Updated 3m ago             [Details]   |
+-------------------------------------------------+

COMFORTABLE (API-key owner, spend rows)                DENSE
+-------------------------------------------------+    +----------------------------------+
|# [mark] OpenRouter                              |    | o [mark] OpenRouter  #7d10       |
|#        API key . pay-as-you-go                 |    |                                  |
|# $1.23     Today . API key spend  [Usage only]  |    | $1.23  Today . API key [Usage only]|
|#                                                |    | (i) No plan limits for API keys..|
|# (i) No plan limits for API keys. Showing usage |    | Today    $1.23                   |
|#     only.                                      |    | 7 days   >= $8.10                |
|# Today      $1.23                               |    | 30 days  $31.40                  |
|#            In 5.9k . Out 8.3k . Cache r 1.2k . |    |----------------------------------|
|#            Cache w 0.4k                        |    | [Recorded by Ptah] Updated 3m (i)|
|# 7 days     >= $8.10                            |    +----------------------------------+
|#            In ...                              |
|# 30 days    $31.40                              |
|#            In ...                              |
|#            >= marks a lower bound ...          |
|# ---------------------------------------------- |
|# [Recorded by Ptah] Updated 3m ago  [Details]   |
+-------------------------------------------------+
```

In the API-key card the Zone 2 figure repeats the Today row. This is the same repetition as a limit card's
number repeating its worst row, and is deliberate (section 2.2).

## 11. What changes versus today, per file

| File | Change |
|---|---|
| `libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.ts` | Template restructured into 4 zones. Header: drop status/usage-only badge (keep `Selected`); drop dense source badge and info icon. New Zone 2 `<ptah-plan-limit-metric>` with the status badge. Usage-only block replaced by `ptah-plan-limit-usage-rows` (reason + rows + spend rows); `<table>` removed. Footer rendered in both densities (dense: source badge, updated text, info icon). `.plan-limit-pools--wide` and the 40rem container query removed; pools always `grid-template-columns: minmax(0,1fr)`. Gaps from section 5.1 (`--ptah-space-3` / `-2`) replace `gap-3`, `gap-2`, `--ptah-gap-group`, `--ptah-gap-field`. `text-sm font-semibold` title stays; `text-[11px]`, `text-sm` cells removed; `.account-chip` font-size `10px` becomes `0.75rem`. Notice moves below the body. Header and footer `min-height` (section 5.2). |
| `.../plan-limit-metric.component.ts` (NEW, `ptah-plan-limit-metric`) | Inputs `primary: PlanLimitPrimaryVm`, `status: LimitBadgeVm \| null`, `density`. Number `text-2xl font-semibold leading-8 tabular-nums`; caption; badge. `data-testid="plan-limit-primary"`, `plan-limit-primary-value`, `plan-limit-primary-caption`. |
| `.../plan-limit-usage-rows.component.ts` (NEW, `ptah-plan-limit-usage-rows`) | Reason sentence, usage cells as rows, spend rows (`dl`), spend note. Dense variant per section 8. Holds the testids `plan-limit-usage-only`, `plan-limit-spend*`. |
| `.../plan-limit-pool.component.ts` | Heading: `text-xs font-semibold` sentence case (drop `text-[11px] font-medium uppercase tracking-wide`). Gap between heading and rows = row gap token. Empty text `text-[11px]` becomes `text-xs`. Active pool 2 px accent rule and 0.5rem padding kept. |
| `.../plan-limit-row.component.ts` | Grid `6rem minmax(0,1fr) 3rem` / `4.75rem minmax(0,1fr) 3rem`; `row-gap: var(--ptah-space-1)`. Label `text-xs font-normal`. Value `text-xs font-semibold`, shows percent or `-` (section 6.2). Lines 2/3 `text-[11px]` become `text-xs leading-4`. `[class.text-warning]="paceWarn()"` and `paceWarn` removed. Line 3 starts with `amountText` when present. Placeholder track gains the edge shadow. Dense line: `Resets in ...` and badges only; `% left` + pace to tooltip (`denseTitle`). |
| `.../plan-limit-badge.component.ts` | `:host { --ptah-text-caption-size: 0.75rem; --ptah-text-caption-weight: 600; }`. No template change. |
| `.../plan-limit-card.types.ts` | Add `PlanLimitPrimaryVm { value, caption, muted, title, ariaText }`; `PlanLimitCardVm.primary: PlanLimitPrimaryVm`; remove `wide`. Usage cells lose the promoted cell by adapter, no type change. `PlanLimitSpendRow` gains nothing; meta string composed in the component. |
| `libs/shared/src/lib/utils/plan-limits/limits-view.ts` | Add `LimitRowVm.amountText: string \| null`; export `pickPrimaryRow(pools)` and `buildLimitPrimary(pools)` (pure, no clock). `valueText` for amount windows becomes the percent; amount text goes to `amountText`. |
| `libs/frontend/dashboard/.../plan-limits/plan-limits-panel.component.ts` | Remove `.plan-limit-card--wide` rule, the `@container (min-width: 44rem)` block and `[class.plan-limit-card--wide]`. Keep `repeat(auto-fill, minmax(min(20rem,100%),1fr))` and `gap: var(--ptah-gap-field)`. Skeleton card: header block, one 2rem block, 3 lines (matches Zone 1-3). Compact chip and `Without usage readings` heading: `text-xs font-semibold` kept (already scale). |
| `libs/frontend/dashboard/.../provider-limit-card.view-model.ts` | Remove `wide: pooled && pools.length > 1` (`:598`) and `wide: false` (`:496`). Add `primary` for limit cards (shared helper) and for usage-only / API-key / spend cases (section 2.2 table). When a cell is promoted, omit it from `cells`. Keep `summary` for the dense tooltip. |
| `libs/frontend/chat-ui/.../plan-limits/provider-lane-limit-tile.component.ts` | Wrapper `.plan-limit-block` untouched (S2451). Fallback `.provider-card` path adopts type scale only: `text-[11px]` to `text-xs`, `text-[10.5px] font-medium uppercase tracking-wide` group heading to `text-xs font-semibold`, `leading-[18px]` to `leading-4`, `track="thin"` to default `sm`. Its structure is not unified (Open Question Q1). Extra tiles `text-[11px]` to `text-xs`. |
| `libs/frontend/chat-ui/.../plan-limits/provider-limit-card-vm.ts` | Build `primary` and drop `wide` for the dense card VM; same shared helper. |
| `libs/frontend/chat-ui/.../plan-limits/plan-limit-tile.component.ts` | Inspector variant: bar `size="md"` to `sm`; `text-[11px]`, `text-[10px]` to `text-xs`; value `text-xs font-semibold` kept; label `text-xs` kept. |
| `libs/frontend/chat-ui/.../plan-limits/stats-tile.styles.ts`, `lane-usage-tile.component.ts`, `lane-subtotal-tile.component.ts`, `lane-detail.ts` | Replace `text-[10px]`, `text-[10.5px]`, `text-[11.5px]` with `text-xs` (lane name `font-semibold`). Chip borders and colours unchanged. |

## 12. Blast radius

Source: all files in section 11, plus the `ui` barrel (`libs/frontend/ui/src/index.ts` and
`plan-limits/index.ts`) for the two new components.

Specs that must change (they assert removed classes, ids or structure):

| Spec | Why |
|---|---|
| `libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.spec.ts` | header badge placement (`plan-limit-header-badges`, `plan-limit-status` now in Zone 2); spend `table`, `td` queries; dense footer; `wide` |
| `libs/frontend/dashboard/.../plan-limits/plan-limits-panel.component.spec.ts` | `plan-limit-card--wide` class, usage-only layout |
| `libs/frontend/dashboard/.../plan-limits/provider-limit-card.view-model.spec.ts` | `wide`, `primary`, promoted cell removed from `cells`, amount `valueText` |
| `libs/shared/src/lib/utils/plan-limits/limits-view.spec.ts` | `amountText`, `pickPrimaryRow`, `buildLimitPrimary` (ties, nulls, amount windows, aged) |
| `libs/frontend/chat-ui/.../plan-limits/provider-lane-limit-tile.component.spec.ts` | `wide: false` literal (`:115`), status badge location |
| `libs/frontend/chat-ui/.../plan-limits/provider-limit-card-vm.spec.ts` | `primary`, no `wide` |
| `libs/frontend/chat-ui/.../plan-limits/plan-limit-tile.component.spec.ts` | `plan-limit-status` assertions, bar size |
| `libs/frontend/chat-ui/.../plan-limits/lane-subtotal-tile.component.spec.ts` (`:60`, `:100`), `lane-usage-tile.component.spec.ts` (`:586`, `:590`, `:674`, `:676`, `:717`) | assert `text-[10.5px]` / `text-[11.5px]` class names |
| `libs/frontend/chat-ui/.../inspector-stats/inspector-limits-lanes.component.spec.ts` (`:174`) | `plan-limit-status` text `At limit` (still present; re-check location) |
| `libs/frontend/webview-e2e-harness/.../plan-limits/plan-limits.fixtures.ts`, `plan-limits-visual.e2e.spec.ts` | add fixtures: usage-only, API-key spend, Antigravity missing pool, no-percent card; recapture 280/360/440 x 2 themes; every `plan-limit-card` locator unchanged |

New specs: `plan-limit-metric.component.spec.ts`, `plan-limit-usage-rows.component.spec.ts`, a contrast spec
extension (both themes, pairs of section 7), and a lint-style test that greps the three plan-limit dirs for
forbidden classes (`text-[`, `font-medium`, `uppercase`, `tracking-wide`, `text-warning`).

Not touched: S2451 CSS block, `ILL` (`inspector-limits-lanes.component.ts`) template, `ptah-meter`, `ptah-ring`,
`ptah-badge.css`, any token file (except the conditional dark track alpha in section 7).

## 13. Decisions

| # | Decision | Alternative | Why |
|---|---|---|---|
| D1 | Primary metric = worst percent USED | remaining | bar and thresholds are used-based; one direction; remaining stays as muted text |
| D2 | Plain number, no ring | `ptah-ring` `md` with centre text | duplicate encoding; ring text adds a 4th size; S2402 removed the ring for the same reason |
| D3 | Sizes 24 / 14 / 12, weights 600 / 400 | 20 / 14 / 12; or keep 11 px meta | 11 px vs 12 px is the visible noise that was reported; 24 px gives a 2x step over row values; one metric size in both densities because the anchor must not shrink |
| D4 | Badge size/weight via scoped re-point of two existing caption tokens | fork `ptahBadge`; accept 11 px / 500 as an exception | no new token, no global change; fallback documented in section 4.1 |
| D5 | Status badge moves from header to Zone 2 | keep in header | header overflows at 280 px; the badge describes the number |
| D6 | Spend table becomes rows | keep table; Details popover | section 1.3 |
| D7 | Remove `plan-limit-card--wide`; two pools stack at equal width | keep `span 2`; side by side at wide container | equal widths keep bars on one scan column and the auto-fill grid free of holes; `span 2` made one card 2x its neighbours and changed Zone alignment; cost is a taller Antigravity card (about 1.4x), absorbed by `h-full` stretch and bottom-anchored footers |
| D8 | Pace text no longer turns `text-warning` | keep for near-limit | two text colours only; near-limit is already a badge plus an amber bar |
| D9 | `barRole` left as is (`meter` / `progressbar`) | unify to `meter` | out of scope, test-risky; reversible |
| D10 | Column 3 fixed `3rem`; amounts move to `amountText` | `auto` column | an `auto` column shifts one row's bar relative to its siblings |
| D11 | Notice moves below the body | keep above | keeps header/metric/bars at fixed Y; the notice stays full-contrast text with an icon |
| D12 | Dense row drops `% left` and pace from visible text | keep and wrap | at 280 px wrapping makes row heights vary; both remain in the tooltip and `ariaLabel` |
| D13 | Dense gets a real footer | keep footer folded into header | header room; same four zones in both densities |

## 14. Open questions

| # | Question | Recommendation |
|---|---|---|
| Q1 | Should the `.provider-card` fallback path (no card VM) be retired and rendered by `ptah-plan-limit-card`, so every provider has one anatomy? Today it only gets the type scale. | Yes, as a follow-up task; it needs `buildProviderLimitCard` to accept lane tiles without a card VM. |
| Q2 | Glass contrast of the Zone 2 number and tracks is unmeasured (inherits S2451 section (b)). | Include in the S2451 Electron measurement pass; no remediation planned until measured. |
| Q3 | Does review accept the scoped caption-token override on the badge (D4)? | Accept; otherwise ship 11 px / 500 as the single documented exception. |
| Q4 | `error` fill vs dark track about 2.4:1 (section 7). Raise the dark track alpha, or accept given text and badge redundancy? | Measure first with the contrast spec; raise `--ptah-meter-track` dark alpha only if a sub-100% error fill can occur. |
| Q5 | Prototype and Gate 1.7: none produced; this task asked for a specification only. | Coordinator runs Gate 1.7 on the section 10 wireframes, or waives it explicitly, before implementation. |
