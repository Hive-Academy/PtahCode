# TASK_2026_2489_1790 - TASK card metrics grid baseline

Upstream issue: Hive-Academy/PtahCode#1790 - fix(chat): align the TASK card metrics grid
when a label wraps.

## Problem

In the TASK section of the session-inspector rail, the four-cell digest metrics grid
(`.task-stats`, slot 8 of `inspector-task-section.component.ts`) loses its baseline when one
label wraps. "Pending you" wraps to two lines while "Decisions", "Questions" and "Entries"
stay on one, so the pending value sits a full line below the other three values.

Observed at container widths 449 px (4-across) and 290 px (2x2), in `anubis`,
`anubis-light` and both glass themes. Pre-existing, not a regression: the grid was restyled
by a container-only task that scoped this fix out.

## Relevant source

- `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts`
  - template slot 8, `.task-stats` / `.task-stat` (around lines 1025-1083)
  - inline `styles:` block (`.task-stats` around line 1643, the 380px container query around
    line 1663)
- `libs/frontend/ui/src/lib/charts/stat.component.ts` - `ptah-stat` inner markup: a flex
  column holding the label span and the value row.

## Constraints

- No DOM, `aria-*`, `data-testid`, `role` or text changes.
- No cell width change; keep the 4-across and 2x2 layouts at their breakpoints.
- Keep the `styles:` block inline in the component (the spec reads it as source text).
- `inspector-task-section.component.spec.ts` passes with no assertion weakened.

## Acceptance criteria

- [ ] At 449 px and 290 px, in `anubis` and `anubis-light`, the values share one baseline
      when "Pending you" wraps.
- [ ] No cell changes width; 4-across and 2x2 layouts unchanged.
- [ ] No DOM node, `aria-*` attribute, `data-testid`, `role` or text changes.
- [ ] `inspector-task-section.component.spec.ts` passes unchanged.
- [ ] `npm run verify -- -t lint,typecheck -p @ptah-extension/chat` and
      `npm run verify -- -t typecheck-templates -p ptah-extension-webview` pass.
- [ ] Before/after capture of the TASK card at both widths, both themes.
