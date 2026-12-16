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
