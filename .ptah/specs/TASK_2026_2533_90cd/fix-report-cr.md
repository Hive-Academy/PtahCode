# PR #1936 CodeRabbit fix round

Reviewed against `b45b106860`. All six findings were valid. The code changes are TypeScript only. No templates, CSS, off-mode golden spec or fixture changed. No commits, pushes or remote replies were made.

## 1. Identical registry writes · valid · PRRT_kwDOPngTds7GX_Cg

The settings manager increments its generation on every routing write. The seed layer rebuilt its index after each valid read, so the view's second identity check could reject unchanged settings. The seed layer now compares validated registry data and reuses the active snapshot when equal.

The store regression rewrites an equivalent registry during the view read and checks that the new user review score of 90 reaches disk. The existing changed-registry test still passes.

**Suggested reply**

> Equivalent validated registries now reuse the same index. A regression rewrites the registry during the view read and confirms the pending user score is published.

## 2. Family override · valid · PRRT_kwDOPngTds7GX_Cm

A generated implement profile made the entire model look present for review. Lookup now checks the requested task when only generated benchmark cells exist, retaining explicit model rows and local precedence.

The store regression checks inherited implement evidence for `gpt-6.3-astra`, family review 90 for both model and max effort, and explicit model review 72.

**Suggested reply**

> An unrelated generated benchmark no longer blocks the family review score. The regression covers both model and effort lookups and confirms an explicit model override still wins.

## 3. Late finalizer · valid · PRRT_kwDOPngTds7GX_Cw

The queue ordered writes by finalization time. Routes now receive a sequence before reading inputs. The queue skips older snapshots after a newer view is published or confirmed identical. Failed writes do not advance the published sequence. The registry guard remains in place.

The store regression finalizes an older score of 60 after a newer route confirms 90 without rewriting the file. The old caller still receives 60 while the file retains 90.

**Suggested reply**

> View publication now tracks route read order, including when the latest view already matches disk. The late-finalizer test confirms an older snapshot cannot overwrite the newer view.

## 4. Off-mode prior · valid · PRRT_kwDOPngTds7GX_Cy

The shipped max-effort score of 35 became 43 after cross-effort shrinkage. The legacy ranking loop could keep that higher summary. Off-mode scoring and local smoothing now use a separate projection that preserves the raw single packaged measurement for the exact model and measured effort and excludes inherited packaged priors. Combined and local imports retain their configured projection. Performance routing keeps the strength projection.

The store regression compares `codex/gpt-5.6-luna` at a fixed fresh date with no history. The summary is 35 off and 43 on, with max effort 35 in both cases. There was no golden conflict. The golden spec and fixture passed unchanged.

**Suggested reply**

> Off-mode ranking now uses the shipped prior for the exact model and measured effort. The new weak-prior regression and the unchanged off-mode golden both pass.

## 5. Concurrent registry edits · valid · PRRT_kwDOPngTds7GX_C0

Save and Undo previously replaced the entire registry from a window's cached signal. Both now read current settings, check the affected source, apply only that source's change and revalidate the result. A changed target is reloaded and rejected. The RPC schema carries an optional `benchmarkBase`. The handler compares it with normalized current settings immediately before the provider write. On refusal the component reads back the saved registry and withholds Undo.

The component tests preserve another window's addition through Save and its later weight edit through Undo, reject an edited target and reload after a read-to-set conflict. The handler test rejects a stale base without calling the provider and accepts a matching base. Electron and CLI call FileSettingsManager.set synchronously up to the in-memory update before awaiting persistence. This check protects writes through the shared provider cache. It does not add a filesystem lock across independent host processes. Older callers omitting the optional field retain their existing behavior.

**Suggested reply**

> Save and Undo now apply a single-source edit to the latest registry. The settings handler rejects stale bases, and the editor reloads on conflict. Tests cover concurrent additions, edits before Undo, and changes between read and set.

## 6. RPC timeout · valid · PRRT_kwDOPngTds7GX_DE

ClaudeRpcService resolves a failed result with `RPC timeout: settings:set`. Previously only thrown failures entered the uncertain path. The component now uses read-back to confirm that resolved timeout as well, while explicit refusals stay refused.

The component tests verify refresh and Undo after a matching timeout read-back, and no Undo when an explicit refusal has matching stored data. Existing thrown-timeout and failed read-back coverage also passes.

**Suggested reply**

> The editor now treats a resolved settings RPC timeout as uncertain. Matching read-back confirms the save and enables Undo, while an explicit refusal still prevents Undo.

## Files changed

- `libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.ts`
- `libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.spec.ts`
- `libs/backend/lane-routing/src/lib/matrix/seed-layer.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.spec.ts`
- `libs/shared/src/lib/types/rpc.types.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.schema.ts`
- `.ptah/specs/TASK_2026_2533_90cd/fix-report-cr.md` (lane handoff)

## Focused verification

All final commands exited 0, run sequentially. The three Jest runs total 458 tests in 15 suites. An initial test compilation caught two index-signature accesses in new assertions, corrected before rerunning. Ptah diagnostics exceeded its 1 GB limit and checked no files. The four direct TypeScript checks below completed successfully. ESLint warnings are on unchanged imports and the existing file length. The degradation audit passed with all existing markers retained.

**12 suites, 374 tests passed, including the unchanged off-mode golden**

```bash
npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/{pipeline/{route-off-golden,gather},matrix/{capability-matrix.store,seed-catalog-match,seed-document,seed-source,seed/capability-seed.asset,strength-profile,local-derivation,choice-evidence,model-registry},route-decide.gate}.spec.ts
```

**2 suites, 25 tests passed**

```bash
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/ptah-ai/{benchmark-sources,decision-matrix-page}.component.spec.ts
```

**1 suite, 59 tests passed. Node warned about ES module loading of the Jest config before Jest ran successfully**

```bash
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.spec.ts
```

**Passed**

```bash
npx tsc --noEmit --project libs/shared/tsconfig.lib.json
```

**Passed**

```bash
npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json
```

**Passed**

```bash
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
```

**Passed**

```bash
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
```

**0 errors, 3 existing warnings in rpc.types.ts for two unused SkillSynthesis imports and file length**

```bash
npx eslint libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.ts libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.spec.ts libs/backend/lane-routing/src/lib/matrix/seed-layer.ts libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.ts libs/frontend/chat/src/lib/settings/ptah-ai/benchmark-sources.component.spec.ts libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.spec.ts libs/shared/src/lib/types/rpc.types.ts libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.schema.ts
```

**5,283 files scanned, 0 unsuppressed sites**

```bash
npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts
```

Both Angular frontend patterns and UI/UX designer CLI skills were available. No Electron visual run, build, e2e, Nx, verify wrapper or CI run was performed in this lane.
