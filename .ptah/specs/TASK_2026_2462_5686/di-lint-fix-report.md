# di-lint fix — TASK_2026_2462_5686

## What changed
- `libs/backend/cli-agent-runtime/src/lib/di/tokens.ts` defines `CLI_AGENT_RUNTIME_TOKENS.LANE_ROUTING_DECISION_MODEL_CONFIG` using `Symbol.for('LaneRoutingDecisionModelConfig')`.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts` injects that constant with `isOptional: true`.

## Which approach
The named token passed di-lint directly. Its alias collector maps both qualified constants to the same registry key, so lane-routing remains the only registration owner. The spec contained no raw symbol and needed no change.

## Why no import of lane-routing
Importing lane-routing into cli-agent-runtime would create a runtime import cycle. The comment above the new constant in `di/tokens.ts` (lines 103–104) explains the cycle and names the upstream constant to keep in sync.

## Checks run
- `npx ts-node --transpile-only tools/di-lint/check-injects.ts` passed (exit 0). All 2,408 injection sites resolved across 1,127 registered tokens.
- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts` passed (exit 0). All 70 tests passed despite a Node module-loading warning for the Jest config.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` passed (exit 0). No TypeScript errors.
- `npx eslint libs/backend/cli-agent-runtime/src/lib/di/tokens.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts` passed (exit 0). Zero errors and one existing max-lines warning in the discovery service (872 lines, limit 700).
- `ptah_get_diagnostics` on both changed source files returned zero errors and zero warnings.

## Left undone / risks
Renaming only the upstream property requires updating the comment. If the registry key behind `LANE_ROUTING_TOKENS.DECISION_MODEL_CONFIG` changes, update the local key in the same change. Otherwise the optional injection could silently resolve to `undefined`.

## Clarifications Needed
None
