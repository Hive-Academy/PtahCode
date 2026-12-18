# Code-Logic Review — TASK_2026_2482 (plan-limit ring gauge / worst-window redesign)

Reviewer: claude-family (cross-family review of a codex implementation). Read-only review of the
uncommitted working tree on `feat/plan-limits-ring-gauge-redesign`. No check was re-run: the
findings below come from reading the source and tracing data through
`limits-view.ts`, `limit-primary.ts`, `owner-limit-hit.ts` and both host view-models.

## Verdict: REVISE

Two Serious findings: the rail headline row lost the pool name of its figure, and the notice
de-duplication moves a full-text notice into a clamped paragraph. Neither is caught by type,
lint or unit checks. All ten requested checks are covered below. Most of them pass.

---

## Findings

### 1. Serious — rail headline row drops the pool name of the figure it shows
`libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.ts:188-196`,
`:361-366` (`showMetric()` is `false` for every dense card with pools).

Before this change, the dense card showed `plan-limit-metric`, and its caption came from
`buildLimitPrimary` → `withPoolName` (`limit-primary.ts:199-208`). On a multi-pool card the
caption named the pool, for example "36% · used · Weekly · Gemini". The chat-ui builder keeps
that name on purpose (`provider-limit-card-vm.ts:149-158`: "Dropping the name there put a
percentage beside the wrong heading").

Now the dense card hides the metric and shows one `ptah-plan-limit-row`. That row prints only
`r.label`. `limitRowLabel` (`limits-view.ts:268-279`) removes the group prefix, so the label is
"Weekly" or "5 hours" with no pool. The pool name stays in `ariaLabel` (`limits-view.ts:339`)
and in the `denseDetails` tooltip only. A sighted user cannot see the pool.

This combines badly with `[statusOverride]="c.status"`. `limitsHeadline` reports the pool in
use, but `pickPrimaryRow` falls back to every pool when the pool in use has no measured row
(`limit-primary.ts:75-82`). Example: Antigravity, "Claude and GPT" pool in use and exhausted
with no reading, "Gemini" Weekly at 30%. The collapsed rail now reads
`Weekly ▬▬ 30% [Claude and GPT at limit]`, and nothing on screen says that the 30% is Gemini.
The comment in `limit-primary.ts:66-69` says that `limitsHeadline` "returns no badge in that
case". That is not true for an exhausted-without-reading row: `poolWorst` sees `limit-reached`
and `stateBadge` returns the named badge.

The same loss applies to the caption "At limit · Weekly · <pool>" when `c.primary.value` is
`—`. The row then prints a bare `—` (from `valueOverride`) next to a full red bar.

Fix direction (not applied): when `c.pools.length > 1`, show the pool short label in the
headline row label, or show `c.primary.caption` as a second line under the headline row.

### 2. Serious — notice de-duplication hides full text behind a line clamp
`plan-limit-card.component.ts:231` (`@if (c.notice && c.notice !== c.usageOnly?.reason)`) and
`plan-limit-usage-rows.component.ts:90-97` (`line-clamp-2` comfortable, `line-clamp-3` dense).

Before this change, the notice paragraph showed the full text with `break-words`. Now, when
the notice is equal to the usage reason, the card hides the notice. The only remaining copy is
the reason span, which is clamped (2 lines in Analytics, 3 lines in the rail). The full text is
available only in a `title` attribute, and a touch or keyboard user cannot get to it. The chat-ui
builder sets `notice` to that reason on purpose
(`provider-limit-card-vm.ts:210-215`: "Keep specific reasons such as Grok's API-key quota
limitation visible on the card"). The API-key reasons in
`provider-limit-card.view-model.ts:431-447` are two or three sentences. In a ~270 px Analytics
card or a 300 px rail these sentences go past 2 or 3 lines.

This also does not meet check 4 ("no truncate/clamp in dense mode"): `line-clamp-1` became
`line-clamp-3`, which is still a clamp.

Fix direction: remove the clamp when the notice is hidden in favor of the reason, or keep the
notice and hide the reason instead.

### 3. Minor — usage-tile vs. no-source branch uses `primary` fields, not owner evidence
`plan-limit-card.component.ts:353-360` (`hasRealUsageEvidence`, `quiet`).

The branch uses `primary.muted`, `spendRows` and `cells`. No real usage is hidden. A promoted
"$0.04" or "20.9k tokens" has `muted: false` (`provider-limit-card-vm.ts:165-168`,
`provider-limit-card.view-model.ts:397`), so it gets the quiet tile with its metric. A live hit
is `c.status`, and it always shows in the header (`headerStatus()` → `statusBadge()`). Check 1
passes for "data is never hidden".

But an API-key owner with `readApiSpend` state `unavailable` or `no-spend`
(`provider-limit-card.view-model.ts:431-450`) has a muted primary, no cells and no spend rows.
It gets the same plain treatment as Grok (`no-usage-source`). `parity-inventory.md` (usage-only
row) says that such an owner "renders the usage-only tile even when its cells are temporarily
empty", and that the branch must come from `apiConnection`/legacy spend. The design spec
(§1 table, `hasRealUsageEvidence = !p.muted`) chose the other rule. The two documents conflict.
The user or the architect must choose one rule. The code follows the design spec, plus an
extension for cells and spend rows.

### 4. Minor — a ring can show a red ring with no status word
`plan-limit-badge.component.ts:100-106` (`statusBadgeFor`).

`toneForPercent` (`limits-view.ts:281-285`) gives `tone: 'err'` for percent ≥ 100 in a state
other than `limit-reached`, `near-limit` or `ok` (for example `estimate-only` at 100%). That
row has `badges: []`, is not `warn`, not `ok`, and usually not stale, so `statusBadgeFor`
returns `null`. The ring is red with no icon and no word. This is a "never color alone" gap.
The same function gives "Near limit" to a stale `warn` row, so the stale cue is lost on that
row. Rings also do not apply `r.dimmed` or `r.stripes`, so an aged or estimated window has no
visual cue on the ring itself. The "Estimated ·" prefix shows only after the user opens the
detail.

### 5. Minor — ring fill uses `measuredPercent`, the bar uses `percent`
`plan-limit-ring-row.component.ts:71`.

For a `limit-reached` window that measured 60%, the ring is 60% full and red, with "At limit".
The bar layout and the rail show a full bar for the same window (`percent` = 100,
`limits-view.ts:452-457`). `pickFromPools` ranks by the bar fill on purpose
(`limit-primary.ts:100-105`). The two layouts disagree about the same window. This is
acceptable only if the design intends it. The spec text does not say so.

### 6. Minor — ring sparkline label is not guarded or rounded
`plan-limit-ring-row.component.ts:55-57`.

`history[history.length - 1]` is not rounded and is not guarded for an empty array. An empty
`history` gives "latest undefined%". A fractional value gives "latest 62.333%".
`plan-limit-row.component.ts:284-288` already does this correctly (`Math.round`, `'unknown'`).
Use the same logic here.

### 7. Minor — ring detail disclosure can open an empty region
`plan-limit-ring-row.component.ts:41-60`.

`LimitRowVm.detail` can be `''` (`limits-view.ts` doc: "Empty when the row has nothing more to
say"). The button still toggles and opens an empty `<div>`, with no sparkline when `history` is
null. The bar row gates its button with `@if (r.detail && !dense())`. The accessible name is
never empty: `resetSpan`/`resetRelative` are `string | null` and never `''`
(`limits-format.ts:123-141`), and `?? 'Reset time unknown'` covers `null`. Check 3 passes.

### 8. Minor — remaining truncation on dense paths
- `plan-limit-metric.component.ts:48`: the caption is `truncate` at every density. The rail
  still shows the metric for usage-only cards with evidence and for the rail-empty case.
- `plan-limit-pool.component.ts:86`: the folded "n windows with no reading" button is
  `truncate` in the expanded rail. The names stay reachable through the toggle.
- `plan-limit-usage-rows.component.ts:105,140`: the cell and spend-row `dt` labels in a 4.75 rem
  column are `truncate`.

The row, the pool heading, the card title, the account line and the dense footer were changed
correctly to `break-words`.

### 9. Minor — dense at-limit edge shifts that row's columns
`plan-limit-row.component.ts:111-114`.

The selector checks the row's own `data-state` (`:136`). It tints only the exhausted row, never
a healthy sibling, and `statusOverride` cannot change it. Check 9 passes for "applies only to
that row". But the added `padding-left` plus border moves the label, bar and status columns of
that one row by about 0.5 rem + 1 px. The expanded rail then loses column alignment with its
sibling rows. Use `box-shadow: inset` or a negative margin to keep the grid in line.

### 10. Minor — dense no-primary fallback prints the card title as a window label
`plan-limit-card.component.ts:197-207`.

When `pickPrimaryRow` returns `null`, the fallback row's first column is `c.title`. That
repeats the provider name from the header line directly above it. The no-reading text is
correct: "—" plus `c.primary?.caption ?? 'No reading'`, an `aria-label` that falls back to
"No reading", and `c.status` in its own slot. Check 5 passes for the null-primary case.

### 11. Minor — duplicate test ids in the quiet tile
`plan-limit-card.component.ts:162-166` and `plan-limit-metric.component.ts:37,57`. In the quiet
state, `headerStatus()` returns `USAGE_ONLY_BADGE` and the metric also renders. The card then
holds two `data-testid="plan-limit-primary"` and possibly two `data-testid="plan-limit-status"`
elements. A spec or e2e test that queries one element can select the wrong one.

---

## Requested checks — results

| # | Check | Result |
|---|-------|--------|
| 1 | Real usage never hidden; branch from evidence | Pass for "never hidden". The branch uses `primary`/cells/spend rows, not owner evidence (Finding 3). |
| 2 | `stale` optional, guarded, not on the wire | Pass. `readonly stale?: boolean` (`limits-view.ts:149`). Every read is a truthiness test (`plan-limit-badge.component.ts:104-105`). `emptyRow` omits it. `LimitRowVm` has no consumer outside `plan-limits/` and the `utils/index.ts` barrel, and no RPC or storage type. |
| 3 | Ring detail button name never empty | Pass (Finding 7). |
| 4 | No dense truncation at 300–560 px | Partial. The row, header and footer are fixed. A clamp and some `truncate` remain (Findings 2, 8). |
| 5 | "All windows (n)" count and null-primary fallback | Pass. `windowCount` skips `missing` pools and placeholders, and counts a fully unread pool as 1. The button and `aria-controls` target use the same `windowCount() > 0` gate. `.plan-limit-pools[hidden]` correctly overrides `display: grid`. When every pool is missing, the pool "No reading" badges are not reachable in the rail, but the headline already says "No reading". |
| 6 | No status inherited across pools or rings | Pass for rings and expanded rail rows: each uses `statusBadgeFor(row)`. The headline row uses `c.status` by design, which is the case in Finding 1. |
| 7 | Grok: no percentage, no private endpoint | Pass by construction. A usage-only card has `pools: []`, so no ring, row or bar renders. The metric shows only a host-built `primary` ("—", cost or tokens). The UI and the view-models make no network call. |
| 8 | Selected marker, stale/last-known, grouped pools | Pass. `c.selected && !dense()` is kept (`:159`). The last-known status goes to the header when the metric is hidden. Pools sit side by side through `.plan-limit-pools--rings`, and the stacked divider is scoped to bars. |
| 9 | Badge and reset together; limit-reached edge scoped | Pass. With `adjacentStatus` set, `@if (!status() \|\| (adjacentStatus() && r.resetSpan))` renders both. The badge is not compact. Bars mode keeps the old either/or. The column shift is in Finding 9. |
| 10 | General logic, ARIA | Pass except for Findings 6 and 7. `aria-expanded`/`aria-controls` refer to ids that exist when the controlled region is open (row, ring, pool names, card disclosure). The comfortable row now renders `badges[0]` instead of `@for` over all badges. This is equal in behavior because `buildRow` creates at most one badge (`limits-view.ts:481-483`). |

## Rail host

`provider-lane-limit-tile.component.ts:26` binds only `[vm]` and `density="dense"`. `layout`
keeps its default `'bars'`, and `rings()` is `false` for dense in all cases. The host compiles
and behaves correctly with the changed card. Finding 1 and Finding 2 are the only visible
behavior changes in this host.
