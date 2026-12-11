# TASK_2026_2432_0585 — P5b sibling worktrees

Program: TASK_2026_2412_64ac (phase 0, P5b). Plan, batches and acceptance live in the program folder on main:
`C:\projects\PtahCode\.ptah\specs\TASK_2026_2412_64ac\` — `implementation-plan.md` §15-17 (lines 671-780),
`batches.md` P5b.B1-B4 (lines 464-505), `task-description.md` §0f (lines 177-~200).

## Run setup (2026-12-09)

- Lanes: enabled (user request "run with cli lanes"). Approval: lane-review (plan already approved at Gate 2 in #1698).
- Cost: Claude weekly usage ~80% → implementation and reviews on non-Claude lanes; no Claude child sessions.
- ptah_agent_list: antigravity (Claude/GPT weekly 50%, Gemini weekly 59%), opencode, grok, codex (API key) installed,
  limits unknown; kimi monthly 100% (skip); claude cli disabled.
- Concurrency: at most 2 lanes machine-wide (13.9 GB machine; memory note), shared with TASK_2026_2433_642b (P4).

## Decisions

| # | Decision | Options | Evidence | Reversible |
|---|---|---|---|---|
| 1 | PI-3 → option (b): routed status writes call `writer.updateMetadata(root, id, { status }, { deferNotify: true })` and map `INVALID_PARAMS` → `WRITE_FAILED` like `updateStatus`; no new flag | (a) add opts to updateStatus / (b) / (c) rename | `task-writer.service.ts:1186-1212` (updateStatus delegates to updateMetadata), `:1257` (`deferNotify` exists) | yes |
| 2 | PI-5: `chore/task-hygiene-` exclusion lives in `sibling-task-reader.ts`, visibility service untouched | follow overlap row / component text | batches.md PI-5 | yes |
| 3 | No Claude child sessions: the coordinator drives both worktrees and lanes do the work | child session per phase | user cost constraint | yes |

## Batch acceptance

| Batch | Executor | Coordinator checks | State |
|---|---|---|---|
| P5b.B1+B2 | antigravity bac85bfd (claude-opus-5-5 via antigravity) | related tests task-specs/shared pass; rpc-handlers 388/388 pass (first run OOM, re-run with 6 GB heap); lint+typecheck task-specs, shared, rpc-handlers pass | accepted |
| P5b.B3 | antigravity 40b48ee1 | vscode-lm-tools related 2408 pass, 1 fail `code-namespace.nav.spec.ts` symlink test, which also fails on main (pre-existing, Windows symlink); lint+typecheck pass | accepted |
