# Code style review — TASK_2026_2451_91e5

Reviewer: independent code-style pass (different family from the codex implementation lane).
Scope: the full `git diff` of the worktree — 5 files, +77/-12. All five files read in full in the
regions they touch, plus the surrounding conventions they are judged against.

## Verdict

REVISE

Two Serious findings, five Moderate/Minor consistency findings, no Blocking finding. Nothing here
breaks a module boundary, a type guarantee or an architectural invariant — the change adds no
import and stays inside the two libraries it already belongs to. Both Serious findings are cheap
to fix (restore four prescribed comments; widen two media queries) and both protect a future
editor from a trap the current code leaves undocumented.

## Findings

| #   | severity | file:line                                                                                                                                                     | finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | required change                                                                                                                                                                                                                                                                                 |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Serious  | `provider-lane-limit-tile.component.ts:153`, `inspector-task-section.component.ts:1631`, `inspector-task-section.component.ts:1661-1662`, `styles.css:256-261` | Every explanatory comment the design-spec wrote for this CSS was dropped. `design-spec.md:152-155` prescribes a comment on the `prefers-contrast` block ("it names `:hover` explicitly: a plain `.plan-limit-block` selector here has lower specificity than `.plan-limit-block:hover` above, so hover would otherwise restore the wash for exactly the user who asked for an opaque surface"); `design-spec.md:244-246` prescribes the same for `.task-block-card`; `design-spec.md:259-262` prescribes the comment explaining why the focus rule **must** be repeated inside the container query (the outer `:has(:focus-visible)` rule is (0,2,0) and would otherwise keep a 4px offset on a focused narrow card). All three are absent. The six new tokens at `styles.css:256-261` also land with no comment, inside a block whose own header (`styles.css:235-244`) documents every design decision in it, and nothing anywhere in the source records **why the ink is opaque** (`--elev-block-ink` is mixed with `oklch(var(--b1))`, not `transparent`, so the slab stays solid over glass — `design-spec.md:478`) or **why `--elev-shadow` was deliberately not reused** (it is replaced by `--glass-elev-1` at `STY:3754`, so a glass theme would erase the block shadow — `design-spec.md:479-481`). These are not decorative comments: an editor who tidies `.task-block-card:hover` out of the contrast block, or deletes the "redundant" focus rule inside the container query, silently reintroduces the defect revision 2 of the spec was written to fix. | Restore the three comments verbatim from `design-spec.md:152-155`, `:244-246` and `:259-262`. Add two lines above `styles.css:256` recording that the ink is mixed against `--b1` so it is opaque over glass, and that `--elev-shadow` is not reused because the glass layer overrides it.          |
| 2   | Serious  | `provider-lane-limit-tile.component.ts:153`, `inspector-task-section.component.ts:1631`                                                                       | `@media (prefers-contrast: more)` inverts the repository's two established hatches. Every rule in `styles.css` that turns a translucent fill opaque pairs the queries — `styles.css:3090`, `:3791`, `:3909`, `:4036`, `:4068` are all `@media (prefers-reduced-transparency: reduce), (prefers-contrast: more)`. Bare `@media (prefers-contrast: more)` is reserved for *raising edge and line contrast* (`styles.css:3120`, `:3812` set `--glass-edge-*` / `--glass-line`, never a fill). The new blocks do the opposite of both: they use the bare query to opacify a fill, and they leave the ink and offset untouched. `design-spec.md:542-546` reaches for `styles.css:3986` as its justification, but that gate keeps the solid *utilities* for either preference — and these cards no longer use those utilities, they use their own translucent `--surface-block-fill`. The result is the only translucent surface in the renderer that a reduced-transparency user does not get opaque. | Change both to `@media (prefers-reduced-transparency: reduce), (prefers-contrast: more)`. If the ink should also strengthen under increased contrast, that belongs in a second, bare `prefers-contrast: more` block, matching `styles.css:3120`. |
| 3   | Moderate | `provider-lane-limit-tile.component.ts:147`, `inspector-task-section.component.ts:1628`, `inspector-task-section.component.ts:1662`, `styles.css:258-259`      | The block offset magnitude now lives in four source positions across two libraries plus a spec regex (`inspector-task-section.component.spec.ts:1884` pins `3px 3px` as literal text). The resting offsets are tokenised (`--elev-block-shadow`, `--elev-block-shadow-sm`) but the three focus shadows are literal, so the 4px/3px pair can no longer be changed in one place. Answering the brief's question directly: a *local* custom property is not the cleanest expression here, because the two halves of this recipe live in two libraries and must stay in lockstep — a local property would have to be declared twice and could drift. A global token pair beside the existing two is the right shape and makes the duplication in finding #5 harmless.                                            | Add `--elev-block-shadow-strong: 4px 4px 0 0 var(--elev-block-ink-strong);` and `--elev-block-shadow-strong-sm: 3px 3px 0 0 var(--elev-block-ink-strong);` at `styles.css:259`, and use them at the three sites. Update the spec regex at `:1884` to match the token.                              |
| 4   | Moderate | `inspector-task-section.component.spec.ts:1880`                                                                                                               | The new `narrow` extraction anchors on indentation: `/@container\s*\(max-width:\s*380px\)\s*\{([\s\S]*?)\n {4}\}/`. The established assertion six lines below (`:1892`) anchors on selectors instead, with a plain `[\s\S]*?` bridge. Reindent the `styles:` block by one level — or wrap a long declaration — and the capture group silently becomes the wrong slice, so the two `narrow` assertions fail with a message that points at `box-shadow` rather than at whitespace. This is a new fragility, not the file's existing idiom.                                                                            | Drop the `\n {4}\}` anchor. Follow `:1892` and assert on selector order within the container query, e.g. `/@container\s*\(max-width:\s*380px\)[\s\S]*?\.task-block-card\s*\{[^}]*box-shadow:\s*var\(--elev-block-shadow-sm\)/`.                                                                   |
| 5   | Moderate | `provider-lane-limit-tile.component.ts:129` vs `inspector-task-section.component.ts:1617`                                                                     | One recipe, two names with different suffixes: `.plan-limit-block` and `.task-block-card`. `.plan-limit-block` is also the only `*-block` class in the repository (`task-block-card` aside) and reads as the shadow *mechanism* rather than the thing it styles, next to neighbours named `.provider-card`, `.account-chip`, `.plan-window-row`. Because the recipe is intentionally duplicated (see Verified), the shared name is the only thing that lets a future reader find both copies with one grep.                                                                                                             | Settle on one suffix for the pair — `.plan-limit-block-card` / `.task-block-card`, or `.plan-limit-block` / `.task-block` — so a single search finds every copy of the recipe. Update `provider-lane-limit-tile.component.spec.ts:121` and the three regexes in `inspector-task-section.component.spec.ts:1881-1884` with it. |
| 6   | Minor    | `styles.css:260-261`                                                                                                                                          | `--surface-block-fill` and `--surface-block-fill-hover` are appended after the `--elev-*` group, so the `--surface-*` family that runs unbroken from `:247` to `:253` is now split in two by four shadow tokens. The `--elev-block-*` additions at `:256-259` are correctly placed beside their relatives; these two are not.                                                                                                                                                                                                                                                                                             | Move the two `--surface-block-fill*` declarations up to follow `--surface-highlight` at `:253`. Mirror the same order in the `[data-theme-mode='dark']` block.                                                                                                                                   |
| 7   | Minor    | `inspector-task-section.component.ts:520`, `:632`                                                                                                             | `task-block-card` is placed last in the class string, after the Tailwind utilities. The file's own convention puts the component class first — `:1302` `"task-source-detail order-last m-0 …"`, `:1324` `"task-other-worktrees-detail order-last …"` — and so does the sibling edit in this same diff, `provider-lane-limit-tile.component.ts:27` `"plan-limit-block grid min-w-0 gap-1"`. `design-spec.md:217` prescribed the trailing position, so the spec propagated the inconsistency rather than the implementer inventing it.                                                                                   | Move `task-block-card` to the front of both class strings.                                                                                                                                                                                                                                      |
| 8   | Minor    | `inspector-task-section.component.spec.ts:1878`                                                                                                               | The new `it` has no `(Vn)` tag. Every other test in `describe('visual review fixes (V1, V4, V5, V6, V7)')` (`:1847`) carries one — `(V1)` at `:1860`, `(V4)` at `:1888`, `(V5)` at `:1896` — and the describe title enumerates them, so the block's contract is that each test maps to a numbered visual-review finding. The new test breaks the scheme and the title was not extended.                                                                                                                                                                                                                                | Tag the test with the review id it guards and add that id to the `describe` title, or state in the title that it guards the revision-2 specificity defect.                                                                                                                                       |
| 9   | Minor    | `provider-lane-limit-tile.component.spec.ts:120-121`                                                                                                          | `querySelector('ptah-plan-limit-card')` runs twice on consecutive lines, and `:121` then walks `?.parentElement?.className`. No other assertion in this file traverses upward, and the file assigns a `const` when it reuses a query (`:37` `const bar`). The upward walk also fails for the wrong reason if a wrapper node is ever inserted between the block and the card. The sibling assertion at `:27` is fine — `firstElementChild?.className` matches the file's existing idiom at `:42`.                                                                                                                       | Replace `:121` with a direct assertion on the class, e.g. `expect(root.querySelector('.plan-limit-block')).not.toBeNull();`, matching the direct-selector style at `:34`.                                                                                                                        |
| 10  | Minor    | `inspector-task-section.component.ts:1617-1620` vs `provider-lane-limit-tile.component.ts:131-135`                                                            | The two halves of the recipe are not self-contained in the same way. `.plan-limit-block` owns its radius and padding in CSS (`--ptah-card-radius-inset`, `--ptah-space-2`); `.task-block-card` leaves radius and padding to the `rounded-box p-2.5` utilities on the element. Applying `task-block-card` to a second element therefore yields an unrounded slab, while `plan-limit-block` carries everything. Not worth changing on its own — `rounded-box` is DaisyUI and pre-existing on this article — but it is why the two class names cannot be read as interchangeable.                                           | No change required if #5 gives them clearly distinct names. If the recipe is ever hoisted, fold radius into the class on both sides.                                                                                                                                                             |
| 11  | Minor    | `inspector-task-section.component.ts` (whole file)                                                                                                            | `npx eslint` reports `max-lines` at 2252 lines against a 700 limit (warning, pre-existing). This change adds 18 lines to a file already at 3.2× the threshold, and the inline-styles constraint (`inspector-task-section.component.spec.ts:1848-1858` reads the block as source text) means this file will keep absorbing every future style change to the TASK card. Evidence to inspect, not a defect in this diff.                                                                                                                                                                                                  | None in this task. Worth a modernization follow-up: extract the non-style parts (the 1000-line template, the view-model computeds) so the file that must hold the styles is not also the largest in the library.                                                                                 |

## Verified

**Token naming and placement (brief item 1).** The six names follow the two families already in the
block: fills are `--surface-*` (`styles.css:247-253`), shadows and shadow colours are `--elev-*`
(`:254-255`). `--elev-block-ink` / `-ink-strong` / `--elev-block-shadow` / `-sm` sit directly after
`--elev-shadow-raised`, beside their relatives. Only the two `--surface-block-fill*` placements are
off (finding #6). All six derive from daisyUI's `--bc` / `--b1` channels through `color-mix(in oklch, …)`,
which is what `styles.css:238-243` requires so every picker theme — including the deferred ones —
resolves them.

**The dark override block carries only what differs.** `[data-theme-mode='dark']` overrides
`--elev-block-ink` (50% → 55%), `--surface-block-fill` (3.5% → 2%) and `--surface-block-fill-hover`
(7% → 3.5%), and correctly omits the rest: `--elev-block-shadow` and `-sm` reference
`var(--elev-block-ink)`, so they pick up the dark ink at use time with no restatement, and
`--elev-block-ink-strong` is deliberately shared — `design-spec.md:55` states "dark needs no
separate value; the expression is" theme-relative. No redundant declaration in the block.

**Token discipline.** Every value in the new CSS resolves through an existing token, and each one
exists: `--ptah-space-2` (`libs/frontend/ui/src/lib/tokens/ptah-tokens.css:12`), `--ptah-border-width`
(`:78`), `--ptah-duration-fast` (`:269`), `--ptah-ease-standard` (`:272`), `--ptah-card-radius-inset`
(`:423`), `--surface-2` (`styles.css:249`). The change is a net *improvement* in token discipline:
it retires three literals the old `.provider-card` carried — `border-radius: 0.5rem`,
`padding: 0.45rem 0.6rem 0.5rem` and `box-shadow: 0 1px 2px rgb(0 0 0 / 0.2), inset 0 0 0 1px
color-mix(in srgb, currentColor 6%, transparent)` (`parity-inventory.md:180`) — and replaces the
`in srgb`/`currentColor` mixes with the repository's `in oklch` channel derivation. The only
remaining literals are the three focus shadows (finding #3).

**Where the style lives (brief item 3).** The split is correct and consistent. Tokens belong in
`apps/ptah-extension-webview/src/styles.css` because that is where the whole `--surface-*` /
`--elev-*` family already lives and where the theme channels they mix are in scope; the recipes
belong in the component `styles:` blocks because that is how both components already style their
containers (`provider-lane-limit-tile.component.ts:159-169` pre-existing, `inspector-task-section.component.ts:1635-1673`
pre-existing). `inspector-task-section` keeping its styles inline is required by its own spec and is
not treated as a finding. Both libraries already consume `--surface-*` from the app sheet
(`parity-inventory.md:207-217`), so no new coupling is introduced.

**Duplication is the right call (brief item 4).** `chat` imports `chat-ui`
(`libs/frontend/chat/src/lib/utils/turn-facts.utils.ts` among others) and `chat-ui` imports nothing
from `chat` — verified in both directions. Hoisting the recipe into `chat-ui` would be legal but
pointless (a stylesheet cannot be imported across an Angular component's encapsulation boundary
without `::ng-deep` or a global class), and `inspector-task-section` cannot consume a global utility
class without breaking the source-text contract its own spec depends on
(`inspector-task-section.component.spec.ts:1848-1858`). Reversing the direction to put it in `chat`
would create the cycle the repository forbids. Duplicating nine lines of declarations is the correct
trade; finding #3 removes the only values that must stay numerically in lockstep, which is what
makes the duplication safe rather than merely tolerable.

**Template class strings (brief item 6).** No dead or contradicting utility. The five `bg-surface-1`
removals (`:570`, `:1027`, `:1089`, `:1302`, `:1324`) each leave `border border-surface-border` plus
geometry, all still meaningful, and `:1514` correctly keeps its fill as the spec intended
(`design-spec.md:422`). On the two articles, `bg-surface-2` and `shadow-[var(--elev-shadow)]` are
removed in the same edit that adds the class replacing them, so no utility is left fighting a CSS
rule — `.task-block-card` sets `background`, `border` and `box-shadow`, and the template retains only
`rounded-box` and `p-2.5`, which the class does not touch. Utility order within each string is
unchanged from before. The only placement issue is finding #7.

**Test style (brief item 7).** The three source-text regexes at
`inspector-task-section.component.spec.ts:1881-1884` match the established pattern — they read the
block through `componentStyleText()` (`:1850-1858`) exactly as `:1891-1893` does, and they pin tokens
rather than computed values, which is the right level for a styles-as-source assertion. The two
additions in `provider-lane-limit-tile.component.spec.ts` deliver precisely what
`design-spec.md:555` asked for, one per template path, and land inside existing multi-assertion
tests as that file already does. Skipping the unnecessary `mount()` call that the neighbouring `(V4)`
test makes is an improvement, not a deviation. Findings #4, #8 and #9 are the exceptions.

**`prefers-reduced-motion` handling is conventional.** A component-level
`@media (prefers-reduced-motion: reduce) { transition: none; }` is the established repo pattern —
`agent-avatar.component.ts:249`, `compact-session-activity.component.ts:212`,
`composer-compact-bar.component.ts:130`, `cli-lane-usage-summary.component.ts:47`,
`turn-disclosure-row.component.ts:40` and ~30 more. It is belt-and-braces with
`ptah-tokens.css:560-568`, which already collapses `--ptah-duration-fast` to `0.01ms` under the same
preference, but the local block is what siblings do and is also what the spec-reading tests can
assert on. Not a finding.

**CSS formatting is not a finding.** The new single-line rules (`inspector-task-section.component.ts:1625`,
`:1630`, `:1661-1662`) sit alongside expanded rules, but that mix pre-exists in both files —
`provider-lane-limit-tile.component.ts:167-169` are single-line and untouched by this change — so
the repository's formatter is not enforcing expansion and this is not formatter-owned territory
being trespassed on.

**Library boundaries (brief item 9).** Zero import lines in the diff. No file moved, no project
added, so no `scope:*` / `type:*` tag change is due. Both projects are already
`["scope:webview", "type:feature"]` (`libs/frontend/chat/project.json:7`,
`libs/frontend/chat-ui/project.json:7`) and the existing `chat → chat-ui` edge is unchanged. No
`eslint-disable` of `@nx/enforce-module-boundaries`, no deep relative path into another lib's `src/`,
no `as any`, no `@ts-ignore`, no new implicit `any` — the diff adds no TypeScript expressions at all
beyond two `expect` calls.

**Glass is correctly out of scope.** `design-spec.md:483-538` defers the glass contrast measurement
to the visual review and specifies a glass-only `--elev-block-ink` override at 65%
(`design-spec.md:529-533`) to be added *only if* a capture fails. That block is absent, which is
correct at this stage, not an omission.

**Checks run.**

- `npx eslint` on the four TypeScript files: 0 errors, 1 warning — the pre-existing `max-lines` on
  `inspector-task-section.component.ts` (finding #11). No stylelint config exists in the repository,
  so `styles.css` has no automated style gate to consult.
- `npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.spec.json` and
  `… libs/frontend/chat/tsconfig.spec.json`: no diagnostic in any changed region. The two
  diagnostics reported inside `inspector-task-section.component.spec.ts` are at `:261` and `:575`,
  both far outside the `:1875-1886` hunk and untouched by this diff; the rest (`mock-rpc-service.ts`,
  `BigInt` target errors in `libs/shared`, `libs/worker-protocol`) are artefacts of invoking `tsc`
  directly on a spec tsconfig outside Nx and are unrelated to this change.
- Per the brief, no `nx`, `npm run verify`, jest, build, serve or e2e target was run.

**Remaining uncertainty.** This review judges structure and consistency only. Whether the new ink
and fill percentages meet 3:1 non-text contrast on each theme, and whether the removed
`bg-surface-1` fills change the glass dock presentation (`styles.css:3995-3998` rewrites
`.bg-surface-1` inside `aside[data-inspector-dock][data-glass-surface='chrome']`, so the four nested
wells leave that rewrite — acknowledged at `design-spec.md:473`), are measurements for the visual
review, not style judgements. Runtime failure modes are the parallel logic review's lane.

## Decisions

- **Deliverable filename.** Written to `review-code-style.md` as the task brief explicitly names,
  rather than the role's default `code-style-review.md`. Options: the brief's path, or the role
  default. Evidence: the spawning brief states the absolute deliverable path twice and asks for
  `WROTE: <path>` against it; a second file under a different name would leave the orchestrator
  reading a stale or absent document. Reversible (a rename).
- **Severity of finding #2.** Taken as Serious, not Moderate. Options: Moderate (a preference about
  which media query to use) or Serious (a deviation from an established repository idiom with a real
  cost). Evidence: five existing rules in `styles.css` pair the two queries for exactly this
  situation and two use the bare query for exactly the other one, so the convention is unambiguous
  and the deviation leaves one translucent surface that one accessibility preference does not fix.
  Per the role's rule, an undecidable case takes the higher level. Reversible.
