# Review fixes for TASK_2026_2394_6a2a

## Findings

| Finding | Disposition | Evidence |
| --- | --- | --- |
| B1 | Not valid. The contract checks names matching its host-source pattern. `chat:permission-close` does not match, and the unchanged contract passed all five tests. The baseline header requires a Gate 2 exception for an edit. | `libs/shared/src/lib/types/rpc/host-source-registry.contract.spec.ts:17`, `host-source-registry.baseline.ts:4` |
| M1 | Fixed. Host recovery permits 10 deliveries per session per rolling hour. A fourth consecutive attempt for the same cause and tool signature is blocked after three recoveries, and a successful tool result clears the streak. The first blocked attempt logs one structured record and publishes one chat message. Aborted callback signals and missing decisions no longer establish host cause by themselves. | `false-cancellation-guard.ts:18`, `false-cancellation-guard.ts:462`, `session-query-executor.service.ts:1896`, `session-lifecycle-manager.ts:514` |
| M2 | Fixed. VS Code drops and logs malformed SDK answers without invoking the SDK or legacy MCP resolver. Electron already drops them. Valid dedicated closures retain host attribution. The request keeps its existing deadline. | `webview-message-handler.service.ts:459`, `ipc-bridge.ts:708` |
| M3 | Fixed at the Ptah queue boundary. Parallel cancellations generate a single correction. The pump merges it with a queued host prompt regardless of enqueue order, or yields it on the SDK task-notification queue after a native notice. A human message or steer invalidates the correction. Host delivery uses the host backstop. | `false-cancellation-guard.ts:380`, `session-stream-pump.service.ts:238`, `session-stream-pump.service.spec.ts:155`, `subagent-message-dispatcher.ts:176` |
| M4 | Fixed. Explicit stop and steering causes veto recovery. Only `internal-abort` establishes accidental interrupt provenance. `runtime-cap` is non-recoverable. A scoped search of the primary checkout found outcome definitions and labels but no runtime-cap stop producer. | `false-cancellation-guard.ts:179`, `false-cancellation-guard.spec.ts:229` |
| m1 | Fixed. A permission signal abort gets neutral closure text. The executor also neutralizes a host closure when it settles during a recorded stop. | `sdk-permission-handler.ts:1634`, `session-query-executor.service.ts:1892` |
| m2 | Fixed. The SDK already warned on unknown IDs. The warning now identifies late replies with request ID only, and both bridges skip the processed-answer log when the SDK rejects a late reply. | `sdk-permission-handler.ts:1655`, `webview-message-handler.service.ts:493`, `ipc-bridge.ts:784` |
| m3 | Fixed. Human deny and host-close diagnostics record the reason length. The actual reason is still passed to the SDK for a human denial. | `sdk-permission-handler.ts:1603`, `:1620`, `:1644` |

## Changes

- Added recovery admission checks and tests for the rolling hourly cap, repeat streak, successful-tool reset, and deliberate stop causes.
- Added ordering tests for two Shape A tool results followed by a host notification and for human takeover. Covered direct subagent steering, which uses SDK input outside the pump.
- Aligned permission answer validation and added regression coverage for stop wording and a late human reply.

## Tests

All checks ran individually through the repository's verification lock. Logs are in `.ptah/tmp/`.

- Jest command: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`.
- TypeScript command: `npx tsc --noEmit --project <project>/tsconfig.lib.json` for agent-sdk and vscode-core. Electron uses `apps/ptah-electron/tsconfig.app.json`.
- ESLint command: `npx eslint <14 TypeScript files edited in this round>`. Exit 0, 0 errors and 43 warnings. See `fc3-eslint-final.log`.

| Project and specs | Suites | Jest passed | Jest failed | Jest log | TypeScript |
| --- | ---: | ---: | ---: | --- | --- |
| Shared registry contract | 1 | 5 | 0 | `fc3-jest-shared.log` | Contract-only check, shared sources had no edits in this round |
| agent-sdk guard, stream pump, executor, permission handler and subagent dispatcher | 5 | 289 | 0 | `fc3-jest-agent-sdk-final.log` | Passed, `fc3-tsc-agent-sdk-final.log` |
| vscode-core permission bridge | 1 | 4 | 0 | `fc3-jest-vscode-core-retry.log` | Passed, `fc3-tsc-vscode-core-retry.log` |
| Electron permission IPC bridge | 1 | 25 | 0 | `fc3-jest-ptah-electron-retry.log` | Passed, `fc3-tsc-ptah-electron-retry.log` |
| **Total** | **8** | **323** | **0** | | |

- The initial Jest runs found two SDK type errors, and the first agent-sdk retry had one failed assertion (a fixture erased message origin and content) and one spec compilation failure (incomplete SDK event fixture). The updated fixtures and source passed on the final runs. The initial agent-sdk and Electron TypeScript logs also record the corrected WebviewManager type import and missing session-ID fallback.
- The first `ptah_get_diagnostics` call reached its 45-second wait limit. The final scoped call for the agent-sdk sources returned 0 errors and 0 warnings. See `fc3-diagnostics-final.log`.

## Decisions

- Kept the dedicated closure message. The alternatives were expanding the frozen baseline or sharing the human answer envelope. The contract excludes this message and the dedicated envelope preserves the host-controlled closure path. Reversible.
- Used a per-session rolling history and a cause plus canonical tool-name/input signature for repeat detection. Counting tool-use IDs would reset on retry. The rolling cap also covers results whose tool signature is unavailable. The signature digest and tool arguments are absent from diagnostics. Reversible and process-local.
- Merged corrections into host prompts that Ptah owns and used the SDK task-notification delivery mode for native notices. The SDK owns the latter prompt, so Ptah can queue beside it without preempting. Actual provider folding is outside the pump's observable boundary. Reversible.
- Preserved the normal permission deadline policy. Existing untimed live prompts can still be answered again or closed through their normal lifecycle. A schema error supplies no trustworthy human decision.

## Follow-ups

- The focused specs verify Ptah's merge and SDK input ordering. They do not verify the real SDK's batching when it has already sent the native notification's model request. That native case can receive the correction as the next SDK generation. The live Electron incident timing was outside the requested focused checks, so same-generation folding for an SDK-owned notification remains unverified.
- `ptah_inspect` rejected the primary checkout root as outside the open workspace. A scoped native search checked the runtime-cap producers there.

