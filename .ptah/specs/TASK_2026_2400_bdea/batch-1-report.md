# TASK_2026_2400_bdea Batch 1

## Changes

| Inventory row | Implementation |
| --- | --- |
| C02 | `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:2247` now takes ordinary continue text through the send path without stop-intent inference, interrupt, or prompt-excerpt logging. |
| C08 | `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts:1014` refuses busy slash relaunches with a retry message. Quiet replacement uses token-matched teardown, preserves the handoff work check, and checks for a reopened record before launching. The router keeps explicit `/clear` immediate at `libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.service.ts:260` and removes raw slash arguments from relaunch logs at lines 296 and 545. |
| C09 | `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:450` and `:960` refresh config and mark live records stale. Token-bound retirement at `:1064` waits for quiet. `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-control.service.ts:368` rechecks ownership and busy state synchronously, skips SDK interrupt for quiet retirement at `:476`, and removes the old query before revoking its tab MCP subject at `:463`. Default-scope auth saves use the same path through `libs/backend/rpc-handlers/src/lib/handlers/auth/connection-settings-methods.ts:136`. |
| C10 | `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:408` selects workspaces for a non-active provider key change. `:1033` applies a workspace-scoped change and marks only that workspace's query records stale. The workspace auth RPC calls it at `libs/backend/rpc-handlers/src/lib/handlers/auth/connection-settings-methods.ts:129`. |
| I02 and pump | `libs/backend/agent-sdk/src/lib/helpers/subagent-message-dispatcher.ts:202` sends the budget notice with coordinator origin and `priority: 'later'`. `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.ts:288` stamps automatic yields after continuation merging. Human inputs retain the SDK default. |

The shared primitive combines the pump claim, the cancellation guard's root activity and CLI session state. The query observer tracks `session_state_changed`, the owning result releases quiet waiters, and retirement wakes outstanding waiters. Child results do not release the root. The relevant sites are `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/root-quiet.ts:5`, `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/false-cancellation-guard.ts:257`, `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.ts:2025`, `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts:615`, `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-registry.service.ts:563` and `:820`, and `libs/backend/agent-sdk/src/lib/helpers/stream-transformer.ts:692`.

Automatic lifecycle logs carry origin, session ID and disposition. A deferred stale query logs `queued-for-quiet` once and logs `retired` on completed retirement. A refused slash logs `refused-busy`. These diagnostics omit message content.

## Behaviour kept

- Human Stop, Send Now, UI subagent Stop, tab close, explicit `/clear` and explicit sign-out retain their existing control routes and immediate dispatch.
- #1655 cancellation classification and continuation admission remain in place. Interrupted results retain their existing correlation and do not settle a successor prompt.
- #1656 keeps its synchronous handoff blocker before query replacement.
- The pump still owns prompt IDs and delivery receipts. Dispatcher pushes remain serialized and bounded, with one stream submission per accepted send.

## Tests

SDK final run passed 680 tests in 10 suites, with zero failures. Jest emitted an open-handle warning and exited with code 0.

```powershell
npx.cmd jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath `
  libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-control.service.spec.ts `
  libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.spec.ts `
  libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.spec.ts `
  libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/false-cancellation-guard.spec.ts `
  libs/backend/agent-sdk/src/lib/helpers/subagent-message-dispatcher.spec.ts `
  libs/backend/agent-sdk/src/lib/sdk-agent-adapter.spec.ts `
  libs/backend/agent-sdk/src/lib/helpers/stream-transformer.spec.ts `
  libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-registry.service.spec.ts `
  libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.slash-persistence.spec.ts `
  libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.spec.ts
```

RPC focused run passed 111 tests in five suites, with zero failures.

```powershell
npx.cmd jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath `
  libs/backend/rpc-handlers/src/lib/chat/session/chat-session.follow-up-queue.spec.ts `
  libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.accounts.spec.ts `
  libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.idle-coalesce.spec.ts `
  libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.native.spec.ts `
  libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.provider-session.spec.ts
```

SDK library type check exited with code 0.

```powershell
npx.cmd tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
```

Intermediate runs exposed test fixture type errors and pre-change expectations of config disposal. The final runs include those corrections. Verification stayed within the focused Windows commands above.

## Deviations from plan-review

- C08 uses the plan's busy refusal option. The RPC releases its session intent promptly and the user can retry once the root is quiet.
- Reconfiguring the legacy shared auth strategy can close its loopback translation proxy. When query records still own that endpoint, the settings save and isolated workspace profiles proceed while shared auth reconfiguration waits for those records to retire. A new launch that needs the shared endpoint receives a retry message during that interval. The safeguard is at `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:977`.

## Exports Batch 2 should use

Import `isRootBusy(record)` and `whenRootQuiet(record, token)` from `@ptah-extension/agent-sdk`, exported at `libs/backend/agent-sdk/src/index.ts:326`. Capture the record and token, await a boundary if busy, and re-resolve the registry owner and recheck `isRootBusy` synchronously before a side effect. Repeat the wait if the same record is still busy. A wake can mean the query retired or another turn began.

## Follow-ups

- Run the plan's live Electron trial with a 30–40 second Bash tool and an automatic send. Check tool completion, the root result, a separate next turn and absence of `detachedToolCall`. Live Electron behavior was outside this verification run.
- Apply the exported predicate and wait to the Batch 2 runtime paths. Electron shutdown remains in Batch 3.

WROTE: C:\projects\PtahCode\.claude-worktrees\phantom-cancellation-trigger\.ptah\specs\TASK_2026_2400_bdea\batch-1-report.md
Verdict: Batch 1 implemented and focused checks passed. Live Electron validation remains pending.

