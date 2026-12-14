# TASK_2026_2445_a719 — Claude CLI lane prompts under yolo

Type: BUGFIX. Depth: Partial. Branch: fix/claude-lane-yolo-inherit. Parent session: 58074372-7f41-47bc-b89a-05cb754b7367.

## Problem
Child orchestrators call `ptah_agent_spawn` with `permission: "auto-edit"`. The resolver
(`libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.ts`) lets that explicit
request win over a yolo parent. For Claude, `auto-edit` = SDK `acceptEdits` + `canUseTool`, so Bash
and most MCP calls prompt a human. The lane has no routable session id, so the prompt reaches an
unwatched panel and is denied on timeout.

## Gate 0.1 (lanes)
- Preference: lanes enabled (user instruction). Approval mode: `lane-review`.
- `ptah_agent_list` rows: codex confirmed room; claude, grok installed (limits unknown);
  antigravity Claude/GPT and kimi AT LIMIT.
- Implementers: codex lanes (family codex). Reviewer: claude family (different family).
- Lanes omit `permission` (inherit yolo).

## Batches
| Batch | Owner | Write set |
| --- | --- | --- |
| B1 resolver | codex lane | cli-lane-policy-resolver.ts (+ spec), call-site log if needed |
| B2 claude no-route policy | codex lane | claude-cli.adapter.ts (+ spec), DI deps, helper (new) |
| B3 guidance | codex lane | tool-description.builder.ts (+ spec), .claude/skills/agent-lanes/SKILL.md |

Write sets are file-disjoint.
