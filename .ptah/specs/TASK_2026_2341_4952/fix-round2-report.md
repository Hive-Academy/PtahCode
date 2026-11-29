# Round-two fixes for TASK_2026_2341_4952

All five findings are fixed in `libs/backend/auth-providers`. The checks used simulated CLI replies and process lifecycles.

| Finding | Status and change | Regression spec |
| --- | --- | --- |
| 1. Previous login served after a failed refresh | **Fixed.** The source notifies the service when the eligible refresh invalidates the store. The service evicts the snapshot and stale timestamp, aborts older owner flights before they can settle, and removes the old CLI window evidence while preserving independent exhaustion evidence. [CLI source](../../../libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.ts#L439) · [Service](../../../libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts#L535) · [Ledger](../../../libs/backend/auth-providers/src/lib/quota/plan-limit-ledger.service.ts#L251) | [`evicts the previous login and fences an earlier read after a failed refresh`](../../../libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts#L1579) also checks the next ordinary read and the ledger. |
| 2. Joined pre-spawn cancellation records backoff | **Fixed.** Directory preparation races with the shared stop promise. The cancelled flight releases its slot and reports cancellation to joiners while keeping cleanup attached to any directory that arrives later. The source skips backoff for the cancelled result. [Runner](../../../libs/backend/auth-providers/src/lib/quota/readers/fallback-usage.runner.ts#L179) · [CLI source](../../../libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.ts#L445) | [`releases a joined read before cancelled directory preparation finishes`](../../../libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.spec.ts#L607) verifies immediate retry and late removal. |
| 3. Late stdout billing evidence lost during teardown | **Fixed.** The executor inspects bounded stdout at termination and again on process close. Billing evidence trips the breaker independently of the one-shot kill accounting. The zero-turn acceptance guard remains in the parser. [CLI source](../../../libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.ts#L259) | [`trips the breaker for billing output delivered after abort and before close`](../../../libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.spec.ts#L626) verifies the next probe is blocked. |
| 4. Timeout reclassified as cancellation | **Fixed.** The shared stop promise captures the first cause and the runner passes it to process cleanup. The executor counts a timeout kill even if the owner signal aborts while it settles. [Runner](../../../libs/backend/auth-providers/src/lib/quota/readers/fallback-usage.runner.ts#L214) · [CLI source](../../../libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.ts#L473) | [`keeps timeout kill backoff when the owner aborts during termination`](../../../libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.spec.ts#L645) checks the kill warning, timeout result, and immediate read. |
| 5. Refresh leaves another executable’s cached quota | **Fixed.** An eligible refresh removes entries for all executables under the source and store key. An invalidated flight cannot be newly joined or write its result back to the cache. [Runner](../../../libs/backend/auth-providers/src/lib/quota/readers/fallback-usage.runner.ts#L75) · [CLI source](../../../libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.ts#L439) | [`evicts the fallback executable reading even when the PATH refresh succeeds`](../../../libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.spec.ts#L525) verifies the fallback binary is probed again. |

## Decisions

- Invalidation runs when the source clears its cache. A flag returned with the finished probe would leave the prior snapshot visible during the refresh. The internal callback and owner-flight cancellation are reversible implementation choices.
- The runner uses a store-scoped sweep and fences only active flights. A generation would also fence results and would require additional retained state or eviction logic. The store and executable already appear in the runner keys, so the sweep is reversible and keeps the current cache layout.

## Verification

PowerShell blocked the initial `npx.ps1` launcher before Jest ran. The subsequent commands used `npx.cmd` and ran one at a time.

- **Failed to launch** due to the PowerShell execution policy.
  ```powershell
  npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts libs/backend/auth-providers/src/lib/quota/plan-usage.accounts.spec.ts libs/backend/auth-providers/src/lib/quota/plan-usage.rejection.spec.ts libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.spec.ts libs/backend/auth-providers/src/lib/quota/readers/fallback-usage.runner.spec.ts
  ```
- **Failed on the first run**, with 147 passing tests. An existing OpenCode test exceeded the default 5-second timeout. The new service spec also expected an empty list for a ledger owner that had already been pruned. The assertion was corrected for the retry.
  ```powershell
  npx.cmd jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts libs/backend/auth-providers/src/lib/quota/plan-usage.accounts.spec.ts libs/backend/auth-providers/src/lib/quota/plan-usage.rejection.spec.ts libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.spec.ts libs/backend/auth-providers/src/lib/quota/readers/fallback-usage.runner.spec.ts
  ```
- **Passed** with 149 tests across five suites.
  ```powershell
  npx.cmd jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts libs/backend/auth-providers/src/lib/quota/plan-usage.accounts.spec.ts libs/backend/auth-providers/src/lib/quota/plan-usage.rejection.spec.ts libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.spec.ts libs/backend/auth-providers/src/lib/quota/readers/fallback-usage.runner.spec.ts --testTimeout=120000
  ```
- **Passed**.
  ```powershell
  npx.cmd tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
  ```
- **Passed**.
  ```powershell
  npx.cmd tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json
  ```
- **Passed** with zero errors and nine warnings on existing non-null assertions and catch bindings.
  ```powershell
  npx.cmd eslint libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts libs/backend/auth-providers/src/lib/quota/plan-limit-ledger.service.ts libs/backend/auth-providers/src/lib/quota/readers/plan-usage-reader.types.ts libs/backend/auth-providers/src/lib/quota/readers/fallback-usage.runner.ts libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.ts libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts libs/backend/auth-providers/src/lib/quota/plan-usage.accounts.spec.ts libs/backend/auth-providers/src/lib/quota/plan-usage.rejection.spec.ts libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.spec.ts
  ```

## Verification limits

Live Antigravity account switches, real billing behavior, and Electron integration were outside these focused checks. The scoped Ptah diagnostic request returned without compiler results after 45 seconds. Both direct TypeScript checks passed. Ptah file search returned no task-folder matches, so repository file discovery used `rg`. No loadable skill catalog was available to this lane.