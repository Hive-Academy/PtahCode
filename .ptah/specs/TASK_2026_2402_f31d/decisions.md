# Decisions

- Preflight: BUGFIX, Full depth, because prompt, adapter, and MCP boundaries may all contribute.
- Three read-only research lanes are pinned to Codex, Claude, and Grok to compare a passing catalog and the previously divergent Grok path. Antigravity remains blocked at sign-in; Kimi's prior blank result is not evidence of an MCP failure.
- Route `842e7b1f-6992-4d13-96ff-3b4a47865846` chose Codex `gpt-6-luna`, Claude lane-default, and Grok lane-default. These are explicit controls; the user requested CLI lanes.
- Source work is isolated in this task's worktree. Previous unmerged guidance and provider-parity branches are evidence, not automatically adopted changes.
