# Batch B — task close-out logic review fixes

## S1

Only the host-recorded branch can establish merge evidence for an `in_progress` task. The existing refusal for an active task without a live link still applies. The new test `refuses caller evidence for a linked in_progress task whose live branch PR is open` checks the exact refusal, no call to `start`, and exactly one PR lookup for the recorded branch.

## M1

Manual close-out now selects the newest live link using the same reverse search as the automatic PR reconciliation scan. The new test `tries the newest live link when multiple links have worktrees` checks that the newer `task-branch` supplies the sole PR lookup and the worktree used to start the run.

## M2

The existing test `prefers the live link branch over an explicit branch argument when both are present (M4)` now enables `allowRemoval` and asserts `linked: true`, `worktreePath: 'worktree'`, and `autoRemoveMergedWorktreeAndBranch: true`.

## M3

The renamed test `uses caller evidence for a linked in_review task when the live branch PR is open` covers an open live-branch PR and a merged caller-branch PR whose number matches the request. It checks acceptance and a run using the caller branch with `worktreePath: '(no linked worktree)'`, `linked: false`, `autoRemoveMergedWorktreeAndBranch: false`, and `sessionIds: ['session']`.

## m1

The new test `honors removal when the caller branch matches the second recorded link` checks that the run uses the second link's worktree, remains linked, and honors the opt-in removal setting. With newest-first selection, the second recorded link is also the live link.

## m2

The existing behavior is intentional. A rejection from the first `getPrStatus` call returns `retryable-failure` immediately, before any fallback lookup.

## m3

The namespace and MCP schema comments now describe live-link precedence and when caller evidence can be used, including the `in_progress` exception. The MCP contract sweep covers the tool definition.

## m4

The duplicate check now compares trimmed branch names. The updated test `checks the live branch only once when both branches match after trimming` adds whitespace to the recorded branch and confirms a single lookup.

## Verification

Each command ran under the verification lock, with output in `.ptah/tmp/`.

```sh
node scripts/verify.mjs --exec --task closeout-fix-jest -- npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/task-cleanup-completed.tool.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-contract.sweep.spec.ts > .ptah/tmp/closeout-fix-jest.log 2>&1
```

Passed, 3 suites and 107 tests, with 0 snapshots. Node printed an ES module loading warning for the Jest configuration before the suites ran.

```sh
node scripts/verify.mjs --exec --task closeout-fix-tsc -- npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json > .ptah/tmp/closeout-fix-tsc.log 2>&1
```

Passed, exit 0. No tests run.

```sh
node scripts/verify.mjs --exec --task closeout-fix-eslint -- npx eslint libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/task-close-out.tools.ts > .ptah/tmp/closeout-fix-eslint.log 2>&1
```

Passed, exit 0 across the three changed files. No tests run.
