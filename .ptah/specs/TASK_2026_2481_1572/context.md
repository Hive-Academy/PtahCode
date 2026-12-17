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
