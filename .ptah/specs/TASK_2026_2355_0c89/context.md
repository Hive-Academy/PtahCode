# Context — TASK_2026_2355_0c89

Worktree: `D:\projects\PtahCode\.claude-worktrees\lane-mcp-attachment`, branch `fix/lane-mcp-attachment`.
Type BUGFIX, depth Partial. Flow: research (done by orchestrator + researcher subagent) -> batch -> implement -> review -> tests -> completion.
Related: GitHub issue #1526 (not read: GitHub network failure at research time).

## Gate 0.1
- Preference source: no stored lane preference found in memory (`ptah_memory_search`).
- Lane mode: enabled (capable lanes spawnable). Approval mode: lane-review (no document gates in BUGFIX).
- ptah_agent_list: codex installed (room), antigravity installed (unknown limit), opencode installed, grok AT LIMIT, Kimi Code available, claude disabled, copilot/cursor/pi not installed.
- Route 5096150c-1fcd-4ef7-bb05-7316e8a5ecc5: implement-codex -> codex; implement-status -> codex; review -> antigravity.

## Evidence (confirmed)
1. Codex 403: failed lanes got `workingDirectory: "D:/projects/PtahCode/.claude-worktrees/auto-lane-routing"` (log).
   `issueLaneMcpToken` binds `workspaceRoot` = that raw string (agent-process-manager.service.ts ~1536-1547).
   `cli-engine/src/lib/codex-lane-runtime-composition.ts:155` `canonical()` = `realpathSync` -> `D:\projects\...`;
   codex-app-server-lane.adapter.ts:398 passes it as `config.workingDirectory`; codex-lane-profile.ts:166 builds the
   MCP URL from it. `bindingMatchesUrl` (vscode-lm-tools mcp-core/mcp-caller-auth.types.ts:118) compares exact strings -> 403
   `callerForbiddenFailure` -> recorded `forbidden`.
   Control: repro lane 21fdb634 spawned with `D:\projects\PtahCode` (canonical) attached and delivered `ptah_agent_report` ("1 sent").
2. Cause label: agent-process-manager.service.ts:2102-2130 — the timeout handler always uses cause `handshake-timeout`,
   with detail `rejected:<reason>` when the probe recorded a rejected attempt. A 403 is a rejection, not a timeout.
3. Status unavailable: lane-completion-notifier.service.ts:1362-1364 prints `MCP attachment: status unavailable.` for
   every lane without a warning, including attached lanes (repro lane 21fdb634 proves it).
4. Antigravity: URL and token use the same raw directory (research report). Gap: `provider-session-lane-handle.ts`
   `awaitMcpAttachment` (~303-349) returns silently when no server is attached (no token), so no warning until exit.
5. Late push: parent-delivery-drainer.service.ts `drainOnce` (~268-276) calls `store.markWaiting` (`parent-offline`,
   no `nextRetryAt`) when `!adapter.isSessionActive(id)`; `scheduleNext` (~623-626) skips such rows. The entry waits for the
   next parent activity event.

Research report: `D:\projects\PtahCode\.ptah\tmp\lane-mcp-research.md`.
