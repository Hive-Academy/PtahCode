# Phase A2 second fix report

Both findings confirmed and fixed. Seven selected regression cases failed against the old behavior and passed after the fixes. This round changed three backend modules and their specs. No renderer or lifecycle files changed.

Backend references below are relative to `libs/backend/agent-sdk/src/lib/`. Budget files are under `helpers/session-budget/`.

## 1. Phase A eligibility during reload and resultless termination

**Confirmed.** A confirmed 82% handoff at revision 5 became ineligible after a live frame and reload at revision 8. The old reload branch forced false even after the route had settled to boundary. The frontend requires true to keep an automatic advisory queued (`libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:808–818`) and to select a new candidate (`libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.ts:210–213`). Teardown cleared estimates without broadcasting a budget.

**Changes**

- `session-budget-handoff.ts:98–101` adds a read-only eligibility check. `session-budget.service.ts:481` uses it during reload. Only an enabled boundary route returns true. A pending notice stays queued.
- `session-budget.service.ts:342–383,536–579` settles the route, consumes transient state once, and republishes eligible handoff or limit states after an unresolved estimate or notice. It uses confirmed amounts at the owner's current revision, falling back to the last confirmed snapshot. The projection keeps compatible stage history without committing provisional spend or running stage actions. A normal result already cleared the transient state.
- `sdk-agent-adapter.ts:390–404,978` wires and removes the publisher. It sends a snapshot-only `session:stats` update. The renderer installs the budget and returns before turn footer processing (`libs/frontend/chat/src/lib/services/chat-store/session-stats-aggregator.service.ts:117–129`). No synthetic result or activity is emitted.

**Regression evidence.** Before the behavioral fix, reload returned false and the terminal callback and all three adapter termination paths produced zero publications. All now pass. See `session-budget.service.spec.ts:400–466` for reload, withdrawal, repeated cleanup, failed delivery and suppression after a result, delivery or disable. `session-budget-handoff.spec.ts:29–41` checks route inspection. `sdk-agent-adapter.spec.ts:3754–3812` checks Stop, retirement and stream error with the real budget service and a mocked host broadcast.

**Delivery limits.** Publication needs a webview manager and a confirmed snapshot. It skips missing or provisional data. Broadcast failures are logged once per session and do not block cleanup. The focused checks did not exercise an actual renderer.

## 2. Shared SDK session ownership

**Confirmed.** Removing the second of two registered tabs deletes its SDK id index before notifying listeners (`helpers/session-lifecycle/session-registry.service.ts:568–589`). The direct lookup at lines 540–542 returned undefined while the scan at lines 528–537 still returned the first active tab. The old adapter settled the shared SDK key during both removal and Stop.

**Changes.** `sdk-agent-adapter.ts:417–420,1474–1490,2596–2603,2898–2904` checks direct ownership and all live matches before cleanup on removal, Stop and stream exit. It deletes pending compaction data only for exclusive keys. Stop captures stats leases for those same keys at lines 1452–1459 and 2600, preserving the surviving tab's owner.

**Regression evidence.** Both cases at `sdk-agent-adapter.spec.ts:3710–3751` failed before the fix because cleanup reached the shared key. Both now pass with the real registry. They verify the surviving owner lease, cleanup of the removed tab and settlement of the SDK key after its final owner leaves.

## Checks for both findings

Ran sequentially. The initial test compile identified the new methods and constructor parameter that were still missing. With their signatures in place and the old behavior intact, the filtered regression run failed seven assertions across the two findings. Final checks passed.

- Jest passed 307 tests in four suites. Node warned about module loading for the TypeScript Jest config, then Jest completed successfully.
- Changed-file diagnostics and the library TypeScript check reported zero errors.
- ESLint exited 0 with no errors and four existing warnings. The adapter spec has non-null assertions at lines 2254–2255. The adapter has an unused assignment at line 586 and exceeds the file length limit.
- No builds, verification wrappers, Nx, Git state changes or PR commands ran.

```sh
npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/sdk-agent-adapter.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget-handoff.spec.ts libs/backend/agent-sdk/src/lib/helpers/stream-transformer.live-stats.spec.ts
npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
npx eslint libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts libs/backend/agent-sdk/src/lib/sdk-agent-adapter.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget-handoff.ts libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget-handoff.spec.ts
```
