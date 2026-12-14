# Code logic review — TASK_2026_2451_91e5

Independent review of the working-tree diff (5 files, 77+/12−). Reviewer family: Claude (implementer
was a codex lane). No source file was edited, no git operation was run.

Scope read in full: the whole diff; `provider-lane-limit-tile.component.ts` (all 194 lines);
`inspector-task-section.component.ts` template rows 470–1330 and the entire inline `styles:` block
1605–1835; both edited spec files at the edited regions; `styles.css` 38–56 and 240–272 plus the
glass dock rules at 3980–4000; `ptah-tokens.css` token blocks; `plan-limit-card.component.ts`
(dense branch); `inspector-limits-lanes.component.ts`; `surface-section.component.ts`;
`session-inspector.component.html`; `theme.service.ts` attribute writer; `design-spec.md`
(prescriptions at 44–270, 277–348, 543–583, 637–639), `design-review.md`, `parity-inventory.md`
summary and cautions, `implementation-report.md`.

## Verdict

APPROVED

The diff is a near-literal transcription of the approved specification. Both defects
`design-review.md` findings 5 and 6 required to be fixed **are** fixed, and I verified the cascade
arithmetic myself rather than taking the report's word. No DOM node, `aria-*`, `role`,
`data-testid`, `id`, text or binding changed anywhere in the diff — every template hunk is a `class`
attribute and nothing else. No finding rises above Moderate, and the single Moderate is a
verification gap on a state I could prove correct by reading, not a known break.

| Metric | Value |
| --- | --- |
| Blocking | 0 |
| Serious | 0 |
| Moderate | 1 |
| Minor | 5 |

## Findings

| # | severity | file:line | finding | why it matters | required change |
| --- | --- | --- | --- | --- | --- |
| 1 | Moderate | `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts:1878-1886` · `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-lane-limit-tile.component.spec.ts:27,121` | The `:has(:focus-visible)` border/shadow swap is the only genuinely new *interactive* state in the diff, and nothing verifies it as rendered output. The three TASK assertions match the component's own **source text**; the spec file says why (`:1848-1849`: jest-preset-angular strips inline styles). The two provider assertions check class names in the DOM, not CSS. The visual harness saves screenshots with no baseline compare (`parity-inventory.md:283`). So resting, hover and focus appearance are all asserted as strings. | The focus state is where the shim, the token chain and the cascade all have to line up at once. I closed the shim risk by reading the compiler (see Verified) and the cascade by hand, but no automated check would catch a future break, and none caught this one — the evidence is my reading, not a test. | Cover the focus state in the Electron visual review the implementation report already lists as open (four presentations incl. dense content at 300px). Add at least one assertion that computes a real value — e.g. a webview-harness check of `getComputedStyle(card).boxShadow` at rest and with a child focused. |
| 2 | Minor | `inspector-task-section.component.spec.ts:1880-1885` | The regression guard for `design-review.md` finding 5 checks only that the `@container (max-width: 380px)` block *contains* `.task-block-card:has(:focus-visible)`. The fix depends entirely on that block sitting **after** the unqualified focus rule at `inspector-task-section.component.ts:1626` — the two selectors are both (0,2,0), so source order is the whole mechanism (`design-spec.md:259-263`). | Moving the `@container` block above line 1626, or inserting a new focus rule below it, reinstates "focused narrow card keeps 4px while its resting neighbour shows 3px" with all 77 tests green. The guard the spec asked for (`design-spec.md:559`) does not actually guard the property it exists for. | Assert order, not presence: match `/\.task-block-card:has\(:focus-visible\)[\s\S]*@container\s*\(max-width:\s*380px\)[\s\S]*\.task-block-card:has\(:focus-visible\)/` on the styles text, or assert the index of the base rule is lower than the index of the container block. |
| 3 | Minor | `inspector-task-section.component.ts:1631-1634` · `provider-lane-limit-tile.component.ts:153-158` | The fix for `design-review.md` finding 6 — naming `:hover` inside `@media (prefers-contrast: more)` so the opaque override is not defeated by the (0,2,0) hover rule — has **no** regression guard in either spec file. `design-spec.md:638` records it as a revision-2 fix and `:582` records the decision, but `:559` only commissioned guards for finding 5. | Deleting `.task-block-card:hover` from line 1633, or either `:hover` selector from provider lines 155 and 157, hands the translucent wash back to exactly the user who asked for an opaque surface — and every test still passes. A fix with no guard is a fix that regresses once. | Add one source-text assertion per component: the `prefers-contrast: more` block's selector list contains both the bare class and the `:hover` form. Three lines, same style as the existing assertions. |
| 4 | Minor | `provider-lane-limit-tile.component.spec.ts:27,121` | Both new assertions use `expect(el.className).toContain('…')` — a substring test on the whole class attribute. `'provider-card'` is satisfied by `provider-card-legacy`, and `'plan-limit-block'` by `plan-limit-block-x`. Neither asserts the property the spec actually cares about: that each render path carries the container **exactly once** and not the other path's class (`design-spec.md:121-124`, "the two paths must not stack into a double card"). Both would pass if `provider-card` were *also* added to the card-path wrapper at `provider-lane-limit-tile.component.ts:27`. | The double-card hazard is the named risk of this component, and the test written to cover it cannot see it. The `@if`/`@else` at `:26,32` makes the paths structurally exclusive today, so this is a weak test rather than a live bug. | Use `classList.contains('provider-card')`, and in each test additionally assert `classList.contains(<the other class>)` is `false`. |
| 5 | Minor | `apps/ptah-extension-webview/src/styles.css:258-259` vs `:264-270` | `--elev-block-shadow` and `--elev-block-shadow-sm` are declared **only** in the `:root, [data-theme]` block and embed `var(--elev-block-ink)`. A custom property's `var()` references are substituted at computed-value time **on the element that carries the declaration**, and the substituted value is what inherits. `[data-theme-mode='dark']` (`:264`) redeclares `--elev-block-ink` (`:268`) but not the two shadows. | Correct today only because the two attributes always land on the same element — `theme.service.ts:276` and `:279-282` both write to `document.documentElement`, and `display-window.component.ts:158-159` writes both to its own root. The day a dark-mode marker lands on a *descendant* of the `[data-theme]` element (a nested theme preview, a per-pane mode override), the border gets the dark 55% ink while the offset shadow keeps the light 50% ink baked in by the ancestor. Nothing in the file records this coupling. | Repeat `--elev-block-shadow` and `--elev-block-shadow-sm` in the `[data-theme-mode='dark']` block (two lines, same literal values), or add a comment at `:258-259` stating that the two markers must stay on one element. |
| 6 | Minor | `implementation-report.md` "Checks" section | The diff changes `apps/ptah-extension-webview/src/styles.css`, but no suite from the `ptah-extension-webview` project is in the check list — three specs there read that file as source text (`surface-opacity.spec.ts`, `design-tokens.spec.ts`, `status-badge-contrast.spec.ts`). The report's "No requested command was omitted" is true of the brief and not of the diff. | A source-text spec over `styles.css` is precisely the kind of check a token insertion can break (block-boundary regexes, channel-floor enumeration). It happened to be safe — I ran the first two myself, 2 suites / 87 tests pass — but nobody knew that when the report was written. | When a diff touches a file, run that file's owning project's focused specs, not only the projects the brief names. |

## Verified

Everything below I checked against the files, not against the implementation report.

**Capability parity (brief item 1).** Every template hunk in the diff is a `class` attribute and
nothing else. The 80 capabilities in `parity-inventory.md` all survive: `role="group"`,
`[attr.aria-label]` and `[attr.data-provider-id]` on the fallback div
(`provider-lane-limit-tile.component.ts:33`) are byte-identical; `data-testid="task-card"`
(`inspector-task-section.component.ts:633`) and the `task-absent` / `task-carrier-missing` binding
(`:521-526`) are untouched; `data-testid="task-absence-context"`, `task-source-detail`,
`task-other-worktrees-detail` and their `[id]`, `[title]`, `[class.sr-only]` bindings survive the
fill removal. The e2e locators that matter — `ptah-plan-limit-card[data-provider-id="session-provider"]`
and `ptah-provider-lane-limit-tile [data-provider-id="provider:<cli>"]`
(`plan-limits-visual.e2e.spec.ts:142,148-150`) — bind to attributes the diff never touches.
Caution 2 of the inventory (`parity-inventory.md:292-293`, a new wrapper must be a `div`) is honoured:
no element was added at all, only a class on the existing `<div>` at `:27`.

**The five `bg-surface-1` strings (brief item 1, approved removal).** I diffed each class string
character by character. At `:570`, `:1027`, `:1089`, `:1302` and `:1324` exactly `bg-surface-1 `
is gone; `rounded-lg`/`rounded-md`, `border border-surface-border`, every padding, every text class
and both `peer-focus-visible` reveal pairs are intact. The document preview at `:1514` **keeps**
`bg-surface-1`, which is what `design-spec.md:307-312` requires — so the glass dock rewrite at
`styles.css:3996` still fires for the one element that needs it and no longer fires for the four
that must not be scrimmed. `.task-panel` (`:1776-1784`), `.document-menu` (`:1819-1824`) and the
two detail-focus rules (`:1804-1808`, inventory caution 3) are unmodified; the `\n  styles: \``
marker the spec file reads is intact (its 77 tests pass).

**Cascade and specificity (brief item 2) — both named defects are genuinely fixed.**
*Finding 5, responsive focus.* `.task-block-card:has(:focus-visible)` at `:1626` (0,2,0) and the
repeat inside `@container (max-width: 380px)` at `:1662` (0,2,0) tie on specificity; a container
query adds none, so source order decides and `:1662` is later. A focused card at ≤380px computes
3px, matching its resting neighbour from `:1661`. Above 380px the query does not apply and `:1626`
gives 4px. The inclusive boundary matches the spec's restated rule (`design-spec.md:268-270`,
`≤380px → 3px`).
*Finding 6, increased contrast.* In both components the `prefers-contrast: more` block is last in
its sheet and names `:hover` at matching specificity (`:1632-1633`; provider `:154-157`). Per
Selectors 4 each selector in a list is weighed on its own, so `.task-block-card:hover` inside the
media block (0,2,0, later) beats the translucent `.task-block-card:hover` at `:1625`. Hover in high
contrast now computes `--surface-2`. The `:has(:focus-visible)` rules declare no `background`, so
they cannot reopen the hole from the focus direction.
*Third contest.* `@media (prefers-reduced-motion: reduce) { .task-block-card { transition: none } }`
at `:1630` is (0,1,0), but the two (0,2,0) rules above it declare no `transition`, so it wins
uncontested. Same shape in the provider at `:149-152`.
*The shared rule.* A repository-wide search for a CSS rule targeting `.provider-card` found none —
every other hit is a `cli-provider-card-*` test id or the unrelated `ptah-provider-card-list`
component. Nothing can defeat the shared rule, and with emulated encapsulation it cannot leak out.

**Token resolution (brief item 3) — all ten resolve, and the dark override lands correctly.**
The six new tokens sit in the `:root, [data-theme]` block (`styles.css:245-262`) and the three dark
overrides in `[data-theme-mode='dark']` (`:264-270`); `theme.service.ts:276,279-282` writes both
attributes to `document.documentElement`, so the dark block (later, equal (0,1,0)) wins and
`--elev-block-shadow`'s embedded `var(--elev-block-ink)` substitutes the dark value on that same
element. `--ptah-card-radius-inset` (0.5rem), `--ptah-space-2` (0.5rem), `--ptah-border-width`
(1px), `--ptah-duration-fast` (120ms) and `--ptah-ease-standard` are all real — `ptah-tokens.css:423,
12, 78, 269, 272` — none is a typo. That file is imported at `styles.css:16` and, by its own header
comment, uses the identical `:root, [data-theme]` selector list "so a token that reads one of them
resolves on the same element". `--ptah-ease-standard` chains to `--ptah-ease-gentle-in`, defined at
`styles.css:51`, so the `transition` shorthand is not invalid-at-computed-value-time (which would
have silently killed all three transitions). `--surface-2`, used bare in both
`prefers-contrast: more` blocks, is a complete colour value (`styles.css:249`,
`oklch(var(--b2))`), not a channel triplet — `background: var(--surface-2)` is valid as written.
Custom properties inherit through emulated encapsulation, so the two component stylesheets reach
all of them.

**Angular view encapsulation (brief item 4) — `:has()` is shimmed correctly.** Neither component
sets `encapsulation`, so both are `Emulated`. This repository has **no** prior example of a plain
class selector with `:has()` in an emulated component stylesheet — the existing cases are either
`:host(…:has(…))` (`list-row.component.ts:20`) or deliberately `ViewEncapsulation.None` because they
key on `body:has()` (`settings-toast.component.ts:23`). So I traced the shim instead of assuming.
`ShadowCss._cssPrefixWithPseudoSelectorFunction` is `/:(where|is)\(/gi`
(`node_modules/@angular/compiler/fesm2022/compiler.mjs`) — `:has` is **not** in it, so the pseudo-
function branch that rewrites inner selectors never fires. `_scopeSelectorPart` splits on the first
`:` and yields `.task-block-card[_ngcontent-x]:has(:focus-visible)`: the host side is scoped (no
leak) and the `:has()` argument is left alone, which is what lets focus inside `ptah-plan-limit-card`
or `ptah-disclosure` trigger the parent card. Had `:has` been in that list the provider card path's
focus state would have been dead. The combinator splitter excludes separators inside parentheses, so
the argument is never torn apart, and the comma-separated list at provider `:144-145` is scoped per
selector. `@container` inner scoping already works in this exact block — the pre-existing
`.task-stats` / `.task-stat` rules at `:1663-1672` are live and pinned by `:1888-1894`.

**Removed styling, fully replaced (brief item 5).** Old `.provider-card` declared radius 0.5rem,
padding `0.45rem 0.6rem 0.5rem`, a `currentColor 3.5%` fill and
`0 1px 2px … , inset 0 0 0 1px …`. The replacement covers all four: radius via
`--ptah-card-radius-inset` (the same 0.5rem), padding via `--ptah-space-2`, fill via
`--surface-block-fill`, and the inset ring is superseded by a real `border`. Nothing is left
unstyled. The layout swap is net-neutral and slightly favourable: with Tailwind preflight's
`box-sizing: border-box` the inline content box goes from `W − 19.2px` to `W − 18px`, so the
`3rem minmax(0,1fr) 3rem 4rem` row grid at `:167` loses no room.

**The two render paths, container exactly once (brief item 6).** Card path: `.plan-limit-block` on
the `<div>` at `:27`; the child `ptah-plan-limit-card` in `dense` mode adds **no** frame of its own —
`.plan-limit-card--dense { border-left: 0 }` (`plan-limit-card.component.ts:54-56`) and the
`surface-1` / `rounded-ptah-surface` / `p-ptah-surface` bindings are all `!dense()`
(`:87-91`) — so no double card and no lost padding. Fallback path: `.provider-card` on the `<div>`
at `:33`, unchanged. The `@if (p.card) … @else` at `:26,32` makes them mutually exclusive, so each
renders its container once and only once. Both share one rule, so they cannot drift apart. The card
path does newly gain 18px of horizontal chrome where it had none; `design-spec.md:403` budgets for
exactly that down to a 280px stress case.

**Overflow and clipping (brief item 8).** Nothing clips. Neither new rule sets `overflow`, so the
cards stay `visible` as `design-spec.md:185` requires. The TASK article's parent is a
`tone="flush"` `ptah-surface-section`, which contributes no classes
(`surface-section.component.ts:25`) and no `[data-glass-surface]` (`:47-49`, hence no
`isolation: isolate` from `styles.css:3260`); the inline `.task-section ::ng-deep > section` rule
gives it 12px of padding, which clears the 4px offset. The provider cards sit in a `grid gap-2`
inside a `px-3 py-3` section (`inspector-limits-lanes.component.ts:13,21`): 8px gap and 12px padding
against a 3px offset. The nearest scroll container,
`session-inspector.component.html:156` (`overflow-y-auto`, which forces `overflow-x` to `auto` too),
is outside that 12px padding, so neither the offset shadow nor a 2px+2px inner focus ring reaches a
clipping edge.

**Checks I ran** (focused only; no `nx`, no `npm run verify`, no build/serve/e2e):

- `npx jest --config apps/ptah-extension-webview/jest.config.ts … surface-opacity.spec.ts design-tokens.spec.ts` — **2/2 suites, 87/87 pass.** Nobody had run these; see finding 6. The token insertion is safe: `surface-opacity.spec.ts:72` extracts channels with `/var\(--([a-z0-9]+)(?=[,)])/`, which cannot match a hyphenated name, so `var(--elev-block-ink)` inside `--elev-block-shadow` is never mistaken for an unfloored daisyUI channel, and the only channels the new tokens reference (`bc`, `b1`) are both in the `:where(:root)` floor.
- `npx jest … provider-lane-limit-tile.component.spec.ts` — **1/1 suite, 5/5 pass.**
- `npx jest … inspector-task-section.component.spec.ts` — **1/1 suite, 77/77 pass.** The implementer reported 112 across two suites; 77 is this file alone, consistent.
- I did not re-run `tsc` or `eslint`: the diff adds no TypeScript, and the one ESLint error the report admits (`no-regex-spaces` at the narrow-query regex) is visibly fixed — `:1880` now reads `\n {4}\}`.

**Failure modes considered and not found.** Swallowed errors, unvalidated boundaries, stale reads,
races, missing disposal, fire-and-forget and placeholder logic have no surface here: the diff adds no
TypeScript, no binding, no handler, no subscription and no async call. Unbounded session cost: the
three transitions are on `background-color`, `border-color` and `box-shadow` and are driven by
`:hover` / `:has(:focus-visible)` only — no infinite animation, no per-item observer or timer, and
`prefers-reduced-motion: reduce` disables them in both components. Partially wired behaviour does not
apply: there is no DI token, port, RPC handler or registration in the diff, so the di-lint and
`validate-deps` pre-push gates have nothing new to see. Requirements drift: the one asymmetry worth
checking — only one of the two TASK articles getting the class — does not exist; both `:520` and
`:632` were changed, as `design-spec.md:208-218` requires.

## Open risks carried from the specification (not defects in this diff)

- **Glass mode is unmeasured.** `design-review.md` finding 2 was never closed; `design-spec.md`
  made glass remediation conditional on an Electron measurement that was not supplied, and the
  implementation report confirms no override was added. Worth knowing why it is benign-by-accident:
  the TASK article's old `bg-surface-2` was never retargeted by the glass dock — `styles.css:3999`
  only rewrites `li.bg-surface-2[aria-current='true']` — so removing it costs nothing there. But the
  new 2% / 3.5% wash over a blurred `chrome` dock has no contrast number behind it.
- **`prefers-contrast: more` strengthens the fill only.** Both blocks override `background`; the
  border and offset shadow keep `--elev-block-ink` at 3.67:1 light / 4.56:1 dark
  (`design-spec.md:192`). That is exactly what `design-spec.md:247-250` prescribes, so the
  implementation is conformant — but a high-contrast user gets an opaque surface and no stronger
  edge. If that was not deliberate it is a design question, not an implementation one.
- **Dense content at ~300px** remains visually unreviewed, per the implementation report. The card
  path's new 18px of chrome and `.plan-limit-card`'s own `container-type: inline-size`
  (`plan-limit-card.component.ts:50-53`) mean its internal layout re-resolves at the narrower width.
