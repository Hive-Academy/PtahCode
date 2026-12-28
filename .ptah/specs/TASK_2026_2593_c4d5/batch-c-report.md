# Batch C · Directory-tree fixture

The `wide(3)` helper now constructs one child structure per recursion level. Each of the 40 named directory entries at that level references that structure. Depth, names (including the 120-character suffix), 500 files per directory, and both budget-test assertions are unchanged. The edit is confined to the helper and includes a comment explaining the sharing.

`treeChildren` reads the fixture and creates fresh `TreeNode` wrappers on every call. `renderDirectoryTree` keys its `shownChildren` map by those wrappers. Neither function mutates fixture nodes or uses fixture object identity to identify a path.

## Full-spec measurements

Both runs used the same command from the worktree root. GNU time measured the Jest command after lock acquisition, excluding queue time.

| Fixture  | Tests passed | Jest time | Elapsed |     Peak RSS |
| -------- | -----------: | --------: | ------: | -----------: |
| Original |      176/176 |   7.180 s |  8.08 s | 3,020,436 KB |
| Shared   |      176/176 |   0.553 s |  1.18 s |   408,780 KB |

```sh
node scripts/verify.mjs --exec --task batch-c -- /usr/bin/time -f '%e s %M KB' npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-response-formatter.spec.ts
```

## Rendered-section equivalence

For a separate run, the spec temporarily included the original helper as `originalWide` alongside the shared helper. The following exact string comparison passed with the full-size fixtures (1 test passed, 175 skipped by the name filter).

```ts
const section = treeSection(analysisWithTree(wide(3)));
expect(section).toBe(treeSection(analysisWithTree(originalWide(3))));
```

```sh
node scripts/verify.mjs --exec --task batch-c -- /usr/bin/time -f '%e s %M KB' npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-response-formatter.spec.ts -t 'keeps a wide, deep tree within the character budget'
```

The temporary helper and comparison were removed before the final full-spec measurement.

## Static checks and open points

```sh
npx eslint libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-response-formatter.spec.ts
npx prettier --check libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-response-formatter.spec.ts
```

ESLint exited 0. Ptah TypeScript diagnostics scoped to the spec reported zero errors and zero warnings. Prettier exited 1. The pre-commit formatting step would reformat the spec, including existing formatting outside this helper. Whole-file formatting was left unapplied to preserve the requested minimal diff.

Each Jest run emitted a Node module-loading warning for `libs/backend/vscode-lm-tools/jest.config.ts` and exited 0.
