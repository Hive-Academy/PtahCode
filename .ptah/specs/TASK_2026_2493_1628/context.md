# TASK_2026_2493_1628 - Choose skills sticky header focus clearance

GitHub issue: Hive-Academy/PtahCode#1628
Worktree: `.claude-worktrees/choose-skills-focus-clearance`
Branch: `fix/choose-skills-focus-clearance`

## User request

In the "Choose skills" compact table, the main table's header sticks at
block-start when the wrapper uses page scrolling
(`stack-skill-table.component.ts:106-116`). The review pane only pads the page
scroller's block-end for the selection rail
(`stack-skill-review.component.ts:615-637`), so in wide mode a reverse-Tab or
Escape focus restore can land on a control hidden under the sticky header.
Flagged by a Codex cross-family review (Minor #1), deferred from the earlier PR
per `design-spec.md:195` ("focus clearance is required at both edges").

Constraint from the issue: do not edit `stack-skill-review.component.ts`; the
fix belongs in `stack-skill-table.component.ts`.

## Root cause

- Decision 18 of the earlier task removed the table's capped inner scrollport:
  the page now scrolls and the `thead` is `position: sticky` against the page
  scroller (`ptah-onboarding-shell`, whose host is
  `overflow-y-auto overflow-x-hidden`).
- The design's `scroll-padding-block-start: 2.25rem` lived on the old inner
  scrollport and went away with it. Nothing reserves block-start space on the
  page scroller, so a focus target can sit under the pinned header while the
  browser still considers it "in the viewport".
- The selection rail already reserves block-end space on the same scroller
  (`observeRail`), so only the block-start edge was missing.

## Verified browser mechanics

A standalone Electron probe (`.ptah/tmp/scroll-padding-probe/`, not committed)
confirmed with real Chromium:

- Reverse Tab onto a control under a 40 px sticky header: without clearance
  the control stays at top 11 px (hidden, no scroll); with
  `scroll-padding-block-start: 44px` on the scrollport it scrolls to top 160 px
  (visible).
- `target.focus()` (the Escape restore path) on a control under the header
  scrolls when `scroll-padding-block-start` is set, and does not scroll
  without it. `focus()` only skips scrolling when the element is already the
  active element.
- `scroll-margin-block-start` on the target also works, but only for the
  target; padding on the scrollport covers every focus target.

## Implementation

`StackSkillTableComponent` (`stack-skill-table.component.ts`):

- After the first render, walk to the nearest scrollport ancestor (same
  `overflow-y: auto|scroll` walk as the review's `observeRail`).
- Measure the sticky `thead` with a `ResizeObserver` and set the scroller's
  `scroll-padding-block-start` to the header height plus 4 px (the 2 px focus
  ring offset + 2 px width).
- Restore the previous inline value on destroy (and disconnect the observer),
  so leaving the page cannot leak the padding to another surface.

No template change, so no `typecheck-templates` run is required.

## Verification

- Focused spec:
  `npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/onboarding/src/lib/proposal/stack-skill-table.component.spec.ts`
  - 7 passed, including the new "reserves the sticky header height on the page
    scroller and restores it" (fake `ResizeObserver` drives a 36 px header and
    expects `40px`, then destroy restores the empty value).
- `npm run verify -- -t lint,typecheck -p "@ptah-extension/onboarding"`: 2 tasks
  succeeded, exit 0.
- `npm run verify -- --related -p "@ptah-extension/onboarding"`: 1 task
  succeeded, exit 0.
- Electron visual check: see `decisions.md` for the outcome of the
  Choose-skills run in both themes.
