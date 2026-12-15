# Batch C — Round 2 close-out fixes

## R1

The recorded worktree lookup now searches newest first, matching live-link selection and the automatic PR reconciliation scan when links share the confirmed branch.

```typescript
// Search newest first, matching live-link selection and the automatic scan.
const worktreePath = [...links].reverse().find((link) => link.branch === branch && link.worktreePath)?.worktreePath;
const linked = Boolean(worktreePath);
```

Added `records the newest worktree when two links share the chosen branch`. The test records `worktree-a` and then `worktree-b` for `task-branch`, leaves the caller branch unset, and enables removal. With the default merged PR, it verifies that `start` receives `worktree-b`, `linked: true`, `branch: 'task-branch'` and `sessionIds: ['old-session', 'session']`.

For the fail-before run, a Node preload replaced only `const worktreePath = [...links].reverse().find(` with `const worktreePath = links.find(` in the source text read by Jest. The production file stayed untouched. The new test was the only failure. Its `start` call recorded `worktree-a` where the assertion expected `worktree-b`. With the normal lookup, all 30 tests passed.

## R2

Renamed the test to `uses an older link's worktree when the caller branch matches it`. For an `in_review` task, the fixture records `old-session` with `old-worktree` on `old-branch`, followed by `session` with `worktree` on `task-branch`. The caller supplies `old-branch` and the removal setting returns `true`. The first PR lookup returns `open`, and the second returns merged PR 4 at `https://example.org/4`.

The test asserts the lookups run in order for `task-branch` and `old-branch`. It verifies that `start` receives `branch: 'old-branch'`, `worktreePath: 'old-worktree'`, `linked: true` and `autoRemoveMergedWorktreeAndBranch: true`.

The rewritten test also passed with the original `links.find` in place. The fixture has one link per branch, so both search orders select `old-worktree` after the caller branch wins.

## R3

Replaced the `TaskCloseOutServiceLike.start` field documentation with “`false` when the confirmed branch belongs to no recorded link with a worktree.”

## Verification

Each command ran under the verify lock. The same focused Jest command ran once with the preload and once without it. Only Jest was rerun for the added test. The Jest runs emitted a Node module-format warning for the TypeScript Jest config.

```bash
node scripts/verify.mjs --exec --task closeout-r2-without-r1 -- npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.spec.ts -t 'uses an older link'
node scripts/verify.mjs --exec --task closeout-r1r2-jest -- npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/task-cleanup-completed.tool.spec.ts
node scripts/verify.mjs --exec --task closeout-r1r2-tsc -- npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json
node scripts/verify.mjs --exec --task closeout-r1r2-eslint -- npx eslint libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.spec.ts
```

| Check | Result | Log |
| --- | --- | --- |
| R2 before R1 | Exit 0. One suite passed, with 1 test passed and 25 skipped. | `.ptah/tmp/closeout-r2-without-r1.log` |
| Focused Jest with the pre-R1 lookup | Exit 1. One suite failed and one passed. One test failed and 29 passed. | `.ptah/tmp/closeout-r1-without-r1.log` |
| Focused Jest with R1 | Exit 0. Two suites passed, with 30 tests passed. | `.ptah/tmp/closeout-r1r2-jest.log` |
| TypeScript, previous round | Exit 0 with no diagnostics. | `.ptah/tmp/closeout-r1r2-tsc.log` |
| ESLint, previous round | Exit 0 with no findings. | `.ptah/tmp/closeout-r1r2-eslint.log` |
