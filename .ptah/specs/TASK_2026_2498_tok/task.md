# TASK_2026_2498 — Require a token from every MCP caller

Status: in_review
Branch: `fix/mcp-require-caller-token`
Worktree: `.claude-worktrees/fix-mcp-require-caller-token-2c2dfb9473b4`
Replaces: PR #1867 (closed without a merge; folder limits protect nothing from a
caller that already holds a token)
Evaluation: `small-fix-evaluation.md` in this folder (copied, read only)

## Scope

1. `MCP_LEGACY_UNTOKENED_READ_ONLY = false`. Every HTTP MCP caller needs a token.
2. `ptah_json_validate` moved from the read class to `file-mutation`. It
   overwrites the file it is given.
3. `ptah_harness_search_skills` and `ptah_harness_search_mcp_registry` moved to
   the `network` class, next to `ptah_web_search`.
4. An error log when the MCP server starts without a caller token registry, and
   when `authenticateWithoutRegistry` refuses for that reason.
5. The dead token-free Ptah MCP URL removed from `buildCodexLaneConfig`.
6. The two documentation pages rewritten, plus the port-conflict page.

No folder or path limit was added to any tool.

## Extra change: the lane token lifetime (breakage check)

A CLI lane token is issued once at spawn with a 4-hour TTL and is revoked on
every lane exit path. A lane that ran longer than 4 hours lost its credential
while it was still working. `lookup` now restarts the window of an `agent`
record on each successful use, with a hard ceiling of 24 hours from issue.

This gap is older than item 1 and item 1 does not make it worse: an expired
token is already refused today, because the caller presents a token and the
untokened grace path never applies to it.

## Breakage findings

| Caller | Token lifetime | Can it lose the token while running? |
| ------ | -------------- | ------------------------------------ |
| Chat session (Claude) | 7 days, re-issued every turn | No |
| Chat session (Codex host) | 7 days, re-issued every turn | No |
| Command Center child session | Same as its parent kind | No |
| Provider chat session (Cursor, OpenCode, Antigravity, Grok, Copilot, Kimi) | 7 days, issued once when the process opens | Only past 7 days of one open process |
| CLI lane, every vendor | 4 hours, issued once at spawn | Yes, before this change. Fixed here |
| Background Electron job | 4 hours, revoked when the job ends | Same window, same fix |
| One-shot query and cron job | 15 minutes, deliberate | Unchanged on purpose |
| `pi` lane | No token at all | Reaches no Ptah tool, before and after |

## Verification

- `npm run verify -- --related -p vscode-lm-tools,cli-agent-runtime`: pass.
- `npm run verify -- -t lint,typecheck -p vscode-lm-tools,cli-agent-runtime`: pass.
- Independent logic, security and style review before the push. The blocking
  finding (a wrong access level for Antigravity lanes in the documentation) and
  the security finding (no ceiling on the idle window) are both fixed.
- Live gate probe with the `curl` binary against a server built from this
  worktree, and live lane runs against each installed caller. See
  `live-test-results.md`.
