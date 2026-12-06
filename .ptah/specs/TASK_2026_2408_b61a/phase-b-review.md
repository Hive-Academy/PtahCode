# Phase B Code-Logic Review — TASK_2026_2408_b61a

VERDICT: REVISE

Commits reviewed (branch `feat/limit-window-reset`, combined Phase B diff):
- `ab889a46e9` (Batch 6) — `libs/backend/lane-routing/src/lib/{pipeline/recent-limit.{ts,spec.ts},ranking/candidate.types.ts,brief/warnings.{ts,spec.ts}}`
- `ba4db52610` (Batch 7) — `libs/backend/vscode-lm-tools/src/lib/code-execution/{agent-limit-evidence.types.ts,namespace-builders/agent-limit-evidence.ts,namespace-builders/agent-namespace.limits.spec.ts}`
- `a35eef08de` (Batch 8) — `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/{agent-limit.state.ts,spawn-route-resolver.spec.ts,tools/lane-usage.report.ts,tools/lane-usage.tool.spec.ts}`

---

## Summary of Checklist Verification

1. **Batch 6 (`lane-routing`) — Sound.**
   - `RecentUsageLimit.windowKind?: PlanWindowKind` (`libs/backend/lane-routing/src/lib/ranking/candidate.types.ts:17,55`) imports `PlanWindowKind` type-only.
   - `recentLimitOf()` (`libs/backend/lane-routing/src/lib/pipeline/recent-limit.ts:33-58`) copies `verdict.windowKind` only when defined (`:56`), acts strictly on `verdict === 'at-limit' && basis === 'recent-failure'` (`:50`), and `applyRecentLimits()` (`:65-77`) preserves the R21.1 `near-limit` mapping without excluding lanes or downgrading an engine `at-limit` lane (D6).
   - `recentLimitDetail()` (`libs/backend/lane-routing/src/lib/brief/warnings.ts:55-66`) appends `${recent.windowKind} window` when defined (`:64`); longest possible output fits well inside `WARNING_DETAIL_MAX` (120, `routing-constants.ts:255`), and `deriveLaneLimitVerdict` (`lane-limit-evidence.ts:237,284`) already guards `!= null` so `null` cannot leak into `windowKind`.
   - New specs in `recent-limit.spec.ts:46-93` and `warnings.spec.ts:34-60` are non-vacuous and verify both the R1 confirmed-room override and the PR #1680 ledger-stop non-override regression.

2. **Batch 7 (`agent-limit-evidence`) — Sound.**
   - `LaneLocalOutcome` (`libs/backend/vscode-lm-tools/src/lib/code-execution/agent-limit-evidence.types.ts:35-36`) and `compactOutcome()` (`libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-limit-evidence.ts:94-108`) now preserve `limitWindowKind` and `limitResetAt` through `recentOutcomes`, closing the earlier Blocking review finding so persisted outcome resets survive the 30-minute `AgentProcessInfo` TTL into `route-namespace.builder.ts:193` -> `recentLimitOf()`.
   - `laneStops()` (`agent-limit-evidence.ts:155-162`) spreads `stopWindowKind` and `stopResetSource` only when defined, feeding both `deriveLaneLimitVerdict` and `lastStop`/`usageLimitStops`.
   - No other function in `agent-limit-evidence.ts` was touched, keeping the diff disjoint from reader changes. Both new tests in `agent-namespace.limits.spec.ts:433-486` are non-vacuous.

3. **Batch 8 (`lane-usage.report.ts`, `agent-limit.state.ts`, `spawn-route-resolver.spec.ts`) — Two Moderate logic bugs and test-coverage gaps (Findings 1–4).**
   - `suggestedAction()` (`lane-usage.report.ts:569-580`) clamps finite `resetsAt` to `Math.max(resetsAt, now)` and safely falls back to `wait-until:unknown` for `undefined`/`NaN`/`Infinity`.
   - `whyOf()`'s `rawBlock.kind !== 'recent-failure'` guard (`lane-usage.report.ts:261`) correctly preserves `recentFailureBlock()`'s intentional `resetsAt: undefined` when `resetEstimated` is true (`agent-limit.state.ts:234`), preventing estimated resets from overwriting `reset unknown` before the `; retry estimated after ... (estimated)` suffix.
   - `verdictCore()` (`lane-usage.report.ts:797`) retains `limitWindowKind` under budget truncation, and `localEntry()` (`:452`) emits `stopWindowKind` through `compact()`.
   - However, `laneEntry()`'s `limitWindowKind` expression (`:638`) falls through across pools when the earliest pool reset has no `windowKind` (Finding 1), and `whyOf()`'s R3 alignment predicate (`:259-266`) misses R3's elapsed (`<= now`) and non-finite engine-reset replacement branches (Finding 2).

4. **Ownership boundary — Respected.**
   - None of the 3 commits touch auth-providers quota readers, the plan-limit ledger, `plan-usage.service.ts`, shared `PlanWindowKind`/plan-limit type definitions (only type-only imports), plan-limits utils, `acp-runtime`, `agent-sdk`, `usage-analytics`, or any frontend file.

5. **Verification run during review:**
   - `ptah_get_diagnostics` on `lane-routing` changed files: 0 errors, 0 warnings (`clean: true`). (`ptah_get_diagnostics` on `vscode-lm-tools` timed out at 45s; focused `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json` exited 0.)
   - Focused Jest (`--runInBand --coverage=false --runTestsByPath`):
     - `lane-routing` (`recent-limit.spec.ts`, `warnings.spec.ts`): 2/2 suites, 16/16 tests passed.
     - `vscode-lm-tools` (`agent-namespace.limits.spec.ts`, `spawn-route-resolver.spec.ts`, `lane-usage.tool.spec.ts`): 3/3 suites, 102/102 tests passed.

---

## Findings

### 1. [Moderate] `laneEntry()` leaks a different pool's `windowKind` onto `limitWindowKind` when the earliest pool reset has no `windowKind`

- **Locations:**
  - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tools/lane-usage.report.ts:628-638`
  - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tools/lane-usage.tool.spec.ts:353-381`
- **One-line summary:** Using `poolReset?.windowKind ?? evidence?.lane.windowKind` falls through to the worst pool's `windowKind` whenever the earliest-resetting pool supplied `poolReset` with `windowKind: undefined`, and the pool test is vacuous for `earliestPoolReset().windowKind`.
- **Problem:**
  1. When a pooled lane (e.g. `antigravity`) has two `at-limit` pools — Pool 0 (`Claude and GPT models`) blocked by a parsed weekly failure resetting at `NOW + 3h` (`windowKind: 'weekly'`), and Pool 1 (`Gemini Models`) blocked by an engine window (or a failure without a window kind) resetting earlier at `NOW + 1h` (`windowKind: undefined`):
     - `agent-limit-evidence.ts:290` sets `evidence.lane = worstLaneLimitVerdict([pool0, pool1])`, which breaks `at-limit` ties in pool order and returns Pool 0 (`resetsAt: NOW + 3h`, `windowKind: 'weekly'`).
     - `earliestPoolReset()` (`lane-usage.report.ts:509-536`) selects Pool 1 (`poolReset = { resetsAt: NOW + 1h }`, `windowKind: undefined`), so `suggestedAction()` reports `wait-until:<NOW + 1h>`.
     - At `lane-usage.report.ts:638`, `limitWindowKind: poolReset?.windowKind ?? evidence?.lane.windowKind` sees `poolReset.windowKind === undefined` and falls through to `evidence?.lane.windowKind` (`'weekly'`). The lane row then pairs Pool 1's 1-hour `wait-until` with Pool 0's 3-hour `'weekly'` window kind, contradicting the contract on `LaneUsageLane.limitWindowKind` (`:115`: *"the local evidence that supplied the reset"*).
  2. The new pool test `a parsed pool reset carries its window kind to the lane row` (`lane-usage.tool.spec.ts:353-381`) leaves Pool 0 `unknown` and puts only Pool 1 `at-limit`. Consequently `evidence.lane` equals Pool 1 (`evidence.lane.windowKind === 'weekly'`), so the test still passes if `earliestPoolReset()` drops `windowKind` entirely, and never catches the `??` fallthrough bug.
- **Fix:**
  - In `lane-usage.report.ts:638`, branch on whether `poolReset` itself supplied the reset rather than coalescing `poolReset?.windowKind`:
    ```ts
    limitWindowKind:
      poolReset !== undefined ? poolReset.windowKind : evidence?.lane.windowKind,
    ```
  - In `lane-usage.tool.spec.ts`, make the pool `windowKind` test put **both** pools `at-limit` with different resets and kinds:
    1. Pool 0 `at-limit` later (`NOW + 3 * HOUR`, e.g. `'five_hour'` or engine-only) and Pool 1 `at-limit` earlier (`NOW + HOUR`, `'weekly'`) -> assert `suggestedAction` is `NOW + HOUR` and `limitWindowKind` is `'weekly'` (proves `earliestPoolReset` supplies `windowKind`, not `evidence.lane`).
    2. Pool 0 `at-limit` later (`NOW + 3 * HOUR`, `'weekly'`) and Pool 1 `at-limit` earlier (`NOW + HOUR`, no `windowKind`) -> assert `suggestedAction` is `NOW + HOUR` and `limitWindowKind` is `undefined` (proves no fallthrough from `evidence.lane`).

---

### 2. [Moderate] `whyOf()` R3 alignment misses elapsed (`<= now`) and non-finite engine `resetsAt` values, causing `why` and `suggestedAction` to disagree

- **Location:** `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tools/lane-usage.report.ts:259-277`
- **One-line summary:** `whyOf()` only aligns `rawBlock.resetsAt` when it is `undefined` or strictly greater than `evidenceVerdict.resetsAt`, leaving elapsed (`<= now`) or `NaN` engine resets un-aligned while still appending R3's `(${windowKind} window)` suffix.
- **Problem:**
  - Under Rule R3 (`libs/shared/src/lib/utils/lane-limit-evidence.ts:306-323`), an `at-limit` engine verdict adopts `parsedFutureReset.at` (and sets `windowKind`) whenever `!(finite(engine.resetsAt) && engine.resetsAt > now && engine.resetsAt <= parsedFutureReset.at)` — specifically including when `engine.resetsAt` is **elapsed (`<= now`)** or **non-finite (`NaN`)**.
  - An elapsed `rawBlock.resetsAt` reaches `whyOf()` whenever (a) `limit.state` was classified at lookup time `t1 < window.resetsAt` and rendered at `now = t2 >= window.resetsAt`, or (b) a window carries an older `window.resetsAt <= now` alongside a future `window.exhaustion.resetsAt > now` (`window-state.ts:118-128` keeps the window `at-limit` via `exhaustion.resetsAt`, then `atLimitBlock()` at `agent-limit.state.ts:178` reads `reason.window.resetsAt ?? reason.evidence.resetsAt` and picks the elapsed `window.resetsAt`).
  - `whyOf()` (`lane-usage.report.ts:259-266`) checks only:
    ```ts
    (rawBlock.resetsAt === undefined || evidenceVerdict.resetsAt < rawBlock.resetsAt)
    ```
    When `rawBlock.resetsAt <= now` (so `rawBlock.resetsAt < evidenceVerdict.resetsAt`) or `NaN` (`< NaN` is `false`), this guard is `false`. `block` retains the elapsed (or `NaN` -> `resets unknown` via `formatToolUtc`) engine timestamp, while `:272-275` still appends ` (${evidenceVerdict.windowKind} window)`. Thus `why` prints the stale/elapsed engine reset tagged with the local window kind, while `suggestedAction` prints `wait-until:<future parsed reset>`.
- **Fix:**
  - Match R3's exact replacement predicate in `lane-usage.report.ts:259-266`:
    ```ts
    const block =
      rawBlock &&
      rawBlock.kind !== 'recent-failure' &&
      evidenceVerdict?.resetsAt !== undefined &&
      Number.isFinite(evidenceVerdict.resetsAt) &&
      (rawBlock.resetsAt === undefined ||
        !Number.isFinite(rawBlock.resetsAt) ||
        rawBlock.resetsAt <= now ||
        evidenceVerdict.resetsAt < rawBlock.resetsAt)
        ? { ...rawBlock, resetsAt: evidenceVerdict.resetsAt }
        : rawBlock;
    ```
  - Add a regression test in `lane-usage.tool.spec.ts` for an engine `at-limit` block whose `resetsAt <= now` paired with a future parsed local reset, verifying `why` and `suggestedAction` cite the same future reset.

---

### 3. [Minor] Vacuous pin-spawn regression test and untested Batch 8 branches

- **Locations:**
  - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts:305-324`
  - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tools/lane-usage.tool.spec.ts:318-328,383-410`
- **One-line summary:** The new `spawn-route-resolver.spec.ts` test mocks `rankForSpawn` directly to `kind: 'chosen'` without exercising any limit state or parsed reset, and several new Batch 8 code paths lack direct assertions.
- **Problem:**
  1. `spawn-route-resolver.spec.ts:305-324` (`a pin to a lane whose engine is confirmed-room with a parsed future reset still spawns`) mocks `deps.route.rankForSpawn` to return `{ kind: 'chosen', ... }`. No confirmed-room engine state, parsed reset, or `near-limit` ranking runs; in addition, when a `near-limit` penalty causes another lane to outscore the pin, `rankForSpawn` returns `{ kind: 'pin-held', reason: 'ranked-lower' }` (already covered at `:293-298`), not `'chosen'`. The test is therefore vacuous for the scenario named in its title (though the underlying R21.1 invariant is sound via `recent-limit.spec.ts:67-81` + `spawn-route-resolver.spec.ts:292-303`).
  2. `lane-usage.tool.spec.ts:318-328` tests Requirement 4 AC2 end-to-end, but because `deriveLaneLimitVerdict` (`lane-limit-evidence.ts:368`) already clamps estimated resets to `>= now`, removing the new belt clamp at `lane-usage.report.ts:575-579` would not fail this test.
  3. Three newly added Batch 8 behaviours have no dedicated assertions in `lane-usage.tool.spec.ts`: (a) `verdictCore()` (`lane-usage.report.ts:797`) preserving `limitWindowKind` under budget truncation, (b) `localEntry()` (`:452`) emitting `local.lastStop.stopWindowKind`, and (c) `whyOf()`'s `rawBlock.kind !== 'recent-failure'` exclusion (`:261`) keeping `reset unknown` + `; retry estimated after ... (estimated)` + ` (<kind> window)` when an estimated recent-failure carries a `windowKind`.
- **Fix:**
  - Optionally add targeted assertions in `lane-usage.tool.spec.ts` for an elapsed non-evidence reset hitting `suggestedAction()`'s clamp, `verdictCore()` truncation with `limitWindowKind`, `local.lastStop.stopWindowKind`, and an estimated `recent-failure` with `windowKind`. In `spawn-route-resolver.spec.ts`, either also assert the `pin-held`/`ranked-lower` case under `advise`/`enforce` or clarify the test title to match the resolver-seam contract it actually checks.

---

### 4. [Minor] Stale `LaneBlock` interface doc comment in `agent-limit.state.ts`

- **Location:** `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-limit.state.ts:143-145`
- **One-line summary:** The `LaneBlock` JSDoc still states `recent-failure` only applies to an unmeasured (`unknown`) engine, contradicting the updated three-way comment in `laneBlock()` at `:248-256`.
- **Problem:** Commit `a35eef08de` updated the stale comment inside `laneBlock()` (`:248-256`) to describe the three-way R21.1 rule, but left `LaneBlock`'s doc comment (`:143-145`) saying `` `recent-failure` is the shared evidence verdict (a recent usage-limit failure on a lane the engine could not measure) ``.
- **Fix:** Update lines `143-145` in `agent-limit.state.ts` to match the three-way rule (an unmeasured engine or a parsed future reset overriding a `confirmed-room`/`near-limit` engine).

---

VERDICT: REVISE


---

# Phase B Code-Logic Re-Review (Round 2) — TASK_2026_2408_b61a

VERDICT: APPROVED

Commit reviewed (branch `feat/limit-window-reset`):
- `a2964a76e8` — `fix(vscode-lm-tools): fix Phase B review findings, pin clock in grok tests`

---

## Resolution of Round 1 Findings

1. **[Moderate] `laneEntry()` leaks a different pool's `windowKind` onto `limitWindowKind` when the earliest pool reset has no `windowKind` — Resolved.**
   - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tools/lane-usage.report.ts:650-651`: now computes `limitWindowKind: poolReset !== undefined ? poolReset.windowKind : evidence?.lane.windowKind`. Once `earliestPoolReset()` supplies a pool reset, that pool's own `windowKind` (including `undefined`) stands rather than coalescing to another pool's kind via `evidence.lane`.
   - Regression coverage verified non-vacuous in `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tools/lane-usage.tool.spec.ts:376-458`:
     - `:376-414` puts both pools `at-limit` with distinct resets and window kinds (`Claude and GPT`: `five_hour` at `NOW + 3h`; `Gemini`: `weekly` at `NOW + 1h`) and asserts `wait-until:<NOW + 1h>` with `limitWindowKind: 'weekly'`; dropping `windowKind` from `earliestPoolReset()` would fall back to `evidence.lane` (`'five_hour'`) and fail.
     - `:416-458` puts Pool 0 `at-limit` via evidence (`weekly` at `NOW + 3h`) and Pool 1 `at-limit` via engine reading (`NOW + 1h`, no `windowKind`) and asserts `wait-until:<NOW + 1h>` with `limitWindowKind: undefined`; the prior `??` expression would leak `'weekly'` and fail.

2. **[Moderate] `whyOf()` R3 alignment misses elapsed (`<= now`) and non-finite engine `resetsAt` values — Resolved.**
   - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tools/lane-usage.report.ts:265-275`: replacement predicate now checks `rawBlock.resetsAt === undefined || !Number.isFinite(rawBlock.resetsAt) || rawBlock.resetsAt <= now || evidenceVerdict.resetsAt < rawBlock.resetsAt`, matching the exact negation of R3's keep-engine condition in `libs/shared/src/lib/utils/lane-limit-evidence.ts:310-315`. Because `engineOf()` (`agent-limit-evidence.ts:72-92`) reads `engine.resetsAt` from the same non-evidence `laneBlock()`, `rawBlock.resetsAt` equals `engine.resetsAt` for every non-`recent-failure` block, keeping `why` and `suggestedAction` aligned across every R3/R4 branch.
   - Regression coverage verified non-vacuous in `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tools/lane-usage.tool.spec.ts:489-540`: constructs an engine `at-limit` window with elapsed `resetsAt: NOW - HOUR` kept active by `exhaustion.resetsAt: NOW + 3 * HOUR`, paired with a parsed local reset `NOW + HOUR` (`weekly`), and asserts `basis: 'windows'`, `limitWindowKind: 'weekly'`, and both `suggestedAction` and `why` citing `NOW + HOUR` (not `NOW - HOUR` or `NOW + 3 * HOUR`).

3. **[Minor] Vacuous pin-spawn regression test and untested Batch 8 branches — Resolved (optional coverage items deferred, accepted).**
   - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts:305-329`: title and comment now accurately scope the test to the `spawn-route-resolver.ts` seam for a `chosen` pin result, cross-referencing `recent-limit.spec.ts:67-81` and the sibling `ranked-lower` test.
   - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tools/lane-usage.tool.spec.ts:274-291`: adds a non-vacuous regression test for `whyOf()`'s `rawBlock.kind !== 'recent-failure'` exclusion on an estimated retry with `limitWindowKind: 'weekly'`, asserting `reset unknown`, `retry estimated after <retry> (estimated)`, and `(weekly window)` together (removing the exclusion overwrites `reset unknown` and fails this test).
   - Deferral of the optional sub-items (direct assertions for `suggestedAction()`'s clamp belt on an elapsed non-evidence reset, `verdictCore()` truncation retaining `limitWindowKind`, and `local.lastStop.stopWindowKind`) is accepted as non-blocking; all three paths were verified sound in Round 1.

4. **[Minor] Stale `LaneBlock` interface doc comment in `agent-limit.state.ts` — Resolved.**
   - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-limit.state.ts:138-147`: updated to describe the three-way R21.1 rule, matching `laneBlock()` (`:249-257`).

---

## Sanity Check: `formatAgentList` Clock-Pinning Fix & D5 Root-Cause Claim

- **Root-cause diagnosis verified sound:** On `main`, `currentLaneLimitVerdict()` returned any `resetEstimated: true` verdict unchanged regardless of `now`. Batch 2's D5 re-read (`libs/shared/src/lib/utils/lane-limit-evidence.ts:423-444`) added `verdict.lastUsageLimitAt + RECENT_FAILURE_BLOCK_MS <= now` expiry for estimated-reset `recent-failure` verdicts so re-reads match `deriveLaneLimitVerdict()`. The 3 failing calls (`agent-limit.formatter.spec.ts:1053,1096` and `lane-usage.tool.spec.ts:314` in `a2964a76e8`) use a fixed historical fixture `NOW = Date.UTC(2026, 9, 3, 12, 0)` (two months behind real time), and at `a2964a76e8` `formatAgentList` had no `now` parameter and defaulted to real `Date.now()`. That caused D5 to expire `RECENT` as `block-elapsed` in those tests only.
- **Scope verified appropriate (not papering over a production bug):** Production callers pass freshly derived live evidence evaluated against real `Date.now()`. Pinning `jest.spyOn(Date, 'now').mockReturnValue(NOW)` inside `try { ... } finally { dateNowSpy.mockRestore(); }` around just the 3 affected test calls in `a2964a76e8` is minimal, properly scoped, and keeps out-of-batch production files untouched. *(Note: an uncommitted follow-up edit present in the working tree during verification replaces those 3 spies with an optional `now = Date.now()` 4th parameter on `formatAgentList` in `mcp-response-formatter.ts`, which is also clean and passes the focused suites.)*
- **Ownership boundary:** Respected (`a2964a76e8` touches only `vscode-lm-tools` `mcp-core` files: `lane-usage.report.ts`, doc comment in `agent-limit.state.ts`, and 3 spec files).
- **Verification run:** Focused Jest on `lane-usage.tool.spec.ts`, `spawn-route-resolver.spec.ts`, and `agent-limit.formatter.spec.ts` — 3/3 suites, 158/158 tests passed.

---

## Remaining Findings

None.

VERDICT: APPROVED
