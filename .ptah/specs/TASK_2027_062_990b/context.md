# Remove the old Machines session screens

## Goal

Remove the old Machines session screens (shipped up to v2.1.5) once the new remote flow replaces them. This is PR 4 of the remote machines flow.

## Source

Goal register session, 2 Jan 2027 (registered in PR #2292). The user approved removing the old Machines session screens as early as possible, right after PR 3, so the next release ships the new flow (2 Jan 2027). Parent program TASK_2026_2589_2d61. Depends on TASK_2027_061_9c09.

## Acceptance

- Only capabilities marked for removal in the program's parity inventory (TASK_2026_2589_2d61/parity-inventory.md) are removed.
- Visual check in both themes; pull request CI passes.

## Next step

Start after TASK_2027_061_9c09 merges.
