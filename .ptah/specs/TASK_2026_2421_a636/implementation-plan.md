# Implementation Plan - TASK_2026_2421_a636 (guided CLI install and sign-in)

## Orchestrator amendments (override the body below where they conflict)

- **A1 (D7): Onboarding shows all five CLI providers.** "Get ready" adds Copilot (`copilot-cli`) and
  Kimi (`kimi-cli`) cards beside Claude Code, Codex and Antigravity, driven by the catalog. Their
  status comes from `auth:getAuthStatus` → `providerSessionStatus` (installed / authenticated),
  mapped in `provider-readiness.derive.ts` the same way Antigravity is. B3 owns
  `connection-options.ts`, `provider-readiness.derive.ts` (+spec) and the card list.
- **A2 (D8): Copilot on Windows gets "Install for me" through winget.** Add
  `CliInstallerKind = 'windows-winget'` with a constant `wingetId` (`GitHub.Copilot`, per
  research-report.md). argv only: `['winget', 'install', '--id', wingetId, '--exact',
  '--accept-source-agreements', '--accept-package-agreements', '--disable-interactivity']`,
  resolved via PATH. When `winget` is not found → `{ ok:false, reason:'no-installer' }` and the
  manual fallback stays. Spec asserts `wingetId` matches `^[A-Za-z0-9.]+$`.
- Cursor and opencode stay excluded (no verified installer / no registry entry) — recorded D9.
- **A3 (review #1):** Ignore Component 9's sentence "Onboarding keeps its 3 cards". Drive the Get
  ready card list from `CLI_SETUP_PROVIDER_IDS`; widen `ProviderKind` in
  `provider-readiness.derive.ts:13` to cover the catalog ids.
- **A4 (review #2):** macOS: osascript failure → `launch-failed`; catalog darwin troubleshooting
  row: "If nothing opened, allow Ptah to control Terminal in System Settings → Privacy &
  Security → Automation."
- **A5 (review #3):** Tree kill = `killProcessTree(pid, 'SIGKILL', onError)` from
  `libs/backend/platform-core/src/utils/process-tree-reaper.ts:94`. Guide copy notes that installs
  are per-user; a machine-wide winget install that needs admin fails with a clear message.
- **A6 (review #4):** Next-steps list ends with "When you're done, close the terminal — Ptah
  updates the status here automatically."
- **A7 (review #5):** Add `'already-installed'` to `CliInstallStartResult` reasons; the runner
  checks the last detection row before spawning.
- **A8 (review #6):** Linux terminal flag table pinned per candidate: gnome-terminal `--`,
  konsole `-e`, xfce4-terminal `-x`, xterm `-e`, x-terminal-emulator `-e`.
- **A9 (review #7 / resolved):** `fix-path.spec.ts` exists (extend it); use `refresh()` not
  `detectAll()`; reuse `stripAnsiCodes` (`cli-adapter.utils.ts:76-82`); host-profile files live
  in `libs/backend/rpc-handlers/src/lib/host-profile/`; chat → chat-ui import is allowed.

## Inputs and constraints

- Requirements used: `context.md`, `decisions.md` (D3-D6), `research-report.md` (installer commands, install dirs). No `task-description.md`; the brief and D3-D6 settle scope.
- Design handoff: none (D6 skips design; before/after Electron screenshots, dark and light, required at completion).
- Rules: Electron first; VS Code/CLI hosts leave the capability off (methods excluded, renderer hides buttons via `VSCodeService.isElectron`). No capability removed.

## Task and acceptance criteria

Users without terminal experience can install and sign in to every CLI provider from Ptah.

1. AC1 Install: an "Install for me" button runs the provider's official native installer (only from the shared catalog, keyed by provider id + OS), streams output lines live, supports Cancel, a 10-minute timeout and exit-code handling, then makes the new binary visible without restart and re-runs detection. Status ends as installed / failed (with reason) / cancelled / timed out.
2. AC2 Sign in: a "Sign in" button opens a real terminal window running the provider's start command; Ptah re-checks sign-in every 5 s for at most 5 min and shows a per-provider "What happens next" list. Codex keeps the in-app login as primary; the terminal is secondary.
3. AC3 Surfaces: "Get ready" provider panel and the Settings wizard CLI step show install (live progress), sign-in, next steps, account requirement, manual fallback (copyable commands + docs link) and a troubleshooting hint.
4. AC4 Security: RPC params carry only a provider id (zod enum); argv-only spawns; installer URLs are constants checked by a spec.
5. Providers: `claude-cli`, `openai-codex`, `antigravity-cli`, `copilot-cli` (no Windows native script: manual winget/npm only), `kimi-cli`. Cursor and opencode are excluded (research-report.md:64-73: unverified / no CLI registry entry).

## Codebase evidence

| Evidence | Location | Implication |
| --- | --- | --- |
| Install copy split across 3 frontend files | `libs/frontend/core/src/lib/services/claude-code-commands.ts:12-64`, `codex-commands.ts:2-14`, `libs/frontend/onboarding/src/lib/ready/connection-options.ts:127-152` | One shared catalog; these become derived views |
| Registry CLI entries | `libs/shared/src/lib/providers/entries/provider-session-provider-entries.ts:18-73`, `claude-cli-provider-entry.ts`, `codex-provider-entry.ts` | Catalog keys = registry ids |
| `SYSTEM_CLI_TYPES` | `libs/shared/src/lib/types/agent-process.types.ts:101-115` | Catalog maps provider id → `SystemCliType` for detection |
| `CliDetectionResult.installed/path` | `agent-process.types.ts:753-754` | Launcher uses the detected absolute path |
| `CliDetectionService.refresh()` | `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts:269-276` | Post-install re-detect |
| `fixPath` no-op on Windows; POSIX already adds `~/.local/bin` | `.../cli-adapters/fix-path.ts:48-62,151-182` | Windows needs explicit dir add; reuse `mergePath` |
| `ProcessSpawnRequest.userConsole` (Windows visible console, no stdio) | `libs/backend/platform-core/src/interfaces/process-spawner.interface.ts:81-91`; impl `libs/backend/agent-sdk/src/lib/helpers/off-thread-process-spawner.ts:992-1002` | Windows sign-in window with no quoting |
| Terminal candidates + exit probe | `libs/backend/platform-core/src/utils/terminal-launch.ts:32-87,204-278,295-338` | Extend for "run program in terminal" |
| `ClaudeLoginConsole` | `libs/backend/auth-providers/src/lib/accounts/claude-login-console.ts:159-214` | Rejected for reuse: named-account route guard, certified env, `auth login --claudeai` only |
| Push pattern | `libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts:119-134`; `message-constants.ts:369`; `payload-map.ts:231,487` | Same for install progress |
| Capability-gated `agent:` method | `host-profile/manifest.ts:591-599`, `capabilities.ts:82-106`, `host-profile.ts:90`, `apps/ptah-electron/src/rpc-host-profile.ts:48-53` | New capability `cliSetup`; `agent:` prefix already allowlisted |
| Registry + name list | `libs/shared/src/lib/types/rpc.types.ts:1934-1937, 3869-3976, 4344` | Add 4 methods to both |
| Host-source baseline only guards names matching `/turn|recap|ptah-?ui|change-?set|host-?source|turn-?tests|usage/i` | `libs/shared/src/lib/types/rpc/host-source-registry.contract.spec.ts:17-55` | New names must avoid those words |
| Electron composition precedent | `apps/ptah-electron/src/di/codex-login-composition.ts:34-96`, called `phase-2-libraries.ts:340`; `expected-resolvable.ts:155-159` | New `cli-setup-composition.ts` |
| Renderer push handler | `libs/frontend/core/src/lib/services/codex-sign-in.service.ts:12-45`; `apps/ptah-extension-webview/src/app/app.config.ts:472` | `CliSetupService` same shape |
| Ambient Claude refresh | `provider-account-rpc.handlers.ts:410-429`; reader `claude-ambient-login-status.ts:133-149` (`refresh: true` bypasses cache, key from env) | No backend invalidation needed; renderer polls with `refresh: true` |
| Wizard CLI step / service | `libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.ts:809-860`; `libs/frontend/core/src/lib/services/providers-connection-setup.service.ts:215-310` | Embed guide; replace text-only "Open login" |
| Copy button | `libs/frontend/chat-ui/src/lib/atoms/copy-text-button.component.ts:31` | Manual fallback in the shared guide |

## Architecture decision

- Chosen: one data catalog in `libs/shared` (`CLI_SETUP_CATALOG`), two backend services in `cli-agent-runtime` (`CliInstallRunner`, `CliSignInLauncher`), one capability-gated handler `CliSetupRpcHandlers` (4 `agent:` methods + 1 push), one renderer `CliSetupService` and one shared `CliSetupGuideComponent` embedded by both surfaces.
- Rejected: per-provider RPCs (violates D5); embedded terminal/node-pty (D4); reusing `ClaudeLoginConsole` (account-specific); new `cliSetup:` prefix (needs a `vscode-core` allowlist edit; `agent:` is allowlisted and matches `agent:detectClis`).
- Effect: frontend constant files keep their export names but derive values from the catalog; nothing removed.

## Component specifications

### 1. Shared catalog `CLI_SETUP_CATALOG` (Batch 1)

- Types (exact): `CliSetupProviderId = 'claude-cli'|'openai-codex'|'antigravity-cli'|'copilot-cli'|'kimi-cli'`; `CLI_SETUP_PROVIDER_IDS` (readonly tuple); `CliSetupPlatform = 'win32'|'darwin'|'linux'`; `CliInstallerKind = 'posix-curl-bash'|'posix-curl-sh'|'windows-irm-iex'`; `CliNativeInstaller { kind; scriptUrl; displayCommand }`; `CliInstallDir { base: 'home'|'localAppData'; segments: readonly string[] }`; `CliManualCommand { id; tab; label; command }`; `CliSetupEntry { providerId; displayName; cliType: SystemCliType; startCommand; installers: Partial<Record<CliSetupPlatform, CliNativeInstaller>>; installDirs: readonly CliInstallDir[]; manualCommands: readonly CliManualCommand[]; docsUrl; signIn: { primary: 'terminal'|'in-app'; nextSteps: readonly string[] }; accountRequirement: string; troubleshooting: readonly string[] }`; helpers `cliSetupEntry(id)`, `isCliSetupProviderId(x)`, `nativeInstallerFor(id, platform)`.
- Data from research-report.md:5-58 (Claude curl|bash / irm; Codex curl|sh / irm; agy; Copilot darwin+linux only; Kimi). Install dirs: `home/.local/bin` for all; agy also `localAppData/agy/bin` (research 34). Codex/Kimi dirs undocumented: Assumption `home/.local/bin`, detection re-scan is the authority.
- Spec asserts every `scriptUrl` matches `^https://[A-Za-z0-9./_-]+$`, every id is a registry id, Claude rows equal today's strings.
- Files: CREATE `libs/shared/src/lib/providers/cli-setup-catalog.ts`, `.spec.ts`; MODIFY `libs/shared/src/lib/providers/index.ts`.

### 2. RPC + push contracts (Batch 1)

- CREATE `libs/shared/src/lib/types/rpc/rpc-cli-setup.types.ts`:
  - `agent:installCli` `{ providerId }` → `CliInstallStartResult = { ok: true; state: CliInstallState } | { ok: false; reason: 'no-installer'|'already-running'|'unavailable' }`
  - `agent:cancelCliInstall` `{ providerId }` → `{ cancelled: boolean }`
  - `agent:getCliInstallState` `{ providerId }` → `{ state: CliInstallState | null }`
  - `agent:openCliSignIn` `{ providerId }` → `{ ok: true } | { ok: false; reason: 'not-installed'|'no-terminal'|'launch-failed' }`
  - `CliInstallState { providerId; runId; status: 'running'|'succeeded'|'failed'|'cancelled'|'timeout'; startedAt; endedAt?; exitCode?; errorCode?: 'spawn-failed'|'exit-nonzero'|'not-found-after-install'; lines: readonly CliInstallLine[] }` (`lines` capped at 200, each ≤ 500 chars, ANSI stripped); `CliInstallLine { stream: 'stdout'|'stderr'; text }`.
- MODIFY `rpc.types.ts` (registry near 1934, name map near 3976); `message-constants.ts` add `CLI_INSTALL_PROGRESS: 'agent:cliInstallProgress'`; `payload-map.ts` `'agent:cliInstallProgress': CliInstallState`. Assumption: export path of rpc type files (check how `rpc-auth.types.ts` reaches `@ptah-extension/shared`, mirror it).

### 3. Install-dir PATH repair (Batch 2)

- `addPathDirectories(dirs: readonly string[]): boolean` in `fix-path.ts` (all platforms, existing dirs only, case-insensitive dedupe on win32, reuses `mergePath`); `cliInstallDirectories(platform, env, home)` in CREATE `libs/backend/cli-agent-runtime/src/lib/cli-setup/cli-install-dirs.ts` resolves catalog dirs. Electron `bootstrap.ts:292` calls it once after `fixPath()` (finds CLIs installed earlier on Windows).

### 4. `CliInstallRunner` (Batch 2)

- CREATE `libs/backend/cli-agent-runtime/src/lib/cli-setup/cli-install-runner.ts`. Deps: `IProcessSpawner` (`SDK_TOKENS.SDK_PROCESS_SPAWNER`, as `codex-login-composition.ts:71`), `platform`, `CliDetectionService`, `onState(state)` callback, clock.
- argv only: posix `['/bin/bash' | '/bin/sh' as interpreter] -c 'set -o pipefail 2>/dev/null; curl -fsSL "$1" | <bash|sh>' ptah-install <scriptUrl>` (constant script, URL as positional arg); win32 `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand <base64(UTF-16LE "$ErrorActionPreference='Stop'; irm '<url>' | iex")>` (pattern `claude-login-console.ts:94-97,188-189`). stdin ended at once; `cwd` = home.
- One run per provider; 10 min timeout; cancel/timeout kill the tree (Assumption: reuse the agent-sdk tree-kill helper the spawner callers use; grep `treeKill` in `libs/backend/agent-sdk`). Lines coalesced and emitted at most every 150 ms; one timer per active run, cleared on close.
- Exit 0 → `addPathDirectories` → `cliDetection.refresh()` → `succeeded` if the `cliType` row is installed, else `failed`/`not-found-after-install`. Non-zero → `failed`/`exit-nonzero`.

### 5. `CliSignInLauncher` + terminal extension (Batch 2)

- MODIFY `terminal-launch.ts`: add `prepareProgramTerminalLaunch(terminalPath, program, platform)` and `spawnProgramInTerminal(spawner, program, cwd, platform)`: win32 `spawnProcess({ command: program, args: [], userConsole: true })`; darwin `/usr/bin/osascript` with `-e 'on run argv' -e 'tell application "Terminal" to do script (quoted form of item 1 of argv)' -e 'tell application "Terminal" to activate' -e 'end run' <program>`; linux candidates `terminalExecutableCandidates` with `-e`/`--`/`-x` per emulator, reusing the exit probe.
- CREATE `cli-sign-in-launcher.ts`: fresh detection → absolute `path` (else `not-installed`) → launch; never reads terminal output.

### 6. `CliSetupRpcHandlers` (Batch 2)

- CREATE `libs/backend/rpc-handlers/src/lib/handlers/cli-setup-rpc.handlers.ts`, `static METHODS` (4 names), zod `z.object({ providerId: z.enum(CLI_SETUP_PROVIDER_IDS) }).strict()`; invalid → `RpcUserError('…', 'INVALID_PARAMS')` (`interactive-login-methods.ts:52-53`). Injects tokens `CLI_AGENT_RUNTIME_TOKENS.CLI_INSTALL_RUNNER`, `.CLI_SIGN_IN_LAUNCHER`, `TOKENS.WEBVIEW_MANAGER`; broadcasts every state change as `CLI_INSTALL_PROGRESS` (failed broadcast only logged).
- MODIFY `capabilities.ts` (+`'cliSetup'`), `host-profile.ts:90` (`cliSetup: false`), `manifest.ts` (entry beside 595), `register-shared-rpc-handlers.ts` (`registerSingleton`), handlers barrel.

### 7. Electron wiring (Batch 2)

- CREATE `apps/ptah-electron/src/di/cli-setup-composition.ts` (`registerElectronCliSetup`); MODIFY `phase-2-libraries.ts:340`, `expected-resolvable.ts` (2 tokens), `rpc-host-profile.ts` (`cliSetup: true`), `container.smoke.spec.ts` (methods registered), `activation/bootstrap.ts:292`. Tokens added to `libs/backend/cli-agent-runtime/src/lib/di/tokens.ts` + lib index.

### 8. Renderer `CliSetupService` + `CliSetupGuideComponent` (Batch 1)

- CREATE `libs/frontend/core/src/lib/services/cli-setup.service.ts`: `MessageHandler` for `CLI_INSTALL_PROGRESS`; `available = isElectron`; `installState(id)` signal; `install/cancel/openSignIn(id)`; `watchSignIn(id, check: () => Promise<boolean>)` = one 5 s timer per provider, 5 min cap, released on success, timeout, re-call or `DestroyRef`. Register in `app.config.ts` beside line 472.
- MODIFY `claude-code-commands.ts`, `codex-commands.ts` to derive from the catalog (names kept; Codex gains native rows, docs URL per research 69).
- CREATE `libs/frontend/chat/src/lib/settings/providers/cli-setup/cli-setup-guide.component.ts` (OnPush, signal inputs `providerId`, `phase: 'missing'|'signed-out'|'ready'`, `platform`; output `recheck`): account requirement; Install button + Cancel + `aria-live="polite"` log (last 8 lines, expandable, text interpolation only); Sign in button + ordered next-steps; manual commands with `ptah-copy-text-button` + docs link; troubleshooting `<details>`. Codex: in-app sign-in stays primary, terminal shown as "Use a terminal instead". Export from `libs/frontend/chat/src/index.ts`. Assumption: `chat` may import `chat-ui` (check `eslint.config.mjs` depConstraints).

### 9. Onboarding panel (Batch 3)

- MODIFY `connection-options.ts` (install guides and `ANTIGRAVITY_INSTALL_COMMANDS` from catalog), `provider-panel.component.ts` (embed guide for `missing`/`signed-out`; "How to install" modal kept as manual fallback), `install-guide-modal.component.ts` (intro mentions Install for me), `provider-readiness.store.ts` (`recheckProvider(kind)` used as the watch check). Onboarding keeps its 3 cards (D6); Copilot/Kimi get the flow in Settings.

### 10. Settings wizard (Batch 4)

- MODIFY `provider-setup-wizard.component.ts:809-860`: embed guide for the not-installed, provider-session signed-out and Claude signed-out branches; "Open login" becomes the guide's Sign in; Check again kept; `(recheck)` → `emitExternalAction('cli-check')`. MODIFY `providers-connection-setup.service.ts:255-279` copy (native installer, not npm).

## Integration architecture

- Install: button → `agent:installCli` → zod → runner spawn → coalesced pushes → exit → PATH add → `agent:detectClis` refresh → final push → guide emits `recheck` → surface re-reads status (ambient Claude `refresh: true`, `auth:getCodexReadiness`, `auth:getAuthStatus`).
- Sign in: `agent:openCliSignIn` → detected path → terminal → `watchSignIn` polls → success stops the timer.
- State: runner owns in-memory state per provider until app exit; renderer re-reads it with `agent:getCliInstallState` on mount.
- Failure: spawn error/no terminal/timeout give typed reasons with fixed copy and the manual fallback stays visible.
- Observability: logger lines `[cli-setup] install <id> <status> exit=<n>`; no output lines in logs.

## Team-leader handoff

- Executors: B1 frontend-developer (shared + renderer foundation); B2 backend-developer; B3, B4 frontend-developer. Complexity HIGH (4 projects across both sides).
- Ordering: B1 first; then B2, B3, B4 in parallel (file-disjoint).
- Nx projects: `@ptah-extension/shared`, `@ptah-extension/core`, `@ptah-extension/chat`, `ptah-extension-webview` (B1); `@ptah-extension/platform-core`, `@ptah-extension/cli-agent-runtime`, `@ptah-extension/rpc-handlers`, `ptah-electron` (B2); `@ptah-extension/onboarding` (B3); `@ptah-extension/chat`, `@ptah-extension/core` (B4, different files from B1).

| Batch | Write set | Read set | Specs |
| --- | --- | --- | --- |
| B1 | Components 1, 2, 8 files above | research-report.md:1-77; claude-code-commands.ts:1-64; codex-commands.ts:1-24; codex-sign-in.service.ts:1-60; rpc.types.ts:1525-1545,1928-1942,3855-3980,4340-4350; message-constants.ts:355-370; payload-map.ts:225-235,478-495 | `cli-setup-catalog.spec.ts`, `cli-setup.service.spec.ts`, `cli-setup-guide.component.spec.ts` |
| B2 | Components 3-7 files above | terminal-launch.ts:1-338; process-spawner.interface.ts:65-157; fix-path.ts:1-202; cli-detection.service.ts:255-330; interactive-login-methods.ts:1-151; claude-login-console.ts:79-214; manifest.ts:200-220,585-610; codex-login-composition.ts:1-96; expected-resolvable.ts:150-160; lane-plan-limits-rpc.handlers.ts:60-90 | `terminal-launch.spec.ts`, `fix-path.spec.ts` (Assumption: create if absent), `cli-install-runner.spec.ts`, `cli-sign-in-launcher.spec.ts`, `cli-setup-rpc.handlers.spec.ts`, `cli-setup-composition.spec.ts`, `container.smoke.spec.ts`, `host-profile/manifest.spec.ts`, `rpc-allowlist.spec.ts` |
| B3 | Component 9 files | connection-options.ts:1-252; provider-panel.component.ts:1-444; install-guide-modal.component.ts:1-179; provider-readiness.store.ts:1-214 | `provider-panel.component.spec.ts`, `provider-readiness.store.spec.ts`, `connection-choice.component.spec.ts` |
| B4 | Component 10 files | provider-setup-wizard.component.ts:90-120,800-870; providers-connection-setup.service.ts:200-320 | `provider-setup-wizard.component.spec.ts`, `providers-connection-setup.service.spec.ts` |

- Lane verify commands (focused only, no `nx`/`npm run verify` in lanes): `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`; `npx tsc --noEmit --project <project>/tsconfig.lib.json` (apps: `tsconfig.app.json`); `npx eslint <changed files>`. Coordinator afterwards: `npm run verify -- --related -p <projects>`, `npm run verify -- -t lint,typecheck -p <projects>`, and `npm run verify -- -t typecheck-templates -p ptah-extension-webview` after B1/B3/B4.

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| `agent:` prefix + `cliSetup` capability | new prefix; `provider:` | manifest.ts:591-599; allowlist in vscode-core | yes |
| Services in `cli-agent-runtime` | auth-providers; rpc-handlers | owns detection + fixPath | yes |
| Windows sign-in via `userConsole` | ClaudeLoginConsole PowerShell launcher | process-spawner.interface.ts:81-91 | yes |
| Onboarding keeps 3 cards; Copilot/Kimi via Settings | add cards | D6 | yes |
| Cursor/opencode excluded | include | research-report.md:64-73 | yes |
