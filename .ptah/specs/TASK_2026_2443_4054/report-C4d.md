# C4d • Codex lane and background execution

TASK_2026_2443_4054 • GitHub #1732 • D-12, D-71, D-74

## Changes

- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts` requires one of the two connection IDs and matching account evidence before opening. An unavailable probe, unknown account type or mismatch refuses the lane. ChatGPT quota checks only apply to ChatGPT. Live App Server billing, home, provider and process generation are checked before persistence, turn starts, steering and compaction. Displacement closes the context without deleting history. The existing resume checks and returned handle carry the confirmed profile identity.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.spec.ts` covers successful subscription and API lanes, missing or mismatched evidence, probe errors with a private sentinel, live displacement and cross-payer resume refusal.
- `libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.ts` admits both Codex connection IDs, rejects conflicting pins, passes the selected ID to readAccount and checks the opened identity before submission, including corrective turns.
- `libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.spec.ts` covers API admission through result attribution, pinned-provider refusal and stale home, payer or generation.
- `apps/ptah-electron/src/di/codex-runtime-composition.ts` probes the selected executable fresh, matches chatgpt or apiKey and calls the shared billingAuth.admit for the selected home and provider. The background scope forwards the live exit promise, identity, reported settings, model listing, events and close. It guards startTurn against changes during admission. The coordinator approved the extra wrapper fix in message 74449a4e-7f3b-4384-9f85-83fc3d0d1f78 after C2b dropped the exit receipt and caused the runner to report unreachable.
- `apps/ptah-electron/src/di/codex-runtime-composition.spec.ts` exercises the admission matrix and runs the real background runner with the Electron scope and a synthetic App Server session. It checks the original exit promise, successful completion and refusal after generation changes.

## Focused checks

Final runs were sequential. All seven commands exited 0.

- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.spec.ts` — 2 suites, 165 tests passed, 0 snapshots. Node warned about loading jest.config.ts as an ES module.
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/codex-runtime-composition.spec.ts` — 1 suite, 28 tests passed, 0 snapshots.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` — 0 diagnostics.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json` — 0 diagnostics.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` — 0 diagnostics.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json` — 0 diagnostics.
- `npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.ts libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.spec.ts apps/ptah-electron/src/di/codex-runtime-composition.ts apps/ptah-electron/src/di/codex-runtime-composition.spec.ts` — 0 errors, 3 warnings. Existing preserve-caught-error at codex-runtime-composition.ts line 435 and max-lines at lines 757 in that file (1244) and 758 in codex-app-server-lane.adapter.ts (1442).

The separate ptah_get_diagnostics attempt exceeded its 1024 MB limit and checked no files. The four focused TypeScript commands above completed. Earlier runtime Jest failures from a test syntax error, asynchronous turn timing and displacement classification were fixed before the final run.

## Coordinator handoff

C4c still owns the Electron and shared-host lane profile projection, fresh probe and shared home admission before each dispatch per D-74. Until hosts supply the confirmed ID, a family-only codex profile is refused. No fallback, key lookup, migration or credential write was added. No real accounts, live Electron or cross-host integration exercised. No commit, push, verify or Nx commands. The brief required no CLI skills.
