# TASK_2026_2400_bdea Batch 3

## Changes

- `apps/ptah-electron/src/activation/shutdown.ts:329` synchronously records host shutdown before teardown can interrupt chat sessions or reap agents. The shutdown handle is typed in `apps/ptah-electron/src/activation/boot-coordinator.ts:160` and captured in `apps/ptah-electron/src/activation/wire-runtime.ts:615`.
- `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:1839` delegates to `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts:871`, which records `host-shutdown` on each live registry record, including a record that has yet to publish its SDK query.
- `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/false-cancellation-guard.ts:181` retains the cause for the query lifetime. Lines 328 and 374 attribute live root Shape A results to shutdown. Lines 393 and 398 block new recovery and invalidate existing continuation admissions.
- `libs/backend/agent-sdk/src/lib/message-transform/user-message.transformer.ts:36` attaches shutdown attribution to the live tool-result block. Its renderer substitutes “The tool call stopped because the app was shutting down.” for the stock denial.
- `apps/ptah-electron/src/activation/shutdown.spec.ts:719` checks attribution before chat disposal and agent reap and verifies SQLite still closes after both. `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/false-cancellation-guard.spec.ts:50` checks classification and recovery suppression. Line 94 also covers queued admission veto. `libs/backend/agent-sdk/src/lib/message-transform/user-message.transformer.spec.ts:121` checks the displayed text.

## Behaviour kept

- Electron quit proceeds through the existing disposal order and time budgets. Attribution adds a synchronous step before teardown.
- #1655 classification still applies to queries without shutdown attribution, including explicit human Stop, permission denial and recoverable false cancellation.

## Deviations and follow-ups

- Supporting edits beyond the named shutdown and guard files are the shutdown-handle wiring, SDK adapter and registry bridge, and user-message renderer and regression spec listed above. All serve C14.
- Attribution lives on the active query and governs the live Ptah stream. The SDK owns its internal model requests and persisted transcripts. A live Electron quit during a running tool and any subsequent SDK resume were outside the focused test run.

## Verification

Electron Jest passed all 36 tests in one suite, exit 0. The first run of this command failed at compile time because the renderer attribution expected its narrower local tool-result type. The final run passed after narrowing the attribution API to the block identity fields.

```powershell
npx.cmd jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/activation/shutdown.spec.ts
```

SDK Jest passed all 38 tests across two suites, exit 0. Node emitted an ES module loader warning for the Jest config.

```powershell
npx.cmd jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/false-cancellation-guard.spec.ts libs/backend/agent-sdk/src/lib/message-transform/user-message.transformer.spec.ts
```

The SDK library type check exited 0.

```powershell
npx.cmd tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
```
