# Fix round for lane budget advisories

## Changes

- `agent-budget-coordinator.ts`, `lane-budget-telemetry.ts`, and `tracked-agent.ts` assess the prior ledger and seed the existing notice deduplication keys without publishing a notice. The duration timer assesses its own dimension independently.
- `agent-process-manager.service.ts` seeds the keys on an explicit resume and formats parent-facing budget advisories with `formatBudgetAskNotice`.
- `lane-restore.ts` lets the resume lookup skip the lane being registered so its new record cannot shadow the persisted ledger.
- `lane-session-binding.ts` seeds from the prior ledger before merging any usage charged during the current run when the native session ID arrives late.
- `agent-process-manager.service.spec.ts` and `lane-budget-telemetry.spec.ts` cover stale duration and weighted thresholds, a fresh weighted crossing on resume, late native ID binding, parent wording, and the duration deadline after a weighted advisory.

## Tests

Ran each Jest spec in a separate invocation of `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/<spec>`.

| Spec | Final result | Log under `.ptah/tmp/` |
| --- | --- | --- |
| `agent-process-manager.service.spec.ts` | 364 passed, 0 failed | `fix2-manager-rerun.log` |
| `lane-budget-telemetry.spec.ts` | 16 passed, 0 failed | `fix2-telemetry.log` |
| `agent-budget-coordinator.spec.ts` | 11 passed, 0 failed | `fix2-coordinator.log` |
| `agent-process-manager.account-binding.spec.ts` | 79 passed, 0 failed | `fix2-account-binding.log` |
| `lane-session-binding.spec.ts` | 1 passed, 0 failed | `fix2-session-binding.log` |
| `lane-restore-budget.spec.ts` | 1 passed, 0 failed | `fix2-restore-budget.log` |

The first manager run had 361 passes and 3 failures (`fix2-manager.log`). The new resume tests showed that the newly registered lane shadowed the prior ledger. The final manager run includes the lookup fix.

- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` passed with exit code 0 and no diagnostics (`fix2-tsc.log`).
- `npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-budget-coordinator.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/tracked-agent.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-budget-telemetry.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-session-binding.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-budget-telemetry.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-restore.ts` passed with exit code 0, 0 errors, and 3 warnings in existing manager code (`fix2-eslint.log`). The warnings concern explicit `any`, file length, and an empty arrow function.

- Ptah diagnostics did not return compiler results within its 45-second wait. The requested direct TypeScript check completed successfully.

## Decisions

- Used the requested threshold-based fallback. The persisted `AgentBudgetRecord` is defined in `libs/shared/src/lib/types/agent-process.types.ts`, outside this fix's edit scope. The fallback assesses elapsed time and weighted usage separately at bind time because shared admission reports only the first reached dimension. It can be replaced by explicit persisted notice keys if the shared record gains that field.
- Used the shared parent formatter for budget asks other than the repeat-call guard. The lane delivery path still uses its existing lane-directed formatter. This formatting choice is reversible.

## Follow-ups

- The fallback infers prior advisories from thresholds at bind time. It also suppresses stale duration advice when the threshold was reached during the idle gap. Explicit persisted keys would distinguish historical delivery from an inferred prior crossing, including when settings change between resumes.
