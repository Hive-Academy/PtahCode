# CR1-B review handoff

## C1 — Fixed

- The reviewer claim was confirmed. The model write response recorded the receipt in `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:1219` (before the fix), while `noteModelUpdate` at the original line 607 ignored a later model notification once a receipt existed. The runner opts into strict model validation at `libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.ts:446`. At lines 137–151 it compares `confirmedModel()` with the pin, including the existing Antigravity base-model allowance.
- Changed `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:603` and `:2205`. The strict session records a later model report separately and withholds a conflicting receipt. Mode-only notifications preserve the last model report. A new authoritative model write can establish a new receipt. The existing notification window and ambiguity guard still control confirmation when a write returns only an ACK.
- Added a regression in `libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts:546`. It verifies receipt-only success, a later fallback after the ACK confirmation window, and the ordinary session’s receipt behavior. No files in `cli-agent-runtime` were edited. This covers reports processed before the runner reads the confirmation. The runner still makes a one-time admission comparison, and provider changes after that comparison are outside this fix.

## C2 — Fixed for frozen Setup launches

- The reviewer claim was confirmed. `libs/backend/auth-providers/src/lib/auth/background-target-resolver.ts:186` checks quota when freezing the SDK launch. The wizard passes `setupLaunch` to the orchestrator at `libs/backend/rpc-handlers/src/lib/handlers/wizard-generation-rpc.handlers.ts:1664`. `libs/backend/agent-generation/src/lib/services/orchestrator.service.ts:896–908` builds the shared config and line 940 starts the per-agent loop. With that config, `libs/backend/agent-generation/src/lib/services/content-generation.service.ts:398` and `:453–455` use the frozen snapshot. The original line 516 dispatched it without another quota check. `libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts:433–455` verifies SDK health and starts the query path.
- Changed `libs/backend/agent-generation/src/lib/services/content-generation.service.ts:509–530`. Each SDK launch dispatch calls the already-injected resolver’s `assertTargetDispatchable` with the frozen target. That method calls the provider quota gate at `libs/backend/auth-providers/src/lib/auth/background-target-resolver.ts:243–245`. Content generation converts the gate error to a `BackgroundRunError` with `cause: 'quota'`, the provider and the original `retryAfterMs`. The outer content handler propagates it in the result, and the orchestrator rethrows the typed error before rendering fallback at `orchestrator.service.ts:1234–1243`.
- Added a regression in `libs/backend/agent-generation/src/lib/services/content-generation.service.spec.ts:1188`. The first agent dispatches, then the same frozen launch encounters cooldown on its second call. The test checks that the second query never starts, the retry delay survives, and neither resolver reselects auth or model.
- Legacy callers that supply only `setupSnapshot` have no frozen `BackgroundRunTarget` on which to call this port. Their scope boundary is unchanged. If those callers need the same live recheck, expose a provider-only quota assertion on an injected resolver port in `agent-sdk`, delegate to `WorkspaceLlmResolver.assertBackgroundQuota(providerId)` in `auth-providers`, and call it with the snapshot provider before dispatch.

## C3 — Confirmed, out of scope

- `libs/backend/agent-generation/src/lib/services/wizard/multi-phase-analysis.service.ts:596` calls `markRunning` before the native validation at line 887. `libs/backend/agent-generation/src/lib/services/wizard/analysis-run-checkpoint.ts:260–268` calls `persist`, which writes via storage at lines 332–339. `libs/backend/agent-generation/src/lib/services/analysis-storage.service.ts:403–411` creates the directory and writes the manifest by name. The Electron adapter at `libs/backend/platform-electron/src/implementations/electron-file-system-provider.ts:42–45` uses recursive mkdir and ordinary path-based write. The CLI adapter does the same at `libs/backend/platform-cli/src/implementations/cli-file-system-provider.ts:44–47`. Neither write holds a verified parent directory or rejects links while opening the path. Once a component points outside the workspace, the write can precede the conflict check. A plain rename can instead be followed by recursive recreation at the original path.
- A preceding `lstat` or `realpath` check can reject a link already present at check time. A component can still be swapped after that check, so an earlier check leaves the reported race open. The required change is a contained write primitive in the platform filesystem port and its adapters. Anchor traversal at the verified workspace root, open or create each descendant relative to the verified parent without following links or Windows junctions, and reject unsafe destination types and multiply linked files before modifying the destination. Route native checkpoint manifest persistence through that primitive for every transition. The current filesystem port has no such write.
- No files or tests changed for C3. Confirmed by source inspection. No live filesystem swap was exercised.

## C9 — Fixed

- The reviewer claim was confirmed. `libs/backend/codex-runtime/src/lib/codex-runtime.ts:442–448` can schedule caller cancellation in `onContextOpened` while the final synchronous open check still passes. The inner open removes its abort listener in `finally` at line 513. The original line 327 then returned the opened context without another check.
- Changed `libs/backend/codex-runtime/src/lib/codex-runtime.ts:327–332`. The pending-open continuation checks the combined signal and runtime shutdown, awaits closure of the opened context on cancellation, and rejects with the existing `CodexRuntimeClosedError`. An uncancelled open returns the original context.
- Added a regression in `libs/backend/codex-runtime/src/lib/codex-runtime.spec.ts:438`. It queues caller cancellation in the open callback, checks that the process has closed before rejection, and verifies the same context ID can open again afterwards.

## Focused verification

The initial PowerShell command `npx jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts` could not start because PowerShell disabled `npx.ps1`. The Windows `npx.cmd` launcher ran the same checks.

Each new regression failed before its production change. The ACP spec initially ran on its own (45 passed, one failed), the content spec had 105 passed and one failed, and the Codex spec had 156 passed and one failed. The single ACP spec also passed all 46 tests after the first fix, before expanding the test to cover ordinary sessions. Final focused runs:

| Command | Result |
| --- | --- |
| `npx.cmd jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts libs/backend/acp-runtime/src/lib/acp-session-runtime-hardening.spec.ts` | 92 passed |
| `npx.cmd jest --config libs/backend/agent-generation/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-generation/src/lib/services/content-generation.service.spec.ts` | 106 passed |
| `npx.cmd jest --config libs/backend/codex-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/codex-runtime/src/lib/codex-runtime.spec.ts` | 157 passed |
| `npx.cmd tsc --noEmit --project libs/backend/acp-runtime/tsconfig.spec.json` | Passed |
| `npx.cmd tsc --noEmit --project libs/backend/agent-generation/tsconfig.spec.json` | Passed |
| `npx.cmd tsc --noEmit --project libs/backend/codex-runtime/tsconfig.spec.json` | Passed |
| `npx.cmd eslint libs/backend/acp-runtime/src/lib/acp-session-runtime.ts libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts libs/backend/agent-generation/src/lib/services/content-generation.service.ts libs/backend/agent-generation/src/lib/services/content-generation.service.spec.ts libs/backend/codex-runtime/src/lib/codex-runtime.ts libs/backend/codex-runtime/src/lib/codex-runtime.spec.ts` | Exit 0, 0 errors, 77 warnings outside the added lines |

No live provider or end-to-end runs were performed.
