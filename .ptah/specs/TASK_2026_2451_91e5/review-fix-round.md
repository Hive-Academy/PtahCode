# Fix-round re-review — TASK_2026_2451_91e5

Scope: only the fix round. Read `git show ccb5b72313` in full (all 5 files, final state read in
the files themselves), `review-code-style.md` findings 1-3 and 6-9, `review-code-logic.md`
findings 2, 3 and 5, `fix-round-report.md`, and `design-spec.md:120-266` / `:468-481` / `:54-59`.
Evidence is the files, not the fix report.

Verification I ran myself (allowed focused checks only; no `nx`, no build, no e2e):

- `npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath …/provider-lane-limit-tile.component.spec.ts` — 1/1 suite, 6/6 tests pass (`.ptah/tmp/rereview-provider.log`).
- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath …/inspector-task-section.component.spec.ts` — 1/1 suite, 78/78 tests pass (`.ptah/tmp/rereview-inspector.log`).
- Each new guard regex replayed in Node against **mutated in-memory copies** of the two component
  sources (no file was edited), to prove it fails when its defect is reintroduced. Results in
  "Guard counter-case analysis".

## Verdict

APPROVED

Every item in the fix list landed as prescribed. No token value, alpha, offset or mix changed in
this round, and nothing the earlier logic review approved was disturbed: no specificity changed,
no source order of a conflicting rule changed, and the `:has()` behaviour is untouched. Two Minor
notes below, both about dead weight and test brittleness rather than rendered behaviour. Neither
blocks.

## Per-finding result

| finding | fixed as required? | evidence (file:line) | note |
| --- | --- | --- | --- |
| Style 2 (Serious) — media query | YES | `provider-lane-limit-tile.component.ts:157`, `inspector-task-section.component.ts:1634` | Both now `@media (prefers-reduced-transparency: reduce), (prefers-contrast: more)`. Declarations inside are byte-identical to `design-spec.md:156-161` / `:247-250`: same four-selector and two-selector lists, same `background: var(--surface-2)`, nothing added or dropped. No bare `prefers-contrast: more` block remains in either component (`grep` over both files returns only these two paired queries plus `prefers-reduced-motion`). Matches the repository hatch: the five rules the review cited are now at `styles.css:3099`, `:3800`, `:3918`, `:4045`, `:4077` (+9 from the cited line numbers, the shift this commit introduced) and all five use the identical paired form. |
| Style 1 (Serious) — comments | YES, all four | `provider-lane-limit-tile.component.ts:153-156`; `inspector-task-section.component.ts:1631-1633`; `:1665-1668`; `styles.css:258-259` | (a) `:153-156` is `design-spec.md:152-155` verbatim, sitting directly above the `prefers-*` block it explains; backticks escaped as `\`` for the TS template literal, which is the only difference. (b) `:1631-1633` is `design-spec.md:244-246` verbatim, directly above the `.task-block-card` contrast block. (c) `:1665-1668` is `design-spec.md:259-262` verbatim, inside `@container (max-width: 380px)` and directly above the repeated focus rule it justifies. (d) `styles.css:258-259` carries both facts the review required and `design-spec.md:478-481` states: the ink is mixed against `oklch(var(--b1))` so it stays opaque over glass, and `--elev-shadow` is not reused because glass replaces it with `--glass-elev-1`. That second claim is factually true in this tree — `styles.css:3772` is `--elev-shadow: var(--glass-elev-1)`. |
| Style 3 (Moderate) — token pair | YES | `styles.css:264-265`; `provider-lane-limit-tile.component.ts:147`; `inspector-task-section.component.ts:1628`, `:1669` | Both tokens added with exactly the prescribed values. All three former literals now use them, and the values are unchanged from what they replaced: provider focus was `3px 3px 0 0 var(--elev-block-ink-strong)` (`design-spec.md:146`) → `--elev-block-shadow-strong-sm` = the same; TASK base focus was `4px 4px 0 0 var(--elev-block-ink-strong)` (`design-spec.md:241`) → `--elev-block-shadow-strong` = the same; TASK narrow focus was `3px 3px …` (`design-spec.md:263`) → `-strong-sm`. No literal `4px 4px` or `3px 3px` focus shadow remains in either component or in either spec file (`grep` for both literals returns nothing in all four files). The tokenisation is also resolution-equivalent: `--elev-block-ink-strong` is declared in one place only, so substituting it at the theme root (token form) and at the card (former literal form) yield the same already-substituted value. |
| Style 4 (Moderate) — spec anchor | YES on the required change; new, milder fragility | `inspector-task-section.component.spec.ts:1886-1898` | The `\n {4}\}` indentation anchor is gone, and the assertions anchor on selectors as asked. But the implementation used `\s*\{\s*` and `[^{}]*\{[^}]*\}[^{}]*` where the review prescribed `[\s\S]*?`, so adjacency is now load-bearing — see new defect 2. |
| Style 6 / 7 / 8 / 9 (Minor) | YES | `styles.css:254-255`, `:270-271`; `inspector-task-section.component.ts:520`, `:632`; `inspector-task-section.component.spec.ts:1847`; `provider-lane-limit-tile.component.spec.ts:129` | Both `--surface-block-fill*` pairs now follow `--surface-highlight` in each theme block, same order in both, values untouched. `task-block-card` is first in both article class lists (no cascade effect — class attribute order carries no specificity). Describe block renamed. `.plan-limit-block` queried directly. |
| Logic 5 (Minor) — dark block | YES, and no resolved value changed in either theme | `styles.css:274-279` | All four shadow tokens are redeclared under `[data-theme-mode='dark']` with the same literal offsets. **The specific question asked:** redeclaring `--elev-block-shadow-strong` / `-strong-sm` there, while `--elev-block-ink-strong` is not redeclared, resolves to **exactly the colour it did before** — so this is not a defect. A custom property's `var()` is substituted at computed-value time on the element carrying the declaration, and `--elev-block-ink-strong` has one declaration only (`:261`); whether the strong shadow is composed at the `[data-theme]` element or re-composed at a `[data-theme-mode='dark']` descendant, the ink-strong it substitutes is the same already-substituted value inherited from that one declaration. The two strong lines are therefore inert — see new defect 1. The two *non*-strong lines do the real work: `--elev-block-ink` **is** redeclared at `:274` (55% vs 50%), so re-composing `--elev-block-shadow` / `-sm` locally is what makes the offset agree with the border in the descendant-marker case the finding described. In today's production setup both markers land on `document.documentElement`, the dark declarations win on source order for ink and shadow alike, and the resolved values are identical before and after this round. |
| Logic 2 (Minor) — narrow-container order guard | YES | `inspector-task-section.component.spec.ts:1892-1898` | Slices at the `@container` index and asserts both base rules precede it, plus the two in-query overrides in order. Would fail on reintroduction — proved below. |
| Logic 3 (Minor) — `prefers-contrast` hover guard | YES, both components | `provider-lane-limit-tile.component.spec.ts:19-24`; `inspector-task-section.component.spec.ts:1878-1882` | Each pins the full paired media query plus the complete selector list, so it double-guards Style 2 as well: reverting to the bare query also fails the test. Proved below. |
| No value drift (check 6) | CONFIRMED | `styles.css:254-255`, `:260-265`, `:270-271`, `:274-279` vs `design-spec.md:54-59` | ink 50% light / 55% dark; ink-strong 70% shared; fills 3.5% / 7% light and 2% / 3.5% dark; offsets `4px 4px 0 0` and `3px 3px 0 0`, zero blur, zero spread. Every value matches the spec table. The two new strong tokens are the only additions and both are the spec-prescribed composition of existing values. |
| No regression in the approved cascade (check 7) | CONFIRMED | `provider-lane-limit-tile.component.ts:157-162`; `inspector-task-section.component.ts:1634-1637`, `:1663-1680` | Media queries contribute no specificity, so widening the condition list (a logical OR) changed no specificity anywhere; the selector lists inside are unchanged. Both contrast blocks still sit after every rule that sets a conflicting `background` on those selectors: in the provider sheet only `.account-chip` / `.plan-window-row` follow, and in the inspector sheet `.task-block-card` appears only at `:1617`, `:1625`, `:1626`, `:1630`, `:1635-1636`, `:1664`, `:1669`, so nothing after `:1637` re-sets the fill. The `@container (max-width: 380px)` block is still at `:1663`, after the base rules at `:1617` and `:1626`, and still sets `box-shadow` only — no conflict with the contrast block's `background`. `:has(:focus-visible)` selectors, the template DOM, `role`, `aria-*` and `data-testid` are untouched by this round. |

## New defects introduced by the fix round

| # | severity | file:line | finding | required change |
| --- | --- | --- | --- | --- |
| 1 | Minor | `apps/ptah-extension-webview/src/styles.css:275-279` | `--elev-block-shadow-strong` and `-strong-sm` in the dark block are inert (see Logic 5 above: they re-substitute a token that has only one declaration, so they resolve to the same colour either way), and the comment at `:275` — "Resolve shadows against local dark ink even when the theme markers are on different elements" — reads as if it covers all four. There is no local dark ink-strong; `design-spec.md:55` states ink-strong is deliberately shared and "listed in the default block only". A later editor who adds a dark `--elev-block-ink-strong` is fine, but one who trusts the comment will believe the strong pair is already theme-local when it is not. | Either narrow the comment to the two tokens it describes and drop `:278-279`, or keep all four for symmetry and say so: "the strong pair is listed for symmetry; `--elev-block-ink-strong` is shared, so these resolve identically in both themes." No value change either way. |
| 2 | Minor | `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts:1893-1898` | Style 4 asked for the indentation anchor to be replaced by a `[\s\S]*?` bridge. It was replaced by adjacency anchors instead — `@container …\s*\{\s*\.task-block-card` requires the resting override to be the **first** rule in the query, and `[^{}]*\{[^}]*\}[^{}]*` requires the focus override to be the **second**. I confirmed the false alarms: inserting a benign unrelated rule as the first rule inside the container query fails both assertions, and inserting one between the resting and focus rules fails the order assertion — in each case with a message pointing at `box-shadow` rather than at rule order. That is the same class of fragility finding 4 was filed against, traded for a different trigger. | Keep the ordering assertion but express it by position rather than adjacency: compare `css.indexOf('.task-block-card { box-shadow: var(--elev-block-shadow-sm)')` against the index of the in-query focus rule, or use the review's `[\s\S]*?` bridge for assertion 3 and a `[\s\S]*?` bridge inside the container slice for assertion 4. |

Not required, not done, and correctly so: Style 2's optional second half ("if the ink should also
strengthen under increased contrast, that belongs in a second, bare `prefers-contrast: more`
block") was conditional on a design choice nobody made. No ink or offset changes under increased
contrast, which is what the spec prescribes.

## Guard counter-case analysis

Each regex was replayed against a mutated copy of the real source held in memory. `true` means the
guard matched (test passes); the defect must produce `false`.

**Provider `prefers-contrast` guard** (`provider-lane-limit-tile.component.spec.ts:19-24`) — baseline `true`.

| change that should break it | would it fail? |
| --- | --- |
| Delete `.plan-limit-block:hover,` from the contrast block (logic finding 3's exact scenario) | YES — `false` |
| Delete `.provider-card:hover` from the contrast block | YES — `false` |
| Revert the query to bare `@media (prefers-contrast: more)` (style finding 2's defect) | YES — `false` |

**TASK `prefers-contrast` guard** (`inspector-task-section.component.spec.ts:1878-1882`) — baseline `true`.

| change that should break it | would it fail? |
| --- | --- |
| Delete `.task-block-card:hover` from the contrast block | YES — `false` |
| Revert to bare `@media (prefers-contrast: more)` | YES — `false` |

**TASK narrow-container order guard** (`inspector-task-section.component.spec.ts:1884-1899`) — baseline: all four assertions pass.

| change that should break it | would it fail? |
| --- | --- |
| Delete the repeated `.task-block-card:has(:focus-visible)` rule inside `@container` (the defect `design-review.md` finding 5 fixed) | YES — the order assertion goes `false`. The bridge `[^{}]*\{[^}]*\}[^{}]*` cannot cross a brace, so it cannot backtrack past the next rule to find the selector elsewhere; with the rule gone it lands on `.task-stats` and stops. |
| Move the whole `@container` block above the base rules at `:1617`/`:1626` (logic finding 2's primary scenario) | YES — both base-slice assertions go `false`, because `css.slice(0, containerIndex)` no longer contains either base rule. |
| Retoken the base resting rule to `--elev-block-shadow-sm`, or the base focus rule to `-strong-sm` | YES — the base-slice regexes close on `\)`, so `var(--elev-block-shadow-strong)` is not matched by `…-strong-sm)`, and `var(--elev-block-shadow)` is not matched by `…-sm)`. |
| Delete the `@container (max-width: 380px)` query entirely | YES — `search` returns `-1` and `expect(container).toBeGreaterThan(0)` fails. |
| **Append a new unqualified `.task-block-card:has(:focus-visible) { box-shadow: var(--elev-block-shadow-strong); }` after the `@container` block** | **NO — all four assertions still pass.** This is the second half of logic finding 2's "why it matters" and it remains unguarded: the later (0,2,0) rule would beat the in-query focus override and reinstate a 4px offset on a focused narrow card. The review's own prescribed assertion has the identical hole, so the fix round delivered what was asked; I am recording the residual gap, not a failure to comply. Closing it needs a "no `.task-block-card` box-shadow rule appears after the container block" assertion, or the computed-style check logic finding 1 already asks for. |

Residual uncertainty: every assertion in both specs still reads CSS **source text**, so none of
them observes a rendered value. Logic finding 1 (Moderate, deliberately out of this fix round)
still stands — the resting, hover and focus appearance of both cards is unverified as rendered
output, and the Electron visual review remains the only thing that would catch a break in the
token chain or the shim. This re-review did not run Electron, a build, or any visual check.

## Decisions

- **Deliverable name.** Written to `review-fix-round.md` as the spawner's brief specifies, not to
  the `code-logic-review.md` of my default output contract. Evidence: the brief names this path
  explicitly, and this task folder already uses `review-code-logic.md` / `review-code-style.md`
  for its reviews — writing to `code-logic-review.md` would create an eighth naming variant, and
  writing to `review-code-logic.md` would destroy the earlier APPROVED review that is an input to
  this one. Reversible: the file can be renamed.
- **Scope held to the seven listed checks.** The declined `.plan-limit-block` / `.task-block-card`
  rename (style finding 5), the design, the token values, and the pre-existing `max-lines` warning
  (issue #1788) were not re-litigated, per the brief. Logic findings 1, 4 and 6 and style findings
  10 and 11 were deferred by the fix round itself; I confirmed they are unchanged rather than
  re-reviewing them. Reversible.
