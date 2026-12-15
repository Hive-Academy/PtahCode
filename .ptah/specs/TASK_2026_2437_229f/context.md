# Context: TASK_2026_2437_229f — One provider id per connection (flatten anthropic)

- Issue: #1758 (closes). Hotfix: #1757. Handoff: #1753.
- Branch: `refactor/flatten-provider-id`. Worktree: `.claude-worktrees/refactor-flatten-provider-id-d2cb8f7a27a3`.
- Type: REFACTORING, depth Full (103 uses in 31 files + 216 literals; stored data keyed by `anthropic`).
- Parent session: 58074372-7f41-47bc-b89a-05cb754b7367 (coordinates #1730, #1731; #1732 and #1733 wait for the id decision).
- Product focus: Electron first. Memory-safe checks only (see CLAUDE.md).

## Problem

`ActiveProviderResolver.toActiveAuth` returns provider `anthropic` for auth method `apiKey` AND `claudeCli`.
The id alone cannot tell the credential. #1757 added `authScopeProviderId` and `explicitOneShotProviderId`
(agent-sdk) to derive the difference again. This task removes both.

## Phase flow (REFACTORING)

survey -> architecture -> document-review (cross-side) -> batch -> implement -> review -> tests -> completion

## Phase table

| Phase | State |
| --- | --- |
| survey (3 read-only agents) | running |
| architecture | pending |
| document-review | pending |
| batch + implement | pending |
| review (different family) | pending |
| PR + CI | pending |

## CLI Lanes

- Preference source: parent request (use lanes; codex confirmed room; claude, grok available; antigravity Claude/GPT and kimi AT LIMIT).
- Mode: enabled. Approval: lane-review (escalate removals/migration to the parent).
- ptah_agent_list rows: codex (room), claude (unknown), grok (unknown), antigravity Gemini (unknown), antigravity Claude/GPT (AT LIMIT), kimi (AT LIMIT).
