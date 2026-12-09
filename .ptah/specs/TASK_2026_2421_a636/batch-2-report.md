# Batch 2 report — TASK_2026_2421_a636 (backend + Electron wiring)

Backend developer, B2. No git actions were taken. Worktree root: `C:\projects\PtahCode\.claude-worktrees\cli-onboarding-guide`.

## Files

### cli-agent-runtime

- MODIFIED `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/fix-path.ts`: adds `addPathDirectories(dirs): boolean`. It works on every platform and adds only existing directories. Entries go at the end of PATH. Deduplication ignores a trailing separator, and on win32 it also ignores case.
- MODIFIED `.../cli-adapters/fix-path.spec.ts`: 4 new tests: only existing directories are added, nothing changes when nothing is new, win32 case-insensitive dedupe with `;`, and a file is not a directory.
- MODIFIED `.../cli-adapters/index.ts`: exports `addPathDirectories`.
- CREATED `libs/backend/cli-agent-runtime/src/lib/cli-setup/cli-install-dirs.ts`: `cliInstallDirectories(platform, env, home, ids?)`. It resolves the catalog install dirs and dedupes them. `localAppData` is used on win32 only.
- CREATED `.../cli-setup/cli-setup-detection.ts`: `findInstalledCli(deps, entry, mode, { allowBundledCodex })` with the modes `last`, `full-refresh` and `fresh`. See deviation 1.
- CREATED `.../cli-setup/cli-install-runner.ts`: `CliInstallRunner` (`start`, `cancel`, `getState`).
- CREATED `.../cli-setup/cli-sign-in-launcher.ts`: `CliSignInLauncher.open(id)`.
- CREATED `.../cli-setup/index.ts`: the barrel, re-exported from `src/index.ts`.
- CREATED `.../cli-setup/cli-install-runner.spec.ts`: 19 tests.
- CREATED `.../cli-setup/cli-sign-in-launcher.spec.ts`: 11 tests, including `cliInstallDirectories`.
- MODIFIED `libs/backend/cli-agent-runtime/src/lib/di/tokens.ts`: adds `CLI_INSTALL_RUNNER` and `CLI_SIGN_IN_LAUNCHER`.
- MODIFIED `libs/backend/cli-agent-runtime/src/index.ts`: `export * from './lib/cli-setup'`.

### platform-core

- MODIFIED `libs/backend/platform-core/src/utils/terminal-launch.ts`: adds `prepareProgramTerminalLaunch(terminalPath, program)`, `spawnProgramInTerminal(spawner, program, cwd, platform, exists?)` and `ProgramTerminalLaunchResult`.
  - **win32:** `userConsole: true` with the program itself and no args.
  - **darwin:** `/usr/bin/osascript` with `on run argv … quoted form of item 1 of argv`. The path is an argv item, never script source. A non-zero exit maps to `launch-failed` (A4).
  - **linux:** the A8 flag table (gnome-terminal `--`, konsole `-e`, xfce4-terminal `-x`, xterm `-e`, x-terminal-emulator `-e`) runs over the existing candidates that exist on disk. No candidate means `no-terminal`; if every candidate fails, the result is `launch-failed`.
  - Every launch reuses the existing exit probe.
- MODIFIED `.../terminal-launch.spec.ts`: 13 new tests.
- MODIFIED `libs/backend/platform-core/src/index.ts`: exports the new functions and the new type.

### rpc-handlers

- CREATED `libs/backend/rpc-handlers/src/lib/handlers/cli-setup-rpc.handlers.ts`: `CliSetupRpcHandlers`.
  - `METHODS` lists the 4 methods.
  - Params are checked with zod `z.object({ providerId: z.enum(CLI_SETUP_PROVIDER_IDS) }).strict()`. Invalid params throw `RpcUserError(…, 'INVALID_PARAMS')`.
  - Every runner state is broadcast as `MESSAGE_TYPES.CLI_INSTALL_PROGRESS`. A failed broadcast is only logged.
  - A runner throw returns `unavailable`; a launcher throw returns `launch-failed`.
- CREATED `.../handlers/cli-setup-rpc.handlers.spec.ts`: 10 tests. They cover rejection of an unknown id, extra keys such as `command` and `scriptUrl`, `{}`, `null`, `undefined` and a bare string for every method.
- MODIFIED `host-profile/capabilities.ts` (+`'cliSetup'`), `host-profile/host-profile.ts` (`cliSetup: false`), `host-profile/manifest.ts` (entry `cliSetup`, which requires `['cliSetup']`), `register-shared-rpc-handlers.ts` (`registerSingleton(CliSetupRpcHandlers)`), `handlers/index.ts` and `src/index.ts` (exports).

### cli-engine (contract lists; deviation 3)

- MODIFIED `libs/backend/cli-engine/src/lib/rpc/expected-absent.ts`: adds `'cliSetup'`.
- MODIFIED `libs/backend/cli-engine/src/lib/rpc/rpc-surface.spec.ts`: the 4 methods are expected to be absent on the headless hosts.

### ptah-electron

- CREATED `apps/ptah-electron/src/di/cli-setup-composition.ts`: `registerElectronCliSetup`. Lazy `instanceCachingFactory` bindings build the runner and the launcher from `SDK_PROCESS_SPAWNER`, `TOKENS.CLI_DETECTION_SERVICE`, `SDK_TOKENS.SDK_CLI_DETECTOR`, `addPathDirectories` and `resolveCliPath`.
- MODIFIED `apps/ptah-electron/src/di/phase-2-libraries.ts`: calls `registerElectronCliSetup` right after `registerElectronCodexReadinessAndLogin`.
- MODIFIED `apps/ptah-electron/src/di/expected-resolvable.ts`: adds the 2 tokens.
- MODIFIED `apps/ptah-electron/src/rpc-host-profile.ts`: `cliSetup: true`.
- MODIFIED `apps/ptah-electron/src/di/container.smoke.spec.ts`: a new test resolves `CliSetupRpcHandlers` through the composition, checks that the runner and launcher are the bound singletons, checks the 4 registered methods, and checks that phase 2 calls the composition once.
- MODIFIED `apps/ptah-electron/src/activation/bootstrap.ts`: after `fixPath()`, calls `addPathDirectories(cliInstallDirectories(process.platform, process.env, os.homedir()))`.
- MODIFIED `apps/ptah-electron/src/replay/scenario-sanitizer.ts`: `agent:cliInstallProgress` pushes are always dropped, the same as `auth:codexLoginStatus`, because installer output can carry user paths.

## Runner behaviour (as built)

- **Order of checks before a spawn:**
  - The platform must be win32, darwin or linux; otherwise `unavailable`.
  - The catalog must have an installer; otherwise `no-installer`.
  - An active run or a start that is still being checked returns `already-running`.
  - Detection runs in `last` mode; an installed CLI returns `already-installed` (A7).
  - Finally the installer command is built. If winget is not on PATH, the result is `no-installer`.
- **argv:** see the file header. The POSIX script is a constant and the URL is `$1`. Windows uses `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand <b64 UTF-16LE>`. winget uses the A2 argv with the absolute `winget` path. The runner narrows on `installer.kind` before it reads `scriptUrl` or `wingetId`.
- **Spawn:** `cwd` is the home folder, `env` is the process env, and `detached` is true on POSIX so the process group can be killed. stdin is ended at once.
- **Output:** split on CR, LF or CRLF, ANSI stripped with `stripAnsiCodes`, empty lines dropped, at most 500 characters per line and 200 lines. Pushes are coalesced: one flush timer of 150 ms per active run. The 10-minute timeout timer is also per run. Both timers are cleared when the run finishes. A trailing partial line is flushed on close.
- **Cancel and timeout:** the final state is published at once, then `killProcessTree(pid, 'SIGKILL', onError)` runs. A kill error is logged as a warning. A late `close` is ignored.
- **Exit 0:** `addPathDirectories(provider dirs)`, then detection in `full-refresh` mode, which calls `CliDetectionService.refresh()` (A9). The run then ends as `succeeded` or as `failed` with `not-found-after-install`.
- **Non-zero exit:** `failed` with `exit-nonzero` and `exitCode`. A spawn `error` gives `failed` with `spawn-failed`.
- **Log:** `[cli-setup] install <id> <status> exit=<n|none>`. Output lines are never logged; a spec checks this.

## Verification (focused, from the worktree root, logs in `.ptah/tmp/b2-*.log`)

| Command | Result |
| --- | --- |
| `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath …/cli-install-runner.spec.ts …/cli-sign-in-launcher.spec.ts …/fix-path.spec.ts` | runner and launcher: 2 suites, 30/30 passed. After the fix-path change, the re-run was 1 suite, 14/14 passed. |
| `npx jest --config libs/backend/platform-core/jest.config.ts … terminal-launch.spec.ts` | 35/35 passed |
| `npx jest --config libs/backend/rpc-handlers/jest.config.ts … cli-setup-rpc.handlers.spec.ts` | 10/10 passed |
| same config, `host-profile/manifest.spec.ts` | 12/12 passed (the manifest is complete again with the 4 new methods) |
| same config, `rpc-allowlist.spec.ts` | 40/40 passed |
| same config, `register-shared-rpc-handlers.spec.ts` | 4/4 passed |
| `npx jest --config libs/backend/cli-engine/jest.config.cjs … rpc/rpc-surface.spec.ts` | 20/20 passed |
| `npx jest --config apps/ptah-electron/jest.config.ts … di/rpc-surface.spec.ts` | 20/20 passed |
| `npx jest --config apps/ptah-electron/jest.config.ts … di/container.smoke.spec.ts` | Full run: 101 passed, and the one failure was my new test, which was missing the composition call. After the fix, the re-run with `-t "CliSetupRpcHandlers\|resolvable\|EXPECTED"` passed 2/2. |
| `npx tsc --noEmit --project` for `libs/backend/platform-core/tsconfig.lib.json`, `libs/backend/cli-agent-runtime/tsconfig.lib.json`, `libs/backend/rpc-handlers/tsconfig.lib.json` and `apps/ptah-electron/tsconfig.app.json` | exit 0 for all four |
| `npx eslint <all 30 changed or created files>` | 0 errors. The 2 remaining warnings are `max-lines` on `phase-2-libraries.ts` and `scenario-sanitizer.ts`, which were already over the limit on main. The 2 unused-disable warnings I introduced are fixed. |

Notes and checks that did not run:

- Running 4 rpc-handlers suites together in one `--runInBand` process ran out of heap at 2 GB, so I ran them one at a time with `NODE_OPTIONS=--max-old-space-size=4096` (6144 for the Electron smoke spec).
- di-lint (`nx run di-lint:lint`) and the degradation audit were not run, because lanes may not use nx. Every new `@inject` token is bound by `container.register(CLI_AGENT_RUNTIME_TOKENS.…)` in `cli-setup-composition.ts`. Every new `catch` carries a `degradation-audit:` justification comment. The coordinator's inner loop and the pre-push hook cover both checks.
- `@nx/enforce-module-boundaries` was not checked separately. The new imports only use existing edges: cli-agent-runtime → platform-core/shared/vscode-core, rpc-handlers → cli-agent-runtime, and electron → agent-sdk/cli-agent-runtime.

## Deviations

1. **Claude install detection uses `ClaudeCliDetector`, not the `claude` row of `CliDetectionService`.** That row comes from `ClaudeCliAdapter.detect()` (`claude-cli.adapter.ts:146-159`). It reports the SDK's bundled `cli.js`, which every Electron build has. If the runner used it, Claude would always be `already-installed` and "Install for me" could never run. `ClaudeCliDetector` (`SDK_TOKENS.SDK_CLI_DETECTOR`) is the same source as `auth:getAuthStatus` → `claudeCliInstalled`. The `last` mode reads its cache. `full-refresh` and `fresh` call `clearCache()` first. Every other provider uses its `CliDetectionService` row.
2. **Codex:** a row with `codexSource: 'bundled'` is not "installed" for the installer, so the user still gets a real `codex` command. The sign-in launcher does accept the bundled binary, because it can run and its first run signs in. This is my reading of "treat already-installed correctly".
3. **Files outside the listed write set:** I changed `libs/backend/cli-engine/src/lib/rpc/expected-absent.ts` and `rpc-surface.spec.ts`. The CLI surface spec lists every method excluded on the headless hosts. Without the new capability and the 4 methods there, it fails. This is the "allowlist/contract specs that enumerate RPC methods" case in the brief.
4. **Sign-in "fresh detection" probes one CLI:** it uses `getDetection(cli, { waitForFresh: true })`, not `refresh()`, so a sign-in click does not wait on a full rescan of every CLI. The install path still uses `refresh()`, as A9 requires.
5. **No separate `cli-setup-composition.spec.ts`:** the composition is covered by the new `container.smoke.spec.ts` test, which resolves the handler through it.
6. **`addPathDirectories` does not reuse `mergePath`:** `mergePath` compares exactly and uses the host's `path.delimiter`, so it cannot do the case-insensitive win32 dedupe the plan requires. The reason is in the function's doc comment.

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| `ClaudeCliDetector` for Claude install state | `CliDetectionService` `claude` row (always installed) | `claude-cli.adapter.ts:146-159`; `auth-status-cache.ts:211` → `claude-cli-health-probe.ts:104` | yes |
| The runner and launcher are plain classes built by the Electron composition (no `@injectable`) | `@injectable` with injected deps | `codex-login-composition.ts` precedent (`CodexLoginService` built with a deps object); only Electron binds them | yes |
| Per-run state callback (`start(id, onState)`) | a global subscriber | `CodexLoginService.start(opts, onChange)` precedent in `interactive-login-methods.ts:56-59` | yes |
| winget resolved to an absolute path with `resolveCliPath` before the spawn | a bare `winget` command | A2 "winget missing → no-installer" must be known before `start` returns | yes |
| Cancel and timeout publish the final state before the kill finishes | wait for `close` | the user sees the result at once, and a kill that never produces `close` cannot leave the run "running" | yes |
| Install dirs are appended to PATH, not prepended | prepend | a binary the user already relies on keeps winning; detection confirms the new one | yes |

## Out-of-scope observations

- `AuthStatusCache` keeps its Claude-CLI verdict in memory (`ClaudeCliHealthProbe`, plus a 15 s status TTL). After a successful Claude install, `auth:getAuthStatus` can return the old `claudeCliInstalled: false` until that memo expires, unless the renderer's re-read bypasses it. The runner clears the shared `ClaudeCliDetector` cache, but the memo lives inside `AuthRpcHandlers` and has no DI handle. B3 and B4 should confirm that their `recheck` path forces a fresh read (`refresh: true`, or whatever the auth status call offers). Otherwise a small backend hook is needed.
- No replay-sanitizer spec exists for the new drop. `codex-login-composition.spec.ts:170-178` is the precedent for `auth:codexLoginStatus`; adding a similar case was outside the files I own.
