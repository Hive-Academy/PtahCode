# Task: review: fixed 8-minute lane window drops lenses as partial

**Status:** in_review
**Type:** BUGFIX
**Branch:** fix/review-lane-window

## Problem

`libs/backend/review-core/src/lib/lanes/review-lane.runner.ts` capped every
lane try at a fixed `REVIEW_LANE_WINDOW_MS = 480_000` (8 minutes). A lane still
working at 8 minutes was aborted and the lens recorded as `partial: deadline`
(contracts-callers 48 of 162 partial in the reporter's review DB), and the work
the lane had already written was thrown away.

## Acceptance

- Window size is configurable and per-lens.
- A lens that stops on `deadline` either fails over or publishes its partial
  findings; the run says which.
- Metrics (partial rate per lens and lane) are visible so the change can be
  judged.
