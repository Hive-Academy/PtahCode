# Batch A correction report

## Changed files

- `libs/backend/agent-sdk/src/lib/delegate-first/delegate-first-hooks.spec.ts`
- `libs/backend/agent-sdk/src/lib/delegate-first/delegate-first-hooks.ts`
- `libs/backend/agent-sdk/src/lib/delegate-first/delegate-first.service.spec.ts`
- `libs/backend/agent-sdk/src/lib/delegate-first/delegate-first.service.ts`
- `libs/backend/agent-sdk/src/lib/delegate-first/delegate-first.types.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-terminal-event.spec.ts`

## Findings

- **3.** A gated parent receives the changed-file count through the outcome recorder whether acknowledgment arrives before or during signal construction. Both cases forward `0` for an unverified implementation lane with tool calls.
- **4.** A spawn failure opens the gate only while a main-thread spawn is pending. Pending tool IDs clear on success, failure, Stop, or an admitted user message.
- **5.** Acknowledgment settlement starts immediately, even while deliverable `stat` is pending. Ungated parents skip the extra deliverable check and repeated signals share one outcome.
- **6.** The edit hook rechecks the gate after the availability refresh and returns an empty hook result if the setting was switched off.

## Check results

I saw regression tests for all four findings fail before applying the fixes.

- Pre-fix focused Jest, `batch-a-regression-red-sdk` (`delegate-first-hooks.spec.ts`). Exit 1, 7 failed and 71 passed. The failures reproduced findings 4 and 6.
- Pre-fix focused Jest, `batch-a-regression-red-runtime` (`lane-terminal-event.spec.ts`). Exit 1, 3 failed and 33 passed. The failures reproduced findings 3 and 5.
- `node scripts/verify.mjs --exec --task batch-a-sdk-jest -- npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/delegate-first/delegate-first-hooks.spec.ts libs/backend/agent-sdk/src/lib/delegate-first/delegate-first.service.spec.ts`. Exit 0, 2 suites and 111 tests passed.
- `node scripts/verify.mjs --exec --task batch-a-runtime-jest -- npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-terminal-event.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.spec.ts`. Exit 0, 2 suites and 156 tests passed.
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json`. Exit 0.
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json`. Exit 0.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json`. Exit 0.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json`. Exit 0.
- `npx eslint` on the seven changed TypeScript files. Exit 0, zero errors and one `max-lines` warning at `lane-completion-notifier.service.ts:852:1` (1,433 lines against a limit of 700).
- `git diff --check` on the seven changed TypeScript files. Exit 0.

Jest emitted Node’s ES-module loading warning for both project configurations and completed the runs.

## Decisions and open points

- Bounded pending spawn IDs to 500 per session and reused the notifier’s 256-key history limit for outcome deduplication. The acknowledgment path checks the current gate before and after deliverable I/O.
- A subagent failure can still open the gate while a main-thread spawn is pending because both share the same MCP caller ID. No decisions are pending.
