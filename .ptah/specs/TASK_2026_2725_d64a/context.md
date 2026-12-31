# Context

## Goal

MCP tools that take a file path or a glob read only inside the workspace folders that the host
recorded for the caller. A caller-declared root does not widen that set.

## Acceptance criteria

1. `ptah_ast_analyze` and `ptah_context_enrich_file` accept a path only when its canonical form is
   inside an allowed root. A `..` segment or a symlink that resolves outside is refused before any
   read.
2. `ptah_search_files` validates its glob against the same roots.
3. The LSP tools of the Electron and VS Code hosts check the file argument against the open
   folders before they read it.
4. Each check has a spec that fails without it.

## Approach

Port the shared guard from the earlier branch `fix/mcp-untokened-file-read` onto current `main`
and apply it at each path-taking read tool. Keep the existing tool results for paths inside the
workspace unchanged.
