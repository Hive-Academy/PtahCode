# Read-tool path audit — TASK_2026_2497_1ded

Every tool in `READ_TOOLS` (`mcp-core/mcp-caller-policy.ts`) was traced from its
case label in `protocol-dispatcher.ts` to the file-system read. The question for
each one: can a caller-supplied argument reach a path outside the open workspace
roots, and what comes back?

## Tools this task changes

| Tool | Missing check | Answer today |
| ---- | ------------- | ------------ |
| `ptah_context_enrich_file` | `resolveWorkspaceFilePath`, `analysis-namespace.builders.ts:85-97` | Whole file content for a language without `enrichSummary`. |
| `ptah_ast_analyze` | `resolveFilePath`, `ast-namespace.builder.ts:425-440` | Declaration names, signatures and line ranges. |
| `ptah_lsp_definitions`, `ptah_lsp_references` | `resolveAbsolutePath`, `apps/ptah-electron/src/services/electron-ide-capabilities.ts:1295-1304`; `resolveFilePath`, `ide-capabilities.vscode.ts:27-43`; `validateFileInput` checks emptiness only, `ide-namespace.builder.ts:608-612` | The identifier at one position, then locations. |
| `ptah_search_files` | no glob check before `ptahAPI.search.findFiles`, `protocol-dispatcher.ts:1209-1238`; walk base `path.resolve(cwd, staticPath)`, `platform-core/src/utils/bounded-glob-walk.ts:238,257` | File names outside the root. |

`validateWorkspaceGlob` (`mcp-core/glob-pattern-validation.ts`) already states
the rule `ptah_search_files` lacks; until now its only caller was
`mcp-core/nav/inspect.ts`.

## Tools that already hold

| Tool | Deciding check |
| ---- | -------------- |
| `ptah_grep`, `ptah_read_symbol`, `ptah_inspect` | `mcp-core/nav/nav-workspace-path.ts:48-109`, `realpath` on both ends. |
| `ptah_count_tokens` | `resolveWorkspacePath`, `system-namespace.builders.ts:714-725`, refuses an absolute path. |
| `ptah_get_diagnostics` | Both providers drop a path outside the root (`language-aware-diagnostics-provider.ts:616`, `type-script-diagnostics-provider.ts:660-662`). The dispatcher-side resolve has no check (`core-namespace.builders.ts:338-347`). |
| `ptah_get_dependents`, `ptah_get_dependencies` | Index-bound: a path outside the graph has no node, so nothing is read (`analysis-namespace.builders.ts:526-532`). `resolveDependencyQueryPath` (`protocol-dispatcher.ts:4196-4203`) itself has no check. |
| `ptah_get_symbol_index` | `symbol-index-query.ts:76-81` rejects `..`; the prefix filters indexed entries only. |
| `ptah_code_search_symbols` | `filePath` is a substring filter over index hits (`code-namespace.builder.ts:536-537`). |
| `ptah_task_get`, `ptah_task_list`, `ptah_task_check` | `worktreePath` must `realpath`-equal the workspace root or a registered worktree of the same repository (`tasks-namespace.builder.ts:1046-1104`). |
| `ptah_agent_read` | `agentId` is a registry key, and the status read refuses an agent of another workspace (`agent-namespace.builder.ts:987-995`). |
| `ptah_cron_*` reads, `ptah_session_read`, `ptah_session_status`, `ptah_agent_list`, `ptah_agent_status`, `ptah_agent_message_status`, `ptah_surface_get_state`, `ptah_workspace_analyze`, `ptah_relevance_rank_files`, `ptah_memory_search`, `ptah_project_detect_monorepo`, `ptah_get_dirty_files`, `ptah_git_worktree_list`, `ptah_harness_*` reads, `ptah_task_close_out_status` | No path-carrying argument, or ids only. |

## Symlinks

`platform-core/src/utils/path-containment.ts` is lexical on purpose (its header
states the trade-off), so a symlink inside a root that points outside passes
every check built on it. The navigation tools are the only read surface that
calls `realpath` on both the root and the target. The guard this task adds
follows the navigation tools, not the lexical predicate.

## Left for a follow-up

- `ptah_session_read` and `ptah_agent_read` return conversation text at
  read-only level. Workspace containment does not change that.
- `core-namespace.builders.ts:338-347` and `protocol-dispatcher.ts:4196-4203`
  resolve without containment. Both are covered downstream today, so they are
  recorded here rather than changed.
