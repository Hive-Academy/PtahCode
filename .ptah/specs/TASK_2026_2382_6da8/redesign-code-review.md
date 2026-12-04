# Redesign code review (logic): compact skills tables

## Verdict

**APPROVED** (no Blocking or Serious findings; 3 Moderate and 6 Minor follow-ups below).

I read these in full: `stack-skill-review.component.{ts,html}`, `stack-skill-table.component.{ts,html}`, `stack-skill-row-detail.component.{ts,html}`, `skill-build-table.component.{ts,html}`, `skill-selection-rail.component.{ts,html}`, `skill-review-summary.component.ts` and `skill-verdict-filter.component.ts`. I read the diff of `stack-coverage.ts`. I read `stack-skill-table.adapters.ts` except a short omitted stretch, and the first half of `skill-candidate-table.component.html`. I compared the test names of the deleted and new specs.

I ran no tests, builds or `nx`. Template type-checking (`typecheck-templates`) and rendered behavior are unverified by me. I checked these by reading only:
- the `#draftView` template-ref scoping;
- `ptahColumn` / `ptahMessageCell` usage;
- nested-scroll layout.

## Review family

- Reviewer: claude
- Implementer: codex (plus two one-line type widenings by the Claude orchestrator)

## Findings

### Moderate

**1. `computeHiddenPoolCandidateCount` semantics changed for every filter, not only Build.** `stack-coverage.ts:642-668`
- The old function counted these as visible:
  - `installOutcomes` under All and Install;
  - `not-judged` rows' candidates under All and Not-judged;
  - `manualCandidates` always.
- The new function counts every `row.candidates` and `row.manualCandidates` of every visible row, for all filters. The batch brief asked only for "Build includes registry candidates on visible Build rows".
- The only caller is `stack-skill.store.ts:464`. Expected values in `stack-coverage.spec.ts` were rewritten:
  - Install filter: 2 became 1.
  - Build filter: 4 became 1.
  - "rejected by the selected item": 1 became 0.
  - The pinned-draft case: 1 became 0.
- Two fixtures were also weakened. `registry: 'matched'` with `candidateIds` and a rejection became `registry: 'no-match'`, `candidateIds: []`, `candidateAssessments: []`. These are the "item B's Install card hidden" scenarios in `stack-coverage.spec.ts` (around lines 829 and 894). The original regression situation (a candidate hidden by a filter while another item installs it) is no longer exercised.
- Whether the new numbers are right depends on the detail rows listing every candidate. The adapter does list them, but only inside collapsed rows. The helper's doc and the `stack-coverage.ts` comments were not updated.
- Fix: restore at least one fixture per old scenario with the new expected value, and document the new rule on the function.

**2. The AI-unavailable explanation was weakened.** `skill-review-summary.component.ts:~111`
- The deleted banner said "AI review is unavailable - showing registry order (N not judged)" for `method: 'none'`. The summary now says "Sorted by registry installs. The AI did not judge these skills." and drops the not-judged count.
- `analyze-skills.page.spec.ts` (~line 2260) was changed from asserting "AI review is unavailable" to the new text, so the old wording is not defended.
- The stage table still carries the failure detail, but only behind Details. Deleted banner cases are not mirrored for `method: 'none'` with `notJudged > 0`.
- The same text appears when `judge` is null (Analyze fallback with a store but no judge), where the AI has not necessarily failed.
- Fix: keep "AI review is unavailable" for `method === 'none'` and include the not-judged count. Use neutral text for `judge == null`.

**3. The stack table is a nested scroll container that also hosts the draft editor.** `stack-skill-table.component.ts:~121`
- The `.ptah-table-scrollport` rule sets `max-block-size: min(60vh, 40rem); overflow: auto`.
- The skill draft preview and editor render inside a detail row (`stack-skill-table.component.html`, `ng-template #stackDraft` -> detail cell). A tall editor with the creation form will scroll inside a capped inner box, inside the page scroll, with the sticky rail above it.
- `focusOpenDraft` calls `.focus()`, which scrolls the nearest scrollable ancestor.
- Not verifiable by reading. Needs one Electron visual check with a dirty draft open.

### Minor

4. **Stale host test id.** `skill-review-summary.component.ts:63` still sets `data-testid="stack-coverage-strip"`. This is not a reference to the deleted component, only a stale test id. A grep over `apps/` and `libs/` finds no other user. Rename it or confirm no e2e outside those folders uses it.

5. **Install outcomes not in `candidateIds` are dropped.** `stack-skill-table.adapters.ts:~224`
- The adapter builds a row's candidates only from `row.candidates` (item `candidateIds`) and `manualCandidates`. The old `installCards` looked up `store.candidateById()` from the pool.
- An install outcome whose candidate is not in that item's `candidateIds` would show `primary: null`. It would also count as displayed in `displayedCandidateIdsInVerdictOrItemRows`, so it would be missing from Other candidates too.
- I did not confirm that the backend guarantees the subset (`skill-judge.service.ts:240` suggests it does). A cheap fix is a fallback via `store.candidateById()`.

6. **Unjudged item id duplicates.** `stack-skill-review.component.ts` (`itemId` is `kind + ':' + name` in `filterItems` and `toUnjudgedRowViews`).
- Two detected items with the same kind and name share a `track` key, a detail id and a select value. This was already true for the filter select. It now also affects table rows and expanders.

7. **Misleading counts without a judge.** `stack-skill-review.component.html` (`ptah-skill-review-summary`).
- With a store but no judge, "To build 0 / No skill needed 0 / Skills found N" is shown as if the AI judged them. It is only an Analyze fallback or loading state. Consider hiding those stats when `judge` is null.

8. **Heading level skip.** `stack-skill-row-detail.component.html` uses `<h4 #resultsHeading>` inside a table. The nearest ancestor heading is an `h2`, so `h3` is skipped.

9. **Test coverage not moved.** No new test asserts that two `ptah-skill-candidate-table` instances rendering the same skill get distinct description and checkbox ids (the deleted pick-card "unique description id per rendering" case). Also not moved: the "Installed - selecting reinstalls" hint on the candidate table.

## Parity spot-check

Traced template to handler to store/RPC by reading. "OK" means no defect found, not that it was executed.

| # | Capability | Result |
| --- | --- | --- |
| 1 | Selection toggle shared across appearances (stack primary checkbox, detail candidate table, search results, Other candidates, Recommended) | OK. Every table emits `selectionKey`, bound to `selectedKeys()` (`store.selectedSelectionKeys` when judged, `selectedIds` otherwise). Pool candidates take the key from `selectionKeyByCandidateId`. Candidates outside the pool fall back to `skillSelectionKey`. All paths end at `selectionToggled.emit`. |
| 2 | Search for X, judged, item-scoped | OK. `row-detail.search()` emits `itemSearchRequested`, then `searchStackItem` -> `transitionDraft(requestCloseDraftForItemSearch)` -> `itemQueries`/`submittedItem` set -> `itemSearchRequested`. Results come from `scopedSearch()`, which reads `manualCandidates`. |
| 3 | Search for X, unjudged (general) | OK. With no judged store, `searchItem(query)` runs the general search, and focus moves to the Search results heading. The detail never shows a scoped section in unjudged mode. |
| 4 | "Write a skill by hand" per item, plus the created-path guard | OK. `manualDraftRequested` -> `openManualDraft`. It is blocked by `draftDisabledReason`, a duplicate key, or `createdPathFor`. It is aria-disabled when created. The created path is shown through `#stackDraft`. |
| 5 | Blank "Write a skill by hand" | OK. `openBlankDraft` is guarded against re-open and busy. `lastBlankCreatedPath` is shown. |
| 6 | Draft discard guard (dirty or busy) and focus restore after async confirm | OK. `transitionDraft` -> `confirm-dirty` -> `showModal`. `discardAction` re-checks that store and revision still match. `settleDiscard` runs `complete` after confirm. Opener restore goes through `rememberDraftOpener` and the `afterRenderEffect`, with fallbacks (`closingFromExpander` -> item select -> proposal expander -> title). A refused close restores the controlled expander. |
| 7 | Draft text survives rerender | OK by reading. `@for (view of [draft]; track view.revision)` is unchanged from the old template, so the preview keeps its identity. The outlet context is updated in place. The table rows track by `itemId`. Not executed. |
| 8 | Build proposals: created path, disabled reason, retry | OK. `requestPreview` is guarded by `runId`, `disabledReason` and `createdPaths`. The hint is wired with `aria-describedby`. The created path is shown. `retryDraft` and `previewParams` are as before. Preview params carry all linked Build reasons. |
| 9 | Open the project skill link from a stack row | OK. `openBuildDetails` resets filters if the proposal is hidden, opens the row, and focuses the expander via `afterNextRender`. |
| 10 | Consent and preview flow | OK. No consent files changed. `draftPreviewRequested`, `draftCreateRequested` and the inputs/outputs of `StackSkillReviewComponent` are unchanged. A method-level diff shows only internals added or removed. |
| 11 | Verdict filter, hidden count, Show all | See finding 1. `resetFilters` clears both the store and the unjudged item filter, prunes open rows and focuses the item select. `pruneOpenRows` keeps pinned rows (the store retains them). |
| 12 | Rail counts: no "of N" in empty and load-error states | OK. `totalSkills` returns 0 on load error. It is the pool size when judged and empty. The template shows "of N" only when `total() > 0`. `stackCount` is 0 for load-error and message-only states. |
| 13 | Rail Remove with focus management | OK. `removeSelected` is blocked when `blocked()`. It focuses the neighbour row, falls back to the toggle or the primary button, and no-ops if the parent refused. The injector is passed to `afterNextRender`. |
| 14 | Team Builder summary-free mode and unchanged inputs/outputs | OK. Team Builder passes no `store`, `detectedItems`, `summarySource` or `stackLoading`, so `showStackTable()` is false. There is no summary, no stack table and no Other candidates. The Recommended table, search, owner decision and the `rail` layout remain. |
| 15 | Unjudged fallback recommendations follow the item filter | OK. `filteredRecommendations` filters by `activeItem`. The empty-filter message and Show all work. Focus returns to the item select. The per-row candidates come from `byName` (`covers`). |
| 16 | Load-error panel and Try again / Back | OK. `stackMessage` returns error. Actions go through `#stackActions`. The old state panel appears only when no table is shown. |
| 17 | Search failures and "Search failed" per row | OK. The shared alert is kept. The row detail shows `originalSearchFailed` / `searchFailed`. |
| 18 | Method and stage summary | See finding 2. Stage facts are kept (decision/normal, pair state, category, #1549 detail). |
| 19 | Installed badge and "reinstall" hint | OK in the primary skill cell and the candidate table. Test coverage is thin (finding 9). |
| 20 | External link safety | OK. `safeSkillUrl` allows HTTPS only. |

## Notes

- **Ids and colspan:**
  - Stack, build and candidate tables use per-instance counters, and ids use `encodeURIComponent`.
  - Detail colspans use `table.visibleColumnCount()`, including message and skeleton rows.
  - Duplicate unjudged item ids are the only collision (finding 6).
- **Memory and listeners:**
  - Rail and review components use `afterNextRender` with an injector, so they are bounded.
  - `observeRail` disconnects its `ResizeObserver` and restores `scroll-padding` on destroy.
  - I found no other long-lived listeners.
- **Stale references:** `draftOpener` is cleared on every no-draft pass. A disconnected opener falls back to focusing the title.
- **`stack-coverage.ts`:** the diff changes only `computeHiddenPoolCandidateCount`. The `Pick<>` type was narrowed (callers pass `JudgeItemRowView[]`, so they still compile). The output change is finding 1. No other export changed.
- **`skill-verdict-filter`:** counts and text changed (`All 12` instead of `All (12 items)`). The old wording is not referenced elsewhere. The hidden-count line now reads "N more candidates are hidden by the filter. Show all", matching the spec.
- **`skill-selection-rail`:** `removeSelected` is new. The selected list is a table, and source and installs are duplicated per width. CSS toggles `display: none`, which is reasonable.
- **UI lib change:** `ptah-table-scrollport` is only a class. I found no other effect.
- **Deleted specs:** the dropped Analyze, dirty-search and `itemId` cases moved into `stack-skill-review.component.spec.ts`. Method-banner cases are covered by the 3 summary tests, including the #1549 failure detail and the attempted/configured pair. Chip-strip tests (GAP 28/29, the ResizeObserver chip measurement) have no equivalent because the strip is gone. That is acceptable, but the "equal names of different kinds" check should hold in the stack-table spec if it applies.
