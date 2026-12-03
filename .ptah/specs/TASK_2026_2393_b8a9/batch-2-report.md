# Batch 2 report

## Changes

Source paths below are relative to `libs/backend/cli-agent-runtime/src/lib/`.

- `session-children/session-spawner.service.ts` schedules the next reminder period at the runtime threshold. It removes cap-driven pauses, grace rechecks and cap-specific handoff retirement. Explicit child handoffs still use the existing succession path, including escalation when a successor cannot start.
- `session-children/session-child-succession.ts` reports elapsed runtime and asks the child to finish the current task or milestone. The handoff path is included for work that continues past the milestone. `session-children/session-child-contract.ts` gives the same guidance at startup.
- `session-children/session-child-settings.ts` documents the reminder interval, warning lead and compatibility-only grace setting.
- `cli-agents/agent-budget-coordinator.ts` and `cli-agents/lane-budget-deadline.ts` schedule only the duration advisory threshold. `cli-agents/lane-budget-telemetry.ts` publishes only advisory assessments and keeps announcement deduplication across reassessments.
- `cli-agents/agent-process-manager.service.ts` removes budget-specific continuation and resume gates. It reassesses live budgets when settings or the bound session changes and when work starts or resumes. `cli-agents/lane-resume-gate.ts` makes its normal resume decision without using a budget ledger or historical budget stop reason.
- `cli-agents/lane-completion-envelope.ts` describes historical budget stops and their progress pointers while allowing native session resume.
- Focused specs cover repeated reminders, idle and busy children past the former limit, explicit handoff recovery, live lanes beyond both lifetime limits, notice deduplication, missing telemetry, settings changes and historical resume.

## Tests

Each row used `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/<spec>`, with one file per invocation.

| Spec | Passed | Failed | Log under `.ptah/tmp/` |
| --- | ---: | ---: | --- |
| `cli-agents/agent-budget-coordinator.spec.ts` | 11 | 0 | `batch2-jest-agent-budget-coordinator.log` |
| `cli-agents/agent-process-manager.service.spec.ts` | 361 | 0 | `batch2-jest-agent-process-manager-service.log` |
| `cli-agents/lane-budget-deadline.spec.ts` | 8 | 0 | `batch2-jest-lane-budget-deadline.log` |
| `cli-agents/lane-budget-telemetry.spec.ts` | 15 | 0 | `batch2-jest-lane-budget-telemetry.log` |
| `cli-agents/lane-completion-envelope.spec.ts` | 13 | 0 | `batch2-jest-lane-completion-envelope.log` |
| `cli-agents/lane-resume-gate.spec.ts` | 33 | 0 | `batch2-jest-lane-resume-gate.log` |
| `session-children/session-child-contract.spec.ts` | 8 | 0 | `batch2-jest-session-child-contract.log` |
| `session-children/session-child-succession.spec.ts` | 25 | 0 | `batch2-jest-session-child-succession.log` |
| `session-children/session-spawner.service.spec.ts` | 167 | 0 | `batch2-jest-session-spawner-service.log` |
| `session-children/session-spawner.succession.spec.ts` | 218 | 0 | `batch2-jest-session-spawner-succession.log` |
| **Total** | **859** | **0** | |

Jest reported two passing snapshots. The shared policy and formatter changes were present during the final lane checks. Early runs caught a mock type mismatch, one startup contract assertion, one immediate-delivery receipt assertion and two shared-copy assertions. Those were corrected and rerun.

- `ptah_get_diagnostics` on the 20 changed TypeScript files reported 0 errors and 0 warnings on the final retry after a timed-out response. Log in `.ptah/tmp/batch2-diagnostics.log`.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` passed with exit code 0 and no output. Log in `.ptah/tmp/batch2-tsc.log`.
- `npx eslint <all 20 changed TypeScript files>` passed with exit code 0, 0 errors and 8 warnings in existing code. ESLint skipped `@nx/enforce-module-boundaries` because no cached project graph was available. Log in `.ptah/tmp/batch2-eslint.log`.

## Decisions

Line references identify the original triggers. Source changes are reversible without a data migration.

| Trigger and evidence | Options and decision |
| --- | --- |
| `session-children/session-spawner.service.ts:1553,1601,2207,2630,3626,4021`. The cap latched state, scheduled a grace pause, and affected parent sends, SDK resume and retirement. | Replace cap state and grace with a repeating warning/cap timer pair. Keep the distinct pause and retirement behavior for explicit child handoffs, and skip reminders while a child is in one of those pauses. |
| `session-children/session-child-contract.ts:52`. Startup instructions treated either warning as a mandatory handoff after the current step. | Align the startup contract and reminder with the same milestone advice so a child receives consistent instructions. |
| `cli-agents/lane-budget-telemetry.ts:132,145`. A weighted, raw, context, duration or missing-telemetry assessment could publish a pause consumed by the live tool and dispatch gates. | Publish advisory assessments only and keep one announcement per dimension for the tracked lane. Missing telemetry stays in the accounting ledger. |
| `cli-agents/agent-budget-coordinator.ts:57`, `cli-agents/lane-budget-deadline.ts:27`. The wall-clock timer assessed budget admission at the warning and former pause thresholds. | Schedule the warning threshold only. Already-over-budget lanes are assessed when armed. The callback has no process stop or kill authority. |
| `cli-agents/agent-process-manager.service.ts:595,1177,1242,3526,4484`. Settings changes could publish a pause on idle lanes, continue checked budget admission and historical stop reasons, and resume derived a pause notice from the ledger. Exit reconciled stale budget pauses. | Keep ledger updates and advisory dispatch. Remove budget admission refusals, exit pause cleanup and now-unused budget pause release logic. |
| `cli-agents/lane-resume-gate.ts:131–155`. A ledger pause, historical budget stop, warning threshold or expired duration selected a fresh session. | Remove budget-specific replacement and keep the gate's account, context-size, idle-time and host-restart criteria. |
| `cli-agents/lane-completion-notifier.service.ts:1270–1310`, `cli-agents/lane-completion-envelope.ts:40,62,80,145`. These rendered historical stops, limits and progress pointers. The envelope also said budget pauses and stops prohibited resume. | Keep historical rendering and remove obsolete resume prohibitions. The notifier and envelope never stop a process. |
| `cli-agents/agent-process-manager.service.ts:2403,4087,4121` and `cli-agents/lane-budget-guard.ts:98`. The repeat-call guard and inactivity watchdog enforce separate conditions. | Preserve those controls and review-runner deadlines. The Claude adapter's `admission()` at `cli-adapters/claude-cli.adapter.ts:470` authenticates account binding. |

## Follow-ups

- `handoffGraceMinutes` has no runtime consumer in the child spawner. Keep the setting key, default and exported shape for compatibility. Removed local cap state includes `capReached`, `handoffGraceTimer`, `capArmedAt` and `pausePublished`.
- The spawner has no remaining initiator for `runtime-cap` or `runtime-cap-interrupted` succession. Public types, historical outcome labels and stored enum values continue to parse.
- `apps/ptah-docs/src/content/docs/agents/agent-sessions.md:109–120` still documents automatic handoff and grace-period enforcement. Update those descriptions in a documentation change.

## Extra reads

- The task carrier, `context.md` and the Batch 2 section of `batches.md` established assignment and scope. `ptah_search_files` found zero files for the hidden task path, so a targeted filesystem listing confirmed the folder before the report was created.
- The required budget consumer search identified `tracked-agent.ts` for gate and notice deduplication, `lane-resume-gate.ts` for the fresh-session decision, and the account admission call in `cli-adapters/claude-cli.adapter.ts`.
- The Codex and Pi lane adapters (`cli-adapters/codex/codex-app-server-lane.adapter.ts` and `cli-adapters/pi-cli.adapter.ts`) were checked at their steering methods. Advisory delivery uses their active-turn steering channel.
- Reviewed synthetic and historical fixtures in `agent-process-manager.account-binding.spec.ts`, `agent-message-router.service.spec.ts`, `cli-adapters/claude-cli.adapter.spec.ts`, `lane-completion-notifier.service.spec.ts` and `tracked-agent.spec.ts` while tracing paused-notice consumers.
- Source search surfaced the conflicting startup contract and the external settings documentation. Reads stayed on the contract, its Jest assertions and the matching documentation lines. No shared policy or agent SDK source was opened or edited.

