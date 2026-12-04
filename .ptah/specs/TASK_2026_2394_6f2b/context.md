# TASK_2026_2394_6f2b — Retire Smithery connector support

## User request (2026-12-03, via parent session 5055787b)
Follow-up #3 of TASK_2026_2391_6671 (merged PR #1644). Smithery has "completely changed", so
Ptah's integration is obsolete. Retire Smithery connector support everywhere: backend
(`libs/backend/cli-agent-runtime/src/lib/mcp-directory/smithery-*`, gateway connector source),
RPC contracts, settings/secret slots, renderer UI, docs, tests, telemetry.

Two phases, user gate between them:
- Phase A: parity inventory (`inventory.md`) — no code removal. Report to parent, wait.
- Phase B (after approval): remove → verify → independent review → commit → push → PR → CI.

## Worktree
`/home/amun/ptah-extension/.claude-worktrees/refactor-retire-smithery-509335e7319e`,
branch `refactor/retire-smithery` from origin/main @ 979b493b10. `node_modules` is a symlink to
`/home/amun/ptah-extension/node_modules` (verified).

## Classification
- Type REFACTORING, depth Full (180 tracked files outside `.ptah/`, 5+ projects, removal of a
  user-facing surface). Flow: architecture (inventory-only) → user gate (removal) → batch →
  implement → review → tests → completion.

## Gate 0.1
- Preference source: workspace memory search returned no hit; parent task TASK_2026_2391_6671
  recorded "lanes first-class, Codex implementation lane preferred". Lane mode: enabled.
- Approval mode: `user` for the inventory (it proposes removals; removals always go to the user).
- ptah_agent_list (2026-12-03): codex installed (confirmed room, weekly 5%), antigravity
  installed (unknown limits), grok installed, kimi installed (cli version unsupported),
  copilot/claude disabled, cursor/opencode/pi not installed.

## Scope census (git grep -i smithery, excluding .ptah/ and logs)
~181 files. Smithery-named files: 12 in cli-agent-runtime/mcp-directory (6 src + 5 spec + errors),
`settings-core/src/schema/smithery-schema.ts`, `frontend/marketplace/src/lib/smithery-surface.component.*`,
docs page `marketplace/smithery.md` + screenshot `marketplace-smithery.webp`.

## Phases
| Phase | Executor | State |
|---|---|---|
| inventory (backend slice) | general-purpose subagent | done (`inventory-backend.md`) |
| inventory (frontend + shared slice) | general-purpose subagent | done (`inventory-frontend.md`) |
| inventory (docs/e2e/apps/tools slice) | codex lane a0baee8c | done (`inventory-docs-apps.md`) |
| merged inventory | orchestrator | done (`inventory.md`) |
| user gate (removals, D0-D5) | user via parent | approved 2026-12-03 (decisions.md 7-8) |
| B1 backend + libs/shared + cleanup | backend-developer subagents (B1, R5 rpc-handlers, R6 vscode-lm-tools + scheduler) | code done; R5/R6 checks folded into the gate |
| B2 libs/frontend + webview e2e harness | frontend-developer subagents (B2, R1, R2a, R2b) | code done; R2a/R2b checks folded into the gate |
| host cleanup calls (Electron bootstrap, cli-engine withEngine) | orchestrator (session 2) | done |
| B3 apps/docs/tools | codex lane 77b9fa04 | done (`b3-report.md`, reviewed) |
| gate (inner loop + templates + live e2e) | orchestrator | done (lint/typecheck 35+16 tasks, related tests, typecheck-templates, live lane MCP parity 4/4 available lanes PASS) |
| independent review | codex lane c5f0f060 | done (`review-logic.md`; disposition `review-fixes.md`) |
| commit, PR, CI | orchestrator | in progress |
