# Code Review — TASK_2026_2405_c2fb (`ptah_lane_usage` & Local Limit Evidence)

**Verdict: REQUEST CHANGES**

Scope reviewed: `git diff main...HEAD` (commits `6a5bfa2425`, `d4469761fa`, `17852237a7`, `434ccfed47`) against `.ptah/specs/TASK_2026_2405_c2fb/implementation-plan.md` (U1–U12, Components 1–7), `decisions.md` (D1–D5), and batch reports 1–3.

---

## Findings

### 1. [major] Duplicate ` · no usage source` suffix in `alternativeLine` for `recent-failure` lanes

- **Location:** `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-limit.formatter.ts:359-371`
- **Problem:** When a lane has a `recent-failure` block, no windows (`windows.length === 0`), and `hasNoUsageSource(limit)` is `true` (e.g., synthetic `no-usage-source` Grok), line 360–363 appends ` · no usage source` onto `parts[0]`. Immediately afterward, the `if / else if` chain at lines 365–371 skips `windows.length > 0` and `!evidence && !recent`, and enters `else if (hasNoUsageSource(limit))` at line 369, executing `parts[0] += ' · no usage source'` a second time.
- **Concrete failing scenario:** Calling `formatAlternatives([grok, roomLane], { now })` (the U7 Grok fixture) renders:
  ```
  - grok: at limit, recent usage-limit failure, reset unknown [error-derived] · no usage source · no usage source
  ```
  instead of the U7-required `- grok: at limit, recent usage-limit failure, reset unknown [error-derived] · no usage source`. The test at `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-limit.formatter.spec.ts:1050-1052` did not catch this because it asserts `.toContain(...)` on the prefix rather than matching the full line.
- **Suggested fix:** Remove `${noSource}` from lines 360–363 so line 369–370 appends ` · no usage source` once when `windows.length === 0` (matching the `evidence` branch above it); or, if `· no usage source` should also appear when a `no-usage-source` lane has ledger windows, guard line 369 with `else if (evidence && hasNoUsageSource(limit))`. Tighten `agent-limit.formatter.spec.ts:1050` to assert the full line (e.g. split lines or end-of-line anchor).

---

### 2. [major] Outcomes are sliced to 20 before `deriveLaneLimitVerdict` and per-pool splitting

- **Location:** `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-limit-evidence.ts:187-225`
- **Problem:** `LaneOutcomeReader.recentOutcomes` returns up to `READ_LIMIT` (2,000) rows in the window (`libs/backend/lane-outcomes/src/lib/lane-outcome-reader.service.ts:22,67-72`). `laneEvidence()` immediately truncates `outcomes` to `MAX_RECENT_OUTCOMES` (`20`) at line 190 and feeds that truncated `recentOutcomes` into `deriveLaneLimitVerdict` for both pooled lanes (line 205) and non-pooled lanes (line 220). Truncating before pool filtering and verdict derivation drops valid in-window evidence.
- **Concrete failing scenario:**
  1. **Pooled lane (Antigravity):** Gemini hits a usage limit 2 hours ago (with no Gemini success since). Over the next hour, the Claude/GPT pool runs 20 successful tasks. `outcomes` has 21 rows; slicing to the newest 20 drops the Gemini usage-limit outcome before `inPool(providerId, 'antigravity/gemini', o.model)` runs. `deriveLaneLimitVerdict` sees `outcomes: []` for Gemini and reports `verdict: 'unknown'` instead of `'at-limit'`.
  2. **Non-pooled lane:** A lane hits a usage limit, then records 20 non-usage-limit failures/stops (e.g. timeouts or user cancellations) within the 24 h window. The usage-limit failure is row #21 and is dropped, flipping the verdict from `at-limit` to `unknown`. In addition, `usageLimitFailures` is capped at 20 even when more failures occurred.
- **Suggested fix:** Pass the full `outcomes` array (filtered by `inPool` for pooled lanes) into `deriveLaneLimitVerdict`, and use the compact 20-item `recentOutcomes` slice only for the returned `LaneLocalEvidence.recentOutcomes` field.

---

### 3. [major] Pooled-lane `local.usageLimitFailures` and `local.lastSuccessAt` come only from the single winning pool verdict

- **Location:** `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tools/lane-usage.report.ts:338-368` (paired with `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-limit-evidence.ts:216`)
- **Problem:** For a pooled lane (Antigravity), `evidence.lane` is `worstLaneLimitVerdict(poolVerdicts)`, which returns the single worst pool's `LaneLimitVerdict` (with ties broken by first pool). `localEntry()` reads `count`, `lastAt`, and `lastSuccessAt` strictly from `evidence.lane` (lines 354–355, 365), while building `usageLimitFailures.models` from `evidence.recentOutcomes` across **all** pools (lines 344–350). The counts and timestamps therefore drop every other pool's local evidence and can contradict `models`.
- **Concrete failing scenario:** Antigravity's `claude-gpt` pool is `near-limit` (from provider windows, severity 2) with 0 local failures and no recent successes; its `gemini` pool is `unknown` (severity 1) with 2 recent usage-limit failures on `gemini-2.5-pro` followed by a success 5 minutes ago. `worstLaneLimitVerdict` picks `claude-gpt`. The report emits `local.usageLimitFailures: { count: 0, models: ["gemini-2.5-pro"] }` (count `0` alongside non-empty `models`, `lastAt` omitted) and omits `lastSuccessAt`. The same contradiction happens when both pools are `at-limit` (`claude-gpt` via windows with 0 local failures, `gemini` via 3 local failures), because `claude-gpt` wins the tie.
- **Suggested fix:** Compute lane-wide `usageLimitFailures` (`count`, `lastAt`) and `lastSuccessAt` from the lane's full `outcomes` and `stops` (rather than reading them off the winning pool's `LaneLimitVerdict`) so they stay consistent with `models`, `lastStop`, and `spend` without double-counting unpooled records across pools.

---

### 4. [major] Unhandled promise rejection when `reader.recentOutcomes` rejects after the 2 s timeout

- **Location:** `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-limit-evidence.ts:142-167`
- **Problem:** `readOutcomes()` races `reader.recentOutcomes(laneId, { sinceMs })` directly against a 2,000 ms timeout via `Promise.race` (lines 147–150). If the timeout resolves first, `readOutcomes()` returns `undefined` while the underlying `recentOutcomes` promise remains in flight with no `.catch()` handler attached. If that promise later rejects, Node/Electron emits an unhandled promise rejection. (Also, `timer` at line 144 does not call `timer.unref?.()`, unlike `lane-limit-lookup.service.ts:208`.)
- **Concrete failing scenario:** A slow outcome reader takes 2.5 s and then rejects with a storage error. At 2.0 s `Promise.race` settles with `READ_TIMED_OUT` and returns `undefined`; at 2.5 s the rejected promise triggers `unhandledRejection` in the Electron main process.
- **Suggested fix:** Attach a rejection handler to the reader promise before racing (e.g. wrap `reader.recentOutcomes(...)` in an async helper that catches and returns a sentinel / logs only before timeout, matching `LaneLimitLookupService.readLane`), and call `timer?.unref?.()` at line 144.

---

### 5. [major] `fitReport` does not guarantee staying within `LANE_USAGE_RESULT_BUDGET`, risking mid-JSON truncation

- **Location:** `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tools/lane-usage.report.ts:491-536`
- **Problem:** U10 requires that the rendered report always fits within `LANE_USAGE_RESULT_BUDGET` (`24,000` chars / `9,600` tokens) so the budget engine never cuts the JSON. In `fitReport()`, steps 3 and 4 skip every `at-limit` and `near-limit` lane (`if (isPressed(lane)) return lane;`), and line 535 returns `current` unconditionally even if `fitsLaneUsageBudget(JSON.stringify(current))` is still `false`. Because `ptah_lane_usage` is registered with `'preformatted'` in `TOOL_CONTENT_HINTS` (`tool-result-budget.ts:188`), an over-budget payload gets prefix-sliced by `tool-result-budget.ts` into invalid JSON.
- **Concrete failing scenario:** A roster of 45+ lanes that are all `at-limit` or `near-limit` (e.g., many Ptah CLI lanes sharing an exhausted account or a provider outage): steps 1–2 drop `spend` and `owner.evidence`, steps 3–4 do nothing to pressed lanes, and `JSON.stringify(current)` exceeds 24,000 chars. The same occurs with ~110+ non-pressed lanes even after step 4. The budget engine then slices the output mid-JSON.
- **Suggested fix:** Add fallback reduction steps when steps 1–4 still exceed budget: (5) reduce pressed lanes to their verdict core (`lane`, `name`, `verdict`, `basis`, `why`, `read`, `suggestedAction`, dropping `statusLines`/`source`/`owner`/`local`/`windows`/`pools`), and (6) as a final guarantee, drop trailing entries from `lanes` (optionally recording `omittedLanes`) until `fitsLaneUsageBudget(JSON.stringify(current))` is `true`.

---

### 6. [minor] Pooled lane with `includeLocalEvidence: false` (or `unavailable`) can report a top-level `verdict` softer than its worst pool

- **Location:** `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tools/lane-usage.report.ts:181-191, 434-435`
- **Problem:** When `evidence?.lane` is absent (`includeLocalEvidence: false` or `localEvidence: { unavailable: true }`), `verdictOf(limit, undefined, now)` calls `engineOf(limit, now)`, which runs `laneBlock(limit, now)` on `limit.state.windows`. For a pooled lane, `classifyLaneState` (`libs/shared/src/lib/utils/plan-limits/lane-state.ts:397-400`) populates `limit.state.windows` with only the single worst pool's windows (first pool wins ties). If two pools tie at `near-limit` and only the second pool has a fresh 100% `full-window` block (no exhaustion evidence), `limit.state.windows` contains only the first pool's non-100% window, so top-level `verdict` misses the `at-limit` block that `pools[1]` and `alternatives.atLimit` report.
- **Concrete failing scenario:** `runLaneUsage({ includeLocalEvidence: false }, agent)` on Antigravity where `claude-gpt` is `near-limit` at 92% and `gemini` is `near-limit` at 100% (no exhaustion record). `pools[1].verdict` is `'at-limit'` and `alternatives.atLimit` includes `'antigravity · Gemini'`, yet top-level `verdict` is `'near-limit'` and `suggestedAction` is `'spawn-with-care'`.
- **Suggested fix:** In `laneEntry()`, when `pools` is defined and `evidence?.lane` is absent, roll up `{ verdict, basis }` from the computed `pools` using `worstLaneLimitVerdict` (matching F3 in `attachLaneEvidence`).

---

### 7. [minor] `spend.since` stamps `now - recentWindowHours` onto `snapshot.localUsage`

- **Location:** `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tools/lane-usage.report.ts:308-321`
- **Problem:** When `limit.snapshot?.localUsage` is present, `spendEntry()` emits `since: iso(since) ?? ''` where `since` is `now - recentWindowHours * 3_600_000`. However, `PlanLocalUsage` (`libs/shared/src/lib/types/plan-limit.types.ts:171-196`) reflects the CLI's or provider's own aggregation window (`localUsage.range`, e.g., billing month or 30 d), not `recentWindowHours`. (Also, for request-metered `provider-api` sources such as Ollama Cloud, `localUsage.requests` is not surfaced while `tokens`/`costUsd` are `0`.)
- **Concrete failing scenario:** Caller invokes `ptah_lane_usage({ recentWindowHours: 1 })` on a lane whose snapshot carries 30-day `localUsage` (`tokens: 5_000_000`, `estimatedCostUsd: 42`). The output reports `since` as 1 hour ago, misrepresenting 30 days of spend as 1 hour of spend.
- **Suggested fix:** For `snapshot.localUsage`, report `range` (or `observedAt`) instead of fabricating `since = now - recentWindowHours`, and surface `requests` when present.

---

### 8. [minor] Exported `engineOf()` misclassifies `recent-failure` as `basis: 'windows'` if passed an already-evidenced `AgentLimitWithEvidence`

- **Location:** `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-limit-evidence.ts:55-75`
- **Problem:** `engineOf` is exported with parameter type `AgentLimitWithEvidence` and comment *"The engine state and basis before evidence, as the spawn gate sees it."* Because it delegates directly to `laneBlock(limit, now)` (which checks `recentFailureBlock(limit)` first), passing any limit that already has `recent-failure` `localEvidence` falls into the ternary's `else` branch at line 66 and returns `{ state: 'at-limit', basis: 'windows' }`. Current callers avoid this only by accident of call order (`attachLaneEvidence` runs before attaching `localEvidence`; `verdictOf` calls `engineOf` only when `evidenceVerdict` is `undefined`).
- **Concrete failing scenario:** A caller passes an evidenced Grok `AgentLimitWithEvidence` to `engineOf(limit, now)` expecting `{ state: 'unknown', basis: 'none' }`, and receives `{ state: 'at-limit', basis: 'windows' }`.
- **Suggested fix:** Strip `localEvidence` before calling `laneBlock`: `const block = laneBlock({ ...limit, localEvidence: undefined }, now);`.

---

### 9. [minor] Test gaps

- **Location:**
  - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tools/lane-usage.tool.spec.ts`
  - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-limit.formatter.spec.ts:1050`
  - `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.limits.spec.ts:432-451`
  - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-caller-policy.spec.ts`
- **Problem / concrete gaps:**
  1. **No pooled-lane (Antigravity) fixture at tool level** (known gap): directly allowed Findings 3 and 6 to pass undetected. Add fixtures covering mixed pool states (`near-limit` + `recent-failure`, tied `at-limit`, and `includeLocalEvidence: false` with a `full-window` pool).
  2. **Formatter `grok` alternatives assertion uses `.toContain`** (`agent-limit.formatter.spec.ts:1050`), masking Finding 1's duplicate ` · no usage source`.
  3. **No >20-outcome fixture in `agent-namespace.limits.spec.ts`**: Would have caught Finding 2 (verdict truncation at 20 outcomes). Also note the known gap that `spend` in `lane-usage.report.ts:322` sums at most 20 outcomes (`recentOutcomes`).
  4. **No late-rejecting slow reader test** (`agent-namespace.limits.spec.ts:432-451` uses a never-settling promise): Add a test where `recentOutcomes` rejects after the 2 s timer fires to guard Finding 4.
  5. **No over-budget pressed-lane fixture in `lane-usage.tool.spec.ts:407-430`**: The 60-lane U10 test uses 60 `confirmed-room` lanes, never exercising Finding 5 (45+ `at-limit`/`near-limit` lanes).
  6. **No explicit `ptah_lane_usage` privilege test in `mcp-caller-policy.spec.ts`**: Add assertions that `toolClass('ptah_lane_usage') === 'agent-control'` and `isToolPermitted('ptah_lane_usage', ...)` is `false` for `'read-only'` and `'lane-report'` and `true` for `'privileged'`.

---

### 10. [nit] `lanes` schema checks `.max(128)` after `.trim()` and `null` args silently default to `{}`

- **Location:** `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tools/lane-usage.tool.ts:14`; `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tools/lane-usage.handler.ts:55,112`
- **Problem:** `z.string().trim().min(1).max(128)` checks length only after trimming, so a whitespace-padded string of arbitrary length (e.g. `' '.repeat(10_000) + 'codex'`) passes validation. Separately, `input ?? {}` treats explicit `null` as `{}` instead of failing strict object parsing.
- **Concrete failing scenario:** `runLaneUsage({ lanes: [' '.repeat(10_000) + 'codex'] }, agent)` and `runLaneUsage(null, agent)` both succeed instead of returning a validation error.
- **Suggested fix:** Enforce an untrimmed max bound before `.trim()` (e.g. `z.string().max(128).trim().min(1)`), and default only when `input === undefined`.

---

## Areas Checked With No Findings

- **Core verdict logic (`libs/shared/src/lib/utils/lane-limit-evidence.ts`):** `deriveLaneLimitVerdict` and `worstLaneLimitVerdict` match U4, F2 edge cases 1 & 2, `RECENT_FAILURE_RETRY_MS` sharing with `lane-limit-classifier.ts`, and `laneStateSeverity` ordering in `lane-state.ts:448-453`. All 23 unit tests pass.
- **Synthetic snapshot ledger lookup (U9, `lane-limit-lookup.service.ts:242-260`):** `grok` without owner, shared `copilot` placeholder, and `copilot`/`cursor`/`pi` without owner all delegate cleanly to `snapshotWithoutRead(synthetic, NO_USAGE_SOURCE, this.ledger)`.
- **Spawn-gate isolation:** Verified every `lookupAgentLimits` call in `protocol-dispatcher.ts` (`:1523`, `:1707`) and `mcp-stdio/agent-tool.dispatcher.ts` (`:551`, `:636`, `:703`). None of the spawn paths pass `includeLocalEvidence`, `allowCliFallback`, or `refresh`; `agent-namespace.builder.ts:1141-1155` preserves `options === undefined` untouched for spawn callers. Only HTTP `ptah_agent_list` (`allowCliFallback: true, includeLocalEvidence: true`) and stdio `agent_list` (`includeLocalEvidence: true`) opt in.
- **`refresh:true` & billing guard (D3, U8):** `LaneLimitLookupService` forwards `refresh` only when explicitly set (`lane-limit-lookup.service.ts:221,272`). Verified `PlanUsageService.getOwnerSnapshot` (`plan-usage.service.ts:296,318-332`) and `readAntigravityCliUsage` (`antigravity-cli-usage.source.ts:445-456`): the process-lifetime `disabledBy === 'billed'` breaker runs before `options.refresh`, and manual refreshes remain paced by `ANTIGRAVITY_CLI_REFRESH_MIN_GAP_MS` (10 s).
- **Privilege policy & tool wiring (U12):** `ptah_lane_usage` is listed in `AGENT_CONTROL_TOOLS` (`mcp-caller-policy.ts:104`), absent from `READ_TOOLS` and `LANE_REPORT_TOOLS` (privileged callers only), deferred (not in `ALWAYS_EAGER_TOOLS`), governed by the `agent` toggle in `effective-tool-list.ts:199`, annotated `{ readOnlyHint: true, openWorldHint: true }`, and mirrored on `ptah.agent.usage`.
- **Electron DI & D5 scope boundaries:** `ptah-api-builder.service.ts:1470-1478` resolves `LANE_OUTCOME_TOKENS.READER` lazily with `container.isRegistered(..., true)`, keeping `apps/ptah-electron/src/di/expected-resolvable.ts` untouched and degrading gracefully when unregistered. No D5-forbidden files (`auth-providers`, `plan-limit.types.ts`, `utils/plan-limits/*`, `model-pools.ts`, `acp-runtime`, `agent-sdk`, `usage-analytics`, frontend) were modified.

---

## Focused Verification Run

- `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/utils/lane-limit-evidence.spec.ts` — PASS (1 suite, 23 tests)
- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.spec.ts` — PASS (1 suite, 36 tests)
- `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath ...` (6 suites: `lane-usage.tool.spec.ts`, `agent-limit.formatter.spec.ts`, `agent-namespace.limits.spec.ts`, `tool-result-budget.spec.ts`, `mcp-caller-policy.spec.ts`, `agent-spawn-limits.transport.spec.ts`) — PASS (6 suites, 220 tests)
