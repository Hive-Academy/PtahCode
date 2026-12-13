# C2b · Codex status and Electron admission

TASK_2026_2443_4054 · GitHub #1732

## Changes

- `libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.ts` — Added duringCodexTransition(command). Entry and finally invalidate all status keys and increment the generation. Counts overlapping commands without introducing a second queue. A stale or pending response cannot return positive Codex authentication or the Codex native slot row to its original caller. Explicit Codex checks bypass completed TTL entries.
- `libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.spec.ts` — Covered a late positive after settlement, preservation of Gemini status, overlapping commands with rejection, all four generation increments, and fresh explicit checks for both IDs.
- `apps/ptah-electron/src/di/codex-runtime-composition.ts` — Added lazy host admission through SDK_CODEX_HOME_AUTH. Matched live billing and the selected identity on chat open and before background turns. The selected background executable is probed fresh and requires ChatGPT under the current runner contract. No history, pin, or credential writes.
- `apps/ptah-electron/src/di/codex-runtime-composition.spec.ts` — Exercised a real CodexHomeAuthService with a synthetic account probe. Covered interrupted admission, refusal on both connections during pending login, cancellation recovery, mismatched billing and rejection of the physical slot ID.

The coordinator extended the two-file write set with both specs in message 433e2027-b5da-4ed7-b5fd-74c2e80c2d6b. No CLI skill required by the brief. No other source files edited.

## Focused checks

All seven commands exited 0, run sequentially.

- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.spec.ts` — 2 suites passed, 99 tests passed, 1 existing skip (registers all nine auth RPC methods), 0 snapshots. Node emitted the jest.config.ts ES module warning.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — 0 diagnostics.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` — 0 diagnostics.
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/codex-runtime-composition.spec.ts` — 1 suite passed, 19 tests passed, 0 snapshots.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` — 0 diagnostics.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json` — 0 diagnostics.
- `npx eslint libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.ts libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.spec.ts apps/ptah-electron/src/di/codex-runtime-composition.ts apps/ptah-electron/src/di/codex-runtime-composition.spec.ts` — 0 errors, 2 warnings in codex-runtime-composition.ts. The untouched executable verification catch at line 435 triggers preserve-caught-error. The file already exceeded max-lines and now measures 1225 lint-counted lines against 700.

## Integration and remaining work

- C3c must wrap each confirmed homeAuth.transition in statusCache.duringCodexTransition and await terminal login, including cancellation and failure. The cache fence is per cache instance. C2a owns the host queue, global slot serialization, revision, snapshot.busy and admission. The current generic status DTO has no busy field. Use the shared snapshot for busy presentation. The coordinator recorded the handoff.
- C4b owns open/resume and each live chat dispatch check. Electron supplies billingAuth.admit(home, providerId) alongside forHome. The existing shared host port type currently exposes only forHome. Billing evidence on open cannot authorize later turns. The coordinator recorded this handoff too.
- C4d must pass the selected target.providerId into readAccount when enabling API background runs. Coordinate Electron readAccount in the same wave. The present runner admits only openai-codex and supplies no ID to that callback. The background turn gate already uses the live identity. Reported to coordinator.
- No changes to other caches, model offers, roles, Used By, owner or limits consumers outside the write set. Their refresh and live context invalidation across hosts still require downstream integration. No live Electron, interactive accounts, or cross-process runs. No new key material used. No commit or push.
