# Task Context - TASK_2026_2486_1707

## User Request

"Fix GitHub issue #1707 of the open-source PtahCode repository (upstream Hive-Academy/PtahCode).
Work end-to-end and deliver a pull request."

Issue #1707: `.ptah` task artifacts in PR diffs push runs to partial coverage (80 of 93).
Evidence: of 93 review attempts whose diff contains `.ptah/` paths, 80 were Partial; of 20
without, only 3. 1,321 of 6,243 changed paths (21%) in reviewed diffs are under `.ptah/`.
`libs/backend/review-core/src/lib/context/` has no path exclusion for these files.

## Task Type

BUGFIX

## Complexity

Moderate: one backend library pair (`review-core`, `review-contracts`) plus focused specs;
no migration, no UI.

## Strategy

Direct implementation in the prepared worktree, then scoped verification, commit, push and PR.

## Constraints

- Work only in `F:\My Apps\PtahCode\.claude-worktrees\review-ptah-artifacts` on
  `fix/review-ptah-artifacts`.
- Do not change `CLAUDE.md`; the workflow policy question goes to `decisions.md`.
- Post-ship measurement needs production data and is recorded, not done.

## Acceptance Criteria

- Review input for a PR with spec files contains none of the excluded paths; the exclusion is
  visible in the run's coverage notes.
- Docs-only/spec-only PRs do not start lens stages.
- The exclusion list is a setting, with a test for glob matching.
