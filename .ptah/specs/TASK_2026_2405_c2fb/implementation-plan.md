# Implementation Plan - TASK_2026_2405_c2fb

`ptah_lane_usage`: one MCP tool that gives the orchestrator a usage and limit answer per CLI lane, even
when the normal source returns nothing useful. It also adds one shared limit-evidence function that the
router (TASK_2026_2404_442d R21) reuses.

## Inputs and constraints

- Requirements used: `context.md`, `decisions.md` (D1-D5), `research-usage-stack.md` (all of it).
  No `task-description.md`; this plan states the requirements (D1: Partial depth).
- Corrections applied: research line numbers for `lane-limit-lookup.service.ts` are stale. Current
  source: `readLane` is at `:220-277`, the synthetic snapshot at `:230-250`, the `getOwnerSnapshot` call at `:262`.
- Design handoff used: none (no UI).
- Missing decision-critical input: none. D5 forbids edits to `plan-usage.service.ts`, readers, the
  ledger, `plan-limit.types.ts`, `utils/plan-limits/index.ts` and `model-pools.ts`. This plan edits
  none of them.

## Codebase evidence

| Evidence | Location | Architectural implication |
|---|---|---|
| Lookup options carry only `deadlineMs`, `allowCliFallback`, `signal` | `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts:103-109` | Add `refresh` here. The change is additive. |
| `readLane` calls `getOwnerSnapshot(plan.target, { signal, allowCliFallback })` | `lane-limit-lookup.service.ts:220-224,262` | Pass `refresh` through at `:262`. |
| `PlanUsageRequestOptions.refresh` already exists and skips the 30 s cache | `libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:133-140,296` | `plan-usage.service.ts` needs no edit (D5 is met). |
| Antigravity refresh uses its own flight key and passes `refresh` to the reader | `plan-usage.service.ts:319-332` | Refresh reaches the paid probe through existing code. |
| Billing-trip guard: a billed run trips a process-lifetime breaker that is final; a manual refresh runs at most once per 10 s | `libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.ts:15-22,64-65,309-310,448-449` | D3 is met with no reader edit. |
| Synthetic `no-usage-source` snapshot is built inline with `ownerEvidence: []` and never reads the ledger | `lane-limit-lookup.service.ts:230-250` | Fix: build it with `snapshotWithoutRead`. |
| `snapshotWithoutRead(owner, known, ledger)` merges ledger windows, evidence and cooldown | `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-owner-read.ts:209-226`; `NO_USAGE_SOURCE` `:64-67` | Reuse it. Do not duplicate the merge. |
| `LaneLimitResult { row, lookup, owner?, snapshot?, state }` | `lane-limit-lookup.service.ts:119-125` | The tool works on these results. |
| Unknown-reset errors get a 15 min estimated cooldown (local constant) | `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.ts:106,298` | Move the value to shared so the router, the tool and the classifier use one number. |
| `LaneLimitState`, `LaneStateResult`, `LanePoolState`, `groupAlternatives` | `libs/shared/src/lib/utils/plan-limits/lane-state.ts:225-226,274-290,467-492` | The verdict uses the engine's four states. |
| Outcome row: `laneId` is the cli id or ptahCliId; it has `verdict`, `failureClass`, `endedAt` and `model` | `libs/shared/src/lib/types/lane-outcome.types.ts:98-134`; summary pick `:181-212`; `LaneOutcomeReader` `:238-262` | Evidence input is `LaneOutcomeSummary` (shared type). |
| Completion verdicts are `delivered`, `no-deliverable`, `unverified`, `failed`, `stopped` | `libs/shared/src/lib/types/agent-process.types.ts:1011-1012` | A "success" is `delivered` or `unverified`. |
| `AgentProcessInfo.stopReason`, `stopResetAt`, `completedAt`, `quotaOwner` | `agent-process.types.ts:302,322,396,420,425`; `LANE_STOP_REASONS` `:458-468` | Stop evidence comes from `agent.status()` records. |
| Snapshot `source`, `readAt`, `staleSince`, `localUsage` | `libs/shared/src/lib/types/plan-limit.types.ts:256-264` | Provenance and age come from these fields. |
| lane-routing imports only `shared` and `platform-core`; tags `scope:extension,type:feature` | `libs/backend/lane-routing/project.json`; grep of `libs/backend/lane-routing/src` | The shared function must be in `@ptah-extension/shared` (`scope:shared,type:util`) for R21 to use it without a new edge. |
| depConstraints: `scope:extension` may use `scope:shared`; `type:feature` may use `type:util` | `eslint.config.mjs:294-295,381-389` | Placement in shared is allowed. |
| Shared utils barrel exports plan-limits on its own line | `libs/shared/src/lib/utils/index.ts:179` | Add a new export line. Do not touch `plan-limits/index.ts` (D5). |
| Single spawn-block funnel: `laneBlock` -> `effectiveLaneState`, `blockedColumn`, `formatLimitColumnBase`, `alternativeLine`, `formatAlternatives` | `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-limit.formatter.ts:160-164,216-250,308-317,361-390,579-606,615-661` | One new `LaneBlock` kind gives `ptah_agent_list` the same verdict. |
| `laneBlock` returns `undefined` when there is no snapshot | `agent-limit.formatter.ts:220` | The evidence check must run before that return (cursor, pi and no-owner lanes). |
| Wording helpers `unknownCause`, `formatLimitStatusLines`, `rowName`, `targetRowKey` | `agent-limit.formatter.ts:38-40,121-125,283-306,345-359` | The tool reuses them. |
| `ptah.agent.limits` wraps `getLaneLimits`; a throw gives `lookup:'failed'` rows | `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts:298,463,1101-1119`; type `code-execution/types.ts:368-371` | Attach the evidence here, once, for every surface. |
| Builder wires `getLaneLimits` from the optional `LANE_LIMIT_LOOKUP` | `code-execution/ptah-api-builder.service.ts:572-573,887-889` | Wire the outcome reader the same way. |
| Optional container resolve for lane-outcomes tokens | `ptah-api-builder.service.ts:1463-1489`; `LANE_OUTCOME_TOKENS.READER` `libs/backend/lane-outcomes/src/lib/di/tokens.ts:10`, registered `lane-outcomes/src/lib/di/register.ts:104`; Electron `apps/ptah-electron/src/di/phase-2-libraries.ts:437-441` | Electron needs no new DI registration. |
| HTTP `ptah_agent_list` calls `lookupAgentLimits(ptahAPI, agents, undefined, true)` | `mcp-core/protocol-dispatcher.ts:350-371,2025-2051` | Add an evidence flag to this call. |
| stdio `agent_list` calls `this.lookupAgentLimits(agents)` without `allowCliFallback` | `mcp-stdio/agent-tool.dispatcher.ts:290-305,1076-1077` | Add the evidence flag. Leave the fallback as it is (Decision T6). |
| stdio exposes a fixed MVP catalogue (`buildMcpMvpTools`); `ptah_route_decide` is not in it | `mcp-stdio/stdio-mcp-server.service.ts:48` | No stdio twin for the new tool (Decision T5). |
| Tool template: zod schema, then `z.toJSONSchema(..., {io:'input', target:'draft-7'})`, strip `$schema` | `mcp-core/tools/outcome-report.tool.ts:21,47-63,68-78` | Copy this shape. |
| Dispatch cases delegate to small functions | `protocol-dispatcher.ts:2955-2959,3457-3469` | Use the same delegate style. |
| Tool list: always-on block, then the `!disabled.has('agent')` group | `mcp-core/effective-tool-list.ts:173,186-197` | Add the tool to the agent group. |
| Caller policy: read-only set includes `ptah_agent_list`; privileged `AGENT_CONTROL_TOOLS` includes `ptah_route_decide` | `mcp-core/mcp-caller-policy.ts:60-87,90-114` | Add the tool to `AGENT_CONTROL_TOOLS` (Decision T4). |
| Budget overrides, content hints, `getToolResultBudget`; route-decide pre-check with `countTokensPiecewise` | `mcp-core/tool-result-budget.ts:51-53,99-102,110-135,146-178,197-201`; `mcp-core/route-tool-handlers.ts:19,90-95,244-247` | Use the same pre-check and the same `preformatted` hint. |

## Architecture decision

- **Chosen approach:**
  - One pure function `deriveLaneLimitVerdict` in `@ptah-extension/shared` turns engine state plus local
    evidence (outcomes, stops) into one verdict.
  - `ptah.agent.limits(rows, { includeLocalEvidence })` reads the evidence and attaches the verdict to
    each `AgentLimit`.
  - The formatter gives the result one new block kind, so `ptah_agent_list` and the alternatives print it.
  - The new `ptah_lane_usage` tool calls `agent.limits` with `refresh`, `allowCliFallback` and the
    evidence flag. It renders one compact JSON report.
  - The lookup gains `refresh` and reads the ledger for synthetic snapshots.
- **Rationale:**
  - It answers the grok case: a source with nothing to read plus a fresh `usage-limit` failure gives
    `at-limit`.
  - It reuses every existing source (D2) and adds no reader.
  - The router can import the function from shared (D4) without a new dependency edge.
- **Rejected alternatives:**
  - Function in `cli-agent-runtime/limits`: lane-routing would need a new `type:feature` edge to a heavy
    tsyringe lib. R21 also needs no lookup service.
  - Function in `lane-state.ts`: other surfaces (webview) classify through it, so the change is too wide.
    D5 also excludes the plan-limits barrel.
  - Evidence merge inside `LaneLimitLookupService`: that would add a `cli-agent-runtime -> lane-outcomes`
    edge, and the spawn gate would change behaviour silently.
  - A separate `ptah.usage` namespace: two code paths for the same rows.
- **Assumptions:**
  - A1: `agent.status()` with no argument returns the records still held in this process, including
    finished lanes. Check: `agent-namespace.builder.ts` `status:` and `AgentProcessManager.getStatus`. If it
    returns only live lanes, the outcome rows alone still satisfy U5. Stop evidence is then partial; label
    it in `why`.
  - A2: `LaneOutcomeReader.recentOutcomes` stays fast (target 200 ms, `lane-outcome.types.ts:244-246`).
    Bound it with a 2 s race anyway.
- **Effect on existing code:**
  - Additive options only.
  - The spawn gate is unchanged: it never passes `includeLocalEvidence`, so `laneBlock` never sees evidence there.
  - Synthetic snapshots now carry ledger evidence. For an owner key with nothing in the ledger, output
    is unchanged.

## Requirements

- **U1 Args (strict).** `{ lanes?: string[] (1..32 items, each 1..128 chars); refresh?: boolean = false;
  includeLocalEvidence?: boolean = true; recentWindowHours?: integer 1..72 = 24 }` is a zod
  `.strict()` object.
  - An unknown key, out-of-range hours, or an empty `lanes` array is a tool error that names the issue
    (`describeZodIssues`).
  - A `lanes` entry matches a cli id (`codex`), a ptahCliId, or a Ptah CLI agent name (case-insensitive).
    An entry with no match goes in `unmatched: string[]` and is not an error.
  - Omitting `lanes` reports every row of `agent.list()`.
- **U2 Per-lane result** (compact keys, nulls omitted):
  - `lane`, `name`, `verdict`, `basis` (`windows | owner-evidence | cooldown | recent-failure | none`),
    `why`.
  - `statusLines: string[]`: exactly `formatLimitStatusLines(limit, now)` (U6).
  - `windows[]`: `{label, used|null, resetsAt ISO|null, state, provenance, ageSec}`.
  - `pools[]` for pooled lanes (antigravity): `{key, label, verdict, basis, why, windows[]}`.
  - `source`: `{label, readAt ISO, ageSec, stale, staleSince?}`.
  - `read`: `{lookup, status, statusReason?, unavailableReason?, cache: refreshed | cached | none}`.
  - `owner`: `{evidence[] (max 3), cooldownUntil?}`.
  - `local`: `{usageLimitFailures: {count, lastAt, models[] (max 3)}, lastStop?: {stopReason,
    stopResetAt?, at}, lastSuccessAt?, spend?: {tokens, costUsd, since}}`.
  - `suggestedAction`.
  - Acceptance: a fixture test checks the key set and that no `undefined` or `null` key is emitted.
- **U3 Grouped alternatives.** `alternatives: { confirmedRoom, nearLimit, unknown, atLimit }`. Each entry
  is a lane name, or `name · poolLabel` for pools. Order follows `groupAlternatives`. Acceptance: it is
  the same grouping as `formatAlternatives` for the same limits.
- **U4 One verdict function.** `deriveLaneLimitVerdict` is the only place where evidence changes a verdict.
  - When engine state is not `unknown`, the engine state and basis stay.
  - When engine state is `unknown`, local evidence gives `at-limit`, basis `recent-failure`,
    provenance `error-derived` if either holds:
    - (a) some usage-limit stop has `stopResetAt > now`. Such a stop counts even when its `at` is
      older than the window, and a later success does not clear it;
    - (b) some usage-limit signal in the window is newer than the last success and newer than the
      reset cutoff. The cutoff is the latest `max(stop.at, stop.stopResetAt)` over usage-limit stops
      whose `stopResetAt <= now`. A passed reset clears only the signals at or before it, never a
      newer one.
  - A `usage-limit` signal is an outcome with `failureClass === 'usage-limit'` or a stop with
    `stopReason === 'usage-limit'`.
  - Otherwise the state stays `unknown`. When the evidence has expired, `why` says so.
  - Acceptance: unit table tests in shared.
- **U5 Grok acceptance.** Given: no usage source (synthetic snapshot), and one outcome
  `{laneId:'grok', failureClass:'usage-limit', endedAt: now-10min}` with no success since. Then:
  - grok gets `verdict:'at-limit'`, `basis:'recent-failure'`, and a window or `why` that cites `error-derived`;
  - `suggestedAction` is `use-alternative:<lane>` when any lane is in confirmed room;
  - otherwise it is `wait-until:<iso>` (the known reset, else `max(lastFailureAt + RECENT_FAILURE_RETRY_MS, now)`,
    marked `(estimated)` in `why`, see U6).
- **U6 Wording parity.** `why` for an unknown lane equals `unknownCause(limit)`. The `statusLines` field equals
  `formatLimitStatusLines(limit, now)`. For an evidence-blocked lane, `why` starts with the exact
  `blockedColumn(laneBlock(limit, now))` text that `ptah_agent_list` prints. That text says
  `reset unknown` for an estimated reset, because `laneBlock` drops estimated resets. When the verdict has
  `resetEstimated: true`, `why` then appends `; retry estimated after <iso> (estimated)`. The suffix is the only
  allowed difference. Acceptance: a test runs the tool renderer and `formatAgentList` on the same
  fixtures and checks that `why` starts with the list cell's blocked text.
- **U7 `ptah_agent_list` shows the verdict.** For the grok fixture, the list's `Limit state` cell reads
  `AT LIMIT (recent usage-limit failure, reset unknown) [error-derived] · no usage source`, not
  `no usage source`. The lane is under `**At limit:**` in alternatives.
  - Alternatives line, exact text: grok `- grok: at limit, recent usage-limit failure, reset unknown
    [error-derived] · no usage source`. For cursor with no snapshot, the text is `- cursor: at limit, recent usage-limit
    failure, reset unknown [error-derived]`. Neither line contains `no limit recorded`.
  - `### Plan limits` row, exact cells: grok `grok | (none) | no usage source | AT LIMIT (recent
    usage-limit failure) | reset unknown | error-derived`; cursor `cursor | (none) | unknown | AT LIMIT
    (recent usage-limit failure) | reset unknown | error-derived`. Neither row reads `unknown` in State.
  - The same holds on stdio `agent_list`.
  - Without evidence the list text is byte-identical to today; the existing formatter snapshots must
    not change.
- **U8 Refresh.** With `refresh:true`, `getOwnerSnapshot` gets `{refresh:true}` for every lane read.
  `read.cache` is `refreshed` when the snapshot's `readAt` is at or after the request start, `cached` when
  it is older, and `none` when there is no reading. Antigravity runs its probe only through the reader's
  existing pacing and breaker. Acceptance: lookup spec asserts the option; tool spec asserts `cache`.
- **U9 Synthetic snapshots read the ledger.** For grok with no owner, the shared copilot placeholder,
  and copilot, cursor or pi with no owner, the snapshot comes from
  `snapshotWithoutRead(synthetic, NO_USAGE_SOURCE, ledger)`. Evidence the ledger holds for that key
  shows up. Acceptance: lookup spec with a fake ledger.
- **U10 Budget.** The rendered text is at most `LANE_USAGE_RESULT_BUDGET` = 24 000 chars and 9 600 tokens.
  This fits 40 lanes at about 550 chars each, measured on fixtures. The override is in
  `TOOL_RESULT_BUDGET_OVERRIDES` with the `preformatted` hint.
  - The renderer first applies the item caps in U2.
  - If it is still over budget (checked with `countTokensPiecewise`, as in `route-tool-handlers.ts:90-95`),
    it removes in this order: `local.spend`, then `owner.evidence`, then `windows[]` of lanes that are
    not `at-limit` or `near-limit`. It sets `truncated: true`.
  - It never returns an error and the budget engine never cuts the JSON.
  - Acceptance: a 60-lane fixture stays under budget with `truncated:true`.
- **U11 Never fails on a source.** Lookup timeout or failure keeps the lane `unknown`, with
  `read.lookup` set and `suggestedAction` `retry-lookup` unless evidence says `at-limit`.
  - The outcome reader may be missing, throw, or take more than 2 s. Then the result has
    `localEvidence: 'unavailable'` and the verdict uses the engine only.
  - The tool returns an error only for invalid args or when the agent namespace is missing.
- **U12 Wiring.**
  - Listed in the agent group (governed by the `agent` toggle).
  - Deferred, not eager.
  - Privileged caller only.
  - `readOnlyHint: true`, `openWorldHint: true` (refresh may start a provider CLI).
  - `execute_code` twin: `ptah.agent.usage(args)` returns the same report object.
  - Tool-list snapshot and contract sweep updated.

`suggestedAction` (one value per lane):

| Value | When |
|---|---|
| `spawn-ok` | confirmed room |
| `spawn-with-care` | near limit |
| `use-alternative:<lane>` | at limit and some other lane or pool is in confirmed room; the first one in alternatives order |
| `wait-until:<iso>` | at limit and no alternative |
| `retry-lookup` | lookup was `timeout` or `failed` and there is no evidence |
| `treat-as-risky` | any other unknown |

## Component specifications

### 1. Shared limit-evidence function (D4)

- Purpose: decide one lane's (or pool's) verdict from engine state plus local evidence. Pure.
- Signature (new file `libs/shared/src/lib/utils/lane-limit-evidence.ts`):
  ```ts
  export const RECENT_FAILURE_RETRY_MS = 15 * 60 * 1000;
  export type LaneLimitBasis = 'windows' | 'owner-evidence' | 'cooldown' | 'recent-failure' | 'none';
  export interface LaneStopSignal { readonly stopReason?: LaneStopReason; readonly stopResetAt?: number; readonly at: number; readonly model?: string }
  export interface LaneLimitEvidenceInput {
    readonly engine: { readonly state: LaneLimitState; readonly basis: Exclude<LaneLimitBasis, 'recent-failure'>; readonly resetsAt?: number };
    readonly outcomes: readonly Pick<LaneOutcomeSummary, 'verdict' | 'failureClass' | 'endedAt' | 'model'>[];
    readonly stops: readonly LaneStopSignal[];
    readonly now: number;
    readonly windowMs: number;
  }
  export interface LaneLimitVerdict {
    readonly verdict: LaneLimitState; readonly basis: LaneLimitBasis;
    readonly provenance?: 'error-derived'; readonly resetsAt?: number; readonly resetEstimated?: boolean;
    readonly usageLimitFailures: number; readonly lastUsageLimitAt?: number; readonly lastSuccessAt?: number;
    readonly expired?: 'reset-passed' | 'success-since';
  }
  export function deriveLaneLimitVerdict(input: LaneLimitEvidenceInput): LaneLimitVerdict;
  /** Worst verdict by `at-limit > near-limit > unknown > confirmed-room`; the first one wins a tie. */
  export function worstLaneLimitVerdict(verdicts: readonly LaneLimitVerdict[]): LaneLimitVerdict;
  ```
- Rules (U4), in this order:
  1. Window filter:
     - drop outcomes with `endedAt < now - windowMs`;
     - drop stops with `at < now - windowMs`, except a usage-limit stop with `stopResetAt > now`.
       That stop is kept whatever its age (F2 edge 2: a weekly reset days ahead).
  2. A success is an outcome with `verdict` `delivered` or `unverified`. `lastSuccessAt` is the newest one.
  3. Usage-limit signals: outcomes with `failureClass === 'usage-limit'` (time `endedAt`), and stops with
     `stopReason === 'usage-limit'` (time `at`).
  4. Future reset: if any kept usage-limit stop has `stopResetAt > now`, return `at-limit` with
     `resetsAt` set to the latest such `stopResetAt` and `resetEstimated` absent. A success does not clear it.
  5. Reset cutoff: the latest `max(stop.at, stop.stopResetAt)` over usage-limit stops with `stopResetAt <= now`.
     A signal is active when `at > cutoff` and `at > lastSuccessAt`. A passed reset never clears a
     signal recorded after it (F2 edge 1).
  6. Active signals: `at-limit`, `lastUsageLimitAt` = the newest active signal, `resetsAt =
     max(lastUsageLimitAt + RECENT_FAILURE_RETRY_MS, now)`, `resetEstimated: true`.
  7. If no signal is active but some signals existed: `unknown`, with `expired` set to `success-since` when
     `lastSuccessAt` is newer than the newest signal, else `reset-passed`.
  - Steps 4-7 run only when `engine.state === 'unknown'` (T3). Otherwise the engine state and basis
    are returned, with the counts filled in.
  - Pool scoping is the caller's job (it filters by model). The function has no vendor names.
  - `worstLaneLimitVerdict` uses its own severity table, the same order as the private
    `laneStateSeverity` (`lane-state.ts:448-453`). It is not exported, and D5 forbids the export, so
    the function keeps its own copy. A spec pins the order.
- Verified contracts: `LaneLimitState` `lane-state.ts:225`; `LaneOutcomeSummary` `lane-outcome.types.ts:181`;
  `LaneStopReason` `agent-process.types.ts:468`.
- Dependencies: shared types only. `RECENT_FAILURE_RETRY_MS` replaces the private
  `ERROR_LIMIT_COOLDOWN_MS` in `lane-limit-classifier.ts:106`, which imports it from shared.
  The value is the same, so behaviour is unchanged.
- Integration: exported from `libs/shared/src/lib/utils/index.ts` on a new line (not from `plan-limits/index.ts`).
  R21 in lane-routing calls it with `engine` built from `RouteLimitEvidence`.
- Failure behaviour: total function. Bad numbers (`NaN` `endedAt`) are skipped.
- Verification seam: `lane-limit-evidence.spec.ts` table tests:
  - engine wins when known;
  - grok 10-minute failure gives at-limit with an estimated reset;
  - a success after the failure stays unknown (`success-since`);
  - a passed `stopResetAt` stays unknown (`reset-passed`);
  - a future `stopResetAt` gives at-limit even after a success;
  - an outside-window failure is ignored;
  - user-stop and auth are ignored;
  - F2 edge 1: the stop at `now-2h` has `stopResetAt` at `now-1h`, and a usage-limit outcome is at `now-10min`.
    Expect `at-limit`, `recent-failure`, `lastUsageLimitAt = now-10min`, estimated reset. It is not
    `reset-passed`;
  - F2 edge 1 counter-case: the same stop, with the usage-limit outcome at `now-90min` (before the
    reset). Expect `unknown`, `expired:'reset-passed'`;
  - F2 edge 2: a usage-limit stop at `now-25h` with `stopResetAt` at `now+3d`, and `windowMs` of 24 h.
    Expect `at-limit`, `resetsAt = now+3d`, not estimated;
  - F2 edge 2 counter-case: a usage-limit stop at `now-25h` with `stopResetAt` at `now-1h`. It is dropped,
    giving `unknown` with no `expired`;
  - `worstLaneLimitVerdict`: the order is `at-limit > near-limit > unknown > confirmed-room`, and the
    first one wins a tie.
- Files: CREATE `libs/shared/src/lib/utils/lane-limit-evidence.ts`,
  `libs/shared/src/lib/utils/lane-limit-evidence.spec.ts`. MODIFY `libs/shared/src/lib/utils/index.ts`,
  `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.ts`.

### 2. Lookup: refresh plus ledger-aware synthetic snapshot

- Purpose: let callers force a fresh read, and stop synthetic snapshots from hiding ledger evidence.
- Responsibilities:
  - Add `readonly refresh?: boolean` to `LaneLimitLookupOptions` (`:103-109`).
  - `lookupRow` passes it to `readLane` (`:208`).
  - `readLane` passes `{ signal, allowCliFallback, refresh }` to `getOwnerSnapshot` (`:262`).
  - Replace the inline synthetic snapshot (`:237-249`) with
    `snapshotWithoutRead(synthetic, NO_USAGE_SOURCE, this.ledger)`.
- No edit to `plan-owner-read.ts` is required.
- `plan-usage.service.ts`: no edit (D5). It already honours `refresh` at `:296,313,319-332`.
- Paid probe (D3):
  - Refresh reaches `readAntigravityCliUsage(..., { refresh })` (`antigravity-cli-usage.source.ts:595-601`).
  - The guard runs at most once per `ANTIGRAVITY_CLI_REFRESH_MIN_GAP_MS` (`:448-449`).
  - A billing trip is final (`:309-310`). No bypass is added.
- Failure behaviour: unchanged. Timeout and throw still give `timeout` and `failed` (`:207-216,265-276`).
- Verification seam: `lane-limit-lookup.service.spec.ts`:
  - `refresh` is forwarded (and is absent when not set);
  - the grok, no-owner snapshot carries ledger `ownerEvidence` from a fake `snapshotFor`;
  - the copilot placeholder does the same.
- Files: MODIFY `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts`,
  `.../limits/lane-limit-lookup.service.spec.ts`.

### 3. Evidence attachment in `ptah.agent.limits`

- Purpose: read local evidence once per lane and attach the shared verdict, for every surface.
- Responsibilities:
  - `AgentNamespace.limits` options become `LaneLimitLookupOptions & { includeLocalEvidence?: boolean;
    recentWindowMs?: number }` (`types.ts:368-371`). The result type becomes
    `readonly AgentLimitWithEvidence[]`, where `AgentLimitWithEvidence = LaneLimitResult<CliDetectionResult>
    & { readonly localEvidence?: LaneLocalEvidence }` in `types.ts`.
  - `LaneLocalEvidence = { lane: LaneLimitVerdict; pools?: Readonly<Record<string, LaneLimitVerdict>>;
    recentOutcomes: readonly LaneOutcomeSummary[]; lastStop?: LaneStopSignal & { stopReason } } |
    { unavailable: true }`.
  - When `includeLocalEvidence` is set, the builder runs the following after `getLaneLimits`, per lane
    in parallel:
    - `readRecentLaneOutcomes(laneId, { sinceMs })` raced against 2 s; `laneId` is `ptahCliId ?? cli`.
    - one `status()` call, filtered by `cli`/`ptahCliId`.
    - `engine` from `effectiveLaneState`/`laneBlock` (see Component 4), then `deriveLaneLimitVerdict`.
  - For pooled lanes (`state.poolAlternatives`), the builder calls the function once per pool. It uses
    outcomes and stops whose `model` maps to that pool via `modelPoolKeyForModel(providerId, model)`
    (import only, `model-pools.ts`). Evidence whose model maps to no pool goes to every pool. Under T3
    it changes only pools whose engine state is `unknown`.
  - Pooled roll-up (F3): for a pooled lane, `localEvidence.lane` is
    `worstLaneLimitVerdict(Object.values(pools))`, in `poolAlternatives` order. It is not
    `deriveLaneLimitVerdict` on the top-level `engine`. The top-level state is already the worst
    pre-evidence pool (`lane-state.ts:391-401`), so the lane and pool verdicts cannot disagree.
    Non-pooled lanes call `deriveLaneLimitVerdict` once with the lane engine, as before.
  - Remove internal pruning fields and keep at most 20 outcomes per lane.
  - New builder dep `readRecentLaneOutcomes?: LaneOutcomeReader['recentOutcomes']`. Wire it in
    `ptah-api-builder.service.ts` with `container.isRegistered(LANE_OUTCOME_TOKENS.READER, true)`, the
    pattern at `:1463-1489`. Resolve lazily at call time.
- Engine-basis mapping:
  - `laneBlock` kind `window` or `full-window` gives `windows`; `owner` gives `owner-evidence`;
    `cooldown` gives `cooldown`.
  - Otherwise `confirmed-room`/`near-limit` gives `windows`, and `unknown` gives `none`.
- Failure behaviour:
  - If the reader is missing, throws or times out, the lane gets `{unavailable:true}` and a debug log
    with `errorName` only.
  - If `status()` throws, there are no stops and the outcomes are still used.
  - It never throws (same contract as `:1101-1119`).
- Verification seam: `agent-namespace.limits.spec.ts`:
  - no flag gives unchanged results;
  - the flag plus the grok fixture gives `lane.verdict at-limit`;
  - the reader timeout gives `unavailable`;
  - Antigravity per-pool split by model.
  - F3: the Claude/GPT pool is `near-limit` and the Gemini pool is `unknown` with a Gemini usage-limit
    outcome. Expect `pools[gemini].verdict` and `lane.verdict` both `at-limit`; the lane is not
    `near-limit`.
- Files: MODIFY `libs/backend/vscode-lm-tools/src/lib/code-execution/types.ts`,
  `.../namespace-builders/agent-namespace.builder.ts`, `.../namespace-builders/agent-namespace.limits.spec.ts`,
  `.../ptah-api-builder.service.ts`.

### 4. Formatter: one block kind for recent-failure evidence

- Purpose: make `ptah_agent_list`, alternatives and the new tool print the shared verdict with
  existing wording (U6, U7).
- Responsibilities:
  - `AgentLimit` becomes `AgentLimitWithEvidence` (`agent-limit.formatter.ts:34`).
  - `LaneBlock.kind` gains `'recent-failure'` (`:160-164`).
  - In `laneBlock` (`:216`), before the `!limit.snapshot` return, check the evidence. Use the pool's
    verdict when `'poolKey' in limit.state`, else the lane's. If it is `at-limit` with basis
    `recent-failure`, return `{ kind:'recent-failure', resetsAt: resetEstimated ? undefined : resetsAt,
    detail:'recent usage-limit failure' }`.
  - `blockedColumn` (`:308-317`) appends ` [error-derived]` for this kind.
  - `formatLimitColumnBase` (`:379-380`) appends ` · no usage source` when `hasNoUsageSource`.
  - `alternativeLine` (`:579-606`), F1: compute `block = laneBlock(limit, now)`. When `block?.kind ===
    'recent-failure'`, push `at limit, recent usage-limit failure, ${resetPhrase(block.resetsAt, now)}
    [error-derived]` as the first part, plus ` · no usage source` when `hasNoUsageSource(limit)`. Then
    skip `noWindowsDetail` (`:562-577`), so the line never says `no limit recorded`. When windows
    exist (an Antigravity pool), their `windowLine` parts follow unchanged. The existing
    owner-evidence path is untouched (owner evidence means the engine is already `at-limit`, so T3
    never applies `recent-failure`).
  - `planLimitRows` (`:409-505`), F1: on the no-windows path, check for a `recent-failure` block
    before the `evidence || noSource` branch (`:481`). The row is `[name, '(none)', noSource ? 'no usage
    source' : 'unknown', 'AT LIMIT (recent usage-limit failure)', resetPhrase(block.resetsAt, now),
    'error-derived']`, followed by `allowanceRows`. This also covers cursor's final `(none)` branch
    (`:496-505`). On the windows path (a pool with windows), the window rows keep their measured
    states. One extra row follows: `[name, '(recent failure)', '-', 'AT LIMIT (recent usage-limit
    failure)', reset, 'error-derived']`. The pooled recursion (`:463-469`) passes the pool-scoped
    state, so `laneBlock` picks the pool's verdict.
  - Export `blockedColumn` (today private at `:308`). `laneBlock` is already exported (`:216`). The tool's
    `why` uses both.
- The spawn gate calls `lookupAgentLimits` without the flag, so `localEvidence` is absent and its
  behaviour is unchanged. R21 owns any spawn or router change.
- Verification seam: `agent-limit.formatter.spec.ts`:
  - grok with evidence: the column, and the exact U7 alternatives line under `**At limit:**` and
    `### Plan limits` row. Assert there is no `no limit recorded` and no `State` cell `unknown`;
  - cursor with no snapshot and evidence: blocked, plus the exact U7 alternatives line and
    `### Plan limits` row (`formatAgentList` and `formatPlanLimitsSection`);
  - antigravity: only the matching pool is blocked. Its pool line carries the `recent usage-limit failure`
    part before its window parts, and its plan-limits rows end with the `(recent failure)` row;
  - every existing case unchanged.
- Files: MODIFY `.../mcp-core/agent-limit.formatter.ts`, `.../mcp-core/agent-limit.formatter.spec.ts`.

### 5. `ptah_lane_usage` tool (definition, handler, renderer)

- Purpose: answer U1-U11 in one call.
- Responsibilities:
  - `tools/lane-usage.tool.ts`: `LANE_USAGE_TOOL_NAME = 'ptah_lane_usage'`, `LaneUsageArgsSchema` (zod
    strict, U1), `buildLaneUsageTool()` following the `outcome-report.tool.ts:47-78` pattern (no union, so
    no `flattenOperationUnion`).
  - Description, under 400 chars, the same wording style as `ptah_agent_list`:
    `"Plan usage and limit verdict per CLI lane (system CLIs and Ptah CLI agents): windows with source and
    age, ledger evidence, recent usage-limit failures and last stop, plus a suggested action. Use when
    ptah_agent_list shows unknown or no usage source. refresh:true re-reads every source and may run a
    provider CLI probe."`
  - `tools/lane-usage.handler.ts`: `handleLaneUsageToolCall(args, agent: Pick<AgentNamespace,'list'|'limits'>,
    now)` returns `{ isError, text }`:
    - parse;
    - `list()`;
    - match `lanes` (U1);
    - `limits(rows, { refresh, allowCliFallback: true, includeLocalEvidence, recentWindowMs })`;
    - `renderLaneUsageReport`.
  - `tools/lane-usage.report.ts` (pure): builds U2, U3 and `suggestedAction` from `AgentLimitWithEvidence[]`
    using `formatLimitStatusLines`, `unknownCause`, `laneBlock`, `effectiveLaneState`, `rowName`,
    `groupAlternatives`, and `snapshot.source/readAt/staleSince/localUsage` (`plan-limit.types.ts:256-264`).
    It then applies the U10 budget fit with `countTokensPiecewise`.
  - Top-level JSON: `{ generatedAt, refreshed, windowHours, lanes[], alternatives, unmatched?, truncated? }`.
  - Spend: `snapshot.localUsage` when present (`source` `local-cli`), else the sum of `inputTokens`,
    `outputTokens` and `costUsd` over the window's outcomes (`source` `lane-outcomes`).
    `UsageAnalyticsService` is not used (it is heavy and in the D5 area).
- Failure behaviour: tool error only for invalid args or a missing `agent.limits`. Everything else
  becomes a per-lane `unknown` (U11).
- Verification seam: `tools/lane-usage.tool.spec.ts` with the fixtures in the Test plan.
- Files: CREATE `.../mcp-core/tools/lane-usage.tool.ts`, `.../mcp-core/tools/lane-usage.handler.ts`,
  `.../mcp-core/tools/lane-usage.report.ts`, `.../mcp-core/tools/lane-usage.tool.spec.ts`.

### 6. Tool wiring and `ptah_agent_list` flag

- Responsibilities:
  - `protocol-dispatcher.ts`:
    - `case LANE_USAGE_TOOL_NAME: return laneUsageResponse(request, args, ptahAPI, deps)`, a delegate
      like `:3457-3469`;
    - `lookupAgentLimits` gains an options object `{ allowCliFallback, includeLocalEvidence }`
      (`:350-371`);
    - the `ptah_agent_list` case (`:2028-2033`) passes both as true.
  - `mcp-stdio/agent-tool.dispatcher.ts`: the list path (`:1077`) passes `{ includeLocalEvidence: true }`.
    The spawn paths (`:545,630,697`) are unchanged.
  - `effective-tool-list.ts`: add `buildLaneUsageTool()` after `buildAgentListTool()` in the agent group (`:197`).
  - `mcp-caller-policy.ts`: add the tool to `AGENT_CONTROL_TOOLS` (`:90-114`).
  - `tool-result-budget.ts`: `LANE_USAGE_RESULT_BUDGET` export plus override plus the `preformatted` hint.
  - `execute_code` twin: `AgentNamespace.usage?: (args: unknown) => Promise<LaneUsageReport>` in `types.ts`.
    The builder implements it by calling the same handler core (`lane-usage.handler.ts`) and returning
    the object, not the text. Help line in `namespace-builders/system-namespace.builders.ts`.
  - Electron DI: no change (the reader is resolved lazily, see Component 3).
    `apps/ptah-electron/src/di/expected-resolvable.ts` is untouched.
- Pinned tests to update:
  - `mcp-core/__snapshots__/effective-tool-list.spec.ts.snap`, `effective-tool-list.spec.ts`;
  - `mcp-contract.sweep.spec.ts`;
  - `eager-tool-definitions.budget.spec.ts`, `antigravity-tool-compaction.budget.spec.ts`;
  - `tool-result-budget.spec.ts`, `mcp-caller-policy.spec.ts`, `protocol-dispatcher.spec.ts`;
  - `mcp-core/mcp-mandate-manifest.spec.ts`, `mcp-core/index.barrel.spec.ts`, as each one fails;
  - `vendor-roster-drift.spec.ts`, at `libs/backend/vscode-lm-tools/src/lib/code-execution/vendor-roster-drift.spec.ts`
    (not under `mcp-core`), if it fails.
- A3 settled (verified): `ptah_agent_list` appears in `agent-sdk` only in `permission/plan-lane-tool-policy.ts:21`
  and `prompt-harness/ptah-core-prompt.ts:80` (plus the golden fixture that serialises that prompt).
  `plan-lane-tool-policy.ts` holds read-only Plan-mode tools. `ptah_route_decide` is absent from it, and
  `plan-lane-allowlist-drift.spec.ts:39-45` requires every entry to have caller-policy class `read`.
  `ptah_lane_usage` is privileged (T4), so `plan-lane-tool-policy.ts` is **untouched**. The
  golden fixture is untouched as well (T10).
- Files: MODIFY `protocol-dispatcher.ts`, `mcp-stdio/agent-tool.dispatcher.ts`, `effective-tool-list.ts`,
  `mcp-caller-policy.ts`, `tool-result-budget.ts`, `namespace-builders/system-namespace.builders.ts`, and
  the spec and snapshot files above. All are under `libs/backend/vscode-lm-tools/src/lib/code-execution/`.

### 7. Docs

- `apps/ptah-docs/src/content/docs/mcp-and-skills/ptah-tools.md`: one row for `ptah_lane_usage`.
- A4 settled: `ptah-core-prompt.ts:80` does list `ptah_agent_list`, but the prompt is **not edited** (T10).
  The serialised prompt is pinned verbatim in
  `libs/backend/agent-sdk/src/lib/helpers/__fixtures__/sdk-query-options-builder.golden.json`. It is also
  capped at 9 000 chars and 2 261 tokens (`ptah-core-prompt.spec.ts:21-24`). Discovery goes through the
  deferred tool's description instead, which already says "Use when ptah_agent_list shows unknown or no usage
  source". `agent-sdk` is out of this task's write set.
- Files: MODIFY `apps/ptah-docs/src/content/docs/mcp-and-skills/ptah-tools.md` only.

## Integration architecture

- Data flow:
  1. The MCP request goes to the zod parse.
  2. `agent.list()`, then the row filter.
  3. `agent.limits(rows, {refresh, allowCliFallback, includeLocalEvidence})` runs
     `LaneLimitLookupService.lookup`, which reads the owner and then `PlanUsageService.getOwnerSnapshot`
     (refresh) or `snapshotWithoutRead`, and classifies the lane.
  4. Per lane: the outcome reader and `status()`, then `deriveLaneLimitVerdict`.
  5. `renderLaneUsageReport` builds the report and applies the budget fit.
  6. `createToolSuccessResponse`.
- State: none new. Caches stay in `PlanUsageService` (30 s) and the readers. The ledger is read-only here.
- External boundaries:
  - args are validated by zod;
  - lane ids are only compared, never used in paths;
  - no secrets are logged; reader errors log `errorName` only (`lane-limit-lookup.service.ts:269-273`);
  - the tool's output carries no credential refs: the owner `key` is omitted and only `label` is shown.
- Failure and rollback: read-only. Every partial failure becomes an `unknown` lane with a cause. There
  are no writes to roll back.
- Observability: `logger.info('[MCP] ptah_lane_usage called', {lanes: count, refresh})` and the debug
  logs for evidence-read failures. The result itself states `read.lookup` and `localEvidence`.

## Architecture-level quality requirements

- Functional: U1-U12 acceptance as written.
- Performance:
  - Without refresh: about lookup time (3 s, or 12 s for Codex and Antigravity) plus at most 2 s of
    evidence reads.
  - With refresh: bounded by the same per-lane deadlines (`lane-limit-lookup.service.ts:187-198`).
- Security:
  - privileged callers only;
  - no new process type;
  - the paid probe stays behind the existing pacing and breaker.
- Maintainability:
  - no edits in D5 files;
  - no new Nx edge: shared remains a util, and vscode-lm-tools already imports lane-outcomes and cli-agent-runtime;
  - no vendor names in static strings (formatter rule R8, `agent-limit.formatter.ts:8`).
- Testability: the pure shared function and the pure renderer carry the logic. The handler and the
  builder are tested with fakes.

## Test plan

| Fixture | Asserted in | Expect |
|---|---|---|
| grok: synthetic `no-usage-source`, usage-limit outcome 10 min old, no success | shared spec, limits spec, tool spec, formatter spec | `at-limit` / `recent-failure` / `error-derived`; action `use-alternative:codex` when codex is in confirmed room, else `wait-until:<now+5min iso>` (estimated) |
| grok: same, plus a `delivered` outcome 2 min old | shared, tool | `unknown`, `why` mentions success since |
| grok: stop with `stopResetAt` in 2 h | shared, tool | `at-limit`, `wait-until` with the exact reset, not estimated |
| antigravity: Claude/GPT pool AT LIMIT windows, Gemini pool unknown, Gemini usage-limit outcome | limits spec, tool, formatter | two `pools[]`; Gemini becomes `at-limit` (`recent-failure`), Claude/GPT keeps `windows` basis |
| codex near-limit (window 92 %, `provider-api`, readAt 20 s ago) | tool | `near-limit`, `spawn-with-care`, `source.ageSec 20`, `cache:'cached'` |
| codex with refresh, readAt after the request start | lookup spec (refresh forwarded), tool | `cache:'refreshed'`, `refreshed:true` |
| cursor: no owner, no snapshot, usage-limit outcome | limits spec, formatter, tool | `at-limit` even with no snapshot (laneBlock order) |
| cursor: no owner, no evidence | tool | `unknown`, `why:'limits not tracked'`, `treat-as-risky` |
| kimi lookup `timeout`; ptah-cli lookup `failed` | tool | `unknown`, `retry-lookup`, `read.lookup` set |
| outcome reader missing / throws / slow (fake timers) | limits spec | `localEvidence:'unavailable'`, the engine verdict stays |
| copilot shared placeholder with ledger evidence | lookup spec | snapshot `ownerEvidence` comes from the fake ledger |
| 60 lanes | tool | under `LANE_USAGE_RESULT_BUDGET`, `truncated:true` |
| invalid args (`recentWindowHours: 0`, extra key, `lanes: []`) | tool | tool error naming the issue |
| `ptah_agent_list` with no evidence | existing formatter / dispatcher specs | output unchanged |
| grok and cursor `recent-failure`: alternatives and `### Plan limits` (F1) | formatter spec | the exact U7 lines and rows. No `no limit recorded`, and no `unknown` State cell |
| passed reset at `now-1h` (stop at `now-2h`) plus a usage-limit outcome at `now-10min` (F2 edge 1) | shared spec | `at-limit`, estimated reset. The counter-case outcome at `now-90min` gives `unknown`/`reset-passed` |
| usage-limit stop at `now-25h` with `stopResetAt` at `now+3d`, 24 h window (F2 edge 2) | shared spec, tool | `at-limit`, `wait-until:<now+3d iso>`, not estimated |
| antigravity: Claude/GPT pool near-limit, Gemini pool unknown plus a Gemini usage-limit outcome (F3) | limits spec, tool | Gemini pool `at-limit`, lane `at-limit` (roll-up), not `near-limit` |

## Risks

- R1: the other session's PR (TASK_2026_2402_3d80) changes Kimi and Antigravity windows and adds
  `PlanLimitWindow.disabled?`. The renderer must pass unknown window fields through and must not
  switch on them exhaustively. Rebase after it lands.
- R2: TASK_2026_2404 R21 must call `deriveLaneLimitVerdict` and not fork it. Name the export in
  2404's plan.
- R3: on HTTP, `ptah_agent_list` now does evidence reads, about 200 ms and capped at 2 s. That is
  acceptable next to the 12 s lookup.
- R4: refresh on many lanes at once starts several CLI probes. Kimi and Antigravity runners share one
  process per owner (`runFallbackUsage`), which bounds this.
- R5: if A1 fails, the evidence is weaker but stays correct, because the outcome rows remain.

## Decisions

| # | Decision | Options | Evidence | Reversible |
|---|---|---|---|---|
| T1 | Shared function lives in `libs/shared/src/lib/utils/lane-limit-evidence.ts`, exported from `utils/index.ts` | shared util / cli-agent-runtime / lane-state.ts | lane-routing imports only shared and platform-core; D5 excludes the plan-limits barrel | yes |
| T2 | Evidence is attached in `ptah.agent.limits` behind `includeLocalEvidence`, not in the lookup service | namespace builder / lookup service | vscode-lm-tools already resolves lane-outcomes (`ptah-api-builder.service.ts:1463-1489`); avoids a new edge and a spawn-gate change | yes |
| T3 | A recent failure only upgrades an `unknown` engine state; measured windows win | always override / unknown only | brief rule; windows are measured data | yes |
| T4 | The tool is privileged-only (`AGENT_CONTROL_TOOLS`) | read-only set / privileged | refresh may start a paid probe (D3); `ptah_route_decide` is privileged (`mcp-caller-policy.ts:90-114`) | yes |
| T5 | No stdio twin of the tool | twin / none | the stdio MVP catalogue does not carry `ptah_route_decide` either (`stdio-mcp-server.service.ts:48`) | yes |
| T6 | stdio `agent_list` gets evidence but not `allowCliFallback` | add both / evidence only | the fallback starts CLI probes from an external host; the evidence reads are local and cheap | yes |
| T7 | The 15 min retry constant moves to shared and the classifier imports it | duplicate / move | `lane-limit-classifier.ts:106` was private | yes |
| T8 | Spend comes from `snapshot.localUsage` or outcome sums, never `UsageAnalyticsService` | analytics / local | analytics is in the D5 area and heavy | yes |
| T9 | Budget is 24 000 chars / 9 600 tokens with a renderer-side fit; never an error | error like route_decide / degrade | a partial answer is still useful; the JSON must never be cut | yes |
| T10 | `ptah-core-prompt.ts`, its golden fixture and `plan-lane-tool-policy.ts` are not edited; `agent-sdk` is out of scope | add a prompt line plus a golden update plus agent-sdk checks / tool description only | the prompt is pinned verbatim in `sdk-query-options-builder.golden.json` and budget-capped (`ptah-core-prompt.spec.ts:21-24`). The plan-lane list is read-only only (`plan-lane-allowlist-drift.spec.ts:39-45`), and the tool is privileged (T4). The deferred tool description carries the "when to call" hint | yes: adding the line later needs the golden fixture regenerated and `-t lint,typecheck -p agent-sdk` plus `--related -p agent-sdk` |
| T11 | A pooled lane's `localEvidence.lane` is the worst of its pool verdicts. The severity table is copied in shared and pinned by a spec | roll-up / derive on top-level engine / export `laneStateSeverity` | `lane-state.ts:391-401` rolls up before evidence. `laneStateSeverity` (`:448-453`) is private, and D5 forbids editing `lane-state.ts` | yes |
| T12 | A future `stopResetAt` survives the window filter. A passed reset clears only signals at or before `max(stop.at, stopResetAt)` | global reset check / per-signal cutoff | outcomes carry no `stopResetAt` (`lane-outcome.types.ts:181-212`). Only stops do (`agent-process.types.ts:425`) | yes |

## Team-leader handoff

- Recommended executors: backend-developer for all batches (TypeScript, backend libs; no UI).
- Complexity: MEDIUM. There are 3 libs and one new tool, all on established patterns. The risk is in
  pinned tool-list specs.
- Dependencies and ordering: Batch 1, then Batch 2, then Batch 3, then Batch 4. B2 imports B1's
  export. B3 uses B2's types.

### Batch 1: shared function and lookup (projects `shared`, `cli-agent-runtime`)

- Write: Component 1 files, Component 2 files.
- Read:
  - `lane-limit-lookup.service.ts:100-277`;
  - `plan-owner-read.ts:56-67,204-226`;
  - `lane-limit-classifier.ts:100-110,290-300`;
  - `lane-state.ts:225-290,391-401,448-453` (roll-up and severity order for `worstLaneLimitVerdict`);
  - `lane-outcome.types.ts:98-262`;
  - `agent-process.types.ts:455-470,1011`.
- Verify:
  - `npm run verify -- --related -p shared,cli-agent-runtime`
  - `npm run verify -- -t lint,typecheck -p shared,cli-agent-runtime`
  - CLI lane only:
    - `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/utils/lane-limit-evidence.spec.ts`
    - same for `libs/backend/cli-agent-runtime/jest.config.ts` with the lookup and classifier specs
    - `npx tsc --noEmit --project libs/shared/tsconfig.lib.json`
    - `npx eslint <changed files>`
- Acceptance: U4 including both F2 edge cases and their counter-cases, `worstLaneLimitVerdict` order,
  U5 (function level), U8 (lookup), U9.
- Required Skills: none

### Batch 2: evidence attachment and formatter (project `vscode-lm-tools`)

- Write: Component 3 and Component 4 files.
- Read:
  - `agent-namespace.builder.ts:290-300,455-470,1095-1125`;
  - `types.ts:325-380`;
  - `ptah-api-builder.service.ts:565-580,880-895,1455-1490`;
  - `agent-limit.formatter.ts:1-662` (`planLimitRows` `:409-505` and `alternativeLine` `:579-606` are in scope, F1).
- Verify:
  - `npm run verify -- --related -p vscode-lm-tools`
  - `npm run verify -- -t lint,typecheck -p vscode-lm-tools`
  - CLI lane only: `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath <agent-namespace.limits.spec.ts> <agent-limit.formatter.spec.ts>`,
    tsc, eslint.
- Acceptance: U6 (formatter), U7 at formatter level (the column, the alternatives line and the plan-limits row
  for grok and cursor), the F3 pooled roll-up, and U11 (evidence unavailable).
- Required Skills: none

### Batch 3: tool, wiring and pinned tests (project `vscode-lm-tools`)

- Write: Component 5 and Component 6 files.
- Read:
  - `outcome-report.tool.ts:1-80`;
  - `route-tool-handlers.ts:80-100,235-250`;
  - `protocol-dispatcher.ts:340-371,2020-2052,2950-2960,3420-3470`;
  - `agent-tool.dispatcher.ts:285-305,1060-1085`;
  - `effective-tool-list.ts:160-215`;
  - `mcp-caller-policy.ts:55-115`;
  - `tool-result-budget.ts:85-180`.
- Verify: as in Batch 2, plus `npm run verify -- -t lint,typecheck -p vscode-lm-tools,ptah-electron`
  (the shared lib changes touch Electron).
- Acceptance: U1, U2, U3, U5 (tool), U7 (both surfaces), U8 (cache field), U10, U11, U12.
- Required Skills: none

### Batch 4: docs (project `ptah-docs` only)

- Write: `apps/ptah-docs/src/content/docs/mcp-and-skills/ptah-tools.md` only. Do not write anything in
  `libs/backend/agent-sdk/**` (T10). That includes `ptah-core-prompt.ts`,
  `sdk-query-options-builder.golden.json` and `plan-lane-tool-policy.ts`.
- Verify: `npm run verify -- -t lint -p ptah-docs`.
- Acceptance: the tool is documented. A3 and A4 are settled in Components 6 and 7, and
  `git diff --stat main -- libs/backend/agent-sdk` is empty.
- Required Skills: none

- Parallel-safe work: none. The batches are file-disjoint but depend on each other's types. Batch 4
  can run in parallel with Batch 3.
- Files affected:
  - CREATE:
    - `libs/shared/src/lib/utils/lane-limit-evidence.ts` (+ `.spec.ts`)
    - `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tools/lane-usage.tool.ts`
    - `.../tools/lane-usage.handler.ts`
    - `.../tools/lane-usage.report.ts`
    - `.../tools/lane-usage.tool.spec.ts`
  - MODIFY:
    - `libs/shared/src/lib/utils/index.ts`
    - `cli-agent-runtime/.../limits/lane-limit-lookup.service.ts` (+ spec)
    - `.../limits/lane-limit-classifier.ts`
    - `vscode-lm-tools/.../code-execution/types.ts`
    - `.../namespace-builders/agent-namespace.builder.ts`
    - `.../namespace-builders/agent-namespace.limits.spec.ts`
    - `.../namespace-builders/system-namespace.builders.ts`
    - `.../ptah-api-builder.service.ts`
    - `.../mcp-core/agent-limit.formatter.ts` (+ spec)
    - `.../mcp-core/protocol-dispatcher.ts`
    - `.../mcp-stdio/agent-tool.dispatcher.ts`
    - `.../mcp-core/effective-tool-list.ts`
    - `.../mcp-core/mcp-caller-policy.ts`
    - `.../mcp-core/tool-result-budget.ts`
    - the pinned specs and snapshots listed in Component 6
    - `apps/ptah-docs/src/content/docs/mcp-and-skills/ptah-tools.md`
  - UNTOUCHED (explicit): `libs/backend/agent-sdk/**`. That covers `ptah-core-prompt.ts`, the golden fixture
    and `plan-lane-tool-policy.ts`.
- Verification points:
  - No diff in any D5 file: `git diff --stat main` must not list `plan-usage.service.ts`, `readers/`,
    `plan-limit-ledger*`, `plan-limit.types.ts`, `utils/plan-limits/index.ts` or `model-pools.ts`.
  - The formatter snapshots for `ptah_agent_list` are unchanged when there is no evidence.
  - The pre-push hook's di-lint and `validate-deps` must pass.
  - CI on the PR is the full gate.
