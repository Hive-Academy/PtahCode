VERDICT: APPROVED

Scope: commit 6e223810d2, fix-scoped. Read the view-model, formatting helpers, worktree list, dashboard template diff, chart template and geometry diffs, and the contract doc change. Ran the four dashboard specs (worktree-list, view-model, dashboard component, formatting): 4 suites, 124 tests, all pass. Nothing was rendered, so the visual items are source-level only, as in the original review.

## Original findings (review-phaseB.md)

1. Serious, coverage gap raised the partial badge: **Resolved.** `usage-summary.view-model.ts:608-629` (`classifySources`) sends a gap on a healthy source to `info`, and only severity `actionable` goes to the visible list. `isPartial` is `sources.some(sourceSeverity === 'actionable')` (about `:381`). The empty-state condition is `vm.emptyPartialMessage !== ''` (`usage-dashboard.component.html:69`), so the ledger-gap text is kept. Chart markers still come from `notRecordedByDay`. The "Info" summary is now "Notes".
2. Moderate, recording-nothing source downgrades `full` days: **Resolved.** `isRecordingSource` (`:655-658`) excludes unavailable sources, and info-severity sources without `coverageStart`, such as `ollama-cloud`. It is used at `:669`. `recording.length` in the `full` test is now computed over the filtered set, so it is consistent.
3. Minor, dead `coverageStartDay`: **Resolved.** The field and its assignment are removed.
4. Minor, `claude-ledger` display name: **Resolved.** `usage-formatting.ts:306` maps it to `'Claude'`.
5. Minor, unavailable-reason wording: **Resolved.** The contract is documented at `rpc-analytics.types.ts:84-88` and in the component input doc. The prefix is kept, with no runtime stripping.
6. Minor, page index restored after the rows shrink and grow: **Resolved.** `usage-worktree-list.component.ts:167-170` uses a `linkedSignal` keyed on the sorted row-key set. The page resets when the set changes and survives a refresh with the same set. `currentPage` still clamps.
7. Minor, `worktreeCount` smaller than the rows: **Resolved.** `Math.max(repository.worktreeCount ?? pathRows.length, worktreeRows.length)`. The dead `?? 0` in the sort was not checked further and does no harm.
8. Minor, same-named repositories: **Resolved.** `buildRepositoryRows` plus `nameDisambiguators` give `displayDetail`, shown in the template with an `sr-only` full id.
9. Test gap: **Resolved.** Specs were added in the view-model, worktree-list, formatting and component specs. All pass.

## Original findings (review-visual.md)

1. Serious, repository identity: **Resolved.** There is a parent-folder detail on collision, a focusable name with `ptahTooltip`, and an `sr-only` id (`usage-dashboard.component.html:~188-201`).
2. Moderate, worktree paths mouse-only: **Resolved.** Per-row `detail` on collision, a focusable name with a tooltip, and an `sr-only` path (`usage-worktree-list.component.ts:67-80`).
3. Moderate, collapsed notes: **Resolved.** `countNote` appears in the toggle, for example "(top 50 listed, totals unavailable)" (`:180-195`).
4. Moderate, paging focus and announcement: **Resolved.** The range label has `aria-live="polite"` and `aria-atomic`. Focus moves to the opposite button when a button disables itself (`previousPage` and `nextPage`, `:213-228`). The buttons have `min-h-6 min-w-6`.
5. Moderate, small hit areas: **Resolved.** `min-h-6 py-1 -my-1` on the worktree toggle and `py-1 -my-1` on the Notes summary. The summary has no explicit `min-h`; text-xs line height plus 8 px of padding is about 24 px. Borderline, and it needs a render to confirm.
6. Moderate, hatch contrast: **Resolved at source level.** The hatch, rect stroke, legend swatch and readout use `base-content-muted` at full opacity. That token is the theme's measured text tier (`tailwind.config.js:15`). Measured contrast against the chart background was not checked.
7. Minor, band height: **Resolved.** `PARTIAL_MARKER_H` is 4.
8. Minor, label: **Resolved.** The label is "Notes".

## New issues from the fix commit

No new Blocking or Serious issues. Checks of the requested areas:

- `linkedSignal` reset: correct. Source is a string key, so equality ignores a refresh with the same rows. It resets when the set changes, which is intended.
- Focus after paging: `afterNextRender` with the injected `Injector` is valid outside a constructor. Focus goes to the opposite button, which is enabled whenever `pageCount > 1`. The `@if (pageCount() > 1)` guard keeps the buttons rendered. When the buttons are absent it falls back to the list, which has `tabindex=-1`.
- `nameDisambiguators`: grows the parent suffix until the lowercase suffixes are unique, then stops at the maximum depth. Items with unique names get `null`. Identical full paths would show the same detail, but the repository and worktree keys are already de-duplicated. A `.git` common dir is popped before the parents are taken, so `a/Repo/.git` and `b/Repo` are disambiguated correctly.
- `isRecordingSource`: a source with `coverageStart` and severity `info` still counts, which is right. Unavailable sources never count. If `recording` is empty, every day is `none`. There is no divide-by-zero.
- Moved gap notes: they are info only when the source severity is not actionable. An actionable source keeps its gap text in the visible list.
- `ptahTooltip` replacing `title`: `PtahTooltipDirective` is imported in both components. The focusable `tabindex=0` span plus the `sr-only` sibling gives screen readers the full path. The `sr-only` text is not part of the focusable element's own name, so a screen reader announces the path as the next text node. Acceptable.
- Empty-state: a young healthy ledger with an empty range now explains the capture start through `emptyPartialMessage`, with no warning badge. Correct, and it matches fix item 1.

## Minor, not blocking

- The token and cost spans in the worktree rows still use `title` for token and cost detail. That is mouse-only, and these were not in the original findings.
- The visual items 5 and 6 still need a rendered check in dark and light when a build is approved.
