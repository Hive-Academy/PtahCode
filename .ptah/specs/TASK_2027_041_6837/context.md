# Context

## Problem

On 2027-01-01 a Codex plan went from 6 % to 76 % of its weekly limit in four
hours. Codex CLI lanes used about 1 % of that. Chat and child sessions used the
rest. About 30 % came from native Codex sub-agents that child sessions started,
and most of those started with a full copy of the parent history.

## Cause

`buildCodexThreadConfig` sends a compaction limit, a tool output limit and
`agents.enabled = false` for lanes only. For a chat or gateway thread it sends
only MCP servers. So a chat thread grows to the full context window of the
model, and the saved settings `compaction.threshold`, `compaction.enabled` and
`compaction.toolOutputBudgetTokens` have no effect on Codex chats.

## Change

- `codex-runtime`: a new open option `threadLimits` adds the three config keys
  to `thread/start` and `thread/resume` of a chat or gateway thread, also after
  the retry on the bundled executable.
- `agent-sdk`: the chat adapter passes the limits of the prepared open.
- `ptah-electron`: `resolveCodexChatThreadLimits` reads the limits from the
  compaction settings and finds out if the session is a child.

## Out of scope

- Delivery of lane and child results into a running turn (fewer status checks).
- A warning about plan use before many child sessions start.
- The sidebar that keeps showing ended child sessions.

## Acceptance

- A Codex chat without a saved size compacts at 127,500 tokens. A saved size
  wins. With compaction turned off, Ptah sends no size.
- One tool output is cut at the saved tool output size (default 2,500 tokens).
- A child session has no native sub-agents. A top-level chat keeps them.
- A thread from before this change still resumes.
