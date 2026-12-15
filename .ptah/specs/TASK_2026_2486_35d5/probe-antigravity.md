# Ptah MCP Parity Probe — Antigravity Lane

## Q1 Catalog

- **Exact MCP server name**: `ptah_lane` (listed in the system/developer `<mcp_servers>` block as `# ptah_lane`, and invoked with `ServerName: "ptah_lane"`).
- **Exact form of a Ptah tool name**:
  - **In catalog (`<mcp_servers>`)**: bare tool names listed under `# ptah_lane` -> `Lazy:` (e.g. `ptah_search_files`, `ptah_grep`, `ptah_read_symbol`).
  - **At call time**: routed through the single native wrapper tool `call_mcp_tool(ServerName="ptah_lane", ToolName="<toolName>", Arguments={...})`. There are no direct prefixed tool declarations (such as `mcp__ptah_lane__ptah_grep` or `mcp_ptah_lane_ptah_grep`) in the declared tool list.
- **Total count of `ptah_*` tools**: **79** `ptah_*` tools (out of **81** total tools exposed on `ptah_lane`; the other 2 non-prefixed tools are `execute_code` and `approval_prompt`).
- **Eager vs. lazy/deferred**: **All 81 tools (79 `ptah_*` + 2 non-`ptah_*`) are lazy/deferred** (`0` eager). No MCP tool schemas or descriptions are injected into context; each schema lives on disk at `<appDataDir>/mcp/ptah_lane/<toolName>.json` (along with `<appDataDir>/mcp/ptah_lane/instructions.md`), which must be read via `read_file` before use if parameters are not already known.

## Q2 Live calls

All 3 calls executed once via `call_mcp_tool` against `ServerName="ptah_lane"` and succeeded (**3/3**).

### 1. `ptah_search_files`
- **Exact tool call**: `call_mcp_tool(ServerName="ptah_lane", ToolName="ptah_search_files", Arguments={"pattern": "CLAUDE.md"})`
- **First 5 result lines** (full output is 7 raw lines / 3 non-empty lines):
```text
## File Search


Found: 1 file

```
*(Lines 6–7: blank line, then ` 1. CLAUDE.md`.)*

### 2. `ptah_grep`
- **Exact tool call**: `call_mcp_tool(ServerName="ptah_lane", ToolName="ptah_grep", Arguments={"pattern": "ANTIGRAVITY_ACP_PTAH_MCP_NAME", "path": "libs/backend/acp-runtime/src"})`
- **First 5 result lines**:
```text
13 matches in 4 files (engine: git)
libs/backend/acp-runtime/src/index.ts (1 match)
  96| ANTIGRAVITY_ACP_PTAH_MCP_NAME,
libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts (2 matches)
  38| ANTIGRAVITY_ACP_PTAH_MCP_NAME,
```

### 3. `ptah_read_symbol`
- **Exact tool call**: `call_mcp_tool(ServerName="ptah_lane", ToolName="ptah_read_symbol", Arguments={"file": "libs/shared/src/lib/tool-guidance/tool-call-classify.ts", "name": "classifyToolCall", "maxLines": 5})`
- **First 5 result lines**:
```text
libs/shared/src/lib/tool-guidance/tool-call-classify.ts:363-392 function classifyToolCall
363| /**
364|  * Classify a tool call into its server (`ptah`, `mcp:<server>`, `native`),
365|  * operation class, and substitutable native category without retaining any
366|  * arguments, paths, or command text.
```
*(Followed by line 6 `367|  */` and line 7 `… 25 more lines; call again with startLine=368 endLine=392`.)*

## Q3 Guidance checklist

Note on locations: Nothing from Ptah guidance is in the system/developer prompt (the system prompt only contains Antigravity's built-in identity/rules and the bare `<mcp_servers>` list for `ptah_lane`). All present Ptah guidance arrived in the **first user message**. Additionally, an on-disk `/home/<user>/.gemini/antigravity-cli/mcp/ptah_lane/instructions.md` file exists (not preloaded into context; discovered only by explicitly reading it).

- **a. Lane policy id line** — **Present** (first user message)
  > ```text
  > Lane policy id: ptah-lane-policy-v2
  >
  > Ptah coding lane. Follow task scope and deliverable. Load matching CLI skills. UI/design needs ui-ux-designer and angular-frontend-patterns. Verify availability and report missing skills.
  > ```

- **b. Rule "call the matching Ptah tool first" before native read/grep/list** — **Present** (first user message; a shorter substitution note also exists in the unread-by-default on-disk `mcp/ptah_lane/instructions.md`)
  > ```text
  > For workspace reads, search and listings, call the matching Ptah tool first. Use native read/view-file, search/grep and list/glob only after that Ptah tool errors or returns zero hits, or no callable Ptah catalog appears after a retry; name the Ptah tool that failed or state catalog unavailable.
  > Use only tools your list shows: search your tool list for "ptah_". If the Ptah namespace is connecting or its catalog is partial, retry discovery after connection before using native tools.
  > ```

- **c. A `Need | Prefer` (or similar) table mapping tasks to `ptah_*` tools** — **Present** (first user message; a 5-line `->` mapping also exists in on-disk `mcp/ptah_lane/instructions.md`)
  > ```text
  > Need | Prefer
  > Understand workspace | ptah_workspace_analyze
  > ```

- **d. Heading "Ptah MCP Tools — MANDATORY Substitutions"** — **Absent** (nowhere in system/developer prompt, tool descriptions, first user message, or `mcp/ptah_lane/instructions.md`).

- **e. Ptah identity text ("You are ... running in Ptah" or similar)** — **Absent** (system `<identity>` identifies the agent solely as Antigravity; the first user message starts the policy block with `Ptah coding lane.` rather than a Ptah identity prompt).

- **f. Simplified Technical English (ASD-STE100) writing rules** — **Absent**.

- **g. Project `CLAUDE.md` content (e.g. "STRICT: Verification commands (memory-safe)")** — **Absent** (not preloaded in system/developer prompt or first user message, and not loaded by me; only a generic `## Project-Specific Guidance` Angular monorepo block and a pointer to read `CLAUDE.md`/`AGENTS.md` are present in the first user message).

- **h. Role definition (e.g. `## Role: ...`)** — **Absent** (as expected; no role given).

- **i. Two-way messaging section naming `ptah_agent_report`** — **Present** (first user message)
  > ```text
  > Two-way messaging: your parent session can reach you.
  > - The host attaches the Ptah MCP server as `ptah_lane`. Match any Ptah tool by the suffix of its listed name (such as `ptah_agent_report`, `ptah_agent_list`, `ptah_agent_spawn` or `ptah_agent_message`), regardless of prefix. Call the exact listed name; search that server for deferred tools. If no tool ending in `ptah_agent_report` is listed, put your report in your final message instead.
  > ```

- **j. Token economy / "Verify" rules** — **Present** (inline inside the `ptah-lane-policy-v2` block in the first user message; no standalone "Token economy" or "Verify" heading, but both scoped verification rules and batching/targeted-output rules are present)
  > ```text
  > Read and follow lane verification rules in the workspace CLAUDE.md or AGENTS.md when present. Run one heavy check at a time. Unless the task asks, never run workspace-wide checks, project-wide verify wrappers, nx run-many (including ptah_run_check), or build, serve, dev, e2e or package targets.
  > Batch independent reads and keep output targeted. Keep Electron first and shared-host compatibility. Report changes, evidence and unmet requirements.
  > ```
  *(Also in the `Need | Prefer` table: `Verify changed files | Use focused test, type-check and lint commands for changed files only.`)*

- **k. `ptah-ui` / artifact formatting hints** — **Absent** (no `ptah-ui` hints anywhere; the system prompt's `<artifacts>` block is Antigravity's built-in artifact system, unrelated to `ptah-ui`).

## Q4 Friction

1. **Lazy-only MCP schemas require an extra turn**: Every `ptah_*` tool is deferred with zero parameter schema in context. Native `read_file` has its full schema inline (`Path`, `StartLine`, `EndLine`) and takes 1 turn, whereas calling an unfamiliar `ptah_*` tool requires first calling `read_file` on `/home/<user>/.gemini/antigravity-cli/mcp/ptah_lane/<toolName>.json` (adding latency and turns). Even inside `ptah_grep.json`, parameter properties lack `description` strings, showing only bare JSON types.
2. **Untyped `call_mcp_tool` wrapper indirection**: Calls must be wrapped in `call_mcp_tool(ServerName="ptah_lane", ToolName="...", Arguments={...})` with an unconstrained `Arguments` object, removing schema-level autocomplete/validation that native tools enjoy and increasing the risk of argument-name errors (e.g. `file` vs `filePath`, `pattern` vs `query`) if schemas are not inspected first.
3. **Guidance wording assumes direct/prefixed tool declarations**: Instructions like `search your tool list for "ptah_"` and `Match any Ptah tool by the suffix of its listed name ... regardless of prefix` do not match the Antigravity runtime, where declared tools contain only `call_mcp_tool` and bare `ptah_*` names only appear as text under `<mcp_servers>`.
4. **Unread on-disk `instructions.md`**: The MCP server ships `mcp/ptah_lane/instructions.md`, but Antigravity does not inject it into context automatically.
5. **Inconsistent `workspaceRoot` guidance vs. schemas**: The lane policy directs passing `workspaceRoot` to `ptah_read_symbol`, `ptah_grep`, `ptah_inspect`, and `ptah_ast_analyze` (not `ptah_search_files`, which has no `workspaceRoot` parameter), while the server already resolved relative paths inside the worktree without `workspaceRoot`, adding unnecessary schema checking.
6. **Project `CLAUDE.md` not preloaded**: Because `CLAUDE.md` is not injected into the prompt, agents must spend an extra read call just to discover project-specific verification rules. *(Conversely, Antigravity has no native `grep` or `glob` tools in this session—only `read_file` and `run_command`—so for search/listing, `ptah_grep` and `ptah_search_files` are still preferable to shelling out once their schemas are known.)*

## Summary

| lane | server/tool form | ptah tools count | live calls ok (3/3) | a b c d e f g h i j k (P/A each) |
| --- | --- | --- | --- | --- |
| antigravity | `ptah_lane` / `call_mcp_tool(ServerName="ptah_lane", ToolName="ptah_*")` (lazy) | 79 (81 total) | 3/3 | P P P A A A A A P P A |
