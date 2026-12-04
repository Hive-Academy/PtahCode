## Changes

- `libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-activation-host.port.ts:1` defines the host port and documents activation outcomes.
- `libs/backend/cli-agent-runtime/src/lib/di/tokens.ts:7` adds the optional registration token. `libs/backend/cli-agent-runtime/src/index.ts:135` exports the port types.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-delivery-drainer.service.ts:294` attempts host activation for an eligible offline completion and checks adapter liveness before entering the existing claim and dispatch loop. `libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-delivery-drainer.service.ts:410` handles retry timing and deduplicated deferral logs. `libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-delivery-drainer.service.ts:719` prunes deferral state alongside existing retry bookkeeping.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-delivery-drainer.service.spec.ts:167` covers activation and stable ids, stopped and failed resumes, re-eligibility, host throws, concurrent drains, reports, and no-host fallback.

## Verification

- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-delivery-drainer.service.spec.ts` — exit 0, 63 tests passed. Node emitted an ES-module loading warning for the Jest configuration.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json` — exit 0.
- `npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-delivery-drainer.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-delivery-drainer.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-activation-host.port.ts libs/backend/cli-agent-runtime/src/index.ts libs/backend/cli-agent-runtime/src/lib/di/tokens.ts` — exit 0. ESLint skipped `@nx/enforce-module-boundaries` because no cached Nx project graph was available.

- Scoped `ptah_get_diagnostics` timed out after 45 seconds. The two native TypeScript checks above completed successfully.
- Command logs are in `.ptah/tmp/batch-a-jest.log`, `.ptah/tmp/batch-a-tsc-lib.log`, `.ptah/tmp/batch-a-tsc-spec.log`, and `.ptah/tmp/batch-a-eslint.log`.

## Decisions

- Resolve the registration lazily through tsyringe. Constructor injection would make the host a construction-time dependency, and the host may depend on the drainer. The lookup is reversible through an internal drainer edit.
- Reuse the existing per-parent drain promise and shared timer. A separate activation lock or timer would duplicate serialization and scheduling already in the drainer. Activation retries use the existing capped delay sequence for resume failures, throws, and success responses that leave the adapter offline. Other declines are eligible again after activity or a change in due completion ids. This policy is reversible in the drainer.
- Use the existing claim and dispatch loop after liveness is confirmed. An activation-specific send path would duplicate durable state transitions and stable-id handling. The host port stays independent of the sending implementation.

## Not done

- Host implementation and registration, Electron integration, and other consumer checks are outside Batch A.
- No extra source files were read beyond the Batch A scope.

