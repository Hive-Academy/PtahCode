# G9f · TASK_2026_2443_4054 · GitHub #1732

## Changes

- `libs/frontend/core/src/lib/services/plan-limits.store.ts` deduplicates both pulled and pushed snapshots by connection and opaque owner key. It keeps current readings ahead of stale readings, compares spend asOf or read/fetch time, and preserves first position on ties. Same-home Codex spend resolves to codex-api. Antigravity links use antigravity-cli. Account selection skips unread Claude placeholders. A bare ambiguous key returns null and callers can supply the connection id. Carry-forward of reset windows and retry budgets stay separate by account. Load warnings use fixed error categories.
- `libs/frontend/core/src/lib/services/providers-settings-state.service.ts` exposes planAccounts() with providerId, owner and selected for the effective Settings connection. Settings refresh loads the shared snapshot without replacing the remembered chat provider.
- `libs/frontend/core/src/lib/services/plan-limits.store.spec.ts` covers Settings selection, tie order, stale and inactive owners, same-home Codex, isolation of expired windows across plans, missing sign-in rows and sentinel exclusion from failures, logs and output.

## Focused checks

- Before editing, `npx tsc --noEmit --project libs/frontend/core/tsconfig.spec.json` exited 2 with 117 errors.
- `npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/plan-limits.store.spec.ts` exited 0 with 52 tests passed before the final carry-forward case. `npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts` exited 0 with 154 passed.
- Final `npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/plan-limits.store.spec.ts libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts` exited 0. Both suites passed, 207 tests passed, 0 snapshots. Node warned about loading the TypeScript Jest config as an ES module.
- `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json` exited 0 without diagnostics.
- Final `npx tsc --noEmit --project libs/frontend/core/tsconfig.spec.json` exited 2 with 117 errors. Full output matched the baseline after normalizing only the two shifted plan-limits.store.spec.ts locations, TS2554 from 328 to 433 and TS2542 from 439 to 544. No new diagnostics.
- `npx eslint libs/frontend/core/src/lib/services/plan-limits.store.ts libs/frontend/core/src/lib/services/plan-limits.store.spec.ts libs/frontend/core/src/lib/services/providers-settings-state.service.ts` exited 0 with 0 errors and 1 max-lines warning at providers-settings-state.service.ts:798 (1215 counted lines, limit 700). The service already exceeded the limit before this batch.

## Coordinator follow-up

The core state is ready. No Settings template consumed planAccounts at inspection time. Wiring or reviewing that UI belongs outside this write set. Use each row’s providerId for Settings navigation, including codex-api for a shared home. The dashboard continues using G9e grouping. No Electron visual check ran in this logic-only batch. No credential access, protocol or persistence changes, commits, pushes, Nx or verify wrappers.
