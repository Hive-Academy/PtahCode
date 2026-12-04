# B2 part 1 · I1, I2 and I5

## Files changed

- Shared plan limits include `model-pools.ts`, `model-pools.spec.ts`, `index.ts`, `lane-state.ts`, `lane-state.spec.ts`, `window-state.ts`, and `window-state.spec.ts` in `libs/shared/src/lib/utils/plan-limits/`.
- The shared contract and public exports live in `libs/shared/src/lib/types/plan-limit.types.ts` and `libs/shared/src/lib/utils/index.ts`.
- Auth-provider changes are in `plan-usage.service.ts`, `plan-usage.service.spec.ts`, `plan-limit-ledger.service.ts`, `plan-limit-ledger.service.spec.ts`, and `plan-limit-ledger.persistence.ts` in `libs/backend/auth-providers/src/lib/quota/`.

## I1 and I2 acceptance evidence

- `model-pools.spec.ts` covers Claude, GPT, Gemini, unknown IDs, known vendor namespaces, normalization, and rejected prefixes. “maps exact group names for the reporting provider” checks exact provider-scoped lookup.
- `lane-state.spec.ts` verifies each model's pool and the most restrictive fallback for unknown and missing models. “intersects matching pool marks, unscoped windows, owner marks and cooldown” checks that unrecognized groups and owner-wide evidence apply across pools while marks for a sibling do not. “uses only the expected owner snapshot” checks the owner boundary. Existing legacy scope tests cover `weekly_model:opus`.
- `plan-limit-ledger.service.spec.ts` includes “keeps same-duration pool windows distinct in memory and after restart” and “resolves raw legacy groups before indexing persisted windows”. The ledger combines the stable model scope and existing window key. The persistence codec retains the raw group on known-reset exhaustion records. Older records without a group keep their existing key and legacy scope.
- `plan-usage.service.spec.ts` checks mapped scopes and raw labels in “returns the replacement snapshot to superseded callers and fences the previous login” and verifies normalization of stale reads in “normalizes Antigravity groups before recording stale windows”. The existing parser tests “sets the display group on every window and keeps key and label unchanged” and “sets the display group from the first column of the text rows” cover the adapter's raw group output.

## I5 acceptance evidence

- `window-state.spec.ts` checks 89.9%, 90%, 99.9%, 100%, and 105% at a fixed time. “keeps stale, aged, reset, unknown, estimated and unmapped readings out of the pool thresholds” covers precedence. “preserves authoritative exhaustion and the configured authoritative near-limit threshold” checks the existing provider API path.
- `lane-state.spec.ts` verifies that the shared window classification yields `at-limit` for the exhausted unofficial pool. The existing H1 acceptance sentence in `task-description.md` already references I5. Source inspection confirmed `routing-constants.ts:42` assigns `near-limit` a −10 adjustment and `ranking/hard-constraints.ts:154` excludes `at-limit` before scoring. The direct scorer integration assertion belongs to the routing lane under the requested ownership boundary.

## I7 API

Import `modelPoolKeyForModel` from `@ptah-extension/shared` and call `modelPoolKeyForModel(owner.providerId, failedModelId)`. It returns a stable pool key for `OwnerLimitEvidence.modelScope`, or `undefined` when the provider or model is unmapped. Use the same helper for success handling so both paths use the same scope.

## Implementation details and deviations

- Pool classification also normalizes raw groups received directly in an owner snapshot. The ledger normalizes at its own write boundary so direct writers and plan usage share the same identity.
- The legacy ledger codec omitted raw groups when persisting exhaustion. Such group-less records retain their current identity because they do not carry sufficient evidence for exact-group mapping. Legacy snapshots with raw groups are mapped before indexing.
- No matching CLI skill was found in the workspace skill search.

## Focused checks

PowerShell rejected the initial `npx` invocation because execution policy blocks `npx.ps1`. The checks use the Windows command shim with `--no-install`.

The first auth-provider Jest and library typecheck attempts surfaced a missing public barrel export. Both passed after the export was added. The passing Jest runs emitted Node's Jest-config module-format warning.

1. `npx.cmd --no-install jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/utils/plan-limits/model-pools.spec.ts libs/shared/src/lib/utils/plan-limits/lane-state.spec.ts libs/shared/src/lib/utils/plan-limits/window-state.spec.ts`
   Passed, 3 suites and 99 tests.

2. `npx.cmd --no-install jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/quota/plan-limit-ledger.service.spec.ts libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts libs/backend/auth-providers/src/lib/quota/readers/antigravity-usage.parser.spec.ts`
   Passed, 3 suites and 156 tests.

3. `npx.cmd --no-install tsc --noEmit --project libs/shared/tsconfig.lib.json`
   Passed.

4. `npx.cmd --no-install tsc --noEmit --project libs/shared/tsconfig.spec.json`
   Passed.

5. `npx.cmd --no-install tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json`
   Passed.

6. `npx.cmd --no-install tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json`
   Passed.

7. `npx.cmd --no-install eslint libs/shared/src/lib/utils/plan-limits/index.ts libs/shared/src/lib/utils/plan-limits/model-pools.ts libs/shared/src/lib/utils/plan-limits/model-pools.spec.ts libs/shared/src/lib/utils/plan-limits/lane-state.ts libs/shared/src/lib/utils/plan-limits/lane-state.spec.ts libs/shared/src/lib/utils/plan-limits/window-state.ts libs/shared/src/lib/utils/plan-limits/window-state.spec.ts libs/shared/src/lib/types/plan-limit.types.ts libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts libs/backend/auth-providers/src/lib/quota/plan-limit-ledger.service.ts libs/backend/auth-providers/src/lib/quota/plan-limit-ledger.service.spec.ts libs/backend/auth-providers/src/lib/quota/plan-limit-ledger.persistence.ts libs/shared/src/lib/utils/index.ts`
   Passed with zero errors and two existing warnings (`no-non-null-assertion` in the ledger spec and `no-unused-vars` in plan usage). ESLint skipped `@nx/enforce-module-boundaries` because it had no cached project graph.
