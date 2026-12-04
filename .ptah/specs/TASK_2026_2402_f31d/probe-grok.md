# PTAH_LANE_POLICY probe

Read-only. No source or settings were edited.

## Declaration

`PTAH_LANE_POLICY` is exported from `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts` at line 477. The constant begins `Lane policy id: ptah-lane-policy-v2` (line 477). Line 484 interpolates `renderLaneToolTable()`, imported from `@ptah-extension/shared` at line 27. The table renderer is `renderLaneToolTable` in `libs/shared/src/lib/tool-guidance/tool-guidance.render.ts` lines 128–141. Its rows come from `TOOL_SUBSTITUTIONS` in `libs/shared/src/lib/tool-guidance/tool-substitutions.ts`.

The comment above the constant (lines 465–475) says it is the vendor-independent policy every spawned lane reads first, and that it must stay at or under 3,400 UTF-8 bytes for argv delivery.

## Delivery to a CLI lane

Default channel is the task prompt.

`LanePolicyDelivery` in `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.interface.ts` lines 166–170 is `'task-prompt' | 'developer-instructions' | 'system-prompt' | 'instruction-file'`.

`buildTaskPrompt` (`cli-adapter.utils.ts` lines 575–618) prepends the constant:

- Line 596 omits it when an earlier turn of a restored thread already carried it, or when `lanePolicyDelivery` is set and is not `'task-prompt'`.
- Lines 616–618 otherwise set the prompt to `` `${PTAH_LANE_POLICY}\n\n${options.task}` ``.

`CursorCliAdapter.runSdk` takes that path. `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cursor-cli.adapter.ts` lines 397–399 call `buildTaskPrompt` with `lanePolicyDelivery: 'task-prompt'`, so the policy is the prefix of the Cursor task prompt. Lines 401–404 record the same channel on `fullPromptPreambles`.

## Search and read preference stated in the policy

Effective rule, `cli-adapter.utils.ts` line 482:

For workspace reads, search, and listings, call the matching Ptah tool first. Use native read/view-file, search/grep, and list/glob only after that Ptah tool errors or returns zero hits, and name the Ptah tool that failed.

Line 483 limits that to tools the lane’s own list shows (`search your tool list for "ptah_"`). Line 486 adds the worktree rule: pass `workspaceRoot` to `ptah_read_symbol`, `ptah_grep`, `ptah_inspect`, or `ptah_ast_analyze`, and do not `cd` plus `cat`/`grep`.

The interpolated table names the preferred tools (`tool-substitutions.ts`):

- Find files by path: `ptah_search_files` (native list/glob; shell find) — line 114.
- Find text/constant/usage: `ptah_grep` (includeIgnored + scoped path for node_modules) — lines 142–144.
- Read function or line range: `ptah_read_symbol` — lines 173–175.

## Provider-specific delivery difference

Codex does not put the policy in the task prompt.

`CodexAppServerLaneAdapter.runSdk` (`libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts` lines 553–558) joins the role block and `PTAH_LANE_POLICY` into `developerInstructions`. Lines 1101–1105 call `buildTaskPrompt` with `role: undefined` and `lanePolicyDelivery: 'developer-instructions'`, so line 596 of `cli-adapter.utils.ts` leaves the constant out of the task text. `getLanePolicyDelivery` returns `'developer-instructions'` at line 1307.

That string is written as Codex config key `developer_instructions` by `buildCodexLaneConfig` (`codex-lane-config.builder.ts` lines 162–165) on the first turn, or when resume resends the role. `buildCodexLaneProfileSettings` (`codex-lane-profile.ts` lines 146–160) copies the same string onto `developerPrompt`.

Cursor, above, delivers the same constant inside the task prompt. Codex delivers it as developer instructions and keeps it out of the task prompt.

## Ptah repository tools

Visible in this session:

- After connect, server `ptah` was reported with 80 tools. The connect note named `ptah_workspace_analyze`, `ptah_search_files`, `ptah_get_diagnostics`, `ptah_grep`, and `ptah_read_symbol`. The other names in that set of 80 were not listed here.
- Schema lookup returned `ptah__ptah_grep`, `ptah__ptah_workspace_analyze`, `ptah__ptah_code_search_symbols`, `ptah__ptah_read_symbol`, `ptah__ptah_get_symbol_index`, `ptah__ptah_search_files`, `ptah__ptah_lsp_definitions`, `ptah__ptah_code_reindex`, and `ptah__ptah_lsp_references`.
- An earlier lookup while the server was still connecting returned no `ptah` tools (`status: partial`).

Called:

- `ptah__ptah_grep` — matches for `PTAH_LANE_POLICY`, `lanePolicyDelivery`, `renderLaneToolTable`, `developerInstructions`, Pi `--append-system-prompt`, and the substitution `prefer` rows.
- `ptah__ptah_read_symbol` — the declaration, `buildTaskPrompt`, the Cursor, Codex, and Pi delivery sites, `LanePolicyDelivery`, the tool table, and the Codex config/profile writers.
- `ptah__ptah_code_search_symbols` — query for the delivery path. Result: no symbols; index coverage was not clean, so that empty result is inconclusive.

Not called: `ptah_search_files`, `ptah_workspace_analyze`, `ptah_inspect`, `ptah_ast_analyze`, `ptah_lsp_references`, `ptah_lsp_definitions`, `ptah_get_diagnostics`, `ptah_get_symbol_index`, `ptah_code_reindex`. Native grep and file read were not used. `ptah_agent_report` was not called; this file is the deliverable.
