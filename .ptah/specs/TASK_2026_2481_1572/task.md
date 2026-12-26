# Task: Harness workspace root prefers a distant .ptah over a nearer .git

**Status:** in_review
**Type:** BUGFIX
**Branch:** fix/harness-workspace-root
**Issue:** Hive-Academy/PtahCode#1572

## Symptom

`resolveHarnessWorkspaceRoot` (`libs/backend/harness-sync/src/lib/workspace/workspace-root.ts`)
loops over the marker list in its outer loop: it searches the whole ancestor
chain for `.ptah` before it tries `.git` at all. A distant `.ptah` ancestor
therefore beats a nearer `.git`, contradicting the documented contract
("nearest ancestor that holds either marker").

## Where it bites

- The host spools large MCP tool results to `%TEMP%/.ptah/tmp/mcp-out/`, which
  creates a `.ptah` marker in `%TEMP%`. Every temp workspace below it then
  resolves to `%TEMP%`, even when it has its own `.git`.
- A repository nested inside a folder that holds a `.ptah` directory resolves
  to the parent folder.

## Fix

Walk up by distance; accept either marker at each level. The home-directory
boundary and the "no marker -> return the caller's path" behaviour are
unchanged.

## Scope

- In: the resolver, its regression specs, the task documents.
- Out: changing the MCP spool location (recorded as a follow-up in
  `decisions.md`).
