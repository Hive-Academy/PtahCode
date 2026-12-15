# C4c · TASK_2026_2443_4054 · GitHub #1732

## Implementation

Both Electron and CLI/TUI lane factories now project fresh selected-home account evidence into execution and catalog profiles. ChatGPT maps to `openai-codex` and API accounts to `codex-api`. Missing proof and a mismatch with a prior provider fail closed. The adapter retains its full resume checks. The binary family label stays in the unchanged probe profile. No credential fallback or migration was introduced.

Each lane open, including a bundled binary retry, checks host admission. The frozen profile also carries the existing in-memory `admitChatDispatch` callback. RuntimeContext probes the live child before native thread, turn, steer and compact requests, then the callback checks the pinned home and ID and calls host admission. CodexHomeAuthService.admit re-probes the home with refresh enabled and enforces activation or external confirmation for API accounts. The scoped context wrapper omitted readBillingMode, which would fail C4d’s live check. Both factories now forward that method on the owned context without changing the shared wrapper.

Electron chat checks home and provider admission directly before runtime.open, preserving the original C4b profile and arguments. History accepts both Codex IDs and only takes live settings from a matching provider, home and workspace. The session and home checks remain. C4d's background readAccount and live.exited forwarding are intact.

## Changed files

- `apps/ptah-electron/src/di/codex-lane-composition.ts`
- `apps/ptah-electron/src/di/codex-lane-composition.spec.ts`
- `apps/ptah-electron/src/di/codex-runtime-composition.ts`
- `libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts`
- `libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.spec.ts`

## Verification

Tests cover both account kinds, missing evidence, refreshed probes, admission refusal and rechecks, live billing forwarding, sentinel error and log handling, pre-open chat admission, API history and session mismatch. All final commands ran sequentially and exited 0.

- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/codex-lane-composition.spec.ts apps/ptah-electron/src/di/codex-runtime-composition.spec.ts apps/ptah-electron/src/di/codex-history-port.spec.ts` — 3 suites, 76 tests passed, 0 snapshots, 10.202 s.
- `npx jest --config libs/backend/cli-engine/jest.config.cjs --runInBand --coverage=false --runTestsByPath libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.spec.ts` — 1 suite, 8 tests passed, 0 snapshots, 5.425 s.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` — 0 diagnostics.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json` — 0 diagnostics.
- `npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json` — 0 diagnostics.
- `npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.spec.json` — 0 diagnostics.
- `npx eslint apps/ptah-electron/src/di/codex-lane-composition.ts apps/ptah-electron/src/di/codex-lane-composition.spec.ts apps/ptah-electron/src/di/codex-runtime-composition.ts libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.spec.ts` — 0 errors and 2 warnings in codex-runtime-composition.ts (preserve-caught-error at 435 and max-lines at 757).

The separate ptah_get_diagnostics attempt exceeded 1024 MB and checked no files. The four direct TypeScript checks completed. No live accounts, real keys or Electron launches were used. No CLI skill was required by the brief. No commit, push, nx or verify.

## Coordinator handoff

No further files or decisions requested. The dispatch hook relies on C4b's in-memory RuntimeContext behavior. Repeated fresh checks add App Server reads. The tests use synthetic accounts and exercise the composed hook directly. They do not measure live dispatch latency or guarantee an atomic lock against an external login change after admission.
