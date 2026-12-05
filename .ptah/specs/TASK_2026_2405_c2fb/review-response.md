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
