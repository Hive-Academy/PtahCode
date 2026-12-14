# B11k account-aware Codex valuation and fallback sessions

D-25 and D-26 supply the B11k scope. The implementation plan has no separate B11k row.

## Changes

Under `libs/backend/usage-analytics/src/lib/`

- `sources/codex.source.ts:37–89,121–162` reads resolved homes from the provider, deduplicates repeated paths and attaches the current account after reading cached facts. A missing provider retains the single-home default. Legacy strings resolve to ambient. An empty provider result stays empty. Model evidence uses account and native ID, with the home path also included in the bounded internal cache. The scan shares the existing file limit across homes.
- `usage-summary.service.ts:72–75,211–237,419` injects the existing optional reconciliation source, groups lookup requests per account and groups fallback sessions by the JSON tuple of source, account and native ID. The report keeps the original session ID.
- `usage-summary-status.ts:201–202` matches model evidence to the account and native ID before pricing.
- `sources/codex.source.spec.ts:71–85` checks repeated roots, owner and non-owner references, updated references on cached facts and an empty list.
- `usage-summary.service.spec.ts:1206–1260` uses temporary rollouts and SQLite. Two accounts share a thread ID and retain distinct fallback sessions, dominant models and prices. A non-owner live row suppresses only its own fallback. A second summary adds a legacy owner row without an account and checks both ledger prices against the warm cache.

Under `libs/backend/persistence-sqlite/src/lib/session-store/`

- `workspace-usage-queries.ts:21,92` projects the account using the existing event lookup and legacy ambient default. The summary integration test exercises the real projection. No standalone workspace-usage-queries spec existed.

## Focused verification

Ran each command in sequence through `node scripts/verify.mjs --exec --task b11k-<name> -- <command>` for the repository memory lock.

```sh
npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts libs/backend/usage-analytics/src/lib/sources/cold-start-budget.spec.ts
npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/usage-analytics-sql.spec.ts
npx eslint libs/backend/usage-analytics/src/lib/sources/codex.source.ts libs/backend/usage-analytics/src/lib/usage-summary.service.ts libs/backend/usage-analytics/src/lib/usage-summary-status.ts libs/backend/persistence-sqlite/src/lib/session-store/workspace-usage-queries.ts libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts
npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.spec.json
npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.spec.json
npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.spec.json
npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
```

- Jest passed 105 analytics tests and 9 persistence tests. The SQLite setup emitted a ts-jest warning about allowJs for jest.setup-home.cjs.
- The initial analytics library typecheck caught a stale single-home lookup call. Updated it to use the grouped lookup.
- All seven final TypeScript checks passed. ESLint passed for the six changed TypeScript files. Scoped Ptah diagnostics reported zero errors.

## Open items

No outstanding B11k changes. Host root selection remains with B11b and B12. This batch consumes the existing provider and assumes it returns the resolved account for each distinct home. No matching backend TypeScript or SQLite CLI skill was available. No commits or broad checks were run.
