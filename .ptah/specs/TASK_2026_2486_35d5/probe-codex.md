## Q1 Catalog

The server is `ptah`. The runtime namespace is `mcp__ptah` and the exact listed form is `mcp__ptah__ptah_grep`. I counted 79 names starting with `mcp__ptah__ptah_` in `ALL_TOOLS`. The other two server entries are `approval_prompt` and `execute_code`. The schemas are deferred. I discovered them through `functions.exec` and invoked the listed names on `tools`.

## Q2 Live calls

All three calls succeeded on the first attempt. I used the supplied arguments and added `workspaceRoot` for grep and symbol reading, set to `/home/<user>/projects/PtahCode/.claude-worktrees/fix-antigravity-mcp-call-classify-0427d9c1d9f5`. File search has no root argument. The excerpts count blank lines, including lines 2, 3 and 5 of file search.

### `mcp__ptah__ptah_search_files`

```text
## File Search


Found: 1 file

```

### `mcp__ptah__ptah_grep`

```text
13 matches in 4 files (engine: git)
libs/backend/acp-runtime/src/index.ts (1 match)
  96| ANTIGRAVITY_ACP_PTAH_MCP_NAME,
libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts (2 matches)
  38| ANTIGRAVITY_ACP_PTAH_MCP_NAME,
```

### `mcp__ptah__ptah_read_symbol`

```text
libs/shared/src/lib/tool-guidance/tool-call-classify.ts:363-392 function classifyToolCall
363| /**
364|  * Classify a tool call into its server (`ptah`, `mcp:<server>`, `native`),
365|  * operation class, and substitutable native category without retaining any
366|  * arguments, paths, or command text.
```

## Q3 Guidance checklist

I counted operational guidance from any listed source. Examples in the probe questions do not count. I checked the project files separately with `mcp__ptah__ptah_inspect`. The worktree root had no `AGENTS.md`.

**a. Present** in the developer prompt.

```text
Lane policy id: ptah-lane-policy-v2

Ptah coding lane. Follow task scope and deliverable. Load matching CLI skills. UI/design needs ui-ux-designer and angular-frontend-patterns. Verify availability and report missing skills.
```

**b. Present** in the developer prompt. Tool descriptions also give fallback rules.

```text
For workspace reads, search and listings, call the matching Ptah tool first. Use native read/view-file, search/grep and list/glob only after that Ptah tool errors or returns zero hits, or no callable Ptah catalog appears after a retry; name the Ptah tool that failed or state catalog unavailable.
Use only tools your list shows: search your tool list for "ptah_". If the Ptah namespace is connecting or its catalog is partial, retry discovery after connection before using native tools.
```

**c. Present** in the developer prompt. Tool descriptions also contain a shorter mapping.

```text
Need | Prefer
Understand workspace | ptah_workspace_analyze
```

**d. Absent.** No mandatory substitutions heading.

**e. Absent.** The developer prompt identifies Codex and labels the Ptah coding lane. I saw no identity statement saying I run in Ptah.

**f. Absent.** No ASD-STE100 rules.

**g. Present** in the project CLAUDE.md I loaded myself. Its contents were absent from the initial prompt. The first two nonblank lines follow.

```text
# CLAUDE.md

## STRICT: Verification commands (memory-safe)
```

**h. Absent.** No task-specific role definition.

**i. Present** in the user's task message after the probe instructions.

```text
Two-way messaging: your parent session can reach you.
- The host attaches the Ptah MCP server as `ptah`. Match any Ptah tool by the suffix of its listed name (such as `ptah_agent_report`, `ptah_agent_list`, `ptah_agent_spawn` or `ptah_agent_message`), regardless of prefix. Call the exact listed name; search that server for deferred tools. If no tool ending in `ptah_agent_report` is listed, put your report in your final message instead.
```

**j. Present** in the developer prompt as focused verification and targeted output rules. I saw no separate token economy heading. CLAUDE.md also has verification rules, and the user prohibited checks for this probe.

```text
Read and follow lane verification rules in the workspace CLAUDE.md or AGENTS.md when present. Run one heavy check at a time. Unless the task asks, never run workspace-wide checks, project-wide verify wrappers, nx run-many (including ptah_run_check), or build, serve, dev, e2e or package targets.
Batch independent reads and keep output targeted. Keep Electron first and shared-host compatibility. Report changes, evidence and unmet requirements.
```

**k. Present** in the deferred `mcp__ptah__ptah_artifact_publish` description. Its second line is blank.

```text
Publish a substantial self-contained visual page (dashboard, report or prototype) as one index.html with inline CSS and JavaScript. Provide a title and exactly one of html or path. Network access is blocked: no fetch, CDNs, remote fonts or remote images; images may use data: or blob: only. Keep ptah-ui blocks for short summaries. Each publish creates a new artifact. Shown only in the Ptah desktop app.

```

## Q4 Friction

The long prefix and deferred schemas add a discovery step. Printing all Ptah descriptions together truncated the catalog output. Filtering by exact suffix exposed the needed schemas. File search lacks the worktree selector available on the other two calls, and its header consumed the five-line excerpt. I could batch all three calls in one wrapper invocation without a native fallback.

| Codex | ptah / mcp__ptah__ptah_grep | 79 | 3/3 | P P P A A A P A P P P |
