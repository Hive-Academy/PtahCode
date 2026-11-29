# Batches — TASK_2026_2355_0c89

All batches run in `D:\projects\PtahCode\.claude-worktrees\lane-mcp-attachment` on codex lanes (route 5096150c).
Write sets are disjoint. Lanes run focused checks only (no nx, no npm run verify), no commit, no push.

## Batch A — codex MCP URL uses the token's workspace root
Status: PENDING
Write set: `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/**` (adapter, profile, config builder, their specs).
Fix: `codex-app-server-lane.adapter.ts` keeps the canonical `cwd` for the process, but the Ptah MCP URL
(`codex-lane-profile.ts` ~166 and `codex-lane-config.builder.ts` ~142 if it builds a URL for the same lane)
uses the exact `options.workingDirectory` that `issueLaneMcpToken` bound. Add an explicit config field
(e.g. `mcpWorkspaceRoot`), fall back to `workingDirectory` when absent.
Tests: forward-slash `D:/x/y` spawn dir with canonical `D:\x\y` cwd -> URL carries `encodeURIComponent('D:/x/y')`,
process cwd stays canonical; no token -> no server (unchanged).

## Batch B — one correct cause and a real attachment status
Status: PENDING
Write set: `libs/shared/src/lib/types/agent-process.types.ts`; `cli-agent-runtime/.../agent-process-manager.service.ts`
(+ its MCP-attachment spec); `lane-completion-notifier.service.ts`, `lane-completion-envelope.ts` (+ specs);
`cli-adapters/provider-session/provider-session-lane-handle.ts` (+ spec) only if needed.
Fix: (1) a probe-recorded rejected attempt gives cause `rejected` (detail = reason, e.g. `forbidden`), not
`handshake-timeout`; `handshake-timeout` stays for no request / seen-but-not-initialize. (2) Add
`mcpAttachment?: 'attached' | 'not-attached' | 'not-configured'` on `AgentProcessInfo`; the manager sets it;
the envelope prints `MCP attachment: attached.` / `not attached (...)` / `not configured.`, and keeps
`status unavailable` only when the state is truly unknown. (3) A lane that expects MCP with a port but got no
credential is marked not attached with cause `no-credential` at spawn, not only at exit.

## Batch C — parent-offline completion gets a retry timer
Status: PENDING
Write set: `cli-agent-runtime/src/lib/cli-agents/parent-delivery/**` (drainer, envelope store, specs).
Fix: an entry marked `parent-offline` is re-checked on a bounded slow timer (e.g. 30-60 s), so a parent that becomes
active without an activity event still gets the completion. No busy loop; timer cleared on dispose; no double delivery.
