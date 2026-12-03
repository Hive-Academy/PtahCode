# Batch D3

## Changes

Added the pure seed matcher, gather catalog input, pinned scoring baselines, opt-in JSONL recording, D metrics and the plain Node PR table renderer. Gather reuses one model listing and passes empty IDs for unlisted installed lanes.

## Tests

At the fixed fixture date (2026-11-29), fresh profiles matched two families (codex and antigravity). Kimi Code has a documented gap. Every compiled value passed the provenance checks. The matcher tests cover model, family, effort, stale values and an empty catalog. The harness tests cover opt-in recording and ordered table output with passing, failing and missing rows.

## Verification

Focused Jest tail after correcting a gather deadline regression:

```text
Test Suites: 3 passed, 3 total
Tests:       27 passed, 27 total
Snapshots:   0 total
Time:        18.496 s, estimated 54 s
```

Both requested TypeScript checks exited 0 with no compiler output. ESLint exited 0 on the five changed TypeScript files. Tail:

```text
pipeline/gather.ts
  767:1  warning  File has too many lines (919). Maximum allowed is 700  max-lines
1 problem (0 errors, 1 warning)
```

Encoding checker output:

```text
libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/scoring/scoring.test-support.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/scoring/lane-routing.metrics.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/pipeline/gather.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
scripts/routing-scoring-table.mjs head non-ascii lines 0 missing now 0 new non-ascii lines 0
.ptah/specs/TASK_2026_2354_d7a8/batch-D3-report.md head non-ascii lines 0 missing now 0 new non-ascii lines 0
```

## Store change needed

D2a should import `matchSeedToCatalog` and `type SeedCatalogLane` from `./seed-catalog-match` in capability-matrix.store.ts. At the catalogLanes declaration in MatrixLoadInput, use `readonly catalogLanes?: readonly SeedCatalogLane[];` so typed callers can specify per-model efforts. Immediately after line 245 in load, insert:

```ts
const unmatchedReasons = input.catalogLanes === undefined ? [] :
  matchSeedToCatalog(seed.matrix, input.catalogLanes, nowMs).unmatchedProfiles.map(
    ({ family, model, effort }) =>
      `seed-unmatched: ${family}/${model}${effort === undefined ? '' : '/' + effort}`,
  );
```

At line 256 use `reasons: [...userLoad.reasons, ...seed.reasons, ...unmatchedReasons, ...reasons],`. This reports the exact unmatched profile to snapshot consumers.

## Exports needed

No public index exports needed. The store can use the matcher and its catalog lane type via a sibling import.

## Decisions

Catalog model IDs alone cannot verify a profile effort. The optional effortsByModel map preserves the existing ID list and allows exact model-specific verification. A profile with an explicit effort requires a listed match. This additive representation is reversible. Gather waits for the shared listing within its bounded matrix read so the late-rejection handler remains active.

## Not done

Store integration remains with D2a. Other scoring rows and the full PR score table depend on the other batches. Ptah tools and skill discovery were unavailable in this lane. Native search, patch and the requested verification commands were used.
