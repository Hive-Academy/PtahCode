# TASK_2026_2460_0bf2 — coordinator decisions

Decisions D1-D13 of `design-spec.md` section 13 are accepted as written. The entries below answer
the open questions of section 14 and record the coordinator's own calls.

## C1 — Q5, prototype and Gate 1.7: waived

No interactive prototype is produced. The wireframes of section 10 are complete, and the
`plan-limits-visual` harness renders the real Electron bundle at 280, 360 and 440 px in both
themes. The baseline capture already exists in `screenshots/before/` (60 files), so the
before-and-after comparison replaces the prototype gate. The visual review runs on those
captures.

## C2 — Q1, the `.provider-card` fallback: retire it in this task, not later

The user's first reported problem is that the cards of different providers are not alike. The
fallback path in `provider-lane-limit-tile.component.ts` is the largest structural divergence
that remains: inside one rail, a provider with a card view model renders the shared card, and a
provider without one renders a hand-written four-column grid with its own account chip, its own
badges and its own reset column.

`providerLimitCardVm` already accepts `snapshot: null`, so the adapter can build a card view
model for every provider. Retire the fallback and delete the `.provider-card` template branch.

Fallback if that proves unsafe: keep the branch, apply the type scale only (section 11), and move
the retirement to a follow-up task. Record the reason in the batch report.

## C3 — Q3, scoped caption-token override on the badge: accepted

`PlanLimitBadgeComponent` re-points `--ptah-text-caption-size` and `--ptah-text-caption-weight`
on its own `:host`. The badge has no descendant that reads those tokens for another purpose, so
the blast radius is the badge itself. This is the intended use of a scoped custom property, and
it adds no token and no global change.

## C4 — Q4, bar fill against the dark track: MEASURED, see `contrast-measurements.md`

Resolved. The measurement was taken from the rendered bundle, not from the token sources,
because the track is a `color-mix` whose real color depends on its surface.

The hand-calculated `error` concern was wrong: a reached limit fills the bar completely, so that
fill never meets a track. It measures 4.65:1 in dark and 5.56:1 in light.

The real sub-3:1 pair is `success` against the dark track at 2.85:1. It is pre-existing: the same
two colors measure 2.85:1 in the baseline capture taken before any change in this task.

No token is changed here. `--ptah-meter-track` is global and `ptah-meter` is used product-wide,
so a change affects surfaces this task has not measured. The candidate fix named earlier, raising
the dark track alpha, would move the track toward the green fill and make this pair worse. A
follow-up task should measure the track against every tone and surface and choose one value.

## C10 — The rail section headings stay as they are

Batch 2B flagged `text-[10.5px] font-semibold uppercase` on the "PLAN LIMITS" heading of
`inspector-limits-lanes.component.ts`. Five rail section headings share that exact class string.

Leave all five. They are a rail-wide section-label system one level above card content, and an
uppercase micro-label over a group is a consistent, legitimate pattern. Changing only the
plan-limits one would make the rail less consistent, which is the opposite of this task's goal,
and changing all five would reach sections this task does not own.

## C5 — Q2, glass contrast: out of scope

It stays unmeasured and is inherited from TASK_2026_2451_91e5. No remediation in this task.

## C6 — The ring gauge: not used, against the user's suggestion

The user's brief proposed a radial gauge for the primary window, with the condition "only where
it adds meaning". Decision D2 declines it, because the worst window always also renders as a row
with a bar, so a ring would encode the same percent twice and would add a fourth type size. The
primary metric is a 24 px number instead. The sparkline stays where history data exists.

Report this to the user. It is the one point where the delivered design departs from a specific
suggestion in the request.

## C8 — The italic unofficial-source chip stays

`stats-tile.styles.ts` renders a source chip of an unofficial or estimated source in italic. The
type scale of section 4 names sizes, weights and colors; it does not rule on italic.

Keep the italic. It is a semantic cue that separates an unofficial reading from an official one,
and the design spec's own principle is that color must never carry meaning alone. Removing it
would delete information, which is the opposite of the task. It is one style axis, used for one
meaning, and it does not compete with the size and weight scale.

## C9 — The shared chip constant grows from 10 px to 12 px across the whole rail

`CHIP_BASE` and `sourceChipClass` in `stats-tile.styles.ts` are shared. Moving them onto the
scale also changes `plan-window-detail.component.ts` and `session-stats-summary.component.ts`.

Accepted. Every consumer is inside the chat inspector rail, which the user named as in scope, and
one chip size across that rail is the point of the change. The batch 3 visual review must confirm
that the larger chip does not crowd the session stats summary at the 280 px rail width. If it
does, the remedy is a smaller chip padding, not a return to a fourth type size.

## C7 — Batches

Batch 1 runs two file-disjoint lanes in parallel.

| Lane | Files | Depends on |
|---|---|---|
| 1A | `libs/shared/.../limits-view.ts`, `plan-limit-card.types.ts`, the two new `ui` components, barrels | none |
| 1B | chat-ui type-scale sweep: `stats-tile.styles.ts`, `lane-usage-tile`, `lane-subtotal-tile`, `lane-detail.ts`, `plan-limit-tile.component.ts` | none |
| 2 | `plan-limit-card/pool/row/badge`, dashboard panel and view model, chat-ui adapters, fallback retirement (C2) | 1A |
| 3 | harness fixtures and scenario, contrast spec, forbidden-class guard, capture, visual review | 2 |

## C11 — Second design pass: one line per window row

The user reviewed the first Analytics capture and asked for a second pass in the same pull
request. The card was consistent but still too dense. These decisions carry out the five points
of that review; everything in the approved spec that they do not contradict stays.

### C11.1 — The row is one line of four fixed columns

`label | bar | percent | status`. Column 1, 3 and 4 are fixed widths, so the bars and the numbers
of sibling cards keep one scan column. The status column carries a short reset, "resets in 3h" on
a card and "3h" at the rail, from the new `resetSpan` field. One unit only, never "3h 0m".

Everything the line drops goes into the new `LimitRowVm.detail`: the amount, the share left, the
pace, the projected limit, the exact reset instant, the observation age and the words of the
badges the row no longer prints. The status control shows that string as a tooltip, reveals it in
the Details line under the row, and names it as its `aria-label`. The meter keeps the whole
sentence in its accessible name, as before. No fact is lost.

### C11.2 — One row badge, "At limit"

Near limit reads from the bar tone and the percent beside it. The "No reading", "Reset passed",
"Stale" and deviating-source badges leave the row and keep their words in `detail`. The user named
three badges to remove; "Stale" and the source badge go with them, because the point of the change
is that a row carries one mark at most, not three.

### C11.3 — Windows with no bar fold into one line

`buildLimitPools` now returns `readableRows` and an `unreadable` summary beside the full `rows`
list. A row with no percent draws no bar, no dash and no sentence of its own; the pool states "2
windows with no reading" and names each window in the tooltip of that line. A disabled window
counts in a second clause, "1 not applied right now", because folding it under "no reading" would
be false.

`rows` keeps every window, so `pickPrimaryRow`, `poolWorst` and `limitsHeadline` still see the
whole set.

### C11.4 — The bar grows to 8 px, the rhythm stays on one token

The comfortable meter moves from `size="sm"` (6 px) to `size="md"` (8 px); the rail keeps 6 px, so
the dense card stays the more compact of the two.

The gaps stay at `--ptah-space-3` on a card and `--ptah-space-2` at the rail. One token still
covers card, body, pool and row-to-row spacing, which is what keeps every row of every card on one
pitch. The rhythm improves because the rows are one line: the pitch was a 48 px row with a 12 px
gap, and it is now a 24 px row with the same gap, so the share of white space per row doubles. A
larger row gap alone would have broken the single-token rule for a smaller gain.

### C11.5 — The API-key card states today's spend once

`apiKeyUsageOnly` promotes the "Today" period into the metric and lists only the longer periods as
spend rows, the same promotion rule the local-usage cards already use. The `≥` lower-bound marker
is no longer baked into the metric string: `PlanLimitPrimaryVm.lowerBound` carries it, and the
metric renders the glyph `aria-hidden` beside an `sr-only` "at least", as the spend rows do. The
sentence that explains the marker stays on the card whenever any period carries one, including the
promoted one.

### C11.6 — The sparkline moves into the Details disclosure

A one-line row has no slot for a chart. The history still renders, inside the disclosure, with the
same three-point minimum. Hiding it behind one click is better than dropping it or letting it set
the row height.

### C11.7 — The percent cell is the one disclosure trigger

The first draft put the trigger on the status cell. A row at its limit fills that cell with the
"At limit" badge, so the row lost every way to reach its detail. The trigger moves to the percent
cell, which every row has, so each row carries exactly one control and the badge stays a label.

### C11.8 — The folded line keeps the reset it knows

`unreadableReason` returns the row's own `detail`, and `detail` lists the notes first, so a window
whose reading is missing still names its reset instant in the tooltip of the folded line. The
windows join with " | ", because each window's own text already joins with " · ".

The folded line is also a button. A tap prints the window names below it, so a touch user without
a hover tooltip reads the same text.

### C11.9 — The metric reads the pool in use

`pickPrimaryRow` first searches the pools marked active, and falls back to every pool when the
active pools read nothing. Before, a card whose active pool reads 12% could show 94% from a pool
it does not use. The fallback keeps the Antigravity card's figure, whose only active pool is not
confirmed; `limitsHeadline` prints no badge in that case, so the figure stays unlabelled.

### C11.10 — The dense caption keeps the pool name

`densePrimary` no longer strips the pool name from the caption. The rail has the room for
"used · Weekly · Opus" at 440 px and truncates it at 280 px, which is better than naming no window
at all.

### C11.11 — The disclosure names itself with the figure it prints

The control's accessible name was the row label and the whole detail. A
voice-control user could not name the control by the percentage printed on it, and
a focused button never announced its own value. The name is now "94%, 5 hours".
The detail is the control's description instead: `ptahTooltip` attaches it while
the button has focus, and the disclosure prints it on activation.

### C11.12 — The exhaustion fallback belongs to the card, not to a pool

`pickFromPools` now returns the measured candidate and the exhausted candidate
apart. `pickPrimaryRow` takes the measured row of the pool in use, then the
measured row of any pool, and only then an exhausted row. Before, an exhausted
window of the pool in use ended the search and turned the metric into a dash
while another pool held a measured percentage.

The caption of an exhausted fallback now names its pool whenever the card shows
more pools, the same rule the measured caption follows. Two pools can both hold a
Weekly window, so "At limit · Weekly" alone does not say which one.

### C11.13 — The promoted spend keeps its pricing sentence

`costTitle` explains why a figure is a lower bound: how many requests had no
known price, or that cache writes are not priced. The body renders it in the
`title` of each spend row it keeps, so promoting Today into the metric dropped
Today's sentence. It is now a `today-cost` entry of the card details, beside the
`today-tokens` entry.

### C11.14 — An unknown reset keeps its reason in the detail

A measured window can report utilization and no reset instant at all; Claude sends
`resets_at: null` after an idle spell. The one-line row leaves the status column
empty there by design, and the detail named no reason, so the state read as a
missing value. Before the window moved onto one line, the row printed the
fallback "Reset time unknown" on its reset line.

`buildRow` now adds that sentence to `detail` when the row is measured, its reset
has not passed, and no instant is known. A row with no reading keeps "No reading"
alone, and a passed reset keeps "Reset passed", the two states the old fallback
also left out. Three tests in `limits-view.spec.ts` hold the three branches.

The detail is tooltip and Details-line text, so no capture changes: every measured
window of the harness fixtures sets `resetsAt`, and the one window without a reset
instant also has no reading.

### C11.15 — A reached window states its limit, never a lower reading

The review round on `b8b3753301` raised a Major finding: the headline ranked the
bar fill, which a reached window carries in full whatever it measured, so a
window reported as exhausted at a measured 60% headed a card that also held a
100% reading, and the card then printed "60% used".

The ranking stays as C11.12 and the earlier dispute recorded it: a window the
provider reports as exhausted is the worst state a card can report, so it heads
the card ahead of every measured percentage. Ranking by the reading would let a
96% window outrank a window already out of quota.

What changes is the figure. `LimitRowVm.measuredPercent` now carries the reading
apart from the bar fill, and `buildLimitPrimary` prints `—` with
"At limit · {label}" when a reached row's own reading stops short of the limit.
That is the answer the spec already gave a reached window with no reading at
all, so the headline never states a percentage lower than the card's worst
state. The row keeps its own percent in its value column, and a reached window
that did read 100% still prints "100% used".

No capture changes: the only limit-reached window of the harness fixtures
measures 100%, so the metric text is identical in every scenario.

### C11.16 — The headline badge names the pool it reports

The review round on `1286a869f9` raised a Major finding: with a pool in use, the
headline badge reports that pool alone, while the metric beside it can come from
another pool. An Antigravity card could read "36% used · Weekly · Gemini" beside a
bare "At limit" that belongs to the Claude and GPT pool, and nothing in the
headline said which pool was out of quota.

`limitsHeadline` now gives the badge the name of the pool in use whenever the card
shows another headed pool: "Claude and GPT at limit", with the title "The Claude
and GPT pool reached its limit; other pools are still available." (or "other pools
have no reading"). The name is dropped when every other pool holds the same state,
because the provider as a whole is in it then, and when more than one pool is
active, because one name would not describe both. That is the rule the pooled
branch without an active pool already followed, so both branches now read alike.

No capture changes: `MODEL_POOLS` holds pools for Antigravity only, and no harness
fixture renders an Antigravity card, so every scenario keeps the unnamed badge of
a single-pool provider.
