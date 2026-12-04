# Cross-provider Ptah tool adherence

## What the host can guarantee

1. The correct workspace and caller credential are bound to each Ptah MCP attachment.
2. Each runtime receives a provider-appropriate Ptah tool policy when that attachment is offered.
3. A catalog observation means the provider requested `tools/list` and the response contained a required Ptah tool. `initialize` means only that the MCP handshake completed. Server registration means neither.
4. A lane or chat reports whether catalog delivery was confirmed, unavailable, or not observable. A model's decision to call a tool is a separate behavior and must be measured from tool-call events.

The host cannot force a model to choose a tool after delivery. It can make the catalog available, give a clear instruction, and flag missing delivery or non-adherence instead of calling both “MCP attached.”

## Runtime inventory

| Surface | Current policy channel | Current catalog evidence | Work in this change |
| --- | --- | --- | --- |
| Claude SDK main chat | Full Ptah core prompt in SDK system prompt | Host registration; no per-caller `tools/list` observation | Existing policy retained; catalog telemetry remains open |
| Codex app-server main chat | Native system/developer prompt plus bounded MCP handshake | Host registration; no per-caller `tools/list` observation | Add explicit native policy only when host Ptah MCP attaches |
| ACP provider-session main chat | Native instructions plus short Ptah hint | Host registration; no per-caller `tools/list` observation | Add explicit native policy for coding profile only when host Ptah MCP attaches |
| Codex CLI lane | Developer instructions | `tools/list` gate, 15 s (commit 870da38dfa) | Existing gate retained |
| ACP CLI lanes: Antigravity, Grok, Kimi, Copilot | First task prompt | `initialize` gate, 15 s | Prefer `tools/list` gate when probe supports it; distinguish connected with unconfirmed catalog |
| Claude CLI lane | SDK system prompt | No first-turn catalog gate | Policy exists; provider timing and telemetry remain open |
| Cursor/OpenCode CLI lanes | Task/argv prompt | No first-turn catalog gate | Policy exists; startup timing remains open until installed live checks |
| Pi CLI lane | Prompt or system file | No MCP support | No MCP gate applies |

System CLI guidance currently resolves from the chat workspace, while a lane can request another `workingDirectory` (`agent-namespace.builder.ts:765-788`; `ptah-api-builder.service.ts:825-833`). Directly switching to the lane path would lose inherited guidance when the worktree has no saved enhanced-prompt state. A correct follow-up must distinguish an absent state from an explicitly disabled one, normalize the path, and test the real state store. The older Grok fixture row needs a same-build retest before assigning it to this path. The fixture's `parity_echo` install targeted Claude only (`codex-live-fixture/.ptah/live-parity-fixture/evidence.md:9-12`), so Grok's missing connector must be assessed separately.

## Remaining implementation gates

1. Add a caller-neutral catalog observation keyed by the actual main chat session, rather than the lane-only `_callerAgentId`. Bind it to the session credential and canonical workspace. Do not infer readiness from server port or `ensureRegisteredForSubagents()`.
2. Publish separate typed states for MCP configured, initialized, catalog confirmed, and tool call observed. Surface them in chat/lane completion diagnostics without tokens, URLs or raw logs. Apply the same state names across providers.
3. Determine when each vendor sends `tools/list`: before `thread/start`/`session/new`, after first prompt, or on demand. Wait before the first turn only where early listing is observed. A provider that lists on demand needs a truthful warning and a retry path, not a startup deadlock.
4. Resolve lane guidance by normalized workspace identity with explicit inheritance rules, then test against the persisted enhanced-prompt state store.
5. Test one actual Ptah read/search call, guidance marker, and workspace-only connector in fresh main chat and CLI lane sessions on the same Electron build. Pin and verify model selection. Keep sign-in failures, blank responses and unconfirmed catalogs distinct from confirmed MCP faults.

## Acceptance boundary for this change

The scoped code tests prove native instruction delivery and ACP lane catalog gating. They do not prove that every vendor accepts the instructions, refreshes a deferred catalog, or calls a Ptah tool in live chat. The active Ptah Dev app uses a fixed shared user-data path and single-instance lock (`apps/ptah-electron/src/main.ts:76-85`), so a new build cannot be launched alongside it for a valid same-build retest.
