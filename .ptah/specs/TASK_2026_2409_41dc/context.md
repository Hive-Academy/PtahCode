# Context

Three small follow-ups deferred from PR #1680 (`ptah_lane_usage` / local limit evidence,
TASK_2026_2405). Each was verified against current `main` before changing anything.

## 1. 2,000-row cap on outcome reads

`SqliteLaneOutcomeStore.listRecent/listByLane/listByRoles` already query by lane/role +
`ended_at` against the indexed columns (`idx_lane_outcome_records_lane_ended` etc., migration
0054) — the read was already index-backed, not a table scan. The real defect was an off-by-one:
the SQL itself hard-capped at `LIMIT 2000`, so the reader layer's own
`if (rows.length > READ_LIMIT) logger.warn('Outcome read capped', ...)` could never fire — the
store never returned more than 2000 rows for it to see. Truncation was silently invisible on
both sides.

Fix: the store now selects one row past the reader's cap (`STORE_READ_LIMIT = 2001`), so a
capped read is observable (`rows.length > 2000`) and the existing warn-log actually reports it,
instead of silently discarding the oldest rows in the window with no signal either side could
observe. No behavior change to what any caller receives (still capped at 2000 after the reader's
own slice).

## 2. Workspace filter for stop records

`agent-limit-evidence.ts`'s `laneStops()` reads `AgentProcessInfo` records from
`agentProcessManager.getStatus()`. That call already scopes by `workingDirectory` via
`AgentSpawnEnvironment.scopedWorkspaceRoot()` (TASK_2026_364, pre-existing on main since
September), but stop-record attribution for limit evidence had no scoping of its own at the
point of use — it trusted that upstream scope to already agree with the workspace root the
*outcome* evidence was read for, with no visible check.

Fix: `laneStops()` now takes an explicit `workspaceRoot` and drops a stop record whose
`AgentProcessInfo.workspaceKey` names a different workspace — the same explicit field
`recordLaneUsageOutcome` stamps for this exact purpose elsewhere. `agent-namespace.builder.ts`
passes its existing `getWorkspaceRoot()` getter through; a record with no `workspaceKey`, or no
`workspaceRoot` given (unscoped read), stays visible — unchanged from today.

## 3. `$limits` RPC parity

`lane-plan-limits-rpc.handlers.ts` calls `agent.limits(rows, { deadlineMs })` without
`includeLocalEvidence`. `ptah_agent_list` / `ptah_lane_usage` both pass
`includeLocalEvidence: true`. Without it, `agent-limit.state.ts`'s `recentFailureBlock` (which
reads `limit.localEvidence`) never fires for the `$limits` RPC, so a lane shown AT LIMIT from a
recent usage-limit failure by `ptah_agent_list` could show a stale/different state over `$limits`
for the same lane (PtahCode review round 4: "$limits RPC no longer matches ptah_agent_list
rows").

Fix: added `includeLocalEvidence: true` to that call. The local-evidence read runs in parallel
across lanes and is individually bounded by `LANE_EVIDENCE_READ_TIMEOUT_MS` (2s), well inside the
RPC's own 8s budget.

## Verification

- Focused jest: `lane-outcome-reader.service.spec.ts`, `sqlite-lane-outcome.store.spec.ts`
  (36 passed); `agent-namespace.limits.spec.ts`, `agent-limit.formatter.spec.ts`,
  `lane-usage.tool.spec.ts` (128 passed); `lane-plan-limits-rpc.handlers.spec.ts` (29 passed).
- `npm run verify -- -t lint,typecheck -p lane-outcomes,vscode-lm-tools,rpc-handlers`: 6/6 tasks
  succeeded.
- `npm run verify -- --related -p lane-outcomes,vscode-lm-tools,rpc-handlers`: 2/3 Nx tasks
  succeeded; `rpc-handlers:test` failed only on `output-style-rpc.handlers.spec.ts` with a Jest
  worker heap OOM (unrelated file, not touched by this change). Re-run of that one suite in
  isolation: 81/81 passed — confirmed environmental, not a regression.

## Cross-side review (antigravity, Gemini pool; pinned — Claude/GPT pool was at limit)

`review-code.md` came back REVISE. Findings fixed in a second round:

- **[Serious]** `listByRoles` still sliced its combined result to a literal `2000`, nullifying
  its own `LIMIT ${STORE_READ_LIMIT}` change — `agentSignals()`'s cap warning stayed dead for
  role reads. Fixed: `.slice(0, STORE_READ_LIMIT)`.
- **[Moderate]** The new store test asserted `toHaveLength(STORE_READ_LIMIT)` — tautological
  against the same constant it was proving. Fixed: hardcoded `2001`, and extended the test to
  cover `listRecent`/`listByRoles` too (the exact coverage gap that let the `listByRoles` bug
  through).
- **[Serious]** `getWorkspaceRoot()` (`os.homedir()` fallback) was wired as the stop-record scope,
  diverging from `resolveLaneOutcomeReader()`'s `resolveSessionWorkspaceRoot()` (no fallback) —
  an unscoped call would silently drop every stop with a real `workspaceKey`. Fixed: added
  `getScopedWorkspaceRoot?: () => string | undefined` to `AgentNamespaceDependencies`, wired in
  `ptah-api-builder.service.ts` to `resolveSessionWorkspaceRoot()`, and used that (not
  `getWorkspaceRoot`) for the evidence call.
- **[Serious]** `inWorkspace()` used strict equality; a worktree's `workspaceKey` is a descendant
  of the repo root, not equal to it, so its stop was dropped even though the outcome store's own
  `WORKSPACE_MATCH` and `AgentSpawnEnvironment.isWithinScope` both match that case. Fixed:
  containment (`recordKey === scopeKey || recordKey.startsWith(`${scopeKey}/`)`), consistent with
  both; also treats an empty-string root/key as unscoped.
- **[Moderate]** The new workspace-filter test was a false positive (passed even with the filter
  deleted, since the kept record was already the newest). Fixed: made the dropped record the
  newer one and asserted `usageLimitStops`/`totals.usageLimitFailures`; added a second test for a
  worktree subpath and an unattributable (no `workspaceKey`) record.
- **[Serious]** `buildResult()`'s `atLimit`/`unknown` counts read raw `limit.state.state`, while
  the rows render via `laneBlock`/`effectiveLaneState` — so a recent-failure-evidenced lane could
  show `AT LIMIT` in `rows` while sitting in `result.unknown`, inside the same response. Fixed:
  counts now use `effectiveLaneState(limit, now)` too (now exported from
  `@ptah-extension/vscode-lm-tools`); added a regression spec.

Not changed (recorded, not fixed, per the Moderate/Minor fix-round rule — neither loses data or
breaks a lane config):

- **[Moderate]** `attachLaneEvidence` runs after `lookupLaneLimits` inside the RPC handler with
  its own fixed 2s-per-lane timeout, unaware of `deadlineMs`; worst case the handler can run ~2s
  past its 8s `LANE_PLAN_LIMITS_RPC_BUDGET_MS` (still under the webview's outer 15s
  `LANE_PLAN_LIMITS_TIMEOUT_MS`). A real fix threads the remaining deadline into
  `attachLaneEvidence`'s per-lane read timeout — left as a follow-up to avoid widening this
  change's footprint in `agent-limit-evidence.ts` further while the sibling branch is also
  editing it.
- **[Minor]** `InMemoryLaneOutcomeStore` (the non-persistent fallback) and
  `recentWorkspaceOutcomes` were not given the same `STORE_READ_LIMIT`/warn treatment —
  `recentWorkspaceOutcomes` now warns (one-file, local fix); the in-memory store's own cap was
  left alone since another spec (`outcome-write-pipeline.durability.spec.ts`) asserts its exact
  `2000` cap and it is not the path `ptah_agent_list`/`$limits` read in a real (persistent) host.

## Scope notes

No file owned by TASK_2026_2402_3d80 was touched. Kept edits to `agent-limit-evidence.ts`
minimal and additive (one new helper, one new optional field) since the sibling branch
`feat/limit-window-reset` is concurrently changing `deriveLaneLimitVerdict` and that same file's
failure-count logic.
