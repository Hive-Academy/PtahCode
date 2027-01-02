# Context

## Goal

MCP tools that take a file path or a glob read only inside the workspace folders that the host
recorded for the caller. A caller-declared root does not widen that set. `ptah_memory_search`
searches only the scope that the caller is allowed to see.

## Acceptance criteria

1. `ptah_ast_analyze` and `ptah_context_enrich_file` accept a path only when its canonical form is
   inside an allowed root. A `..` segment or a symlink that resolves outside is refused before any
   read.
2. `ptah_search_files` validates its glob against the same roots and returns only files whose
   canonical path is inside them. With no open folder and no root, the search is refused with a
   clear reason.
3. The LSP tools of the Electron and VS Code hosts check the file argument against the open
   folders before they read it.
4. `ptah_memory_search` accepts `maxResults` only as an integer from 1 to 50. A caller that may
   not search all workspaces gets results from the active workspace, and the result says so.
5. `ptah.files` reads (`read`, `readJson`, `list`, and `ptah_count_tokens` through them) may
   follow a linked `node_modules` directory only when the requested path has a `node_modules`
   segment, the target is inside the `node_modules` of an open folder, and the caller runs inside
   the app. `ptah_json_validate` and the other tools get no such exception.
6. Each check has a spec that fails without it.

## Approach

Add a shared read guard on current `main` and apply it at each path-taking read tool. Keep the
existing tool results for paths inside the workspace unchanged.
