VERDICT: REVISE

## Summary

Architecture review of `.ptah/specs/TASK_2026_2405_c2fb/implementation-plan.md` (with `context.md`, `decisions.md`, `research-usage-stack.md`).
Score: **6 / 10** (sound foundation, D5/Nx/refresh wiring verified, two serious logic/formatter gaps prevent clean implementation).
Moving to 7-8 requires fixing the formatter gaps in `agent-limit.formatter.ts` and the reset-expiry ordering in `deriveLaneLimitVerdict`; leaving them unaddressed would drop it to 4 (user-visible contradiction in `ptah_agent_list` and silent false negatives).

## Findings

### F1 — `alternativeLine` and `planLimitRows` ignore `recent-failure`, contradicting U7
- **Severity:** Serious
- **Section:** Component 4 (`implementation-plan.md:298-319`), U7 (`:136-141`)
- **Evidence:** `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-limit.formatter.ts:134-139, 480-505, 562-606, 631-639`
- **Issue:** Component 4 only updates `laneBlock` (`:216-239`), `blockedColumn` (`:308-317`), and `formatLimitColumnBase` (`:379-380`). When `grok` (synthetic `no-usage-source`), `cursor` (no snapshot), or `antigravity · Gemini` is blocked via `recent-failure`, `formatAlternatives` (`:631-639`) calls `effectiveLaneState` (`:245-250`) and places the lane under `**At limit:**`. However, `alternativeLine` (`:579-606`) checks only `ownerLimitEvidence(limit)` (which inspects `limit.state.reasons` for `kind === 'owner-limit'`, `:134-139`) and `windows`. For `grok` and `cursor`, both are empty, so `noWindowsDetail` (`:562-577`) emits `- grok: no usage source, no limit recorded` and `- cursor: limits not tracked, no limit recorded` under `**At limit:**`. Likewise, `planLimitRows` (`:480-505`) emits `State = unknown` in `### Plan limits`.
- **Concrete fix:** Update `alternativeLine` (`:579-606`) and `planLimitRows` (`:480-505`) to check `laneBlock(limit, now)` for `kind === 'recent-failure'` when `!evidence` (and before `!windows.length` fallback), emitting `at limit, recent usage-limit failure, <resetPhrase> [error-derived]` (plus ` · no usage source` when `hasNoUsageSource(limit)`) in alternatives and `AT LIMIT (recent usage-limit failure)` in `### Plan limits`.

### F2 — `deriveLaneLimitVerdict` reset-expiry rule can falsely clear newer failures and drop future resets
- **Severity:** Serious
- **Section:** Requirements U4 (`implementation-plan.md:116-125`), Component 1 (`:185-232`)
- **Evidence:** `libs/shared/src/lib/types/lane-outcome.types.ts:181-212`, `libs/shared/src/lib/types/agent-process.types.ts:420-425`
- **Issue:** U4(b) specifies *"the signal is newer than the last success and no known reset has passed"* and Component 1 defines `resetsAt` as *"the newest usage-limit stop's `stopResetAt`"*. Two edge cases break this:
  1. If an earlier stop (`at = now - 2h`) recorded `stopResetAt = now - 1h` (already passed), and a *subsequent* outcome (`endedAt = now - 10min`) failed with `failureClass: 'usage-limit'` (outcomes carry no `stopResetAt`, and no new stop row was recorded or retained), checking `stopResetAt <= now` globally marks the `-10min` failure as `reset-passed` and leaves the lane `unknown`.
  2. Component 1 drops all entries older than `now - windowMs` (default 24 h) before checking U4(a) (*"the last stop's `stopResetAt` is in the future"*). A multi-day `stopResetAt` (e.g., weekly reset 3 days ahead from a stop 25 h ago) would be discarded.
- **Concrete fix:** In `deriveLaneLimitVerdict`, (1) retain usage-limit stops with `stopResetAt > now` regardless of `windowMs`, and (2) apply a passed `stopResetAt <= now` only to usage-limit signals at or before `max(stop.at, stopResetAt)` — any usage-limit signal strictly newer than that stop's `at` and `stopResetAt` stays active.

### F3 — Pooled lane top-level `localEvidence.lane` diverges from `localEvidence.pools`
- **Severity:** Moderate
- **Section:** Component 3 (`implementation-plan.md:265-275`), Component 5 (`:340-344`)
- **Evidence:** `libs/shared/src/lib/utils/plan-limits/lane-state.ts:391-401, 448-453`
- **Issue:** `classifyLaneState` sets the lane-level `state` to the worst pool via `laneStateSeverity` (`at-limit > near-limit > unknown > confirmed-room`). If Antigravity's `Claude and GPT` pool is `near-limit` and its `Gemini` pool is `unknown` with a recent Gemini `usage-limit` outcome, top-level `engine.state` is `near-limit` (not `unknown`), so `deriveLaneLimitVerdict` keeps `localEvidence.lane.verdict = 'near-limit'` while `localEvidence.pools['antigravity/gemini'].verdict = 'at-limit'`.
- **Concrete fix:** For pooled lanes (`state.poolAlternatives`), compute `localEvidence.lane` by rolling up the derived `pools` verdicts using the same severity order (`at-limit > near-limit > unknown > confirmed-room`), rather than running `deriveLaneLimitVerdict` on the pre-evidence top-level `engine`.

### F4 — Batch 4 `ptah-core-prompt.ts` edit breaks `sdk-query-options-builder.golden.json` and skips `agent-sdk` typecheck
- **Severity:** Moderate
- **Section:** Component 6 A3 (`implementation-plan.md:379-382`), Component 7 (`:390-392`), Batch 4 (`:542-548`)
- **Evidence:** `libs/backend/agent-sdk/src/lib/prompt-harness/ptah-core-prompt.ts:80`, `libs/backend/agent-sdk/src/lib/helpers/__fixtures__/sdk-query-options-builder.golden.json:517`, `libs/backend/agent-sdk/src/lib/prompt-harness/ptah-core-prompt.spec.ts:21-24`, `libs/backend/agent-sdk/src/lib/permission/plan-lane-tool-policy.ts:13-50`, `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/plan-lane-allowlist-drift.spec.ts:4-10, 39-52`
- **Issue:** `ptah-core-prompt.ts:80` already lists `ptah_agent_list`, triggering Component 7's edit. However, `sdk-query-options-builder.golden.json:517` asserts the serialized `PTAH_CORE_SYSTEM_PROMPT` verbatim, and `ptah-core-prompt.spec.ts:21-24` enforces `length <= 9000` and `tokens <= 2261`. Batch 4 omits the golden fixture update and omits `-t lint,typecheck -p agent-sdk`. Additionally, A3 should be settled in the plan: `plan-lane-tool-policy.ts` is read-only Plan-mode tools (`ptah_route_decide` is absent, and adding a non-read tool fails `plan-lane-allowlist-drift.spec.ts`).
- **Concrete fix:** Add `sdk-query-options-builder.golden.json` to Batch 4 if `ptah-core-prompt.ts` is edited (keeping within `ptah-core-prompt.spec.ts:21-24`), include `-t lint,typecheck -p agent-sdk` in Batch 4 verify, and state explicitly that `plan-lane-tool-policy.ts` is untouched.

### F5 — Minor specification mismatches (U2/U5/U6, Component 4/6)
- **Severity:** Minor
- **Section:** U2 (`:101-112`), U5 (`:126-131`), U6 (`:132-135`), Component 4 (`:311`), Component 6 (`:378`)
- **Evidence:** `agent-limit.formatter.ts:216, 308`; `libs/backend/vscode-lm-tools/src/lib/code-execution/vendor-roster-drift.spec.ts`
- **Issue:**
  1. U6 asserts `statusLines` equals `formatLimitStatusLines(limit, now)`, but U2 omits `statusLines` from the per-lane schema.
  2. U5 says an estimated wait reset is *"marked `(estimated)` in `why`"*, while U6 says evidence-blocked lanes use `blockedColumn` text verbatim (which outputs `reset unknown` without `(estimated)`).
  3. Component 4 (`:311`) says *"Export `blockedColumn` and `laneBlock`, already exported"* — `laneBlock` is exported (`:216`), `blockedColumn` is not (`:308`).
  4. Component 6 (`:378, 385`) places `vendor-roster-drift.spec.ts` under `mcp-core`; it is at `libs/backend/vscode-lm-tools/src/lib/code-execution/vendor-roster-drift.spec.ts`.
- **Concrete fix:** Add `statusLines?: readonly string[]` to U2 (or remove from U6), clarify `why` for estimated resets, and correct the file path.

## Checklist verification (confirmed sound)

1. **U1–U12 & Grok acceptance:** Covered across `lane-limit-evidence.spec.ts`, `agent-namespace.limits.spec.ts`, `agent-limit.formatter.spec.ts`, and `lane-usage.tool.spec.ts`, including U5 (grok synthetic + 10-min `usage-limit` outcome -> `at-limit`, `recent-failure`, `error-derived`, `use-alternative:<lane>` / `wait-until:<iso>`). `AgentProcessManager.getStatus` (`agent-process-manager.service.ts:2654-2689`) returns all tracked workspace-scoped records (`this.agents`), matching A1.
2. **Codebase claims & refresh/billing guard:** Verified `lane-limit-lookup.service.ts:103-109, 208, 220-250, 262`, `plan-owner-read.ts:64-67, 209-226`, `plan-usage.service.ts:133-140, 296, 313, 319-332, 467-469`, `antigravity-cli-usage.source.ts:15-22, 64-65, 309-313, 445-456, 594-607`, `protocol-dispatcher.ts:350-371, 2025-2051`, `agent-tool.dispatcher.ts:290-306, 1076-1077`, `effective-tool-list.ts:186-212`, `mcp-caller-policy.ts:89-112`, `ptah-api-builder.service.ts:569-573, 887-889, 1463-1487`, `agent-namespace.builder.ts:1101-1120`. Note: `LaneLimitLookupService` synthetic branch (`:229-249`) uses `${row.cli}#unknown:no-usage-source`, so `snapshotWithoutRead(synthetic, NO_USAGE_SOURCE, this.ledger)` reads ledger evidence keyed on that synthetic key (and for `grok` with an owner, `:254-263` already reads `PlanUsageService`).
3. **Auth/timeout filtering & unavailable outcomes:** Only `failureClass === 'usage-limit'` / `stopReason === 'usage-limit'` trigger `recent-failure`; `LaneOutcomeReader` unavailability/2 s timeout gracefully degrades to `localEvidence: 'unavailable'` (engine verdict preserved).
4. **D5 & Nx boundaries:** Zero D5-protected files are modified (`libs/shared/src/lib/types/plan-limit.types.ts`, `libs/shared/src/lib/utils/plan-limits/*`, `libs/backend/auth-providers/**`, `acp-runtime`, `agent-sdk/provider-session`, `usage-analytics`, frontend). `libs/shared/project.json` (`scope:shared, type:util`) exporting via `libs/shared/src/lib/utils/index.ts` is legal for `libs/backend/lane-routing/project.json` (`scope:extension, type:feature`) per `eslint.config.mjs:294-295, 381-389`.
5. **Batches & CLAUDE.md verify:** Batches 1–4 are file-disjoint with clean ordering (`B1 -> B2 -> B3`, `B4 || B3`) and follow `CLAUDE.md:49-65, 78` (`--related` separate from `-t lint,typecheck`, focused CLI-lane jest/tsc/eslint).
6. **R21 usability (`TASK_2026_2404_442d`):** `deriveLaneLimitVerdict` takes pure shared types (`LaneLimitState`, `LaneOutcomeSummary`, `LaneStopReason`), no service dependencies, and maps cleanly from `RouteLimitEvidence` (`libs/backend/lane-routing/src/lib/route-candidate-source.port.ts:11-22`) once F2/F3 are fixed.
