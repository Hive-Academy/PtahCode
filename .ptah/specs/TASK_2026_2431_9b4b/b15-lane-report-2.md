# B15 independent-review follow-up

Branch `refactor/provider-env-scoping-pr3b3`. Changes remain in the worktree.

## Findings

1. Electron logs and permission commands now use the shared `redactProviderEnvAssignments`. It consumes single- and double-quoted values, preserves the quotes, and retains only the host for a valid base URL.
2. Unquoted values extend to whitespace, including query strings and punctuation. Assignment separators allow only horizontal whitespace. JSON string fields consume escaped quotes and decode the value before extracting the host. Electron regressions cover both quote styles, a Windows path with spaces, query and fragment punctuation, escaped JSON quotes, and a newline after the separator. The existing tier-model readability case passes.
3. `redactEnvValues` includes config-location values and scrubs complete JSON-escaped and Node hex-escaped control-character values. Ordinary short printable fragments retain the minimum-length threshold. Shared tests exercise short fragments on both sides of a null byte and an exposed config path.
4. The CLI process manager identifies each CLI's lane base and says the child can set its own route. A process-local set in `compose-child-env.ts` records only scope and redacted host. The SDK exports the reporting guard and test reset. Tests distinguish repeated notices, different scopes and different hosts.
5. Chat and one-shot callers use the same guard with distinct scopes. Environment composition still carries the original route.
6. Permission input redacts assignments in command text and preserves the security warning. The Bash description also redacts before truncating. The permission regression checks the rendered command and warning together.
7. Inline spawn errors are scrubbed at the synchronous throw and asynchronous forwarding sites. Writable errors retain their identity. If an assignment fails, a sanitized copy preserves the spawn classification fields. A frozen-error listener regression checks the forwarded message, stack and code.

## Verification

Commands below ran sequentially from the worktree root. Logs use `.ptah/tmp/b15-review-<index>.log` and `-retry.log` on reruns. The first SDK/CLI test runs and auth/SDK type-checks caught an environment parameter on the worker constructor instead of the inline constructor. The parameter was moved and those checks were repeated. Electron used `NODE_OPTIONS=--max-old-space-size=8192`. A Node inspection of synthetic control characters confirmed the uppercase hex escape convention.

0. `npx.cmd jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/redact-resolved-env.spec.ts`

1. `npx.cmd jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/services/diagnostics/log-redaction.spec.ts`

2. `npx.cmd jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/off-thread-process-spawner.spec.ts -t "spawn failure"`

3. `npx.cmd jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/permission/permission-description.spec.ts libs/backend/agent-sdk/src/lib/helpers/compose-child-env.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.auto-compact-argv.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.betas.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.capabilities.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.cli-notice.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.golden.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.host-data.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.output-style.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ptah-ui-hint.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.session-env.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.subagent-ttl.spec.ts`

4. `npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager-helpers.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.account-binding.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.guard.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.restore.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.spawn-effort.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.wait.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.workspace-scope.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.spec.ts`

5. `npx.cmd tsc --noEmit --project libs/shared/tsconfig.lib.json`

6. `npx.cmd tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json`

7. `npx.cmd tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json`

8. `npx.cmd tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json`

9. `npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json`

10. `npx.cmd eslint apps/ptah-electron/src/services/diagnostics/log-redaction.spec.ts apps/ptah-electron/src/services/diagnostics/log-redaction.ts libs/backend/agent-sdk/src/index.ts libs/backend/agent-sdk/src/lib/helpers/compose-child-env.spec.ts libs/backend/agent-sdk/src/lib/helpers/compose-child-env.ts libs/backend/agent-sdk/src/lib/helpers/off-thread-process-spawner.spec.ts libs/backend/agent-sdk/src/lib/helpers/off-thread-process-spawner.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts libs/backend/agent-sdk/src/lib/permission/permission-description.ts libs/backend/auth-providers/src/lib/auth/ambient-deletion.e2e.spec.ts libs/backend/auth-providers/src/lib/auth/auth-manager.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts libs/shared/src/lib/providers/index.ts libs/backend/agent-sdk/src/lib/permission/permission-description.spec.ts libs/shared/src/lib/providers/redact-resolved-env.spec.ts libs/shared/src/lib/providers/redact-resolved-env.ts`

| Index | Initial exit | Final result |
| --- | --- | --- |
| 0 shared | 0 | 16 tests passed |
| 1 Electron | 0 | 18 tests passed |
| 2 spawn failure | 1 | Retry passed all 4 selected tests. The requested name filter skipped 84. |
| 3 SDK | 1 | Retry passed 907 tests across 14 suites |
| 4 CLI runtime | 1 | Retry passed 667 tests across 9 suites |
| 5 shared types | 0 | Passed |
| 6 auth types | 2 | Retry passed |
| 7 SDK types | 2 | Retry passed |
| 8 CLI runtime types | 0 | Passed |
| 9 Electron types | 0 | Passed |
| 10 ESLint | 0 | 0 errors and 7 warnings across 18 changed TypeScript files |

All requested checks passed. ESLint reported file-length, explicit-any and empty-function warnings. Its module-boundaries rule skipped because there was no cached Nx project graph.
