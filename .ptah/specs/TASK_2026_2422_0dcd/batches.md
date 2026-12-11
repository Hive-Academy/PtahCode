# Batches - TASK_2026_2422_0dcd

Total tasks: 57 | Batches: 15 | Complete: 0/15

Worktree (every path below is absolute inside it):
`C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers`
Task folder: `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\.ptah\specs\TASK_2026_2422_0dcd`
Plan: `implementation-plan.md` (Gate 2 APPROVED, round 2; components 1-11). Requirements: `task-description.md`
(ACs 1.1-1.14, 2.1-2.10, 3.1-3.8). Parity: `parity-inventory.md`. Decisions: `decisions.md` (D1-D12).

## Lane policy (generic; copy into every executor brief)

- Work only inside the worktree above (`workingDirectory`). Edit only the batch's write set.
- CLI lanes do NOT run `npm run verify` or `nx`. Run only focused checks:
  `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`
  (cli-engine uses `jest.config.cjs`), `npx tsc --noEmit --project <tsconfig>`,
  `npx eslint <changed files>`.
- Never `git commit`, `git push`, or open a PR. The coordinating agent owns git.
- Never run `build`, `serve`, `dev`, `e2e` or `package` targets. Never run workspace-wide checks.
- Electron is the priority host (`apps/ptah-electron`; renderer `apps/ptah-extension-webview`). Keep
  provider CLI lanes, `platform-cli` and `cli-engine` working.
- Real code only: no TODO / PLACEHOLDER / STUB markers, empty bodies, mock data in production code,
  or logging in place of logic. Swallowed parse errors carry a `degradation-audit:` comment
  (pattern `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.ts:239`).
- Do not edit `batches.md`, `task.md` or any other task-folder file.
- When a parallel lane edits other files of the same Nx project, a `tsc` error in a file outside
  your write set is reported, not fixed.
- Report: each task with evidence, absolute paths of every created/modified file, how each listed
  risk was handled, the focused check output (tail), and actual lane token usage if available.

## Plan validation

Status: PASSED WITH RISKS

Checked on disk (worktree at `0d34f742fb`, clean except the task folder): every MODIFY file named by
the plan exists; `libs/backend/usage-analytics/src/lib/collectors/` does not exist (CREATE is right).
Plan "locate" placeholders resolved:
- Shared schema spec exists: `libs/shared/src/lib/types/rpc/rpc-analytics.types.spec.ts` (MODIFY).
- There is no `session-store-migrations.spec.ts`; migration upgrade tests live in
  `libs/backend/persistence-sqlite/src/lib/session-store/session-store.spec.ts` (`:151` upgrades a v7
  store) — S0012 tests go there.
- Cursor spec exists: `usage-cursor-repository.spec.ts` (MODIFY).
- `usage-vitals.cache.spec.ts` exists in `libs/frontend/chat/src/lib/services/vitals/` (MODIFY).
- `apps/ptah-electron/src/di/expected-resolvable.ts:176-180` lists `USAGE_RECONCILIATION_TRIGGER` and
  `USAGE_RECONCILIATION_SERVICE` — the `REFRESH` alias is added there (A-4 resolved: yes).
- `stacked-bar-chart.component` has no component spec; geometry spec exists.
- New repository types must also be exported from `libs/backend/persistence-sqlite/src/index.ts`
  (`:125-149` export block) — added to Batch 4's write set (plan omitted it).
- Nx project names (`project.json`): `@ptah-extension/shared`, `@ptah-extension/persistence-sqlite`,
  `@ptah-extension/usage-analytics`, `@ptah-extension/cli-engine`, `ptah-electron`,
  `@ptah-extension/dashboard`, `@ptah-extension/chat`, `ptah-extension-webview`, `ptah-electron-e2e`.
  `npm run verify -p` takes the short names used below (as in `scripts/verify.mjs:5`).

Contracts compared producer ↔ consumer:
- `ReconciliationCollector.sourceId` is `'claude-jsonl' | 'codex-rollout'`
  (`usage-reconciliation.service.ts:16-23`); discovery key `source: max(1)` (`:55`); `scanFile` byte
  accounting `:263`. Matches plan D-1/D-2. OK.
- `SessionUsageContribution` (`libs/backend/platform-core/src/interfaces/session-usage-sink.interface.ts:33`)
  already carries `producer:'transcript-replay'`, `nativeThreadId`, `source`, `billable`,
  `workspaceKey`, `worktreePath`, `coverageStartMs/EndMs`, `totalCostAuthority`. Cursor replay schema
  (`usage-cursor-repository.ts:38-54`) accepts the same; `source_id` of cursors has no CHECK
  constraint. OK — no platform-core change.
- `coverageRowSchema` is non-null integers (`session-stats-repository.ts:274-278`); the table columns
  are NOT NULL (`session-store-migrations.ts:95-99`); new live columns must be nullable and the
  reader must return `null` for replay-only rows (plan D-3/F1). Carried in Batch 3.
- `overlappingLiveUsageSql` (`:38-57`) and live-first ownership (`:593-598`) shapes match plan D-4.
- `UsageAnalyticsService` injects `SessionStatsRepository` optionally (`usage-summary.service.ts:39`)
  — same pattern for `REFRESH`. OK.

Assumptions:
- A-1 Antigravity ACP session id = `brain/<conversationId>` — verified (decisions.md D8).
- A-2 Kimi per-turn key — verified: `kimi.source.ts:174` builds
  `JSON.stringify([session.id, 'main', fact.key, fact.modelId])`; the collector derives
  `kimi:<sessionId>:<fact.key>:<modelId>` from the same `fact.key` (Batch 7).
- A-3 OpenCode `message.data.time.completed` marks settled rows — unverified: the zod schema
  (`opencode.source.ts:9`) is `.passthrough()` and only declares `time.created`. Task 8.2 checks the
  field on a fixture and settles by age (`time_created` older than 1 h) when `completed` is absent.
- A-4 `expected-resolvable.ts` lists reconciliation tokens — verified; Batch 12 adds `REFRESH`.
- A-5 Canonical provider ids `grok`, `kimi-cli`, `opencode`, `antigravity` — `EXTERNAL_SOURCE_IDS`
  (`usage-summary.service.ts:25`) confirms; Task 3.1 asserts `canonicalProviderSql` maps each.
- A-6 `provider-session` rows carry coverage windows — verified:
  `provider-session-usage-capture.ts:100-101` sets `coverageStartMs/EndMs`. No agent-sdk change.

| Risk | Severity | Mitigation |
| ---- | -------- | ---------- |
| `session-stats-repository.ts` (1160 lines) + spec (1258 lines) touched by 8 responsibilities | HIGH | Split into two sequential batches (3 then 4); never two writers at once |
| Replay-only coverage rows make `getWorkspaceCoverage` throw (F1) | HIGH | Task 3.2 returns `null` when either live column is NULL; Task 3.3 test |
| SQLite cursor rowid delta does not bound the pass byte budget (F2) | HIGH | Task 5.2 `consumedBytes` accounting; Task 5.4 test that fails on today's `:263` |
| Grok event key changes on rewrite (mtime fallback, F3; r2 implementer note) | MEDIUM | Task 6.3 key uses `prompt_id` else the line's ABSOLUTE file byte offset (never chunk-relative, never mtime); Task 6.5 fixture |
| Worktree totals blow the 24 s RPC (F4) | MEDIUM | Task 4.1 `signal` checks; Task 10.3 per-repository `takeBudget` |
| Legacy discovery key with `source: 1` stops loading after schema widening | MEDIUM | Task 5.1 bound = `collectors.length - 1`; Task 5.4 legacy-key test |
| Shared-schema `.strict()` breaks an older/newer peer | LOW | Additive optional fields only; Task 1.2/1.3 parse tests (old + new shape) |
| Parallel lanes in one Nx project see each other's half-written files in `tsc` | LOW | Lane policy: report, not fix, out-of-set errors; orchestrator runs project checks only after all lanes of that project finish |
| Collector-id leaks as `sourceId` (F6) | LOW | Single `IMPORT_STATUS_PROVIDER_IDS` table (Task 6.4), typed key; Task 10.5 mapping test |
| Antigravity `logs/chunks/**` copies double-count | MEDIUM | Task 9.2 reads only `transcript_full.jsonl`; Task 9.3 test |

Edge cases:
- Older summary without new fields renders today's output (AC 2.9, 3.7) — Tasks 1.2, 13.2, 13.4
- Missing provider root → `missing`/`no-local-history` info (AC 1.9) — Tasks 6.3, 7.2, 8.2, 9.2, 10.2
- Locked or driver-less OpenCode DB → `error`/`source-unreadable`, retried (AC 1.13) — Task 8.2
- Rewrite with same first line, new mtime → no duplicates — Tasks 6.5, 7.3
- Fingerprint change / `byteOffset > size` / `MAX(rowid) < byteOffset` → reset to 0 — Tasks 6.3, 8.2
- Conversation with no workspace, step without tokens → skipped and counted — Task 9.2
- Live-first and replay-first write orders both count once (AC 1.3) — Task 3.3
- `C:/a` vs `C:\A\` merged; POSIX case-distinct paths kept apart — Tasks 4.1, 13.1
- Page clamps when rows shrink (AC 2.6); capped list note (AC 2.7) — Task 14.1
- Handler signal aborted mid-loop → remaining repositories get the reason without a query — Task 10.3
- Unregistered `REFRESH` → summary works without refresh — Task 10.1
- `stop()` cancels a pending refresh timer — Task 5.2

## Decisions

- Batching strategy: two independent chains after Batch 1 — backend chain (Batches 2-12) and
  frontend chain (Batches 13-15). Options considered: (a) plan order 1-11 one component per batch;
  (b) split by the 6-file / 2-project cap with heavy-file sequencing. Chose (b): components 3, 6, 8
  and 10 exceed the cap or touch a >1000-line file with many tasks. Evidence: file sizes above,
  plan "Team-leader handoff" ordering. Reversible: yes (batch boundaries only).
- Collector ↔ table import cycle: collectors import `ImportCollectorId` from `collectors/index.ts`
  with `import type` only, so no runtime cycle; `index.ts` re-exports the three later collectors
  only in Batch 11, keeping Batches 7-9 file-disjoint. Reversible: yes.
- S0012 tests go into `session-store.spec.ts` (no migrations spec exists). Reversible: yes.

## Scheduling summary

| Batch | Name | Depends on | Parallel-safe with | Projects |
| ----- | ---- | ---------- | ------------------ | -------- |
| 1 | Shared analytics contract | none | — (runs alone, first) | shared, chat |
| 2 | Migration S0012 + cursor import status | 1 (ordering only) | 13 | persistence-sqlite |
| 3 | Repository A: dedupe + live coverage | 2 | 5, 13, 14 | persistence-sqlite |
| 4 | Repository B: worktree totals, import status read, Grok evidence | 3 | 6 | persistence-sqlite, usage-analytics |
| 5 | Reconciliation generalisation | 2 | 3, 13, 14 | usage-analytics |
| 6 | JSONL reader + Grok collector + collectors index | 5 | 4 | usage-analytics |
| 7 | Kimi collector | 6 | 8, 9 | usage-analytics |
| 8 | OpenCode collector | 6 | 7, 9 | usage-analytics |
| 9 | Antigravity collector | 6 | 7, 8 | usage-analytics |
| 10 | Usage summary changes | 4, 5, 6 | 7, 8, 9 | usage-analytics |
| 11 | usage-analytics DI registration | 7, 8, 9, 10 | — | usage-analytics |
| 12 | Host DI (Electron + CLI) | 11 | 15 | ptah-electron, cli-engine |
| 13 | Dashboard formatting + view-model | 1 | 2, 3, 5 | dashboard |
| 14 | Worktree list component + chart markers | 13 | 3, 5, any backend batch | dashboard |
| 15 | Dashboard component + design-preview fixture | 14 | any backend batch | dashboard, ptah-electron-e2e |

At most 3 lanes at once. Do not start an orchestrator `npm run verify` for a project while any
lane still edits files of that project.

Phases:
- Phase A "backend import + contract" = Batches 1-12. Phase review: code-logic + style (new public
  API: shared schema fields, `ImportCollector`, repository methods, tokens).
- Phase B "dashboard UI" = Batches 13-15. Phase review: code-logic + style (new public component)
  + visual (Electron design-preview, dark + light, against parity-inventory rows and the plan;
  no `prototype/` exists — before/after screenshots of the Usage dashboard required).

---

## Batch 1: Shared analytics contract — COMPLETE

- Accepted: commit 0b6c5588e8. `npm run verify -- --related -p shared,chat` exit 0;
  `-t lint,typecheck -p shared,chat` exit 0. Executor: backend-developer subagent
  (the antigravity lane failed with no output and no writes).
- Shape: contract
- Required skills: none
- Estimated weight (tokens): ~4,500 (read ~3,000 + write ~1,100, +10%)
- Actual weight (lane tokens): 82,472 (subagent)
- Write set:
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\shared\src\lib\types\rpc\rpc-analytics.types.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\shared\src\lib\types\rpc\rpc-analytics.types.spec.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\frontend\chat\src\lib\services\vitals\usage-vitals.cache.spec.ts`
- Read set:
  - `...\libs\shared\src\lib\types\rpc\rpc-analytics.types.ts:1-77` (whole file)
  - `...\libs\shared\src\lib\types\rpc\rpc-analytics.types.spec.ts` (whole)
  - `...\libs\frontend\chat\src\lib\services\vitals\usage-vitals.cache.ts:80-110` (parse at `:95`)
  - `...\libs\frontend\chat\src\lib\services\vitals\usage-vitals.cache.spec.ts` (whole)
  - Plan `implementation-plan.md` section "### 1. Analytics contract additions (shared)"
- Contract excerpts (today):
  ```ts
  const count = z.number().int().nonnegative().safe();
  export const UsageSourceStatusSchema = z.object({ sourceId: id,
    status: z.enum(['complete','partial','unavailable']), reason: z.string().max(500).optional(),
    scannedFiles: count.optional(), malformedRecords: count.optional(), coverageStart: day.optional(),
  }).strict();
  export const UsageRepositoryTotalsSchema = z.object({ repositoryId: z.string().min(1).max(4096),
    worktreePaths: z.array(z.string().min(1).max(4096)).max(1000),
    inputTokens: count.nullable(), outputTokens: count.nullable(), cacheReadTokens: count.nullable(),
    cacheWriteTokens: count.nullable(), knownCostMicroUsd: count.nullable(),
    hasUnknownTokens: z.boolean(), valuationPartialReason: z.string().max(500).optional(),
  }).strict();
  ```
  Required additions (all optional, `.strict()` kept):
  `UsageSourceStatusSchema` += `severity: z.enum(['actionable','info']).optional()`,
  `reasonCode: z.enum(['time-budget','fact-limit','importing','malformed-records','source-unreadable','no-local-history','no-dated-source','permanent-caveat','valuation-partial','source-failed']).optional()`.
  New exported `UsageWorktreeTotalsSchema = z.object({ path: z.string().min(1).max(4096), inputTokens: count, outputTokens: count, cacheReadTokens: count, cacheWriteTokens: count, knownCostMicroUsd: count.nullable(), hasUnknownTokens: z.boolean() }).strict()` + `UsageWorktreeTotals` type, and exported `UsageSourceReasonCode` / `UsageSourceSeverity` types.
  `UsageRepositoryTotalsSchema` += `worktrees: z.array(UsageWorktreeTotalsSchema).max(1000).optional()`,
  `worktreeCount: count.optional()`, `worktreeTotalsUnavailableReason: z.string().max(500).optional()`.
- Lane checks:
  - `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/types/rpc/rpc-analytics.types.spec.ts`
  - `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/vitals/usage-vitals.cache.spec.ts`
  - `npx tsc --noEmit --project libs/shared/tsconfig.lib.json`
  - `npx eslint <the three files>`
- Verify (orchestrator acceptance): `npm run verify -- --related -p shared,chat` then
  `npm run verify -- -t lint,typecheck -p shared,chat`
- Acceptance: an old-shape summary and status parse; a new-shape status (severity + reasonCode) and
  repository (worktrees, worktreeCount, worktreeTotalsUnavailableReason) parse; an unknown extra
  field is still rejected; `UsageVitalsCache` accepts a new-shape summary; new schema/types exported
  through the shared barrel that already exports `UsageRepositoryTotalsSchema`.
- Recommended executor: CLI lane, implement capability (TypeScript/zod); tier/effort per Gate 0.1 roster
- Parallel-safe: no (runs first, alone) | Execution mode: sequential
- Fallback order: other family same capability -> same family other provider/model -> subagent (backend-developer)
- Subagent reason: N/A
- Review family: Phase A review by a family different from the implementer
- Rationale: small contract batch both chains compile against; must land first.
- Tasks: 3 | Depends on: none
- Phase: A | Phase review: covered by Phase A review (code-logic + style)

### Task 1.1: Additive schema fields — IN_PROGRESS
- File: `...\libs\shared\src\lib\types\rpc\rpc-analytics.types.ts`
- Plan reference: implementation-plan.md component 1; D-7 (reason codes), D-8 (worktree totals)
- Pattern to follow: existing `count`, `.strict()` schemas in the same file
- Quality requirements: all new fields optional; no change to existing field types; export inferred types
- Validation notes: check the shared barrel (`libs/shared/src/index.ts` chain) already re-exports this module (`export *`); if it lists names explicitly, report it — do not widen the write set silently
- Implementation details: add enums, `UsageWorktreeTotalsSchema`, extend the two schemas.

### Task 1.2: Schema spec — IN_PROGRESS
- File: `...\libs\shared\src\lib\types\rpc\rpc-analytics.types.spec.ts`
- Depends on: Task 1.1
- Plan reference: component 1 verification seam
- Pattern to follow: existing cases in the same spec
- Quality requirements: old + new shapes parse; unknown field rejected; worktrees `.max(1000)` enforced; invalid `reasonCode` rejected
- Implementation details: table-driven `safeParse` cases.

### Task 1.3: Vitals cache new-shape parse test — IN_PROGRESS
- File: `...\libs\frontend\chat\src\lib\services\vitals\usage-vitals.cache.spec.ts`
- Depends on: Task 1.1
- Plan reference: component 1 integration (`usage-vitals.cache.ts:95`)
- Pattern to follow: existing summary fixtures in that spec
- Implementation details: one case feeding a summary with `severity`, `reasonCode`, `worktrees`, `worktreeCount` and asserting the cache accepts it.

### Batch 1 verification
- Three files modified with real assertions; lane checks pass; orchestrator inner loop passes.

---

## Batch 2: Migration S0012 + cursor import status — COMPLETE

- Accepted: commit 0a3197ec8b. verify --related and -t lint,typecheck -p persistence-sqlite exit 0.
  Executor: backend-developer subagent. Actual tokens: 121,103 (subagent).

- Shape: logic
- Required skills: none
- Estimated weight (tokens): ~13,000 (read ~11,500 + write ~1,500, +10%)
- Actual weight (lane tokens): pending
- Write set:
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\persistence-sqlite\src\lib\session-store\session-store-migrations.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\persistence-sqlite\src\lib\session-store\session-store.spec.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\persistence-sqlite\src\lib\session-store\usage-cursor-repository.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\persistence-sqlite\src\lib\session-store\usage-cursor-repository.spec.ts`
- Read set:
  - `...\session-store-migrations.ts:1-232` (table defs `:95-99` coverage, `:130-190` turns/cursors; list `:220-231`)
  - `...\session-store.spec.ts:100-190` (migration upgrade test pattern `:151-170`)
  - `...\usage-cursor-repository.ts:1-165` (discovery key methods `:113-130`, commit `:141-164`)
  - `...\usage-cursor-repository.spec.ts` (whole)
  - `...\session-stats-repository.ts:515-530` (workspace key expression `COALESCE(s.ledger_workspace_key, t.workspace_key)`)
  - Plan D-3, D-4 (legacy backfill), components 2 and 4
- Contract excerpts:
  - Table: `usage_import_status (source_id TEXT PRIMARY KEY, state TEXT NOT NULL CHECK (state IN ('importing','caught-up','missing','error')), window_start_ms INTEGER, first_pass_started_at_ms INTEGER, caught_up_at_ms INTEGER, last_pass_at_ms INTEGER, last_error TEXT, malformed_records INTEGER NOT NULL DEFAULT 0, skipped_records INTEGER NOT NULL DEFAULT 0, updated_at_ms INTEGER NOT NULL)`.
  - `ALTER TABLE session_usage_coverage ADD COLUMN live_first_captured_at_ms INTEGER` and `live_last_captured_at_ms INTEGER` (nullable).
  - Backfill live columns: `MIN/MAX(t.occurred_at_ms)` from `session_usage_turns t LEFT JOIN sessions s ON s.id = t.session_id WHERE t.source='live' AND t.billable=1 GROUP BY COALESCE(s.ledger_workspace_key, t.workspace_key)`; only update existing coverage rows (insert when missing is acceptable only if first/last NOT NULL columns are set to the same values).
  - Backfill `native_thread_id` for `producer='provider-session'` turns where NULL from `json_extract(sessions.detail_json,'$.providerSessionThread.nativeSessionId')` when `json_valid(detail_json)`.
  - Cursor repository new methods (consumed structurally by usage-analytics in Batch 5 — keep these exact names/shapes):
    ```ts
    export interface UsageImportStatus { sourceId: string; state: 'importing'|'caught-up'|'missing'|'error';
      windowStartMs: number|null; firstPassStartedAtMs: number|null; caughtUpAtMs: number|null;
      lastPassAtMs: number|null; lastError: string|null; malformedRecords: number; skippedRecords: number; updatedAtMs: number; }
    export type UsageImportStatusPatch = Partial<Omit<UsageImportStatus,'sourceId'|'updatedAtMs'>> & { state: UsageImportStatus['state'] };
    loadImportStatus(sourceId: string): Promise<UsageImportStatus | null>;
    saveImportStatus(sourceId: string, patch: UsageImportStatusPatch): Promise<void>; // upsert; window_start_ms written only when currently NULL; last_error capped at 500 chars
    ```
- Lane checks:
  - `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/session-store.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts`
  - `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json`
  - `npx eslint <the four files>`
- Verify (orchestrator acceptance): `npm run verify -- --related -p persistence-sqlite` then
  `npm run verify -- -t lint,typecheck -p persistence-sqlite`
- Acceptance: migration version 12 `S0012_usage_import_status` appended; fresh DB and upgraded v11 DB
  (seeded live + replay rows, provider-session row with native id only in `detail_json`) both reach
  v12 with correct backfills; `saveImportStatus` sets `window_start_ms` once and never moves it.
- Recommended executor: CLI lane, implement capability (SQLite/TypeScript)
- Parallel-safe: yes (with Batch 13; disjoint project) | Execution mode: sequential
- Fallback order: other family same capability -> same family other provider/model -> subagent (backend-developer)
- Subagent reason: N/A
- Review family: Phase A review, different family from implementer
- Rationale: schema and its first writer share a rollback boundary; one project.
- Tasks: 4 | Depends on: 1 (ordering only)
- Phase: A | Phase review: covered by Phase A review

### Task 2.1: Migration S0012 — PENDING
- File: `...\session-store-migrations.ts`
- Plan reference: component 2; D-3 (a)(b); D-4 legacy backfill; decisions.md D10
- Pattern to follow: `S0011_USAGE_COST_BASIS` entry `:231`
- Quality requirements: single migration in the existing transaction; parameter-free SQL literals only
- Validation notes: live columns nullable; existing columns untouched
- Implementation details: `{ version: 12, name: 'S0012_usage_import_status', sql: S0012_... }`.

### Task 2.2: Migration tests — PENDING
- File: `...\session-store.spec.ts`
- Depends on: Task 2.1
- Pattern to follow: `:151` "upgrades a populated version 7 session store" (apply migrations `<= 11`, seed, then open)
- Implementation details: fresh DB has the table/columns; upgraded v11 DB backfills live columns only from live billable rows (replay row ignored) and `native_thread_id` from `detail_json` (invalid JSON skipped).

### Task 2.3: Cursor repository import-status methods — PENDING
- File: `...\usage-cursor-repository.ts`
- Depends on: Task 2.1
- Pattern to follow: `loadDiscoveryKey`/`saveDiscoveryKey` and zod row parsing in the same file
- Quality requirements: zod-validated rows; parameterised SQL; `INSERT ... ON CONFLICT(source_id) DO UPDATE ... window_start_ms = COALESCE(usage_import_status.window_start_ms, excluded.window_start_ms)`; comment documenting `byteOffset` may be a rowid high-water mark
- Implementation details: export `UsageImportStatus`, `UsageImportStatusPatch` types; add both methods to the `UsageCursorRepository` interface too.

### Task 2.4: Cursor repository spec — PENDING
- File: `...\usage-cursor-repository.spec.ts`
- Depends on: Task 2.3
- Implementation details: load null → save importing → save caught-up with window → later save with an earlier window keeps the first; counts persisted; long error capped.

### Batch 2 verification
- Four files modified; lane checks pass; orchestrator inner loop passes.

---

## Batch 3: Repository A — dedupe identity and live coverage — COMPLETE

- Accepted: commit 98e9d80bcd (after one fix round: cursor spec + live columns in the
  workspace-key rewrite). verify --related and -t lint,typecheck -p persistence-sqlite exit 0.
  Executor: backend-developer subagent. Actual tokens: 137,057 + 157,602 (subagent).

- Shape: logic
- Required skills: none
- Estimated weight (tokens): ~38,000 (read ~33,600 for the repository + spec, write ~1,500, +10%)
- Actual weight (lane tokens): pending
- Write set:
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\persistence-sqlite\src\lib\session-store\session-stats-repository.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\persistence-sqlite\src\lib\session-store\session-stats-repository.spec.ts`
- Read set:
  - `...\session-stats-repository.ts:1-120` (alias/provider SQL `:16-62`), `:270-280` (coverage schema), `:429-700` (write path; live-first ownership `:588-610`, replay-first `:612-620`, coverage upsert `:678`), `:1060-1075` (`getWorkspaceCoverage`), `:880-950` (Kimi/Grok matcher precedent)
  - `...\session-stats-repository.spec.ts:1-80` (setup helper with `maxMigration` `:27`) and any existing overlap tests (grep `overlap`, `codex-checkpoint`)
  - `...\libs\backend\cli-agent-runtime\src\lib\...\lane-completion-outcome.ts:185-235` (cli-lane `sessionId = cliSessionId ?? runId`, eventKey `${runId}:${completedAt}`) — locate via search
  - Plan D-3, D-4; decisions.md D8, D10
- Contract excerpts:
  - Today `overlappingLiveUsageSql(replay)` (`:38-57`) has three identity clauses (codex native id, codex run id, same `session_id`). Add one OR clause, for `canonicalProviderSql(replay) IN ('grok','kimi-cli','opencode','antigravity')` (fixed literal list built like `ALIAS_WHEN_CLAUSES`) and `live.producer IN ('cli-lane','provider-session')`:
    `live.native_thread_id = ${replay}.native_thread_id OR (live.native_thread_id IS NULL AND live.session_id = ${replay}.native_thread_id)`; coverage-window guard `:55-56` still applies.
  - Live-first ownership (`:593-598`): for those four providers, ownership = `native_thread_id = ?` with `first.nativeThreadId ?? first.sessionId` (cli-lane) or `first.nativeThreadId` (provider-session; skip the update when null).
  - Coverage: upsert at `:678` additionally sets `live_first_captured_at_ms = MIN(existing, new)` / `live_last_captured_at_ms = MAX(...)` only when the row's `source = 'live'`; existing columns unchanged.
  - `getWorkspaceCoverage(workspaceKey): Promise<SessionUsageCoverage | null>` keeps its field names (`first_captured_at_ms`, `last_captured_at_ms`) but selects the live columns `WHERE workspace_key = ? AND live_first_captured_at_ms IS NOT NULL AND live_last_captured_at_ms IS NOT NULL`; no row → `null`.
- Lane checks:
  - `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts`
  - `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json`
  - `npx eslint <the two files>`
- Verify (orchestrator acceptance): `npm run verify -- --related -p persistence-sqlite` then
  `npm run verify -- -t lint,typecheck -p persistence-sqlite`
- Acceptance: for each of grok, kimi-cli, opencode, antigravity × {live-first, replay-first} × {cli-lane, provider-session}: facts, top sessions, session/message counts and repository totals count the turn once (AC 1.3); old Grok replay leaves live coverage unchanged (AC 1.6); replay-only coverage row → `getWorkspaceCoverage` returns `null` without throwing; existing Codex overlap tests unchanged.
- Recommended executor: CLI lane, implement capability (SQL-heavy TypeScript)
- Parallel-safe: yes (with Batches 5, 13, 14; disjoint projects) | Execution mode: sequential
- Fallback order: other family same capability -> same family other provider/model -> subagent (backend-developer)
- Subagent reason: N/A
- Review family: Phase A review, different family from implementer
- Rationale: hot aggregate; the heavy file gets its own batch; Batch 4 follows on the same file.
- Tasks: 3 | Depends on: 2
- Phase: A | Phase review: covered by Phase A review

### Task 3.1: Native-id overlap clause and live-first ownership — PENDING
- File: `...\session-stats-repository.ts`
- Plan reference: D-4; component 3 bullets 1-2
- Pattern to follow: `ALIAS_WHEN_CLAUSES` (`:16`), existing Codex clause (`:46-47`)
- Quality requirements: no user input in SQL; index on `native_thread_id` (`session-store-migrations.ts:162`) stays usable; no Antigravity workspace/time fallback (D8)
- Validation notes: assert `canonicalProviderSql` yields exactly `grok`, `kimi-cli`, `opencode`, `antigravity` for these providers (A-5)

### Task 3.2: Live-only coverage write and reader — PENDING
- File: `...\session-stats-repository.ts`
- Depends on: Task 3.1 (same file, sequential)
- Plan reference: D-3 (b); Revision F1
- Implementation details: coverage upsert extended; `getWorkspaceCoverage` per contract excerpt; `coverageRowSchema` unchanged.

### Task 3.3: Dedupe matrix and coverage tests — PENDING
- File: `...\session-stats-repository.spec.ts`
- Depends on: Tasks 3.1, 3.2
- Plan reference: component 3 verification seam
- Implementation details: parameterised `describe.each` over providers × write order × producer; replay rows use `sessionId = runId = nativeThreadId = <native id>`, `producer:'transcript-replay'`, `source:'replay'`.

### Batch 3 verification
- Two files modified; lane checks pass; orchestrator inner loop passes.

---

## Batch 4: Repository B — worktree totals, import status read, Grok cost evidence — COMPLETE

- Accepted: commit c4fd209a94. verify --related and -t lint,typecheck -p persistence-sqlite,usage-analytics exit 0.
  Executor: backend-developer subagent. Actual tokens: 146,645. Added worktree-path-key.ts (allowed by brief).

- Shape: logic
- Required skills: none
- Estimated weight (tokens): ~40,000 (read ~35,000, write ~2,000, +10%)
- Actual weight (lane tokens): pending
- Write set:
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\persistence-sqlite\src\lib\session-store\session-stats-repository.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\persistence-sqlite\src\lib\session-store\session-stats-repository.spec.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\persistence-sqlite\src\index.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\repository-usage.spec.ts`
- Read set:
  - `...\session-stats-repository.ts:355-405` (`getRepositoryUsageTotals`, `DISTINCT worktree_path` `:385`), `:905-950` (`findWorkspaceGrokTurn` shape), `:1060-1075`; helpers `overridesSql`, `analyticsInputSql`, `analyticsCostSql`, `billableAnalyticsUsageSql` (as used at `:372-381`)
  - `...\persistence-sqlite\src\index.ts:120-150`
  - `...\usage-analytics\src\lib\repository-usage.spec.ts` (whole; fixture `:6-17`, totals case `:44`)
  - `...\usage-cursor-repository.ts` `UsageImportStatus` type (from Batch 2)
  - Plan D-5, D-8; component 3 bullets 5-8
- Contract excerpts (new public methods, consumed by Batch 10):
  ```ts
  export function worktreePathKey(path: string): string; // ^[A-Za-z]: or \\ prefix → '\'→'/', lower-case, trim trailing '/'; else trim trailing '/' only
  getRepositoryWorktreeTotals(repositoryId: string, fromMs: number, untilMs: number,
    overrides: readonly AnalyticsUsageOverride[], signal?: AbortSignal)
    : Promise<{ total: number; rows: Array<{ path: string; inputTokens: number; outputTokens: number;
      cacheReadTokens: number; cacheWriteTokens: number; knownCostMicroUsd: number | null; hasUnknownTokens: boolean }> }>;
    // group by SQL key, path = MIN(worktree_path), ORDER BY knownCostMicroUsd IS NULL, knownCostMicroUsd DESC, tokens DESC, key LIMIT 1000; total = COUNT(DISTINCT key); throws an AbortError if signal aborted before or between the count and rows statements
  getUsageImportStatuses(): Promise<UsageImportStatus[]>;
  getGrokReplayCostEvidence(workspaceKey: string, fromMs: number, untilMs: number): Promise<...>;
    // per unpriced live Grok row: matched replay rows (D-4 native-id rule, inside live coverage window, any billable value) with tokens and provider-reported cost; LIMIT ANALYTICS_VALUATION_LIMIT
  ```
  `getRepositoryUsageTotals` de-duplicates `worktreePaths` by `worktreePathKey`. Export the new
  functions/types from `persistence-sqlite/src/index.ts` (and `UsageImportStatus`, `UsageImportStatusPatch` from the cursor module).
- Lane checks:
  - `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts`
  - `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/repository-usage.spec.ts`
  - `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json`
  - `npx eslint <the four files>`
- Verify (orchestrator acceptance): `npm run verify -- --related -p persistence-sqlite,usage-analytics` then
  `npm run verify -- -t lint,typecheck -p persistence-sqlite,usage-analytics`
- Acceptance: worktree totals counted once across write orders (AC 1.3); `C:/a` and `C:\A\` merge,
  POSIX `/a` vs `/A` stay apart; unpriced rows sort last; `total` reports the true count when >1000;
  pre-aborted signal throws; import statuses read back; Grok evidence returns replay cost for an
  unpriced live row; `repository-usage.spec.ts` fixture gains `session_usage_coverage` live columns and
  `usage_import_status` and asserts worktree totals + `worktreePaths` de-dup.
- Recommended executor: CLI lane, implement capability (SQL-heavy TypeScript)
- Parallel-safe: yes (with Batch 6; file-disjoint, but Batch 6 shares the usage-analytics project — lane policy on out-of-set tsc errors applies) | Execution mode: sequential
- Fallback order: other family same capability -> same family other provider/model -> subagent (backend-developer)
- Subagent reason: N/A
- Review family: Phase A review, different family from implementer
- Rationale: second pass on the heavy file, kept separate from Batch 3 so only one writer touches it at a time.
- Tasks: 5 | Depends on: 3
- Phase: A | Phase review: covered by Phase A review

### Task 4.1: `worktreePathKey`, worktreePaths de-dup, `getRepositoryWorktreeTotals` — PENDING
- File: `...\session-stats-repository.ts`
- Plan reference: D-8; component 3; Revision F4
- Pattern to follow: `getRepositoryUsageTotals` `:363-392`
- Quality requirements: one `billableAnalyticsUsageSql` call per aggregate; the SQL `CASE` key expression built in one place next to the TS helper; parameterised

### Task 4.2: `getUsageImportStatuses` and `getGrokReplayCostEvidence` — PENDING
- File: `...\session-stats-repository.ts`
- Depends on: Task 4.1
- Plan reference: D-5, D-7; component 3
- Pattern to follow: `findWorkspaceGrokTurn` `:915-947`

### Task 4.3: Package exports — PENDING
- File: `...\libs\backend\persistence-sqlite\src\index.ts`
- Depends on: Tasks 4.1, 4.2
- Implementation details: add `worktreePathKey`, result types, `UsageImportStatus`, `UsageImportStatusPatch`.

### Task 4.4: Repository spec — PENDING
- File: `...\session-stats-repository.spec.ts`
- Depends on: Tasks 4.1, 4.2

### Task 4.5: `repository-usage.spec.ts` fixture and cases — PENDING
- File: `...\usage-analytics\src\lib\repository-usage.spec.ts`
- Depends on: Task 4.3
- Plan reference: component 3 verification seam (Revision F7)

### Batch 4 verification
- Four files modified; lane checks pass; orchestrator inner loop passes.

---

## Batch 5: Reconciliation generalisation — COMPLETE

- Accepted: commit f24ad53483. Same verify run as Batch 4, exit 0. Executor: backend-developer subagent.
  Actual tokens: 137,657.

- Shape: logic
- Required skills: none
- Estimated weight (tokens): ~9,000 (read ~7,500, write ~1,500, +10%)
- Actual weight (lane tokens): pending
- Write set:
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\usage-reconciliation.service.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\usage-reconciliation.spec.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\index.ts`
- Read set:
  - `...\usage-reconciliation.service.ts:1-279` (whole)
  - `...\usage-reconciliation.spec.ts` (whole)
  - `...\usage-cursor-repository.ts` import-status types from Batch 2 (`UsageImportStatus`, `UsageImportStatusPatch`)
  - Plan D-1, D-2 (consumedBytes), D-6, component 5
- Contract excerpts:
  ```ts
  // today
  export interface ReconciliationCollector { readonly sourceId: 'claude-jsonl' | 'codex-rollout';
    collect(path, cursor, budgetBytes): Promise<{ events; next: ReconciliationCursor; more: boolean }>; }
  const discoveryKeySchema = z.object({ source: z.number().int().min(0).max(1), ... });
  bytes += Math.max(0, chunk.next.byteOffset - (cursor?.byteOffset ?? 0));   // :263
  ```
  New:
  ```ts
  export interface CollectResult { events: readonly SessionUsageContribution[]; next: ReconciliationCursor; more: boolean;
    consumedBytes?: number; malformed?: number; skipped?: number; }
  export interface ReconciliationCollector { readonly sourceId: string; collect(path: string, cursor: ReconciliationCursor | null, budgetBytes: number): Promise<CollectResult>; }
  export interface ImportCollector extends ReconciliationCollector {
    listRoots(): Promise<readonly string[]>; listFiles(root: string, startAfter?: string): AsyncIterable<string>; }
  ReconciliationCursorStore += loadImportStatus?(sourceId): Promise<UsageImportStatus|null>; saveImportStatus?(sourceId, patch): Promise<void>;
    // structural copies of the Batch 2 shapes (usage-analytics must not import the type from persistence if not already a dependency — check imports; a local structural type is acceptable)
  USAGE_RECONCILIATION_TOKENS += IMPORT_COLLECTORS: Symbol.for('UsageReconciliationImportCollectors'), REFRESH: Symbol.for('UsageReconciliationRefresh')
  constructor(..., @inject(USAGE_RECONCILIATION_TOKENS.IMPORT_COLLECTORS, { isOptional: true }) imports?: readonly ImportCollector[])
  collectors = [claude, codex, ...(imports ?? [])]; discovery `source` max = collectors.length - 1
  bytes += chunk.consumedBytes ?? Math.max(0, chunk.next.byteOffset - (cursor?.byteOffset ?? 0));
  requestRefresh(): void  // not running and last pass ended >= REFRESH_MIN_INTERVAL_MS (60_000) ago → unref'd setTimeout(0) → requestPass(); else no-op; stop() clears it
  ```
  Import status bookkeeping (only for import collectors): first observation → `importing` with
  `firstPassStartedAtMs`; on full-cycle completion (`discoveryKey = null`, `:248`) each collector
  without error/pending file → `caught-up` (first time: `windowStartMs = firstPassStartedAtMs - 90 days` (`IMPORT_HORIZON_MS`)); missing roots → `missing`; errored → `error` with short reason (≤500 chars, no paths beyond provider root); malformed/skipped accumulated.
- Lane checks:
  - `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/usage-reconciliation.spec.ts`
  - `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json`
  - `npx eslint <the three files>`
- Verify (orchestrator acceptance): `npm run verify -- --related -p usage-analytics` then
  `npm run verify -- -t lint,typecheck -p usage-analytics`
- Acceptance: persisted legacy discovery key with `source: 1` still loads; appended collector
  processed after Codex; SQLite-style fake collector (small rowid delta, large `consumedBytes`) stops
  the pass at `PASS_BYTE_BUDGET` with a pending discovery key (test fails against today's `:263`);
  AC 3.5 lifecycle (no row → importing → caught-up with window → later cycle keeps window);
  refresh rate limit; restart resumes from committed cursor (AC 1.11); `stop()` cancels refresh timer;
  existing tests unchanged; `ImportCollector`, `CollectResult` exported from `src/index.ts`.
- Recommended executor: CLI lane, implement capability (TypeScript, async scheduling)
- Parallel-safe: yes (with Batches 3, 13, 14; disjoint projects) | Execution mode: sequential
- Fallback order: other family same capability -> same family other provider/model -> subagent (backend-developer)
- Subagent reason: N/A
- Review family: Phase A review, different family from implementer
- Rationale: defines the `ImportCollector` contract the collectors (6-9) compile against.
- Tasks: 4 | Depends on: 2
- Phase: A | Phase review: covered by Phase A review

### Task 5.1: Collector interface, tokens, ordering, discovery bound — PENDING
- File: `...\usage-reconciliation.service.ts`
- Plan reference: D-1; component 5
- Validation notes: agent-sdk / cli-agent-runtime collectors (narrow `sourceId` literal) stay assignable — do not edit them; keep `ReconciliationSources` unchanged; import collectors use their own `listRoots/listFiles`

### Task 5.2: Byte accounting, import status bookkeeping, `requestRefresh` — PENDING
- File: `...\usage-reconciliation.service.ts`
- Depends on: Task 5.1
- Plan reference: D-2 (F2), D-3 (a), D-6
- Quality requirements: per-pass budgets unchanged (`:47-54`); `yieldImmediate` between units; per-root error isolation (`:242-245`)

### Task 5.3: Barrel exports — PENDING
- File: `...\usage-analytics\src\index.ts`
- Depends on: Task 5.1

### Task 5.4: Reconciliation spec — PENDING
- File: `...\usage-reconciliation.spec.ts`
- Depends on: Tasks 5.1, 5.2

### Batch 5 verification
- Three files modified; lane checks pass; orchestrator inner loop passes.

---

## Batch 6: JSONL reader, Grok collector, collectors index — COMPLETE

- Accepted: commit 57e8bc98b6. verify --related and -t lint,typecheck -p usage-analytics exit 0.
  Executor: backend-developer subagent. Actual tokens: 134,633.

- Shape: logic
- Required skills: none
- Estimated weight (tokens): ~9,000 (read ~6,500, write ~2,500, +10%)
- Actual weight (lane tokens): pending
- Write set:
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\collectors\jsonl-chunk-reader.ts` (CREATE)
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\collectors\jsonl-chunk-reader.spec.ts` (CREATE)
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\collectors\grok-updates.collector.ts` (CREATE)
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\collectors\grok-updates.collector.spec.ts` (CREATE)
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\collectors\index.ts` (CREATE)
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\sources\grok.source.ts` (MODIFY)
- Read set:
  - `...\usage-analytics\src\lib\sources\grok.source.ts:1-92` (layout `:17-36`, parse `:44-80`, mtime fallback `:59`, live key `:72`)
  - `...\usage-analytics\src\lib\sources\grok.source.spec.ts` (must keep passing)
  - `...\libs\backend\cli-agent-runtime\src\lib\cli-agents\cli-adapters\codex\codex-rollout-usage.reader.ts:55-130,160-245` (cursor/fingerprint `:119-128`, replay event shape `:169-183`, chunk cap `:63-64,193-198`)
  - `...\usage-reconciliation.service.ts` `ImportCollector`, `CollectResult`, `ReconciliationCursor` (Batch 5)
  - Plan D-2, component 6
- Contract excerpts:
  - Collector output per event: `producer:'transcript-replay'`, `source:'replay'`, `sessionId = runId = nativeThreadId = <grok session dir name>`, `eventKey = grok:<session>:<prompt_id | "@" + ABSOLUTE line start byte offset in the file>:<model>` (never a timestamp, never a chunk-relative index — review-arch-r2 implementer note), `workspaceKey = worktreePath = decoded absolute cwd` (null → skip + count), `billable: true`, `totalCostAuthority:'provider-reported'` with `totalCostMicroUsd` when disk reports cost, else unpriced.
  - `collectors/index.ts`:
    ```ts
    export const IMPORT_STATUS_PROVIDER_IDS = { 'grok-updates': 'grok', 'kimi-wire': 'kimi-cli', 'opencode-db': 'opencode', 'antigravity-transcript': 'antigravity' } as const;
    export type ImportCollectorId = keyof typeof IMPORT_STATUS_PROVIDER_IDS;
    export { GrokUpdatesCollector } from './grok-updates.collector'; export { readJsonlChunk } from './jsonl-chunk-reader';
    ```
    Collectors type `sourceId` as `ImportCollectorId` via `import type` from `./index` (no runtime cycle).
- Lane checks:
  - `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/collectors/jsonl-chunk-reader.spec.ts libs/backend/usage-analytics/src/lib/collectors/grok-updates.collector.spec.ts libs/backend/usage-analytics/src/lib/sources/grok.source.spec.ts`
  - `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json`
  - `npx eslint <the six files>`
- Verify (orchestrator acceptance): `npm run verify -- --related -p usage-analytics` then
  `npm run verify -- -t lint,typecheck -p usage-analytics`
- Acceptance: reader yields lines with absolute start offsets, bounded by budget, discards oversized
  lines; Grok append → only new rows; rewrite with same first line and new mtime, records lacking
  `timestamp`, `_meta.agentTimestampMs` and `prompt_id` → identical keys, no mtime in keys; malformed
  lines counted; missing root → missing; live `GrokSource` output unchanged (its spec passes).
- Recommended executor: CLI lane, implement capability (Node fs, parsing)
- Parallel-safe: yes (with Batch 4; file-disjoint, same usage-analytics project) | Execution mode: sequential
- Fallback order: other family same capability -> same family other provider/model -> subagent (backend-developer)
- Subagent reason: N/A
- Review family: Phase A review, different family from implementer
- Rationale: shared reader and mapping table must exist before the other three collectors.
- Tasks: 5 | Depends on: 5
- Phase: A | Phase review: covered by Phase A review

### Task 6.1: JSONL chunk reader (+ spec) — PENDING
- Files: `collectors\jsonl-chunk-reader.ts`, `collectors\jsonl-chunk-reader.spec.ts`
- Pattern to follow: `codex-rollout-usage.reader.ts:63-64,119-128,193-198`
- Implementation details: read from `cursor.byteOffset` up to `budgetBytes`; yield `{ line, offset }` (absolute); stop at last complete line; fingerprint = sha256 of first line; reset to 0 on fingerprint mismatch or `byteOffset > size`.

### Task 6.2: Extract pure Grok parser — PENDING
- File: `sources\grok.source.ts`
- Plan reference: component 6 "Refactor parsing out ... into pure functions"
- Quality requirements: parser returns the record's own timestamp separately from the mtime fallback; live source keeps current behaviour (no duplicated parser)

### Task 6.3: `GrokUpdatesCollector` — PENDING
- File: `collectors\grok-updates.collector.ts`
- Depends on: Tasks 6.1, 6.2, 6.4
- Implementation details: roots `$GROK_HOME|~/.grok/sessions`; files `<encoded>/<session>/updates.jsonl` sorted, honouring `startAfter`; ENOENT/ENOTDIR → missing.

### Task 6.4: Collectors index and provider-id table — PENDING
- File: `collectors\index.ts`

### Task 6.5: Grok collector spec — PENDING
- File: `collectors\grok-updates.collector.spec.ts`
- Depends on: Task 6.3
- Implementation details: temp-dir fixtures; fake cursor store to prove no duplicates after commit.

### Batch 6 verification
- Five files created, one modified; lane checks pass; orchestrator inner loop passes.

---

## Batch 7: Kimi wire collector — COMPLETE

- Accepted: commit 43cdae624d. verify --related and -t lint,typecheck -p usage-analytics exit 0 (joint run with 8, 9).
  Executor: backend-developer subagent. Actual tokens: 128,060.

- Shape: logic
- Required skills: none
- Estimated weight (tokens): ~8,000
- Actual weight (lane tokens): pending
- Write set:
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\sources\kimi.source.ts` (MODIFY)
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\collectors\kimi-wire.collector.ts` (CREATE)
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\collectors\kimi-wire.collector.spec.ts` (CREATE)
- Read set:
  - `...\sources\kimi.source.ts:1-201` (index record `{sessionId, sessionDir, workDir}` `:17,26,116,151`; key `:174`)
  - `...\sources\kimi.source.spec.ts` (must keep passing)
  - `...\collectors\jsonl-chunk-reader.ts`, `...\collectors\index.ts`, `...\collectors\grok-updates.collector.ts` (pattern, Batch 6)
  - `...\usage-reconciliation.service.ts` `ImportCollector`/`CollectResult`
- Contract excerpts: `sourceId: 'kimi-wire'`; root `~/.kimi-code`; files from `session_index.jsonl`;
  file = `<sessionDir>/agents/main/wire.jsonl`; workspace = `workDir`; eventKey
  `kimi:<sessionId>:<fact.key>:<modelId>` (same `fact.key` as `kimi.source.ts:174`, A-2); replay row
  shape as Batch 6.
- Lane checks:
  - `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/collectors/kimi-wire.collector.spec.ts libs/backend/usage-analytics/src/lib/sources/kimi.source.spec.ts`
  - `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json`
  - `npx eslint <the three files>`
- Verify (orchestrator acceptance, after Batches 7-9 all return): `npm run verify -- --related -p usage-analytics` then `npm run verify -- -t lint,typecheck -p usage-analytics`
- Acceptance: append/rewrite idempotent; malformed counted; missing root → missing; session without `workDir` skipped and counted; live `KimiSource` spec passes.
- Recommended executor: CLI lane, implement capability
- Parallel-safe: yes (with Batches 8, 9, 10; file-disjoint; does not touch `collectors/index.ts`) | Execution mode: sequential
- Fallback order: other family same capability -> same family other provider/model -> subagent (backend-developer)
- Subagent reason: N/A
- Review family: Phase A review, different family from implementer
- Rationale: independent format, own parser extraction.
- Tasks: 3 | Depends on: 6
- Phase: A | Phase review: covered by Phase A review

### Task 7.1: Extract pure Kimi parser — PENDING
- File: `sources\kimi.source.ts`
- Quality requirements: live source behaviour unchanged; one parser shared

### Task 7.2: `KimiWireCollector` — PENDING
- File: `collectors\kimi-wire.collector.ts`
- Depends on: Task 7.1
- Pattern to follow: `grok-updates.collector.ts`

### Task 7.3: Kimi collector spec — PENDING
- File: `collectors\kimi-wire.collector.spec.ts`
- Depends on: Task 7.2

### Batch 7 verification
- One modified, two created; lane checks pass.

---

## Batch 8: OpenCode DB collector — COMPLETE

- Accepted: commit 3cf807844d. Same joint verify. Actual tokens: 122,658. Settling unverified on real data (local DB empty).

- Shape: logic
- Required skills: none
- Estimated weight (tokens): ~7,000
- Actual weight (lane tokens): pending
- Write set:
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\sources\opencode.source.ts` (MODIFY)
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\collectors\opencode-db.collector.ts` (CREATE)
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\collectors\opencode-db.collector.spec.ts` (CREATE)
- Read set:
  - `...\sources\opencode.source.ts:1-93` (schema `:9`, driver load `:33-34`, mapping `:44-81`)
  - `...\sources\opencode.source.spec.ts`
  - `...\collectors\index.ts`, `...\collectors\grok-updates.collector.ts` (pattern)
  - `...\usage-reconciliation.service.ts` `ImportCollector`/`CollectResult`
  - Plan D-2 SQLite paragraph
- Contract excerpts: `sourceId: 'opencode-db'`; one "file" = db path; cursor `byteOffset` = rowid
  high-water mark of a contiguous prefix of settled rows (has `time.completed`, or `time_created` older
  than 1 h); unsettled rows re-read next pass; fingerprint = id of lowest-rowid message; mismatch or
  `MAX(rowid) < byteOffset` → reset to 0; open `{ readonly: true, fileMustExist: true }`, closed in
  `finally`; page ≤ 500 rows; parameterised SQL; `consumedBytes = rows × 512`; eventKey
  `opencode:<message id>`; `revision` = completion time ms (monotonic); `sessionId = runId = nativeThreadId = message.session_id`; `modelId = provider/model`; reported cost only when > 0; DB open failure → throw `SourceUnreadableError` (exported from the collector file).
- Lane checks:
  - `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/collectors/opencode-db.collector.spec.ts libs/backend/usage-analytics/src/lib/sources/opencode.source.spec.ts`
  - `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json`
  - `npx eslint <the three files>`
- Verify (orchestrator acceptance, after Batches 7-9 all return): `npm run verify -- --related -p usage-analytics` then `npm run verify -- -t lint,typecheck -p usage-analytics`
- Acceptance: settled rows imported once; unsettled row picked up after it settles (upsert by revision); fingerprint change resets; locked/missing DB → `SourceUnreadableError`; missing file → missing; `consumedBytes` reported; live `OpenCodeSource` spec passes.
- Recommended executor: CLI lane, implement capability (better-sqlite3)
- Parallel-safe: yes (with Batches 7, 9, 10) | Execution mode: sequential
- Fallback order: other family same capability -> same family other provider/model -> subagent (backend-developer)
- Subagent reason: N/A
- Review family: Phase A review, different family from implementer
- Rationale: only SQLite-cursor collector; isolated rollback.
- Tasks: 3 | Depends on: 6
- Phase: A | Phase review: covered by Phase A review

### Task 8.1: Extract pure OpenCode row mapper — PENDING
- File: `sources\opencode.source.ts`

### Task 8.2: `OpenCodeDbCollector` — PENDING
- File: `collectors\opencode-db.collector.ts`
- Depends on: Task 8.1
- Validation notes: A-3 — confirm `time.completed` on a real-shape fixture row; if absent settle by age only and say so in the report. Spec tests skip when the native driver cannot load (pattern `session-store.spec.ts:48` `describeDb`).

### Task 8.3: OpenCode collector spec — PENDING
- File: `collectors\opencode-db.collector.spec.ts`
- Depends on: Task 8.2

### Batch 8 verification
- One modified, two created; lane checks pass.

---

## Batch 9: Antigravity transcript collector — COMPLETE

- Accepted: commit 48372543f8. Same joint verify. Actual tokens: 102,965. Key includes model; ~5.4k token-less
  MODEL steps count as skipped locally — Batch 10 must not surface skipped counts as a warning.

- Shape: logic
- Required skills: none
- Estimated weight (tokens): ~7,000
- Actual weight (lane tokens): pending
- Write set:
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\collectors\antigravity-workspace-map.ts` (CREATE)
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\collectors\antigravity-transcript.collector.ts` (CREATE)
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\collectors\antigravity-transcript.collector.spec.ts` (CREATE)
- Read set:
  - Task folder `context.md` (Antigravity on-disk layout section)
  - `...\collectors\jsonl-chunk-reader.ts`, `...\collectors\index.ts`, `...\collectors\grok-updates.collector.ts` (pattern)
  - `...\sources\opencode.source.ts:30-40` (read-only better-sqlite3 open pattern)
  - Plan D-2 (Antigravity), D-4, decisions.md D8
- Contract excerpts: `sourceId: 'antigravity-transcript'`; root `~/.gemini/antigravity-cli/brain`;
  files `<conversationId>/.system_generated/logs/transcript_full.jsonl` only — never `logs/chunks/**`;
  only `source:'MODEL'` steps with token fields; eventKey `agy:<conversationId>:<step_index>`;
  `sessionId = runId = nativeThreadId = conversationId`; workspace map from
  `conversation_summaries.db` (read-only, cached per pass keyed by file mtime, `workspace_uris` via
  `fileURLToPath`), fallback `history.jsonl` `{conversationId, workspace}`; no workspace → skip + count.
- Lane checks:
  - `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/collectors/antigravity-transcript.collector.spec.ts`
  - `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json`
  - `npx eslint <the three files>`
- Verify (orchestrator acceptance, after Batches 7-9 all return): `npm run verify -- --related -p usage-analytics` then `npm run verify -- -t lint,typecheck -p usage-analytics`
- Acceptance: chunk copies ignored; steps without tokens skipped and counted; no-workspace
  conversation skipped and counted; append/rewrite idempotent; missing root → missing; history.jsonl
  fallback used when the summaries DB is absent.
- Recommended executor: CLI lane, implement capability
- Parallel-safe: yes (with Batches 7, 8, 10) | Execution mode: sequential
- Fallback order: other family same capability -> same family other provider/model -> subagent (backend-developer)
- Subagent reason: N/A
- Review family: Phase A review, different family from implementer
- Rationale: new format with its own workspace map; no live source to refactor.
- Tasks: 3 | Depends on: 6
- Phase: A | Phase review: covered by Phase A review

### Task 9.1: Antigravity workspace map — PENDING
- File: `collectors\antigravity-workspace-map.ts`
### Task 9.2: `AntigravityTranscriptCollector` — PENDING
- File: `collectors\antigravity-transcript.collector.ts` | Depends on: Task 9.1
### Task 9.3: Antigravity collector spec — PENDING
- File: `collectors\antigravity-transcript.collector.spec.ts` | Depends on: Task 9.2

### Batch 9 verification
- Three files created; lane checks pass.

---

## Batch 10: Usage summary changes — COMPLETE

- Accepted: commit 06eeccb267. verify --related and -t lint,typecheck -p usage-analytics exit 0.
  Executor: backend-developer subagent. Actual tokens: 219,815. Note: claude-jsonl window start not used
  (no status row for indexes below FIRST_IMPORT_INDEX); findWorkspaceGrokTurn/hasWorkspaceKimiTurn now unused.

- Shape: logic
- Required skills: none
- Estimated weight (tokens): ~32,000 (read ~29,000 incl. 17.7k spec, write ~2,500, +10%)
- Actual weight (lane tokens): pending
- Write set:
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\usage-summary.service.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\usage-summary.service.spec.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\cli-session.source.ts`
- Read set:
  - `...\usage-summary.service.ts:1-612` (sources/ids `:19-44`, coverage `:117`, Grok pricing `:194,471-519`, `claude-ledger` statuses `:255-272`, repositories `:275-300`, live skip paths `:320-360`, `takeBudget` `:72-75`)
  - `...\usage-summary.service.spec.ts` (whole, for patterns)
  - `...\cli-session.source.ts:1-16`
  - `...\collectors\index.ts` (`IMPORT_STATUS_PROVIDER_IDS`) ; `...\usage-reconciliation.service.ts` (`REFRESH` token)
  - `...\persistence-sqlite\src\index.ts` new exports (Batch 4 method signatures)
  - `...\libs\shared\src\lib\types\rpc\rpc-analytics.types.ts` (Batch 1 fields)
  - Plan D-3 per-provider coverage, D-5, D-6, D-7, D-8; component 7; decisions.md D9, D11
- Contract excerpts:
  - D-7 status mapping (present mode): no row / `importing` → `partial`, `reasonCode:'importing'`, `severity:'actionable'`, `coverageStart` once known; `caught-up` → `complete` with `coverageStart` = window start day (with `malformed_records > 0` → `partial`, `malformed-records`, `malformedRecords`); `missing` → `unavailable`, `no-local-history`, `info`; `error` → `partial` when rows exist else `unavailable`, `source-unreadable`, `actionable`, reason from `last_error`. Emitted `sourceId` is always the provider id from `IMPORT_STATUS_PROVIDER_IDS`; unknown collector ids ignored. Import-status read failure → four providers `partial`, `source-failed`, `actionable`.
  - `claude-ledger`: `complete` when nothing actionable; caveat stays in `reason` with `reasonCode:'permanent-caveat'`, `severity:'info'` (D9); otherwise existing codes with `actionable`. `ollama-cloud`: `unavailable`, `no-dated-source`, `info`. Fallback mode: unchanged behaviour plus `severity`/`reasonCode` tagging.
  - Present-mode live sources = `[codex, CliSessionSource('ollama-cloud')]` (Codex keeps its live scan, D11). Remove present-mode `findWorkspaceGrokTurn`/`hasWorkspaceKimiTurn` skip paths; `priceLedgerGrokTurns` fed from `getGrokReplayCostEvidence`, keeping `coversGrokTurn` and the override shape.
  - Worktrees: inside the existing yield loop (`:289-293`) call `getRepositoryWorktreeTotals` under `takeBudget(WORKTREE_TOTALS_BUDGET_MS = 2_000)`; set `worktrees`, `worktreeCount`, or `worktreeTotalsUnavailableReason` ("worktree totals stopped after their time budget" / short error text); once the handler signal aborts, remaining repositories get the reason without a query.
  - `@inject(USAGE_RECONCILIATION_TOKENS.REFRESH, { isOptional: true }) refresh?: { requestRefresh(): void }`; call fire-and-forget at the start of `summarize`; never awaited.
- Lane checks:
  - `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts libs/backend/usage-analytics/src/lib/repository-usage.spec.ts libs/backend/usage-analytics/src/lib/review-lane-spend.spec.ts`
  - `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json`
  - `npx eslint <the three files>`
- Verify (orchestrator acceptance): `npm run verify -- --related -p usage-analytics` then
  `npm run verify -- -t lint,typecheck -p usage-analytics`
- Acceptance: present mode never constructs/reads Grok/Kimi/OpenCode/Antigravity live sources (fs
  spy, AC 1.2); status mapping table; `grok-updates` row emitted as `sourceId:'grok'`; unknown id not
  emitted; AC 3.5 importing lifecycle; AC 1.12 unpriced live Grok priced from replay evidence; AC 1.6
  (caught-up 90-day window with usage only on day 80 → no pre-coverage days; replay-only workspace
  keeps ledger facts, top sessions, counts); repository worktree fields; deadline/pre-aborted worktree
  query → `worktrees` absent, reason set, totals present; fallback mode unchanged; RPC within 24 s.
- Recommended executor: CLI lane, implement capability
- Parallel-safe: yes (with Batches 7, 8, 9; file-disjoint) | Execution mode: sequential
- Fallback order: other family same capability -> same family other provider/model -> subagent (backend-developer)
- Subagent reason: N/A
- Review family: Phase A review, different family from implementer
- Rationale: one heavy service + spec; needs repository methods (4), tokens (5) and table (6).
- Tasks: 6 | Depends on: 4, 5, 6
- Phase: A | Phase review: covered by Phase A review

### Task 10.1: Source list, REFRESH injection, refresh call — PENDING
- File: `usage-summary.service.ts`
### Task 10.2: Import-derived statuses and per-provider coverage — PENDING
- File: `usage-summary.service.ts` | Depends on: 10.1
### Task 10.3: Worktree totals with time budget — PENDING
- File: `usage-summary.service.ts` | Depends on: 10.1
### Task 10.4: Grok pricing from replay evidence; remove live skip paths; `claude-ledger`/ollama classification — PENDING
- File: `usage-summary.service.ts` | Depends on: 10.2
### Task 10.5: Summary spec — PENDING
- File: `usage-summary.service.spec.ts` | Depends on: 10.1-10.4
### Task 10.6: `CliSessionSource` Antigravity stub only for fallback — PENDING
- File: `cli-session.source.ts`
- Validation notes: keep `ollama-cloud` stub; Antigravity id remains only for fallback mode

### Batch 10 verification
- Three files modified; lane checks pass; orchestrator inner loop passes.

---

## Batch 11: usage-analytics DI registration — COMPLETE

- Accepted: commit 5ec7a6b09e. Executor: orchestrator (small registry edit). Checks: see Batch 12.

- Shape: logic
- Required skills: none
- Estimated weight (tokens): ~3,500
- Actual weight (lane tokens): pending
- Write set:
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\di\registration.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\di\registration.spec.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\collectors\index.ts`
- Read set: `...\di\registration.ts:1-14`, `...\di\registration.spec.ts:1-44`, `...\collectors\index.ts`, the four collector constructors, `...\usage-reconciliation.service.ts` tokens
- Contract excerpts: `container.register(USAGE_RECONCILIATION_TOKENS.IMPORT_COLLECTORS, { useFactory: () => [new GrokUpdatesCollector(), new KimiWireCollector(), new OpenCodeDbCollector(), new AntigravityTranscriptCollector()] })` (no host-specific dependency); `collectors/index.ts` adds re-exports of `KimiWireCollector`, `OpenCodeDbCollector`, `SourceUnreadableError`, `AntigravityTranscriptCollector`.
- Lane checks:
  - `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/di/registration.spec.ts`
  - `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json`
  - `npx eslint <the three files>`
- Verify (orchestrator acceptance): `npm run verify -- --related -p usage-analytics` then
  `npm run verify -- -t lint,typecheck -p usage-analytics`
- Acceptance: registration spec resolves `IMPORT_COLLECTORS` to four collectors with the four mapped ids; `UsageReconciliationService` resolves with them.
- Recommended executor: CLI lane, implement capability
- Parallel-safe: no (touches the shared collectors index) | Execution mode: sequential
- Fallback order: other family same capability -> same family other provider/model -> subagent (backend-developer)
- Subagent reason: N/A
- Review family: Phase A review, different family from implementer
- Rationale: registry edit after every collector exists.
- Tasks: 3 | Depends on: 7, 8, 9, 10
- Phase: A | Phase review: covered by Phase A review

### Task 11.1: Collectors index re-exports — PENDING (file `collectors\index.ts`)
### Task 11.2: Register `IMPORT_COLLECTORS` — PENDING (file `di\registration.ts`)
### Task 11.3: Registration spec — PENDING (file `di\registration.spec.ts`)

### Batch 11 verification
- Three files modified; lane checks pass.

---

## Batch 12: Host DI wiring (Electron + CLI) — COMPLETE

- Accepted: commit 2753a5054b. Executor: orchestrator. verify --related -p ptah-electron,cli-engine (90 + 279 tests)
  and -t lint,typecheck -p usage-analytics,ptah-electron,cli-engine exit 0 with NODE_OPTIONS=--max-old-space-size=6144.
  Default 2 GB heap OOMs for ptah-electron/cli-engine typecheck and Electron smoke spec; main also uses
  ~2.6 GB for the Electron typecheck (measured), so pre-existing.

- Shape: logic
- Required skills: none
- Estimated weight (tokens): ~9,000
- Actual weight (lane tokens): pending
- Write set:
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\apps\ptah-electron\src\di\phase-2-libraries.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\apps\ptah-electron\src\di\expected-resolvable.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\cli-engine\src\lib\container.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\cli-engine\src\lib\surface-composition.spec.ts`
- Read set: `...\phase-2-libraries.ts:295-320` (TRIGGER line `:317`), `...\expected-resolvable.ts:160-185`, `...\cli-engine\src\lib\container.ts:735-756` (TRIGGER line `:754`), `...\surface-composition.spec.ts:55-80`, `...\apps\ptah-electron\src\di\container.smoke.spec.ts` (how the list is consumed)
- Contract excerpts: add `container.register(USAGE_RECONCILIATION_TOKENS.REFRESH, { useToken: UsageReconciliationService });` next to each TRIGGER line; add `['USAGE_RECONCILIATION_REFRESH', USAGE_RECONCILIATION_TOKENS.REFRESH]` to `expected-resolvable.ts` (import the tokens from `@ptah-extension/usage-analytics`).
- Lane checks:
  - `npx jest --config libs/backend/cli-engine/jest.config.cjs --runInBand --coverage=false --runTestsByPath libs/backend/cli-engine/src/lib/surface-composition.spec.ts`
  - `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/container.smoke.spec.ts`
  - `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` and `npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json`
  - `npx eslint <the four files>`
- Verify (orchestrator acceptance): `npm run verify -- --related -p ptah-electron,cli-engine` then
  `npm run verify -- -t lint,typecheck -p ptah-electron,cli-engine`
- Acceptance: CLI host resolves `UsageAnalyticsService` and `REFRESH` resolves to the same
  `UsageReconciliationService` singleton; Electron smoke spec resolves the new token; no new Nx edge.
- Recommended executor: CLI lane, implement capability
- Parallel-safe: yes (with Batch 15) | Execution mode: sequential
- Fallback order: other family same capability -> same family other provider/model -> subagent (backend-developer)
- Subagent reason: N/A
- Review family: Phase A review, different family from implementer
- Rationale: host composition roots, two projects, one alias each.
- Tasks: 3 | Depends on: 11
- Phase: A (last batch) | Phase review: code-logic + style on Batches 1-12 combined diff

### Task 12.1: Electron REFRESH alias + expected-resolvable — PENDING (files `phase-2-libraries.ts`, `expected-resolvable.ts`)
### Task 12.2: CLI REFRESH alias — PENDING (file `container.ts`)
### Task 12.3: Surface composition spec — PENDING (file `surface-composition.spec.ts`)

### Batch 12 verification
- Four files modified; lane checks pass; orchestrator inner loop passes; then Phase A review due.

---

## Batch 13: Dashboard formatting and view-model — COMPLETE

- Accepted: commit 19b17782f7. verify --related and -t lint,typecheck -p dashboard exit 0.
  Executor: frontend-developer subagent. Actual tokens: 146,682 (subagent). Follow-ups for Batch 15:
  drop coverageStartDay text, switch sourceTip to reasonText, consider claude-ledger display name.

- Shape: logic
- Required skills: angular-frontend-patterns, angular-developer
- Estimated weight (tokens): ~15,000
- Actual weight (lane tokens): pending
- Write set:
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\frontend\dashboard\src\lib\components\usage-dashboard\usage-formatting.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\frontend\dashboard\src\lib\components\usage-dashboard\usage-formatting.spec.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\frontend\dashboard\src\lib\components\usage-dashboard\usage-summary.view-model.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\frontend\dashboard\src\lib\components\usage-dashboard\usage-summary.view-model.spec.ts`
- Read set: `...\usage-formatting.ts:130-145,230-255` (label bug `:135-140`, `providerDisplayName`), `...\usage-formatting.spec.ts:1-83`, `...\usage-summary.view-model.ts:1-350` (`:124,152-154,299-340`), `...\usage-summary.view-model.spec.ts:600-690`, `...\libs\shared\src\lib\types\rpc\rpc-analytics.types.ts` (Batch 1), task-description ACs 2.1-2.10, 3.1-3.8, `parity-inventory.md`
- Contract excerpts: view-model repository entry gains `worktreeCount` (`worktreeCount ?? dedupedPaths.length`), `worktreeRows` (from `worktrees`, else de-duplicated `worktreePaths` sorted by path without numbers), `worktreeCapped` (count > rows), `worktreeUnavailableReason`; `actionableSources`, `infoSources` (severity when present, else legacy heuristic: complete → none; `time-budget`/`fact-limit` → actionable; `ollama-cloud`, reasons containing "missing"/"No dated local" → info; `claude-ledger` with only caveat → info; else actionable); `reasonText(source)` plain sentences (e.g. `time-budget` → "stopped after its 10 s time budget; totals may be low"); range-before-coverage entry "recorded since <day>"; `notRecordedDays: ('none'|'partial'|'full')[]`, `notRecordedProviders: string[][]`; `isPartial = actionableSources.length > 0`; keep "Usage before <day> was not captured"; `repositoryDisplayName`: last segment `.git` (case-insensitive) → parent; `worktreePathKey` (same rule as backend D-8), `worktreeLabel` (last segment).
- Lane checks:
  - `npx jest --config libs/frontend/dashboard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-formatting.spec.ts libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-summary.view-model.spec.ts`
  - `npx tsc --noEmit --project libs/frontend/dashboard/tsconfig.lib.json`
  - `npx eslint <the four files>`
- Verify (orchestrator acceptance): `npm run verify -- --related -p dashboard` then
  `npm run verify -- -t lint,typecheck -p dashboard`
- Acceptance: `C:\projects\PtahCode\.git` → "PtahCode" (AC 2.1); older summary cases unchanged (AC 2.9, 3.7); severity mapping, legacy heuristic, markers full/partial/none; healthy Claude-only state has no markers and `isPartial` false (AC 3.6).
- Recommended executor: CLI lane, implement capability (Angular/TypeScript, pure functions)
- Parallel-safe: yes (with Batches 2, 3, 5; disjoint project) | Execution mode: sequential
- Fallback order: other family same capability -> same family other provider/model -> subagent (frontend-developer)
- Subagent reason: N/A
- Review family: Phase B review, different family from implementer
- Rationale: pure derivation the components bind to; no template.
- Tasks: 4 | Depends on: 1
- Phase: B | Phase review: covered by Phase B review

### Task 13.1: Formatting helpers (`repositoryDisplayName`, `worktreePathKey`, `worktreeLabel`) — PENDING (file `usage-formatting.ts`)
### Task 13.2: Formatting spec (+ `.git` and key cases) — PENDING (file `usage-formatting.spec.ts`)
### Task 13.3: View-model repository, status and marker derivation — PENDING (file `usage-summary.view-model.ts`)
### Task 13.4: View-model spec — PENDING (file `usage-summary.view-model.spec.ts`)

### Batch 13 verification
- Four files modified; lane checks pass.

---

## Batch 14: Worktree list component and chart markers — COMPLETE

- Accepted: commit 9cbc3644fb. verify --related, -t lint,typecheck -p dashboard and
  -t typecheck-templates -p ptah-extension-webview exit 0. Executor: frontend-developer subagent.
  Actual tokens: 125,446 (subagent). Visual check of the partial-day band deferred to Phase B review.

- Shape: logic
- Required skills: angular-frontend-patterns, angular-developer
- Estimated weight (tokens): ~9,000
- Actual weight (lane tokens): pending
- Write set:
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\frontend\dashboard\src\lib\components\usage-dashboard\usage-worktree-list.component.ts` (CREATE)
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\frontend\dashboard\src\lib\components\usage-dashboard\usage-worktree-list.component.spec.ts` (CREATE)
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\frontend\dashboard\src\lib\components\usage-dashboard\stacked-bar-chart.component.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\frontend\dashboard\src\lib\components\usage-dashboard\stacked-bar-chart.component.html`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\frontend\dashboard\src\lib\components\usage-dashboard\stacked-bar-chart.geometry.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\frontend\dashboard\src\lib\components\usage-dashboard\stacked-bar-chart.geometry.spec.ts`
- Read set: `...\stacked-bar-chart.component.ts:80-310` (unknown-day input `:92,172,177,223,264,305`), `...\stacked-bar-chart.component.html`, `...\stacked-bar-chart.geometry.ts`, `...\stacked-bar-chart.geometry.spec.ts`, `...\usage-cost-summary.component.ts` + spec (small standalone component pattern), `...\usage-summary.view-model.ts` row types (Batch 13), `...\usage-formatting.ts` formatters
- Contract excerpts: `UsageWorktreeListComponent` (standalone, OnPush, dumb): `rows = input.required<WorktreeRow[]>()`, `count = input.required<number>()`, `capped = input<boolean>(false)`, `unavailableReason = input<string|undefined>()`; internal `expanded = signal(false)`, `pageIndex = signal(0)`; `computed` clamped page (no `effect`), page size 10, "Showing X-Y of N"; expand `<button aria-expanded aria-controls>`; prev/next buttons with accessible names, disabled at bounds; rows: label, `title` = full path, tokens, cost or "unpriced/partial" marker; capped note (AC 2.7); unavailable reason line (AC 2.8); collapsed height independent of row count (AC 2.10). Chart: new inputs `notRecordedDays` (default `[]`) and `notRecordedProviders` (default `[]`); distinct hatched marker class (not the unknown-day style); tooltip "Not yet recorded: Grok, Kimi"; per-column `aria` description.
- Lane checks:
  - `npx jest --config libs/frontend/dashboard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-worktree-list.component.spec.ts libs/frontend/dashboard/src/lib/components/usage-dashboard/stacked-bar-chart.geometry.spec.ts`
  - `npx tsc --noEmit --project libs/frontend/dashboard/tsconfig.lib.json`
  - `npx eslint <the six files>`
- Verify (orchestrator acceptance): `npm run verify -- --related -p dashboard` then
  `npm run verify -- -t lint,typecheck -p dashboard` then
  `npm run verify -- -t typecheck-templates -p ptah-extension-webview`
- Acceptance: collapsed by default; expand/collapse; paging 10 per page with bounds; page clamps when rows shrink (AC 2.6); keyboard operable; capped and unavailable notes; marker geometry full/partial/none; empty inputs → no markers.
- Recommended executor: CLI lane, implement capability (Angular signals, a11y)
- Parallel-safe: yes (with backend Batches 3-12) | Execution mode: sequential
- Fallback order: other family same capability -> same family other provider/model -> subagent (frontend-developer)
- Subagent reason: N/A
- Review family: Phase B review, different family from implementer
- Rationale: two self-contained presentational units; dashboard component wiring follows.
- Tasks: 4 | Depends on: 13
- Phase: B | Phase review: covered by Phase B review

### Task 14.1: `UsageWorktreeListComponent` — PENDING (file `usage-worktree-list.component.ts`)
### Task 14.2: Worktree list spec — PENDING (file `usage-worktree-list.component.spec.ts`)
### Task 14.3: Chart not-recorded inputs, template and geometry — PENDING (files `stacked-bar-chart.component.ts`, `.html`, `stacked-bar-chart.geometry.ts`)
### Task 14.4: Geometry spec — PENDING (file `stacked-bar-chart.geometry.spec.ts`)

### Batch 14 verification
- Two created, four modified; lane checks pass; template typecheck passes.

---

## Batch 15: Dashboard component wiring and design-preview fixture — COMPLETE

- Accepted: commit 2731d058f6. verify --related -p dashboard, -t lint,typecheck -p dashboard,ptah-electron-e2e and
  -t typecheck-templates -p ptah-extension-webview exit 0. Executor: frontend-developer subagent.
  Actual tokens: 154,442. Open for Phase B review: in-range ledger start marks the badge actionable;
  dead vm.coverageStartDay; "Claude Ledger" display name; backend unavailable-reason wording.

- Shape: logic
- Required skills: angular-frontend-patterns, angular-developer
- Estimated weight (tokens): ~19,000
- Actual weight (lane tokens): pending
- Write set:
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\frontend\dashboard\src\lib\components\usage-dashboard\usage-dashboard.component.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\frontend\dashboard\src\lib\components\usage-dashboard\usage-dashboard.component.html`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\frontend\dashboard\src\lib\components\usage-dashboard\usage-dashboard.component.spec.ts`
  - `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\apps\ptah-electron-e2e\src\design-preview\usage-dashboard.fixtures.ts`
- Read set: `...\usage-dashboard.component.html:1-206` (meta row `:2-24`, repository card `:149-203`), `...\usage-dashboard.component.ts:100-186` (`:112-116,165-169`), `...\usage-dashboard.component.spec.ts:120-160` and repository/status cases, `...\usage-worktree-list.component.ts` (Batch 14), view-model (Batch 13), `...\apps\ptah-electron-e2e\src\design-preview\usage-dashboard.fixtures.ts:1-217` (`:124-150`), `parity-inventory.md`
- Contract excerpts: repository card heading `title` = full id; remove the always-visible raw id line (parity row "Raw repository id" → move); worktree section only when count > 0 via `<ptah-usage-worktree-list>` inside `@for (... ; track repositoryId)`; meta row: visible `role="list"` of actionable sources (display name + plain reason, AC 3.3/3.8), header partial badge only when actionable exist, collapsed `<details>` "Info" for info sources; chart bound to `notRecordedDays`/`notRecordedProviders`. Fixture: repository `C:\projects\PtahCode\.git` with 25+ worktrees incl. `/` vs `\` duplicates and `worktrees` totals, one capped repository, statuses with actionable and info sources, coverage start inside the range.
- Lane checks:
  - `npx jest --config libs/frontend/dashboard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.spec.ts`
  - `npx tsc --noEmit --project libs/frontend/dashboard/tsconfig.lib.json` and `npx tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.json`
  - `npx eslint <the four files>`
- Verify (orchestrator acceptance): `npm run verify -- --related -p dashboard,ptah-electron-e2e` then
  `npm run verify -- -t lint,typecheck -p dashboard,ptah-electron-e2e` then
  `npm run verify -- -t typecheck-templates -p ptah-extension-webview`
- Acceptance: dashboard spec updated at `:137-140` per AC 2.2 (collapsed by default); collapsed /
  expanded / paging / keyboard; actionable list vs info; healthy state shows no badge or markers;
  every parity-inventory `keep`/`move` row still has a passing test; fixture type-checks against the
  Batch 1 schema.
- Recommended executor: CLI lane, implement capability (Angular templates)
- Parallel-safe: yes (with backend batches; disjoint projects) | Execution mode: sequential
- Fallback order: other family same capability -> same family other provider/model -> subagent (frontend-developer)
- Subagent reason: N/A (visual review is a separate Phase B step in Electron, not this batch)
- Review family: Phase B review, different family from implementer
- Rationale: wiring and the visual-review fixture land together.
- Tasks: 4 | Depends on: 14
- Phase: B (last batch) | Phase review: code-logic + style + visual (Electron design-preview, dark + light, before/after of the Usage dashboard)

### Task 15.1: Dashboard component class wiring — PENDING (file `usage-dashboard.component.ts`)
### Task 15.2: Template: repository card, status list, chart markers — PENDING (file `usage-dashboard.component.html`)
### Task 15.3: Dashboard spec — PENDING (file `usage-dashboard.component.spec.ts`)
### Task 15.4: Design-preview fixture — PENDING (file `usage-dashboard.fixtures.ts`)

### Batch 15 verification
- Four files modified; lane checks pass; template typecheck passes; then Phase B review due.

## Completion checks (Mode 3 preview)

- Parity: verify each `parity-inventory.md` row (keep/move) against the build with a passing test; no `remove-proposed` rows.
- Visual: Electron design-preview screenshots, dark + light, before (base `0d34f742fb`) and after.
- Write-path trace: `usage_import_status`, coverage live columns and replay rows traced to their readers (`getUsageImportStatuses`, `getWorkspaceCoverage`, aggregates) — no settings/config writes.
- Host typecheck once at the end of Phase A/B: `npm run verify -- -t lint,typecheck -p ptah-electron,ptah-extension-webview`.

## Batch 16: Phase B review fixes — COMPLETE

- Accepted: commit 6e223810d2. verify --related -p dashboard,shared, -t lint,typecheck -p dashboard,shared,ptah-electron-e2e
  and typecheck-templates exit 0. Executor: frontend-developer subagent. Actual tokens: 169,295. Fix-scoped re-review next.

- Source: review-phaseB.md (REVISE: 1 Serious, 1 Moderate, 7 Minor) and review-visual.md
  (REVISE: 1 Serious, 4 Moderate, 2 Minor, source-level).
- Write set: libs/frontend/dashboard/src/lib/components/usage-dashboard/* (view-model, formatting,
  worktree list, chart, dashboard component and their specs), the design-preview fixture, and a doc
  comment on `worktreeTotalsUnavailableReason` in libs/shared/src/lib/types/rpc/rpc-analytics.types.ts.
- Verify: `npm run verify -- --related -p dashboard,shared`, `-t lint,typecheck -p dashboard,shared,ptah-electron-e2e`,
  `-t typecheck-templates -p ptah-extension-webview`. Then one fix-scoped re-review.

---

# Worker phase (implementation-plan-addendum-worker.md, gate APPROVED in review-addendum-r3.md)

## Batch 17: Import-status contract + reconciliation types — COMPLETE
- Accepted: commit 2429ce4976. verify --related and -t lint,typecheck -p persistence-sqlite,usage-analytics exit 0.
  Executor: backend-developer subagent. Actual tokens: 97,640. Leaves a temporary re-export in
  usage-cursor-repository.ts (Batch 18 removes it) and ReconciliationImport* aliases (Batch 20 removes).

## Batch 18: Repository split + overlap rewrite + replay filter — COMPLETE
- Accepted: commit ab855e7f5d. verify -p persistence-sqlite exit 0. 8 files (approved 7th module). Tokens: 192,208.
## Batch 19: JSONL reader, Kimi, Antigravity fixes — COMPLETE
- Accepted: commit dc11e6528e. verify -p usage-analytics exit 0. Tokens: 165,178. Carry to Batch 20: Grok
  consumedBytes = chunk.readBytes; stale consumedBytes comment in usage-reconciliation.types.ts.
## Batch 20: Reconciliation service fixes + ids + barrel — COMPLETE
- Accepted: commit ea4805e8d3. verify -p usage-analytics exit 0. Tokens: 186,613. BYTE_BUDGET stays 1 MiB pending the 18b p95.
## Batch 18b: A3 write-lock perf spec — COMPLETE (3c70f1f7c1, with 18c)
## Batch 21: OpenCode fixes, map spec, path-key parity, store registration — COMPLETE (c82a0a45c3)

### Batch 21 notes
- Deviation: OpenCode cursor `byteOffset` = scan rowid; open rowids in `lastEventKey`
  (`opencode-open:<ids>`, max 50). The plan's layout would stall at one page per cycle
  because the service stops when `byteOffset` is unchanged.
- Deviation: `import 'reflect-metadata'` added to 7 usage-analytics specs (file-facts now
  loads the persistence-sqlite barrel). jest.config unchanged.
- Gaps: no spec pins POSIX case-sensitivity in workspaceMatches; W2 registration is tested
  by the Batch 24 smoke spec. Follow-up: drop the duplicated path-key it.each in
  session-stats-repository.spec.ts.
- Verify: `--related -p usage-analytics` and `-t lint,typecheck -p usage-analytics` exit 0.
  persistence-sqlite verify runs with Batch 18b.

## Batch 22: Worker lib side — COMPLETE (4e68349f22)
- Added `UsageReconciliationService.setPassObserver` (approved option A), called after every pass.
- Compose contract for Batch 23 (usage-import-worker-runtime.ts):
  `compose(dbPath, roots: UsageImportRootsHolder, logger, hooks: { instrumentCursorStore })
  => Promise<{ service, database: { pragma(source) }, close() }>`. Compose must pass
  `hooks.instrumentCursorStore(cursorRepo)` to the service and set wal_autocheckpoint=0 after
  ready().
- Deviation: W5 dedupe fixtures move to Batch 23's composition spec (they need session-store
  migrations and the Codex collector, unreachable from usage-analytics).
- Batch 22b must export from the barrel: client, port types, protocol schemas/types, runtime and
  compose types, UsageReconciliationPassOutcome.
- Verify: `--related` and `-t lint,typecheck -p usage-analytics` exit 0.

## Batch 22b: Summary gating — IN_PROGRESS

## Batch 23b: Bundle target wiring — DONE, uncommitted (commit with Batch 23)
- build-usage-import-worker target added (vscode alias, externals = build-worker-host list +
  electron, reflect-metadata, tsyringe); dependsOn/build-dev/serve:watch wired.
- Gate spec: also added a WORKER_ENTRY_GUARDS entry (anti-vacuity test needs it). Batch 23's
  entry must throw exactly: `usage-import-worker.entry.ts must be run as an Electron
  utilityProcess (no parentPort)`.
- Gate jest: 68 pass, 2 built-artifact suites fail without the bundle (expected; coordinator
  verify builds it via test.dependsOn; CI runs the self-test).

### Batch 18b result (node:sqlite, dev laptop)
- 1 MiB commit p50/p95: Claude 11.3 s / 12.9 s (1,179 events); Codex 14.6 s / 15.2 s (1,771).
- 256 KiB: Claude 2.1 s / 2.1 s; Codex 2.9 s / 3.0 s. About 7–8 ms per event.
- Cost: per-event re-prepare of the demotion UPDATE (~2.8 ms), unbounded session-ownership
  EXISTS (~4 ms), per-event session_stats rebuild (~1 ms). Also affects live recordEvent.
- Decision: fix before shipping (worker holds the write lock during commit). Batch 18c owns
  the persistence-sqlite fix; BYTE_BUDGET → 256 KiB (keep pass budget at 4 MiB) after 22b.

## Batch 18c: Commit-path perf fix — COMPLETE (3c70f1f7c1)

## Batch 22b: Summary gating — COMPLETE (e886adfc5e) (was: verify waited for 18c; usage-analytics
typecheck/tests compile persistence-sqlite, which 18c is editing)
- Focused: summary + gating specs 90 pass; lib tsc 0; eslint 0; summary service 637 lines.
- Coordinator: BYTE_BUDGET → 256 KiB, PASS_BYTE_BUDGET pinned at 4 MiB; reconciliation spec
  expectations updated (36 pass).
- To run in --related: review-lane-spend.spec.ts (Grok/Kimi/OpenCode now live-mode there).

### Batch 18c result
- Statement cache per connection, SessionAggregateBatch (one rebuild per touched session per
  commit), S0013 live-only partial indexes + INDEXED BY on the demotion probes.
- p50/p95: 256 KiB Claude 53/83–101 ms, Codex 72/95–105 ms; 1 MiB Claude 241/315, Codex 271/305.
- Batched-commit edge differences (reviewer to confirm acceptable): final-only coverage values,
  finalize_revision may keep the final revision, no zeroed session_stats for a session left with
  no billable row.
- INDEXED BY fails hard when the index is missing: repository-usage.spec.ts hand-written schema
  needed the 3 index names (fixed in e886adfc5e).
- Verify: `--related -p persistence-sqlite,usage-analytics` and `-t lint,typecheck` exit 0.

## Batch 23 + 23b: Electron worker entry, composition, bundle — COMPLETE (21c2d24b00)
- Deviations: logger param widened to Pick<Logger, debug|info|warn|error> in SessionStoreDatabase
  and SqliteMigrationRunner; guard is a separate parent-port module (ESM hoisting); compose has an
  `openDatabase` test seam (node:sqlite in Jest); jest.setup does load reflect-metadata
  indirectly, so the negative load case removes Reflect.getMetadata for that case.
- Imported rows use canonical provider ids (anthropic, openai-codex); live rows keep claude/codex;
  demotion matches both (W5 fixtures assert it).
- Coordinator fix: `typeof import('@ptah-extension/persistence-sqlite')` in the spec made Nx treat
  the lib as lazy-loaded → 22 lint errors app-wide; replaced with `import type * as`.
- Verify: `--related -p persistence-sqlite,ptah-electron` 0; lint,typecheck 0 after the fix;
  composition + esm-bundle-gate specs 77 pass with the built usage-import-worker.mjs.
- Follow-up: specs that build createImportCollectors() can read the developer's real home
  (os.homedir is not moved by process.env in Jest).

## Batch 24 + 24b: Electron wiring, start, shutdown, guard — COMPLETE (c8fa39d77e)
- Deviations: USAGE_IMPORT_WORKER_CLIENT token is Electron-local (usage-import-start.ts); start
  returns a handle synchronously and gates/delays in the background; roots come from
  USAGE_RECONCILIATION_TOKENS.SOURCES; separate 2 s exit budget.
- Known noise (pre-existing at HEAD): multi-suite in-band run of smoke/boot-order/boot-coordinator
  logs "Cannot log after tests are done" from startInstallScopeMigration's setImmediate.
- phase-2-libraries.ts max-lines warning (915 > 700), already over before this batch.
- Inner loop: `--related -p persistence-sqlite,usage-analytics,ptah-electron,cli-engine,shared`
  16/16; `-t lint,typecheck` same projects 10/10.

## Worker-phase review — IN_PROGRESS (range 2429ce4976^..c8fa39d77e)
- Style review (review-worker-style.md): REVISE, 3 Serious (S1 dead in-process service resolve on
  quit + dead registrations; S2 duplicated log/error helpers; S3 worker bundle pulls agent-sdk,
  cli-agent-runtime, platform-electron barrels), 6 Moderate. Waiting for the logic review.
- Logic review (review-worker-logic.md): REVISE, 0 Blocking, 3 Moderate (mid-pass close on
  shutdown, `missing` during first cycle, resumed cycle forgets failures), 7 Minor. Reviewer did
  not read the Kimi/Grok/Antigravity collectors or jsonl-chunk-reader (Phase B review covered them).

## Batch 25: Review fixes — COMPLETE (ecb88229ef libs, 9b57b83536 electron)
- 25a libs (usage-analytics, persistence-sqlite): logic M1-M3 + Minors, style S2 (partial), M1, M2.
- 25b Electron: style S1, S3, M3, M4, M5, M1 (app files).
- Deferred (follow-ups): shared log sanitiser/error serialiser/parent-port guard in platform-core
  (S2/M4); node:sqlite test adapter (M6); summary snapshot consistency (logic m7); coverage
  widening parity (logic m5); split services before 700 lines.
- User-visible: the "not running" note now says turns without their own timestamp are missing
  while the import is stopped.
- Inner loop: `--related` 16/16 and `-t lint,typecheck` 10/10 on the five projects; ptah-electron
  rechecked after the late composition edit.

## Re-review (fixes + Batch 19 collectors) — IN_PROGRESS → review-worker-r2.md
- Re-review (review-worker-r2.md): REVISE, 0 Blocking/Serious. All round-1 fixes verified.
  New: F1 busy ledger invisible, F2 Kimi/Antigravity hold not `incomplete`, F3 Kimi oversized
  turn imported as fragment (Moderate); F4-F7 Minor. JSONL reader judged sound.

## Batch 26: Re-review fixes F1-F7 — COMPLETE (70ddb39e75)
- F3 spec passes even without the fix: the wire parser never turned a mid-file tail into usage;
  the skip marker makes the whole-turn skip explicit and bounded. Kept as a regression guard.
- Inner loop: `--related -p usage-analytics,ptah-electron` 13/13; lint,typecheck 4/4.
- typecheck-templates -p ptah-extension-webview: exit 0.
- Not re-reviewed after Batch 26 (each fix has a reverted-fix spec); PR review + CI cover it.
