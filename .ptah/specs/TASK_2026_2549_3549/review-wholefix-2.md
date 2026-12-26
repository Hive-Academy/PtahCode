# Review of whole-fix round 2 (TASK_2026_2549_3549)

Verdict: REVISE. 0 blocking, 0 serious, 1 moderate, 1 minor. Scope: `/tmp/pi-review-r4/FIXES.diff` against r3, without pi-settings. I also read the ledger seed path, the SQLite usage reads and usage-summary. I ran no tests.

## Fixed, no defect found
- 2: `pi-runtime.ts:816-825` emits zero counts with `incomplete:true`. `provider-session-usage-ledger.ts:174,297` makes the live session `partial`, which matches the restored view.
- 3: `pi-tools.ts:44`. 5: `pi-restored-stats.ts:36-46` marks each non-observed or pending turn incomplete, so the restored per-model `costUSD` is null, as it is live (`ledger.ts:202,320`).
- Live payload: `turnCost` and `modelUsage.costUSD` are null (`ledger.ts:223`, `turn-stream.ts:518,551`). Lane spend reads `totalCostAuthority` (`lane-spend-ledger.service.ts:17`), which is `unpriced`.
- Other providers: `incomplete`, `hasIncompleteUsage` and `observedSubtotal` apply only when `profile==='pi'` (`ledger.ts:173-174,224`). The capture output stays the same when `observedSubtotal` is undefined (`capture.ts:59,98-100`).
- 4: `pi-packaging.spec.ts:16-21` flags computed, relative and `@ptah-extension/*` `import()` calls in all of `apps/ptah-electron/src`. A bare package literal and `typeof import()` (an ImportType node) are not flagged.

## Moderate
1. A persisted incomplete Pi turn still counts as exactly priced in analytics and on resume.
   - Where: `provider-session-usage-capture.ts:59-61,94-95` writes the subtotal to the model row as `knownCostMicroUsd` with authority `model-priced` or `provider-reported` (the spec `capture.spec.ts:+29` asserts `provider-reported`).
   - Analytics path: `session_usage_turns` stores one row per model. `has_unpriced` is `MAX(known_cost_micro_usd IS NULL)` (`session-stats-repository.ts:739,771`; `session-aggregate-rebuild.ts:79`). `usage-summary.service.ts:304-315` therefore gives the turn `costSource` `provider-reported`/`model-priced` with an exact `costUsd`.
   - Resume path: `chat-adapter.ts:392,401` seeds the ledger. `session-stats-repository.ts:682` counts the turn as priced (`unpriced_events=0`). `ledger.ts:245-274` then gives that model `unpricedTurns=0`, so after the next complete turn the live `costUSD` is a number, while `piRestoredStats` shows null.
   - Fix: when `observedSubtotal !== undefined`, write the model row as `knownCostMicroUsd:null, costAuthority:'unpriced'`, and update the capture spec.

## Minor
2. The guard reads `*.spec.ts` too (`pi-packaging.spec.ts:29`), so a future spec that uses `await import('./x')` (`jest.isolateModules`) fails it, although no production lazy load exists. Fix: drop `.spec.`/`.test.` files from `electronSources`.
