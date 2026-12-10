# B15 (#1715) lane report

Branch `refactor/provider-env-scoping-pr3b3`. All implementation changes are uncommitted.

## Lane edits

- `libs/shared/src/lib/providers/redact-resolved-env.ts` accepts the existing `AuthEnv` interface alongside a read-only string dictionary. Both inputs use the same presence and host redaction logic.
- `libs/backend/auth-providers/src/lib/auth/ambient-deletion.e2e.spec.ts` collects logger calls as arrays of unknown arguments and narrows errors before formatting. The regression checks the configured key and full gateway URL against all four captured log levels and requires the AuthManager summary.
- No configure-path credential or full gateway URL leak appeared in the exercised fixture. The two auth suites passed all 83 tests.

## Verification

Commands ran sequentially from the worktree root. Logs are under `.ptah/tmp/`. The separate D-029 MCP delivery spec falls outside the requested file set.

1. **PASS · 2 suites, 83 tests** (`b15-0.log`)

   `npx.cmd jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/ambient-deletion.e2e.spec.ts libs/backend/auth-providers/src/lib/auth/auth-manager.spec.ts`

2. **PASS · 9 suites, 667 tests** (`b15-1.log`)

   `npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager-helpers.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.account-binding.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.guard.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.restore.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.spawn-effort.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.wait.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.workspace-scope.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.spec.ts`

3. **PASS · 12 suites, 877 tests** (`b15-2.log`)

   `npx.cmd jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.auto-compact-argv.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.betas.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.capabilities.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.cli-notice.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.golden.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.host-data.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.output-style.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ptah-ui-hint.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.session-env.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.subagent-ttl.spec.ts`

4. **PASS** (`b15-3.log`)

   `npx.cmd tsc --noEmit --project libs/shared/tsconfig.lib.json`

5. **PASS** (`b15-4.log`)

   `npx.cmd tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json`

6. **PASS** (`b15-5.log`)

   `npx.cmd tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json`

7. **PASS** (`b15-6.log`)

   `npx.cmd tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json`

8. **FAIL · exit 134, Node default heap exhausted** (`b15-7.log`)

   `npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json`

9. **PASS · 0 errors, 8 warnings** (`b15-8.log`)

   `npx.cmd eslint apps/ptah-electron/src/services/diagnostics/log-redaction.spec.ts apps/ptah-electron/src/services/diagnostics/log-redaction.ts libs/backend/agent-sdk/src/index.ts libs/backend/agent-sdk/src/lib/helpers/compose-child-env.spec.ts libs/backend/agent-sdk/src/lib/helpers/compose-child-env.ts libs/backend/agent-sdk/src/lib/helpers/off-thread-process-spawner.spec.ts libs/backend/agent-sdk/src/lib/helpers/off-thread-process-spawner.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts libs/backend/agent-sdk/src/lib/permission/permission-description.ts libs/backend/auth-providers/src/lib/auth/ambient-deletion.e2e.spec.ts libs/backend/auth-providers/src/lib/auth/auth-manager.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts libs/shared/src/lib/providers/index.ts libs/backend/agent-sdk/src/lib/permission/permission-description.spec.ts libs/shared/src/lib/providers/redact-resolved-env.spec.ts libs/shared/src/lib/providers/redact-resolved-env.ts`

10. **PASS** (`b15-7-retry.log`). Retried `npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` with `--max-old-space-size=8192` appended to the process-local `NODE_OPTIONS`.

All requested checks passed on completion. No mock or production logger changes were needed in this pass.

Inspection used Ptah for branch, status, diff statistics, contract, lane rules, source, dependency and file lookup. Two initial inspection options were rejected and corrected. Dependency indexing was still building. PowerShell created the log directory and extracted summaries using `Get-Content` and `Select-String` because Ptah classified the UTF-16 logs as binary.
