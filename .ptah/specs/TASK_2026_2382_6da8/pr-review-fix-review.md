# PR #1624 review fixes: code-logic review

## Verdict

APPROVED. 0 blocking, 0 serious, 3 moderate. The moderate items are follow-up candidates, not merge blockers.

## Review family

- Codex CLI lane work (build table, rail focus, host guards): cross-family review. The reviewer is Claude.
- `stack-skill-review.component.ts` `!this.loading()` guards in `selectedSkills`, `totalSkills` and `onContinue` (lines 549-596): written by the Claude orchestrator. Same-family review (weaker evidence).
- Not run: tests, builds. The review is by reading. Diagnostics were reported passing by the coordinator.

## Per-fix correctness

### 1. Build table "No registry skill fits" (OK)

- `skill-build-table.component.html:123-134` and `skill-build-table.component.ts:141-145`.
- The message appears only when no Install outcome is linked and every covered item is `matched` or `no-match`.
- A failed search shows only the failure paragraph.
- A mix of `unsearched` and `no-match` items shows neither line. That is acceptable: "not searched" is not a "no fit" claim.
- `items.length > 0` prevents a vacuous `every()` true.

### 2. Rail focus fallback (OK, with M1)

- `skill-selection-rail.component.ts:146-168`.
- Candidates are filtered by connected, not `:disabled`, not inside `[hidden]`, has client rects, and computed display/visibility.
- This covers the responsive wide rail, where the toggle is hidden by CSS.
- The spec mocks `getClientRects`, because jsdom has no layout. The comment states this, and the mocks are scoped.

### 3. Continue after load error or empty pool (OK)

- Hosts:
  - `analyze-skills.page.ts:1195` and `team-builder-start.page.ts:666`: `loadError()` now routes to guidance or chat. Nothing is previewed or installed.
  - Retained selection is untouched. `selectedIds` is not cleared, so after a successful re-run, `loadError` is false and `selectedKeys()` shows the retained selection again.
- Component:
  - `loadError` gives `selectedSkills() === []` and `totalSkills() === 0`, as the old template ternary did, now in one place.
  - Empty pool with `!loading()` also gives `[]` and `0`.
  - Empty pool with retained keys makes `onContinue()` emit `skip`.
  - `skip` is wired in both hosts: `analyze-skills.page.ts:408` goes to `continueToGuidance()`, and `team-builder-start.page.html:332` goes to `launchChat()`. This is the same path as "Continue without skills".
  - During `loading()` the guards do not apply, so the existing retained-selection behavior holds.
  - A non-empty pool, judged or unjudged, still previews. The judged/unjudged split is in `selectedKeys()` at lines 317-322.
- Public API: no `input()` or `output()` changes in `StackSkillReviewComponent`. `onContinue` is protected and `availableSkills` is private.
- Removing `loadErrorState.set(false)` from the `continueToGuidance` catch (`analyze-skills.page.ts` near 1384) is correct. Continue is now valid in the load-error state, so a failed navigation must not flip the page out of the error state. The error text is still set.

## Findings

### Moderate

- M1 `skill-selection-rail.component.ts:146-153`: only the first `[data-selected-toggle]` is considered, via `querySelector`. If it is hidden or disabled but a later toggle is usable, focus goes to the primary instead. Use `querySelectorAll` and `.find()` on the same usability predicate. This is unlikely, because there is one toggle.
- M2 `analyze-skills.page.ts:1195-1198` calls `continueToGuidance()`, which at roughly 1371 calls `saveSelection(parent.id, selectedSelectionKeys())`. After a load error or in an empty pool, the hidden retained keys are persisted to the setup run, while the UI says "0 selected". The old empty-selection path did not write them. Nothing is installed, but check what guidance reads from that stored selection. If it is consumed, pass an empty selection when `loadError()` or the pool is empty.
- M3 `stack-skill-review.component.ts:584-595`: `onContinue` emits `skip` only when the pool is empty. If the pool is non-empty and the retained keys are all absent from it (stale keys), `continueRequested` still previews hidden skills that the rail does not list. This is outside the three findings and is the pre-existing "retained selection" behavior. Consider intersecting with the pool in a follow-up.

### Spec quality

- The new specs cover failed, completed and unsearched build states. They cover rail fallback to the primary, retained IDs with no candidates emitting `skip` once while keeping `selectedIds`, and Analyze and Team Builder load-error paths.
- Not covered: a loading to loaded to re-run sequence that asserts the retained selection reappears. This is inferred from the code and is not asserted. It is a minor gap.
