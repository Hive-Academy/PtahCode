# Batch 1 report — TASK_2026_2421_a636

Frontend developer, B1 (shared catalog, RPC/push contracts, renderer service, guide component). No git actions taken.

## Files

Worktree root: `C:\projects\PtahCode\.claude-worktrees\cli-onboarding-guide`

- CREATED `libs/shared/src/lib/providers/cli-setup-catalog.ts`: `CLI_SETUP_PROVIDER_IDS`, `CLI_SETUP_CATALOG` (5 entries), types, `cliSetupEntry`, `isCliSetupProviderId`, `isCliSetupPlatform`, `nativeInstallerFor`, `troubleshootingFor`.
- CREATED `libs/shared/src/lib/providers/cli-setup-catalog.spec.ts`: 10 tests.
- MODIFIED `libs/shared/src/lib/providers/index.ts`: `export * from './cli-setup-catalog'`.
- CREATED `libs/shared/src/lib/types/rpc/rpc-cli-setup.types.ts`: `CliSetupProviderParams`, `CliInstallLine`, `CliInstallStatus`, `CliInstallErrorCode`, `CliInstallState`, `CliInstallStartFailure` (includes `'already-installed'` per A7), `CliInstallStartResult`, `CliInstallCancelResult`, `CliInstallStateResult`, `CliSignInFailure`, `CliSignInOpenResult`.
- MODIFIED `libs/shared/src/lib/types/rpc.types.ts`: `export * from './rpc/rpc-cli-setup.types'` beside rpc-auth. Registry entries `agent:installCli`, `agent:cancelCliInstall`, `agent:getCliInstallState` and `agent:openCliSignIn` sit after `agent:detectClis`. The same 4 names are in `RPC_METHOD_ENTRIES`, and `RPC_METHOD_NAMES` derives from it.
- MODIFIED `libs/shared/src/lib/types/messages/message-constants.ts`: `CLI_INSTALL_PROGRESS: 'agent:cliInstallProgress'`.
- MODIFIED `libs/shared/src/lib/types/messages/payload-map.ts`: `'agent:cliInstallProgress': CliInstallState`.
- CREATED `libs/frontend/core/src/lib/services/cli-setup.service.ts`: `CliSetupService` (MessageHandler), `parseCliInstallState`, `CLI_SIGN_IN_POLL_MS`, `CLI_SIGN_IN_WATCH_MS`, `CliSignInWatchStatus`.
- CREATED `libs/frontend/core/src/lib/services/cli-setup.service.spec.ts`: 10 tests.
- MODIFIED `libs/frontend/core/src/index.ts`: exports the service.
- MODIFIED `libs/frontend/core/src/lib/services/claude-code-commands.ts`: values now come from the catalog. Every export name and value is unchanged, and the existing spec passes.
- MODIFIED `libs/frontend/core/src/lib/services/codex-commands.ts`: values come from the catalog. `CODEX_INSTALL_COMMANDS` gains native `unix` and `powershell` rows ahead of npm and brew. `CODEX_SETUP_DOCS_URL` is now `https://learn.chatgpt.com/docs/codex/cli`. `CODEX_SIGN_IN_COMMAND` and `codexTerminalLoginCommand` are unchanged.
- MODIFIED `apps/ptah-extension-webview/src/app/app.config.ts`: `CliSetupService` is registered as a `MESSAGE_HANDLERS` entry beside `CodexSignInService`.
- CREATED `libs/frontend/chat/src/lib/settings/providers/cli-setup/cli-setup-guide.component.ts`: `CliSetupGuideComponent` (`ptah-cli-setup-guide`) and `CliSetupGuidePhase`.
- CREATED `libs/frontend/chat/src/lib/settings/providers/cli-setup/cli-setup-guide.component.spec.ts`: 11 tests.
- MODIFIED `libs/frontend/chat/src/index.ts`: exports the component and the phase type.
- MODIFIED `libs/frontend/chat-ui/src/index.ts`: exports `CopyTextButtonComponent` (deviation 1).

## Verification (focused, from the worktree root)

| Command | Result |
| --- | --- |
| `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/cli-setup-catalog.spec.ts` | 1 suite, 10/10 passed |
| `npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath .../cli-setup.service.spec.ts .../claude-code-commands.spec.ts .../codex-sign-in.service.spec.ts` | 3 suites, 22/22 passed. No `codex-commands.spec.ts` exists. |
| `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath .../cli-setup-guide.component.spec.ts` | 1 suite, 11/11 passed |
| `npx tsc --noEmit --project libs/shared/tsconfig.lib.json`, then the same for `libs/frontend/core` and `libs/frontend/chat` | exit 0 for all three |
| `npx eslint <all 17 changed files>` | 0 errors. The 3 warnings left are already on main in `rpc.types.ts` (2 unused imports, max-lines). The `no-useless-assignment` warning I introduced is fixed. |

Not run:

- `@nx/enforce-module-boundaries` was skipped because no Nx project graph was cached, so it printed "No cached ProjectGraph is available". The coordinator's `npm run verify -- -t lint,typecheck -p shared,core,chat,chat-ui,ptah-extension-webview` covers it.
- `typecheck-templates` was not run because lanes may not use nx. The new component template has to go through `npm run verify -- -t typecheck-templates -p ptah-extension-webview`.
- The `ptah-extension-webview` app was not type-checked, because its app tsconfig would compile the whole renderer. The only change there is the import plus the provider line.

## Design and states

- No design handoff exists (D6). Styling uses the existing `ptahButton` directive (variants `primary`, `ghost` and `link`) plus Tailwind/DaisyUI classes already used in `provider-panel.component.ts` and `codex-sign-in-block.component.ts` (`border-base-300`, `text-base-content-muted`, `link link-primary`, `<details>`).
- **missing:** the account requirement is always shown. "Install for me" (with `busy` and `disabled` while running) appears only when `service.available` is true and the catalog has a native installer for the platform. Cancel shows while the install runs. The status line uses `role="status"`. The output log uses `aria-live="polite"` and shows the last 8 lines, with a "Show all output" toggle that carries `aria-expanded`. Lines are rendered with `{{ }}` interpolation only, and a spec confirms that `<img onerror>` stays text. Manual commands each get a `ptah-copy-text-button`; there is also a docs link and a troubleshooting `<details>`.
- **signed-out:** "Sign in" calls `openSignIn`, then `watchSignIn(id, signInCheck)` when the parent supplies `signInCheck`. Typed failures have fixed copy. The ordered next-steps list ends with the A6 sentence. For Codex the button is a "Use a terminal instead" link, and the steps appear only after the user opens the terminal.
- **ready:** only the account requirement is shown.
- `recheck` fires once per succeeded `runId`, once when a watch this component started reaches `signed-in`, and once on `already-installed`. On destroy the component stops a watch it started.
- On init in the `missing` phase the component calls `refreshState(id)`, which wraps `agent:getCliInstallState`, so a remounted view picks up an install that is still running.
- **Service:** keeps one timer per provider. The watch re-checks every 5 s for at most 5 minutes. The timer is released on success, on timeout, when the watch is re-called, on `stopWatch`, and on `DestroyRef` (each case has a spec). Pushes are validated by `parseCliInstallState` against the provider id and status enums, with at most 200 lines of 500 characters each. A late `running` snapshot cannot reopen a finished run, and an older run cannot replace a newer one.

## Deviations

1. **`CopyTextButtonComponent` export added to `libs/frontend/chat-ui/src/index.ts`.** This file is outside the B1 write set. The component was not in the chat-ui barrel, and the repo forbids deep imports into another lib's `src/`. A one-line barrel export was the only on-pattern way to use `ptah-copy-text-button` as the brief requires.
2. **`CliNativeInstaller` is a discriminated union.** `CliScriptInstaller` (`kind`, `scriptUrl`, `displayCommand`) and `CliWingetInstaller` (`kind: 'windows-winget'`, `wingetId`, `displayCommand`) replace a single flat interface (A2). B2 must narrow on `kind` before reading `scriptUrl` or `wingetId`.
3. **`troubleshooting` is `readonly CliTroubleshootingTip[]` (`{ text; platform? }`), not `string[]`.** A4 needs a darwin-only row. `troubleshootingFor(id, platform)` returns the filtered strings.
4. **Additions to the plan's type list:** `isCliSetupPlatform`, `troubleshootingFor`, `CliSetupProviderParams`, and the named failure unions. The service also adds `refreshState`, `stopWatch` and `signInWatch(id)` (watch status signal), which the guide needs.
5. **Codex manual rows now use tabs `unix` and `windows`.** `connection-options.ts` (owned by B3) still lists only the `npm` and `brew` tabs, so the new rows will not be visible in the onboarding modal until B3 adds those tabs or derives them from the catalog. `CodexInstallTab` and the `CodexInstallCommand.id` union were widened, with the same names and object shape.
6. **Install-row ids differ by provider.** The Copilot winget row has id `winget`. Copilot's win32 `displayCommand` is `winget install GitHub.Copilot`, while the runner argv per A2 adds `--id`, `--exact` and the agreement flags.
7. **The Antigravity docs URL stays at the current `https://antigravity.google/docs/install/`,** which is valid per research-report.md:70.

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Export `CopyTextButtonComponent` from the chat-ui barrel | deep import (forbidden), new copy row (duplicate) | CLAUDE.md role rules on barrels; brief names `ptah-copy-text-button` | yes |
| Platform-tagged troubleshooting tips | flat strings (cannot express A4) | A4 "darwin troubleshooting row" | yes |
| Codex next steps hidden until the terminal is chosen | always shown | Codex in-app sign-in stays primary (AC2) | yes |
| `recheck` also fires on `already-installed` | do nothing | the detection is stale in that case, so re-reading status is the fix | yes |

## Out-of-scope notes for later batches

- **B2:** adding the 4 methods to `RpcMethodRegistry` means backend registration checks such as `verifyRpcRegistration`, `container.smoke.spec.ts`, the host-profile manifest and the allowlist specs need the handler, capability and manifest entries. Until B2 lands, those specs may flag the methods as unregistered. None of the new names match the host-source baseline regex.
- **B2:** `apps/ptah-electron/src/replay/scenario-sanitizer.ts:1818` special-cases `auth:codexLoginStatus`. Check whether `agent:cliInstallProgress` (which carries installer output lines) needs the same treatment.
- **B3:** add `unix` and `windows` tabs to the Codex install guide in `connection-options.ts`, or derive them from the catalog. The Codex docs link now points to learn.chatgpt.com.
