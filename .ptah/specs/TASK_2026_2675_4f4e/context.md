# Context: Redesign the Reviews page around the decision (TASK_2026_2675_4f4e)

GitHub issue: #1712. Created by the issue and task sync (goal G7) on 2026-12-29.

## Problem

Findings sit below the fold. The detail view still shows a permanent "Walkthrough preview unavailable" section and a "Why lanes stopped" box.

## Where in the code

- `libs/frontend/review-runs-ui/src/lib/components/review-run-detail.component.ts:72`
- `libs/frontend/review-runs-ui/src/lib/components/detail/review-cause-summary.component.ts:16`

## Acceptance

1. The detail view leads with the decision and the findings.
2. Runs of one PR are grouped.
3. Two-pane layout on wide windows; the phone layout keeps working.
4. Visual check in Electron, both themes.

## Priority

P3, medium value.
