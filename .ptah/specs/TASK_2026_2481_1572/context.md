# Context

Issue Hive-Academy/PtahCode#1572, found during the #1506 / #1568 work.

`resolveHarnessWorkspaceRoot` normalizes a caller's cwd once, at the harness
reconciler's entry point, so every target below it writes at the workspace
root. Its doc comment promises the nearest ancestor holding `.ptah/` or
`.git/`, but the implementation ran one full ascent per marker, `.ptah`
first, so any `.ptah` ancestor anywhere below home outranked a nearer `.git`.

Two consequences were reported:

1. `%TEMP%/.ptah` (created when the host spools MCP output there) turns every
   temp workspace below it into "the workspace is `%TEMP%`", even when the
   temp workspace is its own git checkout. The issue reports 11 failing cases
   in `mcp-intent-store.spec.ts` on machines that carry that marker.
2. A repository nested inside a `.ptah`-holding folder resolves to the outer
   folder.

The requested fix (option 1 of the issue) is nearest-wins: walk up by
distance and accept either marker at each level. Option 2 (write the MCP
spool outside a workspace-marker path) is defense in depth and is recorded
as a follow-up in `decisions.md`.

The home boundary stays: the ascent never reaches the home directory, so
`~/.ptah` (the user layer) is still never mistaken for a workspace.

## Original task text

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
