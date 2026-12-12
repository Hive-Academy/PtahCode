# TASK_2026_2451_91e5 — Visual specification: block-shadow cards in the session-inspector rail

Container-only restyle of two rail sections. Short paths are the ones defined at the top of
`parity-inventory.md` (`ILL`, `PLT`, `CARD`, `TSK`, `STY`, `TOK`, `POOL`, `ROW`, `DISC`).

Every colour below was computed from the real theme channels in
`apps/ptah-extension-webview/tailwind.config.js:171-239` (`anubis`) and `:240-300` (`anubis-light`),
resolved through the `--surface-*` / `--elev-*` recipes at `STY:245-262`. Contrast figures are WCAG
2.x ratios computed from those channels (sRGB compositing), re-measured for revision 2 with
`.ptah/tmp/contrast-2451.mjs`. The criterion applied is **WCAG 2.2 AA**: 4.5:1 for text (every
label in these cards is under 18.66px bold / 24px, so the large-text exception never applies) and
3:1 for the card edge and the block shadow under 1.4.11 non-text contrast.

**Scope of these figures: solid themes only.** They are `anubis` and `anubis-light` ratios. Neither
theme has a glass flag, so no glass rule can fire on them (`## Glass mode`). Glass contrast is
**not** measured here and is **not** claimed — it is an open item for the Electron visual review.
There are no `estimated` numbers left in this spec: a figure is either measured in a solid theme or
declared unverified.

---

## Intent

The plan-limit provider item and the TASK card become the same object: a card with no opaque plane,
a 1px edge and a solid zero-blur offset shadow in one new ink. Nothing else changes — no DOM node,
no `aria-*`, no text, no behaviour, no density switch, no dashboard change. The plan-limit item gains
a container it never had; the TASK card trades `bg-surface-2` + `--elev-shadow` for the block recipe.
The four nested `bg-surface-1` wells that sit directly on the TASK card drop their fill so the card
stays the only plane; the document preview, which sits inside the filled Documents drawer, keeps its
fill.

---

## Tokens

> **Correction after implementation (Electron visual review, finding V2).** The shipped CSS carries
> **eight** custom properties, not the six this section first listed. The code-style review of the
> implementation asked for a token pair for the focus shadows, so that the offset magnitude stops
> living in four literal positions across two libraries. These two were added in the fix round:
>
> | token | value | why |
> | --- | --- | --- |
> | `--elev-block-shadow-strong` | `4px 4px 0 0 var(--elev-block-ink-strong)` | The focus-visible offset of the TASK card. |
> | `--elev-block-shadow-strong-sm` | `3px 3px 0 0 var(--elev-block-ink-strong)` | The focus-visible offset of a plan-limit item, and of the TASK card at or below a 380 px container. |
>
> Read "six" as "eight" throughout this section. Everything else in it is unchanged and shipped
> as written.
>
> **Second correction (finding V3).** The CSS text in this document writes the opaque fallback as
> `@media (prefers-contrast: more)`. The shipped rule is
> `@media (prefers-reduced-transparency: reduce), (prefers-contrast: more)`. The style review showed
> that every rule in `styles.css` that turns a translucent fill opaque pairs the two queries, and
> that the bare query is reserved for raising edge contrast. Without the pair, these cards would be
> the only translucent surface in the renderer that a reduced-transparency user does not get opaque.

All eight tokens go in **`apps/ptah-extension-webview/src/styles.css`**, in the "SEMANTIC SURFACES +
ELEVATION" block — the default values appended to `:root, [data-theme] { … }` (`STY:245-256`, after
`--elev-shadow-raised`), the dark values appended to `[data-theme-mode='dark'] { … }`
(`STY:258-262`, after `--elev-shadow-raised`). They are **not** added to `TOK`. The precise reason,
corrected: `TOK` *does* carry per-mode overrides — `:root[data-theme-mode='light']` at `TOK:369-372`
and `TOK:390-398`, and `:root[data-theme='anubis-light']` at `TOK:327-329` and `TOK:350-356` — but
**none of them is in the card family**, which is defined once with no mode split (`TOK:423`,
`TOK:445`). Adding the first per-mode card token to `TOK` would split that family's source of truth
across two files, while `STY:245-262` already owns both the `--surface-*` / `--elev-*` recipes and
the `[data-theme-mode='dark']` block they need. A `--ptah-*` alias on top would be a third copy.

Naming follows the two families already in that block: `--surface-*` for fills, `--elev-*` for
shadows. The ink is mixed **with `oklch(var(--b1))`, not with `transparent`**, so it resolves to an
opaque colour: its contrast is then deterministic in solid themes *and* with the glass scene behind
it (see `## Glass mode`).

| token | dark value (`anubis`) | light value (`anubis-light`) | file and insertion point | why |
| --- | --- | --- | --- | --- |
| `--elev-block-ink` | `color-mix(in oklch, oklch(var(--bc)) 55%, oklch(var(--b1)))` → `#837d7d` | `color-mix(in oklch, oklch(var(--bc)) 50%, oklch(var(--b1)))` → `#957a7f` | default in `STY:245-256`; dark override in `STY:258-262` | The one colour the card edge and the block shadow share, so a single measurement guarantees both. Channel-derived, so every one of the **35** registry themes (`theme.service.ts:107-143`) resolves a value. Dark is mixed 5 points harder because the dark card can sit over a bright patch of a glass scene. 4.56:1 (dark) / 3.67:1 (light) vs the rail. |
| `--elev-block-ink-strong` | `color-mix(in oklch, oklch(var(--bc)) 70%, oklch(var(--b1)))` → `#a49e9c` | same expression → `#6b4d5e` | same two places (dark needs no separate value; the expression is shared, listed in the default block only) | Focus-within edge. 7.03:1 (dark) / 6.91:1 (light) vs the rail — a clear step up from the resting ink without adding a second outline. |
| `--elev-block-shadow` | `4px 4px 0 0 var(--elev-block-ink)` | identical | default block only | The TASK card offset. Zero blur, zero spread — the literal block shadow. |
| `--elev-block-shadow-sm` | `3px 3px 0 0 var(--elev-block-ink)` | identical | default block only | The plan-limit item offset, and the TASK card below a 380 px container. Three stacked plan-limit items need an offset that clears the existing 8 px grid gap. |
| `--surface-block-fill` | `color-mix(in oklch, oklch(var(--bc)) 2%, transparent)` → `#17171b` over the rail | `color-mix(in oklch, oklch(var(--bc)) 3.5%, transparent)` → `#f3efee` over the rail | default in `STY:245-256`; dark override in `STY:258-262` | The "transparent" fill: a wash, not a plane (see the justification below). **Dark is capped at 2% by the status pills, not by taste** — the 11px pill at `TSK:641-661` and the re-check error at `TSK:618` are `bg-transparent` and inherit this fill, and `--state-ink-err` `#ef4444` reaches the 4.5:1 text floor at about 4.4% alpha. Light runs at 3.5% because ink on cream darkens the plane faster and its state inks are dark on light, so they *gain* contrast as the fill deepens. |
| `--surface-block-fill-hover` | `color-mix(in oklch, oklch(var(--bc)) 3.5%, transparent)` → `#1a1a1e` over the rail | `color-mix(in oklch, oklch(var(--bc)) 7%, transparent)` → `#ebe7e8` over the rail | same two places | Hover feedback inside the pill budget: the step from the resting fill is 1.03:1 (dark) / 1.07:1 (light). The dark hover is deliberately shallow — 3.5% leaves `#ef4444` at 4.59:1, and 4% would leave it at 4.54:1 with no margin for a future ink change. |

There is **no new border token**: the edge is `1px solid var(--elev-block-ink)`. `--surface-border`
is deliberately not used for the card edge — it measures 1.42:1 (dark) / 1.33:1 (light) against the
rail and cannot carry a card boundary at 3:1. It stays in use for the *separators* inside the card
(`TSK:1630`, `:1657`, `:1679`), which are decorative dividers, not the container.

### Why a wash and not full transparency

Every figure below is `base text / muted text / weakest state ink`. The state inks are the ones the
card's own 11px pills use (`--state-ink-*`, `tailwind.config.js:202-206` and `:280-284`): dark's
weakest is `--state-ink-err` `#ef4444`, light's is `--state-ink-idle` `#6b6570`.

| | dark (`anubis`) | light (`anubis-light`) |
| --- | --- | --- |
| rail backdrop (`aside[data-inspector-dock]` is `bg-base-100`, `canvas-inspector-dock.component.ts:177`) | `#131317` | `#faf7f5` |
| card fill composited on it | `#17171b` — a 1.04:1 step off the rail | `#f3efee` — a 1.07:1 step |
| text and inks inside the resting card | **14.30 / 5.83 / 4.74** | **14.86 / 5.63 / 4.94** |
| the same, on the hover fill | 13.86 / 5.65 / **4.59** | 13.85 / 5.25 / **4.61** |
| the same on today's TASK card (`bg-surface-2`) | 13.89 / 5.66 / 4.60 | 14.21 / 5.39 / 4.73 |
| the same with a *fully* transparent card | 14.86 / 6.06 / 4.92 | 15.91 / 6.03 / 5.29 |

Measured against full transparency the wash costs the **base tier** 0.56 points dark and 1.05 light,
and the **muted tier** 0.23 and 0.40 — the two tiers move at different rates and are not
interchangeable. Against *today's* card the wash is a small gain in every tier (base +0.41 dark /
+0.65 light, muted +0.17 / +0.24). The binding number is neither: it is the weakest state ink, which
the fill must keep above 4.5:1 at rest **and** on hover. Dark has 0.24 points of headroom at rest and
0.09 on hover; light has 0.44 and 0.11.

What the wash buys is a reading plane the text keeps when a glass scene is behind the card, and it is
the only thing standing between 11px pill text and a photograph. What it does not buy, honestly, is
much of an interior: at 2% alpha the dark fill is a 1.04:1 step off the rail — perceptible as a
faint lift on a large area, not as a plane. In dark mode the 1px ink edge, not the fill, is what makes
the card read as a container. **Decision: keep the wash, at the highest alpha the status pills
tolerate — 2% dark, 3.5% light — rather than full transparency.**

---

## Plan-limit item

### Where the change lands

**On the `PLT:27` wrapper, not in a `dense`-only branch of `CARD`.** Reasons, in order:

1. `PLT` has **one production importer**: `ILL:2,8`. Beyond it there is one barrel re-export
   (`chat-ui/src/index.ts:135`) with no further consumer, and one test locator
   (`plan-limits-visual.e2e.spec.ts:133-150`) that renders the rail itself — a harness, not a
   consumer. `PLT` renders **only** in the rail, so the dashboard card
   (`PlanLimitsPanelComponent`, `comfortable` density) cannot see the change. A `dense`-only branch in `CARD` would also be rail-only today, but it
   would put a rail-specific frame inside a shared `@ptah-extension/ui` component and make
   `density="dense"` mean "has a block card" for every future caller.
2. `PLT:27` is already a `<div>`. Nothing is added, so `ILL.spec:28` and `:57` (`<section>` count)
   and `ILL.spec:29` (no `button`) hold unchanged — caution 2 of the inventory.
3. The wrapper encloses the dense card **and** the extra tiles (credits / individual allowance /
   local usage, `PLT:30, 110-126`). Framing at `PLT:27` puts those lines inside the provider's card
   instead of orphaning them under it. Framing inside `CARD` would leave them outside.

`CARD` is not edited at all. `.plan-limit-card--dense { border-left: 0 }` (`CARD:54-56`) and the
`!dense()` bindings (`CARD:89-91`) stay exactly as they are.

### The `.provider-card` fallback path (`PLT:33`, styles `PLT:129-134`)

The two paths must not stack into a double card, and they must not look different. Both get the same
recipe from **one** rule, by listing both selectors. `.provider-card` keeps its class name (it is the
hook for `role="group"`, `aria-label` and `data-provider-id`) but **loses its own fill, radius,
padding and the inset ring** — the whole of `PLT:129-134` is replaced:

```css
/* replaces .provider-card { … } at PLT:129-134 */
.plan-limit-block,
.provider-card {
  border-radius: var(--ptah-card-radius-inset);      /* 0.5rem — the value .provider-card already used */
  padding: var(--ptah-space-2);                      /* 0.5rem */
  background: var(--surface-block-fill);
  border: var(--ptah-border-width) solid var(--elev-block-ink);
  box-shadow: var(--elev-block-shadow-sm);
  transition: background-color var(--ptah-duration-fast) var(--ptah-ease-standard),
              border-color var(--ptah-duration-fast) var(--ptah-ease-standard),
              box-shadow var(--ptah-duration-fast) var(--ptah-ease-standard);
}
.plan-limit-block:hover,
.provider-card:hover {
  background: var(--surface-block-fill-hover);
}
.plan-limit-block:has(:focus-visible),
.provider-card:has(:focus-visible) {
  border-color: var(--elev-block-ink-strong);
  box-shadow: 3px 3px 0 0 var(--elev-block-ink-strong);
}
@media (prefers-reduced-motion: reduce) {
  .plan-limit-block,
  .provider-card { transition: none; }
}
/* Last in the block, and it names :hover explicitly: a plain `.plan-limit-block` selector here
   has lower specificity than `.plan-limit-block:hover` above, so hover would otherwise restore
   the wash for exactly the user who asked for an opaque surface. Equal specificity + later
   source order wins instead. */
@media (prefers-contrast: more) {
  .plan-limit-block,
  .plan-limit-block:hover,
  .provider-card,
  .provider-card:hover { background: var(--surface-2); }
}
```

Template change — one class added, nothing else:

```html
<!-- PLT:27 -->
<div class="plan-limit-block grid min-w-0 gap-1">
```

`PLT:33` keeps its class list verbatim (`class="provider-card grid min-w-0 gap-1"`), so no template
edit is needed on the fallback branch at all.

### Values

| property | value | source |
| --- | --- | --- |
| element | `PLT:27` wrapper `<div>` (card path) and `PLT:33` `.provider-card` `<div>` (fallback path) | — |
| radius | `var(--ptah-card-radius-inset)` = `0.5rem` | `TOK:423`; the same 0.5rem `.provider-card` used at `PLT:130` |
| padding | `var(--ptah-space-2)` = `0.5rem` all round | `TOK:12`; replaces `.provider-card`'s ad-hoc `0.45rem 0.6rem 0.5rem` |
| fill | `var(--surface-block-fill)` | new token |
| border | `1px solid var(--elev-block-ink)` (`var(--ptah-border-width)`, `TOK:78`) | new token |
| shadow | `var(--elev-block-shadow-sm)` = `3px 3px 0 0 var(--elev-block-ink)` | new token |
| hover | fill → `var(--surface-block-fill-hover)`. No movement, no shadow growth, no cursor change: the item is not interactive and must not advertise a click. | `--ptah-card-hover-mix` precedent, `TOK:445` |
| focus-visible | `:has(:focus-visible)` → border and shadow ink → `var(--elev-block-ink-strong)`. The card draws **no outline**: the focusable children (badges `BADGE:40-51`, `ROW:123-132` reset buttons, `CARD:135-144` info icon, `PLT:77-80` rows) already draw their own `focus-visible` outline, and a card-level ring would double it. The 0.5rem padding gives the inner 2px ring + 2px offset room to render without clipping; the card must therefore keep `overflow: visible`. | `TOK:257-259`, existing inner `focus-visible:outline` bindings |
| `prefers-reduced-motion: reduce` | `transition: none`. Nothing translates or scales in any state, so this is the complete reduced-motion story. | — |

Measured, dark `anubis` / light `anubis-light`:

| pair | dark | light | floor |
| --- | --- | --- | --- |
| block ink vs rail `base-100` | **4.56:1** | **3.67:1** | 3:1 ✓ |
| block ink vs `--surface-2` (if a card ever lands on one) | 4.26:1 | 3.27:1 | 3:1 ✓ |
| block ink vs `--surface-3` (over the `.task-panel` drawer) — the *resolved* 86% `b3`/`b2` mix `#23232e` / `#e8e3e0` (`STY:250`), not raw `base-300` | 3.84:1 | 3.07:1 | 3:1 ✓ |
| block ink vs `--surface-1` (the resolved 88% `b2`/`b1` mix `#19191f` / `#f0ece8`, `STY:248`) | 4.30:1 | 3.32:1 | 3:1 ✓ |
| strong ink (focus) vs rail | 7.03:1 | 6.91:1 | 3:1 ✓ |
| `text-base-content` on the resting card fill | 14.30:1 | 14.86:1 | 4.5:1 ✓ |
| `--bcm` muted tier on the resting card fill | 5.83:1 | 5.63:1 | 4.5:1 ✓ |
| weakest `--state-ink-*` on the resting fill / on hover | 4.74:1 / 4.59:1 (`err` `#ef4444`) | 4.94:1 / 4.61:1 (`idle` `#6b6570`) | 4.5:1 ✓ |

Text tiers are untouched: `CARD`, `POOL` and `ROW` keep `text-base-content` and
`text-base-content-muted` exactly as today (`CARD.spec:84, 86, 116-117, 294` still pass).

---

## TASK card

`TSK:520` (absence card) and `TSK:632` (task card) share one class string today:

```
flex min-w-0 flex-col gap-2 rounded-box border border-surface-border bg-surface-2 p-2.5 text-base-content shadow-[var(--elev-shadow)]
```

Both become:

```
flex min-w-0 flex-col gap-2 rounded-box p-2.5 text-base-content task-block-card
```

`border border-surface-border`, `bg-surface-2` and `shadow-[var(--elev-shadow)]` are removed;
`rounded-box` and `p-2.5` (10px) are kept unchanged. **`rounded-box` is per theme and is not one
value:** `0.75rem` on `anubis` (`tailwind.config.js:230`) and `1rem` on `anubis-light`
(`tailwind.config.js:304`). Keeping the utility keeps that difference, which is the intent — the
light theme's card is meant to be rounder. Any reference drawing must show both radii. The recipe moves into the component's **inline `styles:` block** (`TSK:1605-1814`) —
caution 3 of the inventory: `TSK.spec:1850-1858` reads that block as source text through the marker
`\n  styles: \``, so the styles stay inline and the marker is untouched. Add after `.task-section`
(`TSK:1613-1616`):

```css
.task-block-card {
  background: var(--surface-block-fill);
  border: var(--ptah-border-width) solid var(--elev-block-ink);
  box-shadow: var(--elev-block-shadow);
  transition: background-color var(--ptah-duration-fast) var(--ptah-ease-standard),
              border-color var(--ptah-duration-fast) var(--ptah-ease-standard),
              box-shadow var(--ptah-duration-fast) var(--ptah-ease-standard);
}
.task-block-card:hover { background: var(--surface-block-fill-hover); }
.task-block-card:has(:focus-visible) {
  border-color: var(--elev-block-ink-strong);
  box-shadow: 4px 4px 0 0 var(--elev-block-ink-strong);
}
@media (prefers-reduced-motion: reduce) { .task-block-card { transition: none; } }
/* :hover is named here for the same reason as on the plan-limit block: `.task-block-card`
   alone loses to `.task-block-card:hover`, so hover would hand the wash back to a user who
   asked for an opaque surface. */
@media (prefers-contrast: more) {
  .task-block-card,
  .task-block-card:hover { background: var(--surface-2); }
}
```

The existing `@container (max-width: 380px)` block (`TSK:1642-1653`) gains **two** rules, so the
offset shrinks with the rail rather than crowding the 12px section padding:

```css
@container (max-width: 380px) {
  .task-block-card { box-shadow: var(--elev-block-shadow-sm); }
  /* The focus rule must be repeated here. Outside the query,
     `.task-block-card:has(:focus-visible)` is (0,2,0) and outranks the (0,1,0) resting rule
     above, so a focused narrow card would keep the 4px offset while its resting neighbour
     shows 3px. This selector matches that specificity and comes later, so it wins. */
  .task-block-card:has(:focus-visible) { box-shadow: 3px 3px 0 0 var(--elev-block-ink-strong); }
  /* existing .task-stats / .task-stat rules unchanged */
}
```

**Boundary.** `@container (max-width: 380px)` is inclusive, so a host of **exactly 380px gets the
3px offset** (and the existing 2×2 stats). 4px applies **above** 380px only. Every width statement in
this spec reads that way: `≤ 380px → 3px`, `> 380px → 4px`.

Radius, padding, gap, text colour, status pill, label chips, badges, progress meter and every
disclosure stay exactly as they are. `.task-source:focus-visible ~ .task-source-detail` and
`.task-other-worktrees:focus-visible ~ .task-other-worktrees-detail` (`TSK:1784-1788`) keep their
`padding` and `border` declarations verbatim — `TSK.spec:2029-2035` matches that source text.

### The nested `bg-surface-1` panels

This is the real hazard: `--surface-1` resolves to `#19191f` (dark) / `#f0ece8` (light), which is a
*stronger* plane than the new card fill (`#17171b` / `#f3efee` — in dark the well is a 1.06:1 step
off the rail against the card's 1.04:1, and in light the well is actually darker than the card).
The gap widened in revision 2: the dark fill dropped to 2%, so the untouched well would out-paint the
card more than before. Left alone, the metrics well would read as the card and the card as a stray
outline. Worse in glass: `STY:3987-3989` rewrites `.bg-surface-1` inside the dock to
`var(--glass-fill-tile)` = `oklch(var(--b1) / 0.5)`, a genuine scrim, so the wells would be the only
scrimmed objects in a transparent card.

**Rule: a nested panel whose backdrop is the card keeps its radius, its hairline and its padding,
and loses its fill. A panel whose backdrop is another filled surface keeps its fill, because
clearing it would expose that surface and not the card wash.**

That splits the six `bg-surface-1` class strings into **four panels that lose the fill (five class
strings across four rows below)** and one that keeps it. The earlier "three call sites" count was
wrong in both directions — it under-counted the rows and over-counted the panels.

| panel | file:line | today | after |
| --- | --- | --- | --- |
| digest metrics well | `TSK:1027` | `rounded-lg border border-surface-border bg-surface-1 px-2 py-1.5` | `rounded-lg border border-surface-border px-2 py-1.5` |
| digest error strip | `TSK:1089` | same tokens | same, `bg-surface-1` dropped |
| absence context box | `TSK:570` | `rounded-lg border border-surface-border bg-surface-1 px-2.5 py-2` | `rounded-lg border border-surface-border px-2.5 py-2` |
| worktree / other-worktrees detail (two strings) | `TSK:1302`, `TSK:1324` | `rounded-md border border-surface-border bg-surface-1 px-1.5 py-1` | `rounded-md border border-surface-border px-1.5 py-1` |

Each of those four sits directly on the card: the metrics well and the error strip are children of
the task `<article>`, the absence context box is a child of the absence `<article>`, and the two
worktree detail lines are reveals inside the card body, not inside a drawer.

**The document preview (`TSK:1514`) keeps `bg-surface-1`.** It is rendered inside the Documents
drawer — the `.task-panel` at `TSK:1379` — and that drawer keeps its `--surface-3` fill
(`TSK:1756-1764`). Clearing the preview's fill would therefore reveal `--surface-3`, never the card
wash, so the edit buys no hierarchy and costs the preview its separation from the drawer it sits in.
The hazard the rule exists to prevent — a nested plane reading as the card — does not arise inside an
already-filled drawer.

Hierarchy after the change, from the rail outward: rail (no fill) → card (wash + ink edge + block
shadow) → well (hairline only); and, on the disclosure branch, rail → card → drawer
(`--surface-3`, raised) → preview (`--surface-1`, unchanged).

Three nested surfaces are **not** changed, because their backdrop is not the card:

- `.task-panel` (`TSK:1756-1764`): `--surface-3` + `--elev-shadow-raised`. It is the drawer that
  opens under a disclosure. Block ink measures 3.84:1 (dark) / 3.07:1 (light) against the resolved
  `--surface-3`, so a card edge next to it still clears 3:1.
- The document preview (`TSK:1514`), as above — `--surface-1` inside that drawer. Block ink measures
  4.30:1 / 3.32:1 against the resolved `--surface-1`.
- `.document-menu` (`TSK:1799-1813`): `--surface-1` + `--elev-shadow-raised`, a floating `role=menu`
  that overlaps content, so it needs its own opaque plane. It sets that fill in the component's own
  CSS, not through the `.bg-surface-1` utility, so the `[role='menu']` exemption at `STY:3987` never
  has to fire for it.

Text contrast inside the TASK card after the change: `text-base-content` 14.30:1 (dark) / 14.86:1
(light); `--bcm` 5.83:1 / 5.63:1; weakest state ink 4.74:1 / 4.94:1. The per-tier deltas against
today's card and against full transparency are in `### Why a wash and not full transparency`; the
base and muted tiers move at different rates, so they are quoted separately there.

---

## Spacing and rhythm

The offset shadow extends 3px (plan-limit) or 4px (TASK) **right and down** beyond the border box.
Each number below is the clearance that leaves.

| gap | today | after | clearance | verdict |
| --- | --- | --- | --- | --- |
| between stacked plan-limit items (`ILL:21` `grid gap-2`) | 8px | **8px, unchanged** | 8 − 3 = **5px** of clear rail between one card's shadow and the next card's border | keep `gap-2`; no edit to `ILL` |
| plan-limit section side padding (`ILL:13` `px-3`) | 12px | unchanged | 12 − 3 = **9px** right of the shadow | keep |
| plan-limit section bottom padding (`ILL:13` `py-3`) | 12px | unchanged | 12 − 3 = **9px** below the last card's shadow | keep |
| heading row to first card (`ILL:14` `mb-1.5`) | 6px | unchanged | shadow points down/right only, so 6px is untouched | keep |
| inside the item: card → extra tiles (`PLT:27` `gap-1`) | 4px | unchanged | now inside the card padding | keep |
| TASK section padding (`TSK:1613-1616`) | 12px, gap 8px | unchanged | 12 − 4 = **8px** right of and below the card shadow | keep |
| TASK header row → card (`TSK` section `gap: 0.5rem`) | 8px | unchanged | above the card, unaffected | keep |

The minimum clearance anywhere in the restyle is therefore **5px**, between two stacked plan-limit
cards. No spacing value changes; the 3px plan-limit offset was chosen so that none has to.

One width cost to carry, and it lands on **one of the two render paths only**:

- **Dense card path (`PLT:27`).** The wrapper gains 2 × 8px padding + 2 × 1px border = **+18px** of
  horizontal chrome it did not have. This is the whole of the width cost.
- **Fallback path (`PLT:33`).** `.provider-card` already carries `padding: 0.45rem 0.6rem 0.5rem`
  (`PLT:131`) — 0.6rem, i.e. 9.6px at 16px/rem, on each side, so 19.2px of horizontal chrome today.
  Its existing ring is an `inset` box-shadow (`PLT:133`) and takes no layout space. After the change
  it carries 2 × 8px padding + 2 × 1px border = 18px, so its horizontal chrome **drops by 1.2px**.
  The fallback gets no narrower.

At the production floor (300px rail, below) the fallback row grid `3rem minmax(0,1fr) 3rem 4rem`
(`PLT:143`) plus its three `gap-x-2` gaps (`PLT:77`) take 160 + 24 = 184px of the 258px content box,
leaving the meter ≈74px. Whether the label wraps to its own row is data-dependent, not
width-dependent: `stackWindowLabels()` (`PLT:174-176`) switches to
`.stacked-label` grid-template (`PLT:144-145`) when any ungrouped window label exceeds
`SHORT_LABEL_LENGTH`, and `row.longLabel` does the same per row (`PLT:78`).

---

## Responsive behaviour

Every width policy value, from
`libs/frontend/chat/src/lib/services/session-inspector/inspector-dock-width.ts`:

| constant | value | line | meaning |
| --- | --- | --- | --- |
| `INSPECTOR_MIN_WIDTH` | 300 | `:7` | narrowest docked width |
| `INSPECTOR_MAX_WIDTH` | 560 | `:9` | widest docked width |
| `INSPECTOR_MAIN_MIN_WIDTH` | 360 | `:15` | width the tile area keeps beside the dock |
| `INSPECTOR_DEFAULT_WIDTH` | 336 | `:21` | default below 1100px of available width |
| `INSPECTOR_LARGE_DEFAULT_WIDTH` | 400 | `:23` | default from 1100px (`:17`) |
| `INSPECTOR_WIDE_DEFAULT_WIDTH` | **448** | `:25` | default from 1500px (`:19`) — the tier the earlier draft omitted |
| `INSPECTOR_TAB_WIDTH` | 56 | `:31` | the compact rail, not the dock |

`inspectorDefaultWidthFor` picks 336 / 400 / 448 by available width (`:57-65`), and
`inspectorDockWidth` clamps the rendered width to
`[300, min(560, floor(available − 360))]` (`:75-85`). **A 280px rail is not reachable in the docked
or overlay inspector**; it is specified and prototyped as a stress case below the real floor.

**Nominal rail width is not the width the sections get.** The table's first column is the dock's own
width — what `[style.width.px]="dock.width()"` sets (`canvas-inspector-dock.component.ts:189`). The
`aside` is `border-l` (`:177`), so the host width the section sees is 1px less in solid themes and
equal to the nominal width in glass, where that border is removed
(`canvas-inspector-dock.component.ts:111-114`). The prototype's figures are a further step removed —
see its legend, which states the real client widths it renders.

| nominal rail width | plan-limit item | TASK card | what shrinks |
| --- | --- | --- | --- |
| **280px** (below the production floor; stress case) | content box 280 − 1 (dock border) − 24 (section `px-3`) − 18 (new chrome) = **237px**. Offset stays 3px (already minimal). | host 279 ≤ 380 → `@container` branch active: stats go 2×2 (`TSK:1643-1652`, existing) **and the offset drops to 3px**, resting and focused. Card content box 279 − 24 − 22 = 233px. | shadow offset 4px → 3px on the TASK card; the meter column is the flexible one and absorbs the loss. |
| **360px** (near the 336px default) | content box **317px**, offset 3px | host 359 ≤ 380 → still the 2×2 stats branch, offset **3px** | nothing else |
| **440px** (between the 400px and 448px defaults) | content box **397px**, offset 3px | host 439 > 380 → 4-up stats, offset **4px** | nothing |

Nothing else is clamped: radius, padding, border width, fill and ink are width-independent. The
3px/4px pair is the only responsive value in the restyle, and it is driven by the container query
that already exists on the TASK host (`TSK:1606-1608` `container-type: inline-size`). Because the
query is `max-width: 380px`, **380px itself is a 3px host**; 4px begins at 381px. The plan-limit
item deliberately uses a **single** 3px offset at every width so that `ILL` needs no
`container-type` declaration and therefore no edit.

---

## Blast radius

| file | change | which other surface sees it |
| --- | --- | --- |
| `apps/ptah-extension-webview/src/styles.css` (`:245-262`) | 6 new custom properties | **None.** New names, no existing selector consumes them. Every surface that reads `--surface-*` / `--elev-*` is untouched. |
| `PLT` (`:27` class, `:129-134` styles) | wrapper gains `plan-limit-block`; `.provider-card` recipe replaced | **The session-inspector rail only.** `PLT` has **one production importer** — `ILL:2,8` — plus **one barrel re-export** (`chat-ui/src/index.ts:135`, no further consumer found by grep) and **one test locator** (`plan-limits-visual.e2e.spec.ts:133-150`, which renders the rail itself). The harness is a test, not a third consumer. |
| `TSK` (`:520`, `:632` class strings; `:570`, `:1027`, `:1089`, `:1302`, `:1324` lose `bg-surface-1` — `:1514` keeps it; inline `styles:` gains `.task-block-card` and two `@container` rules) | — | **The TASK section of the rail only.** `InspectorTaskSectionComponent` is used once, by `SI.html:231-235`. |

**Not touched, and therefore unchanged:** `CARD` / `POOL` / `ROW` / `BADGE` in
`@ptah-extension/ui` — so the **dashboard plan-limits card** (`PlanLimitsPanelComponent`,
`dashboard-grid.component.html:13`, `comfortable` density) renders byte-identically.
`ILL` — so the section shell, its `<section>` count and its `grid gap-2` are untouched.
`SurfaceSectionComponent` and `PtahDisclosureComponent` — so no other `@ptah-extension/ui` consumer
is affected. `stats-tile.styles.ts` — so the **chat stats tile** (`SessionStatsSummaryComponent`,
`command-center-page.component.html:320`, `builder-session-section.component.ts:43`) is untouched.

**No change in this restyle reaches the dashboard plan-limits card, the chat stats tile, or any
other `@ptah-extension/ui` consumer.** The restyle is contained to the session inspector.

**"The rail" is four presentations of one template, not one surface.** Both sections live in the
`#body` `ng-template` (`SI.html:94`, sections at `:222-235`), which every presentation renders, so
the restyle appears in all of them and the visual review must look at each:

| presentation | host | where |
| --- | --- | --- |
| docked rail | `aside[data-inspector-dock][data-glass-surface='chrome']`, width from `dock.width()` | `canvas-inspector-dock.component.ts:176-196` (`presentation="embedded"`) |
| overlay dock | the same `aside`, `absolute inset-y-0 right-0 z-50`, `role="dialog"`, `data-glass-surface='overlay'` | `canvas-inspector-dock.component.ts:179-188` |
| compact sheet | `div[data-compact-sheet]` full-bleed dialog, `presentation="sheet"` | `canvas-inspector-dock.component.ts:226-243` + `SI.html:75-83` |
| inspector pane | `aside[data-inspector-pane]`, the non-dock embedded pane | `SI.html:84-91` |

The compact sheet and the overlay keep their solid fill in glass (`STY:3982-3986` and
`canvas-inspector-dock.component.ts:107-114`), so the card is seen over `bg-base-100` there and the
solid-theme measurements apply directly. Only the docked `chrome` presentation puts the card over a
glass scene.

---

## Glass mode

This section separates two things the earlier draft ran together: **(a) the solid-theme baselines,
which are measured and hold**, and **(b) glass contrast, which is unverified**.

### (a) Solid themes — measured, and unaffected by glass

`anubis` and `anubis-light` carry **no glass flag** (`theme.service.ts:110-111`). `ThemeService`
sets `data-glass` only for a registry entry with `glass: true` (`theme.service.ts:285-291`), so on
the two themes this spec measures, `data-glass` is never present and **no glass rule in `STY` can
fire at all**. Every ratio quoted anywhere in this document is a solid-theme ratio, computed from the
`anubis` / `anubis-light` channels, and it stands.

Three glass selectors were cited in earlier drafts as reasons the new frame is safe. Their real
targets, re-read:

| selector | what it actually matches | effect on this restyle |
| --- | --- | --- |
| `STY:3840` | `.bg-base-200` — a daisyUI base utility | none. The TASK article uses `bg-surface-2`, a different class. |
| `STY:3845` | `:is(.surface-1, .surface-2)` — the bare structural classes | none. `bg-surface-1` / `bg-surface-2` are different class names. |
| `STY:3987-3989` | `.bg-surface-1:not([role='menu'])` inside `aside[data-inspector-dock][data-glass-surface='chrome']` | this one **does** match — the four nested wells and the document preview. The `[role='menu']` exemption is moot for `.document-menu`, which sets its fill in component CSS rather than through the utility. |
| `STY:3990-3991` | `li.bg-surface-2[aria-current='true']` in the same dock | none. Selected agent rows only, not the TASK card. |

So no existing glass rule rewrites the TASK `<article>` or the plan-limit wrapper, and the
conclusion survives: **the new frame is independent of these rewrites.** It is also independent of
them by construction — `--elev-block-ink` is mixed with `oklch(var(--b1))`, so it is an opaque
colour and the slab stays solid whatever is behind it, and it derives from neither `--elev-shadow`
(replaced by `--glass-elev-1` at `STY:3754`) nor `--surface-border` (softened at `STY:3714` /
`STY:3735`). No glass rule touches the six new names.

### (b) Glass contrast — **UNVERIFIED**, pending an Electron measurement

The glass themes are separate registry entries with their **own channels**, so the solid measurement
is not transferable — not even approximately. The glass entries in `DAISYUI_THEMES`
(`theme.service.ts:107-143`) are:

| theme id | label | glass mode | channels |
| --- | --- | --- | --- |
| `ptah-glass` | Ptah Glass | dark | `base-100 #17191d`, `base-content #f2f2f1` (`tailwind.config.js:330-333`) |
| `ptah-glass-light` | Ptah Glass Light | light | `base-100 #f7f3fd`, `base-content #1e1936` (`tailwind.config.js:375-378`) |
| `cupcake`, `dracula`, `nord` | — | per `isDark` | daisyUI prebuilt channels, loaded from the deferred sheet |

Different `--bc` and `--b1` mean `--elev-block-ink` resolves to a **different colour** on each of
them, and the pane the card sits on is built from different channels again:

| channel | value | source |
| --- | --- | --- |
| pane fill, light/default | `--glass-fill: oklch(var(--b1) / 0.44)` | `STY:2983` — this is the *default* value, which is what light glass inherits; it is not a dark-mode figure |
| pane fill, dark glass | `--glass-fill: oklch(var(--bc) / 0.06)` over `--glass-under: oklch(var(--b1) / 0.18)` | `STY:3027, 3030` |
| pane fill, `ptah-glass-light` | `--glass-fill: oklch(var(--b1) / 0.6)`, blur 0 | `STY:3189-3192` |
| scene tint | `--glass-tint-alpha` 0.5 default, **0.7** in dark glass, per-scene overrides (0.68 temple, 0.38 aurora, 0.35 ember) | `STY:2991, 3035, 3186, 3196, 3198` |
| grain | an SVG noise overlay at 3.5% opacity | `STY:3021` |
| sheen | the 1px lip `::before` re-enabled on `[data-glass-surface='chrome']` | `STY:3764-3766` |

A 6% content veil over an 18% base, under a 70% tint, plus grain and a sheen line, is not the 44%
plane the earlier draft measured against. **Therefore: the glass ratios in this spec are unverified.
No glass figure is claimed. The visual review must measure them in Electron before sign-off.**

**What the visual review must sample.** `data-scene` is set only for `ptah-glass` and
`ptah-glass-light` (`theme.service.ts:295-299`). For each of those two themes, with glass effects on,
capture the docked `chrome` presentation and read the card edge, the block shadow and the 11px pill
text against the backdrop directly beneath them:

1. `ptah-glass` + `temple` — a photographic `.webp` scene (`STY:3185`); sample the **brightest**
   patch that falls under the rail, which is where a dark ink has least headroom.
2. `ptah-glass` + `aurora` and + `ember` — SVG scenes with the **lowest** tint alphas (0.38 / 0.35,
   `STY:3196, 3198`), so the scene reads through hardest.
3. `ptah-glass-light` + the same three scenes — here the pane is 60% `b1` with **zero blur**
   (`STY:3189-3192`), so a dark scene patch sits almost unsoftened under a light-theme ink.
4. One capture at the `INSPECTOR_MIN_WIDTH` 300px dock width, where the card's own area is smallest.

**Remediation is scoped to the failing case.** Raising the ink in `[data-theme-mode='dark']` would
change the ink for **every** dark theme, including the twelve solid dark themes that already measure
above the floor. If a glass case fails, add a glass-only override instead, keyed on the glass
attributes the service sets:

```css
/* only if a glass capture measures below 3:1 — one block, no effect on solid themes */
:root[data-theme][data-glass='on'][data-glass-mode='dark'] {
  --elev-block-ink: color-mix(in oklch, oklch(var(--bc)) 65%, oklch(var(--b1)));
}
```

and, if the pill text fails over a scene rather than the ink, drop the glass fill to the opaque
plate the glass system already provides (`--glass-plate`, `STY:2982`) for the card only — again in a
glass-only block.

### Reduced transparency and increased contrast

`STY:3986` gates the dock's glass tile rewrites behind both
`prefers-reduced-transparency: no-preference` **and** `prefers-contrast: no-preference`, so a user
with either preference keeps the solid utilities. The `@media (prefers-contrast: more)` rules in
both CSS blocks above swap the wash for the opaque `--surface-2` — and they name `:hover`, so the
opaque plane survives the pointer. The ink and the offset are unchanged in that mode.

---

## Test impact

| spec | needs an update? | what to assert |
| --- | --- | --- |
| `ILL.spec` (`:28`, `:57` `<section>` count; `:29` no `button`) | **No.** No node is added; the wrapper was already a `div`; no `button` appears; badge order is untouched. | — |
| `PLT.spec` | **One addition, optional but recommended.** Existing assertions (`plan-window-row`, `plan-extra-tile`, `role=meter`, no `select, button` at `:33`, `ptah-plan-limit-card` at `:119`) all still pass. | Add: the card-path wrapper carries `plan-limit-block`, and the fallback root still carries `provider-card` — one `expect(el.className).toContain(…)` per path. That pins "both paths get the same container" so a future edit cannot re-introduce the double card. |
| `CARD.spec` (ui) | **No.** `CARD` is not edited. The inner-text class assertions (`:84, 86, 116-117, 294`), `aria-labelledby` (`:206`) and the dense assertions (`:312-315`) are unaffected. | — |
| `plan-limit-tile.component.spec.ts:564-580` (`planCardClass`) | **No — leave `planCardClass` alone.** It is dead in the rail (inventory key fact 3: its only caller is `PlanLimitTileComponent` with `variant="inspector"`, which no template sets; the default is `'strip'`). Changing it would break this spec and change no pixel. This is the default and it is what the spec prescribes. | — |
| `session-inspector.component.spec.ts:495` | **No.** `data-inspector-section="limits"` and the `h3` do not move. | — |
| `TSK.spec` | **Two small updates.** (a) No assertion pins the card `<article>` classes (`bg-surface-2`, `rounded-box`, `shadow-[var(--elev-shadow)]`), the metrics well, `.task-panel` or `.document-menu`, so nothing breaks. (b) The source-text regexes keyed off the `\n  styles: \`` marker (`:1850-1858`, `:1878-1884`, `:1992-1994`, `:2029-2035`) keep passing **only if the styles stay inline** — they do. | Add three source-text assertions in the same style as `:1878-1884`: `.task-block-card` declares `box-shadow: var(--elev-block-shadow)`; the `@container (max-width: 380px)` block declares `box-shadow: var(--elev-block-shadow-sm)`; and that block **also** declares a `.task-block-card:has(:focus-visible)` rule with a `3px 3px` offset — that third one is the regression guard for the specificity defect revision 2 fixed. Optionally assert the task `<article>` class list contains `task-block-card` and **not** `bg-surface-2`. |
| `surface-section.component.spec.ts` | **No.** `SurfaceSectionComponent` is not edited. | — |
| `plan-limits-panel.component.spec.ts` | **No.** The dashboard path shares only `CARD` and children, none of which change. This spec passing unchanged is the regression guard for constraint 3. | — |
| `disclosure.component.spec.ts` | **No.** | — |
| `plan-limits-visual.e2e.spec.ts` (webview harness) | **No.** Its locators are hosts and `data-provider-id`, not classes, and it has no pixel baseline (`spec:87-89` writes screenshots without comparing). The new screenshots simply show the new container. | — |
| `apps/ptah-electron-e2e` | **No.** Grep for these selectors returns 0 hits (inventory). | — |

No spec needs deleting, and no `aria-*`, testid or text assertion anywhere in the inventory's
80 capabilities is affected.

---

## Decisions

| decision | options considered | evidence | reversible |
| --- | --- | --- | --- |
| Frame at the `PLT:27` wrapper, not a `dense`-only branch of `CARD` | (a) `PLT:27` wrapper, (b) `dense()` bindings in `CARD`, (c) a new `div` inside `CARD` | `PLT` has 3 non-spec importers, all rail; `CARD` is shared with the dashboard; `ILL.spec:28/29` forbid a new `section` or `button`; the wrapper also encloses the extra tiles at `PLT:110-126` | yes, cheap |
| The card edge is the block ink, not `--surface-border` | (a) ink border, (b) `--surface-border` + ink shadow, (c) no border | `--surface-border` measures 1.42:1 / 1.33:1 against the rail — it cannot meet the 3:1 non-text floor demanded by constraint 6; one shared colour means one measurement | yes |
| The ink is mixed with `oklch(var(--b1))` (opaque), not with `transparent` | (a) opaque mix, (b) alpha ink | an alpha ink over the glass scene has no knowable contrast; constraint 5 requires the shadow to survive glass | yes |
| Low-alpha wash (**2% dark** / 3.5% light), not full transparency | (a) wash, (b) fully transparent, (c) `--surface-1` | the ceiling is set by the card's own 11px status pills, which are `bg-transparent` and inherit the fill: `--state-ink-err` `#ef4444` reaches 4.5:1 at about 4.4% alpha, so 5% rest / 8% hover measured 4.44:1 / 4.12:1 and failed. 2% / 3.5% measures 4.74:1 / 4.59:1. Light keeps 3.5% / 7% because its state inks are dark on light and gain contrast as the fill deepens (worst 4.94:1 / 4.61:1) | yes |
| Four nested `bg-surface-1` wells lose their fill; the document preview keeps its | (a) drop all six strings, (b) keep all, (c) drop only the panels whose backdrop is the card | the four panels sit directly on the card, where `--surface-1` (and `--glass-fill-tile` in glass, `STY:3987`) would be the only plane and would read as the card. The preview at `TSK:1514` sits inside the `.task-panel` drawer (`TSK:1379`), which keeps `--surface-3`, so clearing it would expose the drawer rather than the card wash — no hierarchy gained, separation lost | yes |
| `.task-panel`, the document preview inside it, and `.document-menu` keep their fills | (a) keep, (b) flatten | the drawer and the menu are layers above the card and the preview is inside the drawer, so none of the three has the card as its backdrop; block ink still clears 3:1 over the resolved `--surface-3` (3.84:1 / 3.07:1) and `--surface-1` (4.30:1 / 3.32:1) | yes |
| The narrow-container offset is repeated in the focus state | (a) repeat `:has(:focus-visible)` inside the `@container` block, (b) a local `--task-block-offset` custom property, (c) leave it | without (a) or (b) the (0,2,0) focus rule outranks the (0,1,0) container rule and a focused narrow card keeps the 4px offset while its resting neighbour shows 3px. (a) was chosen over (b) because it keeps both shadow tokens in use as written and adds one rule instead of changing the recipe | yes |
| The `prefers-contrast: more` override names `:hover` | (a) name `:hover` in the override, (b) wrap the translucent hover in `prefers-contrast: no-preference` | (a) is one selector list and leaves `less` and `custom` contrast users with normal hover feedback; (b) would silently remove hover feedback for them | yes |
| Plan-limit offset 3px, TASK offset 4px (3px under 380px) | (a) one 4px offset everywhere, (b) 3/4 split | 4px between stacked items leaves only 4px of the existing 8px gap clear; 3px leaves 5px and needs no spacing edit in `ILL` | yes |
| The block ink is neutral, not the per-provider `--plan-limit-accent` | (a) neutral ink, (b) provider accent | the accent is documented as "decorative only" (`CARD:281`) and arbitrary provider colours cannot be guaranteed at 3:1 in both themes | yes |
| Tokens live in `styles.css`, not `ptah-tokens.css` | (a) `styles.css`, (b) `TOK`, (c) both | `TOK` has no dark/light split (inventory, "Findings on tokens"); `[data-theme-mode='dark']` exists only in `styles.css`; (c) would create two sources of truth | yes |

---

## Open questions

1. **Glass contrast is unverified, and cannot be derived from the figures in this spec.** The
   4.56:1 (dark) / 3.67:1 (light) figures are `anubis` / `anubis-light` ratios against the solid
   `base-100` rail, and those two themes never enter glass mode at all
   (`theme.service.ts:110-111`). The glass themes are separate registry entries with their own
   channels and their own pane recipe — `ptah-glass` (dark: 6% `bc` content over an 18% `b1` base,
   under a 0.7 scene tint, plus grain and the 1px lip) and `ptah-glass-light` (60% `b1`, zero blur)
   — so the ink resolves to a different colour on a different backdrop. Nothing here predicts those
   ratios. The Electron visual review must measure the four captures listed in `## Glass mode`
   (`ptah-glass` × temple / aurora / ember, `ptah-glass-light` × the same, plus one at a 300px
   dock) and read the card edge, the block shadow and the 11px pill text against the backdrop
   directly beneath them. **Remediation, if any, goes in a glass-only block** keyed on
   `[data-glass='on'][data-glass-mode='dark']`; raising the shared `[data-theme-mode='dark']` value
   would move the ink on all twelve solid dark themes, which already measure above the floor.
2. **Hover on a non-interactive card.** The plan-limit item has no click target, so hover feedback is
   arguably noise. The spec keeps it (fill only, no movement, no cursor change) because the brief
   asks for a hover state; if the visual review finds it misleading, deleting the two `:hover` rules
   removes it with no other effect.
3. **Picker themes beyond `anubis` / `anubis-light`.** The registry holds **35** themes
   (`DAISYUI_THEMES`, `theme.service.ts:107-143`) — the two Anubis themes, the two Ptah Glass
   themes and 31 daisyUI entries, five of which carry `glass: true` (`ptah-glass`,
   `ptah-glass-light`, `cupcake`, `dracula`, `nord`). The comment at `tailwind.config.js:405-412`
   still says "34 themes" and is stale; cite the registry, not the comment. The ink is
   channel-derived so all 35 resolve a value, but only the two Anubis themes were measured. A theme
   whose `base-content` is weak (the config comment at `tailwind.config.js:19-20` names daisyUI
   `dark` at 7.03:1 full-opacity) could land below 3:1 at a 50% mix. Not blocking — the rail restyle
   targets `anubis` / `anubis-light` — but worth a sweep if the themes are ever held to the same
   non-text floor. The same caveat covers the status pills: `--state-ink-*` is per theme
   (`tailwind.config.js:202-206`, `:280-284`, `:335-339`, `:380-384`), so the 2% / 3.5% fill ceiling
   was solved for the Anubis inks and should be re-checked if another theme ships a weaker one.

---

## Revision 2

Applied against `design-review.md`. The approach is unchanged: same six token names, same insertion
points (`STY:245-256` / `:258-262`), framing still on the `PLT:27` wrapper, ink still opaque, edge
still the ink, `planCardClass` still untouched. Contrast was re-measured with
`.ptah/tmp/contrast-2451.mjs` (extended with a status-pill pass); the prototype was re-rendered and
its computed styles read in a browser.

| # | finding | what changed | new value |
| --- | --- | --- | --- |
| 1 | Status pill contrast regression | Dark `--surface-block-fill` and `--surface-block-fill-hover` retuned in the token table, the wash justification, the `Values` table, the `Decisions` table and the prototype (tokens + legend). Every pill ink re-measured in both themes, at rest and on hover. The pill ceiling is now stated as the reason for the alpha, and the weakened "card has an inside" argument is admitted in one sentence rather than restated. | dark fill **5% → 2%** (`#17171b`), dark hover **8% → 3.5%** (`#1a1a1e`); light unchanged at 3.5% / 7%. Worst ink dark `#ef4444` **4.44 → 4.74** rest, **4.12 → 4.59** hover; `#3b82f6` **4.54 → 4.85** / **4.21 → 4.70**. Light worst `#6b6570` 4.94 / 4.61. Dark rest step off the rail 1.11:1 → **1.04:1** |
| 2 | Glass claims unsupported | `## Glass mode` rewritten in two parts: (a) solid baselines, which hold because `anubis` / `anubis-light` have no glass flag, so no glass rule can fire on them; (b) glass contrast, declared **unverified**. Added the real glass theme ids, the real pane channels, the four scene captures the Electron review must take, and a glass-only remediation block. Corrected the claim that 44% is a dark value. | `--glass-fill` is **0.44 default / light**, **`oklch(var(--bc)/0.06)` over `--glass-under` 18% in dark glass**, **0.6 on `ptah-glass-light`**; tint 0.5 / **0.7** dark; glass themes named: `ptah-glass`, `ptah-glass-light`, plus `cupcake`, `dracula`, `nord`. Remediation scoped to `[data-glass='on'][data-glass-mode='dark']`, not the shared dark block (which feeds 12 solid dark themes) |
| 3 | Prototype did not render glass | `.t` + `data-theme` moved from `.rail` to `.shell`, the shared ancestor of `.scene` and `.rail`, so `--scene` is inheritable; `.shell` background is now `var(--b1)` instead of a hard-coded dark, which removes the light-mode bleed; the state gallery renders a scene too; the panels are labelled a simulation in the bar, the lede and the legend. | computed `background-image` on **all 32** scene elements is a gradient, **0 are `none`** (was `none` for every one); `display: block` for all |
| 4 | Nested panels — scope refinement | Four panels lose the fill (`TSK:1027`, `:1089`, `:570`, `:1302`, `:1324`); the **document preview `TSK:1514` keeps its fill** because its backdrop is the `.task-panel` Documents drawer at `TSK:1379`, which keeps `--surface-3`. The rule is restated as "flatten only what sits on the card". The edit list, the blast-radius row, the `Decisions` row, the `Intent` paragraph and the prototype all agree. Prototype section 5 renders the drawer with the preview inside it. | the count "three call sites" → **four panels, five class strings across four rows**; six strings total, one of them retained |
| 5 | Responsive focus specificity | The `@container (max-width: 380px)` block gains a matching `:has(:focus-visible)` rule, so the 3px offset holds in every state. The prototype gained the equivalent live-focus selectors at `data-w="280"` / `"360"`. The 380px boundary is restated as `≤ 380px → 3px`, `> 380px → 4px` wherever it appears. | narrow card forced and live focus now compute **3px 3px 0 0 `#a49e9c`** (was 4px); wide card 4px; resting unchanged |
| 6 | `prefers-contrast: more` lost to hover | Both `@media (prefers-contrast: more)` blocks now name `:hover` (and `.force-hover` in the prototype) at matching specificity, last in the sheet. | with the branch forced on, forced-hover plan item and TASK card both compute `rgb(26, 26, 32)` = `--surface-2` (was the translucent hover wash) |
| 7 | Prototype fidelity | Light theme gets its real `rounded-box`; a fallback provider is rendered in both variants with the real four-column row grid and a stacked long label; the absence card is rendered; the surviving interior change is rendered with the drawer and preview. The spec now records that `rounded-box` is per theme. | light card radius **0.75rem → 1rem** (computed 16px vs 12px dark); fallback examples **0 → 4**; fallback row grid `48px minmax(0,1fr) 48px 64px`; fallback padding before `7.2px 9.6px 8px`, after `8px` |
| 8 | Contrast arithmetic | Every summary figure recomputed from the final fills, with the base and muted tiers quoted separately, plus the rest-to-hover step and the resolved-mix ink figures. | base-tier loss vs full transparency **0.56 dark / 1.05 light**; muted-tier loss **0.23 / 0.40**; gain vs today's card base **+0.41 / +0.65**, muted **+0.17 / +0.24**; rest→hover step **1.03 / 1.07**; ink vs resolved `--surface-3` **3.77 → 3.84** dark, **3.04 → 3.07** light; ink vs resolved `--surface-1` 4.30 / 3.32 added |
| 9 | Glass citations wrong | Replaced the prose with a four-row selector table giving each cited rule's real target. | `STY:3840` → `.bg-base-200`; `STY:3845` → bare `.surface-1/.surface-2`; `STY:3987` → `.bg-surface-1` in the dock, i.e. the nested wells; `STY:3990` → `li.bg-surface-2[aria-current='true']` only. Conclusion unchanged |
| 10 | Importer count | Corrected, and the four inspector presentations are now listed with their hosts. | `PLT`: **one** production importer (`ILL:2,8`) + one barrel export + one test locator, not "three importers". Presentations: docked rail, overlay dock, compact sheet, inspector pane |
| 11 | Token rationale | The `TOK` claim is narrowed to the card family and the registry is cited instead of the stale comment. | `TOK` **does** have per-mode overrides (`:327-329`, `:350-356`, `:369-372`, `:390-398`) — none in the card family; registry holds **35** themes, not 34 |
| 12 | Width and spacing | The 18px cost is scoped to the dense wrapper, the fallback is described separately, nominal and client widths are distinguished, and all dock defaults are documented. | fallback horizontal chrome **19.2px → 18px** (−1.2px); dock defaults **336 / 400 / 448**, min 300, max 560, tile floor 360, compact tab 56; prototype client widths **277 / 357 / 437px** now stated in every caption |

**Still open, by design:** glass contrast (open question 1) and the per-theme sweep (open question 3).
Both are measurements that need a running Electron window and are named as visual-review work, not
numbers this document can supply.
