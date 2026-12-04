# Review worktree implementation

## Files changed

- `libs/backend/review-core/src/lib/context/review-worktree.service.ts`
- `libs/backend/review-core/src/lib/context/review-worktree.service.spec.ts`
- `.ptah/specs/TASK_2026_2398_efcf/lane-implement.md`
- `.ptah/tmp/lane-implement.log` holds verification output.

## Summary

`create()` fetches the targeted PR ref with a 180-second timeout, then probes the commit once with a 10-second timeout. Both calls pass the abort signal and run before the worktree lease. A fetch timeout reports `git-timeout`. Other fetch results proceed to the probe. A timed-out, unavailable, or non-zero probe reports `head-missing`.

The spec covers call order, lease timing, exact arguments, signal forwarding, fetch timeout, failed and timed-out probes, and offline success with a local commit. The scoped search for `cat-file` and `+refs/pull` found no other review-core specs to update.

## Extra files read

- `.ptah/specs/TASK_2026_2398_efcf/context.md` supplied the verified root cause and design.
- `.claude/skills/agent-lanes/SKILL.md` supplied the lane handoff conventions.
- `libs/backend/review-core/src/lib/review-failure.ts` was returned by the search for the classifier used in the spec.
- `.ptah/tmp/lane-implement.log` supplied the verification results.

## Decisions

- Reused the fetch-before-lease test to record the Git call order and check that exactly one probe runs.
- Replaced the previous local-head test with offline fetch coverage to exercise the local commit fallback under the new ordering.
- Initial status showed the existing untracked task context directory. The only edits there are to this deliverable.

## Verification

| Command | Result | Counts |
| --- | --- | --- |
| `npx jest --config libs/backend/review-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/review-core/src/lib/context/review-worktree.service.spec.ts` | PASS | 1 suite, 21 tests, 0 snapshots |
| `npx tsc --noEmit --project libs/backend/review-core/tsconfig.lib.json` | PASS | 0 diagnostics |
| `npx tsc --noEmit --project libs/backend/review-core/tsconfig.spec.json` | PASS | 0 diagnostics |
| `npx eslint libs/backend/review-core/src/lib/context/review-worktree.service.ts libs/backend/review-core/src/lib/context/review-worktree.service.spec.ts` | PASS | 2 files, 0 errors, 2 tool warnings |

ESLint skipped `@nx/enforce-module-boundaries` because the Nx project graph cache was unavailable. Each command exited 0. The verification script tailed the log after all four commands finished.
