# TASK_2026_2452_d902 — Orchestrator-only Command Center (phase P3 of TASK_2026_2403_92eb)

Branch `feat/command-center-orchestrator-only`. Audit:
`.claude-worktrees/research-command-center-orchestrator-only-c5a66d3fea4c/.ptah/tmp/command-center-orchestrator-audit.md`.

## Problem
The Command Center main agent is an ordinary mainChat session with all tools. The persona is the
only control and it forbids nothing. Voice and typed text share one send path.

## Contract (done by the coordinator, `libs/shared/src/lib/types/rpc/rpc-chat.types.ts`)
- `ChatSessionRole = 'command-center'`; `sessionRole?` on `ChatStartParams` and `ChatContinueParams`.
- `sessionRoleEnforced?: boolean` on `ChatStartResult` and `ChatContinueResult`: set only when the
  request carried `sessionRole`; `false` = runtime cannot block tools (warn in UI).
- Hands-on: renderer omits `sessionRole`; backend restarts the live session when the role of a
  `chat:continue` differs from the role applied to the live session (idle session only).

## Lanes
| Lane | Scope | Executor |
|---|---|---|
| A backend | rpc schema, chat-session.service, agent-sdk builder deny list + PreToolUse gate, role-change restart, enforced flag, backend tests | codex |
| B renderer | chat-types, chat-state persona + tab flags, chat message-sender/session-loader/chat-view, command-center header Hands-on toggle + warning, renderer tests | codex |

## Phase table row (parent task)
P3 row in `.ptah/specs/TASK_2026_2403_92eb/context.md` is updated in this PR.
