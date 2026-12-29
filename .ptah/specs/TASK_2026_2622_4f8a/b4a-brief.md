# B4a: send a message into a running Antigravity turn

Sources, in order of authority: this brief, `b4-review.md` section "B4a" (binding amendments, all accepted),
`decisions.md`, `probe-results.md`, then Part 1 of `b4-plan.md`. Follow `lane-rules.md`. Read them in full.

B1, B2, B3, B5 and B4b are in this branch. The line numbers in the plan are older than the code. Find the
symbols by name. The plan assumed that B4a lands before B4b, but B4b is already present.

## Decided points

1. Reload from the agy history: the agy rows replace the local rows, as for ordinary messages. Do not store a
   separate record and do not match by text. Two steers with no agent output between them can show as one
   bubble, and images do not show. While the local journal is complete, the local rows keep the text, the
   attachment names and the position. Do not change `provider-session-pool.ts`.
2. The steer capability needs agy 1.6.4 or newer, not 1.5.0. It is false when the version is unknown.
3. A committed steer is foreground activity for B4b. It clears a stale stall notice and the closed-reply
   state, and it starts the silence timer again. Shell tiles of commands that still run stay.
4. `session.busy` stays true and `canSendFollowUp` stays false until the outer turn ends.
5. Other providers and all CLI lanes keep their behavior. New wire fields are optional.

## Write set

The 15 files of section 1.4 of the plan, the files that amendment 7 adds, and their adjacent specs. If you
need another file, make the smallest possible change and name it in the report.

## Work order

Write the failing tests first. Do the runtime and the queue before the projector, history and renderer.
Cover each stage of the race table (section 1.2) as corrected by the amendments.

## Report

Write `b4a-report.md` in this folder: changed files, one line for each binding amendment with the test that
proves it, commands with exit codes, and open problems. Do not claim a check that did not run.
