# B8 fix round (one round)

Source: `code-logic-review.md` in this folder. Read its numbered findings first. Work only in this worktree.

## Fix all of these

1. **Blocking.** `bot-skills-picker.component.ts`, `tool-id-chip-input.component.ts`: restore the space before `(unavailable)`, `(unresolved)` and `in both lists`, so the text reads "missing (unavailable)". `bot-selection-controls.spec.ts` must pass without a change to its assertions.
2. **Blocking.** `command-scene.component.ts`: the scene must take the height of its stage in compact. Give the host `display: block; height: 100%; min-height: 0`, and drop `min-h-[320px]` in compact only (the value at other widths stays). `resize()` and `sceneViewport` must work for 210 px and 64 px heights, with no negative or zero sphere radius and no NaN. When the stats band covers the whole stage (844x390), draw nothing rather than a clipped scene. Check that `display: block` changes nothing at desktop size.
3. **Serious.** `command-center-page.component.css`: a `p[role="status"]` in the compact header takes its own full-width line below the title and actions. The title and the actions stay on one line.
4. **Serious.** `space-connections-panel.component.ts`: `space-update-key-input` gets `compact:min-h-11 compact:text-base`.
5. **Moderate.** `apps-page.component.ts`: a drag or a key resize that began before the change to compact must not write `appsSplitWidth`. Restore the width from the start of the gesture, in every end path, destroy included.
6. **Moderate.** `apps-page-splitter.spec.ts`: assert the compact `display: none` rules and add one test for each case in item 5.
7. **Moderate.** `command-center-start.component.ts:141`: add `compact:!grid-cols-1`.
8. **From the out-of-scope list.** `usage-worktree-list.component.ts`: `usage-worktrees-toggle` gets a 44 px height in compact.

Do not touch `analytics-usage.store.ts` or `analytics-usage.store.ledger.spec.ts`. Leave the coordinator's edits in `page-header.component.ts`, `dashboard-grid.component.html`, `dashboard-toolbar.component.ts` and `command-center-start.component.ts:92` as they are.

## Rules

- No change at widths of 640 px and more with a height of 500 px and more.
- Never put `compact:` and a width variant for the same property on one element without `compact:!`.
- No git commit, push, stash, restore, reset or checkout. No `gh`, `npm run verify`, `nx`, build or e2e.
- Tests: `node scripts/verify.mjs --exec --task b8-fix -- npx jest --config <lib jest config> --runInBand --coverage=false --runTestsByPath <specs>`. Run every spec that belongs to a component you change, plus `bot-selection-controls.spec.ts`. Then `npx tsc --noEmit --project <lib tsconfig>` and `npx eslint <changed files>`.

## Deliverable

`b8-fix-report.md` in this folder: one line per item with `file:line`, the exact test commands with results, and what you could not check.
