# Round three fixes for Copilot ACP

## Findings

1. **Check again revalidates installation.** The Electron refresh (`apps/ptah-electron/src/di/provider-session-composition.ts:560`) requests fresh detection from inside its shared flight. Named detection (`libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts:450`) uses the active probe or reruns the adapter so PATH and the binary are checked again. Electron regression (`apps/ptah-electron/src/di/provider-session-composition.spec.ts:208`) warms the cache, removes Copilot from PATH, and verifies the next refresh reports it uninstalled without opening another ACP session.
2. **Invalidation preserves live Copilot version probes.** The detection service (`libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts:356`) records the cache generation on each probe. A newer Copilot attempt waits for the earlier physical probe and then starts or joins a current probe. Stale results cannot populate the cache. Other adapters retain the existing stale-scan recovery behavior. The Electron spec (`apps/ptah-electron/src/di/provider-session-composition.spec.ts:258`) holds an injected version child across invalidation and checks that the next child starts only after release. The detection spec (`libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.spec.ts:490`) exercises the scan path.
3. **Windows orphan cleanup is part of teardown.** Platform core (`libs/backend/platform-core/src/utils/windows-orphan-cleanup.ts:29`) returns the asynchronous sweep promise. The spawner (`libs/backend/agent-sdk/src/lib/helpers/off-thread-process-spawner.ts:537`) and its inline path expose that promise once the leader exits. The ACP transport (`libs/backend/acp-runtime/src/lib/acp-process-transport.ts:585`) waits for exit, the explicit reaper and the sweep. The ACP regression (`libs/backend/acp-runtime/src/lib/acp-process-transport.spec.ts:273`) holds the sweep after stdin close synchronously exits the leader and verifies teardown stays pending.
4. **Failed termination releases the refresh once recovery is exhausted.** The shared termination helper (`libs/backend/platform-core/src/utils/terminate-process-handle.ts:24`) logs the reaper callback, waits briefly for exit, then issues a handle-backed SIGKILL with a bounded wait for confirmation. A surviving child produces `ProcessTerminationError` and an exit promise. The ACP transport keeps its lifecycle listeners, and the version detector (`libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts:402`) retains the version flight until the child exits. The worker (`libs/backend/agent-sdk/src/lib/helpers/off-thread-process-spawner-source.ts:210`) reports kill delivery errors without treating them as terminal process errors. ACP (`libs/backend/acp-runtime/src/lib/acp-process-transport.spec.ts:306`), version (`libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.spec.ts:1197`), detection ownership (`libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.spec.ts:606`), worker (`libs/backend/agent-sdk/src/lib/helpers/off-thread-process-spawner.spec.ts:389`), and Electron retry (`apps/ptah-electron/src/di/provider-session-composition.spec.ts:360`) regressions cover the paths.

## Verification

| Command | Result |
| --- | --- |
| `npx.cmd tsc --noEmit --project libs/backend/acp-runtime/tsconfig.lib.json` | Exit 0 |
| `npx.cmd tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` | Exit 0 |
| `npx.cmd tsc --noEmit --project libs/backend/platform-core/tsconfig.lib.json` | Exit 0 |
| `npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` | Exit 0 |
| `npx.cmd tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json` | Exit 0 |
| `npx.cmd tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json` | Exit 0 |
| `npx.cmd tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` | Exit 0 |
| `npx.cmd tsc --noEmit --project apps/ptah-extension-webview/tsconfig.app.json` | Exit 0 |

| `npx.cmd jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/provider-session-composition.spec.ts` | Exit 0. 19 passed. |
| `npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.spec.ts` | Exit 0. 157 passed. |
| `npx.cmd jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/acp-process-transport.spec.ts` | Exit 0. 15 passed. |
| `npx.cmd jest --config libs/backend/platform-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-core/src/utils/windows-orphan-cleanup.spec.ts` | Exit 0. 2 passed. |
| `npx.cmd jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/off-thread-process-spawner.spec.ts` | Exit 0. 85 passed. |
| `npx.cmd eslint apps/ptah-electron/src/di/provider-session-composition.ts apps/ptah-electron/src/di/provider-session-composition.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.ts libs/backend/acp-runtime/src/lib/acp-process-transport.ts libs/backend/acp-runtime/src/lib/acp-process-transport.spec.ts libs/backend/agent-sdk/src/lib/helpers/off-thread-process-spawner.ts libs/backend/agent-sdk/src/lib/helpers/off-thread-process-spawner.spec.ts libs/backend/agent-sdk/src/lib/helpers/off-thread-process-spawner-source.ts libs/backend/platform-core/src/index.ts libs/backend/platform-core/src/interfaces/process-spawner.interface.ts libs/backend/platform-core/src/utils/windows-orphan-cleanup.ts libs/backend/platform-core/src/utils/windows-orphan-cleanup.spec.ts libs/backend/platform-core/src/utils/terminate-process-handle.ts` | Exit 0. Zero errors and one `max-lines` warning in the spawner. ESLint skipped `@nx/enforce-module-boundaries` because no cached project graph was available. |
| `git diff --check` | Exit 0. |

The first library pass found three CLI regressions and two spawner regressions. The CLI rerun passed after restoring early error handling for the best-effort probe and preserving the stale-scan recovery policy for peers. The spawner rerun passed after restoring the existing host-initiated kill policy. The final focused Jest total was 278 tests. Windows failure and delayed sweep timing were exercised with injected processes, timers, and taskkill callbacks.

Import boundaries were reviewed manually. Cross-project imports use the existing public entry points, and the termination helper adds no Electron or renderer dependency.

## Changed files

- `apps/ptah-electron/src/di/provider-session-composition.ts`
- `apps/ptah-electron/src/di/provider-session-composition.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.ts`
- `libs/backend/acp-runtime/src/lib/acp-process-transport.ts`
- `libs/backend/acp-runtime/src/lib/acp-process-transport.spec.ts`
- `libs/backend/agent-sdk/src/lib/helpers/off-thread-process-spawner.ts`
- `libs/backend/agent-sdk/src/lib/helpers/off-thread-process-spawner.spec.ts`
- `libs/backend/agent-sdk/src/lib/helpers/off-thread-process-spawner-source.ts`
- `libs/backend/platform-core/src/index.ts`
- `libs/backend/platform-core/src/interfaces/process-spawner.interface.ts`
- `libs/backend/platform-core/src/utils/windows-orphan-cleanup.ts`
- `libs/backend/platform-core/src/utils/windows-orphan-cleanup.spec.ts`
- `libs/backend/platform-core/src/utils/terminate-process-handle.ts`
- `.ptah/specs/TASK_2026_2354_c0a1/fix-final-3-report.md`

Ptah source reads and dependency lookups were available. The dependency graph reported partial coverage, so Git and PowerShell supplemented the inspection. No callable matching CLI skill loader was available. The frozen Electron builder configuration has no diff.
