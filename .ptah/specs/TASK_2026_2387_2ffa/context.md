# TASK_2026_2387_2ffa — Close out no-session tasks, backfill and show harvest results

Split out of TASK_2026_2385_27d7 on 2026-12-02 (user decision D8 there). This is the parent
plan's **PR 3**.

## Scope (requirements already written and cross-side approved)

From `../TASK_2026_2385_27d7/task-description.md` (Gate 1 APPROVED by codex, round 2):

- §1.7 Unique task-to-PR association for tasks with no session link; inherited-folder or
  ambiguous candidates → no record, no close-out, counted `no-pr-association`.
- §5.4 Declared CLI skills as scorecard input, labelled apart from observed use.
- §8.1 Manual Harvest result visible in Electron (rejection, partial, unchanged replay).
- §8.3 Backfill of already-merged tasks behind the repository-scoped close-out record.
- §8.4, §8.6 Scorecard rows by executor kind; Electron visual check.

## Design starting point

`../TASK_2026_2385_27d7/implementation-plan.md`: D4, D10 (Harvest RPC/UI part), D12, C6, C10
(Harvest result + scorecard part), C5 declared-skills part. Final codex review
(`../TASK_2026_2385_27d7/implementation-plan-review-3.md`) item 2 is open for this PR:

- The PR poll disarms when there are no branch watches
  (`libs/backend/task-end-hook/src/lib/close-out/task-pr-reconciler.service.ts:124-151`), so a
  repo with only no-session tasks is never revisited; association due times must arm the timer.
- Budgeted association (10 lookups/pass) needs a resumable continuation per task.
- Declare `prsForCommit` result type, reader and Electron port binding; use commit lookup when
  citation validation yields no candidate (squash suffix case).

Assumptions to settle first: A3 repo-bound PR adapter contract; A4 spawn-to-outcome seam for
declared skills.

## Depends on

TASK_2026_2385_27d7 (PR 1). The task-detail close-out block (§8.2) stays in PR 1.
