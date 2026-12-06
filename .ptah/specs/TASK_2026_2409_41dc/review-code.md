Verdict: REVISE

## Findings

### Item 1 — `STORE_READ_LIMIT = 2001` (`sqlite-lane-outcome.store.ts`)

Diagnosis of the original bug is correct (`LIMIT 2000` in SQLite made `rows.length > READ_LIMIT` in `LaneOutcomeReader` unreachable), the `2001` off-by-one math is sound for `listByLane`/`listRecent`, and `LaneOutcomeReader` is the only production caller (slicing every read back to `2000`). However, one method in the edited file still nullifies the fix, and the new test does not pin the contract.

- **[Serious] `SqliteLaneOutcomeStore.listByRoles` still slices to `2000`, neutralizing its `LIMIT ${STORE_READ_LIMIT}` change.**
  - At `libs/backend/lane-outcomes/src/lib/store/sqlite-lane-outcome.store.ts:426`, the SQL query was updated to `LIMIT ${STORE_READ_LIMIT}`, but line 433 still truncates with `.slice(0, 2000)`.
  - As a result, `listByRoles` can never return 2,001 rows, and `LaneOutcomeReader.agentSignals()`'s cap warning (`if (rows.length > READ_LIMIT) this.logger.warn('Outcome signals capped', ...)` at `lane-outcome-reader.service.ts:123-124`) remains unreachable against SQLite.
  - **Fix:** Change line 433 to `.slice(0, STORE_READ_LIMIT)`.

- **[Moderate] New test in `sqlite-lane-outcome.store.spec.ts` is tautological and omits `listByRoles` / `listRecent`.**
  - `libs/backend/lane-outcomes/src/lib/store/sqlite-lane-outcome.store.spec.ts:484-501` only tests `store.listByLane('lane', 0)` (missing `listByRoles`, which let the `.slice(0, 2000)` bug slip through, and `listRecent`).
  - It asserts `expect(rows).toHaveLength(STORE_READ_LIMIT)` against the imported production constant; if `STORE_READ_LIMIT` were regressed to `2000`, the test would still pass.
  - **Fix:** Assert `expect(rows).toHaveLength(2001)` (or `expect(STORE_READ_LIMIT).toBe(2001)` plus an end-to-end test wiring `LaneOutcomeReader` over `SqliteLaneOutcomeStore`), and cover `listByRoles` and `listRecent` as well.

- **[Minor] `InMemoryLaneOutcomeStore` still slices to `2000`, and `recentWorkspaceOutcomes` has no cap warning.**
  - `libs/backend/lane-outcomes/src/lib/store/in-memory-lane-outcome.store.ts:28, 224, 238` still hard-slices to `2000` (which forced `lane-outcome-reader.service.spec.ts:148` to mock `listByLane`; note `outcome-write-pipeline.durability.spec.ts:509` explicitly asserts `toHaveLength(2000)` on `InMemoryLaneOutcomeStore`, and `KeyValueLaneOutcomeStore` evicts at 2000 rows anyway).
  - `LaneOutcomeReader.recentWorkspaceOutcomes` (`lane-outcome-reader.service.ts:55-58`) slices `rows.slice(0, READ_LIMIT)` without a `rows.length > READ_LIMIT` warning, so bumping `listRecent` to `2001` is harmless but currently has no warning consumer.

---

### Item 2 — Workspace scoping for stop records (`agent-limit-evidence.ts`, `agent-namespace.builder.ts`)

Diagnosis is reasonable as defense-in-depth (`AgentProcessManager.getStatus()` already scopes by `workingDirectory` via `isWithinScope()`, not by `workspaceKey`), and `normalizeWorkspaceRoot` from `@ptah-extension/shared` handles case/separator/trailing-slash normalization correctly. However, there are two functional regressions in how the workspace is resolved and matched, and the new unit test is a false positive.

- **[Serious] Passing `getWorkspaceRoot()` injects an `os.homedir()` fallback on unscoped reads, hiding valid stop records.**
  - `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts:1167` passes `workspaceRoot: getWorkspaceRoot()`, claiming it is *"the same root the outcome reader uses"*.
  - In `libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts`, `resolveLaneOutcomeReader()` (line 1519) uses `this.resolveSessionWorkspaceRoot()` (returning `string | undefined`, so no open folder = unscoped read), whereas `this.getWorkspaceRoot()` (lines 806, 1258-1260) returns `this.resolveSessionWorkspaceRoot() ?? os.homedir()`.
  - Because `workspaceRoot` is never `undefined` in production, any no-folder / unscoped call passes `$HOME` into `inWorkspace()`, causing every stop record carrying a real `workspaceKey` to be dropped — directly contradicting `LaneEvidenceSources.workspaceRoot`'s JSDoc and diverging from the outcome reader.
  - **Fix:** Pass an optional `getScopedWorkspaceRoot?: () => string | undefined` (wired to `() => this.resolveSessionWorkspaceRoot()` in `PtahAPIBuilder`) instead of `getWorkspaceRoot()`.

- **[Serious] `inWorkspace()` uses strict equality (`===`), dropping worktree stop records that both the outcome store and `getStatus()` include.**
  - At `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-limit-evidence.ts:119-127`, `inWorkspace()` checks `normalizeWorkspaceRoot(info.workspaceKey) === normalizeWorkspaceRoot(workspaceRoot)`.
  - Both `SqliteLaneOutcomeStore` (`sqlite-lane-outcome.store.ts:19-23`), `InMemoryLaneOutcomeStore` (`in-memory-lane-outcome.store.ts:11`), and `AgentSpawnEnvironment.isWithinScope` (`agent-spawn-environment.service.ts:584`) use descendant containment (`record === scope || record.startsWith(`${scope}/`)`) specifically so worktree runs under `<repo>/.claude-worktrees/...` match `<repo>`.
  - Because `McpCallerWorkspaceResolver.resolveCallerWorkspaceRoot()` returns a worktree agent's declared working directory (`mcp-caller-workspace-resolver.ts:58-63, 79`), `stampWorkspaceKey()` stamps `info.workspaceKey` with the worktree path; when limits are later queried from the main workspace root `<repo>`, `inWorkspace()` silently drops that worktree's stop record (and its `stopResetAt`) while the outcome store still includes its outcome rows.
  - Additionally, empty string `''` or `NO_WORKSPACE_KEY` (`'::no-workspace'`) is not treated as unscoped (unlike `lane-outcome-reader.service.ts:25-28` and `lane-restore.ts:104`).
  - **Fix:** Treat falsy / `NO_WORKSPACE_KEY` values as unscoped, and match `recordKey === scopeKey || recordKey.startsWith(`${scopeKey}/`)` to stay consistent with the outcome store and `AgentProcessManager.getStatus()`.

- **[Moderate] New test in `agent-namespace.limits.spec.ts` is a false positive that passes even if `inWorkspace()` is deleted.**
  - At `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.limits.spec.ts:423-457`, the foreign-workspace record (`'D:/other-workspace'`) has `completedAt: NOW - 30 * MIN` (older) and the same-workspace record (`'D:/ws'`) has `completedAt: NOW - 5 * MIN` (newer), and the test only asserts `expect(evidence.lastStop).toMatchObject({ at: NOW - 5 * MIN })`.
  - Because `laneStops()` sorts newest-first (`lastStop = stops[0]`), `NOW - 5 * MIN` wins even without any workspace filtering at all.
  - **Fix:** Make the foreign-workspace stop newer than the same-workspace stop (or the only stop), assert `evidence.usageLimitStops` / `evidence.totals.usageLimitFailures` (length/count = 1, not 2), and add cases for case/backslash normalization, worktree subpath matching, and absent `workspaceKey`.

- **[Minor] Sibling-branch (`feat/limit-window-reset`) conflict isolation is clean.**
  - Changes in `agent-limit-evidence.ts` are confined to the import list (line 16), `LaneEvidenceSources` (lines 51-57), `inWorkspace`/`laneStops` (lines 112-141), and the `laneStops(...)` call site in `attachLaneEvidence` (line 383). `laneEvidence()`, `laneTotals()`, `deriveLaneLimitVerdict`, and failure-count logic are untouched.

---

### Item 3 — `includeLocalEvidence: true` in `$limits` RPC (`lane-plan-limits-rpc.handlers.ts`)

Diagnosis of the original bug is correct (without `includeLocalEvidence: true`, `$limits` rows missed recent-failure verdicts shown by `ptah_agent_list`/`ptah_lane_usage`), and R10.4 privacy boundaries hold (`toRow` sends only cells 0–4 and drops `Source` / `localEvidence` fields). However, enabling local evidence exposes an internal inconsistency in the RPC's summary counts and breaks its end-to-end 8 s budget guarantee.

- **[Serious] `buildResult()` still counts raw `limit.state.state`, so `atLimit`/`unknown` disagree with the `AT LIMIT` row in the same RPC response.**
  - At `libs/backend/rpc-handlers/src/lib/handlers/lane-plan-limits-rpc.handlers.ts:233-268`, `rows` are formatted via `formatPlanLimitRows(limits, now)` (which reads `laneBlock(limit, now)` and renders a `recent-failure` lane as `'AT LIMIT (recent usage-limit failure)'`), whereas `atLimit`, `nearLimit`, and `unknown` inspect raw `limit.state.state`.
  - Because `attachLaneEvidence` leaves `limit.state.state === 'unknown'` on no-usage-source lanes (e.g. `grok`, `cursor`, `pi`), a lane with a recent usage-limit failure now renders as `AT LIMIT` in `result.rows` while being counted in `result.unknown` (and omitted from `result.atLimit`) in the very same response payload.
  - **Fix:** Count lane states via `effectiveLaneState(limit, now)` (`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-limit.state.ts:278`, re-exported from `@ptah-extension/vscode-lm-tools`), and add a test in `lane-plan-limits-rpc.handlers.spec.ts` covering a `recent-failure` evidenced lane.

- **[Moderate] `attachLaneEvidence` runs serially after `lookupLaneLimits` and ignores `deadlineMs`, exceeding the 8 s `LANE_PLAN_LIMITS_RPC_BUDGET_MS` budget.**
  - In `libs/backend/rpc-handlers/src/lib/handlers/lane-plan-limits-rpc.handlers.ts:133-142`, `agent.limits?.(rows, { includeLocalEvidence: true, deadlineMs })` is not wrapped in `this.bounded(...)`; it relies on `agent.limits` honoring `deadlineMs`.
  - In `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts:1150-1171`, `lookupLaneLimits` runs first and can consume the entire `deadlineMs` (up to 8 s on a cold Codex/Antigravity lane); only *after* it resolves does `attachLaneEvidence` start, using its own fixed `LANE_EVIDENCE_READ_TIMEOUT_MS` (2 s per lane in parallel) with no awareness of `deadlineMs`.
  - Worst-case handler time therefore grows from 8 s to **~10 s** (exceeding `LANE_PLAN_LIMITS_RPC_BUDGET_MS = 8_000` and the 10 s margin documented in `lane-plan-limits-rpc.handlers.ts:52` / `lane-plan-limits-rpc.deadline.spec.ts`, though still under the current 15 s `LANE_PLAN_LIMITS_TIMEOUT_MS` in `ptah-ui-lane-limits.source.ts:18`). Under `better-sqlite3`, synchronous `listByLane` calls inside `Promise.all` also run back-to-back on the event loop across lanes.
  - **Fix:** Either run outcome reads concurrently with `lookupLaneLimits`, or pass the remaining deadline into `attachLaneEvidence` so each read's timeout is clamped to `Math.min(LANE_EVIDENCE_READ_TIMEOUT_MS, remainingMs)` (and skipped as unavailable when `remainingMs <= 0`).
