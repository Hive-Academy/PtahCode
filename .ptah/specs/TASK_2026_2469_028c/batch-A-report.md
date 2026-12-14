# Task close-out fallback

## Diff summary

- `task-close-out.namespace.ts` checks the live link branch first, then the caller’s trimmed branch if distinct. It uses the first merged PR with a number and URL, then checks the expected PR number against that result. A linked winning branch keeps its worktree path. Without a matching live link, the run uses `(no linked worktree)` and disables automatic removal. The `in_progress` guard still checks for a live link before querying PR status, and all recorded session IDs still reach the service.
- `task-close-out.namespace.spec.ts` adds coverage for fallback on a linked `in_progress` task, refusal after both distinct candidates return open PRs, and a single lookup for matching branch names after trimming. It strengthens the existing evidence-only status tests to check refusal even with an explicit PR number and to verify the worktree placeholder and empty session list on acceptance. The follow-up widens the setup helper to accept `in_review` and adds two dedicated tests for that status. One confirms that caller evidence for PR 1769 starts an unlinked run with cleanup disabled and no session IDs. The other confirms that a merged live link still supplies the branch and worktree. The M4 test is unchanged.

## Regression proof

I edited the spec first and ran the focused Jest command while the production source was still untouched.

```sh
node scripts/verify.mjs --exec --task task-close-out-jest-before -- npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/task-cleanup-completed.tool.spec.ts
```

The run failed with exit code 1, with 2 tests failed and 22 passed across 2 suites. The fallback test received the merged-PR refusal instead of acceptance. The two-candidate refusal test saw only the live branch lookup. The deduplication and evidence-only status checks passed on the baseline because they protect existing behavior. The output is in `.ptah/tmp/task-close-out-jest-before.log`.

## Verification after the fix

```sh
node scripts/verify.mjs --exec --task task-close-out-jest -- npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/task-cleanup-completed.tool.spec.ts
```

The initial fix passed 24 tests. The follow-up passed all 26 tests across 2 suites with no snapshots. Node emitted an ES module loading warning for the Jest config, and both suites ran. Log at `.ptah/tmp/task-close-out-jest.log`.

```sh
node scripts/verify.mjs --exec --task task-close-out-tsc -- npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json
```

Passed with exit code 0 and no compiler diagnostics. Log at `.ptah/tmp/task-close-out-tsc.log`.

```sh
node scripts/verify.mjs --exec --task task-close-out-eslint -- npx eslint libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.spec.ts
```

Passed with exit code 0. ESLint skipped `@nx/enforce-module-boundaries` because a cached project graph was unavailable. Log at `.ptah/tmp/task-close-out-eslint.log`.

## Scope notes

The original batch extended the existing status checks, including the parameterized unlinked acceptance test. Both dedicated `in_review` tests passed on the existing fix, so the follow-up needed no production change. I reran all three checks under the workspace’s verification lock, one at a time. The log capture redacts absolute home paths.
