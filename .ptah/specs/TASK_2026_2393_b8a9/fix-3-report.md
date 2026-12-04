# Fix 3 report

## Changes

- CLI lane duration uses the launch timestamp for the current run in admission assessments, telemetry, and timer scheduling. Merging a ledger after a late native session ID preserves that timestamp.
- Resume notice seeding uses prior weighted-token usage. Weighted usage still accumulates across resumes, and the ledger retains its original `startedAtMs` and record shape.
- The manager regression resumes a lane three hours after launch with prior usage below and above the weighted threshold. Both cases deliver no advisory at bind time or one millisecond before the duration threshold, deliver exactly one duration advisory at the threshold, and keep the lane running with its tool gate open afterward. The case above the weighted threshold receives no weighted advisory.

## Tests

Ran each spec separately with `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/<spec>`. Read the tail of each log.

| Spec | Passed | Failed | Log under `.ptah/tmp/` |
| --- | ---: | ---: | --- |
| `agent-budget-coordinator.spec.ts` | 11 | 0 | `fix3-agent-budget-coordinator.log` |
| `lane-budget-telemetry.spec.ts` | 16 | 0 | `fix3-lane-budget-telemetry.log` |
| `lane-budget-deadline.spec.ts` | 8 | 0 | `fix3-lane-budget-deadline.log` |
| `agent-process-manager.service.spec.ts` | 364 | 0 | `fix3-agent-process-manager.service-rerun.log` |
| `lane-session-binding.spec.ts` | 1 | 0 | `fix3-lane-session-binding.log` |

- The initial manager invocation failed to compile the new status assertion and ran zero tests. The corrected assertion matches the returned object. The initial output is in `fix3-agent-process-manager.service.log`.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` exited 0 with no diagnostics in `fix3-tsc.log`. The separate `ptah_get_diagnostics` call timed out after 45 seconds.
- `npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-budget-coordinator.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-budget-deadline.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-budget-telemetry.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-session-binding.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-budget-coordinator.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-budget-deadline.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts` exited 0 with zero errors and warnings in `fix3-eslint.log`.

## Decisions

- Kept the current run timestamp on the coordinator using the launch time already passed by the process manager. Reusing the persisted first-start timestamp for duration would include idle gaps, while replacing it in the record would change stored metadata. The in-memory change is local and reversible.
- Kept threshold-based notice seeding for weighted usage because older ledger records contain usage totals and no notice history. The current run assesses its duration independently through the existing timer.

## Follow-ups

None.
