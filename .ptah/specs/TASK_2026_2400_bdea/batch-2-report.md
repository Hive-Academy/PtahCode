# TASK_2026_2400_bdea Batch 2

| Inventory row | Implementation |
| --- | --- |
| C03 | `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:1623` routes busy parent steer through `sendMessageToSession`, with peer origin and the existing queued-delivery effect. Batch 1's pump stamps peer sends with SDK priority `'later'`. The busy check includes native SDK root activity. |
| L01 | `libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-delivery-planner.ts:51` refuses Claude interrupt-resume in preview and admission. `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-message-router.service.ts:370` guards the dispatch path even with loss confirmation and covers Claude-backed handles. `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-reporting-contract.ts:46` directs callers to the supported delivery behavior. |
| C05 | `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:1360` waits before tearing down a canceled late startup. Lines 1860 and 1909 capture the record and token for an agent-issued stop, wait on the owning boundary, and recheck ownership and activity before quiet-only teardown. Known live background work blocks the stop. A legacy active adapter with no proven idle phase receives a refusal. Canceled startups with an unconfirmed stop keep the live child and its worktree. |
| C15 | `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:4106` rechecks the child predecessor's owner, root activity and #1656 live-work inventory. The root boundary wakes retirement without bypassing the live-work check. The fallback at line 4176 uses the same automatic stop path. `libs/backend/cli-agent-runtime/src/lib/session-children/session-handoff.service.ts:1386` applies the corresponding wait and recheck to standalone handoff acknowledgements. |
| L03 | `libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-runner.ts:404` tracks native Claude turn activity. `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:4095` and `:4867` defer idle release and TTL expiry before process or record cleanup. A cold resume refuses while that root is active at line 4129. |

Deferred or refused automatic actions report origin, session ID and disposition without message bodies. Polling the same busy release preserves the first diagnostic.

## Behaviour kept

- Human Stop, Send Now, UI subagent Stop, tab close, explicit `/clear` and sign-out retain their immediate routes. Host disposal remains on the existing shutdown path.
- Child owner checks, handoff following, queued-start cancellation, branch, worktree and transcript retention remain in place. #1656 live-work checks continue to protect predecessor retirement.
- Existing Claude steering remains available where supported. Other provider lanes retain their existing delivery and reclamation behavior. The shared runtime hooks are optional.

## Edits outside cli-agent-runtime

- `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts:826` exposes the existing quiet-only teardown option through the lifecycle manager. `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/root-quiet.ts:5` accepts the activity fields used by both a registry record and a Claude lane. These additions reuse the Batch 1 implementation.
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/session-tools.ts:104` and `:150` correct the public MCP descriptions for busy steer and agent stop.

## Verification

Runtime Jest passed 1,363 tests across 10 suites (exit 0).

```powershell
npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath `
  libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts `
  libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.succession.spec.ts `
  libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.start-guard.spec.ts `
  libs/backend/cli-agent-runtime/src/lib/session-children/session-handoff.service.spec.ts `
  libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-runner.spec.ts `
  libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-message-router.service.spec.ts `
  libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts `
  libs/backend/cli-agent-runtime/src/lib/ptah-cli/helpers/ptah-cli-stream-loop.service.spec.ts `
  libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-delivery-planner.spec.ts `
  libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-message-coordinator.service.spec.ts
```

MCP tool and contract Jest passed 206 tests across two suites (exit 0).

```powershell
npx.cmd jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath `
  libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/session-tools.spec.ts `
  libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-contract.sweep.spec.ts
```

Both library type checks passed (exit 0).

```powershell
undefined
undefined
```

The handoff suite passed all 96 tests after simplifying its wait fixture (exit 0).

```powershell
npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/session-children/session-handoff.service.spec.ts
```

ESLint exited 0 with zero errors and 30 existing warnings for file length and existing code patterns.

```powershell
npx.cmd eslint `
  libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-runner.spec.ts `
  libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-runner.ts `
  libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-message-router.service.spec.ts `
  libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-message-router.service.ts `
  libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts `
  libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts `
  libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.interface.ts `
  libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-reporting-contract.ts `
  libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-delivery-planner.spec.ts `
  libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-delivery-planner.ts `
  libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-message-coordinator.service.ts `
  libs/backend/cli-agent-runtime/src/lib/ptah-cli/helpers/ptah-cli-stream-loop.service.ts `
  libs/backend/cli-agent-runtime/src/lib/session-children/session-handoff.service.spec.ts `
  libs/backend/cli-agent-runtime/src/lib/session-children/session-handoff.service.ts `
  libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts `
  libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts `
  libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.start-guard.spec.ts `
  libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.succession.spec.ts `
  libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts `
  libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/root-quiet.ts `
  libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/session-tools.ts
```

The earlier eight-suite Jest iterations exposed fixture timing and an outdated diagnostics assertion. Those cases passed in the final runtime and handoff runs. No Nx or workspace verification targets ran.

## Deviations and follow-ups

- L01 uses the refusal option. L03 retries at the existing idle and TTL intervals.
- Live Electron validation remains pending. Exercise the automatic paths during a 30 to 40 second Bash and confirm tool completion, then check the separate next turn and absence of `detachedToolCall` for the automatic send.
- Electron shutdown is Batch 3.
