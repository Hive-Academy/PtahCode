# G7a · TASK_2026_2443_4054 · GitHub #1732

## Result

Gemini API chat now carries the acquired process's opaque owner and the ledger's resolved billing mode into the existing usage sink. Pricing uses the shared model aliases, effort fallback, cache classes and context. Contributions keep model and catalog version, separate reported authority from covered value, and write explicit model and total cost bases before provider canonicalization. Missing billing stays unknown. Missing rates retain unpriced usage and partial totals. Replays keep their event key and restored ledgers advance revisions.

Electron registers the launch owner under the chat session ID on Gemini API open. The composition test uses the production credential resolver and checks the exact key, provider and credential kind used by G7d. Antigravity CLI opens and role runs never resolve a credential owner.

The coordinator extended the write set in message e0841f91-d53a-4153-91c1-218fea075f2e to include the background runner, its spec and the agent-sdk exports. Completed prompts, including corrections, provide one usage callback each with terminal fallback. The existing progress observer remains separate. Electron uses the same ledger and persistence path for Gemini and Antigravity roles. It uses the job ID for session and run identity and numbers observed prompts within the job. Completed prompts remain attributable if later validation fails. No usage is invented for missing evidence or cancellation.

## Files changed

- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.ts`
- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.ts`
- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-turn-stream.ts`
- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.spec.ts`
- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.spec.ts`
- `apps/ptah-electron/src/di/provider-session-composition.ts`
- `apps/ptah-electron/src/di/provider-session-composition.spec.ts`
- `libs/shared/src/lib/utils/pricing.utils.ts`
- `libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.ts`
- `libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.spec.ts`
- `libs/backend/agent-sdk/src/index.ts`
- `.ptah/specs/TASK_2026_2443_4054/report-G7a.md`

## Focused checks

- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.spec.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.spec.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.spec.ts` — exit 0, 3 suites, 165/165 passed, 0 snapshots.
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/provider-session-composition.spec.ts` — exit 0, 1 suite, 39/39 passed, 0 snapshots.
- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.spec.ts` — exit 0, 1 suite, 60/60 passed, 0 snapshots.

Total 264 passing tests across 5 suites. Node printed an ES module config warning for the agent-sdk and cli-agent-runtime Jest invocations.

- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` — exit 0, no diagnostics.
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json` — exit 0, no diagnostics.
- `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` — exit 0, no diagnostics.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` — exit 0, no diagnostics.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json` — exit 0, no diagnostics.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` — exit 0, no diagnostics.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json` — exit 0, no diagnostics.

Initial agent-sdk run exited 1 with 92 passing ledger tests and TS4111 in the capture spec. Bracket indexing fixed it. The expanded run passed 164/164. After adding a sentinel rejection test, a rerun exited 1 with 164 passed and 1 failed because the adapter logger expected an Error. The final version provides a fixed Error without rejected input and passed 165/165.

- `npx eslint libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-turn-stream.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.spec.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.spec.ts apps/ptah-electron/src/di/provider-session-composition.ts apps/ptah-electron/src/di/provider-session-composition.spec.ts libs/shared/src/lib/utils/pricing.utils.ts libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.ts libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.spec.ts libs/backend/agent-sdk/src/index.ts` — exit 0, 0 errors, 2 max-lines warnings. Electron composition has 873 counted lines at 801:1. The agent-sdk barrel has 711 at 755:1. The limit is 700. Earlier split lint runs also exited 0 with the same two warnings in aggregate.
- Ptah get_diagnostics on all 11 TypeScript files exceeded its 1024 MB limit and left 11 unchecked. The focused compiler checks above succeeded, including repeat agent-sdk lib and spec checks after the final logging change.

## Open issues and scope

No known functional blocker. The two file-length warnings remain. The composition test checks the registration contract consumed by the snapshot service. It does not run the entire snapshot or persistence stack. The tests used fake ACP transports and sentinel credentials only. No live provider calls, commits, pushes, Nx or verification wrappers. The brief requires no skills. G7c and G8b files were left untouched.
