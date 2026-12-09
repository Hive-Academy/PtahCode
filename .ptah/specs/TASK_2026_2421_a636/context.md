# TASK_2026_2421_a636 — Guided CLI install and login onboarding

## User request (2026-12-07)

Most users fall apart in the setup wizard / onboarding because Ptah relies on provider CLIs
(Claude Code, Codex, ...) being installed and logged in through the terminal. Users who only
used the desktop apps have never used these CLIs. Ptah should guide them: install the CLI for
them with a button, then ask them to just log in (`/login`), and show clearer, more detailed
status and instructions.

## Classification

- Type: FEATURE (route_decide model, confidence 0.62). Depth: Full (skill table; new UX across
  backend + renderer, 5+ files).
- Worktree: `.claude-worktrees/cli-onboarding-guide`, branch `feat/cli-onboarding-guide`, from
  `main` @ 7ceed6566c.

## Gate 0.1 — CLI lanes

- Preference source: memory `automatic-lane-routing-preference` (apply lanes automatically).
- Mode: `enabled`. Approval mode: `lane-review`.
- `ptah_agent_list` (14:17 UTC): codex AT LIMIT (weekly), antigravity Claude/GPT AT LIMIT,
  antigravity Gemini room unknown, kimi confirmed room, grok/opencode installed (no usage
  source), claude CLI disabled, Anubis Code (ptah-cli, Claude API) available.

## Current state (Explore map, subagent run a733ab0fe2ec7d187)

Provider onboarding lives in `libs/frontend/onboarding/src/lib/ready/` ("Get ready" pages,
Electron only) and the Settings provider wizard
(`libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.ts`), not in
`libs/frontend/setup-wizard`.

- Detection: RPC `agent:detectClis` → `CliDetectionService.refresh()`; Claude via
  `ClaudeCliDetector.findExecutable()`; ambient Claude login via RPC
  `provider:getAmbientClaudeStatus` (`claude auth status --json`, 60 s cache).
- Install: none. Copy-only commands in `libs/frontend/core/src/lib/services/claude-code-commands.ts`,
  `codex-commands.ts`, `connection-options.ts`; install modal
  `install-guide-modal.component.ts` ("open a terminal, paste, Re-check").
- Login: Claude ambient has no in-app login (user told to run `claude`). `ClaudeLoginConsole`
  (`claude auth login --claudeai`, Windows visible console) exists only for named accounts.
  Codex has a full in-app login (`CodexLoginService`, bundled binary, browser/device code).
- No embedded terminal (no xterm/node-pty). Electron `openTerminal` is a no-op.
- Settings wizard "not installed" state has no install help; its `claude-cli` "Open login"
  only shows text.
- Registry entries carry only `helpUrl`; install/login metadata is split across frontend
  constants and backend hint strings.
