# Context

## Origin

GitHub issue #1636: "setup-wizard: follow-up on PR #1624 moderate review
findings (M1-M3)" in Hive-Academy/PtahCode. The findings come from
`.ptah/specs/TASK_2026_2382_6da8/pr-review-fix-review.md`, the code-logic
review of PR #1624's fix commit `d9da7d01f6`.

## Owning project

The issue names `setup-wizard`, but every cited file lives in
`libs/frontend/onboarding` (Nx project `@ptah-extension/onboarding`):

- `src/lib/proposal/skill-selection-rail.component.ts` (M1)
- `src/lib/analyze/analyze-skills.page.ts` (M2)
- `src/lib/proposal/stack-skill-review.component.ts` (M3)

The nearest `project.json` to the changed files is the onboarding one, so
that project is the one verified and tested.

## Base state

- Worktree: `.claude-worktrees/setup-wizard-followups`
- Branch: `fix/setup-wizard-followups`, based on `main`
  (`678d8d6f6b`).

## Relevant code facts

- `StackSkillStore.selectionKeyByCandidateId()` merges the current skill
  pool (recommendations, search results, retained results, judge
  candidates) with `customSelectionKeysState` (keys restored from a saved
  selection). `selectedIds()` maps selected candidate ids through it and
  falls back to the raw id, so a restored key survives even when the pool
  no longer contains it.
- `StackSkillReviewComponent.availableSkills()` is the review's view of the
  pool; `selectedKeys()` is the selection the rail/footer act on.
- `AnalyzeSkillsPage.saveSelection()` is the single persistence funnel for
  the setup run's saved selection, called from the save effect,
  `releaseReview()` and `continueToGuidance()`.
- `SetupRunsListComponent` displays `record.selection.skillIds.length` on
  the home list, so a stale persisted selection is user-visible there.

## Verification commands

- Focused specs:
  `npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`
- Scoped gate:
  `npm run verify -- -t lint,typecheck -p "@ptah-extension/onboarding"`
  and `npm run verify -- --related -p "@ptah-extension/onboarding"`
