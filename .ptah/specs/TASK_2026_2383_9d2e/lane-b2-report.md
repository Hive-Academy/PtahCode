# Batch B2 report

Implemented cause and note grouping, reset formatting, lens counts, status-sync states, failure labels and model notes. The detail component and review-failure-display.spec.ts remain untouched.

## Exported interfaces

- `review-cause-presentation.ts`: `causePresentation(cause: ReviewStageStopCause | null | undefined): CausePresentation`; `groupCauses(run: ReviewRun | null | undefined): CauseSummary`; `usageResetDetail(resetAt: string | null | undefined, now: number): string`; `causeLensCount(run: ReviewRun | null | undefined): { affected: number; total: number }`; `statusSyncPresentation(sync: ReviewStatusSync | null | undefined): StatusSyncPresentation | null`.
- `CauseSummary` has `rows: CauseRow[]` in cause order and `notes: NoteRow[]` in display order. `CauseRow` contains `cause`, `resetAt`, `stages`, `lanes`, and `details: CauseDetail[]`; `CauseDetail` has `text` and nullable `title`. `NoteRow` has `label`, `icon`, `tone`, `detail`, `stages`, and `lanes`. Render rows first, then notes.
- `StatusSyncPresentation` has `state: 'written' | 'waiting' | 'retrying' | 'failed' | 'superseded'`, `label`, `tone: 'info' | 'warning' | 'error'`, and `title`.
- `review-failure-labels.ts`: `FAILURE_CODE_LABELS` and `FAILURE_STAGE_LABELS` typed records keyed by failure code and stage respectively.
- `review-stage-lane.ts`: `stageModelNote(stage: StageRecord): StageModelNote | null`; `StageModelNote` has `label`, `tone: 'info'`, and `detail`.

## Decisions

- A separate notes array makes the specified order explicit; the limit-check note aggregates distinct lanes, and each model note retains its stage. This is reversible.

## Verification

`npx jest --config libs/frontend/review-runs-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/review-runs-ui/src/lib/components/detail/review-cause-presentation.spec.ts libs/frontend/review-runs-ui/src/lib/components/review-stage-lane.spec.ts` — exit 0

```

Test Suites: 2 passed, 2 total
Tests:       20 passed, 20 total
Snapshots:   0 total
Time:        3.897 s, estimated 4 s
Ran all test suites within paths "libs/frontend/review-runs-ui/src/lib/components/detail/review-cause-presentation.spec.ts", "libs/frontend/review-runs-ui/src/lib/components/review-stage-lane.spec.ts".
```

`npx tsc --noEmit --project libs/frontend/review-runs-ui/tsconfig.lib.json` — exit 0

```
(no output)
```

`npx tsc --noEmit --project libs/frontend/review-runs-ui/tsconfig.spec.json` — exit 2

```
libs/shared/src/lib/types/capability-id-codec.ts(289,22): error TS2737: BigInt literals are not available when targeting lower than ES2020.
libs/shared/src/lib/types/capability-id-codec.ts(290,21): error TS2737: BigInt literals are not available when targeting lower than ES2020.
libs/shared/src/lib/types/messages/attention-identity.ts(20,14): error TS2737: BigInt literals are not available when targeting lower than ES2020.
libs/shared/src/lib/types/messages/attention-identity.ts(22,55): error TS2737: BigInt literals are not available when targeting lower than ES2020.
libs/shared/src/lib/types/messages/attention-identity.ts(24,26): error TS2737: BigInt literals are not available when targeting lower than ES2020.
libs/shared/src/lib/types/messages/attention-identity.ts(24,32): error TS2737: BigInt literals are not available when targeting lower than ES2020.
libs/shared/src/lib/types/messages/attention-identity.ts(24,39): error TS2737: BigInt literals are not available when targeting lower than ES2020.
```

`npx eslint libs/frontend/review-runs-ui/src/lib/components/detail/review-cause-presentation.ts libs/frontend/review-runs-ui/src/lib/components/detail/review-cause-presentation.spec.ts libs/frontend/review-runs-ui/src/lib/components/detail/review-failure-labels.ts libs/frontend/review-runs-ui/src/lib/components/review-stage-lane.ts libs/frontend/review-runs-ui/src/lib/components/review-stage-lane.spec.ts` — exit 0

```
(no output)
```

Ptah diagnostics reported no errors in changed files and five TS2737 errors in shared sibling files. The spec typecheck fails on shared BigInt literals under its configured target; these files are outside this lane.

## Not done

Spec typecheck does not pass because of those shared errors.
