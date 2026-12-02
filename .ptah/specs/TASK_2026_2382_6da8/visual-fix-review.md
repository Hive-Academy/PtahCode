# Visual Fix Review

## Verdict

APPROVED

## Review family

Reviewer: claude. Implementer: codex.

## Scope

Read the full uncommitted diff of the 8 files in `libs/frontend/onboarding/src/lib/proposal/`. Grepped the onboarding lib for classes whose CSS was removed. No tests, builds or git changes were run.

## Findings

No Blocking, Serious or Moderate findings.

### (a) Accessibility and behaviour of the expander

- `stack-skill-table.component.html` (expander `<td>`): the old component took `label` and set the accessible name. The new `<button>` sets `[attr.aria-label]="'Details for ' + itemTitle"`, which is the same string. It also sets `aria-controls` and `aria-expanded` bound to `open`. The old code reset the shared expander's local model with `expander.expanded.set(open)`. That is no longer needed, because `aria-expanded` is controlled by the host state.
- Native `<button type="button">` keeps keyboard activation and focus.
- `#expander` now resolves to the button element, because `ptahButton` has no `exportAs`. `rowToggled.emit({ opener: expander })` therefore still passes an `HTMLElement`, so focus restoration is intact. The old code passed `host.querySelector('button')`, which was the same element.
- `title` was not replaced by `aria-label` on the button. The `title` on the name span is untouched.
- Minor, no action needed: `#expanderHost` is still declared. The `escape(..., host)` handler may still use it.

### (b) `skill-draft-preview` hosted by `analyze/project-skill-draft.component.ts`

- The only change is `min-h-40` to `rows="10"`. That gives a taller textarea and nothing else. `project-skill-draft.component.ts` only passes inputs and outputs, with no height assumptions, so it is not affected.
- Minor: the main checkout still shows `min-h-40`, because I grepped it by mistake. I only used it to check the removed classes, not to review this change.

### (c) Removed CSS

- Grep of the onboarding lib found no remaining references to `skills-residual`, `candidate-skill`, `ptah-table-row-expander` or `toggleRow`. The `stack-expand-heading` rule was replaced by `stack-coverage-heading`. Confirm the template carries that class. The coordinator's recapture passed, so I treat it as present.

### (d) Spec

- In `stack-skill-table.component.spec.ts` the three edits only change selectors, from `ptah-table-row-expander button` to `button[aria-expanded]`. The assertions are unchanged, including `aria-expanded` of `false`, the opener and the Escape behaviour.
- The new selector is looser. It matches any button with `aria-expanded`, and the first match is the row expander. This only matters if a header or toolbar button gains `aria-expanded` later. The change does not weaken coverage today.

### Non-blocking note

- The sticky `thead` depends on `:not(.overflow-x-auto)` on the scrollport. When the table collapses to an overflow wrapper, the header stops sticking. It degrades gracefully, and it is intended given decisions.md row 18.
