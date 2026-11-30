# CHANGES REQUIRED

## Major

1. Concurrent Check again calls can spawn multiple Copilot processes before the single-flight guard. `apps/ptah-electron/src/di/provider-session-composition.ts:295`, `:589`, `:598` call the adapter directly for each request, before sharing the ACP refresh. `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.ts:57` starts a separate `copilot --version` child for each detection. That work also sits outside the ten-second deadline. Use shared detection for status reads and coalesce the explicit check from detection through ACP cleanup. Test parallel requests with the real detection path or a counting spawner.
2. A timed-out ACP probe releases its single-flight slot before process cleanup settles. `apps/ptah-electron/src/di/provider-session-composition.ts:572`, `:599` clear the slot when the public deadline wins, while open or close can still be pending. `libs/backend/acp-runtime/src/lib/acp-process-transport.ts:357` sends the tree kill asynchronously, and `apps/ptah-electron/src/di/provider-session-composition.ts:620` disposes only the session pool. Keep the ten-second response deadline, but retain the slot until teardown settles. Track the probe with the binding so disposal aborts and joins it. Test a retry at the deadline with delayed child exit and disposal during initialize.
3. Production lanes still discard uncorrelated session usage, including idle notifications. Chat retains the latest evidence in `libs/backend/acp-runtime/src/lib/acp-event-hub.ts:36`, but the lane wires directly to the ACP runtime at `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.ts:279` and drops the event at `libs/backend/provider-session-contracts/src/lib/cli-segment-projector.ts:137`. Preserve the merged session snapshot at the lane boundary and expose it as session evidence. Keep the cumulative cost out of per-turn ledger totals. Exercise idle delivery and a late update during the next prompt through the lane path.

## Minor

1. Active Copilot proxy references remain in comments and fixtures. Examples include `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts:651`, `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts:1044`, `libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.spec.ts:365`, and `libs/backend/agent-sdk/src/lib/helpers/build-safe-env.spec.ts:36`. Update the comments and rename the fixtures for the active proxy provider they exercise. `tools/mcp-bench/questions/7910f34cf/references.json:3049` still references the deleted adapter. Mark the snapshot historical at its source or regenerate it if it is still live.

## Verified in source

- Plain ACP updates emit without a turn ID or paired token counters. The chat hub merges observed session fields and replays its latest snapshot. Prompt replies and correlated RPC errors carry turn usage independently of terminal status. Main chat consumes that usage from the terminal, and lanes project unsuccessful terminal usage to the existing outcome ledger. Both billing paths exclude cumulative session cost.
- The ACP refresh request supplies zero prompts and zero MCP attachments and cancels approval requests. An explicit auth error marks the CLI signed out, successful open marks it authenticated, and an inconclusive exchange maps to `authentication-deferred`. Ordinary status reads skip the ACP session refresh.
- Changed-file inspection found no new explicit `any`, unsafe non-null assertions, cross-library deep imports, or renderer Node/Electron imports. Public testing subpaths were included in the import review. The CLI exposed no callable review skill loader. Ptah reads and searches were supplemented with Git, PowerShell and rg for worktree metadata and broad reference checks.

## Focused checks

- Passed `npx.cmd tsc --noEmit --project` for the `platform-cli` and `cli-engine` library tsconfigs.
- Passed 91 tests in `acp-session-runtime.spec.ts` and `acp-provider-session-runtime.spec.ts`. Reviewed the checked-in ledger and Electron probe fixtures in source. No live Copilot or Electron session was started.
- Passed 73 tests in `connection-check.spec.ts` and `auth-rpc.handlers.check-connection.spec.ts`.
