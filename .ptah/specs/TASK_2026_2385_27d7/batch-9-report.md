# Batch 9 implementation report

## Files changed

- `libs/backend/skill-synthesis/src/lib/attribution/repository-root-matcher.ts` implements synchronous repository containment and nested repository detection.
- `libs/backend/skill-synthesis/src/lib/attribution/repository-root-matcher.spec.ts` exercises containment, realpath, fallback, specificity, and Windows path variants.
- `libs/backend/skill-synthesis/src/lib/skill-invocation-event.store.ts` accepts optional repository roots and applies the matcher to reconciliation candidates.
- `libs/backend/skill-synthesis/src/lib/skill-invocation-event.store.spec.ts` verifies attribution against filesystem fixtures and SQLite rows.

## Acceptance mapping

1. The matcher and SQLite tests include an explicitly supplied same-repository external worktree.
2. Matcher tests reject a nested foreign repository root and its descendants. SQLite fixtures cover both a nested `.git` directory and a nested worktree `.git` file.
3. Matcher tests cover trailing separators, Windows case and mixed separators, and drive and UNC filesystem roots.
4. SQLite reconciliation flips only events whose roots match. The test asserts the unrelated event keeps its original success value and null reconciliation timestamp.
5. The existing single-root reconciliation test passes without supplying `repositoryRoots`, covering the same workspace, trailing separator, unrelated workspace, null root, null task, and another task ID. The idempotency and overlapping-update tests also pass.
6. The integration test records events before their nested directories gain foreign `.git` markers, then verifies both events are excluded at reconciliation time. Explicitly listed roots are trusted as described below.

## Checks run

- Focused Jest invocation with the skill-synthesis config, `--runInBand --coverage=false --runTestsByPath`, and the two changed specs passed on Windows. Both suites and all 14 tests ran and passed.
- `npx.cmd tsc --noEmit --project libs/backend/skill-synthesis/tsconfig.lib.json` passed.
- `npx.cmd eslint` on the four changed TypeScript files passed.
- Ptah diagnostics reported zero errors and warnings for the four source and spec files.
- PowerShell blocked `npx.ps1` under its execution policy. The focused checks used `npx.cmd`.

## Decisions

- Use host path resolution and fold case on Windows. The existing workspace root key helper folds only the drive letter and strips terminal separators, while the Batch 9 contract specifies full Windows case insensitivity and support for filesystem roots. This private implementation choice is reversible.
- Return the supplied known root and order the internal comparison keys by canonical specificity. Returning a canonical path was also possible, but the interface asks for the known root that owns the candidate. Callers can use that supplied identity directly.
- Cache each stored workspace string's match result for one reconciliation call. This avoids repeating synchronous filesystem probes when multiple rows share a workspace. The cache is local to the call and can be removed independently.

## Deviations and open questions

The matcher treats the supplied repository roots as authoritative, as required by the rule allowing a root's own `.git` marker. A stale entry that explicitly lists a path now occupied by an unrelated repository cannot be distinguished by this path-only contract. The producer of `repositoryRoots` owns the validity of those entries. Nested path reuse is covered by the store regression test.
