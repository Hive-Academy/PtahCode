# Handoff: provider follow-ups before the release

> This file lives on a **draft PR that must not be merged**. It is a pointer for a new
> machine. Close the draft PR (and delete its branch) once every item below is done.

Written 2026-12-10. Point the new machine's session at this PR and say
"continue from HANDOFF-provider-followups.md".

## 1. Set up the new machine

1. `git clone https://github.com/Hive-Academy/PtahCode.git && cd PtahCode && npm ci`
2. Sign in again: `gh auth login`, plus each provider CLI you use (Claude, Codex,
   Antigravity, ...). Do **not** copy token files, keyrings or API keys between machines.
3. Read `CLAUDE.md` (project) and your global `~/.claude/CLAUDE.md`. The rules that matter
   most here: one worktree per task from fresh `origin/main`, link `node_modules` into the
   worktree (junction on Windows, symlink elsewhere), memory-safe focused checks only,
   lanes never commit or push, commit in the foreground and push in the background.
4. Not transferred: worktrees, `.ptah/tmp` files, local Ptah memory/session history.
   Everything below is reconstructable from GitHub.

## 2. PRs from this session — DONE

Update 2026-12-10: both PRs below are **merged** (#1748 as `9a01dbe560`, #1749 as
`0d81dca081`); their worktrees and branches are deleted. Nothing to do here; the table is kept
for history. Start at section 3.

| PR | Issue | Branch | Head | State at handoff |
| --- | --- | --- | --- | --- |
| [#1748](https://github.com/Hive-Academy/PtahCode/pull/1748) | #1728 Codex API-key chat cost | `fix/codex-apikey-cost` | `c5f59a8512` | CI running; `test (shard 2/4)` failed on a runner `apt` error (`Unable to locate package ripgrep`), rerun it with `gh run rerun <run> --failed` once the run finishes. Review bot pending. |
| [#1749](https://github.com/Hive-Academy/PtahCode/pull/1749) | #1729 secondary-route model | `fix/secondary-route-model` | `8e98f0d592` | CI and review bot pending. The earlier `git-real-git (macos-latest)` failure looked like a flake; rerun if it recurs. Bot summary mentioned one finding "held locally" that was never published; check the new review. |

To work on one locally:
`git worktree add .claude-worktrees/<name> <branch>` (after `git fetch origin`), then link
`node_modules`.

Done when: CI green and the PtahCode Review comment shows no unresolved verified
Critical/Major findings. Then `gh pr merge <n> --merge --admin`. Clean up worktrees and
branches only after the user authorizes it.

## 3. Remaining issues, in order

Each one: new worktree on `fix/...` or `feat/...` from fresh `origin/main`, task folder,
delegate implementation to lanes/subagents, focused checks, PR, CI + review, merge.
Protocol rule for all four: official surfaces only (Claude Agent SDK/CLI, Codex App Server
JSON-RPC, advertised ACP methods, documented CLI flags and env vars). Never call private
endpoints; never read or copy another tool's token files or keyring.

### 3.1 #1731 — log the Claude route and settle the 1M beta (next)

- Log the effective route once per session build: named vs ambient account,
  `CLAUDE_CONFIG_DIR`, settingSources, betas.
- Say in the UI that the API-key route cannot use a named account
  (`gateMainSessionAccount`, `chat-slash-command-router.service.ts` ~161).
- Decide the 1M-context beta deliberately for both routes
  (`sdk-query-options-builder.ts` ~2436–2461 only sends it when authEnv carries a credential).
- Background research: `research-report.md` of TASK_2026_2430_7576 on branch
  `docs/api-key-harness-research`.

### 3.2 #1730 — show the active Codex sign-in mode on its card

- With a Codex API key saved, the OpenAI Codex card, the main-agent picker and Used By still
  say "OAuth". Show ChatGPT sign-in vs API key. Small; frontend + the billing mode already
  exposed by #1716/#1717 (and #1748's per-connection `account/read`).

### 3.3 #1732 — separate Gemini API and Codex API cards (after #1730)

- Cards next to the CLI connections, like "Claude API" next to "Claude (Subscription)".
- Not Anthropic-registry providers. Build over the native runtime and credential the key
  blocks already use (#1583): agy ACP `gemini-api-key` / `GEMINI_API_KEY`; Codex App Server
  `account/login/start` with `apiKey`. Reuse `billingMode`/`billingBasis`.
- Gemini first. Codex API card is a mode of the single Codex home until #1733 lands.

### 3.4 #1733 — multiple Codex accounts, one `CODEX_HOME` each (largest)

- One `CODEX_HOME` per account, signed in via App Server `account/login/start` only.
- Harness sync, usage probe and account reader must cover every home (`config.toml` each).
- Antigravity: probe first; its token may come from a shared OS keyring.
- Check vendor plan terms on multiple accounts before shipping.

## 4. Notes from this session

- Codex CLI lanes were failing at startup on 2026-12-10 ("Codex reported a runtime error",
  limit state "unsupported auth"). Re-check `ptah_agent_list`; Claude subagents worked.
- Untouched worktrees from other sessions existed on the old machine; nothing to recover.
