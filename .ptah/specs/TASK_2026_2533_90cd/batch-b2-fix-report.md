# PR3 B2 fix — TASK_2026_2533_90cd

The focused golden run reproduced three failures in ranking-implement, ranking-configured and ranking-learned. All six cases now pass against the original golden spec and fixture.

## Files changed in this round

- `scripts/refresh-capability-seed.mjs` preserves legacy manifest order. It regenerated `matrix/seed/capability-seed.asset.ts`, superseding the asset hash in the first B2 report.
- Under `libs/backend/lane-routing/src/lib/matrix/`, `seed-layer.ts` emits measured profiles in packaged model order. `seed-catalog-match.ts` deduplicates family/native ID diagnostics after effort matching. `capability-matrix.store.ts` retains the existing explicit v1 override effort detail.
- `matrix/seed-catalog-match.spec.ts` checks native IDs, first-occurrence ordering and deduplication across efforts.

## Offline results

- `node scripts/refresh-capability-seed.mjs` passed. The asset spec verified two byte-identical rebuilds against the regenerated file.
- Focused Jest passed 399 tests in 13 suites. The golden suite and ten B2 suites cover all six direct spec importers found by Ptah grep. Two additional route-decide suites use the store through the shared ranking fixture.
- TypeScript and ESLint exited 0. ESLint and scoped Ptah diagnostics returned zero errors and warnings across the final changes.

```bash
export npm_config_offline=true
lib=libs/backend/lane-routing/src/lib
npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  "$lib"/pipeline/{route-off-golden,gather}.spec.ts "$lib"/di/register.spec.ts \
  "$lib"/matrix/{seed/capability-seed.asset,capability-matrix.store,local-derivation,seed-catalog-match,seed-document,model-registry,strength-profile}.spec.ts \
  "$lib"/scoring/lane-routing.metrics.spec.ts "$lib"/route-decide.{gate,rank-for-spawn}.spec.ts
npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json
npx eslint "$lib"/di/register.ts "$lib"/matrix/{capability-matrix.store,seed-catalog-match,seed/capability-seed.asset}{,.spec}.ts \
  "$lib"/matrix/{local-derivation,model-registry,seed-layer}.ts "$lib"/{pipeline/gather,scoring/lane-routing.metrics}.spec.ts scripts/refresh-capability-seed.mjs
```
