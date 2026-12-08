# Code review: PR #1718 review fixes (uncommitted diff)

Scope: whole diff plus untracked `cli-install-env.ts`, read only. No checks were run.

Verdict: REVISE (1 Moderate, 4 Minor). Everything else resolves its comment without a new defect that I could find.

## Moderate

### M1. Copilot probe deadline expiry still ends the install as `not-found-after-install`
- File: `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts:461-466` (rethrow) with `:348-352` (scan maps it to `unavailable`) and `cli-install-runner.ts:532-539`.
- Scenario: the older Copilot probe rejects with `ProcessTerminationError` and its child outlives `COPILOT_PRIOR_EXIT_WAIT_MS` (10 s). `probeAfterPriorCopilot` rethrows. `doDetectAll` turns it into an unavailable Copilot row, correctly uncached via `teardownFailed`. `verifyAfterClose` then sees `installed === false` and publishes `failed` / `not-found-after-install`, although winget succeeded.
- The comment asked for the opposite: "If the deadline expires, report that verification could not complete rather than treating the binary as absent." The retry path is fixed. The deadline path is not.
- Fix: carry a "could not verify" signal. Either add an optional field on the unavailable row, or let `findInstalledCli` / the runner distinguish it. Then publish a distinct outcome: an existing code such as `unavailable`, or a new `CliInstallErrorCode` such as `verify-incomplete`. The UI copy should say "Installed, but Ptah could not confirm it. Re-check." and keep the Re-check path. The minimal alternative is a runner-side check: when the scan reports Copilot unavailable and the detection flagged teardown failure, do not claim `not-found`.
- Comment id: this is the "Run the post-install Copilot probe after the older probe fails" comment (Major, Heavy lift). Retry is resolved. The deadline requirement is NOT resolved.

## Minor

### m1. Windows `start` argument: refusal list is incomplete
- File: `libs/backend/platform-core/src/utils/terminal-launch.ts` (`prepareWindowsProgramLaunch`, regex `/[%"&|<>^\r\n]/`).
- Node quotes the argv element only when it contains whitespace. For an unquoted path, `cmd` treats `,` `;` `=` as argument delimiters, and `!` expands if the user's registry enables DelayedExpansion (`/d` skips only AutoRun). Example: a profile folder `C:\Users\a,b\.local\bin\claude.exe` makes `start` see a truncated program. This is a correctness failure (`launch-failed` or the wrong program), not an injection. `& | < > ^ % "` are blocked, and I found no way to inject through the program path.
- Fix: add `,;=!` to the refusal set (the guide then keeps the manual steps). Or always wrap the program in quotes via `windowsVerbatimArguments`. Refusing is the cheaper option.
- Args: `spawnProgramInTerminal` passes no catalog args, only the program. The trampoline argv is `['/d','/c','start','',program]`, so no catalog text reaches `cmd`.
- cross-spawn `_parse` leaves a real `cmd.exe` unchanged, so no double quoting. `windowsHide: true` hides only the trampoline. `cwd`, `ignoreStdio` and a zero exit inside the probe window map to `launched`, and a non-zero exit maps to `launch-failed`.

### m2. A `kill-failed` run has no way to retry the kill
- File: `cli-install-runner.ts:179-181`, `:209-213`, `:593`.
- Scenario: the kill fails (EPERM) and the run is published `failed` / `kill-failed`. The run is tracked in `unkilled`, so Start returns `already-running` and `terminateAll()` still kills it. That part is correct. But `cancel()` looks only at `active`, so the user cannot retry the kill and is stuck until the installer closes or the app quits. The UI text "An install is already running." beside a `failed` row can confuse.
- Fix (optional): let `cancel()` also kill an `unkilled` run, or tell the user to close the installer window or quit Ptah.
- Verified OK: close clears `unkilled` (`:419`), and `stopping` runs skip `onClose`. A run that closes before the failure is recorded is not added. `terminateAll` skips closed runs and clears the `unkilled` map.

### m3. `captureCliInstallRunner` is a single attempt
- File: `apps/ptah-electron/src/activation/wire-runtime.ts:611-635`.
- The capture now runs once, before the RPC surface, and the retry in `captureShutdownHandles` is gone. If resolving the runner throws early, for example because the spawner token is not ready, the ref stays `null` for the whole session while `agent:installCli` is live. The old code had the same single attempt, but it ran after the surface existed. Low probability: phase 2 registers the token before `wireRuntimePreWindow`, and failure is logged at warn.
- Fix: also call it from `captureShutdownHandles` when `refs.cliInstallRunner === null`, or log at error level.

### m4. `addPathDirectories` can move an empty PATH component
- File: `cli-agents/cli-adapters/fix-path.ts:213-218`.
- An existing PATH of `a:` with an added `d` becomes `a::d`. The empty component, which means cwd on POSIX, is preserved but now sits in the middle. Harmless, and the previous behaviour dropped the empty component altogether (arguably safer). The new behaviour is the one the comment requested.
- Fix: none required.

## Checked and found sound

- **Pipefail:** `(set -o pipefail) 2>/dev/null && set -o pipefail;` is correct. dash exits only the subshell, the `&&` skips, and curl still runs. bash still enables pipefail. The `$1` URL handling is unchanged.
- **Installer env:** `cli-install-env.ts` matches names case-insensitively, so lowercase `http_proxy` works. It keeps PATH, HOME, TMP, the proxy and CA variables, the Windows system folders, `LC_*` and `XDG_*`. It excludes `ANTHROPIC_*`, `OPENAI_*` and the other provider secrets. It covers what winget, PowerShell `irm | iex` and curl need. A secret placed in a proxy URL is still passed, which is inherent to proxies.
- **Timeout during detection:** the closed branch in the timer callback calls `finish('timeout')`. A later `verifyAfterClose` result is dropped by the `finished` guard, and `stop()` has the same closed and timeout branch.
- **`quitting` / `terminateAll` / `onClose`:** unchanged semantics. The unkilled loop is covered. `killAtQuit` is shared.
- **Launcher bare-name resolution:** absolute paths are kept. A bare name is resolved through `resolveCliPath`. A name that does not resolve stays bare and the terminal launch rejects it as `launch-failed`.
- **Catalog dirs:** `WinGet\Links` is under localAppData and `~/.kimi-code/bin` is under home. Both are fine.
- **Boot order:** the capture sits before `registerRpcSurface`. The removal from `captureShutdownHandles` does not leave a second overwrite of the ref.
- **Frontend guide:** the sync `signInPending` guard is set before the await and cleared in `finally`. The destroyed check after the await prevents an orphan watch.
- **`providers-connection-setup.service`:** a silent poll returns early while a visible check is running. It does not bump the generation, and a visible start makes it discard through the 'Superseded' throw, which `readSection` swallows silently. The wizard waiter resolves from the visible check's store change. This matches the comment.
- **`provider-readiness.store`:** `sessionReading` is cleared only by the newest non-silent read. Superseded reads do not clear it, and silent reads never set it. `heldViews` snapshots the shown verdict. A visible start releases it, and `finally` releases it only for the current epoch. A throwing silent poll no longer leaves the cards on checking.
- **e2e fixture:** the `auth:getScope`, kimi row and `agent:getCliInstallState` answers are plausible. Types were not verified (not run).

## Comment ids

All 17 are addressed except the Copilot deadline requirement (M1). I could not map every numeric id from the truncated comment file, so I list that one by title.
