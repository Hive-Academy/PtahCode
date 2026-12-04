# TASK_2026_2393_bb40 — Restore retired v1 MCP servers in the Marketplace

## User request (parent session, 2026-12-03)

Follow-up #2 of the CLI lane MCP parity work (TASK_2026_2391_6671, PR #1644).

`McpIntentStore` reads a v1 `~/.ptah/mcp-installed.json` as `retired`
(`libs/backend/harness-sync/src/lib/sources/mcp-intent-store.ts:17-22`), so the user's installed
servers silently disappear. Implement:

- Show retired servers in the Marketplace Installed tab (Angular renderer) with a Restore action
  and a scope picker (global / workspace). Restore writes them into the v2 store in the chosen
  scope with the configs unchanged. No automatic re-enable.
- List retired servers as `retired` in the `ptah_harness_list_installed_mcp` MCP tool output.
- Typed RPC contracts between renderer and host (zod at the boundary), no direct Node/Electron
  APIs in the renderer. Unit tests for store, RPC handler and component.

The user's real `~/.ptah` files must not be modified. Use `PTAH_MCP_INTENT_PATH` or temp fixtures.

## Scope change (user decision, 2026-12-03)

At the escalated plan gate the user cancelled the Restore feature: "there is no old usage so far
so lets completely delete it" -> "All old-format support". The task is now: remove v1 MCP intent
support (type of work: removal / refactoring). Plan: `implementation-plan.md`; removals:
`parity-inventory.md`.

## Gate 0.1

- Type FEATURE, depth Full. Sequence: plan (+architecture in one document) -> document-review ->
  batch -> implement -> review -> tests -> visual-review -> completion.
- Preference source: parent task record (codex implementation lane preferred; lanes first-class).
- Lane mode: enabled. Approval mode: lane-review.
- ptah_agent_list: codex installed (weekly 5%), antigravity installed (limits unknown), grok
  installed (no usage source), kimi installed (limits unknown), claude/copilot disabled.

## Phases

| Phase | Executor | State |
|---|---|---|
| plan | orchestrator | done (Restore cancelled; removal plan) |
| document-review | codex lane | done for the cancelled plan only |
| implement | codex lane + orchestrator fixes | done |
| review | code-logic-reviewer subagent (claude family) | done, findings handled |
| visual-review (Electron) | orchestrator | done |
| completion (PR) | orchestrator | in progress |

## Setup notes

- Worktree `node_modules` is a symlink to `/home/amun/ptah-extension/node_modules` (verified).
