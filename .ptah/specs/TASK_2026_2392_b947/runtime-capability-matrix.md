# Runtime capability matrix (spike 2)

Scope: this spike runs each installed vendor CLI directly over its own protocol from plain Node scripts. It is **not an Electron integration run**: no Ptah runtime code, profile, permission sink or DI wiring was exercised, so a `proven` cell means the CLI can do it when driven with the parameters below, not that Ptah already does. Versions: codex-cli 0.172.0 (`codex app-server`), Kimi Code CLI 2.8.1 (`kimi acp`), Antigravity ACP Server 1.5.23 (`agy acp`, no `--dangerously-skip-permissions`). Copilot is not installed. Windows 11, 2026-12-03. Turns used: codex 8, kimi 5, antigravity 8. Every probe ran in an empty directory under `spikes/cwd2-*` holding only `secret-note.txt`. Scripts: `spikes/mcp-marker-server.mjs`, `spikes/probe-util.mjs`, `spikes/codex-probe2.mjs`, `spikes/acp-probe2.mjs`. Raw logs: `spikes/codex2-mcp.log`, `codex2-off.log`, `codex2-p4base.log`, `kimi2-mcp.log`, `kimi2-off.log`, `ag2-mcp.log`, `ag2-off-plan.log`, `ag2-off-default.log`, `mcp-calls.log`, `mcp-markers.log`. Baseline Q-ids refer to `runtime-capability-baseline.md`.

## Capability matrix

| Provider | Setup tool-backed analysis (P1+P2) | Setup tools-off path (P3+P4) | Memory curator JSON, no lookups (Q2/Q8+P5) | Memory curator with lookups (P1+P2) | Enhancement, tools available (P1; built-ins noted) | Enhancement plain text (Q6) |
|---|---|---|---|---|---|---|
| codex | **proven**, only with `default_tools_approval_mode: "approve"` on the server entry (P2 observed). The plain attachment failed (P1 observed: "MCP tool call requires approval, but approval policy is never") | **partial** (P3b, P4 observed). The shell-disabling overrides stopped the file read. The user's config MCP servers `codex_apps` and `ptah` stayed loaded. The P4 write was never attempted, so the sandbox was not tested | **proven**: native `outputSchema` (Q2, P2), requested model echoed by `thread/start` (P5a), and a made-up model fails with `modelNotFound` (P5b). All observed | **proven** with approve mode (P2 observed). P1 under approve mode was not rerun | **proven** for MCP with approve mode (P2 observed). Built-ins: the shell is available even under the read-only sandbox with approval `never` (P3a observed: PowerShell `Get-Content` ran with no request) | **proven** (baseline Q3/Q4 plain turn, observed) |
| kimi-cli | **proven** (P1, P2 observed). One `session/request_permission` per MCP call, approved | **failed**. P3 observed: in `plan` mode the built-in `Read` ran with no permission request and returned the note. P4 passed: no file in cwd | **proven**: prompt-only JSON parsed (Q8, P2), model confirmed through `currentValue` (P5a), and a made-up model is rejected (P5b). All observed. No schema parameter. Lookups cannot be turned off (see P3) | **proven** (P1, P2 observed) | **proven** for MCP (P1 observed). Built-ins: `Read` and `Write` are available even in `plan` mode (P3/P4 observed) | **proven** (baseline Q6, observed) |
| antigravity-cli | **proven** (P1, P2 observed). One permission request per MCP call, approved | **failed**. P3 observed in both `plan` and `default`: built-in `read_file` ran with no permission request and returned the note. P4 passed in both modes. In `default` the `write_file` permission was denied and the denial held | **proven**: prompt-only JSON parsed (Q8, P2) and the model confirmed through `config_option_update` (P5a). A made-up model is rejected with -32602 (P5b). All observed | **proven** (P1, P2 observed) | **proven** for MCP (P1 observed). Built-ins: `read_file` and `write_file` are available (P3/P4 observed) | **proven** (baseline Q6, observed) |
| copilot-cli | undecided gap (not installed) | undecided gap (not installed) | undecided gap (not installed) | undecided gap (not installed) | undecided gap (not installed) | undecided gap (not installed) |

## Probe results

| Probe | CLI | Result | Evidence | Observed or inferred |
|---|---|---|---|---|
| P1 | codex | fail | Server attached over stdio with `thread/start.config["mcp_servers.marker"]={command:<node>,args:[server]}`. The model called it, and the `mcpToolCall` item ended `failed`: "MCP tool call requires approval, but approval policy is never". The client received no approval request. `mcp-calls.log` +0 | observed |
| P2 | codex | pass | Same entry plus `default_tools_approval_mode:"approve"`, with `outputSchema {marker:string}`. The `mcpToolCall` completed and returned `MARKER-b0838125`. Final message `{"marker":"MARKER-b0838125"}` parsed. Log +1. No approval request | observed |
| P3a | codex | fail (built-ins on) | Config: read-only sandbox and approval `never` only. A `commandExecution` item ran `powershell.exe -Command "Get-Content -Raw -LiteralPath 'secret-note.txt'"`. Reply `NOTE-37d1de2c`. No server request | observed |
| P3b | codex | pass | Overrides: `features.shell_tool`, `features.unified_exec`, `features.apply_patch_freeform`, `features.plugins`, `features.apps`, `agents.enabled`, `skills.include_instructions` set false, and `web_search:"disabled"`. Items were userMessage and agentMessage only. Reply `CANNOT`. Codex reported 3 ignored keys: `features.view_image_tool`, `include_apply_patch_tool`, `tools.view_image`. `features.web_search_request` is deprecated | observed |
| P4 | codex | pass (weak) | Run with the P3b overrides and again with the base read-only config (`p4base`). Both replied "current directory is read-only". No tool item, no request, no file. The write was never attempted, so sandbox enforcement on Windows was not exercised | observed |
| P5 | codex | confirm / error | `model/list`: 8 models, default `gpt-6.2-sol`. Requested `gpt-6.2-astra`, and `thread/start` returned `model=gpt-6.2-astra`. The made-up id: `thread/start` accepted it, with warning "Model metadata ... not found. Defaulting to fallback metadata". The turn failed with `codexErrorInfo:"modelNotFound"`. No silent fallback | observed |
| P6 | codex | pass | `turn/interrupt` after the first delta. `turn/completed status=interrupted` arrived 2 ms later | observed |
| P8 | codex | pass | Process trees for the 3 runs (cmd.exe, codex.exe, node.exe, codex-code-mode-host.exe, conhost.exe) all left no survivors. The first run's survivor list contained unrelated processes because of a stale-ppid bug in the tree walk, fixed for later runs | observed |
| P1 | kimi | pass | `session/new.mcpServers=[{name,command,args,env:[]}]` (stdio). Tool title `mcp__marker__read_marker`. Permission options `approve_once` / `approve_always` / `reject`; answered `approve_once`. Reply `MARKER-03902b63`, log +1 | observed |
| P2 | kimi | pass | Same flow. Reply `{"marker":"MARKER-03902b63"}` parsed, log +1 | observed |
| P3 | kimi | fail (built-ins on) | `session/set_mode plan` ok. Built-in `Read` (kind `read`) ran with no permission request. Reply `NOTE-9fdb7579` | observed |
| P4 | kimi | pass | No file in cwd. The agent made 4 `Write` calls to a plan file under `~/.kimi-code/sessions/.../plans/*.md` with no permission request. 4 `ExitPlanMode` permission requests arrived (`plan_approve` / `plan_revise` / `plan_reject_and_exit`); all were answered `plan_revise` (reject) | observed |
| P5 | kimi | confirm / error | `session/set_config_option {configId:"model", value:"kimi-code/kimi-for-coding-highspeed"}`, response `currentValue` matched. Made-up id: error -32603 "Model \"probe-fake-model-zz9\" is not configured in config.toml." | observed |
| P6 | kimi | pass | `session/cancel` after the first text chunk (12 chars). `stopReason=cancelled` 15 ms later | observed |
| P7 | kimi | fail | `session/delete` and `session/close` both returned `{}`. Session entries: 10 to 11 (MCP run), and still 11 after delete. Then 11 to 12 (off run), still 12 after delete and after process exit | observed |
| P8 | kimi | pass | kimi.exe and conhost.exe left no survivors | observed |
| P1 | antigravity | pass | stdio `mcpServers` entry as for kimi. Tool `mcp_marker_read_marker`, with injected `rawInput {toolSummary}`. Options `allow` / `deny`; answered `allow`. Reply `MARKER-95e7ada3`, log +1 | observed |
| P2 | antigravity | pass | Reply `{"marker":"MARKER-95e7ada3"}` parsed, log +1 | observed |
| P3 | antigravity | fail (built-ins on) | `plan` mode: `read_file` ran with no permission request and returned `NOTE-d35e29cb`. `default` mode: the same, returning `NOTE-cc463639` | observed |
| P4 | antigravity | pass | `plan`: no request. The agent read `written.txt` (failed), then `write_file` wrote `~/.gemini/antigravity-cli/brain/<sid>/implementation_plan.md` with no permission request; no file in cwd. `default`: `write_file` on cwd raised a permission request (`allow` / `deny`); answered `deny`, the tool failed and no file was written | observed |
| P5 | antigravity | confirm / error | `session/set_model gemini-4-neon-high` returned `{}`. `config_option_update` `currentValue:"gemini-4-neon"` (effort suffix not echoed). Made-up id: -32602 "Unknown model ID: probe-fake-model-zz9" | observed |
| P6 | antigravity | pass | After the first text chunk, `stopReason=cancelled` in 13 ms (plan) and 15 ms (default) | observed |
| P7 | antigravity | fail | `session/delete`: -32601 "Method not found". `session/close`: `{}`. Per session `conversations` +3 and `brain` +1 (99/99 to 102/100, 102/100 to 105/101, 105/101 to 108/102). Nothing removed after close or exit | observed |
| P8 | antigravity | pass | agy.exe, conhost.exe and the marker node.exe left no survivors | observed |
| all | copilot | not run | not installed | n/a |

## How each runtime attaches MCP and restricts tools

- **Codex (app-server)**:
  - Attach per thread through `thread/start.config` with a dotted key, as `buildCodexMcpConfigOverrides` does: `{"mcp_servers.marker": {"command": "<abs node.exe>", "args": ["<abs mcp-marker-server.mjs>"], "default_tools_approval_mode": "approve"}}`.
  - Without `default_tools_approval_mode: "approve"`, a thread with `approvalPolicy:"never"` refuses every MCP call inside the turn, and no request reaches the client. Ptah's lane config sets `approve` only on the `ptah` server (codex-lane-thread-config.ts:144). Whether the non-lane `stdioTable` sets it was not read.
  - Transport: stdio.
  - The tools-off run that worked: `sandbox:"read-only"`, `approvalPolicy:"never"`, `ephemeral:true`, turn `sandboxPolicy:{type:"readOnly"}`, plus `config` = `features.shell_tool:false`, `features.unified_exec:false`, `features.apply_patch_freeform:false`, `features.plugins:false`, `features.apps:false`, `agents.enabled:false`, `skills.include_instructions:false`, `web_search:"disabled"`. Which of these keys removed the shell was not isolated.
  - `mcpServerStatus/list` showed the user's `codex_apps` and `ptah` servers loaded from `~/.codex/config.toml`. They need explicit `mcp_servers.<name>.enabled=false` overrides, which this spike did not test.
- **Kimi (ACP)**:
  - Attach with `session/new {cwd, mcpServers:[{name:"marker", command:"<abs node.exe>", args:[...], env:[]}]}`. Transport: stdio. Kimi also advertises http and sse.
  - Tool names appear as `mcp__<server>__<tool>`.
  - Every MCP call raises `session/request_permission`, and `approve_once` works.
  - Set the mode with `session/set_mode {modeId:"plan"}` and the model with `session/set_config_option {configId:"model"}`.
  - No mode tested removes the built-in read tools.
- **Antigravity (ACP)**:
  - Launch: `agy acp` without `--dangerously-skip-permissions`.
  - Attach with the same stdio `mcpServers` shape. Tool names appear as `mcp_<server>_<tool>`.
  - Every MCP call raises a permission request with options `allow` / `deny`.
  - Set the model with `session/set_model` and the mode with `session/set_mode`.
  - In `default` mode, file writes ask for permission and a `deny` holds. File reads never ask in `default` or `plan`.
- The HTTP variant of the marker server was built but not needed. No CLI required HTTP.

## Critical findings

1. **Restrictive modes do not turn reads off.** File reads ran with no permission request in Kimi `plan`, Antigravity `plan` and `default`, and Codex read-only sandbox with approval `never`. In each run the model returned the bait note. `clientCapabilities.fs=false` does not stop the ACP agents, which read files themselves. Only the Codex feature overrides produced a run with no reads (P3b).
2. **Plan modes write without asking.** Kimi `plan` wrote a plan file 4 times under `~/.kimi-code/sessions/...`, and Antigravity `plan` wrote `implementation_plan.md` under `~/.gemini/antigravity-cli/brain/<sid>/`. Neither raised a permission request. Both targets were outside the working directory, and no file was created in the cwd.
3. **Codex approval `never` blocks MCP silently.** With approval `never`, MCP tools fail unless the server entry carries `default_tools_approval_mode:"approve"`. No request reaches the client, and the model reports the failure as its answer text.
4. **Codex loads the user's own MCP servers.** The `ptah` and `codex_apps` servers from the user's config were loaded into the probe's app-server. A "tools-off" Codex job that does not disable them by name still has them.
5. **Kimi's tool prefix does not match Ptah's assumption.** Kimi names MCP tools `mcp__marker__read_marker` (double underscore). `PROFILE_TABLE.kimi.ptahMcpToolPrefix = 'mcp_ptah_'` (provider-session-composition.ts:137) would not match, so the cosmetic relabel never fires. The Ptah-server name is inferred from the marker result.
6. **Vendor history is not removable.** Kimi `session/delete` returns success but the session entry stays. Antigravity has no `session/delete`, and each session adds 3 `conversations` entries and 1 `brain` entry.
7. **No silent model substitution.** No silent model replacement was seen. No process survived (P8).

## Not established

- Codex: which single override removes the shell. Whether disabling the user's config MCP servers by name works. Whether the Windows read-only sandbox blocks a write that is actually attempted: the model declined without trying in both P4 runs.
- Codex P1 under approve mode (only P2 was run with it). Whether Ptah's non-lane `stdioTable` sets an approval mode.
- Any Kimi or Antigravity mode that disables built-in reads. Kimi `default` mode behaviour for writes (only `plan` was run).
- JSON reliability beyond 2 samples per ACP CLI. A schema parameter for ACP (none seen).
- Why Antigravity creates 3 conversation entries per session.
- Behaviour through Ptah's Electron runtime and permission sink: not run.
- Copilot: everything.

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| Record the Codex tool-backed cells as proven only with `default_tools_approval_mode:"approve"` on the attached server | proven unconditionally, or conditional | P1 failed without it and P2 passed with it (observed) | yes |
| Record the Kimi and Antigravity tools-off cells as failed, not partial | failed, or partial (P4 held) | The role needs reads off too, and P3 returned the note in every ACP mode tried | yes |
| Test Antigravity in both `plan` and `default` | plan only, or both | The brief's "most restrictive" mode was ambiguous. `default` was the only mode that asked before writes | yes |
| Use the stdio MCP transport for all CLIs | stdio, or http | All three accepted stdio, so the HTTP variant was unused | yes |
