VERDICT: CHANGES REQUESTED

## Status of Findings 1–7

1. **Finding 1 (Pooled spawn gate cross-pool block):** **Fixed** on the dispatcher path (`agent-limit-evidence.ts:268-307`, `agent-spawn-limit-gate.ts:67-77`). Model-scoped rows now filter outcomes/stops to `scopedPool` and emit `pools[scopedPool]`, and `scopedToModel` tags `poolKey` so `evidenceVerdict` reads that pool. (See Minor N3 for unscoped direct callers.)
2. **Finding 2 (Pooled error-derived `at-limit` evaporates in router):** **Not fully fixed.** Fixed for models matching `MODEL_POOLS` (`route-namespace.builder.ts:156-167,198-207`, `phase-pool.ts:14-16,34,58`), but `poolStateOf` still drops local-evidence `at-limit` for `'lane-default'` and unmapped models (see Serious N1).
3. **Finding 3 (Symlink escape through `.ptah`):** **Not fully fixed.** Static symlinked `.ptah` and out-of-workspace `routing.json` are now rejected (`workspace-routing-overrides.ts:74-84`), but the check is pre-read only and vulnerable to a `.ptah` directory-swap TOCTOU (see Serious N2).
4. **Finding 4 (60 s roster TTL lockout & spurious nudges):** **Fixed** (`host-routing.coordinator.ts:626-645,652-664`). Keeping `routedRevision` intact eliminates both the post-failure lockout and spurious nudges. (See Minor N4 for unthrottled per-turn retries on persistent failure.)
5. **Finding 5 (Permanent caching of transient read errors):** **Fixed** (`workspace-routing-overrides.ts:69-70,89-93`). Catch-block I/O failures and containment rejections now cache only under `'missing'` for `MISSING_FILE_CACHE_MS` (5 s), never under `mtime:size`.
6. **Finding 6 (Unhealthy alternatives & retry hints):** **Not fully fixed.** `alternativeState`/`alternativeLine` and `formatSpawnLimitBlock` (`agent-limit.formatter.ts:388-401,554-558`) fix 6a and 6c; `formatSpawnRefusal` fixes pure-health refusals but misses combined limit+health blocks (see Minor N5).
7. **Finding 7 (`laneBillingMode` credential owners without spend ledger):** **Fixed** (`libs/shared/src/lib/utils/lane-billing.ts:10-22`). `snapshot.owner?.identityKind === 'credential'` now returns `'api-key'`.

## New / Remaining Findings

### N1. [Serious] `poolStateOf` drops error-derived `at-limit` for `lane-default` and unknown models on pooled lanes
- **Location:** `libs/backend/lane-routing/src/lib/pipeline/phase-pool.ts:10-18`
- **Scenario:** `antigravity` has engine windows at `confirmed-room` on both pools, and local evidence puts `claude-gpt` (or both pools via an unattributed failure) at `at-limit`. `route-namespace.builder.ts` supplies `candidate.limitState = 'at-limit'` and `modelLimits.pools` with `state: 'at-limit'`. When `antigravity`'s model list is empty/unavailable (so `scoreCandidate` chooses `'lane-default'`) or an unmapped model ID (e.g. `'o3-mini'`) is pinned/selected, `modelPoolKeyForModel` returns `undefined` and line 17 falls back to engine-only `classifyOwnerModelLimits`, which returns `worst(engine poolAlternatives) = 'confirmed-room'`. `laneForModel` overwrites `limitState` and `facts.limitState` back to `'confirmed-room'` (0 penalty, not excluded).
- **Fix:** When `key === undefined` and `limits.pools.length > 0`, return the worst state across `limits.pools` (`at-limit > near-limit > unknown > confirmed-room`, matching `classifyLaneState:397-400`) instead of calling engine-only `classifyOwnerModelLimits`.

### N2. [Serious] TOCTOU symlink-directory swap bypasses `realpath` containment in `WorkspaceRoutingOverridesReader`
- **Location:** `libs/backend/lane-routing/src/lib/scope/workspace-routing-overrides.ts:74-88,103-106`
- **Scenario:** `lstat(dir)` and `realpath(path)` pass while `.ptah` is a real directory. Before `load()` executes `readFileBoundedNoFollow(path, ...)`, `.ptah` is atomically replaced with a symlink to `/outside/dir` containing a regular `routing.json`. Because `O_NOFOLLOW` and `ElectronFileSystemProvider.readRangeNoFollow` only protect the final component (`routing.json`), the read succeeds on `/outside/dir/routing.json`, and with no post-read containment check the untrusted file is applied and cached under `mtime:size`.
- **Fix:** Mirror `ContainedTaskFolder.read` (`libs/backend/task-specs/src/lib/contained-task-folder.ts:108-115`): resolve and check `canonicalDir = await this.fileSystem.realpath(dir)` before reading, and after `readFileBoundedNoFollow` (before parsing/caching) recheck `lstat(dir).type === FileType.Directory`, `realpath(dir) === canonicalDir`, `realpath(path) === canonicalFile`, and `isInside(canonicalRoot, canonicalFile)`, returning `missing(this.reject(...))` on any mismatch.

### N3. [Minor] `scopedToModel` drops `evidence.lane` when `localEvidence.pools` is absent
- **Location:** `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-limit-gate.ts:73-77`, `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-limit.state.ts:217-220`
- **Scenario:** Current dispatchers always pass `row.model` via `rowsWithSpawnModel` (so `laneEvidence` populates `pools[scopedPool]`), but if `spawnGateVerdict` is called with an unscoped `AgentLimit` whose snapshot lacks pool windows (`localEvidence.pools === undefined`, `localEvidence.lane.verdict === 'at-limit'`), `scopedToModel` still attaches `poolKey`. `evidenceVerdict` then checks `evidence.pools?.[poolKey]` -> `undefined` without falling back to `evidence.lane`, failing open.
- **Fix:** In `scopedToModel`, only attach `poolKey` when `found.localEvidence` is unavailable/absent or has `pools?.[poolKey]` (or fall back to `evidence.lane` in `evidenceVerdict` when `evidence.pools === undefined`).

### N4. [Minor] Persistent preflight failure retries roster refresh on every settled turn with no TTL cooldown
- **Location:** `libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts:629-636,663,739-758`
- **Scenario:** Not an autonomous background loop (only runs on settled user turns), so bounded by user activity. However, once `routedAt` is >60 s old, if `requestPreflight` fails persistently (e.g. decision model outage) or `queueReminder` returns `false`, `routedAt` is never updated and `refresh = true` bypasses `attemptedRevision`, invoking `decide()` and logging failures on every single settled turn instead of once per `ROSTER_TTL_MS`.
- **Fix:** Track `lastRefreshAttemptAt` (stamped in `startPreflight` after the gate/in-flight guards when `refresh` is true) and require `Date.now() - state.lastRefreshAttemptAt >= ROSTER_TTL_MS` before setting `refresh = true`.

### N5. [Minor] `formatSpawnRefusal` emits sibling-pool retry hint when a pooled lane is both limit-blocked and unhealthy
- **Location:** `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-limit-gate.ts:100,240`
- **Scenario:** `antigravity` has `claude-gpt` at-limit AND 3 recent crashes (unhealthy). `spawnGateVerdict` returns `laneBlock ?? laneHealthBlock` -> `block.kind === 'recent-failure'` (not `'health'`). `formatSpawnRefusal` only checks `block.kind === 'health'` at line 240 and prints `Retry this lane with "model": "gemini-..."`, which immediately fails the lane-wide health gate.
- **Fix:** Guard line 240 with `block.kind === 'health' || laneHealthBlock(limit, now) !== undefined`.
