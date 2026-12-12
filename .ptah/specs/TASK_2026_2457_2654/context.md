# TASK_2026_2457_2654 — Notice when Hands-on is refused during background work

Follow-up of TASK_2026_2452_d902 (PR #1778), review finding 3 (`code-logic-re-review.md`).

## Problem
`canRestartQuery` in `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts` refuses
the role-change restart while the orchestrator has live background work. The `chat:continue` result
then has no evidence, so the header shows Hands-on "On" while the query is still restricted. The
orchestrator refuses the edit and the user does not know why.

## Plan
- Backend: when `sessionRole` is absent and the applied role is `command-center` and the restart was
  refused, return `sessionRolePending: true` on the continue result (shared type).
- Renderer: show "Hands-on applies after background work ends" in the Command Center header and keep
  the toggle state consistent (retry on the next idle send).
- Tests: backend result flag; header notice.
