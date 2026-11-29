# Batch B report

## Changes

- `agent-process-manager.service.ts` records rejected MCP attempts with cause `rejected` and the probe reason as detail. The timeout cause remains for missing or incomplete requests. The manager records the attachment state, clears a warning when the probe confirms attachment, and warns immediately when a provider requiring a credential receives none.
- `agent-process.types.ts` adds the optional attachment field to process info and the completion signal.
- `lane-completion-notifier.service.ts` copies attachment state into the completion signal. `lane-completion-envelope.ts` renders one attachment line for each state and uses the unavailable label for older signals with no state.
- `agent-process-manager.service.spec.ts`, `lane-completion-notifier.service.spec.ts`, and `lane-completion-envelope.spec.ts` cover rejection, timeout without a request, late attachment, missing credentials before exit, and the completion text.

## Decisions

- Used the manager's token issuance result instead of adding a provider-handle hook. The manager already knows which adapters need a token, and the existing handle contract stays intact. This choice is reversible.

## Verification

| Command | Result |
| --- | --- |
| `node scripts/verify.mjs --exec --task batch-b-jest -- npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-envelope.spec.ts` | Cancelled after more than 11 minutes in the shared verification queue. Jest never started. |
| `node scripts/verify.mjs --exec --task batch-b-runtime-types -- npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` | Not run. The verification queue stayed blocked. |
| `node scripts/verify.mjs --exec --task batch-b-shared-types -- npx tsc --noEmit --project libs/shared/tsconfig.lib.json` | Not run. The verification queue stayed blocked. |
| `node scripts/verify.mjs --exec --task batch-b-eslint -- npx eslint libs/shared/src/lib/types/agent-process.types.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-envelope.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-envelope.spec.ts` | Not run. The verification queue stayed blocked. |

Scoped `ptah_get_diagnostics` exceeded the 45-second response window on the initial call and retry.
