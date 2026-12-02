# Batch B1 report

## Files changed

- `libs/frontend/review-runs-ui/src/lib/components/detail/review-run-metrics.ts` and `review-run-metrics.spec.ts`: deterministic duration and lens metrics, legends and duration rows, with focused coverage.
- `libs/frontend/review-runs-ui/src/lib/components/review-pane-tier.ts`: viewport signals and lifecycle cleanup.
- `libs/frontend/review-runs-ui/src/lib/components/review-runs-page.component.ts` and `review-runs-page.component.spec.ts`: responsive pane inputs, 1920px cap, page padding, and repository filter transfer.
- This report.

## Exported signatures

`review-run-metrics.ts`:

- `attemptDuration(run: ReviewRun, now: number): AttemptDuration`
- `lensStages(run: ReviewRun): StageRecord[]`
- `lensCount(run: ReviewRun): { completed: number; total: number } | null`
- `lensOutcomeCounts(run: ReviewRun): LensOutcomeCounts`
- `lensDonutSegments(run: ReviewRun): LensDonutSegment[]`
- `lensDurationRows(run: ReviewRun): LensDurationRow[]`
- Exported types: `AttemptDuration`, `LensOutcome`, `LensOutcomeCounts`, `LensDonutSegment`, `LensDurationRow`.

`review-pane-tier.ts`: `reviewPaneTier(): { hasLeading: () => boolean; listWidth: () => number }` (Angular injection context required).

## Verification

- `npx jest --config libs/frontend/review-runs-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/review-runs-ui/src/lib/components/detail/review-run-metrics.spec.ts libs/frontend/review-runs-ui/src/lib/components/review-runs-page.component.spec.ts` — passed; `.ptah/tmp/b1-jest.log` tail: `Test Suites: 2 passed, 2 total`, `Tests: 12 passed, 12 total`.
- `npx tsc --noEmit --project libs/frontend/review-runs-ui/tsconfig.lib.json` — passed, exit 0; `.ptah/tmp/b1-tsc.log` tail empty.
- `npx eslint libs/frontend/review-runs-ui/src/lib/components/detail/review-run-metrics.ts libs/frontend/review-runs-ui/src/lib/components/detail/review-run-metrics.spec.ts libs/frontend/review-runs-ui/src/lib/components/review-pane-tier.ts libs/frontend/review-runs-ui/src/lib/components/review-runs-page.component.ts libs/frontend/review-runs-ui/src/lib/components/review-runs-page.component.spec.ts` — passed, exit 0; `.ptah/tmp/b1-eslint.log` tail: `13 problems (0 errors, 13 warnings)`. The module-boundaries rule was skipped because a cached project graph was unavailable.
- Scoped Ptah diagnostics: no diagnostics in requested files; five sibling BigInt target errors in `libs/shared` (the requested project tsc passed).

## Decisions

- The 768–1023px padding is 16px and becomes 24px at 1024px, following the design geometry table. Reversible.
- Duration takes an explicit current time to keep the function deterministic. Unknown timestamps and unfinished terminal runs return null; earlier `lens-attempt` stages are excluded. Reversible.
- Skipped, superseded and interrupted lenses are grouped with partial outcomes; queued and running are grouped as in progress. Reversible.

## Not done / limitations

Electron cannot be rendered here; visual inspection of the design reference and running Electron UI remains outstanding. No host skill catalogue exposed `angular-developer`. The other lane's backend files were not edited.
