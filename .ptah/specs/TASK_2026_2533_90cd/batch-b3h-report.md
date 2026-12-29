# TASK_2026_2533_90cd · PR3 B3H · Settings RPC

## Integration blocker for the coordinator

The settings path is implemented. The matrix path works with a complete snapshot in focused tests. **The current B2 store will omit sourceSummaries.** Its readMergedView() forwards only benchmarkSources and unmatchedBySource alongside the profiles. loadSeed() knows the override flag but excludes it from readback. The packaged entry contains only identity and controls. Merged cells cannot identify an active override or reconstruct source rows.

The routing owner needs to add the following fields to the **internal** readMergedView() result for this same snapshot. Keep these off the RPC wire.

- `hasSeedOverride: boolean` from the existing loadSeed result, including last-valid override fallback
- `packagedRows: readonly Pick<Observation, 'modelId' | 'taskKind' | 'asOf'>[]` projected from CAPABILITY_SEED.priors, including when disabled or overridden
- `staleBeforeMs: number` equal to the view's nowMs minus STALENESS_AGE_MS

Please verify the real store-to-RPC handoff after that change. Lane-routing is outside B3H ownership. Ptah rejected the blocker report with parent-inbox-full.

## Changed files

- `libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/capability-matrix-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/capability-matrix-rpc.schema.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/capability-matrix-rpc.handlers.spec.ts`
- `libs/shared/src/lib/types/rpc/rpc-capability-matrix.types.ts`
- `.ptah/specs/TASK_2026_2533_90cd/batch-b3h-report.md`

## B4 wire contract

`agent:getCapabilityMatrix` adds `AgentGetCapabilityMatrixResult.sourceSummaries?: readonly BenchmarkSourceSummary[]`. The shared type change is additive. The existing optional benchmarkSources and unmatchedBySource properties are never populated on this RPC. Read the editable registry via `settings:get` with key `agentOrchestration.benchmarkSources`.

```ts
interface BenchmarkSourceSummary {
  readonly id: string;
  readonly kind: 'packaged' | 'local';
  readonly enabled: boolean;
  readonly weight: number;
  readonly name: string;
  readonly rowCount: number;
  readonly asOfMin: string | null;
  readonly asOfMax: string | null;
  readonly coverage: {
    readonly modelCount: number;
    readonly taskKinds: readonly OutcomeTaskKind[];
  };
  readonly stale: boolean;
  readonly unmatchedCount: number;
  readonly overrideActive: boolean;
}
```

- Show unavailable when sourceSummaries is absent. Missing, invalid or inconsistent metadata leaves profiles and rotation history usable. One merged read supplies everything, with Ptah first. The summary contains no raw rows, references, IDs of individual models, or file paths. Local names containing a slash or backslash fall back to the source ID.
- Dates are the earliest and latest ISO asOf values by instant, both null for zero rows. Any stale observation marks the source stale. Empty sources are fresh. Coverage counts distinct model IDs and lists represented task kinds in canonical order, including unmatched rows and disabled sources. unmatchedCount is the store's count of unmatched rows. overrideActive repeats the snapshot-wide v1 override state on every entry.
- `settings:set` validates the complete decoded registry with SourceRegistrySchema and saves its parsed copy. The first issue yields `{ success: false, error: string }` with one-based positions, e.g. `Invalid agentOrchestration.benchmarkSources.sources[2].document.rows (row 2).rank`. No writes on validation refusal. The same check protects `settings:get` against external edits and runs before any `settings:import` mutations. Parser excerpts and provider errors that could reveal submitted data are suppressed. Raw file preview and its UTF-8 limit remain B4's responsibility via parseSourceDocument.

## Verification

- `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/types/benchmark-source.schema.spec.ts` passed (26 tests).
- `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` passed.
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/capability-matrix-rpc.handlers.spec.ts` passed (71 tests across two suites).
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` passed.
- `npx eslint libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/capability-matrix-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/capability-matrix-rpc.schema.ts libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/capability-matrix-rpc.handlers.spec.ts libs/shared/src/lib/types/rpc/rpc-capability-matrix.types.ts` passed (six TypeScript files).

Jest emitted a Node module-loading warning for each TS config and completed successfully. No matching backend RPC CLI skill was available. No frontend or routing files were edited by B3H.
