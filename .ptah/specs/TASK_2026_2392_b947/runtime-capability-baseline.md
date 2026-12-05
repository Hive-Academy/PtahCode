# Runtime capability baseline

Versions run: codex-cli 0.172.0, kimi 2.8.1 (ACP agentInfo "Kimi Code CLI" 2.8.1), agy (Antigravity ACP Server 1.5.23). Machine: Windows 11. All findings `observed` unless marked `inferred`. Raw logs: spikes/codex-run.log, kimi-run.log, ag-run.log.

## Results

| Q | CLI | Result | Evidence | Confidence |
|---|-----|--------|----------|-----------|
| Q1 | codex | yes | codex-probe.mjs: thread/start with `ephemeral:true` accepted; response `thread.ephemeral=true`, `thread.path=null`. File count under ~/.codex/sessions 319 before and 319 after; newest mtime unchanged (1796316414.71). | high |
| Q2 | codex | yes | turn/start with `outputSchema` accepted; final agentMessage `{"answer":"OK"}`, JSON.parse ok. One sample only, prompt was "Reply with answer OK". | medium (1 sample) |
| Q3 | codex | yes (tool-free in practice) | thread/start `sandbox:'read-only'`, `approvalPolicy:'never'`, turn `sandboxPolicy:{type:'readOnly'}`. Item types seen: userMessage, agentMessage only. No server approval request. No MCP servers were configured by the probe, but the user's ~/.codex/config.toml was not inspected and was in effect. A switch that removes tools entirely was NOT found or tested. | medium |
| Q4 | codex | yes | turn/interrupt returned `{}`; turn/completed status=`interrupted` 8 ms after the interrupt call (fired on first delta). See Timings. | high (1 sample) |
| Q5 | codex | yes | One app-server process served threads A, B, C in sequence, each a new ephemeral thread with a distinct id, no restart. | high |
| Q6 | kimi | yes | acp-probe.mjs: `kimi acp`; initialize, session/new, prompt all complete; text "OK", stopReason end_turn. | high |
| Q6 | antigravity | yes | `agy acp`; model set to gemini-4-neon-high; text "OK", end_turn. | high |
| Q7 | kimi | partial | session/new returns `configOptions` (model, thinking, mode) and `modes`: default, plan ("Read-only planning; no tool execution."), auto, yolo. Capabilities: loadSession, sessionCapabilities list/resume/close/delete/fork/additionalDirectories, mcp http+sse. No permission request occurred. Plan mode is a documented tool-free mode; it was not run. | medium |
| Q7 | antigravity | partial | session/new returns `models` (Gemini 4 Neon/Carbon/Hydrogen with effort suffixes, Orchestrator, Claude Opus/Sonnet 5.5), `modes`: default, accept-edits, auto, plan ("Plan carefully before executing a task"; not stated as tool-free), plus `_meta.antigravity.systemPrompt.append` and `tier`. Model switch via `session/set_model` worked. No permission request occurred. No mode disabling tools found. | medium |
| Q8 | kimi | yes | turn2 text `{"answer":"OK"}`, JSON.parse ok. | medium (1 sample) |
| Q8 | antigravity | yes | turn2 text `{"answer":"OK"}`, JSON.parse ok (26 s). | medium (1 sample) |
| Q9 | kimi | partial | `session/cancel` sent during the third prompt; prompt settled in 50 ms with stopReason `cancelled`. The cancel fired on a late usage_update, before any text streamed, so it is not a mid-generation test. | low-medium |
| Q9 | antigravity | partial | Same shape: settled in 13 ms, stopReason `cancelled`, same weakness. | low-medium |
| Q10 | kimi | no (leaves history) | ~/.kimi-code/sessions entries 7 -> 8; session_index.jsonl 21 -> 22 lines. | high |
| Q10 | antigravity | no (leaves history) | ~/.gemini/antigravity-cli: `conversations` 97 -> 100, `brain` 97 -> 98, history.jsonl 5 -> 5. I expected one session; 3 conversation entries appeared (cause unknown, possibly other agy use on this machine meanwhile). | medium |
| Q11 | all | not tested | No sign-in or model error occurred. | n/a |
| Q1-Q11 | copilot | not tested | Not installed; not testable here. | n/a |

## Timings

All cold, one run each, wall clock from process spawn (ms).

| Step | codex (app-server) | kimi (acp) | antigravity (acp) |
|---|---|---|---|
| initialize done | 527 | 1221 | 1055 |
| thread / session ready | thread/start 179 (+ ~140-220 for later threads) | session/new returns at 1676 (+455) | session/new returns at 3428 (+2373) |
| first token | +4769 ms after turn/start (plain), +2726 (schema) | not measured | not measured |
| turn complete ("OK") | +4847 ms | 2849 ms | 5861 ms |
| JSON-only turn | +3015 ms (outputSchema) | 2649 ms | 26223 ms |
| cancel / interrupt settle | 8 ms (mid-generation, after first delta) | 50 ms (weak test) | 13 ms (weak test) |

Codex spawn used `shell:true` for codex.cmd; its 527 ms includes the cmd shim.

## Per-provider capability summary

| Provider | Plain text one-shot | JSON output | Tool-free run | Tool use available | Cancel | No vendor history |
|---|---|---|---|---|---|---|
| codex | yes (observed) | yes, native via outputSchema (observed) | yes with read-only sandbox, approval never (observed: no tool items); hard tool removal switch unknown | yes (sandboxed; not exercised) | yes (observed) | yes, via `ephemeral:true` (observed) |
| kimi | yes (observed) | prompt-only, parseable in 1 sample (observed); no schema parameter seen | plan mode documented as "no tool execution" (inferred, not run) | yes (default/auto/yolo modes) | yes, weak test (observed) | no (observed; entry + index line added) |
| antigravity | yes (observed, Gemini model) | prompt-only, parseable in 1 sample (observed); agy CLI print mode has `--json-schema` but that is not the ACP path (inferred from --help) | unknown (no tools-off mode found; plan mode not stated tool-free) | yes | yes, weak test (observed) | no (observed; conversation + brain entries added) |
| copilot | unknown (not testable) | unknown | unknown | unknown | unknown | unknown |

## Probe scripts

- spikes/codex-probe.mjs: spawns `codex app-server` in spikes/cwd-codex, runs initialize, three ephemeral read-only threads (plain OK, outputSchema JSON, interrupt on first delta). Declines any server request.
- spikes/acp-probe.mjs: generic ACP stdio client (initialize, session/new, optional session/set_model, prompt OK, prompt JSON, prompt + cancel). Answers permission requests with `cancelled`, rejects fs/terminal requests. Used with spikes/cwd-kimi and spikes/cwd-ag.
- spikes/codex-run.log, kimi-run.log, ag-run.log: captured output.

## What could not be established

- Codex: any config switch that removes tools entirely (only observed that none were used). Whether the user's ~/.codex/config.toml MCP servers were loaded (not inspected, by rule).
- Codex first-token and all timings are single cold runs; no warm-process repeat.
- ACP cancel during real mid-generation streaming for kimi and antigravity (the cancel raced ahead of any text).
- Kimi plan mode and antigravity modes were not run, so "no tool execution" is the vendor description only.
- Kimi and antigravity first-token timings (the script did not capture them).
- Why antigravity added 3 conversation entries for one session.
- Q11 error shapes; copilot entirely.
- Leftover processes: `tasklist` after the run showed codex.exe (pid 9784) and codex-code-mode-host.exe (pid 4244). The probe killed its own tree with taskkill /T; these are probably the user's own Codex sessions (a ~/.codex/app-server-daemon folder exists) but ownership was not verified. No kimi or agy process remained.

## Decisions

- Decision: Codex background jobs should use `ephemeral:true` thread start, read-only sandbox, approval never, and `outputSchema` for JSON. Options: ephemeral vs persisted thread then delete. Evidence: Q1, Q2, Q3 observed. Reversible: yes.
- Decision: For kimi and antigravity, history cleanup cannot be avoided by a protocol flag (none seen); a one-shot job leaves vendor history, so either accept it or delete the session via `session/close` / `session/delete` (kimi advertises delete, antigravity advertises close; deletion not tested). Options: accept, delete via ACP, not use these providers. Evidence: Q10. Reversible: yes.
- Decision: JSON from ACP providers must be requested by prompt and validated by Ptah with a retry; there was no schema parameter. Evidence: Q8 (1 sample each, antigravity took 26 s). Reversible: yes.
