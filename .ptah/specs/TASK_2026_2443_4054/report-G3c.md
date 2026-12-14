# G3c · TASK_2026_2443_4054

## Changes

- `libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.ts` uses exact connection evidence, ignores generic agy catalogue flags and blocks rejected or unavailable keys.
- `libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.spec.ts` covers route readiness, conflicting catalogue evidence, rejection precedence and safe output.
- `libs/backend/rpc-handlers/src/lib/handlers/connection-check.ts` checks Gemini installation and key status without a draft request, guards revision and ticket ordering, and preserves native rejection.
- `libs/backend/rpc-handlers/src/lib/handlers/connection-check.spec.ts` covers isolation, deferred checks, replacement races and sentinel redaction.

## Focused checks

- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.spec.ts libs/backend/rpc-handlers/src/lib/handlers/connection-check.spec.ts` exited 0. 2 suites passed, 64 tests passed, 0 snapshots, 5.835 s. Node emitted an ES module loading warning for jest.config.ts before Jest ran. An earlier run passed 63 tests before the final race case was added.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` exited 0. No diagnostics.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` exited 0. No diagnostics.
- `npx eslint libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.ts libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.spec.ts libs/backend/rpc-handlers/src/lib/handlers/connection-check.ts libs/backend/rpc-handlers/src/lib/handlers/connection-check.spec.ts` exited 0. No warnings or errors. An earlier preserve-caught-error warning was resolved without exposing the original status error.

## Coordinator notes

No G3c blockers. G3d wiring was visible in auth-rpc.handlers.ts and auth-status-cache.ts. G3b clears the Gemini check on key change. Authentication is deferred until explicit session open. The runtime must record native rejection against the exact Gemini connection and current credential revision. No live credentials or paid requests were used.

The committed native slot registry currently contains Gemini only. OpenAI Codex uses the existing Codex auth status path. Verified home and billing-mode separation for codex-api remains in the Codex phase of the plan (line 244). No migration, commits or changes to sibling lane files.
