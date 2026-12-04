# Batch 1 report

## Changes

- `libs/shared/src/lib/utils/agent-budget-policy.ts` and its spec preserve the inclusive warning thresholds and weighted, raw, context, duration priority. Admission ignores missing telemetry and returns at most `asked-handoff`. The specs exercise every dimension at ten times its limit and telemetry alone at five unavailable requests.
- `libs/shared/src/lib/types/agent-action.types.ts` and its spec pin the exact writable, read-only, and parent advisory text.
- `libs/shared/src/lib/types/advanced-settings.types.ts` and its spec describe milestone advisories and continued execution for all four budget settings.
- `libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-budget-monitor.ts` and its spec keep notes tracking and normal-return delivery, log missing telemetry once, and keep work tools available even far above the weighted limit. The duration timer ends when an advisory is latched.
- `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.spec.ts` expects the advisory gate to be `asked` in the terminal-report and resumed-run integration tests. The handoff and stale-event assertions remain in place.

## Tests

The logs are under `.ptah/tmp/`.

| Command | Result | Log |
| --- | --- | --- |
| `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/utils/agent-budget-policy.spec.ts libs/shared/src/lib/types/agent-action.types.spec.ts libs/shared/src/lib/types/advanced-settings.types.spec.ts` | 3 suites passed, 160 tests passed, 0 failed. | `batch1-shared-jest.log` |
| `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-budget-monitor.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.spec.ts` | 2 suites passed, 216 tests passed, 0 failed. | `batch1-agent-sdk-jest.log` |
| `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` | Passed, 0 diagnostics. | `batch1-shared-tsc.log` |
| `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` | Passed, 0 diagnostics. | `batch1-agent-sdk-tsc.log` |
| `npx eslint libs/shared/src/lib/utils/agent-budget-policy.ts libs/shared/src/lib/types/agent-action.types.ts libs/shared/src/lib/types/advanced-settings.types.ts libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-budget-monitor.ts libs/shared/src/lib/utils/agent-budget-policy.spec.ts libs/shared/src/lib/types/agent-action.types.spec.ts libs/shared/src/lib/types/advanced-settings.types.spec.ts libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-budget-monitor.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.spec.ts` | Passed, 0 errors and 5 warnings on unchanged code. The Nx module-boundary rule was skipped because the cached project graph was unavailable. | `batch1-eslint.log` |

Ptah diagnostics also returned clean for the nine changed TypeScript files after the initial request timed out and a retry retrieved the result.

The first shared run had 159 passing tests and one stale advisory label assertion, which was updated before the final run. The first SDK run had 214 passing tests and two stale `paused` assertions in the lifecycle spec, recorded in `batch1-agent-sdk-jest-initial.log`. Both final Jest runs emitted a Node warning while loading the TypeScript Jest configuration and completed successfully.

## Decisions

- Kept the exported phase and threshold fields for compatibility with other consumers. Removing them would widen this batch's contract change. Admission now uses only the ask threshold. This is reversible.
- Kept missing requests in the existing request order so late usage and handoff progress accounting retain their context. Token totals advance only when usage is available. This is reversible.
- Ended the duration timer after the first advisory. Keeping it armed for the old pause threshold would repeatedly wake an already-advised agent without producing a new transition. This is reversible.

## Follow-ups

- The notes gate is unchanged. The budget monitor was its only production `pause` caller in agent-sdk. `SdkPermissionHandler` still calls `checkPausedTool`, so that public method stays in place. The asked gate still tracks notes and return, and its checks permit work.
- `subagent-handoff-message.ts` is unchanged. The monitor uses the shared advisory formatters and the legacy `nearBudgetWarning` helper has no production caller in agent-sdk.

## Extra reads

- `task.md`, `context.md`, and `batches.md` in the task folder established batch boundaries.
- The required scoped grep searched both libraries for former phase and wording assertions. A caller search confirmed the production `checkPausedTool` use in `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts` from matching lines.
- Read the failing ranges of `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.spec.ts` after its two old pause assertions failed.
- Read `subagent-request-accounting.ts` and checked `subagent-context-limit.ts` within the allowed compaction folder to verify request-order accounting and context-limit resolution.
- `ptah_inspect` returned no files for the hidden task folder listing, so a scoped `rg --files` located the existing documents.
