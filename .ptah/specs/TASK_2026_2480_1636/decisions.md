# Decisions

## D1 - M1 needs no production change

At the base commit (`678d8d6f6b`), `skill-selection-rail.component.ts`
already uses `querySelectorAll('[data-selected-toggle]')` spread into the
candidate list and `.find()` with the usability predicate (connected, not
`:disabled`, not under `[hidden]`, has client rects, visible). The finding
was raised against an earlier revision of PR #1624. Only a regression spec
is added: with two synthetic toggles whose first match is disabled, focus
lands on the second, usable one. The spec fails if the fallback ever goes
back to a single `querySelector`.

## D2 - M2: persist what the UI can act on, from one funnel

`AnalyzeSkillsPage` had three persistence points (the save effect,
`releaseReview()` and `continueToGuidance()`), all writing
`state.selectedSelectionKeys()` - the raw selection including hidden
retained keys. Fixing only `continueToGuidance()` would be undone by
`releaseReview()` on navigation, so all three now go through
`persistedSelectionKeys()`:

- `[]` when `loadError()` is true (the review shows "0 selected"),
- the current selection while `loading()` (the rail still lists it),
- `state.pooledSelectionKeys()` otherwise, i.e. selected keys that exist
  in the current pool.

The saved selection is consumed by `SetupRunsListComponent` (the home list
shows `selection.skillIds.length`) and restored into the review on reopen,
so writing hidden keys is user-visible there. Clearing them on a load error
is the explicit request of issue #1636; it means a failed re-run does not
resurrect an invisible selection. Retry still recovers the review itself
(and the new pool replaces the selection on success).

## D3 - M3: one pool intersection, two consumers

`StackSkillStore` now exposes `pooledSelectionKeys`: selected keys present
in the pool (recommendations, search and retained results, item search and
retained results, judge candidates). `selectionKeyByCandidateId` keeps its
previous value - it is the pool map overlaid with `customSelectionKeys`, the
retained keys restored from a saved selection - so no other consumer
changes.

The intersection is used by:

- `StackSkillReviewComponent.onContinue()`: emits `skip` when the selection
  is non-empty but no key is in the pool (previously only when the pool was
  empty).
- `AnalyzeSkillsPage.preview()`: the preview RPC payload, its timeout and
  its response validation use the pooled keys instead of all selected ids,
  so a mixed selection never previews a hidden skill.

`pooledSelectionKeys` keeps stale keys in memory (`store.selectedIds()` is
unchanged): the retained selection still shows in the rail and the
existing GAP 58 recovery spec now seeds its candidate into the pool instead
of relying on an arbitrary id being previewed.

## D4 - No visual check

No template, style, aria attribute, id or user-visible text changed. The
parent task scoped verification to the focused specs plus
`lint,typecheck` and `--related` for the onboarding project, and forbade
build/serve/dev/e2e runs.
