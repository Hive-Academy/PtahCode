# Decisions

## D1: Nearest-wins, not marker priority (issue option 1)

- **Decision:** the ascent walks up by distance and accepts `.ptah` or `.git`
  at each level, so the nearest ancestor holding either marker wins.
- **Options:** (1) nearest-wins; (2) keep `.ptah` priority and change the MCP
  spool path; (3) both.
- **Evidence:** the function's own doc comment promises the nearest ancestor;
  the issue asks for option 1; `WORKSPACE_ROOT_MARKERS` has no consumer that
  depends on its order (only `workspace-root.ts` itself and the barrel export).
  At one level both markers name the same directory, so priority between them
  never changes the result under nearest-wins.
- **Reversible:** yes - one function body in `workspace-root.ts`.

## D2: Regression specs replace the old priority test

- **Decision:** the spec that pinned "distant `.ptah` beats nearer `.git`" is
  replaced by the inverse regression, a nested-repo-under-`.ptah` case, and
  the symmetric nearer-`.ptah`-beats-distant-`.git` case.
- **Options:** keep the old test (impossible - it pins the bug) vs. replace.
- **Evidence:** the old test's name and comment explicitly encoded the
  priority-order behaviour the issue reports as a defect.
- **Reversible:** yes.

## D3: MCP spool location is NOT changed in this PR (issue option 2 deferred)

- **Decision:** keep `spoolLocation` writing to `<root>/.ptah/tmp/mcp-out`;
  record the alternative as a follow-up instead.
- **Options:** change the fallback to a marker-free path (e.g.
  `%TEMP%/ptah-mcp-out/`) here vs. defer.
- **Evidence:** the fallback path is pinned by specs in three projects
  (`tool-output-reducers` spool spec, `vscode-lm-tools` tool-result-budget,
  protocol-dispatcher, agent-tool.dispatcher and the contract sweep), and the
  relative locator text (`.ptah/tmp/mcp-out/<name> under the system temp
  directory`) is part of user-visible tool output. That is not a small,
  clearly-related change to this PR. D1 removes the resolution bug regardless
  of where the spool writes.
- **Follow-up:** when the spool falls back to `os.tmpdir()`, write under a
  marker-free directory (or a `.ptah`-free name) so the host does not create a
  workspace marker in the system temp directory.
- **Reversible:** yes - nothing changed.

## Observation: the 11 reported `mcp-intent-store.spec.ts` failures

The current spec creates `wsA`/`wsB` with their own `.ptah` markers (its header
says this shields it from a parent temp marker), so with a simulated
`%TEMP%/.ptah` it passes both before and after this fix. The reported 11
failures could not be reproduced on this machine; the real `%TEMP%` here has no
`.ptah` marker. The fix addresses the underlying resolver contract either way.
