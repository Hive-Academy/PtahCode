> Note (2026-11-07): parts of this file are out of date; task.md is the current scope.

# Task Context - TASK_2026_572_07c4

## Background

Quarantined memories can be listed and restored only through memory:listQuarantined and memory:restoreQuarantined, reachable from the CLI via ptah interact rpc.call. Add a quarantine view with restore actions in the memory UI (Electron) and a ptah CLI subcommand. Restore requires an explicit authorized workspace or explicit null for NULL-workspace rows.

## Evidence

Source: follow-up from TASK_2026_563_2939 (PR #601). Evidence: ../TASK_2026_563_2939/implementation-plan.md component 8.

## Cancelled (2026-12-29)

Rated low value; it has no issue. Parent epic TASK_2026_637_e30b is cancelled. Quarantine browsing and restore belong in the new memory page; TASK_2026_2645_4836 does not include them today.

Issue and task sync (goal G7). It can be opened again when there is new evidence.
