# Logic Re-Review — Fix Round (Findings 1–3)

**Verdict:** APPROVED (0 Blocking, 0 Serious, 0 Moderate, 0 Minor)

## Finding Resolution
1. **Deterministic non-starts** — Resolved.
   - `libs/backend/review-core/src/lib/lanes/review-lane-usage.ts:37-48` adds optional `code?: 'unavailable' | 'capacity'` on `ReviewLaneSpawnError` while preserving 3-arg construction and returning existing instances unchanged in `from()`.
   - `apps/ptah-electron/src/services/review/review-lane-gateway.ts:107-116,242,287,300` classifies `LaneModelBlockedError`, `AuthRequiredError` (including Codex native-runtime refusal), `planRefusal`, native-provider refusal, missing CLI, missing lane/registry, and `SpawnAgentFailure` statuses as `code: 'unavailable'`, and applies `spawnFailureCode` to both system and profile spawn paths.
   - `libs/backend/review-core/src/lib/lanes/review-lane.runner.ts:96-106,219-224` prefers typed `code` over legacy message matching and excludes only when `!error.spawned && refusal === 'unavailable'`.
2. **Manager saturation** — Resolved.
   - `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:440,792,3935` defines `AgentCapacityError extends Error` (exported via `libs/backend/cli-agent-runtime/src/lib/cli-agents/index.ts:13`) and throws it on both `beginSpawn` and `reserveSpawnSlot` with the exact existing user-facing message. Non-breaking for `platform-cli`, `cli-engine`, and all callers catching `Error` or matching the text.
   - `review-lane-gateway.ts:110` maps `AgentCapacityError` to `code: 'capacity'`; `review-lane.runner.ts:232-233` returns `{ status: 'partial', reason: 'review-capacity', lane }` without excluding the lane.
3. **Registration failure after handle creation** — Resolved.
   - `apps/ptah-electron/src/services/review/review-lane-gateway.ts:308-315,270-271` aborts `result.handle`, throws `ReviewLaneSpawnError.from(error, code !== 'unavailable', null, code)`, calls `manager.failSpawn(admission, error)`, and preserves the inner error through `spawn()`'s outer `ReviewLaneSpawnError.from`. Ambiguous failures report `spawned: true` (charged); deterministic pre-turn refusals (e.g., native-provider rejection) report `spawned: false, code: 'unavailable'` (refunded + excluded).

## Regression & Wiring Checks
- **Transient errors:** `spawnFailureCode` and `nonStartCode` return `undefined` for transient errors; `excludeUnavailableLane` is never called for them or for `spawned: true` failures.
- **Single budget settle (`chargeBudget`):** `review-lane.runner.ts:201,214,219-220,279` initializes `chargeBudget = false`, sets `true` immediately before `gateway.spawn`, resets `false` only on `ReviewLaneSpawnError` with `!error.spawned`, and settles once in `finally` via `lease.settle(chargeBudget)`. Pre-spawn preparation/abort/deadline failures refund; started and ambiguous spawn failures charge.
- **`usedLanes` wiring:** Consistently threaded from `lens-stage.runner.ts:67` (completed lenses only, preserved across failovers) -> `review-lane.runner.ts:64,155` -> `review-lane-attempt.ts:43,123` -> `review-lane-selection.ts:46,152`.
