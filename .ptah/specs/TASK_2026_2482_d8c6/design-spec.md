# Design spec — Plan-limit card redesign

Two surfaces, two approved mockup variations:

- **Analytics page "Plan limits" grid** (`libs/frontend/dashboard/.../plan-limits-panel.component.ts`)
  → **Variation B, ring gauge**: one arc per window, percent shown once in its center.
- **Stats sidebar / inspector rail** (`libs/frontend/chat-ui/.../provider-lane-limit-tile.component.ts`)
  → **Variation C, worst-window headline + collapsible "All windows"**: one row per provider,
  the worst window as a headline bar, the rest behind a disclosure.

Both surfaces keep rendering through the **same shared component**,
`libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.ts` (`ptah-plan-limit-card`),
exactly as today — only its internals grow a `layout` axis (`'bars' | 'rings'`) and a rail
disclosure. `PlanLimitCardVm` (`plan-limit-card.types.ts`), the RPC that fills it, and every id
stay untouched (see §5).

Mockups read in full, including their rationale comments, for this spec:
`.claude-worktrees/plan-limit-card-variations/.ptah/specs/DESIGN_plan-limit-cards/variation-b-ring-gauge.html`
and `variation-c-worst-window-detail.html`. Screenshots reviewed (both themes):
`b-ring-gauge-1.png`/`-2.png`, `c-worst-window-detail-1.png`/`-2.png`.

## 0. Status/tone logic reused, not redefined

`toneForPercent` in `libs/shared/src/lib/utils/plan-limits/limits-view.ts` (§~269) is the single
source of truth: `percent >= 100 → 'err'`, `percent >= NEAR_LIMIT_PERCENT (90) → 'warn'`, else
`'ok'`. It already runs on every `LimitRowVm.tone`. Every new ring/row in this spec reads
`row.tone` directly — **never** `ptah-ring`'s own `tone="auto"` behaviour, which maps the "below
90%" case to `gold`, not `ok` (see `resolveInk` in `chart-geometry.ts`). Passing the literal
`'ok' | 'warn' | 'err'` is what makes the ring render green/amber/red exactly like the approved
mockup's legend (`OK` green, `Near limit` amber, `At limit` red), and is also what fixes mockup
defect 1 (Codex 71% must render `ok`, not amber — 71 < 90).

Trust badges (`Official`/`Unofficial`) already come from `sourceBadge(source)` /
`SOURCE_BADGES` in `libs/shared/src/lib/utils/plan-limits/limit-badges.ts`, keyed off the real
`PlanLimitSource` the provider adapter reports (`provider-api` → Official, `provider-unofficial`
→ Unofficial). The mockup's "Kimi Unofficial" label was the only mockup authoring error (Kimi's
real source is `provider-api` → Official). "Claude Official" was never wrong — Claude's reader
also sets `provider-api` (`claude-plan-usage.reader.ts:359`) — so nothing here corrects that
pairing, only Kimi's. Nothing in the codebase needs to change for this defect; implementers must
call `sourceBadge()`/the existing host adapters and never hardcode a trust label per provider
name.

### 0.1 Status badge resolution (shared logic, two call sites)

`LimitRowVm.badges` carries **only** the `At limit` badge — `limits-view.ts`'s own docstring
(§81-126) says so explicitly: "Near limit reads from the bar tone… the other states read from
`detail`." So a row in `warn` tone has an **empty** `badges` array today; nothing upstream calls
`nearLimitBadge()` for it. Both new row-level presentations introduced by this spec (the ring row,
§2.1/§6.1, and the rail's single headline row, §2.8/§6.2) need an explicit status word next to
every row regardless of tone (cross-cutting "never color alone," Requirement 3.1) and need to fold
in an owner-level override (`PlanLimitCardVm.status`) when one exists (Grok's "At limit" with no
corroborating window, `plan-limits-panel.component.spec.ts:311-328`). Both call sites must resolve
status the same way, so this spec defines it once, as a file-local pure helper duplicated at each
call site (same pattern `plan-limit-row.component.ts:15`'s `prefersReducedMotion()` already uses
— no new shared module, no contract change):

```ts
// statusBadgeFor(row, ownerStatus): same rank at both call sites. `ownerStatus` is passed
// as `null` by every per-window ring (§2.1/§2.2/§6.1) — see "Independent per-ring status"
// below — and only as `c.status` by the rail's one headline row (§2.8/§6.2), because that
// row is the card's sole visible figure, not one of several siblings.
function statusBadgeFor(row: LimitRowVm, ownerStatus: LimitBadgeVm | null): LimitBadgeVm | null {
  if (ownerStatus) return ownerStatus; // owner-level hit/stale/usage-only override wins
  if (row.badges.length > 0) return row.badges[0]; // today's "At limit" only
  if (row.tone === 'warn') return nearLimitBadge(row.measuredPercent ?? row.percent ?? 0);
  if (row.tone === 'ok' && !row.dimmed && !row.stale && row.percent !== null) return healthyBadge();
  if (row.stale) return staleBadge(row.updatedTitle); // fixes "stale status can disappear":
               // an aged-but-not-dimmed ok row (or a neutral row with no owner override) now
               // gets an explicit, visible adjacent badge instead of silently falling through
               // to `return null`, where a dense expanded row (no detail toggle, §2.8) would
               // otherwise show only a bare reset with no stale cue at all.
  return null; // neutral/unknown row with no owner override and no stale evidence: the
               // reset/detail text already carries the reason; inventing a badge here would
               // be a guess the row's own data does not support.
}
```

`healthyBadge()` is assigned only to a row that is currently `ok`-toned, **not dimmed and not
stale**, and has a real measured percent — never to a row whose only evidence is "last known" or
absent. `!row.dimmed` alone is not the same test as "fresh": `dimmed` is `state === 'aged'`
only (`limits-view.ts:456`), while a row can be aged-but-not-literally-`'aged'`-state and still
fail the separate observation-age check the row already computes internally
(`stale = state === 'aged' || (isProviderInstant(observedAt) && now - observedAt > FRESHNESS_MS
&& !unknownUsage)`, `limits-view.ts:472-474`) — that `stale` local is computed today but never
leaves `buildRow`'s scope, and neither `dimmed` alone nor any other field already on
`LimitRowVm` reconstructs it (the second, FRESHNESS_MS-based disjunct has no other exposed
signal) — a presentation-only derivation from existing fields was checked and rejected for this
reason. **User-authorized field (decisions.md #8, Gate 1.7 escalation), optional**: expose it as
`LimitRowVm.stale?: boolean`, set from the exact same expression at the row's return
(`limits-view.ts:561-586`); `emptyRow`/`placeholderRow` omit it entirely (`undefined` is
indistinguishable from `false` at every read site above, so there is nothing to assign there).
Optional and VM-internal only: every existing object literal that builds a `LimitRowVm` —
every fixture, every `.spec.ts`, every other producer — keeps compiling with zero edits, because
TypeScript does not require an optional property to be present. No RPC, wire-type,
persisted-storage, or id changes; `PlanLimitCardVm` itself is untouched (`stale` nests inside
`LimitRowVm`, reached only through `PlanLimitCardVm.pools[].rows`/`readableRows`). See Decisions
for the full authorization trace and why a presentation-only fix was ruled out first.

**Independent per-ring status (fixes finding 2).** `c.status` (the card-level badge) can name a
*different* pool's state, a scoped owner hit (`owner-limit-hit.ts:55-84`'s `"Opus at limit"`
naming a model scope, not the whole card), or the neutral "Last known" rewrite
(`provider-limit-card.view-model.ts:648-669`). A healthy Gemini ring must never inherit a
sibling Claude-pool's exhaustion just because `c.status` says the card is exhausted. So **every
per-window ring (§2.1/§2.2/§6.1) calls `statusBadgeFor(row, null)` — `ownerStatus` is always
`null` for a ring**, resolving status purely from that ring's own `row` data. `c.status` itself
is never threaded into a ring at all. Instead, `c.status` renders **once, independently**, in
the card's header-right badge slot (Zone 1, alongside the trust/`Selected` badges) with its own
original `text`/`title` — this is the one place that needs it, because Zone 2
(`plan-limit-metric`, which used to carry `c.status` via `statusBadge()`) is omitted for exactly
the ring-bearing cards that need this relocation (§2.1 Zone 2 rule). A non-ring card (bars
layout, or `c.pools.length === 0`) is unaffected: Zone 2 still renders `c.status` exactly as
today, so this header badge is added **only** when `layout()==='rings' && !dense() && c.pools.
some(p => p.readableRows.length > 0)` — the same condition that omits Zone 2 — which means the
two never render `c.status` at the same time on the same card (no duplicate). The rail's single
headline row (§2.8/§6.2) is the one exception that still passes `[statusOverride]="c.status"`
into `statusBadgeFor`, because there that row *is* the card's one visible figure, not one of
several sibling rings — see Decisions.

## 1. Component inventory

### Reused as-is (no change)

| Component | Responsibility |
| --- | --- |
| `plan-limit-badge.component.ts` (`ptah-plan-limit-badge`) | icon + word status/trust badge, never color alone |
| `plan-limit-card.types.ts` → `PlanLimitCardVm`, `PlanLimitUsageOnlyVm`, etc. | data contract |
| `limit-badges.ts` → `SOURCE_BADGES`, `SELECTED_BADGE`, `atLimitBadge`, `nearLimitBadge`, `staleBadge` | status/trust catalogue |
| `limit-primary.ts` → `buildLimitPrimary`/`pickPrimaryRow` | worst-window selection (feeds both the Analytics ring headline and the rail headline) |
| `plan-limits-panel.component.ts`'s "Without usage readings" chip list (`compacts()`) | already matches the mockups' low-emphasis "Ollama Cloud · Add key" row — reuse verbatim |

### Modified

| Component | Change |
| --- | --- |
| `plan-limit-card.component.ts` | add `layout = input<'bars' \| 'rings'>('bars')` (forwarded to pools); add `quiet = input(false)` (dashed-border tile variant); add a private `hasRealUsageEvidence = computed(() => { const p = this.vm().primary; return p !== null && !p.muted; })` — **component-internal, derived from `vm()`'s own already-bound `PlanLimitCardVm.primary`, not a new input** (see §2.3/§2.4 and Decisions; fixes finding 1's "real usage is still hidden" by reading the one field that already distinguishes a genuinely-empty owner from a promoted-usage owner on both hosts, with no host-template change at all); dense (rail) branch replaces its own duplicate metric+row rendering with **one** headline row + "All windows (n)" disclosure (§2.8 — fixes finding 4's triple-render); `.plan-limit-pools` grows a `layout()==='rings'` modifier so sibling pools can sit side by side (§2.2/§3.1 — fixes finding 3) with its sibling divider/padding rule rescoped to the stacked (`bars`) case only (§2.2 — fixes finding 3); header-right badge slot gains `c.status` once, independently, exactly when Zone 2 is omitted for a ring card (§0.1/§2.1 — fixes finding 2); title/account-line spans drop `truncate` for `overflow-wrap: break-word` (§2.1 — fixes finding 3); dense footer's source badge becomes one plain muted text line, not a pill, that wraps rather than truncates at the rail's 300–560px width (variation C rule: "trust + freshness as ONE line of plain text, not chips"; §2.8/§5 dense-wrapping fix); dense at-limit rows gain their own tinted-edge rule (§2.8 — fixes finding 5, this is NOT a reuse of `.plan-limit-card--dense`'s zero border or `.plan-limit-pool--active`'s in-use accent); the new `quiet`-tile border declaration cites the in-file `--ptah-border-color-strong` alias, not `--surface-border-strong` directly (§5 — fixes finding 8) |
| `plan-limit-row.component.ts` | add `statusOverride = input<LimitBadgeVm \| null>(null)` (owner-level override, e.g. Grok's hit), `adjacentStatus = input(false)` (opt-in: also show an explicit `nearLimitBadge()`/`healthyBadge()`/`staleBadge()` for a warn/ok/stale row with an empty `r.badges`, per §0.1's full rank, now including the new stale branch), and `valueOverride = input<string \| null>(null)` (opt-in: replaces column 3's printed figure — see §2.8/§6.2, fixes finding 4a). The status column becomes: `statusOverride() ?? (r.badges[0] ?? (adjacentStatus() ? statusBadgeFor(r, null) : null))` ?? today's reset-text `@else`; column 3 becomes `valueOverride() ?? columnValue()`. On the status column, when `adjacentStatus()` is true the badge is rendered with `[compact]="false"` always (never `dense()`), and the dense status column's fixed `2.75rem` track becomes `min-content` with `flex-wrap: wrap` so the reset text and a full icon+word badge can sit together and wrap onto a second line instead of either truncating the reset or hiding the badge's word (§2.8/§5 — fixes finding 5's "compact icon-only badge hides the word" and "reset and status must render together, not either/or"). **The row label span, and the plain-reset `@else` span (`:193-198`), both gain `[class.truncate]="!dense()"`/`[class.break-words]="dense()"` in place of their today-unconditional `truncate` (§2.2/§5's dense-wrapping fix — fixes finding 3).** All three new inputs default to today's exact values (`null`/`false`/`null`), so **every existing call site that does not set them — every comfortable bars-layout row, and the rail's expanded-body pool rows (§2.8/§6.2) — renders byte-for-byte as today.** The rail's headline-row usage (§2.8/§6.2) sets `[statusOverride]="c.status"`, `[adjacentStatus]="true"` **and** `[valueOverride]="c.primary?.value ?? null"`; its expanded-body repeat of the same window (§2.8) leaves all three at default; see Decisions for why the adjacency/override upgrade is scoped to this one row rather than switched on everywhere. |
| `plan-limit-pool.component.ts` | when `layout()==='rings'`, render `ptah-plan-limit-ring-row` per readable row in a wrapping row instead of stacked `ptah-plan-limit-row`; `layout()==='bars'` keeps today's output byte-for-byte; its `@for` loop over `p.readableRows` (`:68-69`) adds `[adjacentStatus]="density()==='dense'"` to every row so the rail's expanded body gets the same adjacent status+reset treatment as the headline (§2.8/§5 — fixes finding 5's "route the opt-in through the expanded rail rows too"); comfortable (`density()==='comfortable'`) passes `false`, unchanged; the pool-heading row (`:48-65`) gains `flex-wrap: wrap` and the heading span drops `truncate` for `min-w-0 overflow-wrap: break-word`, so a long group name wraps beside its badges instead of clipping at dense/rail widths (§2.2's dense-wrapping fix — fixes finding 3) |
| `plan-limit-usage-rows.component.ts` | dense reason span's `[class.line-clamp-1]="dense()"` widens to `[class.line-clamp-3]="dense()"` (comfortable's `line-clamp-2` is unchanged), so the usage-only reason sentence wraps across up to three lines at the rail's narrow width instead of clipping after one (§2.8's dense-wrapping fix — fixes finding 3) |
| `plan-limit-metric.component.ts` | **omitted only when its data moved to a ring body it would otherwise duplicate** — i.e. when `layout()==='rings'`, `!dense()`, **and** the card has at least one window pool with a readable row (§2.1, "zero percentage repetition," mockup rationale item 3). Any card with `c.pools.length === 0` (usage-only, no-source, and every dense/rail card with no window pools) keeps rendering `plan-limit-metric` from `c.primary`/`statusBadge()` **exactly as today, unconditionally** — this is finding 1's fix: a window-bearing card's percent moves into its ring, but a usage-only card's promoted local-usage/spend figure, its "Cost unavailable"/"No spend recorded" explanation, and Grok's owner-level "At limit" hit (`plan-limits-panel.component.spec.ts:311-328`) have nowhere else to render and must not be dropped. Unchanged for `layout()==='bars'` |
| `plan-limits-panel.component.ts` | pass `layout="rings"` to `ptah-plan-limit-card`; no grid CSS change for row heights needed (§3.1) |
| `libs/shared/.../limit-badges.ts` | **flagged addition, needs approval** — see §1 "New, flagged" below |
| `libs/shared/.../limits-view.ts` (lines 44-52 export list) | add `atLimitBadge`, `nearLimitBadge`, `healthyBadge` to the existing `export { … } from './limit-badges'` block — see "New, flagged" below |
| `libs/shared/.../plan-limits/index.ts` (lines 96-122 re-export list) | add the same three names to its `export { … } from './limits-view'` block so a `libs/frontend/ui` component can import them from `@ptah-extension/shared` — see "New, flagged" below |
| `libs/shared/src/lib/utils/index.ts` (lines 220-257 named re-export list) | add the same three names (`atLimitBadge`, `nearLimitBadge`, `healthyBadge`) to its existing `export { …, pickPrimaryRow, SELECTED_BADGE, sourceBadge, USAGE_ONLY_BADGE, … } from './plan-limits'` block — **the fifth, previously-missed file (fixes finding 7)**. `libs/shared/src/index.ts:89`'s `export * from './lib/utils'` only re-exports names this list names explicitly; without this edit the three-hop barrel above (`limits-view.ts` → `plan-limits/index.ts` → `utils/index.ts`) still dead-ends here and `@ptah-extension/shared` would not actually expose `healthyBadge()` to the `libs/frontend/ui` component that needs it. |

### New (naming follows the existing `plan-limit-*` convention)

| File | Responsibility |
| --- | --- |
| `libs/frontend/ui/src/lib/plan-limits/plan-limit-ring-row.component.ts` (`ptah-plan-limit-ring-row`) | one window as a ring (wraps the existing `ptah-ring`): tone from `row.tone`, center = `row.valueText`, caption below = reset + status word/icon, with its own keyboard-operable detail disclosure (percent/reset caption as a button → `aria-expanded`/`aria-controls` → `r.detail` text + `r.history` sparkline), mirroring `plan-limit-row.component.ts:124-139,157-165,202-219` **per ring** (fixes finding 2's "a primary-only digest cannot cover other windows"). Used only when the owning pool's `layout==='rings'`. |

### New, flagged for approval (additive, not a data-contract break)

`PlanLimitCardVm` stays unchanged. `LimitRowVm` gains exactly one user-authorized optional
field, `stale?: boolean` (§0.1/Decisions) — not flagged here because it is already explicitly
authorized (decisions.md #8), not a pending-approval item like the badge catalogue below. The
one gap found: the badge catalogue has
`atLimitBadge`/`nearLimitBadge`/`staleBadge` but **no "OK/healthy" badge** — today the `ok` tone
is conveyed by bar/ring color alone (the row docstring says so explicitly: "Near limit reads
from the bar tone… the other states read from `detail`"). The ring gauge's cross-cutting rule
("status is never color alone") and the mockup's own legend (a green check + the word "OK" next
to every healthy ring) need an icon+word for the `ok` case too, which the plain percent number
in the ring's center does not supply on its own (a number does not say which side of a threshold
it is on to a user who hasn't memorized 90/100).

Proposed, complete and compilable change set (five files, every one named so nothing is left
half-wired — the prior draft only named the first two, and round 2's draft left the fifth off
this checklist even though the Modified table in §1 already named it; fixes finding 7's "align
the checklist with the real export-list locations"):

1. `libs/shared/src/lib/utils/plan-limits/limit-badges.ts`:
   - extend `LimitBadgeId` (line 9-23) with `'healthy'` — **not just the icon union**; the
     prior draft added `'circle-check'` to `LimitBadgeIcon` only, which compiles but leaves
     `healthyBadge()`'s own `id: 'healthy'` assignable to nothing the type system tracks;
   - extend `LimitBadgeIcon` (line 25-34) with `'circle-check'`;
   - add `export function healthyBadge(): LimitBadgeVm { return { id: 'healthy', text: 'OK',
     tone: 'ok', icon: 'circle-check', title: 'Usage is below the near-limit threshold.' }; }`,
     following the exact shape of `nearLimitBadge`/`atLimitBadge` beside it (line 143-161).
2. `libs/frontend/ui/src/lib/plan-limits/plan-limit-badge.component.ts`: add `CircleCheck` to
   the `lucide-angular` import list (line 1-14) and `'circle-check': CircleCheck` to the
   exhaustive `ICONS` map (line 18-27) — `Record<Exclude<LimitBadgeIcon, null>, LucideIconData>`
   means this map does not compile once `LimitBadgeIcon` grows a member it does not cover; the
   prior draft named the map but did not specify the entry. `CircleCheck` is already a listed
   export of the installed `lucide-angular` package
   (`node_modules/lucide-angular/src/icons/icons/lucide-icons.d.ts:360`) and is already imported
   elsewhere in this codebase (`turn-summary-tests.component.ts:8`) — no new dependency.
3. `libs/shared/src/lib/utils/plan-limits/limits-view.ts`: add `atLimitBadge`, `nearLimitBadge`,
   `healthyBadge` to the `export { … } from './limit-badges'` block at line 44-52. Today that
   block re-exports only `IN_USE_BADGE`, `SELECTED_BADGE`, `sourceBadge`, `USAGE_ONLY_BADGE` and
   the three badge types — `atLimitBadge`/`nearLimitBadge` are imported at line 35/37 for
   `limits-view.ts`'s own internal use only and are not re-exported at all today, so §0.1's
   helper (needed by a `libs/frontend/ui` component) cannot reach them without this line.
4. `libs/shared/src/lib/utils/plan-limits/index.ts`: add the same three names to its existing
   `export { …, sourceBadge, USAGE_ONLY_BADGE, … } from './limits-view'` block (line 96-122),
   this library's own sub-barrel.
5. `libs/shared/src/lib/utils/index.ts` (lines 220-257): add the same three names to its
   existing `export { …, pickPrimaryRow, SELECTED_BADGE, sourceBadge, USAGE_ONLY_BADGE, … }
   from './plan-limits'` block — **the fifth, previously-missed file (fixes finding 7).**
   `libs/shared/src/index.ts:89`'s `export * from './lib/utils'` only re-exports names this
   list names explicitly, so without this fourth hop the three-hop barrel above
   (`limits-view.ts` → `plan-limits/index.ts` → `utils/index.ts`) still dead-ends here and
   `@ptah-extension/shared` would not actually expose `healthyBadge()` to the
   `libs/frontend/ui` component that needs it. This is the same file and same fix already
   listed in the "Modified" table above (§1) — repeated here so this checklist is itself
   complete and does not omit the file the Modified table already names.

This is additive (new badge id, new icon key, two export-list additions) and does not touch
`PlanLimitCardVm`, `LimitRowVm`, or any RPC. It needs sign-off only because it is new product
vocabulary ("OK" as a first-class badge next to "Near limit"/"At limit"), not because it is
technically risky.

## 2. Per card-kind layout spec

All sizes/colors below are existing tokens from `libs/frontend/ui/src/lib/tokens/ptah-tokens.css`
and the existing `ptah-ring`/`ptah-meter`/`ptah-plan-limit-badge` components — no new hex, no new
spacing scale.

### 2.1 Subscription window card (single window, e.g. Codex)

- Zone 1 (header): the title span and the account-line span currently carry a literal `truncate`
  class (`plan-limit-card.component.ts:149,158`) — **remove `truncate` from both**, keeping the
  `title` attribute (full name on hover/long-press) and replacing it with
  `overflow-wrap: break-word; white-space: normal` so a long name wraps onto a second line
  instead of clipping mid-word, matching the mockup's own rule 3 ("the name wraps and is not
  cut") and the user's "titles never truncate mid-word" rule — the prior draft kept `truncate` and
  reasoned around it instead of removing it, which the review correctly rejected. The header
  already uses `min-w-0 flex-1 flex-col`, which lets the row grow to fit a wrapped line without
  other layout changes; implementers must not add `white-space: nowrap` here. Trust badge
  (`ptah-plan-limit-badge`, `SOURCE_BADGES`), `Selected` badge (`SELECTED_BADGE`, text + border,
  never color alone — already wired via `c.selected && !dense()`). **New, independent `c.status`
  badge (fixes finding 2):** when this card omits Zone 2 (the ring condition below), add
  `@if (c.status) { <ptah-plan-limit-badge [badge]="c.status" /> }` to this same header-right
  slot, after the trust/`Selected` badges — the one place `c.status` renders for a ring card,
  with its own original `text`/`title` (e.g. Grok-style owner hit, or the neutral "Last known"
  rewrite), independently of any individual ring. It never renders twice: a card that keeps Zone
  2 (below) never adds this header badge, because Zone 2 already shows `c.status` there.
- Zone 2 (`plan-limit-metric`): omitted **only for a card whose window pools now render as
  rings** — i.e. `layout==='rings' && !dense() && c.pools.some(p => p.readableRows.length > 0)`.
  The one ring the pool body renders below **is** the metric for that card; this satisfies
  mockup rationale item 1 and item 3 (percent shown exactly once, in the ring's center). A card
  with `c.pools.length === 0` (usage-only, no-source) is unaffected by this condition and keeps
  Zone 2 exactly as today — see §2.3/§2.4 and the `plan-limit-metric.component.ts` row in §1.
- Body (`plan-limit-pools` → one `plan-limit-pool`, `layout="rings"`): one
  `ptah-plan-limit-ring-row`, `size="xl"` (`--ptah-ring-size-xl`, 7rem/112px — the mockup's own
  rationale item 10 says rings need more height than bars; `xl` is the tallest size the ring
  component already defines, so no new size token is needed). Ring inputs:
  - `value`=`row.measuredPercent ?? row.percent`, `max=100`, `tone`=`row.tone` (never `'auto'`,
    §0),
  - `centerLabel`/`centerText` = `row.valueText` (e.g. `"71%"`), weight `semibold`, reading
    `var(--ptah-ring-center-xl)` (1.375rem) — already the ring's own xl center-text size token,
  - `subText` = the window label (`row.label`, e.g. `"Weekly"`) **above** the ring as a caption
    (`text-xs font-semibold`, matches mockup's `<h4>` label over each ring) rather than inside
    it, because `ptah-ring`'s own `subText` is capped to fit 32px at `stat` size and the mockup
    puts the window name above, not inside, the ring.
  - `ariaLabel` = `row.ariaLabel` (already composed with every fact a screen reader needs — reuse
    verbatim, do not recompose).
  - Below the ring: status line = `ptah-plan-limit-badge` with **`statusBadgeFor(row, null)`
    — `ownerStatus` is always `null` here (§0.1's "Independent per-ring status")**, so this
    resolves purely from the ring's own row: its own `At limit` badge, an explicit
    `nearLimitBadge()` call for a `warn`-toned row, the new `healthyBadge()` for a genuinely
    current, non-stale `ok` reading, or nothing when the row is dimmed/stale/neutral — never
    `c.status`, which is rendered once, independently, in Zone 1 above — plus `row.resetSpan`/
    `resetRelative` text (e.g. `"Resets in 3d 4h"`), exactly the two lines the mockup shows under
    each ring. This status line is text, not color, so defect 1's "color is never the only
    signal" rule (mockup rationale item 4) holds for every ring, not only the at-limit one.
  - **Per-ring detail disclosure (fixes finding 2's "a primary-only digest cannot cover other
    windows"):** the reset-span caption becomes a keyboard-operable button, identical in
    behaviour to `plan-limit-row.component.ts:154-164`'s value button — `aria-expanded`/
    `aria-controls` toggling a paragraph of `row.detail` text plus a `ptah-sparkline` of
    `row.history` when present (the same markup `plan-limit-row.component.ts:198-216` already
    renders). Every ring gets its own independent toggle and its own `detailsId`, so expanding
    one window's detail never affects a sibling ring. This restores the amount/pace/projected-
    limit/exact-reset/history access comfortable rows have today, per window, instead of only
    for the card's one primary window (which is all the rail's dense `denseDetails()` tooltip,
    §2.8, can cover).
- Footer: unchanged (`c.sourceBadge`, `c.updatedText`, `Details` popover, `c.action`).

### 2.2 Grouped-window card (e.g. Antigravity: "Gemini Models" + "Claude and GPT Models")

- Zone 2: omitted, same reasoning as §2.1; header gains the same independent `c.status` badge
  as §2.1 under the identical condition (it describes the whole card, never one pool, which is
  exactly why it renders once at the card level rather than being threaded into any one pool's
  rings).
- Body: `plan-limit-pools` renders **every** `LimitPoolVm`, `layout="rings"`. Each pool becomes a
  labelled ring group:
  - pool heading (`p.heading`, e.g. `"Gemini Models"`) renders exactly as today
    (`role="heading" aria-level="4"`, `text-xs font-semibold`) — unchanged markup, just a sibling
    of a ring row instead of a bar-row list;
  - the pool's `readableRows` render as a `flex flex-wrap` row of `ptah-plan-limit-ring-row`,
    `size="lg"` (`--ptah-ring-size-lg`, 6rem/96px — one size step down from the single-window
    `xl`, because more than one ring now shares the card's width; this still satisfies rationale
    item 10's "more height than bars" without needing a new token), gap `var(--ptah-space-4)`
    between rings, `var(--ptah-space-2)` between a ring and its caption;
  - the pool-in-use (`p.active`) keeps its existing left accent rule
    (`.plan-limit-pool--active { border-left: 2px solid var(--plan-limit-accent, var(--ptah-gold)) }`)
    unchanged — it already marks "pool in use" without relying on the ring's own color;
  - `p.unreadable` (windows with no reading) keeps its existing muted disclosure line
    (`plan-limit-unreadable` button) unchanged — it is not a window-level kind in the inventory
    above, it is already a fold-line inside a pool and stays one regardless of ring/bar layout.
- **Two named sibling pools side by side within one card (mockup's Antigravity card) — corrected.**
  The prior draft stacked the two `ptah-plan-limit-pool` sections vertically inside
  `.plan-limit-pools`, which the review correctly rejected: `B:78-90` and both variation-B
  screenshots show "Gemini Models" and "Claude and GPT Models" as two headed groups **side by
  side** when the card is wide enough, and the user's own spec says grouped windows render "side
  by side." `.plan-limit-pools` (`plan-limit-card.component.ts:92-96`) today is
  `grid-template-columns: minmax(0, 1fr)` for every layout, with a comment (§P6) that this is
  specifically so a **bars** layout keeps every window on one scan column — that reasoning does
  not apply to rings, which have no shared bar column to misalign. Fix: add a
  `layout()==='rings'` modifier that widens the column set instead of reusing the bars-only
  single column — **content-responsive minima, not a flat guess (fixes finding 3):**
  ```css
  .plan-limit-pools--rings {
    grid-template-columns: repeat(
      auto-fit,
      minmax(calc(var(--ptah-ring-size-lg, 6rem) + var(--ptah-space-3, 0.75rem)), 1fr)
    );
  }
  ```
  The track minimum is tied directly to the ring size this grid actually renders
  (`size="lg"` = `--ptah-ring-size-lg`, 6rem/96px, §2.2) plus one padding step
  (`--ptah-space-3`, 0.75rem) for the ring's own breathing room — **not** a flat `13rem` guess
  that assumed a pool section needs to fit every one of its rings on one row. It doesn't: each
  pool's own rows already wrap internally as a `flex flex-wrap` row (§2.1/§2.2), so a pool
  *section*'s minimum only has to fit **one** ring, with any extras wrapping inside that
  section, not forcing the whole card wider.

  **Verified against the 1440px grouped-card reference case the review asked for.** The outer
  grid (`plan-limits-panel.component.ts`, §3.1) is `repeat(auto-fill, minmax(min(20rem, 100%),
  1fr))` with `gap: var(--ptah-gap-field)` (1rem/16px). At a ~1200px Analytics content width
  (1440px viewport minus nav/page gutters), that outer grid lands on 3 columns
  (`floor((1200 + 16) / (320 + 16)) = 3`), so each card is `(1200 − 2×16) / 3 ≈ 389px ≈ 24.3rem`
  wide; minus the card's own `--ptah-surface-pad` (1rem/16px) padding on each side, the card's
  *content* width is `≈ 357px ≈ 22.3rem`. The old flat `13rem` minima needed
  `2 × 13rem + gap(0.75rem) ≈ 27.3rem (437px)` for two pools side by side — more than the
  357px/22.3rem available, so the Antigravity card could never actually show two pools side by
  side at this reference width, contradicting the mockup. The fixed minima need
  `2 × 6.75rem + gap(0.75rem) ≈ 14.25rem (228px)`, which fits inside 357px/22.3rem with over
  120px to spare — matching the review's own check ("two 6rem rings can fit there while the
  proposed groups cannot"). Applied via `[class.plan-limit-pools--rings]="layout()==='rings'"`
  alongside the existing `.plan-limit-pools` class — `layout()==='bars'` keeps today's
  single-column rule byte-for-byte, so the rail (always `layout="bars"`, §2.8) is unaffected.
  With this change, two narrow pool sections (e.g. a 1-ring and a 2-ring pool) sit in adjacent
  grid columns at typical Analytics-card widths instead of always stacking, and still wrap to a
  second row below once the card narrows past the point two tracks no longer fit.

  **Sibling divider scoped to the stacked case only (fixes finding 3's second part).**
  `.plan-limit-pools > * + *`'s existing `border-top`/`padding-top` rule
  (`plan-limit-card.component.ts:92-100`) draws a divider above every sibling pool, which reads
  correctly when pools stack vertically (`layout="bars"`, or a ring card whose pools wrapped to
  a new row) but draws a stray horizontal line between two pools that are sitting **side by
  side** in the same row — there is nothing stacked to divide there. Rescope the existing rule
  to the non-rings case and let the grid's own `gap` (already `var(--ptah-space-3)`) be the only
  separation for the rings case:
  ```css
  .plan-limit-pools:not(.plan-limit-pools--rings) > * + * {
    border-top: 1px solid var(--surface-border);
    padding-top: var(--ptah-space-3, 0.75rem);
  }
  ```
  `layout()==='bars'` never gets the `--rings` class, so its divider is unchanged. A ring card
  whose pools wrap to a second grid row still gets normal row `gap` spacing between rows, just
  without the extra border line a bars-only convention does not apply to rings.

  **No clipping at the rail's 300–560px dock width — explicit dense wrapping, not the excluded
  compact-column selector (fixes finding 3's third part, corrected).** The rail never applies
  `.plan-limit-pools--rings` (§2.8, always `layout="bars"`), so this grid change does not reach
  it. The round-2 draft claimed `plan-limit-row.component.ts:75-82`'s `@container (max-width:
  20rem)` compact-column rule already protects dense rows there — **this is wrong**: that
  selector is `.plan-limit-row:not(.plan-limit-row--dense)` (`plan-limit-row.component.ts:
  79-82`), which explicitly **excludes** dense by name (the file's own comment says why: "the
  rail is narrower than this breakpoint, so the dense rule is excluded... both selectors weigh
  the same, and this one comes later, which would otherwise hand the rail the wider card
  columns"). A dense row never receives that rule's narrower columns or its "resets"-word drop
  at all, at any container width. Truncation at the rail is real and unaddressed by that
  selector: the row label (`plan-limit-row.component.ts:115-122`, unconditional `truncate`, not
  density-gated) and the reset text's `title` tooltip fallback (`:193-198`) both clip today, as
  does the footer (`plan-limit-card.component.ts:208-209`) and the usage-rows dense reason
  (`plan-limit-usage-rows.component.ts:92-96`, addressed above). Fix: an explicit dense-mode
  wrap rule that does not depend on the excluded container breakpoint at all, applying
  unconditionally across the rail's full 300–560px dock width (`inspector-dock-width.ts:7-25,
  38-48`):
  - **Row label** (`plan-limit-row.component.ts:115-122`): `[class.truncate]="!dense()"` in
    place of the unconditional `truncate` class, paired with
    `[class.break-words]="dense()"` / `overflow-wrap: break-word; white-space: normal` for the
    dense case — the same swap §2.1 already specifies for the comfortable card's title/
    account-line spans, applied here to the dense row label too. The `title` attribute (full
    name on hover) stays either way.
  - **Reset/status column** (`.plan-limit-status`, `:188-200`): the badge-bearing branch
    already gains `min-content` + `flex-wrap: wrap` from finding 5's fix above (§2.8 "Adjacent
    status + reset together"). The column's **plain-reset `@else` span** (no badge at all,
    `:193-198`) is a separate markup branch that still carries its own unconditional `truncate`
    class — add the same `[class.truncate]="!dense()"`/`[class.break-words]="dense()"` swap
    there too, so a long reset sentence wraps instead of clipping at the rail even on the rows
    that fall through to this plain-text branch (the stale-badge fix above now routes most
    otherwise-silent dense rows into the badge branch instead, but a genuinely neutral row with
    no badge at all can still reach this `@else`).
  - **Footer** and **usage-rows dense reason**: the dense-only wrap fixes already specified
    above in this section and in §2.8's "Dense metric and body" paragraph.
  - **Pool/group heading beside its badges** (`plan-limit-pool.component.ts:48-65`): the
    heading span carries unconditional `truncate` (`:54`) inside a `flex … justify-between`
    row with the badge cluster (`:49`); add `flex-wrap: wrap` to that row and drop `truncate`
    for `min-w-0 overflow-wrap: break-word` on the heading span, so a long pool name (e.g. a
    narrow dense rail card's "Gemini Models") wraps onto its own line above the badges instead
    of clipping beside them, across the same 300–560px range.
  - **Provider title in the rail's no-primary-row headline fallback** (§6.2, the `<span
    class="truncate …">{{ c.title }}</span>` the round-2 draft added): drop `truncate` there
    too, for the identical reason and the identical Requirement 3.4 ("never truncate a title
    mid-word") — fixed in §6.2 below.
  None of this is gated by, or depends on, the `@container (max-width: 20rem)` rule that
  excludes dense; it is unconditional whenever `dense()`/the rail context applies, so it holds
  at every width from 560px down to the dock's 300px floor, not only below one particular
  breakpoint.

### 2.3 API-key / usage-only card (e.g. "Codex (API)")

**Evidence-based `hasRealUsageEvidence()`, derived inside the shared component from `vm()`'s own
`primary` field — never a new host-set input, and never inferred from empty cells (fixes finding
1's "same quiet treatment for two different kinds," and finding 1's host-wiring half: "the
default-false input has no binding").** The round-2 draft proposed a new `usageEvidence` input
that each host would compute from `owner.status === 'no-usage-source'` and bind explicitly. The
review correctly rejected this twice over: (a) `status` alone is the wrong signal — a
`no-usage-source` owner can still carry a real promoted figure (`provider-limit-card-vm.spec.ts:
80-105,132-136` pairs that exact status with $0.04, 20.9k tokens, or a live hit;
`provider-limit-card.view-model.ts:503-525,640-645` shows a dashboard owner with local usage
reaching the identical status), so gating on status alone would suppress a real, currently-visible
primary; (b) the rail host (`provider-lane-limit-tile.component.ts:24-26`) was never updated to
set the new input at all — it binds only `[vm]="p.card"` — and `ProviderLaneLimitModel`
(`stats-limit-view-model.types.ts:320-335`) carries no snapshot/status field to bind from, so the
input would have silently defaulted to `false` for every rail card, misclassifying every one of
them as "no evidence."

  Fix: drop the new input entirely. `PlanLimitCardVm.primary` (`plan-limit-card.types.ts:80`)
  already carries the one fact that answers "does this card have a real figure to show," on
  **both** hosts, with zero host-template change, because both hosts already bind the full `vm`/
  `card` object today (`plan-limits-panel.component.ts`'s `[vm]="…"`, and the rail's existing
  `[vm]="p.card"` cited above). Trace: `promoteUsageCell`'s real-cell branch
  (`provider-limit-card.view-model.ts:393-397`) and `apiKeyUsageOnly`'s real-spend branch
  (`:474-479`) both return `primaryOf(value, …, false)` — `muted: false` — while every
  no-evidence branch (`:380-384,389-390,431-439,450-451`) returns `primaryOf(PRIMARY_NO_VALUE, …,
  true)` — `muted: true`, `value: '—'`. The rail's `usagePrimary` (`provider-limit-card-vm.ts:
  165-169`) follows the identical pattern: `muted: false` whenever `usage?.costValue`/
  `usage?.tokensValue` is real, `muted: true` for the placeholder. So:
  ```ts
  // plan-limit-card.component.ts — internal, no new @Input, reads only `vm()` both hosts
  // already pass. Status/hit is deliberately NOT part of this check (see below).
  protected readonly hasRealUsageEvidence = computed(() => {
    const p = this.vm().primary;
    return p !== null && !p.muted;
  });
  ```
  `c.status` (an owner-level hit, e.g. Grok's) is **not** OR'd into this check: a hit is an
  independent fact that already renders once, in the header badge slot, whenever Zone 2 is
  omitted (§2.1's rule, reused by §2.4 below) — folding it into `hasRealUsageEvidence()` would
  wrongly route a no-source-but-hit owner (no promoted figure at all) into §2.3's placeholder
  Zone-2 treatment instead of §2.4's calm no-source line. `quiet()` (§2.3 below) and §2.4/§2.8's
  branch now read `hasRealUsageEvidence()` in place of the old `usageEvidence()` input.

- **`hasRealUsageEvidence()===true` (this card, e.g. "Codex (API)") — unaffected by the ring
  redesign, renders exactly as today.** `c.pools.length === 0`, so the Zone-2-omission condition
  in §2.1 never applies to it. It keeps showing `c.primary` (the promoted value
  `promoteUsageCell`/`apiKeyUsageOnly` moved out of the body) and `statusBadge()` (`c.status`,
  falling back to `USAGE_ONLY_BADGE` — `plan-limit-card.component.ts:298-301`). **`c.primary`
  here is not always a figure**: `promoteUsageCell`'s no-cell branch (`cell === undefined`,
  `provider-limit-card.view-model.ts:380-384`) returns the placeholder pair `value: '—'`,
  `caption: 'No usage recorded'` (in which case `hasRealUsageEvidence()` is `false` and this
  card falls to §2.4 instead) — when it is a real cell, this renders in Zone 2 **in addition
  to**, not instead of, the body's own reason sentence (`usageOnly.reason`, built at
  `:503-509`); the two are independent facts (Zone 2's placeholder figure, the body's
  explanation) and this spec does not collapse them into one. Finding 1's fix: none of this
  promoted data, nor the longer-period spend rows and spend note that stayed in the body
  (`provider-limit-card.view-model.ts: 456-474`), is dropped.
- Reuse `plan-limit-usage-rows.component.ts` unchanged for the body — it already renders the
  reason line and the spend-period rows this card needs.
- New `quiet` visual on `plan-limit-card.component.ts`: when `quiet()` is true, the host `<article>`
  swaps its solid `surface-1` fill for a transparent dashed tile:
  `border: var(--ptah-border-width) dashed var(--ptah-border-color-strong); background:
  transparent;` — `--ptah-border-color-strong` is `ptah-tokens.css:80`'s own in-file alias for
  `--surface-border-strong` (fixes finding 8: this is a brand-new declaration this spec
  introduces, so it cites the token file's own alias rather than reaching across files for the
  raw custom property the way an inherited, already-existing declaration elsewhere in these
  components does — see Decisions). `quiet()` is true exactly when `hasRealUsageEvidence()` and
  the host VM has `usageOnly` set and no `pools` — i.e. **only** the true usage-only kind gets
  the dashed tile with its promoted figure; it is false for every window-bearing card (ring
  cards in §2.1/§2.2 unaffected) and false for the no-source kind (§2.4).
- The `Usage only` badge (`USAGE_ONLY_BADGE`, already exists) sits in the header-right slot where
  `Official`/`Unofficial` sits on a window card — unchanged badge, same slot.

### 2.4 No-source card (e.g. Grok) — "one calm line," not the dashed-tile placeholder

- **`!hasRealUsageEvidence()` renders differently from §2.3, by design.** `c.pools.length === 0`
  here too, and `c.primary` (while technically non-null per `promoteUsageCell`'s no-cell branch)
  is the `'—'`/`'No usage recorded'` placeholder — `muted: true` — which is exactly the "same
  quiet treatment for two different kinds" the review rejected: a dash and a caption implying
  *some* promoted-usage relationship exists, when for a no-source provider none does. Fix: when
  `!hasRealUsageEvidence()`, `plan-limit-card.component.ts` omits Zone 2 entirely (the same `plan-limit-metric`
  zone, for a sibling reason to the ring omission in §2.1 — "nothing to promote" rather than
  "already shown in a ring") and does **not** apply the `quiet` dashed-tile chrome, leaving
  **one calm line**: the header, then the body's single reason sentence
  (`"Grok does not report plan limits to Ptah."`, unchanged `plan-limit-usage-rows` reason
  paragraph), nothing else — matching the mockup's own distinct, quieter no-source treatment.
- **Grok's owner-level "At limit" hit is preserved, via the same independent-status mechanism
  §2.1 defines for ring cards, not via Zone 2** (fixes finding 1's explicit "must not drop
  Grok's hit" callout). Because Zone 2 is now omitted here too, `c.status` (surfaced via
  `ownerLimitHitBadge`, exactly as `plan-limits-panel.component.spec.ts:311-328` asserts today)
  renders once, independently, in the header-right badge slot — the same
  `@if (c.status) { <ptah-plan-limit-badge [badge]="c.status" /> }` addition from §2.1, which
  fires whenever Zone 2 is omitted for *any* reason (ring, or no-source) and `c.status` exists,
  so this is one rule, not two. `[data-testid="plan-limit-status"]` still reads "At limit" on
  Grok's card; it has simply moved from Zone 2 to the header, which is where every other
  independently-rendered `c.status` in this spec now lives.
- Body: `usageOnly.cells = []`, `usageOnly.reason` is the one calm sentence, rendered by the
  unchanged `plan-limit-usage-rows` reason paragraph — **never** a percentage, by construction:
  this card kind has no `pools`, and its `c.primary` (while technically non-null, per the
  `promoteUsageCell` no-cell branch above) is never rendered for it now that Zone 2 is omitted.
- **Hard requirement, not just a presentation rule**: the view-model/host adapter for a no-source
  provider must not call a private or undocumented billing endpoint to manufacture a percentage
  for this card. `isUsageOnlyOwner`/`hasLimitReading` in
  `libs/frontend/dashboard/.../provider-limit-card.view-model.ts` already gate this correctly
  today (a provider with no windows and no `apiKeyUsage` gets the plain reason sentence, nothing
  else) — this spec does not change that gate, it only asks implementers not to loosen it while
  wiring the new visuals.

### 2.5 "Without usage readings" row (e.g. Ollama Cloud, "Add key")

- Reuse `plan-limits-panel.component.ts`'s existing `compacts()` section verbatim — chip list
  under a `"Without usage readings"` heading with a count badge, each chip holding
  `ptah-provider-mark`, label, muted reason text, and an optional ghost-button action
  (`ptahButton variant="ghost" size="xs"`). This already is the "distinct low-emphasis row" the
  mockup asks for; no component change needed here, only confirm the Analytics panel keeps
  calling it (it does today).

### 2.6 Stale / last-known-data notice (e.g. Claude, "Last known")

- Reuse unchanged: `staleBadge(updatedTitle)` (already exists in `limit-badges.ts`, tone
  `neutral`, icon `clock`, text `Stale`) in the header-right slot, plus the card's existing
  `c.notice` paragraph (`Info` icon + text, e.g. `"These values are 3h old. They are possibly not
  current."`). Nothing alarming here by construction: `staleBadge`'s tone is `neutral`, not
  `warn`/`err`, and the notice icon is `Info`, not `TriangleAlert`/`OctagonAlert` — calm by the
  existing tone vocabulary, not by a new rule.
- When this card is also a ring card (§2.1/§2.2), the ring itself keeps the window's real
  `row.tone` (an aged `ok` reading is still an `ok`-toned ring) — staleness and usage-tone are
  independent signals and must not be conflated into one ring color.

### 2.7 Selected-card marker

- Reuse unchanged: `[style.--plan-limit-accent]="accent()"` (3px left border,
  `.plan-limit-card:not(.plan-limit-card--dense)`) **plus** the `Selected` text badge
  (`SELECTED_BADGE`) in the header. Two independent signals (border + text), neither is color
  alone.

### 2.8 Rail (inspector rail, Variation C)

One `ptah-plan-limit-card` per provider, `density="dense"`, rendered exactly where
`provider-lane-limit-tile.component.ts` renders it today — **no change to that host file**; the
headline/disclosure behaviour lives inside the shared card component so the "one shared
component, one anatomy" invariant the component's own docstring states stays true.

**Window-bearing card (`c.pools.length > 0`) — corrected hierarchy.** The prior draft rendered
the dense `plan-limit-metric` (big percent), then a second, full `ptah-plan-limit-row` for the
same primary window (duplicating the percent a second time), then — because the disclosure body
always rendered every pool's every row — the same window a third time once expanded. The review
rejected this as a triple render of one figure, not as three different facts. Fix: render the
figure **once** as the headline, fold the owner-level status into that one row, and let the
disclosure's own, now-correctly-specified repeat (§ below) be the only intentional second
appearance.

**Collapsed state** (default):
- Header: unchanged (provider mark, name, account chip).
- Headline: **no separate dense `plan-limit-metric` for this card kind.** Instead, exactly one
  `ptah-plan-limit-row` instance for the card's primary/worst window
  (`pickPrimaryRow(pools)` — the same function `buildLimitPrimary` already calls, reused, not
  reimplemented): label, bar, percent, status/reset — this is the single "percent + bar + reset
  text" headline Requirement 2.1 and the mockup ask for. This instance sets
  `[statusOverride]="c.status"`, `[adjacentStatus]="true"` **and `[valueOverride]="c.primary?.
  value ?? null"`** (§1's new row inputs — fixes finding 4a). The value override matters because
  `pickPrimaryRow` only **selects** the row; it does not format the headline figure.
  `ptah-plan-limit-row`'s own column-3 text (`columnValue()`) prints `r.percent === null ?
  '—' : r.valueText` — and for a reached window whose own reading stops short of the limit,
  `r.percent` is the *bar's* synthetic 100 (not null), so `columnValue()` would print
  `r.valueText`'s stale **"60%"**, not the card's actual headline figure. `limits-view.spec.ts:
  892-916` proves exactly this case: `pickPrimaryRow(tied).valueText === '60%'` while
  `buildLimitPrimary(tied).value === '—'` and `.caption === 'At limit · Weekly'`. `c.primary`
  (== `buildLimitPrimary(pools)`, `limit-primary.ts:158-208`; `densePrimary`,
  `provider-limit-card-vm.ts:149-158,228`) is the function that already resolves this
  contradiction correctly, so the headline binds `c.primary.value` as the override instead of
  trusting the row's own column text. The row's bar and reset/status column are unaffected —
  only the printed figure changes, and only on this one instance. This instance's status column
  still resolves via the full §0.1 rank instead of `row.badges` alone, exactly as before — this
  is how finding 2's "retain status independently of percentage" stays satisfied without
  reintroducing a duplicate row. This opt-in is deliberate: every other `ptah-plan-limit-row`
  usage (every comfortable bars-layout row, and the rail's own expanded-body pool rows below)
  leaves all three inputs at their default and renders exactly as today — see Decisions for why
  the override is scoped to this one headline instance rather than switched on for every row
  everywhere. Its 4-column dense grid (`3.5rem | minmax(0,1fr) | 2.5rem | 2.75rem`) already puts
  the status/reset text immediately right of the bar+percent — this is what avoids mockup defect
  4 (far-apart status labels) by construction, since this grid is one line, not a wide table with
  a status column pushed to a distant right edge. **The no-reading fallback is preserved when
  `pickPrimaryRow` returns `null` but `c.primary` does not** — the common case, since
  `buildLimitPrimary`/`densePrimary` return `null` only when *no pool has any row at all*
  (`limit-primary.ts:161`): whenever `pickPrimaryRow(c.pools)` is `null` because every row is
  excluded or unreadable (§4b below) but at least one pool has rows, `c.primary` is still the
  non-null "— · No reading" fallback (`primaryOf(PRIMARY_NO_VALUE, [NO_READING_TEXT], true)`).
  The template renders this fallback case too, not only the `primaryRow !== null` case (see the
  corrected §6.2 snippet): an empty track (no bar) plus `c.primary.value`/`caption` and
  `statusBadgeFor(null, c.status)`.

  **`c.primary` itself CAN be `null` even inside this `@if (c.pools.length > 0)` branch — a
  third branch is required (fixes finding 4's second half).** `c.pools.length > 0` only means
  the array is non-empty; `buildLimitPrimary`'s `null` test is "no pool has any `rows`," which a
  non-empty array of pools can still satisfy if the one pool present has zero rows.
  `limits-view.ts:840-852`'s own `DEFAULT_POOL` push does exactly this: when there are no named
  pools and no ungrouped ("loose") windows at all, it still pushes one pool object
  (`{ key: DEFAULT_POOL, heading: null, shortLabel: null, rows: [], … }`) whenever
  `poolKeys.length === 0`, satisfying `c.pools.length > 0` with a pool that has `rows.length ===
  0`. `limit-primary.ts:161-164` and `limits-view.spec.ts:832-838` prove this combination
  produces `c.primary === null`. The §6.2 template below adds the missing third branch for
  exactly this case: `primaryRow === null && c.primary === null`. It must not render a bare
  dash — it renders the same empty track plus the visible "No reading" caption text
  `buildLimitPrimary`'s own `row === null` branch uses (`NO_READING_TEXT`, `limit-primary.ts:
  164` — no pool name applies there either, since there is no row to qualify by pool), **and**
  `c.status` independently in the status slot: a hit does not require a primary to exist, so
  `statusBadgeFor(null, c.status)` still renders whenever `c.status` is set. This keeps "the
  scoped caption, no-reading text and independent hit/notice, including a hit with no primary"
  (finding 4) all present instead of a bare `—`.
- Disclosure: `<button type="button" aria-expanded="{{expanded()}}" aria-controls="{{bodyId}}">All
  windows ({{n}})</button>` where **`n` counts every REAL window, readable or not, including the
  headline's own window, but excludes generated placeholders — fixing finding 4b's undercount.**
  The prior formula, `pools.reduce((sum, p) => sum + p.readableRows.length, 0)`, counts only
  rows with a bar; in a pool with one measured window and one real-but-unreadable window (a row
  that exists — the provider reported it — but has `percent === null`, e.g. `state: 'disabled'`/
  `'usage-unknown'`/`'reset-usage-unknown'`, as opposed to a row the pool only *generated*
  because an expected kind was entirely absent, `state: 'placeholder'`, `limits-view.ts:
  621-644`'s `POOL_EXPECTED_KINDS` fill), that formula produces `1` where two real windows exist.
  `LimitPoolVm.rows` (`limits-view.ts:161`, kept unchanged, already every window of the pool —
  real and placeholder alike) carries the one existing field needed to tell them apart:
  `row.state === 'placeholder'`. Fix — **and exclude a placeholder-only/missing pool from the
  count entirely (fixes finding 4's first half: "increments for any wholly unreadable
  summary").** `limits-view.ts:621-625,643-661,684-703,821-836` generates and folds a placeholder
  row (`state: 'placeholder'`) for every expected kind a provider never reports, even for a pool
  that is *entirely* missing (no real window reported at all) — `foldUnreadable` still sets
  `p.unreadable` for such a pool, because it has no way to tell "all placeholders" apart from
  "some real rows, none readable" on its own. `limits-view.spec.ts:865-875` proves two wholly
  missing pools produce four placeholder rows between them; the prior reducer above (branch 1,
  `p.unreadable ? 1 : 0`) would count each of those two pools as `1`, returning `2` for zero
  actually-reported windows. Fix: check for at least one **real** (non-placeholder) row before
  crediting a pool at all:
  ```ts
  windowCount() {
    return c.pools.reduce((sum, p) => {
      const realRows = p.rows.filter((r) => r.state !== 'placeholder');
      if (realRows.length === 0) return sum; // placeholder-only / wholly missing pool: the
        // provider reported nothing real here at all, so it is not one of the card's "real
        // windows" — excluded from `n`, not folded in as 1. The pool's own heading/`missing`
        // state still renders in the expanded body below (plan-limit-pool.component.ts
        // already renders every pool, including a missing one's own name/fold line), so this
        // information stays reachable — it is only excluded from the disclosure's count.
      if (p.readableRows.length === 0) {
        // A wholly-unreadable pool that DOES have at least one real row (no bar anywhere in
        // it, but the provider did report something) folds into its own one-line `unreadable`
        // summary (limits-view.ts:680-704,821-850, foldUnreadable) — that single line is the
        // pool's one disclosure entry, not one entry per row inside it. Matches the
        // already-settled parity-inventory default for this case.
        return sum + (p.unreadable ? 1 : 0);
      }
      const realUnreadable = realRows.filter((r) => r.percent === null).length;
      return sum + p.readableRows.length + realUnreadable;
    }, 0);
  }
  ```
  This matches the now-settled `task-description.md` Requirement 2.2/Decision for the two
  mockup-demonstrated cases: Codex (one pool, two readable windows, nothing real-unreadable)
  still reads "All windows (2)"; Antigravity (two pools, three readable windows total, nothing
  real-unreadable) still reads "All windows (3)" — the formula changes only the previously-
  undercounted mixed case, not either mockup reference. The headline's own window is one of the
  `n` and reappears, by design, inside the expanded list below (not deduplicated — `pickPrimaryRow`
  returns the row object itself, so a consumer that wants to visually mark "this is the
  headline's row" can do so by reference equality, e.g. for an optional highlight, without a new
  VM field; this spec does not require that highlight). **Zero real windows**: if every pool has
  no real (non-placeholder) row at all — `realRows.length === 0` for every pool, whether that
  pool is wholly `missing` or is placeholder-only — `windowCount()` is `0` per the exclusion
  above; this card also has no `primaryRow` and falls to the
  "— · No reading" headline above with **no disclosure button rendered** (`@if (windowCount() >
  0)` gates the button), rather than showing an empty, pointless "All windows (0)" toggle. A
  native `<button>` is Enter/Space-operable with no extra wiring.
- **Chevron icon — motion-safe utility class, not a reused file-local helper (fixes finding
  4c).** The prior draft's "`transition` gated the same way `plan-limit-row.component.ts`
  already gates its own animation, via the existing `prefersReducedMotion()` helper" does not
  compile as stated: `prefersReducedMotion()` (`plan-limit-row.component.ts:15`) is a
  module-local function, not exported, so `plan-limit-card.component.ts` cannot import or
  "reuse" it, and the §6.2 snippet's `class="size-3 transition-transform"` on the chevron
  applies the rotation transition unconditionally regardless. Fix: use Tailwind's
  `motion-safe:` variant, the same pattern already shipped elsewhere in this codebase
  (`background-agent-strip.component.ts:271`'s `motion-safe:animate-pulse`,
  `inspector-agents-section.component.ts:165`'s `motion-safe:transition-colors motion-safe:
  duration-[120ms]`) — `class="size-3 motion-safe:transition-transform"` needs no new helper,
  no file-local reuse across components, and no `@media` block of its own; `motion-safe:` is a
  no-op transition under `prefers-reduced-motion: reduce` by Tailwind's own variant definition.
- Footer: `c.sourceBadge` + `c.updatedText` collapse into **one plain muted text line**
  (`text-xs text-base-content-muted`), e.g. `"Official · updated 1m ago"`, replacing the pill
  badge in dense mode only (comfortable/Analytics keeps the pill — this is a dense-only template
  branch in `plan-limit-card.component.ts`'s footer). **This dense-only line wraps, it does not
  truncate (fixes finding 3's "footer truncates at `plan-limit-card.component.ts:208-209`"):**
  the existing dense footer span carries `truncate` unconditionally today; the new dense-only
  text line drops it for `overflow-wrap: break-word; white-space: normal`, the same pattern §2.1
  already applies to the header title/account-line spans, so "Official · updated 1m ago" wraps
  onto a second line at the rail's narrow widths instead of clipping mid-word (§5 dense-wrapping
  fix below covers the full 300–560px range this and the other citations below need). This is
  mockup rule 4 ("trust + freshness as ONE line of plain text, not chips") and fixes nothing
  that was broken elsewhere — comfortable cards never showed this as a chip-cluster to begin
  with. The rail's own stale/last-known
  equivalent ("Previous reading 12m ago," `provider-limit-card-vm.ts:210-236`'s
  `updatedText` branch for `snapshot?.status !== 'available'`) already flows into this same
  `c.updatedText` binding with no further change needed — this is finding 2's "keep the rail's own
  notice/previous-reading behavior" requirement, satisfied by reuse, not by new logic.

**Usage-only / no-source rail card (e.g. an API-key session owner, or Grok in the session's own
provider list) — no headline, no disclosure.** `c.pools.length === 0` here, same as §2.3/§2.4,
and the same `hasRealUsageEvidence()` split applies at this density, derived the identical way
from `vm().primary` — no rail-specific logic, no host binding: with `hasRealUsageEvidence()===
true` (true usage-only), this card renders the existing dense `plan-limit-metric` (from
`c.primary`/`statusBadge()`) as its one slim line, exactly as today — this is Requirement 2.9's
"slim, single-line row rather than the full headline-plus-disclosure layout" for the sparse
cases the mockup actually demonstrates (`C:1126-1127,1469-1487`). With
`!hasRealUsageEvidence()` (no-source, e.g. Grok), Zone 2 is omitted per §2.4 and `c.status` (an
owner-level hit, if any)
renders once in the header badge slot instead — "one calm line" at this density too, not a
dash-and-caption slim line implying a promoted figure that does not exist. `c.usageOnly`'s
reason text renders in the body/notice as today, in both cases. Whether a single measured window
also gets this slim treatment is deferred to architecture per `task-description.md`'s own
Decision — this spec does not extend it there.

**Dense metric and body are separate template zones, not one line (fixes finding 1's "metric
plus separate body" simplification).** `plan-limit-card.component.ts:168-201` already renders
Zone 2 (`ptah-plan-limit-metric`) and Zone 3 (`.plan-limit-body`, usage rows or pools) as two
independent `@if` blocks, not one combined line, at every density — this spec does not change
that structure, only what each zone contains. The dense metric's own text can wrap: `c.primary.
caption`/`c.usageOnly.reason` are plain paragraph text with `min-w-0 break-words` (body notice,
`:195-198`) or the usage-rows component's own wrapping. **The dense reason clamp must widen, not
stay at one line (fixes finding 3's "`plan-limit-usage-rows.component.ts:92-96` clamps the
dense reason"):** that span's `[class.line-clamp-1]="dense()"` binding caps the reason sentence
to a single line regardless of how long it is at the rail's narrow width, which clips it exactly
like a truncate would; change it to `[class.line-clamp-3]="dense()"` (matching the non-dense
`line-clamp-2` headroom, since the rail has no shared-row-height constraint to protect — §3.2,
each dense card sizes to its own content) so the reason wraps across up to three lines instead
of clipping after one. This is not "flatten into a forced one-line truncation" — it is the
opposite: widen the existing clamp so wrapping, not clipping, is the rail's normal behaviour for
this text across the full 300–560px dock range (§5 below).

**Empty rail card (`railEmpty()`, `plan-limit-card.component.ts:285-289`) — unchanged.** A dense
card with no pools, no usage body, no source badge and no updated text collapses to header + one
notice line, no footer, no headline, no disclosure. `railEmpty()`'s own template guard
(`@if (!railEmpty() || c.primary || statusBadge())`, `card.ts:171`) still keeps Zone 2 mounted
whenever a real `c.primary` or status badge exists even on an otherwise-empty dense card — this
existing exception is untouched by this spec, and nothing above (the `hasRealUsageEvidence()`-
gated Zone-2 omission in §2.4, or the headline/disclosure rework in §2.8) removes or bypasses
it: a card that
is `railEmpty()` by every other measure but still carries an owner-level hit keeps showing it.

**Expanded state** (`aria-expanded="true"`):
- The full `plan-limit-pools` body renders below the disclosure, unchanged markup
  (`ptah-plan-limit-pool` → `ptah-plan-limit-row`, `layout="bars"` always at the rail — mockup B's
  own rationale item 9 explicitly says the 360px rail keeps inline bars because small rings make
  the numbers hard to read; do not switch the rail to rings), **including the headline's own
  window rendered again inside its pool** — this repeat is required by the resolved disclosure
  count above, not a bug to deduplicate away.
- **Nothing the collapsed state shows is dropped by expanding (fixes finding 4d).** Expanding
  only adds the `plan-limit-pools` body below the existing header and headline/status area; it
  does not replace or re-gate any of them. Concretely, still present, unchanged, in **both**
  states: (1) the `railEmpty()` hit exception from §2.8's "Empty rail card" bullet — a card with
  a real `c.primary`/status badge keeps Zone 2 mounted whether or not `expanded()` is true, since
  that `@if` does not read `expanded()` at all; (2) every pool's own `p.heading` (grouped pool
  names, e.g. "Gemini Models") inside the expanded body, unchanged markup; (3) `c.notice`
  (Zone 3's notice paragraph) and the header-right independent `c.status` badge (§2.1/§2.4),
  neither of which is inside the toggled `[hidden]` body and so neither is affected by
  `expanded()`; (4) non-window tiles — the "Without usage readings" compact chip list (§2.5) and
  the sparse usage-only/no-source rail card above — which do not have a disclosure at all and so
  have no expanded state to drop anything from.
- **At-limit row edge — new dense-specific rule, not a reuse of an existing one.** The prior
  draft reused `.plan-limit-pool--active`'s sibling styling for this, which the review correctly
  rejected: that class denotes "pool in use" (`plan-limit-pool.component.ts:22-23`), not
  "exhausted," and the dense card itself has a **zero** border today
  (`plan-limit-card.component.ts:69-71`, no `border` property on `.plan-limit-card--dense`), so
  there is no existing dense edge rule to piggyback on either. New rule, scoped to the row, not
  the card or the pool:
  ```css
  .plan-limit-row--dense[data-state='limit-reached'] {
    border-left: var(--ptah-border-width) solid var(--ptah-state-err);
    padding-left: var(--ptah-space-2);
  }
  ```
  (`[data-state]` is already written by `plan-limit-row.component.ts:113`'s
  `[attr.data-state]="r.state"` — no new binding needed, only the CSS rule.) This edge applies in
  **both** the collapsed headline row and the expanded body's own repeat of it, since both are
  `ptah-plan-limit-row--dense` instances reading the same `r.state` — and **only** then: the
  selector reads `[data-state='limit-reached']` off that row's own data, so it tints exactly the
  row that is actually exhausted and never a healthy sibling row just because the card carries
  an unrelated owner-level hit elsewhere (`c.status`/`statusOverride` affects the status badge
  text, never this CSS selector, which is why the two cannot cross-contaminate). Alongside the
  edge: the existing `atLimitBadge()` icon+text in the row's status column via `statusBadgeFor`
  (§0.1) — already wired through `LimitRowVm.badges` for this state. The literal text
  **"At limit"** already comes from `atLimitBadge`'s `text: 'At limit'` — reuse it, do not
  rename it, in both the collapsed headline's presentation of this row and the expanded body's.
- **Adjacent status + reset together, with room to wrap, on the headline row AND every
  applicable expanded row — not either/or, and not icon-only (fixes finding 5).** Today's dense
  status column (`.plan-limit-status`, 2.75rem fixed) renders a badge **or** the reset text,
  never both (`plan-limit-row.component.ts:184-196`), and `[compact]="dense()"` on that badge
  hides its word entirely once there is an icon (`plan-limit-badge.component.ts:66`'s
  `[class.sr-only]="compact() && icon() !== null"`) — an icon-only badge is color/shape alone
  with the word available only to a screen reader, which fails the user's "never color alone,
  icon **or** text" rule for a sighted reader. Both are now template changes on
  `plan-limit-row.component.ts` (§1): the status column always renders the badge **with**
  `[compact]="false"` (never `true`, regardless of density) whenever `adjacentStatus()` is set,
  so the word stays visible; and the reset text renders **alongside** the badge, not only in the
  badge's `@else` branch — the column's fixed `2.75rem`/`min-height` becomes `min-content` with
  `flex-wrap: wrap`, so "At limit" (or "OK"/"Near limit") plus the reset span can share the row
  when there is room and wrap onto a second line when there is not, rather than either being
  clipped or the reset being suppressed. **This applies to the rail's headline row and to every
  expanded-body row that is itself warn/ok/at-limit** — `[adjacentStatus]="true"` is no longer
  set on the headline instance alone; it is also set on every `ptah-plan-limit-row` the expanded
  `plan-limit-pools`/`plan-limit-pool` body renders at the rail (`plan-limit-pool.component.ts:
  68-69`'s `@for` loop, and `plan-limit-pool.component.ts`'s own `density` input), matching
  `T:204-207`'s explicit "every applicable row" requirement and the mockup's own expanded-row
  precedent (`C:1220,1293`). Comfortable (bars, Analytics) rows are **not** affected — this
  opt-in is still gated by `density()==='dense'` at the call site (the pool component only sets
  `[adjacentStatus]="true"` when its own `density()==='dense'`), so every comfortable row still
  renders byte-for-byte as today; see Decisions for why the gate moved from "one row" to
  "every dense row" without touching comfortable at all.
- **Row-level detail affordance — not reproduced 1:1, equivalent access specified.** Comfortable
  density's `plan-limit-row.component.ts:157-165,202-219` gives each row a keyboard-operable
  detail toggle (percent button → `aria-expanded`/`aria-controls` → a paragraph with `r.detail`
  text plus a `ptah-sparkline` history/pace chart) that dense explicitly does not have today
  (dense has "no tooltip and no disclosure" per that file's own docstring, §23-36, because a
  third repeat of the percent in a stacked rail card was already a known anti-pattern before this
  redesign). This spec does not add a second per-row disclosure inside an already-collapsible
  dense row (that would be a disclosure inside a disclosure). Instead, the rail's own **Details**
  info-icon affordance that dense cards already have in the footer
  (`plan-limit-card.component.ts:211-221`, `denseDetails()`) is the equivalent surface: it must
  continue to include, for the card's primary/worst window, the same facts comfortable's row
  detail carries — amount, pace, projected limit, exact reset, and the window's own `history`
  samples where present — not just the one-line digest it builds today
  (`plan-limit-card.component.ts:308-318`, `card.usageOnly?.summary || card.primary?.ariaText`
  plus the first `DENSE_DETAIL_ITEMS` of `card.details`). Concretely: the primary row's own
  `LimitRowVm.detail` string (already composed with pace/amount/reset, `limits-view.ts:506-530`)
  must be included in `denseDetails()`'s digest when it is not already duplicated by
  `card.details`, so the pace/estimate/age facts comfortable's popover shows are not silently
  unreachable at the rail — this is an addition to the existing computed's input list, not a new
  component or a new VM field.

  **Three distinct facts, not one bundle (fixes finding 2's "history samples are separate from
  pace or reset age").** The round-2 draft's "chart's underlying facts" phrasing conflated these;
  they are independent pieces of `LimitRowVm` and this spec tracks each on its own:
  1. **Pace** (`row.pace.text`/`row.pace.projectedLimitText` — velocity and a projected-exhaustion
     estimate, `limits-view.ts:492-504`) — numeric and textual; already folded into `row.detail`
     (`limits-view.ts:516-517`) and so already reaches `denseDetails()`'s digest once included
     per the paragraph above.
  2. **Reset age / freshness** — two separate sub-facts in their own right: the reset instant
     itself (`row.resetRelative`/`row.resetTitle`, already in `row.detail`), and staleness of the
     *reading* (`row.stale`, §0.1's new field — "Last known"/"Stale", not when the window resets).
     Conflating "reset age" with "data staleness" would itself repeat the exact error finding 5
     separately flagged; they stay two cues, surfaced two ways (the reset text, and the stale
     badge from `statusBadgeFor`'s new branch, §0.1).
  3. **History samples** (`row.history`, the sparkline's raw numeric sequence, `limits-view.ts:
     581`) — this is the one fact that is genuinely visual-only: it is a *sequence* of past
     values, not a single number, so there is no single textual substitute for it the way pace
     and reset age have one. It is comfortable-only chrome (space-constrained at 360px) and does
     **not** gain a textual equivalent at the rail — `denseDetails()`'s digest carries pace and
     reset-age/staleness as text, but the history trend itself is simply not shown at this
     density, consistent with dense already dropping other visual-only affordances (the
     comfortable-only Details popover, `plan-limit-card.component.ts:223-257`). This satisfies
     "none of history, pace, or estimate/age cues may be silently dropped" (Requirement 2.8) as
     three separately-tracked facts, two of which gain a text path at the rail and one of which
     (history) is visual chrome that intentionally does not render at this density, not a dropped
     fact masquerading as covered by the other two.
- Sparse/simple provider (one window, e.g. a future single-window provider): same dense card,
  `n=1`; the "All windows (1)" disclosure still renders (consistent affordance) but expanding it
  shows the same single row already visible in the headline — acceptable, matches how the mockup
  itself still shows a disclosure control on single-window rows rather than hiding it
  conditionally. Whether this case instead gets the slim, no-disclosure treatment is deferred to
  architecture per `task-description.md`'s Decision — not settled here, because the approved
  mockup never demonstrates a single-window subscription provider.

## 3. Grid-level and list-level layout rules

### 3.1 Analytics grid — equal row heights, wrapping, zero percent repetition

`plan-limits-panel.component.ts`'s `.plan-limit-card-grid` stays:

```css
.plan-limit-card-grid {
  container-type: inline-size;
  display: grid;
  gap: var(--ptah-gap-field);
  grid-template-columns: repeat(auto-fill, minmax(min(20rem, 100%), 1fr));
}
```

This is already sufficient for defect 5 ("equal heights via CSS grid… wrapping to a new row") for
the outer card grid — **no new CSS is needed here, implementers must not add one at this level**.
CSS Grid's default `align-items: stretch` already makes every item in one row match the row's
tallest item; `plan-limit-card.component.ts` already opts into that stretch via `class="h-full"`
on the `<article>` plus `flex flex-col` + the footer's `mt-auto`. Concretely: if a 3-ring
Antigravity card and a 1-ring Codex card land in the same row, the row track sizes to
Antigravity's height and Codex's card (and its footer) stretch to match — that is "equal
heights… wrapping to a new row" with zero fixed pixel values. The rail's dense card, which has no
sibling row at all, is untouched by this rule and keeps sizing to its own content.

**The ban is narrower than the prior draft stated.** The user's actual rule bans a **fixed
`min-height` applied outside a grid-row context** (an explicit pixel/rem floor on
`.plan-limit-card` itself, which would misalign cards whose content is genuinely shorter). It does
**not** ban `grid-auto-rows` as a technique — `grid-auto-rows` sizes grid row *tracks*, which is
exactly the grid-row context the rule is scoped to, so it remains an available tool. Concretely,
`.plan-limit-pools--rings`'s new `repeat(auto-fit, minmax(13rem, 1fr))` (§2.2) is a nested grid
inside one card, not the outer card grid; if two side-by-side pool sections within one card need
their own row tracks to size evenly as rings wrap, `grid-auto-rows: minmax(min-content, 1fr)` on
`.plan-limit-pools--rings` is a legitimate, content-driven use of the same stretch principle as
the outer grid — it is not the banned fixed `min-height`, and implementers should reach for it
there if the ring wrap needs it rather than avoiding it on the mistaken belief that it is banned
outright.

Zero percentage repetition (mockup rationale item 3): with `layout="rings"`, `!dense()`, and at
least one window pool with a readable row, `plan-limit-metric` is not rendered (§1/§2.1), so that
card's percent exists in exactly one place — its own ring's center text. A usage-only/no-source
card (`c.pools.length === 0`) never triggers this condition, so its own single figure (in
`plan-limit-metric`, from `c.primary`) is the only place its figure appears either — the rule
still holds, it just has nothing to omit for that card kind.

### 3.2 Rail — list + disclosure

The rail is a vertical stack of dense cards (`provider-lane-limit-tile.component.ts`'s
`.plan-limit-block` wrapper, unchanged). Each card's own collapsed/expanded state (§2.8) is
local to that card — collapsing one provider never moves or resizes a sibling provider's card,
since each card's height is its own content height, not a shared grid row (there is no grid here,
just a column).

## 4. What is explicitly unchanged

- `PlanLimitCardVm`, `PlanLimitUsageOnlyVm`, `PlanLimitSpendRow`, `PlanLimitCardAction` — every
  field, every type (§1's one flagged addition to the **badge catalogue**, `limit-badges.ts`, is
  not part of this contract).
- `LimitPoolVm`, `LimitUnreadableVm` and `buildLimitPools`/`buildLimitPrimary`/`pickPrimaryRow`/
  `toneForPercent` — every selection and tone rule reused verbatim, none redefined. `LimitRowVm`
  gains exactly one user-authorized optional field (`stale?: boolean`, §0.1/Decisions); every
  other field is unchanged, and the field's optionality means this bullet's "no edits needed at
  existing call sites" guarantee still holds for every fixture, spec and producer that does not
  read it.
- Every RPC that fills these view-models, and every id (`providerId`, row `id`, pool `key`).
- The providers list (which providers appear at all) — out of scope per the task; nothing here
  adds, removes, or reorders a provider.
- `ProviderLaneLimitModel`/`StatsLimitViewModel` (the rail's own input types) — unchanged, and
  the rail host component (`provider-lane-limit-tile.component.ts`) is not touched: finding 1's
  fix removes the one input that would have needed a host binding (§2.3's
  `hasRealUsageEvidence()`, now derived entirely inside the shared card from the `vm`/`card`
  object both hosts already bind), so there is no longer anything for either host to wire.

## 5. Accessibility and contrast — criterion and pairs

**Criterion, stated numerically, per WCAG 2.1 §1.4.3/1.4.11**: normal text ≥4.5:1; large text
(≥24px regular weight, or ≥18.66px/14pt at bold/≥700 weight — the actual WCAG large-text
definition, not an assumption) ≥3:1; non-text graphical objects required to understand content
(a ring arc vs. its track) ≥3:1. **This spec does not assert that the ring's `xl`/`lg` center
text (1.375rem/22px, 1.125rem/18px, both `semibold`/600 weight) already qualifies as "large
text"** — 22px/600-weight and 18px/600-weight sit close to, but not cleanly inside, the
18.66px-at-bold(700) threshold most literally, and "semibold" (600) is not "bold" (700) by the
spec's own letter. Implementers must measure the real rendered pair in both themes during the
mandatory visual check (below) and apply the 4.5:1 normal-text ratio unless that measurement
affirmatively shows the rendered text meets the large-text size-and-weight test — do not assume
the fallback already applies.

**Pairs reused, not newly authored**: every ink in this spec is an existing, already-shipped
token — `CHART_TEXT`/`CHART_BG`'s `ok`/`warn`/`err` classes (`text-state-done` /
`text-state-need` / `text-state-err`, backed by `--ptah-state-ok/warn/err`), `text-base-content`
for ring center text, and the badge family's own documented ratio
(`--ptah-badge-fill-mix: 10%; /* warn ink on ptah-glass-light surface-2: 4.54:1 */` in
`ptah-tokens.css`). These are the same inks `ptah-meter`, `ptah-ring` and
`ptah-plan-limit-badge` already use in production today, in both themes — nothing here invents a
new color pairing for text or badges.

**Border/accent tokens — inherited usages kept, the one new declaration uses the in-file alias
(fixes finding 8).** `--ptah-gold` and `--surface-border`/`--surface-border-strong` are declared
in `apps/ptah-extension-webview/src/styles.css:68,141,251-252`, outside `ptah-tokens.css` — the
one file the task scopes "project design tokens" to. They are not "new hex": `plan-limit-pool.
component.ts:23` (`border-left: 2px solid var(--plan-limit-accent, var(--ptah-gold))`) and
`plan-limit-card.component.ts:66,98,109,118` (`border-left`/`border-top`/background all reading
`var(--surface-border)`/`var(--surface-border-strong)`) already use all three tokens today, in
the exact files this redesign modifies — these **inherited, already-existing** declarations
stay exactly as they are; this spec does not touch them (Decisions explains why rewriting them
to the alias would be a pure, unrequested consistency pass, not a fix). `ptah-tokens.css` itself
declares an in-file alias for the border pair — `--ptah-border-color: var(--surface-border)` and
`--ptah-border-color-strong: var(--surface-border-strong)` (`ptah-tokens.css:79-80`) — and this
spec's own **one brand-new** declaration, the `quiet` dashed-tile border in §2.3
(`plan-limit-card.component.ts`'s new `quiet()`-gated style), cites that in-file alias,
`--ptah-border-color-strong`, instead of reaching across files for `--surface-border-strong`
directly: unlike the inherited lines above, this line did not exist before this spec, so there
is no existing-code consistency argument for citing the cross-file token, and the alias keeps
every citation this spec newly introduces resolvable from inside `ptah-tokens.css` alone. The
new dense at-limit edge rule in §2.8 already uses `--ptah-state-err`, in-file, and needs no
alias at all.

**One pairing is genuinely new and not yet measured in-repo**: the ring *arc* (state ink) against
the ring *track* (`--ptah-ring-track` / `--ptah-ring-track-soft`) at `lg`/`xl` size on a glass
card surface — this exact combination (large ring, on a plan-limit card, both themes) has not
been used anywhere else in the app. Implementers must confirm this pair at ≥3:1 in both themes
during the mandatory Electron visual check this task already requires (CLAUDE.md "Product focus:
Electron first" — screenshots at 1440px Analytics / 360px rail, both themes) before calling the
surface done; if it fails, the fix is to use the track's `--ptah-ring-track` (not `-soft`) variant
at `lg`/`xl`, which is already slightly stronger, rather than inventing a new token. The same
visual-check pass must also measure the ring center text pair discussed above and the new dense
at-limit edge (`--ptah-state-err` against the dense row's own background) in both themes, and
record the actual measured ratios — not an assumption — before the surface is reported done.

## 5.1 Verification handoff (fixes finding 9 — the one NOT RESOLVED item)

This spec names widths, themes and the contrast measurements above, but the full verification
obligation lives in `task-description.md`, not here — this section is the explicit
cross-reference an implementer reading only `design-spec.md` needs so none of it is missed. It
does not restate or invent new content; it points at the requirement numbers that already exist.

- **Test coverage (`task-description.md` §4, Requirements 1-3).** Every new or materially
  changed component this spec introduces or edits — `plan-limit-ring-row.component.ts`,
  `plan-limit-card.component.ts`, `plan-limit-row.component.ts`, `plan-limit-pool.component.ts`,
  and the `statusBadgeFor`/`windowCount()` logic at each of their two call sites (§0.1, §2.8/§6.2)
  — needs dedicated Jest coverage per Requirement 1 (each card/row kind, status-never-color-alone,
  keyboard-operable disclosure), Requirement 2 (`buildLimitPrimary`/`pickPrimaryRow` and any new
  wrapper around them get their own direct selection-rule tests, independent of a rendering
  component), and Requirement 3 (the four existing specs —
  `plan-limits-panel.component.spec.ts`, `provider-lane-limit-tile.component.spec.ts`,
  `provider-limit-card.view-model.spec.ts`, `provider-limit-card-vm.spec.ts` — keep passing or
  are deliberately, visibly updated; none is silently deleted to make a failure disappear).
- **Mandatory Electron visual evidence (`task-description.md` §5, Requirements 1-3).** Before
  the PR is reported ready: screenshots of the Analytics grid at 1440px and the rail at 360px,
  both themes; the data shown must include at least one card/row in **each of the five states**
  — at-limit, stale/last-known, usage-only, no-source, and missing-key on an existing owner
  without readings (e.g. Ollama Cloud with a missing key) — so every branch this spec describes
  (§2.1-§2.8) is visibly exercised; and curated before-and-after images posted in a PR comment,
  captured from an isolated Electron instance, never the user's own running app. This is the
  same visual check CLAUDE.md's "Product focus: Electron first" already makes mandatory for any
  renderer-template/style change — this spec does not add a second, separate check, it is
  naming the one obligation that already applies.

## 6. Prototype de-risking snippets (inline, not new files)

### 6.1 Ring-row shape (`ptah-plan-limit-ring-row`, wraps the existing `ptah-ring`)

This component renders one row from `pool.readableRows` only (`LimitPoolVm.readableRows`, §1 new
component row) — by construction `row.percent !== null` for every row it is given
(`readableRows` is `rows.filter((row) => row.percent !== null)`, `limits-view.ts:684`), so
`ptah-ring`'s required `value = input.required<number>()` always receives a real number and the
null-handling question is resolved by **scope**, not by a runtime null check inside this
component. A window with no reading at all stays in its pool's folded `unreadable` line (§2.2)
and never reaches this component. **The compiler does not see that scope guarantee, though**
(fixes finding 6a): `row.measuredPercent` and `row.percent` are both still typed `number | null`
on `LimitRowVm` itself (`limits-view.ts:87,95`), and `readableRows: readonly LimitRowVm[]`
(`limits-view.ts:163,680-685`) is a plain filtered array, not a narrowed type — TypeScript does
not retroactively narrow the array element type from a `.filter()` call upstream of this
component's input boundary. Binding `[value]="row.measuredPercent ?? row.percent"` directly
would not type-check against `value = input.required<number>()`. Fix: a component-local computed
narrows it once, with the nullish fallback existing only to satisfy the type checker (the branch
it covers is unreachable by the scope guarantee above, which the comment states so a future
reader does not mistake it for a real data case):
```ts
// Unreachable by construction (readableRows already filtered row.percent !== null); the ?? 0
// exists only because `value` is `number`, not `number | null`, on the ring's own input.
protected readonly value = computed(() => this.row().measuredPercent ?? this.row().percent ?? 0);
```

```html
<div class="flex flex-col items-center gap-2" data-testid="plan-limit-ring-row">
  <span class="text-xs font-semibold text-base-content-muted">{{ row.label }}</span>
  <ptah-ring
    size="xl"
    [label]="row.label"
    [value]="value()"
    [max]="100"
    [tone]="row.tone"
    [centerTextWeight]="'semibold'"
    [centerText]="row.valueText"
    [valueText]="row.ariaValueText"
    [ariaLabel]="row.ariaLabel"
    [centerOnly]="true"
    [showValue]="true"
  />
  <span class="flex items-center gap-1 text-xs">
    <ptah-plan-limit-badge *ngIf="statusBadgeFor(row, null) as badge" [badge]="badge" />
    <button
      type="button"
      class="text-base-content-muted focus-visible:outline focus-visible:outline-base-content"
      [attr.aria-expanded]="detailsOpen()"
      [attr.aria-controls]="detailsOpen() ? detailsId : null"
      [attr.aria-label]="resetButtonName()"
      [ptahTooltip]="row.detail"
      (click)="toggleDetails()"
    >{{ resetButtonText() }}</button>
  </span>
  @if (detailsOpen() && row.detail) {
    <p [id]="detailsId" class="text-xs font-normal leading-4 text-base-content-muted">
      <span class="tabular-nums">{{ row.detail }}</span>
      @if (row.history; as history) {
        <ptah-sparkline size="xs" [area]="true" [values]="history" [tone]="row.tone" [label]="row.label + ' usage trend'" />
      }
    </p>
  }
</div>
```

Corrections from the prior draft, all confirmed against `ring.component.ts:122-151`:
- `[centerOnly]="true"` and `[showValue]="true"` are explicit property bindings, not bare
  attributes. `centerOnly = input(false)` and `showValue = input(true)` (`ring.component.ts:139,
  141`) carry no `booleanAttribute` transform, so a bare `centerOnly`/`showValue` attribute (no
  brackets) sets the input to the literal string `""`, which is falsy — `!this.centerOnly()` would
  then be `true` and, worse, the center-text block's own guard,
  `@if (!bare() && (showValue() || centerOnly()) && ...)` (`ring.component.ts:95`), would see both
  as falsy and render **no center text at all**. This was a real compile-safe-but-silently-broken
  defect, not a style nit — fixed by binding both explicitly.
- `[label]` is bound explicitly — it is `input.required<string>()`; Angular throws if it is left
  unbound, even though `centerOnly` suppresses its visual rendering (the side label+value block
  only renders `@if (!bare() && !centerOnly())`, `ring.component.ts:102-104`).
- The center text now binds `[centerText]`, not `[valueText]` — `valueText` only replaces the
  **side** value text and `aria-valuetext` fallback (`ring.component.ts:151,169-182`);
  `centerText` is the input that replaces the ring's own computed `${rounded()}%` center label
  (`ring.component.ts:145,170-172`). Binding `valueText` alone (the prior draft's mistake) leaves
  `centerText` unset, so `centerLabel` falls back to `${this.rounded()}%` — for an
  exhausted-but-unmeasured row (`row.valueText === 'No reading'`, a literal constant,
  `limit-primary.ts:38`) `row.percent` still carries a synthetic 100 so the arc can show full
  exhaustion (`limit-primary.ts:107-115`'s documented convention, reused unchanged), and without
  `centerText` the ring would print a bare **"100%"** in the center — exactly the "incomplete
  state rendered as a measured 100%" failure the review flagged. Binding `[centerText]="row.
  valueText"` instead makes the center literally read **"No reading"** for that row, because
  `row.valueText` already is that string for it; for every ordinarily-measured row `row.
  valueText` is the percent string ("71%") anyway, so this binding is correct for both cases with
  one expression, no branching needed in the template.
- **`[valueText]` binds `row.ariaValueText`, not `row.valueText` (fixes finding 6b).** These two
  diverge exactly for the exhausted-but-unmeasured case: `row.valueText` is the literal `'No
  reading'` (the correct *visual* center text, kept as `centerText` above), while `row.
  ariaValueText` is `'At limit'` for that same row (`unknownUsage && limitReached` branch,
  `limits-view.ts:538-542`) — the correct *spoken* value. `ptah-ring`'s own `ariaValueText`
  computed prioritizes its `valueText` input first (`ring.component.ts:178-182`), so binding
  `row.valueText` there (the prior draft's mistake) would have a screen reader announce "No
  reading" for a window that is, in fact, exhausted — the exact "synthetic full arc rendered as
  a measured value" failure in reverse (a textual, not visual, false negative this time). Binding
  `row.ariaValueText` instead makes the spoken value say "At limit" while the visible center
  still calmly reads "No reading," matching every ordinarily-measured row too, where `valueText`
  and `ariaValueText` already agree (`limits-view.ts:542`'s other branch). The row's `ariaLabel`
  (already bound, composed with amount/remaining/pace/reset) stays the full accessible
  description; `ariaValueText` is only the short value readout these two inputs disagree on.
- `statusBadge(row)` is replaced by `statusBadgeFor(row, null)` (§0.1's "Independent per-ring
  status") — `ownerStatus` is always `null` for a ring, never `c.status`, which the card now
  renders once, independently, in Zone 1 instead (§2.1).
- The reset-span caption is now a button with its own `detailsOpen` signal and `detailsId`,
  toggling a detail paragraph (text + sparkline) below the ring — the per-window detail
  disclosure §2.1 requires (fixes finding 2's remaining per-window-detail gap). Each
  `ptah-plan-limit-ring-row` instance owns its own `detailsOpen`/`detailsId`, exactly as
  `plan-limit-row.component.ts` does per comfortable row, so one ring's expanded detail never
  affects a sibling ring.
- **Ring size stays consistently `xl` for a single-window card and `lg` for a grouped pool's
  rings**, per §2.1/§2.2 — the `size` attribute in this snippet is the single-window case
  (`xl`); a grouped pool's own template instantiates this same component with `size="lg"`
  instead (§2.2), never the other way around, so the two call sites cannot drift apart.
- **The detail button's label is never empty (fixes finding 2's remaining "no visible detail
  trigger").** The prior draft's inline expression, `row.resetSpan ? 'Resets in ' + row.
  resetSpan : row.resetRelative`, renders an empty string — no visible text and no accessible
  name — whenever both `row.resetSpan` and `row.resetRelative` are `null` (a measured window
  with a useful detail but no reset instant at all, e.g. Claude's idle-spell `resets_at: null`
  case; `limits-view.spec.ts:280-285` proves this combination occurs on a real row). The fixed
  text keeps reset-time data and detail-availability data as what they are — two different
  questions — rather than conflating "no reset instant" with "no detail to show":
  ```ts
  // Visible fallback text — "Reset time unknown" is the exact phrase limits-view.ts:523 already
  // writes into `row.detail` for this precise combination, so the button's own visible text
  // agrees with what its own detail paragraph says, instead of inventing new wording.
  protected readonly resetButtonText = computed(() => {
    const r = this.row();
    return r.resetSpan ? `Resets in ${r.resetSpan}` : (r.resetRelative ?? 'Reset time unknown');
  });
  // Window-specific accessible name, mirroring plan-limit-row.component.ts's own detailName()
  // pattern (:265-269): the row's label is always appended, so a screen reader hears which
  // window this control belongs to, never a bare "Reset time unknown" with no window context.
  protected readonly resetButtonName = computed(() =>
    `${this.resetButtonText()}, ${this.row().label}`);
  ```
  This button never has an empty label or an empty accessible name, for every ring, in every
  state, and `row.label`/`resetButtonName()` stay separate from `row.detail`'s own pace/history/
  age text (the "Three distinct facts" fix in §2.8) — the fallback text answers only "when does
  this window reset," never standing in for the pace or history facts `row.detail` already
  carries independently.

### 6.2 Rail headline + disclosure (collapsed → expanded)

```html
@let primaryRow = pickPrimaryRow(c.pools);
@if (c.pools.length > 0) {
  @if (primaryRow) {
    <ptah-plan-limit-row
      class="plan-limit-headline-row"
      [row]="primaryRow"
      [density]="'dense'"
      [statusOverride]="c.status"
      [adjacentStatus]="true"
      [valueOverride]="c.primary?.value ?? null"
      data-testid="plan-limit-headline-row"
    />
  } @else if (c.primary) {
    <!-- No row carries a readable percent or an exhaustion fallback at all (finding 4b's
         "zero real windows" case can still reach here with a non-null c.primary, since
         buildLimitPrimary/densePrimary return null only when no pool has any row at all,
         which a non-empty c.pools array does NOT guarantee — see the @else branch below for
         when a pool is present but empty). Render the same "— · No reading" fallback the
         comfortable metric shows, via an empty track instead of a bar — reusing
         plan-limit-row.component.ts:137-142's own existing empty-track markup verbatim, not a
         new declaration (§5's finding-8 fix applies only to brand-new CSS, not to this reused
         expression) — so the headline never silently disappears. There is no row object here
         (`statusBadgeFor` needs one), so the status slot reads `c.status` directly instead.
         The title span drops `truncate` for `overflow-wrap: break-word; white-space: normal`
         (fixes finding 3's "D:1010 even adds a truncated provider title" — Requirement 3.4
         bans mid-word truncation for a card title in either layout, and this is a card title).
         The empty-track fallback value reads `--ptah-border-color-strong`, the in-file alias
         already adopted for every other brand-new declaration this spec introduces (§5, fixes
         finding 8's "use the in-file alias for the copied fallback" — this literal markup did
         not exist anywhere before this spec added it here, so unlike the inherited lines §5
         discusses, there is no existing-code citation to preserve). -->
    <div class="plan-limit-row plan-limit-row--dense" data-testid="plan-limit-headline-row">
      <span class="text-xs font-normal text-base-content-muted" style="overflow-wrap: break-word; white-space: normal">{{ c.title }}</span>
      <div class="h-2 min-w-0 rounded-full bg-[var(--ptah-meter-track,var(--ptah-border-color-strong))]" role="img" [attr.aria-label]="c.primary.ariaText"></div>
      <span class="text-right text-xs font-semibold tabular-nums">{{ c.primary.value }}</span>
      <span class="plan-limit-status">
        <ptah-plan-limit-badge *ngIf="c.status as badge" [badge]="badge" [compact]="false" />
      </span>
    </div>
  } @else {
    <!-- primaryRow is null AND c.primary is null — c.pools.length > 0 but every pool has zero
         rows (limits-view.ts:840-852's DEFAULT_POOL, pushed with rows: [] whenever there are
         no named pools and no ungrouped windows; limit-primary.ts:161-164 and
         limits-view.spec.ts:832-838 prove this makes buildLimitPrimary return null even inside
         this @if (c.pools.length > 0) branch — fixes finding 4's second half, "prints only a
         dash without the visible caption when a fallback does exist"). No row, no primary: show
         the dash AND the visible "No reading" caption text (never a bare dash alone), plus
         c.status independently — a hit does not require a primary to exist. -->
    <div class="plan-limit-row plan-limit-row--dense" data-testid="plan-limit-headline-row">
      <span class="text-xs font-normal text-base-content-muted" style="overflow-wrap: break-word; white-space: normal">{{ c.title }}</span>
      <div class="h-2 min-w-0 rounded-full bg-[var(--ptah-meter-track,var(--ptah-border-color-strong))]" role="img" aria-label="No reading"></div>
      <span class="text-right text-xs font-semibold tabular-nums">—</span>
      <span class="text-right text-xs font-normal text-base-content-muted">No reading</span>
      <span class="plan-limit-status">
        <ptah-plan-limit-badge *ngIf="c.status as badge" [badge]="badge" [compact]="false" />
      </span>
    </div>
  }
  @if (windowCount() > 0) {
    <button
      type="button"
      class="flex items-center gap-1 text-xs font-semibold"
      [attr.aria-expanded]="expanded()"
      [attr.aria-controls]="bodyId"
      (click)="expanded.set(!expanded())"
    >
      All windows ({{ windowCount() }})
      <lucide-angular [img]="ChevronDown" class="size-3 motion-safe:transition-transform" [class.rotate-180]="expanded()" aria-hidden="true" />
    </button>
    <div [id]="bodyId" class="plan-limit-pools" [hidden]="!expanded()">
      <!-- unchanged ptah-plan-limit-pool × N, layout="bars"; includes primaryRow's own window
           again. Every row in this body — not only the headline above — gets
           [adjacentStatus]="true" via plan-limit-pool.component.ts's own density-gated binding
           (§1/§5), so a warn/ok/at-limit row shows its status word next to its reset here too.
           [statusOverride]/[valueOverride] stay at their defaults for every row here: only the
           headline instance above is the card's one sole-visible-figure row. -->
    </div>
  }
}
```

Corrections from the prior draft (fixing findings 2, 4 and 5):
- There is exactly **one** headline render (`ptah-plan-limit-row` for `primaryRow`, or the
  fallback block when `primaryRow` is `null` but `c.primary` is not), not a separate big-percent
  metric plus this row — see the rewritten §2.8 above for why. Three new inputs, all
  presentation-only and parallel to the row's existing `emphasis` input (`plan-limit-row.
  component.ts:228`), are set on this headline instance: `statusOverride` (the owner-level
  override), `adjacentStatus` (opt into §0.1's full near-limit/healthy rank instead of `row.
  badges` alone) and `valueOverride` (`c.primary`'s already-formatted figure, replacing the
  row's own possibly-stale column text — fixes finding 4a). The expanded list's own rows below
  this snippet leave `statusOverride`/`valueOverride` at their defaults (only `adjacentStatus`
  is now also set there, density-gated — see the next bullet), so they are otherwise
  byte-identical to today; comfortable bars-layout rows elsewhere in the app are untouched by
  any of this. See Decisions for the evidence behind scoping `statusOverride`/`valueOverride`
  to this one row.
- `[adjacentStatus]="true"` is **no longer scoped to this one headline row alone** (fixes
  finding 5's "route the opt-in through the expanded rail rows too"): `plan-limit-pool.
  component.ts`'s own row loop now sets `[adjacentStatus]="density()==='dense'"` on every row it
  renders (§1), so every applicable row in the expanded body below also shows its status word
  next to its reset, matching `T:204-207` and the mockup's expanded-row precedent
  (`C:1220,1293`). Comfortable (bars, Analytics) rows still get `false` from that same binding,
  unaffected.
- `windowCount()` is the disclosure-count fix from §2.8 — every real row, readable or not,
  excluding generated placeholders, with a wholly-unreadable pool folding to one line (see the
  §2.8 code block for the exact reducer). The button renders only when `windowCount() > 0`
  (fixes finding 4b's "handle zero real windows without an empty toggle") and, when `windowCount
  () === 1`, still renders per the "sparse provider" bullet above (consistent affordance).
  Whether architecture later narrows this to hide the disclosure at `n === 1` is the one point
  this spec leaves deferred, per `task-description.md`'s own Decision.
- The chevron's rotation transition is `motion-safe:transition-transform`, not a bare
  `transition-transform` (fixes finding 4c) — see §2.8's "Chevron icon" bullet for why a
  Tailwind variant replaces the prior draft's non-exported-helper citation.
- The expanded body div is now **always mounted**, toggled with `[hidden]`, not removed from the
  DOM by `@if (expanded())` — so `aria-controls="{{bodyId}}"` always points at a real element.
  The prior draft's `@if`-removal meant `aria-controls` pointed at a nonexistent id whenever
  collapsed, which fails the "correct `aria-expanded`" cross-cutting requirement in spirit (an
  `aria-controls` target must exist) even though `aria-expanded` itself was present.

## Decisions

- **Ring sizes reuse `ptah-ring`'s existing `lg`/`xl` steps** (96px single-pool, 112px
  single-window) instead of defining a new size. Evidence: `chart.types.ts`'s `PtahRingSize`
  already includes `lg`/`xl` with dedicated size/center-text tokens; the mockup's own "rings need
  more height" note (item 10) is satisfied by the tallest existing step. Reversible: a size key is
  a one-line change if a developer finds 112px still too short.
- **No grid CSS change for equal row heights on the *outer* Analytics card grid** (§3.1).
  Evidence: default CSS Grid `align-items: stretch` plus the card's existing `h-full`/flex/
  `mt-auto` footer already produce the required behaviour there, so adding anything at that level
  would be redundant. This decision is now scoped to the outer grid only — the review correctly
  found the prior draft's blanket "`grid-auto-rows` is banned" statement too broad: the user's
  rule bans a *fixed* `min-height` *outside* a grid-row context, not `grid-auto-rows` itself, which
  remains available for the new nested `.plan-limit-pools--rings` grid (§2.2/§3.1) if the
  side-by-side pool wrap needs it. Reversible: nothing to revert at the outer grid; the inner
  grid's `grid-auto-rows` is a one-line addition/removal if a developer finds it unnecessary once
  implemented.
- **Two named sibling pools render side by side via a `layout()==='rings'`-only modifier on
  `.plan-limit-pools`, not by stacking them** (§2.2). Evidence: `B:78-90` and both variation-B
  screenshots show "Gemini Models"/"Claude and GPT Models" side by side; the existing single-
  column rule (`plan-limit-card.component.ts:90-96`, `§P6`) is explicitly scoped in its own
  comment to why **bars** need one scan column, a reason that does not carry over to rings.
  Reversible: the new modifier class and its one CSS rule can be dropped without touching the
  bars-layout rule it leaves untouched.
- **The `.plan-limit-pools--rings` track minimum is `calc(var(--ptah-ring-size-lg, 6rem) +
  var(--ptah-space-3, 0.75rem))`, derived from the ring size that grid actually renders, not a
  flat guess** (§2.2). Revised from round 1's flat `minmax(13rem, 1fr)` after finding 3 showed
  that figure needed over 26rem of card content width for two tracks, which the outer Analytics
  grid's 20rem card minimum (and the ~22.3rem content width this spec computed at a 1440px/
  3-column reference case, §2.2) cannot reliably supply, while each pool section's own rows
  already wrap internally (`flex flex-wrap`, §2.1/§2.2) so a section's track only has to fit one
  ring, not every ring in that pool. Evidence: the ring's own `lg` size token
  (`--ptah-ring-size-lg: 6rem`, `ptah-tokens.css:505`, already the size §2.2 renders) plus one
  padding step is the one number this grid is actually built from; the review's own sanity check
  ("two 6rem rings can fit there while the proposed groups cannot") confirms the order of
  magnitude. Reversible: a one-line `calc()` change if a future size step (e.g. a new `md` ring)
  changes which token this grid should reference.
- **The dense status column drops its fixed `2.75rem` width for `min-content` + `flex-wrap:
  wrap` when `adjacentStatus()` is set, and the badge inside it is always `[compact]="false"`
  in that case** (§1/§5). Evidence: the fixed-width column plus `[compact]="dense()"`
  (`plan-limit-row.component.ts:187`) is what produced finding 5's icon-only, word-hidden badge
  (`plan-limit-badge.component.ts:66`'s `[class.sr-only]="compact() && icon() !== null"`) and
  forced a badge-or-reset choice instead of both; wrapping is the minimal change that lets both
  coexist without inventing a wider fixed width that would not reliably fit every combination of
  badge text and reset span length either. Reversible: one CSS rule and one binding change,
  independent of every other decision here.
- **The rail headline's figure binds `[valueOverride]="c.primary?.value ?? null"` on
  `plan-limit-row.component.ts` rather than mutating or re-deriving the row object itself**
  (§2.8/§6.2). Evidence: `columnValue()` (`plan-limit-row.component.ts:276-279`) reads `r.
  percent`/`r.valueText` directly, and for a reached-but-contradictory row `r.percent` is the
  bar's synthetic 100 while `r.valueText` is the stale measured reading (`limits-view.spec.ts:
  892-916`'s proof case) — `c.primary.value` (`buildLimitPrimary`/`densePrimary`) is the function
  that already resolves this correctly, so overriding the one column that disagrees is simpler
  and safer than constructing a second, parallel row object or duplicating `buildLimitPrimary`'s
  logic inside the row component. Reversible: one new optional input, defaulted `null`
  (no-op everywhere else); dropping it reverts the headline to reading the row directly.
- **The rail disclosure chevron's rotation uses Tailwind's `motion-safe:` variant, not a
  shared/exported reduced-motion helper** (§2.8/§6.2). Evidence: `plan-limit-row.component.ts`'s
  own `prefersReducedMotion()` (`:15`) is module-local, not exported, so it cannot be imported
  into `plan-limit-card.component.ts`; exporting it would be a new shared-module surface this
  spec does not otherwise need, while `motion-safe:` is both already an established pattern in
  this codebase (`background-agent-strip.component.ts:271`, `inspector-agents-section.
  component.ts:165`) and a plain utility class with no new import at all. Reversible: switching
  to an exported helper later is a class-for-binding swap, not a structural change.
- **Every per-window ring resolves its own status via `statusBadgeFor(row, null)`; `c.status`
  renders once, independently, in the card's header-right slot exactly when Zone 2 is omitted**
  (§0.1/§2.1/§2.4). Evidence: `c.status` can name a different pool's state, a scoped owner hit
  (`owner-limit-hit.ts:55-84`), or the neutral "Last known" rewrite
  (`provider-limit-card.view-model.ts:648-669`) — none of which is guaranteed to be about the
  specific window a given ring renders, so threading it into every ring as `ownerStatus`
  (round 1's approach) risked a healthy ring inheriting an unrelated pool's exhaustion. Hoisting
  it to one header badge, gated on the same condition that omits Zone 2 (ring reasons in §2.1,
  no-source reasons in §2.4), guarantees it never renders twice and never needs a pool-scoping
  rule this spec would otherwise have to invent. Reversible: the header badge and the `null`
  argument are independent of every other per-ring binding; restoring `ownerStatus` to `c.status`
  on each ring (and removing the header badge) fully reverts to round 1's behaviour.
- **The rail's headline is one `ptah-plan-limit-row` (with new `statusOverride`/`adjacentStatus`
  inputs), not a separate big-percent metric plus that row** (§2.8). Evidence: the prior draft
  rendered the figure three times (metric, headline row, expanded-disclosure repeat);
  Requirement 2.1 asks for one row with "percentage, a bar, and its reset text," which
  `ptah-plan-limit-row` already is. Folding `c.status` into that one row via
  `statusOverride`/`statusBadgeFor` (§0.1) keeps the owner-level override visible without
  reinstating the separate metric zone. Reversible: dropping `statusOverride` reverts the row to
  its current behaviour everywhere else it is used.
- **The near-limit/healthy/at-limit adjacency upgrade (§0.1's `statusBadgeFor` rank beyond `row.
  badges` alone) is gated behind a new `adjacentStatus` input on `plan-limit-row.component.ts`,
  defaulted `false`, and set from `density()==='dense'` at `plan-limit-pool.component.ts`'s own
  row loop (so every dense row gets it, every comfortable row does not) rather than scoped to
  the rail's one headline-row instance alone.** Revised from round 1's narrower scoping after
  finding 5's explicit "route the opt-in through the expanded rail rows too" and `T:204-207`'s
  "every applicable row" wording, plus the mockup's own expanded-row precedent (`C:1220,1293`).
  Evidence: `plan-limit-row.component.ts`'s own status column today shows a badge only when
  `r.badges.length > 0` (confirmed at `plan-limit-row.component.ts:189-199`); a `warn`/`ok` row
  with no badges falls through to plain reset text. The boundary that matters is **density**, not
  "one row vs. every row" — gating on `density()==='dense'` at the one call site
  (`plan-limit-pool.component.ts`) still keeps every comfortable bars-layout row (Analytics)
  byte-identical to today, which is the regression the round-1 scoping was actually protecting
  against; it was never about limiting the adjacency to a single dense row, and round 1's
  narrower framing undercounted what the rail itself needed. Reversible: either direction is a
  one-line change at that one call site.
- **Disclosure count `n` = every real window (readable or genuinely unreadable) across every
  pool, including the headline's own window, excluding generated placeholders, with a
  wholly-unreadable pool folding to its one summary line** (§2.8/§6.2), computed via the
  `windowCount()` reducer in §2.8. Revised from round 1's `pools.reduce((sum, p) => sum + p.
  readableRows.length, 0)` after finding 4b showed it undercounts a pool with both a measured
  and a real-but-unreadable window (1 instead of 2). This still mirrors `task-description.md`'s
  own resolved Decision (count (b), not "remaining") and still matches the approved mockup's two
  demonstrated cases (`C:1203-1233` Codex "All windows (2)"; `C:1576,1628` Antigravity "All
  windows (3)"), because neither mockup card has a real-unreadable row mixed with readable ones
  — the formula change only affects the previously-undercounted case, not either reference.
  `LimitRowVm.state === 'placeholder'` (already an existing value on the existing field,
  `limits-view.ts:79`) is what distinguishes a generated fill-in from a real reported-but-
  unreadable row — no new field needed for this part. The "wholly-unreadable pool folds to one
  line" half of the rule is unchanged from round 1 and still a reversible default for the
  question `task-description.md` explicitly leaves to architecture.
- **The dense at-limit row edge is a new, row-scoped CSS rule
  (`.plan-limit-row--dense[data-state='limit-reached']`), not a reuse of an existing border**
  (§2.8). Evidence: `.plan-limit-card--dense` has a zero `border-left` today
  (`plan-limit-card.component.ts:69-71`) and `.plan-limit-pool--active` denotes "pool in use," a
  different fact (`plan-limit-pool.component.ts:22-23`) — neither is safe to repurpose for
  "exhausted." Reversible: one CSS rule, removable without touching either existing class.
- **Inherited `--ptah-gold`/`--surface-border`/`--surface-border-strong` usages stay as cited;
  only this spec's one brand-new declaration (the `quiet` dashed-tile border, §2.3) cites
  `ptah-tokens.css`'s own `--ptah-border-color-strong` alias instead** (§5). Revised from round
  1's blanket "stay as cited everywhere" after finding 8 pointed out that the quiet-tile line
  did not exist before this spec, so it has no existing-code consistency argument the way the
  inherited lines do. Evidence: `plan-limit-card.component.ts:66,98,109,118` and
  `plan-limit-pool.component.ts:23` already read the raw cross-file tokens directly, in the
  exact files this spec modifies, for lines this spec does not touch — rewriting those to the
  alias would be an unrequested, unrelated consistency pass; `ptah-tokens.css:79-80`'s
  `--ptah-border-color-strong` alias resolves to the identical custom property value, so the new
  line's behaviour is unchanged, only its citation is scoped inside the one file the task scopes
  tokens to. Reversible: either name resolves to the same CSS custom property value; a future
  consistency pass could rename the inherited call sites file-wide without affecting this spec's
  behaviour, or the new line could cite the raw token instead with zero visual difference.
- **The new `healthyBadge()`/`nearLimitBadge`/`atLimitBadge` re-exports go through the existing
  three-hop barrel (`limits-view.ts` → `plan-limits/index.ts` → `utils/index.ts`), not a new
  barrel file** (§1 "New, flagged"; corrected from round 2's "two-hop" wording, which omitted
  the third, previously-missed file — fixes finding 7). Evidence: every other cross-package
  plan-limits export already flows through this exact path; `nearLimitBadge`/`atLimitBadge`
  happen to not be re-exported today only because nothing outside `limits-view.ts` needed them
  directly before this spec. Reversible: removing the three names from the three export lists
  fully reverts this change.
- **The rail's "Shown in headline" tag on the expanded duplicate of the primary row (visible in
  the mockup's expanded screenshot) is NOT specified as a requirement.** It would need a new
  `rowId` on `PlanLimitPrimaryVm` to match the headline row against its duplicate inside the
  expanded pools — an additive VM field the task's explicit rail bullet list does not actually
  ask for (it asks for headline + disclosure + correct tone/trust/adjacency, not for this tag).
  `pickPrimaryRow` already returns the row object itself, so a future implementer could add this
  highlight via reference equality with no VM change at all if it turns out to matter. Decision:
  omit it to keep the VM change surface at zero for this spec. Reversible: a future task can add
  the optional field, or the reference-equality check, without touching this spec's other
  decisions.
- **`quiet` dashed-tile variant is a new boolean input, not a new component.** Evidence: the only
  difference from today's card is border-style and fill, via the existing `--surface-border`
  background token and the new declaration's `--ptah-border-color-strong` alias (see the border-
  token decision above); a second component would duplicate all four zones for a one-line CSS
  difference. Reversible: trivially invertible by flipping the boolean's default.
- **`quiet()` is driven by `hasRealUsageEvidence()`, a component-internal computed derived from
  `vm().primary.muted` — not a new host-set input, and not `usageOnly && !pools` alone**
  (§2.3/§2.4; revised from round 2's rejected approach). Evidence for dropping the input
  entirely rather than fixing its binding: finding 1 showed two independent defects in the
  round-2 `usageEvidence` input — (a) gating on `owner.status === 'no-usage-source'` is the
  wrong signal, because `provider-limit-card-vm.spec.ts:80-105,132-136` and
  `provider-limit-card.view-model.ts:503-525,640-645` both prove that exact status can co-occur
  with a real promoted figure ($0.04, 20.9k tokens, or a hit), so status-gating would suppress
  real, currently-visible data; (b) the rail host never bound the input at all
  (`provider-lane-limit-tile.component.ts:24-26` binds only `[vm]="p.card"`, and
  `ProviderLaneLimitModel`/`stats-limit-view-model.types.ts:320-335` carries no status/snapshot
  field to bind from), so it would have silently defaulted to `false` on every rail card. Both
  hosts already bind the full `PlanLimitCardVm` (`vm`/`card`), and that object's own `primary.
  muted` already distinguishes a genuinely-empty owner from a promoted-usage one on both hosts
  (`promoteUsageCell`/`apiKeyUsageOnly`/`usagePrimary`'s real-cell branches all set `muted:
  false`; every no-evidence branch sets `muted: true`) — so reading it inside the shared
  component needs no new input, no host-template change, and no new field anywhere. `c.status`
  (a hit) is deliberately excluded from this check for the reason given in §2.3: it is an
  independent fact that already renders once in the header whenever Zone 2 is omitted, on both
  the `hasRealUsageEvidence()` and `!hasRealUsageEvidence()` branches alike. Reversible:
  reverting `hasRealUsageEvidence` to read `usageOnly && !pools` alone fully reverts to round 1's
  (incorrect, per finding 1) unified treatment; this is a pure-function change inside one
  component, touching no VM, no RPC, and no host file.
- **`LimitRowVm` gains one new, additive, OPTIONAL field, `stale?: boolean` (user-authorized,
  decisions.md #8), mirroring the already-computed-but-unexposed local in `buildRow`** (§0.1).
  A presentation-only derivation was checked first and rejected: `healthyBadge()` must not be
  assigned to a stale-but-not-`dimmed` row (finding 5), but `dimmed` only reflects `state ===
  'aged'` (`limits-view.ts:456`), while the row's own separate observation-age check
  (`limits-view.ts:472-474`, the `FRESHNESS_MS` disjunct) has no other exposed signal on
  `LimitRowVm` that could reconstruct it — so no combination of today's existing fields
  (`dimmed`, `tone`, `badges`) reproduces `stale` for that disjunct, and a presentation-only fix
  would have silently missed exactly the case finding 5 flagged. Making the field **optional**
  (not the round-2 draft's required `stale: boolean`, which the review correctly flagged as a
  contract-shape change even though it was additive) satisfies the user's exact authorization:
  every existing `LimitRowVm` object literal — every fixture, every `.spec.ts`, every other
  producer — keeps compiling unchanged, because TypeScript never requires an optional property.
  This is additive to `LimitRowVm` only, never to the frozen `PlanLimitCardVm`, and introduces no
  RPC/wire-type/persisted-storage/id change, matching Requirement 3.6's exception exactly.
  Reversible: one optional field, one assignment at the row's return (`emptyRow`/`placeholderRow`
  omit it, which is valid for an optional field); dropping it reverts `statusBadgeFor`'s new
  stale branch and its healthy gate to `!row.dimmed` alone — the pre-authorization behavior.
- **Each `ptah-plan-limit-ring-row` owns its own `detailsOpen` signal and `detailsId`, reusing
  `plan-limit-row.component.ts`'s existing detail-disclosure markup rather than a shared/lifted
  state** (§2.1/§6.1). Evidence: comfortable rows already scope their own disclosure state
  per-row (`plan-limit-row.component.ts:233`'s `detailsOpen = signal(false)` is an instance
  field); mirroring that per-ring, rather than one shared "which ring is open" signal on the
  pool, keeps multiple rings independently expandable at once and needs no new coordination
  logic. Reversible: a future task could lift this to a single-open-at-a-time accordion without
  touching any other decision here.

---
