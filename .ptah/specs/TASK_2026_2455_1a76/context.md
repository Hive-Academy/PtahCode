# TASK_2026_2455_1a76 — Flag Command Center sessions and filter the Command Center list

Worktree: `/home/abdo/projects/PtahCode/.claude-worktrees/research-command-center-orchestrator-only-c5a66d3fea4c`
Branch: `research/command-center-orchestrator-only` (base `4ac417cf42`). Type FEATURE, depth Partial (known
requirements; plan reviewed cross-side before implementation). Host: Electron first.
Relates to: TASK_2026_2403_92eb (Command Center program), TASK_2026_2452_d902 (orchestrator-only role, branch
`feat/command-center-orchestrator-only`, owned by session cc-orchestrator-only).

## User request (2026-12-12, verbatim intent)

The Command Center orchestrator session was "closed" because the voice dock has a button that creates a new
session, and Command Center sessions have no clear flag or label and are not filtered in the Command Center.
The chat sidebar does not show the parent Command Center sessions, but it shows their child sessions.
Wanted:
1. Show Command Center sessions in the main chat sidebar like normal sessions, with a clear flag (badge).
2. The only filtering happens in the voice Command Center: it lists only parent Command Center sessions.
3. This session coordinates all `cc-` sessions (parent closed) to finish with PRs, and opens a PR for this work.

## Evidence (Explore run subagent:a250e63faf261e729)

- Electron "sidebar" is the canvas Rail (`libs/frontend/canvas/src/lib/canvas-rail/*`): one tile per adopted tab.
  Children get tiles because `AgentSessionAdoptionService.requestCanvasTile` calls `appState.requestCanvasTab`
  (`libs/frontend/chat/.../agent-session-adoption.service.ts:569`). `createCommandCenterTab`
  (`libs/frontend/chat-state/src/lib/tab-manager.service.ts:1143-1160`) and the coordinator
  (`libs/frontend/command-center/src/lib/model/session-coordinator.ts:194`, `:254`) never call it, so a Command
  Center tab made while the canvas is loaded never gets a tile. Its children do.
- No durable Command Center marker exists. Only `TabState.commandCenterOrigin` (`chat-types.ts:606-611`) and
  per-workspace localStorage records (`command-center-records.ts:26-39`).
- The Command Center start view calls `session:list` with no filter (`session-coordinator.ts:105-108`), so it lists
  every session.
- "+ New session" in the voice dock (`command-dock.component.ts:138-141`) and the start view
  (`command-center-start.component.ts:58-61`) call `newCommandCenter()` (`session-coordinator.ts:247-259`). It
  creates a second tab named "Command Center" and takes the single `activeTabId` record slot
  (`command-center-records.ts:119`). The old parent stays open but has no tile, no badge and no list entry.
- Session organization (SQLite, `libs/backend/session-organization/src/lib/session-organization.store.ts`,
  migration `0050_session_organization.ts`) already holds lineage (`parentSessionId`, `startedBy`) and reaches
  `ChatSessionSummary.organization` through `session:list` (`session-rpc.handlers.ts:711-749`).

## Coordination of cc- sessions (this session is coordinator since 2026-12-12)

| Session | Task / branch | State (last report) |
|---|---|---|
| cc-orchestrator-only | TASK_2026_2452_d902, `feat/command-center-orchestrator-only` | PR #1778 open, head `11fd7e83e6`, review APPROVED (3 rounds), CI running. Follow-up: header notice when Hands-on is refused while background work runs |
| cc-canvas | TASK_2026_2454_c4c3, `fix/command-center-canvas-status-tooltips` | PR #1776 open, head `cb8c2332cc`, CI pending. Issue 3 (atmospheric nodes + overlap, labels, provider fallback) on new branch `feat/command-center-atmospheric-nodes`, design first |
| (backlog) | TASK_2026_2456_c97d | header "idle" while owned work runs; no owner yet |
| voice spoken layer | `fix/command-center-voice-spoken-layer` | asked; no reply yet |
| clear-finished-close-tabs | `feat/clear-finished-close-tabs` | asked; no reply yet |
| session-rail-tree | TASK_2026_2449_e79d | not a cc- session; edits canvas-rail files (overlap note) |

## Gate 0.1

- Preference: none stored (`ptah_memory_search` returned no hits). Lanes `enabled`. Approval mode `lane-review`.
- `ptah_agent_list`: codex installed (confirmed room), claude installed, antigravity Claude/GPT at limit, kimi at
  limit, grok installed.
- Route `f98fb368-e808-4750-96c5-decb42bf6e23`: plan-review → codex; backend → codex; frontend → codex;
  review → claude lane (author family codex excluded).
