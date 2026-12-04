# Probe: PTAH_LANE_POLICY delivery to Claude lanes

Read-only probe. No source file or setting was changed. This file is the only file written.

Worktree: `/home/amun/ptah-extension/.claude-worktrees/ptah-tool-adherence`
Branch: `fix/ptah-tool-adherence`

## Summary

1. The constant is `PTAH_LANE_POLICY`. Its canary line is `Lane policy id: ptah-lane-policy-v2`.
2. A Claude lane receives the policy in its system prompt append. The policy is not in the first user message.
3. The policy states a Ptah-first rule for reads, searches and listings.
4. Which Ptah tools a live Claude lane sees is unknown. This probe did not start a lane.

## 1. Definition

- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts:477`: the constant starts here, with the v2 canary.
- `cli-adapter.utils.ts:475`: the comment sets a limit of 3,400 UTF-8 bytes for argv delivery.
- `cli-adapter.utils.ts:484`: the policy includes the tool table from `renderLaneToolTable()`.
- `libs/shared/src/lib/tool-guidance/tool-guidance.render.ts:128-141`: the table function.

## 2. Delivery path to a Claude lane

1. Spawn assembly. `libs/backend/cli-agent-runtime/src/lib/ptah-cli/helpers/ptah-cli-spawn-options.service.ts:262-269` joins the prompt, the role block and `PTAH_LANE_POLICY` into `fullSystemPromptContent`. Line 418 returns it as `systemPromptContent`.
2. Claude adapter. `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/claude-cli.adapter.ts:245-266` calls `this.deps.assembly.assembleSpawnOptions`. The dependency type is declared at line 70. Lines 269-279 append `laneContract` (from `renderLaneCompletionContract`) to `systemPromptContent`.
3. SDK options. `libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-options.ts:240-247` sets `systemPrompt` to a `claude_code` preset with `append: assembly.systemPromptContent`. In `standalone` mode, lines 241-242 use the content as the full prompt.
4. Task text. `claude-cli.adapter.ts:200` builds `firstTurn` from `input.task`. Ambient runs seed the mailbox with it (line 358). Named runs pass `input.task` to `named.launch` (line 351). The task text does not carry the policy.
5. The Claude adapter does not call `buildTaskPrompt`. Its callers are the Codex, Cursor, Pi and provider-session adapters. So the `lanePolicyDelivery` switch (`cli-adapter.utils.ts:596`) does not apply to Claude.

Test coverage: `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-parity.spec.ts:165-221` asserts that the policy occurs once in the system append plus first message. No test was run in this probe.

## 3. Ptah-first evidence

- `cli-adapter.utils.ts:482`: "For workspace reads, search and listings, call the matching Ptah tool first. Use native read/view-file, search/grep and list/glob only after that Ptah tool errors or returns zero hits; name the Ptah tool that failed."
- `cli-adapter.utils.ts:483`: "Use only tools your list shows: search your tool list for `ptah_`."
- `cli-adapter.utils.ts:486`: pass `workspaceRoot` to Ptah read tools; do not `cd` and `cat`.
- `cli-adapter.utils.ts:487`: use `ptah_inspect` for read-only git; Ptah file tools are read-only.
- Pinned by `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.spec.ts:122-136` and `:160-163`.
- Main agent statement: `libs/backend/agent-sdk/src/lib/prompt-harness/ptah-core-prompt.ts:80`.
- Skill documentation: `plugins/ptah-core/skills/agent-lanes/SKILL.md:129` and `:287`.
- Host MCP instruction header: `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/server-instructions.ts:37`.
- Stale data, not a runtime path: `libs/backend/acp-runtime/src/lib/__fixtures__/antigravity-p3-*.ndjson:7` records `ptah-lane-policy-v1`.

## 4. Ptah tools visible and called in this probe

Visible in the direct tool list of this probe session: `ptah_grep`, `ptah_read_symbol`, `ptah_search_files`, `ptah_code_search_symbols`, `ptah_inspect`, `ptah_ast_analyze`, `ptah_lsp_references`, `ptah_lsp_definitions`, `ptah_get_dependents`, `ptah_relevance_rank_files`, `ptah_workspace_analyze`, `ptah_memory_search`.

Called in this probe:
- `ptah_grep`: about 17 calls. Some returned zero matches. One returned `path not found`.
- `ptah_read_symbol`: 8 calls.
- `ptah_search_files`: 2 calls.
- `ptah_code_search_symbols`: 1 call. It returned no symbols and reported an index that was not clean.

Not called: `ptah_inspect`, `ptah_ast_analyze`, `ptah_lsp_references`, `ptah_lsp_definitions`, `ptah_get_dependents`, `ptah_relevance_rank_files`, `ptah_workspace_analyze`, `ptah_memory_search`.

Native tools: none were used.

Tools visible to a Claude lane: unknown. The lane gets Ptah tools only when the Ptah MCP server is attached. The relevant checks are `claude-cli.adapter.ts:272` (`canUsePtahMcp`), `claude-cli.adapter.ts:424` and `ptah-cli-spawn-options.service.ts:242-243` (`mcpServerRunning`). The probe did not observe the tool list a lane receives.

## 5. Open points

- The tool list a live Claude lane receives: unknown. To settle it, start one Claude lane with a fixed probe prompt and read its tool-use log.
- Whether a lane calls `ptah_*` tools before native tools: not measured.
- Tests: none were run.
- Restored-context resume on Claude: not verified. The Claude adapter does not use the `buildTaskPrompt` preamble logic.
