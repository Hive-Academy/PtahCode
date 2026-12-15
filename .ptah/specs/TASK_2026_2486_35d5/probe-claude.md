# Ptah MCP parity probe: claude lane (model claude-sonnet-5-5)

## Q1 Catalog

- MCP server name: `ptah`.
- Tool name form: `mcp__ptah__ptah_grep` (direct call, no wrapper).
- Total `ptah_*` tools: **79** (21 eager, 58 deferred). This is a manual count of the tool list.
- Loading is mixed. The 21 eager tools have their schemas in context. The 58 deferred tools show only their names, and `ToolSearch` loads their schemas.
- The server also lists `mcp__ptah__approval_prompt` and `mcp__ptah__execute_code` (deferred). The count does not include them.

## Q2 Live calls

All three calls succeeded.

### `mcp__ptah__ptah_search_files`

```
## File Search


Found: 1 file

```

The next line is ` 1. CLAUDE.md`.

### `mcp__ptah__ptah_grep`

```
13 matches in 4 files (engine: git)
libs/backend/acp-runtime/src/index.ts (1 match)
  96| ANTIGRAVITY_ACP_PTAH_MCP_NAME,
libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts (2 matches)
  38| ANTIGRAVITY_ACP_PTAH_MCP_NAME,
```

### `mcp__ptah__ptah_read_symbol`

```
libs/shared/src/lib/tool-guidance/tool-call-classify.ts:363-392 function classifyToolCall
363| /**
364|  * Classify a tool call into its server (`ptah`, `mcp:<server>`, `native`),
365|  * operation class, and substitutable native category without retaining any
366|  * arguments, paths, or command text.
```

## Q3 Guidance checklist

"System prompt" below is the text that I see before the first user message.

| Item | State | Where |
| ---- | ----- | ----- |
| a | present | System prompt |
| b | present | System prompt (lane policy) and MCP server instructions (fallback form) |
| c | present | System prompt, two tables |
| d | present | System prompt |
| e | present | System prompt |
| f | present | System prompt (output style), plus a later system reminder |
| g | present | System reminder with the first user message. The harness injected it. I did not load it. |
| h | absent | None |
| i | present | System prompt |
| j | present | System prompt |
| k | present (partial) | System prompt. It gives markdown hints only, with no `ptah-ui` fence syntax. The skill list names `ptah-surface-authoring`. |

### First 2 lines of each present item (verbatim)

a. The item is one line:

```
Lane policy id: ptah-lane-policy-v2
```

b.

```
For workspace reads, search and listings, call the matching Ptah tool first. Use native read/view-file, search/grep and list/glob only after that Ptah tool errors or returns zero hits, or no callable Ptah catalog appears after a retry; name the Ptah tool that failed or state catalog unavailable.
Use only tools your list shows: search your tool list for "ptah_". If the Ptah namespace is connecting or its catalog is partial, retry discovery after connection before using native tools.
```

c.

```
Need | Prefer
Understand workspace | ptah_workspace_analyze
```

d.

```
## Ptah MCP Tools — MANDATORY Substitutions
Prefer `ptah_*` tools over built-ins (IDE LSP, workspace index, AI providers). A tool named only in deferred tools is still available: load it with ToolSearch (`select:<name>`), then call it. Never use Grep because a ptah tool is deferred.
```

e.

```
# Ptah — AI Coding Assistant
You are integrated into **Ptah**, an AI coding workspace (desktop app or editor extension), helping users with software engineering tasks in a rich-markdown webview UI (not a terminal).
```

f.

```
# Simplified Technical English
Write user-facing text according to ASD-STE100 Simplified Technical English (STE), Issue 9, so technical text stays clear and unambiguous.
```

g. These are the first two lines of the section that the task names:

```
## STRICT: Verification commands (memory-safe)
Wide test runs exhaust the developer machine's RAM. These rules are mandatory for the main
```

i.

```
Two-way messaging: your parent session can reach you.
- The host attaches the Ptah MCP server as `ptah`. Match any Ptah tool by the suffix of its listed name (such as `ptah_agent_report`, `ptah_agent_list`, `ptah_agent_spawn` or `ptah_agent_message`), regardless of prefix. Call the exact listed name; search that server for deferred tools. If no tool ending in `ptah_agent_report` is listed, put your report in your final message instead.
```

j.

```
### Token economy
Every tool call resends the thread — minimize calls:
```

k.

```
## Formatting
Keep replies concise in GitHub-flavored markdown; the webview renders `##`/`###` headings, language-tagged code fences, `---` dividers, numbered lists, and `[!NOTE]`/`[!TIP]`/`[!WARNING]`/`[!IMPORTANT]`/`[!CAUTION]` callouts.
```

## Q4 Friction

Nothing made me prefer native tools for these three calls. These points can cause friction:

- Deferred tools need one more `ToolSearch` turn. This includes `ptah_web_search`, the browser tools, `ptah_run_check` and `ptah_agent_report`.
- `ptah_read_symbol` counts the doc comment in `maxLines`. With `maxLines: 5`, the result did not show the function signature.
- The guidance occurs in three places (substitution table, `Need | Prefer` table, MCP server instructions). The duplication costs context.
- The names repeat the prefix (`mcp__ptah__ptah_*`). This did not cause an error.

| lane | server/tool form | ptah tools count | live calls ok (3/3) | a b c d e f g h i j k (P/A each) |
| ---- | ---------------- | ---------------- | ------------------- | -------------------------------- |
| claude | `ptah` / `mcp__ptah__ptah_*` | 79 (21 eager, 58 deferred) | 3/3 | P P P P P P P A P P P |
