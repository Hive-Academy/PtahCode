# P1 merge with origin/main

Resolved and staged the 11 conflicted files, two related regression specs and a connection-card state fix in `fix/copilot-acp-official`. The merge is still in progress.

| File | Resolution |
| --- | --- |
| `apps/ptah-electron/src/di/provider-session-composition.spec.ts` | Combined the process and prewarm imports and both Jest mocks. Retained P1's Copilot refresh, deduplication, timeout and disposal tests. Used main's Antigravity test name and assertions, which verify that ACP owns sign-in and that the probe skips token refresh. |
| `apps/ptah-electron/src/di/provider-session-composition.ts` | Combined the quota-ledger and Antigravity prewarm imports. Retained Copilot's revision-guarded session-open auth updates and applied main's usage prewarm wrapper only to Antigravity. |
| `libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.spec.ts` | Dropped both proxy-specific test hunks, covering the retired GitHub Copilot strategy and proxy shutdown before a Codex switch. Retained the Codex behavior tests. |
| `libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.ts` | Mapped deferred auth to `authentication-deferred` for both provider-session profiles. |
| `libs/backend/rpc-handlers/src/lib/handlers/connection-check.ts` | Merged the documentation for ACP deferred auth and Copilot's bounded zero-prompt check. Removed the duplicate deferred check and retained P1's precedence for a pending Copilot install probe. |
| `libs/backend/rpc-handlers/src/lib/services/cli-model-list.service.spec.ts` | Removed the auth-service import, fixture, injection, and returned mock. Retained the App Server provenance case and the Copilot ACP catalog case. Dropped the obsolete detector fallback test because both official catalog sources are provider-reported. Switched the automatically merged empty-detector test from the retired Copilot auth mock to the editor model discovery API. |
| `libs/backend/rpc-handlers/src/lib/services/cli-model-list.service.ts` | Removed both alternatives for auth-service imports and injection and both private endpoint helper hunks. Kept main's Codex App Server catalog path and P1's editor-host discovery with official ACP catalog fallback for Copilot. |
| `libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.ts` | Used provider-neutral deferred copy and retained P1's status handling so a known signed-out state takes precedence over an older deferred check. |
| `libs/frontend/core/src/lib/services/providers-connection-setup.service.ts` | Kept the shared deferred message with the provider's sign-in hint and the Copilot install instruction for a missing binary. |
| `libs/frontend/onboarding/src/lib/ready/provider-panel.component.ts` | Selected the shared deferred readiness state for the provider-specific description. |
| `libs/frontend/onboarding/src/lib/ready/provider-readiness.derive.ts` | Returned the shared deferred state for both providers and removed the redundant view flag. The onboarding continuation gate accepts deferred readiness. |
| `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.check-connection.spec.ts` | Updated the Antigravity effective-route expectation to the shared deferred status. |
| `libs/frontend/onboarding/src/lib/ready/provider-readiness.derive.spec.ts` | Updated the Antigravity fixture to expect deferred readiness and the installed source. |
| `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.ts` | Removed main's automatically merged deferred-reason guard, which made P1's deferred result unreachable. A current deferred check now shows deferred sign-in while preserving the timestamp and more-specific-state rules. |

## Leftover audit

Used tracked-tree `git grep` for Copilot proxy and internal names, the retired client ID, `hosts.json`, `apps.json`, `auth:copilot`, and old service and injection identifiers. Executable source had no live legacy matches after resolution. The shared registration test mentions removal of the proxy. Historical logs, benchmark snapshots and task reports contain references to the retired integration. The log and benchmark snapshots match the branch before the merge.

## Verification

The first five TypeScript commands exited 0.

```powershell
npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
npx.cmd tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
npx.cmd tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
npx.cmd tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
npx.cmd tsc --noEmit --project libs/backend/acp-runtime/tsconfig.lib.json
```

The first `npx.cmd tsc --noEmit --project apps/ptah-extension-webview/tsconfig.app.json` exited 2 with TS2367 in `provider-connection-card.state.ts`. The same command exited 0 after the staged guard fix.

21 passed.

```powershell
npx.cmd jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/provider-session-composition.spec.ts
```

23 passed.

```powershell
npx.cmd jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.spec.ts
```

First run exited 1 with TS2339 in the CLI model-list spec. The rerun exited 0 after the mock fix, with 195 passed and 1 skipped.

```powershell
npx.cmd jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/connection-check.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.check-connection.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/services/cli-model-list.service.spec.ts
```

122 passed.

```powershell
npx.cmd jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts
```

104 passed.

```powershell
npx.cmd jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/providers-connection-setup.service.spec.ts
```

49 passed.

```powershell
npx.cmd jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/onboarding/src/lib/ready/provider-panel.component.spec.ts libs/frontend/onboarding/src/lib/ready/provider-readiness.derive.spec.ts
```

ESLint exited 0 with seven warnings and no errors. The Nx module-boundary rule skipped itself because no cached project graph was available.

```powershell
npx.cmd eslint apps/ptah-electron/src/di/provider-session-composition.spec.ts libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.check-connection.spec.ts libs/backend/rpc-handlers/src/lib/services/cli-model-list.service.spec.ts libs/frontend/onboarding/src/lib/ready/provider-readiness.derive.spec.ts apps/ptah-electron/src/di/provider-session-composition.ts libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.ts libs/backend/rpc-handlers/src/lib/handlers/connection-check.ts libs/backend/rpc-handlers/src/lib/services/cli-model-list.service.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.ts libs/frontend/core/src/lib/services/providers-connection-setup.service.ts libs/frontend/onboarding/src/lib/ready/provider-panel.component.ts libs/frontend/onboarding/src/lib/ready/provider-readiness.derive.ts libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.ts
```

Some Jest projects emitted a Node warning while loading their TypeScript configuration and completed successfully. No Angular templates changed during conflict resolution. Electron visual verification was outside the requested focused command list and was not performed.

Git reported no unmerged index entries and the release-frozen electron-builder file had no changes. Scoped whitespace checks passed. The whole staged tree includes nine whitespace findings in task reports added by main.
