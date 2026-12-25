# Review of the whole-fix lane (TASK_2026_2549_3549)

Verdict: APPROVE with two moderate follow-ups. 0 blocking, 0 serious, 2 moderate, 3 minor.
Scope: `/tmp/pi-review-r3/FIXES.diff` against r2 (the permission-card files were skipped). I read the dispatcher, bridge, resolver, `AgentSpawnEnvironment`, namespace builder, pi-tools, runtime, ledger, usage capture and restored stats. I ran no tests or builds.

## Checked, no defect found
- B1 (`protocol-dispatcher.ts:1575-1593,1638-1639`): `pi` exists only when `deps.nativeSkills` is set and the `piCalls` ALS store is present (`:1524-1526`). HTTP, MCP and other callers keep `approvedPin=false`, so their behaviour is unchanged. Forged `card` and `piCall` keys are refused (`native-tool-bridge.ts:176-195`). The match covers owner, target, ptahCliId, model, tier, effort, role, files, deliverables, taskFolder, timeout, folder (realpath), instruction, permission and network. `checkPiOptions` and `checkPiTarget` run again after resolution (`agent-namespace.builder.ts:854-886`), so a resolver rewrite cannot slip through. Hardening only: `verifyUserPin: () => 'named'` answers 'named' for any selector (`:1639`). Binding it to `card.target`/`card.targetId` would cost nothing.
- 1-hour cache writes: `cacheCreation1hTokens` is a subset of `cacheWriteTokens`, and `pricing.utils.ts:381-382` subtracts it, so nothing is counted twice. Other providers pass `undefined`, as before. Live (`pi-isolation.ts`) and restored (`pi-restored-stats.ts:31`) both use `piUsageCounts`.
- Item 8: no relative `import()` of a Pi module remains (`rg` finds only `parse5` and the worker's own packages). The worker and network start only from the runtime factory, as before.

## Moderate
1. An incomplete turn is saved as a fully priced turn.
   - Where: `provider-session-usage-ledger.ts:219-221` returns a non-null `totalCost` with `pricingCoverage:'partial'`. `provider-session-usage-capture.ts:59-66,98-100` reads only `totalCost`.
   - Effect: the observed subtotal is written to the usage sink as `model-priced`. Lane-spend and analytics coverage (`lane-spend-ledger.service.ts:145,177`) then report it as complete. The live `turnCost` and `modelUsage.costUSD` (`provider-session-turn-stream.ts:518,551`) show it as the exact cost of the turn.
   - Fix: when `turn.usage.incomplete` is set, write `totalCostMicroUsd:null, totalCostAuthority:'unpriced'` and send `turnCost:null`. The subtotal can stay in `knownCostMicroUsd` on the model row.
2. M1 is still open for a turn with no observed usage.
   - Where: `pi-runtime.ts:812-818` emits `usage` only when `turn.usage` is set.
   - Path: the user stops the turn during its first inference, or that inference fails. `settle(turn,null)` runs and `turn.usage` stays undefined. `provider-session-turn-stream.ts:260` skips the turn, so the live ledger keeps `pricingCoverage:'full'`. On reopen, `pi-restored-stats.ts:26,37` shows `partial`.
   - Fix: when `turn.usageIncomplete && !turn.usage`, emit `usage:{inputTokens:0,outputTokens:0,incomplete:true}`.

## Minor
3. The model never sees the new refusal text.
   - Where: `pi-tools.ts:309-311` turns every `previewLane` error into `refusal.preview` (`pi-tools.ts:43-44`). That text says "supply cli" and does not mention ptahCliId, while the tool description allows it (`effective-tool-list.ts:419`). The spec tests only the bridge message (`native-tool-bridge.spec.ts:486`).
   - Non-Pi callers: not affected, because `previewLane`'s only caller is `pi-tools.ts:302`.
   - Fix: change the text to "supply cli or ptahCliId, permission and network".
4. The item-8 guard passes without checking anything.
   - Where: `pi-packaging.spec.ts:47-53` checks only modules reached by a relative `import()` in `di/pi`, and none remain, so `lazyModules` is empty. A `` import(`./pi-${x}`) `` call, or an `import()` outside `di/pi` (for example in `provider-session-composition.ts`), would pass. So would a lib missing from the hand-written list of 7, or a transitive import through another `@ptah-extension/*` package.
   - Fix: assert that `apps/ptah-electron/src` has no non-literal or relative `import()`.
   - Start-path cost: `node:sqlite` (`pi-history.ts:23`) and `gpt-tokenizer` (`pi-prompt.ts:9`) now load at start even when Pi is off. This adds cost but does not start a worker or use the network.
5. Per-model cost differs between live and restored views.
   - Where: after an incomplete turn, the live `costUSD` is `null` (`provider-session-usage-ledger.ts:198,320`). The restored value is a number, because restored turns carry no `incomplete` flag (`pi-restored-stats.ts:31-40`).
   - Fix: pass `incomplete` through `piUsageCounts` for receipt turns that are not observed.

Out of brief: `pi-prompt.ts:147-159` (shortfall check) and the `PI_SKILLS_SKIPPED` log (`pi-composition.ts:591`) changed without a finding behind them. I read them and found no defect.
