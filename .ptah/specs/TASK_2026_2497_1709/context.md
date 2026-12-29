# Context

GitHub issue #1709 (Hive-Academy/PtahCode), delivered from the worktree
`.claude-worktrees/review-lane-window` on branch `fix/review-lane-window`.

The review pipeline runs one lane per role (triage, four lenses, verifier). The
lane runner capped each try at a fixed 8-minute window, independent of the
attempt deadline. When a lens hit that cap it was recorded partial with reason
`deadline`, its written output was discarded, and the sole failover slot could
not be used because the failover check required another full window.

Intent: let the window be configured per role (lens), keep the output a lane
already wrote when its window expires, keep failover available when time
remains, and keep partial usage on the record so the outcome can be measured.

The review pipeline already records stage rows (`review_stages`), lane
documents (`checkpoint:lane:<stage>`) and usage runs; the existing run detail
(lens outcome donut, cause summary with lanes, stage usage) is the metric
surface. No new dashboard is built.

## Original task text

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
