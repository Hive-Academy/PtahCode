# Rail B7: work list flatten and approved removals

## Files

- MODIFIED `libs/frontend/command-center/src/lib/components/command-work-list.component.ts`
- MODIFIED `libs/frontend/command-center/src/lib/components/command-work-list.component.spec.ts`

## Changes

- Removed the work list's own `stateBorder` import, its `[class]` binding and its field. `command-state-icon.ts` is unchanged, so `stateBorder` is still exported for `command-overlay`.
- D15 removals: the state-coloured `border-l-4` edge, the fade, and the "Scroll list ↓" cue (`isClipped`, `atEnd`, `updateClipping`, `updateScrollPosition`, the `ResizeObserver`, `afterEveryRender`, `AfterViewInit` and `OnDestroy`).
- Removed both frames: the outer `section` lost its border, background, radius and padding, and the `relative` wrapper div is gone. The `ul` no longer has `overflow-y-auto` or `h-full`. `.rail-scroll` is now the only scroller.
- Kept the semantics: `section[aria-label="Delegated work"]`, the `h2`, the `ul[aria-label]`, the polite announcer, roving tabindex, arrow/Enter keys, `focusRow`, and the off-canvas footer.
- The heading is now "Delegated work" plus a count chip (`badge badge-ghost badge-sm`, `data-test="work-count"`). The old "Delegated work · N" text is gone.
- Each row is two lines in a grid (`auto / 1fr / auto`):
  - Size: `min-h-11` (44 px), `py-2 pe-3`, and an inline-start padding of `12 + depth × 12` px, with depth capped at 3.
  - Line 1: the provider mark or monogram (plus the branch glyph for a child), then the label, then the state icon on the right in its state colour.
  - Line 2 (`data-test="work-row-meta"`): provider · `stateLabel(state)` · relative time. Unknown parts are left out.
- Selected row: `bg-base-300` tint, `aria-current="true"`, and an absolutely positioned 2 px `bg-base-content` bar at the inline start (`data-test="work-selected-bar"`, `aria-hidden`). Hover uses the same `hover:bg-base-300` tint. The warning ring and outline are gone. The focus-visible outline is unchanged.

## Checks (run in the worktree)

- `npx eslint <both files>`: exit 0. Warning: the `@nx/enforce-module-boundaries` rule was skipped because no cached ProjectGraph was available.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`: exit 0.
- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/components/command-work-list.component.spec.ts`: 20 of 20 passed.
- Not run: the Angular template compile (`typecheck-templates`). The coordinator runs it with the B9 integration.

## Spec updates

- Two old clipping and cue tests were replaced by one test for the flat list: no frame or scroller classes on the section or list, the list is a direct child of the section, no fade or cue, the row is 44 px with `py-2`/`pe-3`, no row border, and no selected bar when nothing is selected.
- The selected-row test now checks `aria-current`, the tint, the bar element and its classes, that the old ring, outline and edge are gone, and the exact meta line "Codex · Queued · 3m ago".
- The state-word tests now use `stateLabel` text ("Completed", "Unknown", ...) and check that no `border-l-state-*` class is present.
- The indent expectations moved to 12/24/36/48 px.
- The count assertions read the chip.

## Deviations

- The relative time on line 2 is "3m ago" with no "Updated" prefix. This follows the spec §4 Work line "provider · state · updated" and its example "Anthropic · Running · 4s ago".
- The hover and selected tint use the existing `bg-base-300`. The repo has no `--hover` token, and the spec's contrast table (row "selected/hover tint worst case") uses base-300.
- The announcer text still uses the raw state word ("Work 1: running"). This is unchanged behaviour and outside the B7 contract.

## Left for B9

- The page CSS still has the `.work-list-region` wrapper rules, and the page spec still asserts them.
