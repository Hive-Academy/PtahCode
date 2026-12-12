# C1d · TASK_2026_2443_4054 · #1732

Implemented in the shared backend. The coordinator approved the additional workspace resolver production file in message 164ea06c-77e7-43fc-83c2-ff38996e89d9.

## Changes

- `libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts` — Covers both Codex IDs for workspace native selection, independent cooldowns, path and pinned auth refusals, and all three legacy Setup paths.
- `libs/backend/auth-providers/src/lib/auth/background-target-resolver.spec.ts` — Checks native routing through real target resolution without generic key lookup. Both API providers retain their identities and quotas while sharing catalogue tiers with their sign-in counterparts.
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts` — Corrected stale proxy and physical slot documentation. Existing shared guards already cover Codex API.
- `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.spec.ts` — Covers selection, physical slot writes and deletes, generic key refusal and sentinel redaction.
- `libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts` — Requires native key access and the optional runtime host capability nativeCodex for Codex API status. Gemini retains its separate provider-session gate.
- `libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.spec.ts` — Covers App Server without provider sessions, missing or disabled App Server, missing key access, physical slot reads, generic write refusals and sentinel isolation.
- `libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts` — Uses isCodexConnectionId in five guards. Propagates native AuthRequiredError and returns provider-unsupported for SDK-only Setup paths.

## Focused checks

The initial auth Jest run failed 3 tests and passed 146. A Codex API refusal resolved to the process-wide provider and two legacy Setup cases returned not-signed-in. After the approved fix and expanded coverage, the final results were as follows.

- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/background-target-resolver.spec.ts` — exit 0. 2 suites, 150 tests passed, 0 snapshots.
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json` — exit 0. No diagnostics.
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json` — exit 0. No diagnostics.
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.spec.ts libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.spec.ts` — exit 0. 2 suites, 100 tests passed, 0 snapshots.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — exit 0. No diagnostics.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` — exit 0. No diagnostics.
- `npx eslint libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/background-target-resolver.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.spec.ts libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts` — exit 0. 0 errors, 2 max-lines warnings. workspace-llm-resolver.ts at 837 (939 lines) and llm-rpc-app.handlers.ts at 921 (771 lines) exceed 700.

Both Jest commands emitted a Node ES module loading warning for the respective jest.config.ts and completed successfully.

## Coordinator follow-up

No outstanding decision. Host availability was verified with injected capabilities in focused tests. No live App Server or credential was used. No commit, push, Nx or project-wide verification.
