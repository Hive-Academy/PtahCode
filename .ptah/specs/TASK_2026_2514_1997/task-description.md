# Task: BUGFIX: ptah_search_files hides .ptah/specs even when asked

## Goal

Fix `ptah_search_files` to include `.ptah/specs` files when a caller explicitly requests them by pattern or path, while keeping the default exclusion for general workspace listings.

## Evidence

- **Source**: PR #1910 — commit cc10ae6bd3 added `**/.ptah/specs/**` to `DEFAULT_WORKSPACE_EXCLUDES` in `libs/backend/workspace-intelligence/src/file-indexing/workspace-default-excludes.ts:17`
- **Impact**: The exclusion is applied unconditionally; callers who request `.ptah/specs` paths explicitly receive nothing
- **Bench regression**: mcp-bench `ptah_search_files` `recall_all` dropped -0.194 vs 2026-10-07 baseline
- **Source task**: TASK_2026_2511_662c (parent analysis)

## Acceptance Criteria

1. Default `ptah_search_files` calls (no explicit pattern) continue to exclude `.ptah/specs`
2. Explicit pattern or path argument targeting `.ptah/specs` returns matching files
3. Add a regression test to verify the behavior
4. Bench row `recall_all` recovers to baseline or better

## Out of Scope

- Changes to `DEFAULT_WORKSPACE_EXCLUDES` for other consumers (diagnostics, indexing, etc.)
- Removal of `**/.ptah/specs/**` from the constant itself
