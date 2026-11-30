# Batch C implementation report

## Review findings

| Finding | Files changed and result |
| --- | --- |
| 1. Authentication readiness | `libs/shared/src/lib/types/rpc/rpc-auth.types.ts` carries the sibling-compatible field and check reason. `apps/ptah-electron/src/di/provider-session-composition.ts` starts installed Copilot in the deferred state, projects a typed open failure as signed out and confirms sign-in after a successful open. `connection-check.ts` and `effective-route-method.ts` carry the status through RPC. The provider setup service, auth-state service, connection card and drawer state, setup wizard, consumer readiness, Providers settings and onboarding readiness show or admit the deferred state. The Copilot registry entry gives CLI sign-in guidance. Tests updated in `provider-session-composition.spec.ts`, `connection-check.spec.ts` and auth RPC fixtures. |
| 2. Main-chat quota | `acp-provider-session-runtime.ts` forwards the typed ACP prompt error, session profile and run ID to Electron. `provider-session-composition.ts` records structured quota evidence or cooldown against a session-specific unknown ledger owner. `provider-session-composition.spec.ts` checks that a structured 429 with epoch seconds records the validated cooldown. |
| 3. Lane quota | `agent-process-manager.service.ts` writes otherwise unattributed structured Copilot evidence against a run and turn-specific unknown owner. `agent-process-manager.service.spec.ts` passes Copilot through an actual `LaneOwnerResolver` and checks that the shared unknown key is distinct from the ledger key. |
| 4. Usage | `acp-session-runtime.ts` and `acp-session-helpers.ts` merge standard response counters with context fields supplied during the bounded drain. Updates outside an active prompt or in a cancelled or stale generation are discarded. `acp-session-runtime.spec.ts` covers reply before update, missing update and another turn on the same session. `copilot-cli.adapter.spec.ts` emits context updates in its synthetic continuation fixture. |
| 5. Permission | `acp-session-runtime.ts` returns cancelled at the common permission boundary on abort, generation retirement or closure, and turn cancellation. `acp-session-runtime-hardening.spec.ts` exercises the scoped edit and yolo paths. |
| 6. Reset parsing | The classifier lives in `acp-runtime/src/lib/profiles/copilot-acp-profile.ts` and is exported by the ACP public barrel. It distinguishes epoch seconds, epoch milliseconds and ISO dates and validates resets against the observation time. `copilot-cli.adapter.ts` no longer owns the classifier. The lane status and ledger use the same classified date. The process-manager spec covers allowed formats, an expired reset and an absent reset. |

## Batch C retirement

| Item | Files changed and result |
| --- | --- |
| Auth and proxy | Removed `libs/backend/auth-providers/src/lib/providers/copilot/` in full. Removed its exports and tokens from the auth-providers barrel and auth-providers-tokens. Removed registration and translation from `register-providers.ts`, auth-providers DI `register.ts`, `curator-proxy-manager.ts`, `provider-proxy-pool.ts` and the OAuth/local strategies. Removed old branches from `workspace-provider-profile-resolver.ts`, `provider-owner.resolver.ts` and `provider-models.service.ts`. The Claude SDK query option and execution helpers, shared token placeholders and the Ptah CLI registry no longer refer to the proxy marker. |
| RPC and catalogs | `auth-rpc.handlers.ts`, `interactive-login-methods.ts`, `auth-status-probes.ts`, `auth-status-cache.ts` and `effective-route-method.ts` remove the legacy auth handlers and status reads. Deleted `github-username.ts`. `provider-rpc.handlers.ts` removes the legacy account model fetcher. `cli-model-list.service.ts` retains editor LM discovery and uses ACP lane models on Electron and CLI hosts. `agent-rpc.handlers.ts` removes the Copilot permission bridge branches. Updated the affected auth, provider, lane model, and agent RPC fixtures. |
| Host wiring | Removed `copilotPermission` from `host-profile.ts`, `register-rpc-surface.ts`, `cli-host-profile.ts`, `worker-host-profile.ts`, `manifest.spec.ts` and `resolve-handler-plan.spec.ts`. `cli-platform-auth.ts`, `container.ts` and `cli-platform-auth.spec.ts` remove the file reader and network fallback while preserving the platform interface. |
| Settings | `file-settings-keys.ts`, `settings-export.types.ts` and `provider-schema.ts` remove old proxy and permission keys and register current Copilot CLI model settings. File manager and settings specs use supported fixture keys. The upgrade spec seeds the retired toggle alongside a current setting and checks that the current setting loads. |
| Inherited stale selection | `provider-auth-resolver.ts` rejects an unknown effective provider before cooldown lookup, key access, proxy routing and the early inherit/same-provider returns. `provider-auth-resolver.spec.ts` seeds a stale Copilot key and checks the explicit and inherited forms, the not-available message and zero key/proxy calls. The native `copilot-cli` refusal test remains. Generic old proxy fixtures use supported providers. |

## Decisions

- Use the existing ledger's keys with unknown identity scoped to the session or lane turn. A shared unknown key would combine unrelated runs, and discarding the error would lose the observation. This is reversible without a storage migration.
- Preserve the response as the primary source of token counts and use the bounded update window for missing context. The usage mapping is reversible within the ACP runtime.
- Treat deferred sign-in as sufficient for selecting the installed CLI and report its actual sign-in verdict when an ACP open returns. The wizard's internal completion gate still uses its verified outcome and shows deferred sign-in copy. This is reversible in the connection setup mapping.

## Verification

Checks ran one at a time. No live Copilot model turn, Nx target, workspace-wide verification or mcp-bench check ran.

| Exact check | Result |
| --- | --- |
| `npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` | Passed on the third run during integration. The first run found removed registry exports at `libs/backend/auth-providers/src/lib/providers/copilot/copilot-translation-proxy.ts:15`, `libs/backend/auth-providers/src/lib/providers/copilot/index.ts:17`, `:18`, and a stale auth status field at `libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.ts:265`. The second found an incorrect import at `libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.ts:38`. Those files were deleted or corrected before the passing run. |
| `npx.cmd tsc --noEmit --project apps/ptah-extension-webview/tsconfig.app.json` | Passed during integration. The final readiness and template edits still need a post-edit check. |
| `npx.cmd jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts` | Initial run failed. The unchanged Manual-plan specs at `libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts:991` and `:1073` timed out, and the new usage spec had TS2532 at lines 319 and 320. Limiting the extra context drain to Copilot and correcting the spec resolved those failures in the rerun. |
| `npx.cmd jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts libs/backend/acp-runtime/src/lib/acp-session-runtime-hardening.spec.ts libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts` | 132 passed across three suites. Later edits omitted absent context properties and conditionalized the prompt observer binding. |
| `npx.cmd jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.spec.ts` | 70 passed. |
| `npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.spec.ts` | The initial continuation spec timed out at `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.spec.ts:116`. The first process-manager test attempt had TS2345 at line 4519. The adapter rerun passed all eight tests. The process-manager rerun encountered an import-order mock error at line 36. The production resolver import was then moved below the mock setup. |
| `npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts` | Passed all 340 tests after moving the import below the mock setup. |

`ptah_search_files` returned zero results for the task path, so the task files were read with PowerShell. Host skill loading was unavailable.

## Remaining verification and limitations

- The default Electron composition Jest transform exhausted the Node heap. The isolated retry passed. Electron visual verification remains pending.
- The source audit found no calls to the retired credential files, first-party OAuth ID, internal token endpoint or permission wiring field. Copilot brand asset slugs and the retired-provider migration notice still use the historical spelling.
- ACP context notifications have no turn ID in the observed contract. A message delivered beyond the bounded drain while another prompt is already on the wire cannot be attributed with certainty.

## RPC and final host checks

The first RPC sweep passed six suites and 461 tests, skipped one test and failed the catalog assertion at `libs/backend/rpc-handlers/src/lib/services/cli-model-list.service.spec.ts:277`. Its fixture expected an old curated fallback. The fixture now models the ACP catalog and expects that catalog to remain available when editor discovery fails.

- `npx.cmd jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.check-connection.spec.ts libs/backend/rpc-handlers/src/lib/handlers/connection-check.spec.ts libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.set-config.spec.ts libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/services/cli-model-list.service.spec.ts`

| Exact check | Result |
| --- | --- |
| `npx.cmd jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/provider-session-composition.spec.ts` | Exit 134 before any tests ran. Node exhausted its heap. |
| `npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` | Exit 0. |
| `npx.cmd tsc --noEmit --project apps/ptah-extension-webview/tsconfig.app.json` | Exit 0 for TypeScript. |
| `npx.cmd jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/services/cli-model-list.service.spec.ts` | Exit 0. All 21 model catalog tests passed after updating the ACP fixture. |
| `npx.cmd tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json` | Exit 0. |
| `npx.cmd tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json` | Exit 0. |
| `npx.cmd jest --config libs/backend/cli-engine/jest.config.cjs --runInBand --coverage=false --runTestsByPath libs/backend/cli-engine/src/lib/platform/cli-platform-auth.spec.ts` | Exit 0. One test passed. |
| `npx.cmd jest --config libs/backend/settings-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/settings-core/src/settings-core.spec.ts` | Exit 0. All 53 tests passed. |
| `npx.cmd jest --config libs/backend/platform-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-core/src/file-settings-manager.spec.ts` | Exit 0. All 67 tests passed, including the retired-toggle load regression. |
| `npx.cmd eslint apps/ptah-electron/src/di/provider-session-composition.ts libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.ts libs/backend/acp-runtime/src/lib/acp-session-runtime.ts libs/backend/acp-runtime/src/lib/profiles/copilot-acp-profile.ts libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts libs/backend/rpc-handlers/src/lib/handlers/connection-check.ts libs/backend/cli-engine/src/lib/platform/cli-platform-auth.ts` | Exit 0, with one max-lines warning at `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:992`. The module-boundaries rule skipped its check because the cached project graph was unavailable. |

- `npx.cmd ngc --noEmit --project apps/ptah-extension-webview/tsconfig.app.json` exited 0. This is the Angular compiler command used by the renderer's template-check target, run directly. It reported NG8113 warnings for unused template imports in unchanged files:

  - `libs/frontend/git-ui/src/lib/review-canvas/hunk-toolbar.component.ts:127`
  - `libs/frontend/chat/src/lib/settings/pro-features/vscode-lm-config.component.ts:36`
  - `libs/frontend/chat/src/lib/settings/pro-features/system-prompt-drawer.component.ts:87`
  - `libs/frontend/chat/src/lib/settings/ptah-ai/elevenlabs-panel.component.ts:42`
  - `libs/frontend/onboarding/src/lib/proposal/stack-skill-review.component.ts:101`
  - `libs/frontend/tasks-ui/src/lib/components/task-maintenance-dialog.component.ts:235`


- `npx.cmd jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/provider-session-composition.spec.ts --transform '{\"^.+\\.[tj]s$\":[\"ts-jest\",{\"tsconfig\":\"<rootDir>/tsconfig.spec.json\",\"isolatedModules\":true}]}'` exited 0 with 12 passing Electron composition tests. The isolated transform retry retained the project's Jest setup and avoided the earlier heap failure. The final Electron TypeScript run checked application types separately.
- `rg -n 'copilot_internal|Iv1\.b507a08c87ecfe98|hosts\.json|apps\.json|CopilotAuth|copilotPermission' apps libs -g '*.ts'` exited 1 with zero matches.

- Final rerun of `npx.cmd jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts libs/backend/acp-runtime/src/lib/acp-session-runtime-hardening.spec.ts libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts` exited 0 with 132 passing tests.
- Final rerun of `npx.cmd jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.spec.ts` exited 0 with 70 passing tests. The inherited and explicit retired-provider cases check the typed error and zero stored-key, fallback-credential and proxy calls.

- `ptah_get_diagnostics` was scoped to `acp-provider-session-runtime.ts`, `acp-session-runtime.ts` and `profiles/copilot-acp-profile.ts`. It reported zero errors and warnings.
- The final scoped compiler and test runs reported no remaining errors in unchanged files. The Angular unused-import warnings are listed above.
