# TASK_2026_2382_6da8 — Fix skill preview timeout and redesign Choose skills tables

## User request
Onboarding "Choose skills for your stack" page (`/onboarding/analyze/skills`): clicking Review /
"Install 11 skills and continue" shows `Could not preview skills. Try again.`. The whole skills UI
must be re-architected: no large skill cards; compact tables like the chat stats sidebar and the
dashboard UIs. The "No registry skill chosen" list and the long "Stack items" rejected-candidate
list are also too large.

## Root cause (evidence: ~/.config/Ptah/logs/Ptah Electron-2026-12-02.log:2267-2356)
- Renderer `ClaudeRpcService` default timeout is 30 s (`libs/frontend/core/src/lib/services/claude-rpc.service.ts:24`).
- `wizard:preview-skills-for-consent` (`libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1361`)
  stages each selected skill SEQUENTIALLY with `npx skills add` (`stageConsentSkill` :1445,
  `stageSkillsInstall` in `utils/skills-sh-cli.ts:227`, 120 s per-skill cap). 11 skills took 113-117 s.
- Log: click 13:21:16, renderer timeout 13:21:46, handler done 13:23:13 (117451 ms).
- `wizard:install-skills-with-consent` is also sequential and is called with the 30 s default from
  `analyze-skills.page.ts:1249` and `team-builder-run.coordinator.ts:808` — it would fail next.

## Execution
- Gate 0.1: no stored lane preference → lanes `enabled`. Approval mode: `lane-review`.
- `ptah_agent_list` (13:28): codex installed (confirmed room, weekly 4%), antigravity installed
  (Gemini room unconfirmed, Claude/GPT models weekly 100%), grok, kimi installed; copilot, claude disabled.
- Route id 978a135e-c8ab-4559-93f3-c7b9ab41a6dc.

## Phases
| Phase | Kind | Executor | State |
| --- | --- | --- | --- |
| A fix-impl | implement | codex lane d12e7257-752c-456e-a7b6-6dcd74172d72 | lane done (report: 166 focused tests pass, lib typechecks pass, eslint 0 errors; onboarding tsconfig.spec.json fails on untouched files, e.g. BigInt in libs/worker-protocol — confirm pre-existing on main). Uncommitted: 8 modified files + new libs/frontend/onboarding/src/lib/skill-consent-rpc-timeouts.ts. NEXT: orchestrator inner loop + cross-family (Claude) review, then commit |
| B inventory | architecture (inventory-only) | antigravity lane 2a72c9dc (failed) | NOT DONE — re-run on codex or architect subagent |

## Handoff notes (budget-monitor handoff)
- Antigravity lane failed at startup, no work done, not a limit: the toolbox build rejects
  `ptah_inspect` because the schema pattern `^(?!-)[A-Za-z0-9._/-]{1,200}$` (param `base`) uses a
  lookahead that Go regexp does not support. Skip antigravity for this run. File a separate bug
  for the Ptah MCP schema (ptah_inspect `ops[].base` pattern).
- First antigravity spawn (d2a2d290) was started with `permission: plan` by mistake; stopped.
- Remaining: wait for codex signal → read fix-impl-report.md → scoped inner loop
  (`npm run verify -- --related -p rpc-handlers,onboarding`, then `-t lint,typecheck`) →
  cross-family review (Claude subagent) → inventory → design + prototype → design review (CLI
  lane) → Gate 1.7 → ui-impl → review → visual review (Electron, dark+light) → commit/PR.
- Option: ship the timeout fix as its own PR first, so the user is unblocked quickly.
| C design + prototype | design | ui-ux-designer subagent | pending |
| D design review | document-review | CLI lane (opposite side) | pending |
| E ui-impl | implement | lane | pending |
| F review | review | different family | pending |
| G visual | visual-review | visual-reviewer subagent | pending |
