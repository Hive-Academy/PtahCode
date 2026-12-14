# C4b · Codex chat dispatch admission

TASK_2026_2443_4054 · GitHub #1732 · C-RUN

## Changes

- `libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts` binds the validated normalized home and provider to an in-memory admission callback on the frozen chat profile. A missing host, unrecognized ID or different connection/home fails closed. Only the selected connection can reach billingAuth.admit. No credential access, slot lookup, environment changes or persistence changes were added.
- `libs/backend/codex-runtime/src/lib/codex-context.ts` checks the actual App Server account with account/read before thread/start, thread/resume, turn/start, turn/steer (including follow-ups) and thread/compact/start. Matching live billing must still pass host admission, verified home and context generation checks. Refusal, unknown billing and probe failures close the stale context with a fixed error. Existing close handling marks the identity inactive and leaves prior turns intact.
- `libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.spec.ts` exercises the real serialized runtime against a synthetic App Server. Covers both payer directions, refusal before fresh open and legacy resume, signed-out status, displacement after a successful turn, host refusal even when the child reports API billing, steering, compaction, stale reuse and sentinel redaction on admission failure.

## Focused verification

All final commands exited 0.

- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.spec.ts` — 1 suite, 103 passed, 0 snapshots.
- `npx tsc --noEmit --project libs/backend/codex-runtime/tsconfig.lib.json` — 0 diagnostics.
- `npx tsc --noEmit --project libs/backend/codex-runtime/tsconfig.spec.json` — 0 diagnostics.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — 0 diagnostics.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` — 0 diagnostics.
- `npx eslint libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.spec.ts libs/backend/codex-runtime/src/lib/codex-context.ts` — 0 errors, 4 warnings in codex-context.ts. The existing oversized file now has 1683 counted lines (limit 700). Existing throws at lines 1238, 1492 and 1717 trigger preserve-caught-error.
- `npx jest --config libs/backend/codex-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/codex-runtime/src/lib/codex-runtime.spec.ts` — 1 suite, 161 passed, 0 snapshots.

Both Jest invocations emitted the Node ES module warning for jest.config.ts. An initial host test run had 97 passes and two mismatched rejection assertions. The runtime wraps open failures, so the final assertions check both the outer error and its sanitized cause. Ptah get_diagnostics exceeded its 1024 MB limit. All four direct type checks above completed.

## Coordinator handoff

No additional edits requested. D-71 admission is already wired by Electron. I did not edit apps/ptah-electron/src/di/codex-runtime-composition.ts (D-73) or other lanes' files. No CLI skill was required by the brief. No commit, push, nx or verify.

The callback travels on the in-memory profile passed through to RuntimeContext. Other runtime consumers retain their own admission paths. Keep this profile intact if changing runtime construction. The adapter and Electron also check billing, so a chat dispatch can perform multiple probes. The final check covers changes while work is queued. The host port returns a boolean, with no atomic lock over external login changes after admission and no credential fingerprint to compare same-mode accounts. No live Electron or real-account testing was performed.
