# TASK_2026_2383_9d2e review fixes, round 1

The component and spec filenames below are relative to `libs/frontend/review-runs-ui/src/lib/components/detail/`. Line numbers refer to the updated files.

| Finding | Renderer changes | Regression coverage |
| --- | --- | --- |
| CL-1 | `review-stage-card.component.ts:5,64–66,74` renders the warning badge with ShieldOff when the stage skipped the limit check. | `review-stage-card.component.spec.ts:26` checks the warning badge and icon. |
| CL-2 | `review-stage-card.component.ts:4,31,61–63,82–83,96–97` adds the countdown to future usage-limit resets using the same clock and date guard as the cause summary. | `review-stage-card.component.spec.ts:35` covers future, past, and unknown reset times and checks when the countdown and “(in …)” appear. |
| CL-3 | `review-status-sync.component.ts:4,16–19,31–40` places the truncated sanitized error on its own line after the label and any retry time for retrying and failed states. The shared helper is in `review-cause-presentation.ts:22–24`. | `review-status-sync.component.spec.ts:13,24,31` verifies retrying line order, 160-character truncation, full title, error omission in superseded state, and the error line in the failed state. |
| CL-4 | `review-cause-summary.component.ts:23–31` removes the duplicate screen-reader spans from cause and note rows. | `review-cause-summary.component.spec.ts:18` verifies that both row types expose their label and detail without a duplicate span. |
| CL-5 | `review-failure-callout.component.ts:14–16,26–35` keeps the retry time visible and gates the countdown on `Date.parse(retryAt) > Date.now()`. The heading level remains numerically bound. | `review-failure-callout.component.spec.ts:12` verifies past retry text without a countdown and future retry text with a countdown. |
| CL-6 | `review-stage-card.component.ts:9,67,81,99` uses the same truncation helper as the cause rows in `review-cause-presentation.ts:22–24,63` and binds the full text to the title when cut. | `review-stage-card.component.spec.ts:17` verifies exactly 160 visible characters and the full title. |
| CL-7 | `review-cause-summary.component.ts:15–20` hides the lens badge for zero lenses or an unavailable count. `review-cause-presentation.ts:78–82` returns an unavailable count when the stage list contains 16 or more records. | `review-cause-summary.component.spec.ts:30` covers a non-lens-only cause. `review-cause-presentation.spec.ts:10` covers counts at 15, 16, and 17 stages. |

The design reference was `design-spec.md` sections 4 and 5, alongside the renderer portion of `implementation-plan.md`. Verification used the requested focused checks and component DOM assertions. The Electron renderer was not launched for screenshot review.

## Verification

```sh
npx jest --config libs/frontend/review-runs-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/frontend/review-runs-ui/src/lib/components/detail/review-cause-presentation.spec.ts \
  libs/frontend/review-runs-ui/src/lib/components/detail/review-cause-summary.component.spec.ts \
  libs/frontend/review-runs-ui/src/lib/components/detail/review-failure-callout.component.spec.ts \
  libs/frontend/review-runs-ui/src/lib/components/detail/review-stage-card.component.spec.ts \
  libs/frontend/review-runs-ui/src/lib/components/detail/review-status-sync.component.spec.ts \
  libs/frontend/review-runs-ui/src/lib/components/review-run-detail.component.spec.ts
npx tsc --noEmit --project libs/frontend/review-runs-ui/tsconfig.lib.json
npx eslint \
  libs/frontend/review-runs-ui/src/lib/components/detail/review-cause-presentation.ts \
  libs/frontend/review-runs-ui/src/lib/components/detail/review-cause-summary.component.ts \
  libs/frontend/review-runs-ui/src/lib/components/detail/review-failure-callout.component.ts \
  libs/frontend/review-runs-ui/src/lib/components/detail/review-stage-card.component.ts \
  libs/frontend/review-runs-ui/src/lib/components/detail/review-status-sync.component.ts \
  libs/frontend/review-runs-ui/src/lib/components/detail/review-cause-presentation.spec.ts \
  libs/frontend/review-runs-ui/src/lib/components/detail/review-cause-summary.component.spec.ts \
  libs/frontend/review-runs-ui/src/lib/components/detail/review-failure-callout.component.spec.ts \
  libs/frontend/review-runs-ui/src/lib/components/detail/review-stage-card.component.spec.ts \
  libs/frontend/review-runs-ui/src/lib/components/detail/review-status-sync.component.spec.ts
```

- Jest exited 0. All 6 suites and all 51 tests passed, with 0 failures and 0 snapshots. The initial run had 5 passing suites and 1 failing suite, with 50 passing tests and 1 failing test. The new status-sync spec initially selected the alert title and passed after targeting the projected error line.
- TypeScript exited 0 with 0 diagnostics.
- ESLint exited 0 across 10 files, with 0 errors and 6 existing `@typescript-eslint/explicit-member-accessibility` warnings. Two warnings each came from the cause summary, failure callout, and status sync components.
