# PR3 B3 integration — TASK_2026_2533_90cd

The registered store now supplies all fields required by `BenchmarkSnapshotSchema`. The RPC returns Ptah first, followed by the configured local source. The persisted v1 document contains only version and profiles. The existing handler, schema and shared wire contract required no changes.

## Files changed in this round

- `libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.ts` includes the accepted registry, counts, override flag, packaged observations and cutoff in one internal read.
- `libs/backend/lane-routing/src/lib/matrix/seed-layer.ts` projects only modelId, taskKind and asOf from shipped priors and uses the view clock minus STALENESS_AGE_MS.
- `libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.spec.ts` verifies disabled coverage, active and last-valid override behavior, deletion, a single registry read and disk isolation.
- `libs/backend/rpc-handlers/src/lib/handlers/capability-matrix-rpc.handlers.spec.ts` resolves the real reader through registerLaneRoutingServices with in-memory providers and checks Ptah-first summaries and exclusion of internal fields from the RPC result.

## Focused checks

All commands ran with `npm_config_offline=true`.

- `npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.spec.ts libs/backend/lane-routing/src/lib/pipeline/route-off-golden.spec.ts` — Passed 42 tests in two suites, including the off-mode golden cases.
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/capability-matrix-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.spec.ts` — Passed 72 tests in two suites. Node warned about ES module loading for the Jest TypeScript config.
- `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json` — Passed.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — Passed.
- `npx eslint libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.ts libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.spec.ts libs/backend/lane-routing/src/lib/matrix/seed-layer.ts libs/backend/rpc-handlers/src/lib/handlers/capability-matrix-rpc.handlers.spec.ts` — Passed with zero warnings or errors.

The supplemental `ptah_get_diagnostics` check hit its 1024 MB limit. On narrower retries the three lane-routing files passed with zero diagnostics. The RPC spec alone still exceeded that limit. Both requested library type checks completed successfully.
