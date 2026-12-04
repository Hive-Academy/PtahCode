# Final fix report — TASK_2026_2391_6671

| Finding | Change and evidence | Regression coverage |
| --- | --- | --- |
| S-A | Changed [the lane policy](/home/amun/ptah-extension/.claude-worktrees/lane-mcp-parity/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts:489) and [the verification row](/home/amun/ptah-extension/.claude-worktrees/lane-mcp-parity/libs/shared/src/lib/tool-guidance/tool-substitutions.ts:396) to use focused workspace commands and require following lane verification rules in `CLAUDE.md` or `AGENTS.md`. The rendered policy retains `ptah-lane-policy-v2`. | `cli-adapter.utils.spec.ts:104,139,171` covers policy content and both byte caps. `lane-policy-sync.spec.ts:111`, `tool-guidance-drift.spec.ts:98` and `tool-substitutions.spec.ts:189` pin the shared guidance. |
| M-A | [The first ACP prompt](/home/amun/ptah-extension/.claude-worktrees/lane-mcp-parity/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.ts:469) uses the MCP contract only when [the probe confirms an offered attachment](/home/amun/ptah-extension/.claude-worktrees/lane-mcp-parity/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.ts:322). | `provider-session-lane-handle.spec.ts:417` verifies the server is offered, the probe receives the 15-second budget, and a timeout yields the deliverable and final-message fallback. `lane-parity.spec.ts:49` verifies the confirmed path on fresh and resumed ACP sessions. |
| M-B | [Antigravity array projection](/home/amun/ptah-extension/.claude-worktrees/lane-mcp-parity/libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/antigravity-tool-compaction.ts:79) treats nullable arrays as arrays, projects either tuple form to the first entry, and fills `items: { type: 'object' }` only when an array lacks an item schema. [The size fallback](/home/amun/ptah-extension/.claude-worktrees/lane-mcp-parity/libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/antigravity-tool-compaction.ts:119) keeps gateway item constraints and keeps the original item type for host arrays whose constraints need to be compacted. | `antigravity-tool-compaction.budget.spec.ts:87` walks host and gateway declarations, including tuple, untyped, nullable and boolean-schema fixtures, both within budget and with forced compaction. The host inventory budget test and the scalar compaction test stay active. |
| m-A | [Go cache size](/home/amun/ptah-extension/.claude-worktrees/lane-mcp-parity/libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/antigravity-tool-compaction.ts:18) now counts the three extra UTF-8 bytes per U+2028/U+2029 and describes the estimate as approximate. | `antigravity-tool-compaction.budget.spec.ts:269` independently serializes Go-style escapes in descriptions and schema values. |
| m-B | [The dispatcher](/home/amun/ptah-extension/.claude-worktrees/lane-mcp-parity/libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts:622) records warned name/byte pairs in a module-level set and emits one warning per pair. | `lane-mcp-gateway-parity.spec.ts:172` lists the oversized declaration through repeated authenticated requests and observes one warning with only the name and byte count. |

## Decisions

- Treat `ptah_run_check` as subject to the same task-request exception as `nx run-many`. The caller policy classifies the tool as agent control and permits privileged lanes to use it. The runner actually invokes `nx run-many` for one project, so a lane could otherwise bypass the verification restriction by switching entry points. This is reversible prompt wording. [mcp-caller-policy.ts](/home/amun/ptah-extension/.claude-worktrees/lane-mcp-parity/libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-caller-policy.ts:89) · [run-check.tool.ts](/home/amun/ptah-extension/.claude-worktrees/lane-mcp-parity/libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/run-check.tool.ts:237)
- Preserve full gateway item schemas during size fallback and keep the existing type-only fallback for host tools with canonical validation. Keeping full array item constraints for every declaration produced a 1,821-byte `ptah_route_decide` declaration, over the 1,400-byte Antigravity budget. Applying the type-only fallback to gateway schemas would discard upstream item constraints. The fallback is an advertised-schema projection, and the dispatcher tests continue to verify canonical host validation.

Lane-metrics reads transcripts, while the native Claude completion contract lives in the SDK system prompt (decision 15).

## Rendered PTAH_LANE_POLICY

**2886 UTF-8 bytes** against a 3,400-byte cap. The argv preamble test caps the complete preamble at 4,000 bytes.

```text
Lane policy id: ptah-lane-policy-v2

Ptah coding lane. Follow task scope and deliverable. Load matching CLI skills. UI/design needs ui-ux-designer and angular-frontend-patterns. Verify availability and report missing skills.
You run headless: do not ask the user; decide from evidence, and report a blocker with ptah_agent_report only when a decision is genuinely reserved.

For workspace reads, search and listings, call the matching Ptah tool first. Use native read/view-file, search/grep and list/glob only after that Ptah tool errors or returns zero hits; name the Ptah tool that failed.
Use only tools your list shows: search your tool list for "ptah_".
Need | Prefer
Understand workspace | ptah_workspace_analyze
Find files by path | ptah_search_files (native list/glob; shell find)
Find function/class/method | ptah_code_search_symbols
Find text/constant/usage | ptah_grep (includeIgnored + scoped path for node_modules)
Read function or line range | ptah_read_symbol
Inspect source structure before full read | ptah_ast_analyze
Inspect signatures/API | ptah_context_enrich_file
Find symbol usages | ptah_lsp_references after locating file/line/col
Check impact before editing | ptah_get_dependents
Check errors / tsc --noEmit | ptah_get_diagnostics { files } (changed files)
Recall earlier decisions | ptah_memory_search for "last time"/"previously"
Check current external facts | ptah_web_search
Check rendered UI | ptah_browser_navigate and ptah_browser_screenshot
Grep ignored logs | ptah_grep { includeIgnored: true, path }
Read log range | ptah_read_symbol { startLine, endLine }
Verify changed files | Use focused test, type-check and lint commands for changed files only.
Batch reads/search and read-only git status/diff/log | ptah_inspect { workspaceRoot?, ops }
Definitions | ptah_lsp_definitions
Symbol index | ptah_get_symbol_index
Dirty buffers | ptah_get_dirty_files
Rank files | ptah_relevance_rank_files
Detect monorepo | ptah_project_detect_monorepo
Count tokens | ptah_count_tokens

Worktree root: pass `workspaceRoot: <absolute root>` to `ptah_read_symbol`, `ptah_grep`, `ptah_inspect` or `ptah_ast_analyze`; do not `cd` + `cat`/`grep`.
Use ptah_inspect for read-only git status, diff --stat and log; native git for state-changing commands. Ptah file tools are read-only. Use native tools for writes and outside paths.
Check rendered UI against its design reference; source/type checks do not prove visual quality.
Read and follow lane verification rules in the workspace CLAUDE.md or AGENTS.md when present. Run one heavy check at a time. Unless the task asks, never run workspace-wide checks, project-wide verify wrappers, nx run-many (including ptah_run_check), or build, serve, dev, e2e or package targets.
Batch independent reads and keep output targeted. Keep Electron first and shared-host compatibility. Report changes, evidence and unmet requirements.
```

## Verification

### Jest — cli-agent-runtime

```sh
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-parity.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/opencode-cli.adapter.spec.ts
```

```text
Test Suites: 4 passed, 4 total
Tests:       340 passed, 340 total
Snapshots:   0 total
Time:        18.318 s, estimated 34 s
exit 0
```

### Jest — vscode-lm-tools

```sh
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/antigravity-tool-compaction.budget.spec.ts \
  libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/lane-mcp-gateway-parity.spec.ts \
  libs/backend/vscode-lm-tools/src/lib/code-execution/lane-policy-sync.spec.ts \
  libs/backend/vscode-lm-tools/src/lib/code-execution/tool-guidance-drift.spec.ts \
  libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.spec.ts
```

```text
Test Suites: 5 passed, 5 total
Tests:       4 skipped, 521 passed, 525 total
Snapshots:   0 total
Time:        35.632 s, estimated 63 s
exit 0
```

### Jest — shared

```sh
npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/shared/src/lib/tool-guidance/tool-substitutions.spec.ts
```

```text
Test Suites: 1 passed, 1 total
Tests:       81 passed, 81 total
Snapshots:   0 total
Time:        1.405 s, estimated 2 s
exit 0
```

All three Jest runs emitted Node’s Jest config ESM-loading warning.

### TypeScript

```sh
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json
npx tsc --noEmit --project libs/shared/tsconfig.lib.json
npx tsc --noEmit --project libs/shared/tsconfig.spec.json
```

All six commands exited 0 with empty output.

### ESLint

```sh
npx eslint \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.spec.ts \
  libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-parity.spec.ts \
  libs/backend/vscode-lm-tools/src/lib/code-execution/lane-policy-sync.spec.ts \
  libs/backend/vscode-lm-tools/src/lib/code-execution/tool-guidance-drift.spec.ts \
  libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/antigravity-tool-compaction.ts \
  libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/antigravity-tool-compaction.budget.spec.ts \
  libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts \
  libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/lane-mcp-gateway-parity.spec.ts \
  libs/shared/src/lib/tool-guidance/tool-substitutions.ts \
  libs/shared/src/lib/tool-guidance/tool-substitutions.spec.ts
```

```text
   989:1   warning  File has too many lines (3958). Maximum allowed is 700                                               max-lines
  4776:7   warning  The value assigned to 'returnedSource' is not used in subsequent statements                          no-useless-assignment

✖ 75 problems (0 errors, 75 warnings)
exit 0
```

The batch `ptah_get_diagnostics` call and its retry timed out after 45 seconds and left 13 files unchecked. A later call scoped to the shared spec reported 0 errors and 0 warnings. The direct TypeScript commands above covered all three requested libraries and their specs.
