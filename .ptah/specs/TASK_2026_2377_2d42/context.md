# Context

## Request
Parent session asked for two items in this worktree:

1. Delete the `ptah_agent_wait` tool (HTTP) and `agent_wait` tool (stdio) completely. An
   earlier decision kept it as a deferred tool; the user now wants it removed because agents
   still load it with ToolSearch and poll with it.
2. Stop stale and impossible CLI lanes from polluting the notification channel:
   - refuse `permission: 'plan'` combined with declared `deliverables` at spawn time (or grant
     write access to exactly the declared deliverables),
   - surface a pre-flight resume refusal once, as a spawn-result error, not as a completion
     event,
   - give the coordinator a way to retire the pending notifications of a lane it stopped or
     superseded,
   - fix `resolveDeliverablePath` in `lane-completion-notifier.service.ts` double-joining a
     deliverable that already starts with `taskFolder`.

## Gate 0.1 — CLI lanes
`ptah_agent_list` shows `codex` installed with confirmed room (8% weekly). No stored lane
execution preference was found in memory. Default: `enabled` for independent sub-work; used
here only for the pre-push cross-family review (different vendor family than the
implementation, which is Claude/this session).

## Depth
REFACTORING, Full depth (2 unrelated libraries, 30+ touch points, existing tests to update,
new specs required). Flow: plan (inventory) -> implement (2 batches) -> review -> commit/push/PR.
No `design`/UI surface involved, so no Gate 1.7.

## Decision ladder for Item 1's open question (AskUserQuestion unavailable in this session)
The session contract disables `AskUserQuestion` and plan mode for this child session
("decide, note the assumption, and continue"). The parent's own task text names the removal
option "Recommended, matches the user's stated intent ('delete completely')" and the user's
original wording was "delete it completely". Decision: remove the `ptah_agent_wait` /
`agent_wait` MCP tool from both transports entirely. Point the one caller that loses a
capability (external HTTP callers with no pushed completion signal) at
`ptah_agent_status` / `ptah_agent_read` with the bounded re-check rule already in the
`agent-lanes` skill (at most 5 checks, >= 60 s apart). This assumption is reported to the
parent session for override. See `decisions.md` and `parity-inventory.md`.

## Batches
- Batch A (Item 1): `libs/backend/vscode-lm-tools`, `libs/backend/agent-sdk`, docs, skills —
  delete the tool surface.
- Batch B (Item 2): `libs/backend/cli-agent-runtime` (lane-completion-notifier,
  agent-process-manager, agent-spawn-args schema), `libs/backend/vscode-lm-tools` spawn args
  schema — lane-noise fixes.
Different libraries; run and verify independently, then one combined pre-push review.
