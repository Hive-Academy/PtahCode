# Antigravity lane transcript

## Report

An Antigravity (`agy`) lane seemed to use no Ptah tools, and its transcript grouped all
thinking at the top.

## Findings

- The lane had the `ptah_lane` MCP server and the lane policy, and it called Ptah tools.
  All 13 recent lanes with the server attached did. PR-review lanes run without it
  (`attachMcp: false`), so they make no Ptah calls.
- `agy` reports an MCP call as `MCP Tool <tool>` with kind `execute`. `presentTool` showed
  every `execute` as `Bash`, so a Ptah call became a `Bash` row with no command.
- `AgentMonitorTreeBuilderService` gave text and thinking the message start time, but gave
  tools their own time. All thinking sorted before the first tool.
- `toolUpdated` sends `tool_start` again with the same id. The builder added a second row.

## Fix

- Show an `agy` MCP call as `mcp__<server>__<tool>` (`ptah_lane` reads `ptah`).
- Order blocks by their first delta, then by arrival.
- Replace a tool row when its start is sent again.
- Start a new block after a tool call when the agent sends chunks without a message id
  (found in review).
