# PR3 B1 — TASK_2026_2533_90cd

Branch `feat/router-pr3-base-knowledge`. Scope covers S source contracts, P settings and R identity. No scoring, renderer, snapshot, RPC implementation, v1 serialization or provider invocation changes.

## Changed files

- `libs/backend/lane-routing/src/lib/matrix/matrix.types.ts`
- `libs/backend/lane-routing/src/lib/matrix/model-registry.spec.ts`
- `libs/backend/lane-routing/src/lib/matrix/model-registry.ts`
- `libs/backend/lane-routing/src/lib/matrix/strength-profile.spec.ts`
- `libs/backend/lane-routing/src/lib/matrix/strength-profile.ts`
- `libs/backend/platform-core/src/file-settings-keys.spec.ts`
- `libs/backend/platform-core/src/file-settings-keys.ts`
- `libs/backend/platform-core/src/file-settings-manager.spec.ts`
- `libs/backend/platform-core/src/file-settings-manager.ts`
- `libs/shared/src/index.ts`
- `libs/shared/src/lib/types/benchmark-source.schema.spec.ts`
- `libs/shared/src/lib/types/benchmark-source.schema.ts`
- `libs/shared/src/lib/types/benchmark-source.types.ts`
- `libs/shared/src/lib/types/rpc/rpc-capability-matrix.types.ts`
- `libs/shared/src/schemas.ts`
- `.ptah/specs/TASK_2026_2533_90cd/batch-b1-report.md`

## Decisions and handoff

- S exports the readonly wire types and packaged default through shared. The schemas barrel supplies `SourceRegistrySchema`, `SourceDocumentSchema`, `SourceEntrySchema`, `ObservationSchema`, byte/row limits and `parseSourceDocument(text)`. File preview should check file.size before reading and use this helper for raw UTF-8 size checks and safe one-based errors. Settings validation measures compact JSON. Callers should keep Zod issues private and surface safe field paths only.
- Local source IDs follow the existing matrix SourceId alphabet and 64-character cap. The packaged ID and prototype-sensitive names are reserved. Other names and identifiers use 128 characters, license IDs 64, HTTPS references 500 and ISO dates or timestamps 40. Dates use the current UTC clock. Duplicate tags are refused.
- The plan gives no precise dashboard field names. The matrix result adds optional `benchmarkSources` and `unmatchedBySource` for read-back and unmatched counts. Existing settings RPC remains the write path.
- P stores the full registry, invalidates routing and reloads imported rows, enabled flags and weights. Export omission was verified by inspection. `libs/backend/agent-sdk/src/lib/settings-export.service.ts` lines 135–155 enumerate only KNOWN_CONFIG_KEYS, and `types/settings-export.types.ts` excludes this key. No agent-sdk edits or runtime export test. As planned, B2/B3 must validate backend reads and writes, preserve the last valid generation on malformed edits and keep raw data out of diagnostics.
- R uses versioned native base names as canonical IDs. Exact aliases are scoped to a family. Seed aliases, R2 and the Antigravity fixture support the Astra and Neon links and fixed efforts. No fuzzy or unversioned tier matching. Explicit predecessor chains take priority over same-series peers. Unknown identities stay neutral. The prescribed match union lacks a none variant, so zero confidence and no contributions indicate no evidence, with exact as the lookup tier.
- B2 can construct `new StrengthProfileIndex(validatedRegistry, packagedPriors)` once per generation, inspect `unmatchedBySource`, then call `resolve({ family, nativeId, taskKind, effort, supportedEfforts }, nowMs)`. A fixed alias selects its native effort. Generic summaries aggregate efforts with reduced confidence. Missing supportedEfforts allows all five buckets. Imported ranks are already performance ordered with fractional occupied means for ties. `rankScore` also handles descending raw metric ranks for lower-is-better boards. Raw metric sorting and tie assignment belong to the snapshot compiler.
- First enabled mirror wins. Retrieval time and tag order may differ. Conflict checks span rows, local sources and enabled packaged evidence. Scores average rows per board, then boards per source, then weight contributing sources. Series resolution takes the median across model estimates. Fresh tags require both supporting evidence and aggregate adjusted score of at least 65. Resolution does not cache by wall time.

## Open questions

No blocking decisions. B2/B3 should coordinate use of the optional response fields with F. The approved snapshot coverage and offline generation checks remain in the next batch.

## Verification

All commands below exited 0, run serially from the worktree. Final focused totals were 270 passing tests in five suites. Shared and platform Jest printed a config module-loading warning before passing. ESLint skipped @nx/enforce-module-boundaries without a cached project graph. Its four existing non-null assertion warnings were in untouched lines of file-settings-manager.ts and its spec. No workspace checks or CI were run.

1. `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/types/benchmark-source.schema.spec.ts` — 25 tests passed.
2. `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` — Passed.
3. `npx jest --config libs/backend/platform-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-core/src/file-settings-manager.spec.ts libs/backend/platform-core/src/file-settings-keys.spec.ts` — 230 tests passed.
4. `npx tsc --noEmit --project libs/backend/platform-core/tsconfig.lib.json` — Passed.
5. `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json` — Passed.
6. `npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/matrix/model-registry.spec.ts libs/backend/lane-routing/src/lib/matrix/strength-profile.spec.ts` — 14 tests passed.
7. `npx eslint libs/shared/src/index.ts libs/shared/src/schemas.ts libs/shared/src/lib/types/rpc/rpc-capability-matrix.types.ts libs/backend/platform-core/src/file-settings-keys.ts libs/backend/platform-core/src/file-settings-manager.ts libs/backend/platform-core/src/file-settings-manager.spec.ts libs/backend/platform-core/src/file-settings-keys.spec.ts libs/backend/lane-routing/src/lib/matrix/matrix.types.ts libs/shared/src/lib/types/benchmark-source.types.ts libs/shared/src/lib/types/benchmark-source.schema.ts libs/shared/src/lib/types/benchmark-source.schema.spec.ts libs/backend/lane-routing/src/lib/matrix/model-registry.ts libs/backend/lane-routing/src/lib/matrix/model-registry.spec.ts libs/backend/lane-routing/src/lib/matrix/strength-profile.ts libs/backend/lane-routing/src/lib/matrix/strength-profile.spec.ts` — 0 errors, 4 warnings, boundary rule skipped.
8. `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/types/benchmark-source.schema.spec.ts` — 26 tests passed after preview hardening.
9. `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` — Passed after preview hardening.
10. `npx eslint libs/shared/src/lib/types/benchmark-source.schema.ts libs/shared/src/lib/types/benchmark-source.schema.spec.ts` — 0 errors, boundary rule skipped.

Focused `ptah_get_diagnostics` for the 15 TS files reported zero errors or warnings before the final shared schema refinements. Shared Jest, tsc and ESLint were rerun afterward as shown above. The Ptah dependents graph remained in building status on retries. Used targeted import and usage inspection for impact review. The typescript-advanced-types skill was available. No UI skills were needed.

