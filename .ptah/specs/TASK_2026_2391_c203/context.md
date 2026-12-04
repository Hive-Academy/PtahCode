# TASK_2026_2391_c203 — Bots phase 2a: bot-private memory ownership

## Program

Program definition: `TASK_2026_2261_63e3` (PR #1410). Phase 1: `TASK_2026_2274_eb79`
(PR #1433, merged 2026-12-02 as `00c3deeeac`).

| Phase | Task ID | PR | State |
|---|---|---|---|
| 1 — audit, record, manual editor | TASK_2026_2274_eb79 | #1433 | merged |
| 2a — bot-private memory ownership | TASK_2026_2391_c203 | — | in progress |
| 2b — conversation, run history, delegation | — | — | not started |
| 3a — schedules and catch-up | — | — | not started |
| 3b — gateway dispatch | — | — | not started |
| 4 — designer output, controlled transition | — | — | not started |

## Request

User (2026-12-03): "lets continue our work here" after the phase 1 status report that
recommended phase 2a next.

## Phase 2a scope (from the program definition, task-description.md lines 158-164)

Prerequisites: decision 1 and phase 1 audit/schema. Scope: ownership storage and migrations,
capture tagging, search filters, snapshots, compaction and delegated-result admission. Projects:
`persistence-sqlite`, `memory-contracts`, `memory-curator`, `shared`, `agent-sdk`; `cli-engine`
and `ptah-electron` for ownership-context wiring if needed.

Acceptance: focused storage/isolation fixtures use two bots and two workspaces. Prove that
capture, search, startup snapshots, compaction and admitted delegated results preserve
ownership and workspace filters. Missing owner context refuses private-memory access; omitted
roots do not widen recall. Pre-existing unowned memory is not silently assigned. Retain/purge
affects only the chosen bot's private data. Exercise the same port with Electron and CLI host
contexts. No bot execution surface is enabled before these checks pass.

User-selected decisions (2026-11-18): (1) user and workspace bots, workspace creation default,
bot-private memory default, workspace memory by explicit opt-in. (6) archive default plus hard
delete with independent retain/purge for memory and history.

## Classification

FEATURE, Full depth, no UI (no design gate). Flow: plan -> document-review -> architecture ->
document-review -> batch -> implement -> review -> tests -> completion.

## Gate 0.1 — lanes

- Preference source: memory `agent-lane-provider-preference` (prefer kimi or antigravity,
  exclude opencode). Lanes: `enabled`. Approval mode: `lane-review`.
- `ptah_agent_list` (2026-12-03): codex installed (confirmed room, weekly 2%); kimi installed
  (no usage source); antigravity installed (Claude/GPT weekly 100%, Gemini 9%); grok installed;
  opencode installed (excluded by preference); claude CLI disabled; Anubis Code - CC ptah-cli
  available; copilot, cursor, pi not installed.
- Route id `00679725-a5e5-43da-9b70-faca86c27c2e`. Roster: plan, architecture, batch,
  implement, tests, completion -> kimi; review -> codex. See decisions.md D2 for the override of
  the document authors.

## Worktree

`C:/projects/PtahCode/.claude-worktrees/bots-phase-2a`, branch `feat/bots-phase-2a` from
`main` at `8ade1eb8a6`. `node_modules` is a junction to the primary checkout.
