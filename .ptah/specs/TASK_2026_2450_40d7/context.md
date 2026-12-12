# TASK_2026_2450_40d7 — closeTabs option for ptah_session_clear_finished

Type FEATURE, depth Partial. Plan > Implement > Verify. Parent: session 58074372. Sibling: TASK_2026_2449_e79d (canvas rail; do not edit libs/frontend/canvas).

## Design (mirrors the handoff "close predecessor" flow)
Backend `ptah_session_clear_finished { sessionIds?, closeTabs? }` -> namespace -> spawner clears the registry
(unchanged) -> when closeTabs: port `ChildTabCloser` (token CLI_AGENT_RUNTIME_TOKENS.CHILD_TAB_CLOSER, impl
`ChildTabCloseCoordinator` in rpc-handlers) broadcasts `agentSession:closeTabs` {requestId, tabs[{tabId,sessionId}]};
renderer closes each tab with the same guarded close, answers RPC `session:childTabsCloseResult`; coordinator merges
replies per tab (closed > skipped > not-open), times out unanswered tabs to not-open.

Shared contract (written by orchestrator, done): MESSAGE_TYPES.AGENT_SESSION_CLOSE_TABS, types in
libs/shared/src/lib/types/messages/agent-session.ts (CHILD_TAB_CLOSE_SKIP_REASONS, AgentSessionCloseTabsPayload,
AgentSessionCloseTabTarget, ChildTabCloseResult), RPC `session:childTabsCloseResult` in rpc.types.ts.

Renderer helper (owned here, reported to parent): chat-state `ChildTabCloseService.closeIfSafe(tabId, expectedSessionId | null,
options?: { extraBlocker?: (tab) => ChildTabCloseSkipReason | null }): Promise<ChildTabCloseResult>`.

## Decisions
- D1 closeTabs default false; false path output is byte-identical.
- D2 No tab for an id / no closer registered / no webview answered => `not-open`.
- D3 Close never prompts: a tab that would need confirmation (unsent draft, live turn, queued follow-up, background work,
  permission prompt, command-center) is skipped with a reason.
