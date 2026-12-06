# Review response - TASK_2026_2405_c2fb (revision round 1)

This responds to `review-implementation-plan.md` (VERDICT: REVISE). I checked each finding against the source before
changing `implementation-plan.md`. No D5-protected file enters the write set.

| Finding | Severity | Verdict | Verification (file:line) | Change made (plan section) |
|---|---|---|---|---|
| F1: `alternativeLine` and `planLimitRows` ignore `recent-failure` | Serious | Accepted | `agent-limit.formatter.ts:134-139` (`ownerLimitEvidence` reads only `owner-limit` reasons). `:579-606` falls back to `noWindowsDetail` (`:562-577`), which says "no usage source, no limit recorded" or "limits not tracked, no limit recorded". `:481-505` gives State `unknown`/reason text. `formatAlternatives` groups by `effectiveLaneState` (`:631-639`), so the lane would land under At limit with contradictory text | U7: exact alternatives lines and `### Plan limits` cells for grok and cursor. Component 4: new `alternativeLine` and `planLimitRows` responsibilities, including the pool-with-windows extra row. Component 4 verification seam, Test plan row (F1), Batch 2 read range and acceptance |
| F2: reset-expiry ordering clears newer failures, and the window filter drops future resets | Serious | Accepted | `LaneOutcomeSummary` has no `stopResetAt` (`lane-outcome.types.ts:181-212`). Only stops carry it (`agent-process.types.ts:425`). The plan's "entries older than the window are ignored" rule ran before U4(a) | U4 (a)/(b) reworded. Component 1 rules rewritten as ordered steps 1-7: a future-reset stop survives the window, and the per-signal cutoff is `max(stop.at, stopResetAt)`. Four new spec cases (both edges plus counter-cases). Test plan rows. Decision T12. Batch 1 acceptance |
| F3: pooled lane `localEvidence.lane` diverges from `pools` | Moderate | Accepted | `lane-state.ts:391-401` sets the top-level state to the worst pre-evidence pool. `laneStateSeverity` (`:448-453`) is private, and D5 forbids exporting it | Component 1: `worstLaneLimitVerdict` export with its own pinned severity order. Component 3: pooled roll-up rule, plus unmapped-model evidence goes to every pool (T3 limits its effect). New limits-spec case. Test plan row. Decision T11. Batch 1 read range |
| F4: `ptah-core-prompt.ts` edit breaks the golden fixture, agent-sdk checks are missing, and A3 is open | Moderate | Accepted, resolved by removing the edit rather than adding it | `ptah-core-prompt.ts:80` lists `ptah_agent_list`, and the golden fixture serialises the prompt (2 occurrences). `ptah-core-prompt.spec.ts:21-24` caps 9 000 chars / 2 261 tokens. `plan-lane-tool-policy.ts:21` holds read tools only, and `plan-lane-allowlist-drift.spec.ts:39-45` requires class `read`. `ptah_lane_usage` is privileged (T4) | Component 6: A3 settled, `plan-lane-tool-policy.ts` untouched. Component 7: A4 settled, the prompt is not edited, and discovery goes through the deferred tool description. Decision T10 records what a later reversal needs (golden regen plus `-t lint,typecheck -p agent-sdk` and `--related -p agent-sdk`). Batch 4 rewritten to cover `ptah-docs` only, with an explicit empty `agent-sdk` diff check. Files affected lists `agent-sdk/**` as UNTOUCHED |
| F5.1: U6 names `statusLines`, U2 lacks it | Minor | Accepted | Plan U2/U6 text | U2: `statusLines: string[]` added |
| F5.2: U5 "(estimated)" vs U6 verbatim `blockedColumn` | Minor | Accepted | `laneBlock` drops estimated resets, so `blockedColumn` prints `reset unknown` (`agent-limit.formatter.ts:308-317`) | U5/U6: `why` starts with the exact `blockedColumn` text, then appends `; retry estimated after <iso> (estimated)` only when `resetEstimated`. The parity test checks the prefix |
| F5.3: `blockedColumn` is not exported | Minor | Accepted | `agent-limit.formatter.ts:308` is `function blockedColumn`. `laneBlock` is exported at `:216` | Component 4: "Export `blockedColumn` (today private at `:308`)" |
| F5.4: wrong `vendor-roster-drift.spec.ts` path | Minor | Accepted | The file is at `libs/backend/vscode-lm-tools/src/lib/code-execution/vendor-roster-drift.spec.ts`, not under `mcp-core` | Component 6 pinned-tests list corrected. The `mcp-mandate-manifest` and `index.barrel` specs are confirmed under `mcp-core/` |

## D5 check

None of the fixes needs a protected file. F3's severity order would be cleaner as an export from
`lane-state.ts`, but that file is D5-protected, so the shared function keeps a pinned copy (T11). This is
noted for a later cleanup after TASK_2026_2402_3d80 lands, not done here.

## Code review (Gemini) response

Review: `review-code.md` (findings 1-10). Each "reproduced" spec below was run against the HEAD
(`434ccfed47`) logic files and failed, then passed with the fix. Specs live in
`libs/backend/vscode-lm-tools/src/lib/code-execution/`.

| # | Result | Proof (spec) |
|---|--------|--------------|
| F1 | Fixed. The trailing `else if` in `alternativeLine` now appends ` · no usage source` only to an owner-evidence part; the recent-failure part already carries it. | `agent-limit.formatter.spec.ts` › "grok: the list column, the At limit line and the Plan limits row" now asserts the whole line (`^...· no usage source$`). Reproduced (HEAD printed the suffix twice). |
| F2 | Fixed. `laneEvidence` derives the lane and every pool verdict from all outcome rows (pool-filtered); only the returned `recentOutcomes` is capped at 20. | `agent-namespace.limits.spec.ts` › "code review F2: a usage-limit row older than the newest 20 still decides the verdict" and "... a pooled lane splits every row, not only the newest 20". Both reproduced. |
| F3 | Fixed. New optional `LaneLocalEvidence.totals` (`LaneLocalTotals`: lane-wide `usageLimitFailures`, `lastUsageLimitAt`, `lastSuccessAt`, `usageLimitModels`, `outcomes`, `tokens`, `costUsd`), computed in `attachLaneEvidence` from every row and stop through `deriveLaneLimitVerdict`, so an outcome row and its stop count once. `localEntry` reads counts, models and spend from it. The lane verdict stays the worst pool's. The field is optional, so hand-built evidence still type-checks and falls back to the old reads. This also closes the F9.3 note that spend summed at most 20 rows. | `agent-namespace.limits.spec.ts` › "code review F3: totals span every pool, not only the worst one"; `lane-usage.tool.spec.ts` › "pooled lane (antigravity) at tool level" › "F3: local counts are lane-wide, agreeing with the failure models" (reproduced: HEAD gave `count: 0` with `models: ['gemini-2.5-pro']`) and "F3: a recent-failure pool outranks a near-limit pool". |
| F4 | Disputed (main claim). Hardened anyway. `Promise.race` attaches its own reject handler to every input promise, so a reader rejection after the timeout is handled. It is never an `unhandledRejection`. Checked in plain Node: a promise rejecting at 300 ms raced against a 100 ms timeout gave no `unhandledRejection` event. Still changed: the read now settles to `{rows}` or `{error}` before the race (a synchronous throw from `recentOutcomes` is covered too), and the timer is `unref`'d as in `lane-limit-lookup.service.ts`. | `agent-namespace.limits.spec.ts` › "code review F4: a reader that rejects after the timeout leaves no unhandled rejection" (regression guard; passes on HEAD and on the fix, as the dispute predicts). |
| F5 | Fixed. `fitReport` has two more steps. Step 5 reduces every lane, pressed ones included, to its verdict core. Step 6 then drops trailing lanes until the report fits and records `omittedLanes` (new optional report field; the names stay in `alternatives`). | `lane-usage.tool.spec.ts` › "code review F5: an all-pressed roster stays under the budget; leftover lanes are counted" (60 and 400 at-limit lanes). Reproduced. |
| F6 | Fixed. With no evidence verdict, `laneEntry` rolls the lane verdict and basis up from the pool verdicts with `worstLaneLimitVerdict`, and `suggestedAction` reads the reset from the worst pool. Note: the scenario needs a full window with no exhaustion evidence. A fresh `provider-api` 100% reading is already at limit in the engine, so it does not reproduce this. The spec uses a reset-less `stream-event` reading, which leaves both pools `near-limit`. | `lane-usage.tool.spec.ts` › "F6: without evidence the lane verdict is the worst pool verdict". Reproduced (HEAD: `near-limit`). |
| F7 | Fixed. For `snapshot.localUsage`, spend now reports `range` and `observedAt` and never `since`. It also reports `requests` when the source sets it. `since` is now optional and is only set for `lane-outcomes` spend. The docs paragraph in `ptah-tools.md` names no spend fields, so it is unchanged. | `lane-usage.tool.spec.ts` › "code review F7: a source usage figure keeps its own range, never the evidence window". Reproduced. |
| F8 | Fixed. `engineOf` strips `localEvidence` before `laneBlock`. | `agent-namespace.limits.spec.ts` › "code review F8: engineOf ignores attached evidence". Reproduced (HEAD: `at-limit`/`windows`). |
| F9 | Done. The tests are F9.1 (pooled antigravity fixtures above: near-limit + recent-failure, mixed counts, no evidence with a full-window pool), F9.2 (the F1 spec), F9.3 (the F2 specs), F9.4 (the F4 spec), F9.5 (the F5 spec) and F9.6 (`mcp-caller-policy.spec.ts` › "keeps ptah_lane_usage privileged only (TASK_2026_2405 U12)"). | as listed |
| F10 | Partly fixed. `lanes` items are now `z.string().max(128).trim().min(1)`, so the length bound applies before trimming. Disputed: the `null` → `{}` default is kept. A no-argument MCP call can arrive with `arguments: null`, and rejecting it would turn a harmless empty call into a tool error. A null cannot carry any field, so there is no validation gap. | `lane-usage.tool.spec.ts` › "code review F10: a padded lane name over 128 characters is rejected". Reproduced. |

Spawn paths are unchanged: `includeLocalEvidence` is still opted in only by `ptah_agent_list`/`agent_list` and
`ptah_lane_usage`. No D5-protected or TASK_2026_2402_3d80 files were touched.

### Verification (code review fixes)

- Focused: `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false
  --runTestsByPath` lane-usage.tool, agent-limit.formatter, agent-namespace.limits, mcp-caller-policy specs.
  The result was 4 suites and 124 tests passed. Against HEAD logic: the formatter and namespace specs had
  5 failures (F1, F2 x2, F3, F8). The tool spec had 4 failures (F3, F5, F7, F10), plus F6 in a separate run.
- `npm run verify -- --related -p vscode-lm-tools` gave 67 suites: 65 passed and 2 failed. There were
  2931 tests: 2902 passed, 1 failed and 28 skipped. Both failures are the known environmental ones:
  `code-namespace.nav.spec.ts` (symlink EPERM) and `mcp-response-formatter.spec.ts` (JS heap OOM).
  `shared` was not touched.
- `npm run verify -- -t lint,typecheck -p vscode-lm-tools,ptah-electron` ran 4 tasks: 3 succeeded and
  1 failed. `ptah-electron:typecheck` died with a JS heap OOM, not a type error. The re-run
  `NODE_OPTIONS=--max-old-space-size=4096 node scripts/verify.mjs --exec --task usage-fix-electron-tc --
  npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` exited 0 with no errors.

## PR #1680 bot review (CodeRabbit + PtahCode)

Review head `9b55b1e0599c`. Paths are under `libs/backend/vscode-lm-tools/src/lib/code-execution/`
unless they say otherwise. The regression specs are named by their `it` titles. Each one fails
against the review head and passes after the fix. The exception is the 4813262808 one-word change,
which has no separate spec.

| Finding id | Topic | Verdict | Change / reason | Spec |
| --- | --- | --- | --- | --- |
| 4813262794 (CR) | Stored known-reset verdict is used after its reset passes | CONFIRMED-fixed | New shared `currentLaneLimitVerdict(verdict, now)` (`libs/shared/src/lib/utils/lane-limit-evidence.ts`). It is applied in `agent-limit.state.ts` `evidenceVerdict(limit, now)`, which `laneBlock` uses, and in `lane-usage.report.ts` `evidenceOf(limit, now)`, which the verdict, `why` and `suggestedAction` use, so blocking and the report agree | `lane-limit-evidence.spec.ts` › "currentLaneLimitVerdict (PR #1680 review)" (2 cases); `lane-usage.tool.spec.ts` › "a known reset that passes during the lookup no longer blocks the report" |
| 4813262808 (CR) | Lane-usage dispatch returns without `await` inside the tool try/catch | CONFIRMED-fixed | `protocol-dispatcher.ts`: `return await laneUsageResponse(...)` | No separate spec. The rethrow spec in the next row exercises the path that the `await` now routes into the tool boundary |
| 4813262814 (CR) | Unexpected handler failures become a bare `isError` reply with no log or notification | CONFIRMED-fixed | `lane-usage.handler.ts`: new `LaneUsageUnavailableError`. `handleLaneUsageToolCall` replies `isError` only for `ZodError` and that error, and rethrows anything else. The dispatcher catch then logs the failure, sends `onToolResult(..., true)` and returns `Tool ptah_lane_usage failed: ...` | `lane-usage.tool.spec.ts` › "an unexpected failure is rethrown for the dispatcher boundary, not a reply". The existing "is a tool error only when the agent namespace or lookup is missing" still passes |
| 4813262824 (CR) | `spend.since` is sampled after the reads, not at the totals' cutoff | CONFIRMED-fixed | `LaneLocalTotals.sinceMs` (optional) is set by `laneTotals`. `spendEntry` emits it and filters its fallback rows with it | `lane-usage.tool.spec.ts` › "spend.since is the cutoff the totals used, not one sampled after the reads"; `agent-namespace.limits.spec.ts` F3 totals case now pins `sinceMs` |
| 4813262839 (CR) | Source spend is dropped when outcome evidence is unavailable | CONFIRMED-fixed | `sourceSpend(limit)` is split out of `spendEntry`. An `unavailable` lane renders `local: { spend }` from `snapshot.localUsage` and keeps `localEvidence: 'unavailable'`. `LaneUsageLocal.usageLimitFailures` is now optional, because it is absent in that case | `lane-usage.tool.spec.ts` › "unavailable outcome evidence keeps the source spend" |
| 4813262849 (CR), 4813320204 (PtahCode) | The last-resort fit leaves `alternatives` and `unmatched` unbounded | CONFIRMED-fixed | `fitReport` → new `fitNameLists`. A lane-less report that is still over budget keeps a halving prefix of each `alternatives` list and of `unmatched`. It records the cuts in `omittedAlternatives` and `omittedUnmatched`. Small rosters are unchanged, because the step runs only after every lane is gone | `lane-usage.tool.spec.ts` › "the last-resort fit bounds alternatives too, and counts what it cut" (400 long names); "the last-resort fit bounds escaped unmatched names" (32 x control-char names) |
| 4813262856 (CR) | Pool attribution uses `model` (`lane-default`), not `resolvedModel` | CONFIRMED-fixed | `agent-limit-evidence.ts` `poolModel(o) = o.resolvedModel ?? o.model` for the pool filter. A row without a resolved model behaves as before | `lane-usage.tool.spec.ts` › "PR review: a CLI-default run is filed under its resolved model pool only" |
| 4813262885 (CR), 4813320197, 4813320208 (PtahCode) | Outcome evidence reads the global active folder, not the caller's workspace | CONFIRMED-fixed (outcomes) | `lane-outcomes` `LaneOutcomeReader.laneEvidenceOutcomes(laneId, { sinceMs, workspaceRoot? })` takes an explicit root and uses the active root only when none is given. `PtahAPIBuilder.resolveLaneOutcomeReader` binds it to `resolveSessionWorkspaceRoot()`: the declared MCP URL root, then the caller session, then the provider. The routing `recentOutcomes` contract is unchanged. Remaining gap: stop records come from the in-process `getStatus()` list, as before this PR. That list has no workspace filter, but it holds only lanes this process spawned and carries no cross-workspace outcome rows or spend. Scoping it by `workingDirectory` is a follow-up | `lane-outcome-reader.service.spec.ts` › "reads the caller workspace, not the active folder". The builder wiring has no unit spec (container-level) |
| 4813262901 (CR, comment 1: 2,000-row cap) | Totals and verdicts use at most the newest 2,000 rows | DEFERRED | The cap is in the stores themselves: SQLite `LIMIT 2000` (`sqlite-lane-outcome.store.ts:401`), the in-memory `.slice(0, 2000)`, and the key-value store's total eviction to 2,000 rows (`key-value-lane-outcome.store.ts:149`). So a full window does not exist in two of the three stores. A real fix needs aggregate SQL queries (`COUNT`/`SUM` per lane and window) plus a decision for the KV store: a store redesign. Exposure: more than 2,000 runs of one lane inside the window (at most 72 h by the schema) is about 28 runs an hour. The reader logs `Outcome read capped`. Follow-up: add `aggregateByLane(laneId, sinceMs, root)` to `LaneOutcomeStore` and mark `capped` in `LaneLocalTotals` until then | none |
| 4813262901 (CR, comment 2), 4813320236 (PtahCode) | A failed outcome-store read looks like an empty window | CONFIRMED-fixed | `laneEvidenceOutcomes` does not catch, so a store failure rejects. `readOutcomes` already maps a rejection to `{ unavailable: true }`. A telemetry-join failure stays a degraded success, as in `recentOutcomes`. The routing `recentOutcomes` keeps its `[]` fallback | `lane-outcome-reader.service.spec.ts` › "rejects on a store failure, where recentOutcomes resolves []". The existing `agent-namespace.limits.spec.ts` reader-rejection cases cover the mapping to unavailable |
| 4813262911 (CR) | A stop older than the window that still blocks is counted as a failure in the window | CONFIRMED-fixed | `deriveLaneLimitVerdict`: `usageLimitFailures` and `lastUsageLimitAt` use in-window signals only. An older usage-limit stop with a future reset still decides `at-limit` (the early return now checks `futureReset` too) | `lane-limit-evidence.spec.ts` › "F2 edge 2 ..." updated (count 0, no `lastUsageLimitAt`); new "PR review: an in-window failure is counted, the older blocking stop is not" |
| 4813262922 (CR) | `RECENT_FAILURE_RETRY_MS` comment says it ends the block | CONFIRMED-fixed (doc) | Comment now says it is the retry estimate only. The block ends on a later success, a passed known reset or the end of the window. Behaviour is unchanged | n/a (comment only) |
| 4813262873 (CR), 4813320213 (PtahCode) | `stopResetAt` is lost when the agent record expires (`COMPLETED_AGENT_TTL`, 30 min) | DEFERRED | Outcome rows carry no stop fields (`LaneOutcomeRecord` in `libs/shared/src/lib/types/lane-outcome.types.ts`, `LaneOutcomeRowSchema`, the SQLite schema). Persisting the reset needs a schema migration in `lane-outcomes`, plus a change to the completion writer in `cli-agent-runtime`. That is too large for a review fix. Partial mitigation already exists: a usage-limit stop with a future reset is also written to the plan-limit ledger as `error-derived` owner evidence (`cli-agent-runtime/.../agent-process-manager.service.ts:4669-4677`), so the engine keeps the lane `at-limit` until that reset after the record expires. Residual defect: once the reset has passed and the record is gone, the outcome row can re-block with an estimated reset until a success or the end of the window. Follow-up: add a nullable `stop_reset_at` to lane outcomes, written by the completion writer and read into `LaneStopSignal` | none |
| 4813320220 (PtahCode) | `suggestedAction` can name a disabled or uninstalled lane | CONFIRMED-fixed | `buildLaneUsageReport` builds the suggestion list only from confirmed-room lanes that are installed and not disabled. The `alternatives` groups stay complete. The lane entry gains `disabled: true` / `installed: false`, set only in those cases | `lane-usage.tool.spec.ts` › "never suggests a disabled lane as the alternative, and marks it" |
| 4813320225 (PtahCode) | A `lanes` filter hides alternatives, so the report says wait | CONFIRMED-fixed (distinct action) | A filtered report sets `alternativesScope: 'requested-lanes'`. An at-limit lane with no alternative among the requested lanes gets `check-alternatives` instead of `wait-until:...`. The other option, looking up the whole roster, was rejected: a one-lane `refresh:true` request would then read and possibly CLI-probe every provider | `lane-usage.tool.spec.ts` › "a lanes filter says alternatives were not evaluated instead of wait" |
| 4813320239 (PtahCode) | The failure count takes the max of outcomes and stops instead of their union | DEFERRED | A union needs a shared run identity, and neither signal has one. `LaneOutcomeSummary` (the routing `Pick`) has `runId` but no `agentId`, and `LaneStopSignal` has neither. Adding them changes the shared routing summary type used by `lane-routing`. The max is the documented lower bound (`LaneLimitVerdict.usageLimitFailures` doc), and the verdict does not depend on the count. Follow-up together with the `stop_reset_at` work, which adds the same identity | none |
| 4813320243 (PtahCode) | Provider reads continue after an HTTP disconnect | CONFIRMED-fixed | `runLaneUsage` passes `getRequestAbortSignal()` (the MCP request's `_abortSignal`, set by `runWithMcpRequestContext` at `protocol-dispatcher.ts:501-511`) as `signal` to `agent.limits`. `LaneLimitLookupOptions.signal` already reaches the lookup service. `execute_code` (`ptah.agent.usage`) runs inside the same request context, so it gets the same signal | `lane-usage.tool.spec.ts` › "passes the MCP request abort signal to the limit lookup" |

Ownership: no file of TASK_2026_2402_3d80 was touched (auth-providers quota readers, the ledger,
`plan-usage.service.ts`, the shared plan-limit types and `plan-limits` utils, acp-runtime, agent-sdk,
usage-analytics, the frontend). No `catch` was added.

### Verification (bot review fixes)

- `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath
  libs/shared/src/lib/utils/lane-limit-evidence.spec.ts`: 26 passed.
- `npx jest --config libs/backend/lane-outcomes/jest.config.ts ... lane-outcome-reader.service.spec.ts`:
  4 passed.
- `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts ...` lane-usage.tool (35 passed),
  agent-namespace.limits, protocol-dispatcher and agent-limit.formatter specs all passed. The last two
  ran together: 534 passed and 1 skipped.
- `npx tsc --noEmit` for `vscode-lm-tools`, `shared` and `lane-outcomes` (`tsconfig.lib.json`): exit 0.
- `npx eslint` on the 14 changed files: 0 errors. All warnings are pre-existing (max-lines, unused
  imports in `protocol-dispatcher.ts`, non-null assertions in the limits spec).

## PR #1680 PtahCode Review rounds 2 and 3

| Finding | Verdict | Change | Spec |
| --- | --- | --- | --- |
| 4813717146 at-limit pooled lane never suggests its own free pool | Fixed (37bf3fb3f4) | `suggestedAction` falls back to the lane's own confirmed-room pool after other lanes | lane-usage.tool.spec "an at-limit pooled lane falls back to its own pool with room" |
| 4813717151 disabled lane reported spawn-ok | Fixed (37bf3fb3f4) | `lane-disabled` / `lane-not-installed` actions; `verdictCore` keeps the markers | "a disabled or missing lane is never told to spawn" |
| 4813717156 failure models show `lane-default` | Fixed (37bf3fb3f4) | model list uses `poolModel` (resolvedModel first) | CLI-default run spec asserts the models |
| 4813717164 unvalidated caller-declared root | Fixed (37bf3fb3f4) | outcome evidence refused (unavailable) when the declared root is outside the open folders | none (builder wiring) |
| 4814035365 transient 429 blocks a lane all day | Fixed | `RECENT_FAILURE_BLOCK_MS` (60 min, the delivery gate's unknown-reset bound) caps a no-known-reset block | lane-limit-evidence.spec "stops blocking after RECENT_FAILURE_BLOCK_MS" |
| 4814035359, 4814035363 reset lost after the 30-min record TTL | Deferred (as round 1, 4813262873) | needs a lane-outcomes schema change; with the 60-min bound the impact is now limited to a known reset more than 60 min ahead | follow-up |

## PR #1680 PtahCode Review round 4 (abcab4da35, Minor only)

| Finding | Verdict | Change | Spec |
| --- | --- | --- | --- |
| 4814202022 aged-out failure reported as "its reset passed" | Fixed | new `expired: 'block-elapsed'` with its own `why` text | lane-limit-evidence.spec block-bound case |
| 4814202027 fully blocked pooled lane waits for the first pool's reset | Fixed | `suggestedAction` waits for the earliest known reset among at-limit pools | "a fully blocked pooled lane waits for the earliest pool reset" |
| "$limits RPC no longer matches ptah_agent_list rows" | Not actionable | listed by title only; the reviewer kept the detail locally | — |

## PR #1680 PtahCode Review round 5 (63edc494f5, 1 Minor)

| Finding | Verdict | Follow-up |
| --- | --- | --- |
| wait-until can show an already-elapsed time 15-60 min after a failure | Deferred (Minor) | Align the estimated `resetsAt` with the block end (`signal + RECENT_FAILURE_BLOCK_MS`), or never report it before `now` at read time in `currentLaneLimitVerdict` |

Deferred follow-ups overall: 2,000-row outcome cap; persisted stop resets (lane-outcomes schema);
failure-count union; workspace filter for stop records; the round-5 estimate alignment.
