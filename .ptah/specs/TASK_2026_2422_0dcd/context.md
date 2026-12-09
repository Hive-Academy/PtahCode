# Context — TASK_2026_2422_0dcd

## User request (verbatim intent)

1. "Why don't we record other providers' stats same as Claude so we avoid time budget issues?"
2. "From where do we read all of those worktrees? How can we show them with paging or just
   numbers, no need for the whole list like that with paths."
3. User selected all three scopes: **Record all providers**, **Compact worktree list**,
   **Coverage hints** (mark dates before recording started; show when a source was cut short
   by its time budget).

Electron first. Renderer lives in `apps/ptah-extension-webview`; dashboard lib in
`libs/frontend/dashboard`.

## Findings from the orchestrator investigation (read-only, at main 0d34f742fb)

### Usage summary pipeline
- `libs/backend/usage-analytics/src/lib/usage-summary.service.ts` (`UsageAnalyticsService.summarize`)
  - Reads the SQLite usage record (`session_usage_turns` via `SessionStatsRepository`,
    `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts`) for the
    whole range, hour slices (lines ~195-265). Status for this is reported as sourceId
    `claude-ledger` with `coverageStart` = `first_captured_at_ms` and reason
    "Historical sessions were not backfilled; data starts ..." (line 262-265).
  - Then runs live file sources in parallel, each with `SOURCE_BUDGET_MS = 10_000` (line 19)
    plus 1 s grace: `codex.source.ts`, `grok.source.ts`, `kimi.source.ts`, `opencode.source.ts`
    under `libs/backend/usage-analytics/src/lib/sources/`. Antigravity source location to confirm
    (`libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.ts` exists).
  - Live rows that the ledger already holds are skipped (lines 326-358): Grok via
    `findWorkspaceGrokTurn`, Codex via `hasWorkspaceCodexRun`, Kimi via `hasWorkspaceKimiTurn`.
  - Time-budget overrun → status `partial` / `time-budget`; results under-count.
- Sources are workspace-scoped (`read(workspacePath, since, until, signal)`).

### What already writes the usage record
- `SqliteSessionUsageSink.recordUsage`
  (`libs/backend/persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.ts:88`).
  Producers enum: `sdk-owner`, `codex-checkpoint`, `cli-lane`, `provider-session`,
  `transcript-replay`; `source`: `live|replay|estimated`.
  So Ptah-launched runs of every provider are already recorded live.
- `UsageReconciliationService` (`libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts`)
  imports external logs into the record in the background with persisted cursors, byte/file
  budgets, idle timers. Collectors today: only `claude-jsonl` and `codex-rollout`
  (`ReconciliationCollector.sourceId`, line 17; `ReconciliationSources` lists only Claude/Codex roots).
- Gap: Grok, Kimi, OpenCode, Antigravity usage made outside Ptah is only ever read live at
  query time → subject to the 10 s budget and re-parsed on every page load.

### Repository usage / worktree list
- `SessionStatsRepository.getRepositoryUsageTotals` (session-stats-repository.ts:363-392):
  `SELECT DISTINCT worktree_path ... ORDER BY worktree_path` from `session_usage_turns`.
  `worktree_path` is stored per turn when recorded.
- `usage-summary.service.ts:286` caps at 1000 paths; contract
  `libs/shared/src/lib/types/rpc/rpc-analytics.types.ts:53` (`worktreePaths` max 1000).
- UI: `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.html:190-194`
  renders all paths. Screenshot showed 91 worktrees, including duplicates differing only in
  separator/case style (`C:/projects/PtahCode/.claude-worktrees/auto-lane-routing` vs
  `C:\projects\PtahCode\.claude-worktrees\auto-lane-routing`), and the repo header label is
  the raw git common dir `C:\projects\PtahCode\.git`.
- E2E design fixture: `apps/ptah-electron-e2e/src/design-preview/usage-dashboard.fixtures.ts:127,140`.

### Antigravity dated usage source (orchestrator research, resolves the plan's open question)
Verified on the developer machine (agy CLI, 2026-12-07):
- Per-conversation step log: `~/.gemini/antigravity-cli/brain/<conversationId>/.system_generated/logs/transcript_full.jsonl`.
  Model steps carry `{"step_index", "source":"MODEL", "type":"PLANNER_RESPONSE", "created_at":"<ISO UTC>",
  "model":"gemini-4-neon-high", "input_tokens", "cache_read_tokens", "output_tokens", ...}`.
  127 of 144 conversations contain token fields. Dedupe key candidate: `conversationId:step_index`.
  (Also `logs/chunks/transcript_full/0000000N.jsonl` chunk copies exist; read only one form.)
- Workspace attribution: SQLite `~/.gemini/antigravity-cli/conversation_summaries.db`, table
  `conversation_summaries(conversation_id PK, title, last_modified_time, workspace_uris, parent_conversation_id, ...)`.
  `history.jsonl` also has `{conversationId, display, timestamp, type, workspace}`.
- Titles: `annotations/<conversationId>.pbtxt` (`title:"..."`) or `conversation_summaries.title`.
So Antigravity is IN scope for import (not "unavailable"). Ptah lanes run agy too; dedupe
against `cli-lane` rows needs the lane's native conversation id.

### Coverage hints
- Backend already emits per-source statuses (`UsageSourceStatus`: status, reason,
  coverageStart). The daily chart shows empty days before capture began with no explanation.
