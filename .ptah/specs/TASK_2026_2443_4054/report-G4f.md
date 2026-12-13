# G4f · TASK_2026_2443_4054 · #1732

Implemented D-37 on top of G4e. Successful writes notify observers outside the slot queue. The pool rechecks entry identity under its session lock, closes stale idle sessions with `key-changed` and revokes their MCP credentials. Running turns finish before the next unlocked sweep retires them. Existing acquire resumes the supplied native session ID.

Electron subscribes once and unsubscribes before pool disposal. Registration precedes composition in production (bootstrap.ts:405,650, container.ts:46, phase-2-libraries.ts:318, auth-providers register.ts:81–85). An unregistered container leaves Gemini credentials unavailable. No changes to provider routing, one-shot launch behavior or Codex retirement.

## Files changed

- `libs/backend/auth-providers/src/lib/auth/native-api-key-access.ts`
- `libs/backend/auth-providers/src/lib/auth/native-api-key-access.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.ts`
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.spec.ts`
- `apps/ptah-electron/src/di/provider-session-composition.ts`
- `apps/ptah-electron/src/di/provider-session-composition.spec.ts`
- `.ptah/specs/TASK_2026_2443_4054/report-G4f.md`

## Focused verification

- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/native-api-key-access.spec.ts` — exit 0, 1 suite, 15 passed, 0 failed, 0 snapshots.
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.spec.ts` — exit 0, 1 suite, 44 passed, 0 failed, 0 snapshots.
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/provider-session-composition.spec.ts` — exit 0, 1 suite, 35 passed, 0 failed, 0 snapshots.
- The first Electron attempt exited 1 before tests due to TS7030 in parallel lane lane-spend-ledger.service.ts:82. It cleared on retry without G4f edits there. The second attempt exited 1 with 34 passed and 1 failed because the test assumed codex was a registered slot. Only antigravity is registered, so the final test invokes the captured listener with a simulated sibling slot. Both backend Jest runs emitted a Node ES module config warning.
- `npx eslint libs/backend/auth-providers/src/lib/auth/native-api-key-access.ts libs/backend/auth-providers/src/lib/auth/native-api-key-access.spec.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.spec.ts apps/ptah-electron/src/di/provider-session-composition.ts apps/ptah-electron/src/di/provider-session-composition.spec.ts` — exit 0, 0 errors, 1 existing max-lines warning at provider-session-composition.ts:804 (826 counted, 700 allowed).
- Ptah get_diagnostics on the six TypeScript files exceeded its 1024 MB limit and left all six unchecked.
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json` — exit 0, no diagnostics.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json` — exit 0, no diagnostics.

## Open issues

No known functional blocker. Deferred separate rpc-handlers project type-check to integration because parallel lanes are editing that project (CLAUDE.md:68). The focused pool suite passed. Tests used sentinel credentials and fake sessions only. No live agy check, commit or push.
