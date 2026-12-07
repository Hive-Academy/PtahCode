# TASK_2026_2411_9a3b — Context

## User request (verbatim intent)

Evaluate the Ptah task manager. Find ways to connect and customize external task sources and
APIs, starting with GitHub Issues and GitHub Projects, and make the design expandable to other
task-management apps (ClickUp, Jira, Plane, ...). **Do not lose the local file-based Markdown
task structure** (`.ptah/specs/<TASK_ID>/task.md` + sibling docs).

Problems the user names:

1. The local file-based system is hard to keep in sync with the UI and with instant changes
   across worktrees and file edits.
2. Skills, skill harvesting and workflows depend on those files, so any new source must keep the
   files matching to avoid drift.
3. Most task statuses and planned tasks are outdated: later changes and fixes retired them by
   design, but they still sit in the system.

## Type / depth

RESEARCH, Full. Phases: r1-internal, r2-external, r3-stale-audit (parallel) → synthesis →
report-review (cross-side document review) → completion.

## Baseline facts (orchestrator, 2026-12-06, main @ 2b97aebdf5)

- 509 task folders under `.ptah/specs`. Carrier `status:` counts: backlog 154, in_progress 12,
  in_review 191, done 67, cancelled 15, ready 0, blocked 0 (others unparsed/other values).
- Backend: `libs/backend/task-specs` (frontmatter, scanner, index service/store, writer, doctor,
  sweep, status overlay, git-task-folder-visibility), `libs/backend/task-end-hook` (close-out,
  PR reconcile, transition detector, SQLite store), `libs/backend/rpc-handlers/.../tasks-rpc.handlers.ts`.
- Frontend: `libs/frontend/tasks-ui` (tasks-store.service.ts 2.7k LOC, board/list/detail).
- Existing GitHub code: `libs/backend/review-github` (PR review adapters).
- ~34k LOC across the three task libs.

## CLI Lanes

- Preference source: no stored preference (ptah_memory_search found none) → default.
- Mode: enabled. Approval: lane-review.
- ptah_agent_list rows (2026-12-06 ~13:50 UTC):
  - codex cli — installed — AT LIMIT (Weekly, resets 2026-12-10 10:34 UTC)
  - copilot, cursor, pi — not installed
  - antigravity (Claude and GPT) — AT LIMIT (resets 2026-12-07 14:49 UTC)
  - antigravity (Gemini) — installed — unknown (2% weekly)
  - opencode — installed — no usage source
  - grok — installed — no usage source
  - kimi — installed — unknown (aged; 5h 27%, monthly 69%)
  - claude cli — disabled (installed)
  - Anubis Code — ptah-cli (anthropic-api) — available — limits not tracked

### Lane exhaustion this run

- grok (family grok) — r2-external agent 97ed66fa… failed at start: HTTP 402 "Grok Build usage
  balance exhausted" (stopReason usage-limit). Reset unknown → skip grok for the rest of this run.
  Fallback: antigravity (Gemini), other family, same capability.
