# Merge origin/main into the official Copilot ACP branch

Resolved and staged all 45 conflicted paths in the in-progress merge for PR #1554. The merge remains open. Electron's frozen builder configuration has no staged or working-tree changes.

## Resolution by file group

- Documentation (CLI agents, signing in, provider index, and troubleshooting) now describes the official Copilot and Kimi CLI sign-in flows. Kimi uses the system CLI and ACP.
- Electron composition and its spec admit Antigravity, Copilot, and Kimi. Copilot retains deferred authentication and the explicit zero-prompt ACP refresh. Kimi retains its provider-specific command preparation and conservative session-load setting.
- ACP exports, shared provider entries, registry, profile types, and auth/RPC contracts include both native providers. The system CLI tuple includes both providers. The retired provider IDs remain unknown, and resolver specs cover rejection of saved selections.
- Auth provider strategies, DI, curator manager, workspace resolvers, and proxy pool shed the retired provider branches. Codex still uses its native-runtime auth dispatch on the existing strategy route. Shared translation and pooling stay available for OpenRouter, OpenCode, Sakana, LM Studio, and custom OpenAI-compatible providers. Tests use supported routes where the assertion concerns common proxy behavior.
- Agent SDK and CLI runtime remove retired token-placeholder handling while keeping main's capacity routing and Kimi registration. Owner discovery retains the Kimi CLI-store owner with no usage source and Copilot's CLI-native owner with no usage source.
- Auth and provider RPC handlers retain native provider-session status and model discovery. Renderer setup, credentials, dashboard accents, and settings fixtures use the merged native surface. The settings reachability guard now tracks 132 unique cases, reflecting retirement of the Copilot sign-out, inline OAuth, and auto-approve controls. A static TypeScript AST check confirmed all remaining baseline IDs are present. No visual review or E2E run was part of the requested checks.

## Leftover audit

Used Git grep on tracked files for the retired implementation signatures, RPCs, credential paths, and provider IDs. Removed stale source comments, old proxy token fixtures, and the obsolete Copilot OAuth reachability fixture. Deliberate retired-id references remain in migration messaging and fail-closed coverage. Historical .ptah task records and the checked-in e2e-final2.log still describe historical behavior. The remaining provider-like names include routing-family metadata, brand slugs, and synthetic test inputs.

Repository skill files were discoverable. This session had no callable CLI skill loader. Git index reads, PowerShell, and the TypeScript parser supplied merge-specific inspection.

## Verification

All 11 requested TypeScript project checks exited 0 after the initial Electron compile exposed an orphaned auth-status dependency. The auth-providers library compiler check also passed after the final runtime edit.

- Electron passed 1 suite and 21 tests.
- agent-sdk passed 2 suites and 195 tests.
- auth-providers passed 11 suites and 438 tests.
- cli-agent-runtime passed 1 suite and 45 tests.
- rpc-handlers passed 1 suite and 54 tests.
- chat passed 1 suite and 67 tests.
- shared passed 2 suites and 88 tests.

ESLint for the resolution files exited 0 with 20 warnings and no errors. Its Nx module-boundary rule was skipped because the project graph was unavailable. The focused lint of the reachability table exited 0 with one file-length warning. The final auth-refusal spec lint exited 0. The first Electron Jest command exceeded the default Node heap. Remaining Jest runs used a 4 GB heap. The first auth-providers run overlapped briefly with the Electron retry during the transition and was stopped. Subsequent checks ran serially. Auth-provider retries corrected stale fixtures and a mismatched constructor, and added fail-closed handling for OAuth drafts with retired IDs.

The index has zero unmerged paths. The staged app and library diff passes the whitespace check. The full staged diff has whitespace notices in incoming historical task artifacts. The builder file is unchanged.

Audit commands

```powershell
git grep -l -i -E 'copilot_internal|Iv1\.b507a08c87ecfe98|hosts\.json|apps\.json|auth:copilot|X-Msh-|KIMI_CODE_|COPILOT_PROXY_' -- .
git grep -n -i -E 'kimi-code|github-copilot|KimiCode|copilot-proxy-managed|kimi.{0,12}proxy' -- apps libs ':!*.svg'
git ls-files --unmerged
git diff --cached --check -- apps libs
git diff --cached --quiet -- apps/ptah-electron/electron-builder.yml
```

Focused verification commands and results

```text
npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
Exit 0 (ptah-electron-tsc.log)
npx.cmd tsc --noEmit --project apps/ptah-extension-webview/tsconfig.app.json
Exit 0 (ptah-extension-webview-tsc.log)
npx.cmd tsc --noEmit --project libs/shared/tsconfig.lib.json
Exit 0 (shared-tsc.log)
npx.cmd tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
Exit 0 (auth-providers-tsc.log)
npx.cmd tsc --noEmit --project libs/backend/auth-providers-tokens/tsconfig.lib.json
Exit 0 (auth-providers-tokens-tsc.log)
npx.cmd tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
Exit 0 (rpc-handlers-tsc.log)
npx.cmd tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
Exit 0 (cli-agent-runtime-tsc.log)
npx.cmd tsc --noEmit --project libs/backend/acp-runtime/tsconfig.lib.json
Exit 0 (acp-runtime-tsc.log)
npx.cmd tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
Exit 0 (agent-sdk-tsc.log)
npx.cmd tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json
Exit 0 (platform-cli-tsc.log)
npx.cmd tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json
Exit 0 (cli-engine-tsc.log)
npx.cmd jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/provider-session-composition.spec.ts
Exit 134 (ptah-electron-jest.log)
npx.cmd jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/stream-transformer.spec.ts
Exit 0 (agent-sdk-jest.log)
npx.cmd jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/auth-manager.spec.ts libs/backend/auth-providers/src/lib/auth/curator-proxy-manager.spec.ts libs/backend/auth-providers/src/lib/auth/draft-verification.service.spec.ts libs/backend/auth-providers/src/lib/auth/model-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/provider-session-runtime-refusal.spec.ts libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.spec.ts libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts
The first agent-sdk run completed before the retry was started. The initial auth-providers run was stopped after it advanced during retry setup, causing a brief overlap with the Electron retry.
$env:NODE_OPTIONS = '--max-old-space-size=4096'
npx.cmd jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/provider-session-composition.spec.ts
Exit 0 (ptah-electron-heap-jest.log)
npx.cmd jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/stream-transformer.spec.ts
Exit 0 (agent-sdk-heap-jest.log)
npx.cmd jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/auth-manager.spec.ts libs/backend/auth-providers/src/lib/auth/curator-proxy-manager.spec.ts libs/backend/auth-providers/src/lib/auth/draft-verification.service.spec.ts libs/backend/auth-providers/src/lib/auth/effective-route.spec.ts libs/backend/auth-providers/src/lib/auth/model-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/provider-session-runtime-refusal.spec.ts libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.spec.ts libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts
Exit 1 (auth-providers-heap-jest.log)
npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts
Exit 0 (cli-agent-runtime-heap-jest.log)
npx.cmd jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/session/chat-carry-over.service.spec.ts
Exit 0 (rpc-handlers-heap-jest.log)
npx.cmd jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.spec.ts
Exit 0 (chat-heap-jest.log)
npx.cmd jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/entries/provider-session-provider-entries.spec.ts libs/shared/src/lib/types/auth-strategy.types.spec.ts
Exit 0 (shared-heap-jest.log)
npx.cmd eslint apps/ptah-electron/src/di/provider-session-composition.spec.ts apps/ptah-electron/src/di/provider-session-composition.ts libs/backend/acp-runtime/src/index.ts libs/backend/agent-sdk/src/lib/helpers/build-safe-env.spec.ts libs/backend/agent-sdk/src/lib/helpers/build-safe-env.ts libs/backend/agent-sdk/src/lib/helpers/sdk-model-service.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.betas.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.ts libs/backend/agent-sdk/src/lib/helpers/stream-transformer.spec.ts libs/backend/auth-providers/src/lib/auth/auth-manager.spec.ts libs/backend/auth-providers/src/lib/auth/auth-strategy.types.ts libs/backend/auth-providers/src/lib/auth/curator-proxy-manager.spec.ts libs/backend/auth-providers/src/lib/auth/draft-verification.service.spec.ts libs/backend/auth-providers/src/lib/auth/effective-route.spec.ts libs/backend/auth-providers/src/lib/auth/model-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts libs/backend/auth-providers/src/lib/auth/provider-proxy-pool.ts libs/backend/auth-providers/src/lib/auth/provider-session-runtime-refusal.spec.ts libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.spec.ts libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.ts libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.spec.ts libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.ts libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts libs/backend/auth-providers/src/lib/di/register.ts libs/backend/auth-providers/src/lib/providers/openrouter/openrouter-provider.types.ts libs/backend/auth-providers/src/lib/translation/index.ts libs/backend/auth-providers/src/lib/translation/openai-translation.types.ts libs/backend/auth-providers/src/lib/translation/translation-proxy-base.ts libs/backend/auth-providers-tokens/src/lib/tokens.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-carry-over.service.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-probes.ts libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/connection-check.ts libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts libs/frontend/chat/src/lib/services/chat-store/message-dispatch.service.ts libs/frontend/chat/src/lib/settings/providers/add-cli-instance-modal.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.ts libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.spec.ts libs/frontend/core/src/lib/services/providers-connection-setup.service.ts libs/frontend/core/src/lib/services/providers-settings-state.service.ts libs/frontend/dashboard/src/lib/components/provider-account-card/provider-accent.ts libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-cli-matrix.entries.ts libs/shared/src/lib/providers/entries/provider-session-provider-entries.spec.ts libs/shared/src/lib/providers/entries/provider-session-provider-entries.ts libs/shared/src/lib/providers/index.ts libs/shared/src/lib/providers/provider-registry.ts libs/shared/src/lib/types/auth-strategy.types.spec.ts libs/shared/src/lib/types/auth-strategy.types.ts libs/shared/src/lib/types/provider-session-profile.types.ts libs/shared/src/lib/types/rpc/rpc-auth.types.ts
Exit 0 (eslint.log)
npx.cmd jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/auth-manager.spec.ts libs/backend/auth-providers/src/lib/auth/curator-proxy-manager.spec.ts libs/backend/auth-providers/src/lib/auth/draft-verification.service.spec.ts libs/backend/auth-providers/src/lib/auth/effective-route.spec.ts libs/backend/auth-providers/src/lib/auth/model-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/provider-session-runtime-refusal.spec.ts libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.spec.ts libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts
Exit 1 (auth-providers-final-jest.log)
npx.cmd tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
Exit 0 (auth-providers-final-tsc.log)
npx.cmd eslint libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-reachability.table.ts
Exit 0 (reachability-table-eslint.log)
npx.cmd jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/auth-manager.spec.ts libs/backend/auth-providers/src/lib/auth/curator-proxy-manager.spec.ts libs/backend/auth-providers/src/lib/auth/draft-verification.service.spec.ts libs/backend/auth-providers/src/lib/auth/effective-route.spec.ts libs/backend/auth-providers/src/lib/auth/model-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/provider-session-runtime-refusal.spec.ts libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.spec.ts libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts
Exit 0 (auth-providers-confirmed-jest.log)
npx.cmd eslint libs/backend/auth-providers/src/lib/auth/provider-session-runtime-refusal.spec.ts
Exit 0 (auth-refusal-eslint.log)
```
