# Implementation plan — C closed, D opened

For the decision recorded in `context.md`. **Nothing here is built yet.** No
renderer file was touched. This plan waits for the user's go-ahead, and the
work belongs in a new task with its own branch.

## What the prototypes mean in the real code

The good news first: **this is a presentation change, not a data change.**
The view model already carries every field the two concepts need.

| The prototype needs | The code already has |
| --- | --- |
| one entry per limit window | `ProviderLaneLimitModel.windows`, a `PlanLimitTileModel[]` |
| the window key, state and percent | `PlanLimitTileModel.window`, a `PlanWindowDetailModel` with `windowKey`, `state`, `percent`, `label` |
| model families | `PlanWindowDetailModel.group`, already a structured field |
| reset and source for the opened state | `reset`, `resetFacts`, `sourceChips`, `note` on the same model |
| an unknown that is not a zero | `unavailableReason`, and `usedText` already reads "unknown" |
| a tooltip on hover and on focus | `[ptahTooltip]` in `libs/frontend/ui`, with `tooltipOnFocus` true by default |
| a provider mark | `cliMarkFor` in `chat-ui/atoms/agent-avatar/agent-marks.ts` and `ptah-brand-mark` in `libs/frontend/ui` |

So no work is needed in `stats-limit-view-model.ts`, in the store, or in the
backend. The change is confined to how the section draws what it is given.

## Where the weight is today

| File | Lines | Role |
| --- | --- | --- |
| `chat-ui/.../inspector-stats/inspector-limits-lanes.component.ts` | 57 | the PLAN LIMITS section: a grid of one tile per provider |
| `chat-ui/.../plan-limits/provider-lane-limit-tile.component.ts` | 90 | wraps the shared card and adds the non-window tiles |
| `ui/.../plan-limits/plan-limit-card.component.ts` | 426 | **the shared dense card. This is what makes the section tall.** |
| `chat/.../session-inspector/inspector-task-section.component.ts` | 2381 | the TASKS section |

**`PlanLimitCardComponent` must not change.** The analytics plan-limits panel
and the design-preview shots use the same component at other densities. The
inspector needs its own presentation beside it, not a new density on it.

## The shape to build

Two presentational components in `chat-ui`, both driven by the existing
`ProviderLaneLimitModel`, and one state that chooses between them.

1. `inspector-limits-strip.component.ts` — concept C, the closed state. One
   chip per window: the mark once per provider, then `5h 18`, `7d 41`, with
   the family name inline for a provider whose windows carry a `group`. The
   chip is a `<button>` with `[ptahTooltip]` carrying the window's full
   description, and an `aria-label` that states provider, window, number and
   state in words.
2. `inspector-limits-ledger.component.ts` — concept D, the opened state. One
   row per window in five fixed columns: indent, window label, segmented bar,
   percent, flag. The provider name and mark appear once, in a header row
   above its windows, and a family sub-heading groups the windows that carry
   a `group`.
3. `inspector-limits-lanes.component.ts` keeps its place as the section
   shell: heading, provider count, refresh notice, and one disclosure button
   that switches the body between the strip and the ledger.

The non-window tiles that `ProviderLaneLimitTileComponent` renders today,
credits, individual allowance and local usage, stay with the provider in the
opened state and are hidden in the closed state. They are not windows, and
the closed state is a window strip.

**State.** `StatsTileExpansionState` already keys expansion by session and
tile id, so the section's open flag belongs there under a section key, not in
a new service. One flag for the whole section, not one per provider: the
decision is "the section is a strip or a table".

## Order of work

1. **The segmented bar and the chip as atoms**, with their own spec files.
   They carry the token rules the prototypes proved: state from the `state`
   field, never from the percent; the "not confirmed" dashed track; and no
   raw colour value.
2. **The ledger component**, because it is the harder of the two and it
   reuses the atoms.
3. **The strip component.**
4. **The section shell and the disclosure**, including the accessible name of
   the disclosure and `aria-expanded` with `aria-controls`.
5. **The Tasks section.** Different in production from the prototype: it
   shows ONE linked task with many states, not five rows. The same two states
   apply: a short closed row with the status glyph, the title and the age,
   and today's full card as the opened state. This is the largest piece of
   the work and it should be a second batch, after the limits section is
   merged.

## Accessibility contract, carried from the review

Every one of these cost a correction in the prototypes, so they are
acceptance criteria, not advice:

- The accessible name states the status. `aria-label` replaces the inner
  text, so it carries provider, window, number and state in words. The
  tooltip adds detail on top of the name.
- Every icon-only button is named, including the disclosure.
- A `<button>` holds phrasing content only: `<span>` and `<svg>`.
- A collapsed panel carries the `hidden` attribute; it is not styled away.
- The focus ring uses `var(--base-content)`, not `var(--primary)`, which
  fails contrast at 1.40:1 on the light surface.

## Tests and gates

- Unit specs beside each new component, in the pattern the existing
  `*.component.spec.ts` files use.
- `inspector-limits-lanes.component.spec.ts` needs updating: it asserts the
  current markup.
- The visual check is already wired: `plan-limits-visual.e2e.spec.ts` in the
  webview e2e harness and `plan-limits-rail.shot.ts` in the Electron
  design-preview shots both render this rail. Extend them with the closed and
  the opened state in both themes.
- Scoped verification only: `npm run verify -- --related -p chat-ui,chat`,
  then `npm run verify -- -t lint,typecheck -p chat-ui,chat`. The template
  change needs `npm run verify -- -t typecheck-templates -p
  ptah-extension-webview`, and the full gate is the pull-request CI.

## What could go wrong

| Risk | Answer |
| --- | --- |
| The shared card is used in three places; changing it would move the analytics panel too. | Do not touch it. Build the inspector presentation beside it. |
| The strip wraps, so the percent column cannot align in the closed state. | That is the accepted trade-off of concept C, and the reason the opened state is concept D. |
| A provider with many windows makes the strip wrap to several lines, which costs the compactness the user asked for. | The measured case is six providers and ten windows at 178 px. Measure again with the real account set before merging, with `measure.mjs` as the pattern. |
| The Tasks section is 2381 lines and holds many states. | Second batch, separate review. Do not start it inside the limits batch. |

## Estimate

Two batches. The limits section is the first and is roughly a day: three
components, their specs, the shell change and the visual check. The Tasks
section is the second and is larger, because its many absence and loading
states each need a closed form.
