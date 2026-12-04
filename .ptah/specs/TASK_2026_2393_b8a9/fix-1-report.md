# Fix 1 Report

## Changes

- `libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-resume-advice.ts` allows SendMessage for advisory-only states, including idle agents past a warning threshold, legacy budget pause states, and completed advisory handoffs. Explicit stops, SDK terminal outcomes, and handoff finalization still return a refusal. Resume advice recommends a fresh agent only for an explicit stop or a cold cache.
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-subagent-context-injector.service.ts` uses the shared refusal to identify explicit stops and SDK outcomes. It recommends milestone-sized work for warm agents past their advisory threshold.
- `libs/shared/src/lib/types/agent-action.types.ts` renders a runtime advisory for stored child-session ask notices. It uses measured elapsed time when available, falls back to the stored limit, and makes a handoff conditional on substantial work remaining at the milestone.
- The resume advice, budget monitor, SDK permission, RPC, context injection, and shared formatter specs cover the revised behavior.

## Tests

All 622 tests passed across eight focused suites. The commands below ran under the repository's `scripts/verify.mjs --exec` lock, one at a time. Each log is under `.ptah/tmp/`.

- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-resume-advice.spec.ts libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-budget-monitor.spec.ts libs/backend/agent-sdk/src/lib/sdk-permission-handler.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.spec.ts` — 4 suites passed, 349 tests passed, 0 failed. [fix1-sdk-jest.log](../../tmp/fix1-sdk-jest.log)
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/subagent-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-subagent-context-injector.service.spec.ts` — 2 suites passed, 97 tests passed, 0 failed. [fix1-rpc-jest.log](../../tmp/fix1-rpc-jest.log)
- `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/types/agent-action.types.spec.ts` — 1 suite passed, 32 tests passed, 0 failed. [fix1-shared-jest.log](../../tmp/fix1-shared-jest.log)
- `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` — passed, 0 errors. [fix1-shared-tsc.log](../../tmp/fix1-shared-tsc.log)
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` — passed, 0 errors. [fix1-agent-sdk-tsc.log](../../tmp/fix1-agent-sdk-tsc.log)
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — passed, 0 errors. [fix1-rpc-handlers-tsc.log](../../tmp/fix1-rpc-handlers-tsc.log)
- `npx eslint libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-resume-advice.ts libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-resume-advice.spec.ts libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-budget-monitor.spec.ts libs/backend/agent-sdk/src/lib/sdk-permission-handler.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-subagent-context-injector.service.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-subagent-context-injector.service.spec.ts libs/backend/rpc-handlers/src/lib/handlers/subagent-rpc.handlers.spec.ts libs/shared/src/lib/types/agent-action.types.ts libs/shared/src/lib/types/agent-action.types.spec.ts` — passed, 0 errors and 30 existing non-null assertion warnings in untouched lines of `sdk-permission-handler.spec.ts`. [fix1-eslint.log](../../tmp/fix1-eslint.log)
- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.spec.ts` — 1 suite passed, 144 tests passed, 0 failed. [fix1-sdk-hooks-jest.log](../../tmp/fix1-sdk-hooks-jest.log)

`ptah_get_diagnostics` timed out waiting for its TypeScript compiler after 45 seconds. The three requested project compiler runs completed successfully. `ptah_read_symbol` could not display the PowerShell logs because it detected their encoding as binary. Their tails were read with PowerShell.

## Decisions

- Allow a completed advisory handoff to resume. The alternative was retaining a lifecycle refusal if reuse corrupted monitor state. `libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-budget-monitor.ts:1125`–`1157` resets state for a newer run, advances the generation, and releases the old invocation. `libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-budget-monitor.ts:1480`–`1509` initializes a fresh ledger. `libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-budget-monitor.ts:1185`–`1189` filters stale terminal outcomes by run ID. The existing toolless-resume integration test in `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.spec.ts:1797`–`1854` exercises those transitions. The updated monitor regression starts the newer run after an actual handoff has settled. This decision is reversible in the shared refusal helper.
- Use explicit stop state or the SDK outcome to distinguish stops from advisory returns. The alternative was trusting the generic `stopped` flag, which a normal handoff sets at `libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-budget-monitor.ts:1039`–`1048`. The lifecycle distinction is at `libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-budget-monitor.ts:1953`–`1957`. This is a local, reversible change to the refusal and prompt rendering.
- Preserve rendering for legacy child-session `runtime-cap` pause notices. The alternative was removing the pause branch along with the stale ask wording. Existing stored records and tests use that branch, and the review identified no active producer. Keeping it preserves compatibility. The branch can be changed separately.

## Follow-ups

- The host keeps the existing dispatcher and SDK message routing. The regression checks cover Ptah's admission decision and SDK run events, with no live provider run.
