# PR #1718 review fixes — backend (cli-agent-runtime, shared catalog)

Worktree: `.claude-worktrees/cli-onboarding-guide`, branch `feat/cli-onboarding-guide`. No git state was changed.

## Per comment

| Comment | Verdict | Change |
| --- | --- | --- |
| #4831359288, #4831395046 (dash `set -o pipefail`) | Fixed: the claim is valid. `set` is a special builtin, so dash exits on an unknown option, and the `2>/dev/null` redirect does not stop that. | `cli-install-runner.ts`: both POSIX scripts now start with `(set -o pipefail) 2>/dev/null && set -o pipefail;`. The subshell tries the option first, so dash runs on to curl without pipefail. Updated the argv expectations in the spec. |
| #4831395061 (secrets in the installer env) | Fixed: the claim is valid. The spawn passed `this.env` (the live `process.env`). | New `cli-setup/cli-install-env.ts` with `installerEnvironment(env)`. It is an allowlist: PATH, HOME/USER/LOGNAME/SHELL/TERM, TEMP/TMP/TMPDIR, LANG/LANGUAGE, `LC_*`, `XDG_*`, proxy and CA variables, and the Windows system and user folders (SystemRoot, windir, ComSpec, PATHEXT, PSModulePath, USERPROFILE, APPDATA, LOCALAPPDATA, ProgramFiles*, ...). Windows names are matched without regard to case, and each name keeps its original case. The runner spawns with `env: installerEnvironment(this.env)`. `this.env` is still read in full for SystemRoot and LOCALAPPDATA when the runner resolves paths. `agent-sdk`'s `buildSafeEnv` is not reused because it injects provider auth variables. |
| #4831359345 (timeout not enforced during post-install detection) | Fixed: the claim is valid. When the timer found `run.closed`, `stop()` called `onClose` again and started a second, unbounded detection. | Detection now runs once per run (`run.verification ??=` in `onClose`, with the body in `verifyAfterClose`). The timeout callback finishes a closed run as `timeout` (exitCode = close code) and kills nothing, and a later detection result is ignored (`finish` is idempotent). `stop()` now clears the timeout only when it actually kills. A cancel that races a clean exit therefore keeps the deadline over its detection. A timeout that reaches the closed branch of `stop()` finishes as `timeout`. |
| #4831359360 (kill failure stops tracking) | Fixed: the claim is valid. `finish` removed the run from `active`. | New `unkilled` map. On a failed kill, if the installer has not closed, the run is published as `failed` / `kill-failed` and stays in `unkilled`. `start()` returns `already-running` while it is there. The run's `close` event removes it (and logs this). `terminateAll()` also kills `unkilled` runs that are not closed, through the shared `killAtQuit()` helper that I extracted from the old inline code. A confirmed kill still frees the provider at once. |
| #4831359277 (forced refresh waits on a failed old Copilot probe) | Fixed: the claim is valid. `existing.result.then(() => this.probe(cli))` rejected along with the old `ProcessTerminationError`, so the new binary was never probed. | `cli-detection.service.ts`: added `probeAfterPriorCopilot(prior)`. It awaits the old probe. On a `ProcessTerminationError` it waits for `error.exited` for at most `COPILOT_PRIOR_EXIT_WAIT_MS` (10 s, unref'd timer, `settlesWithin` helper) and then probes again. If the child outlives the wait, it rethrows the original error. The scan then shows Copilot unavailable but does **not** cache the result (`teardownFailed`), so it is not recorded as absent. The no-overlap rule is kept. |
| #4831359267 (empty PATH components dropped) | Fixed: the claim is valid. The code split PATH, applied `filter(Boolean)` and rejoined it. | `fix-path.ts` `addPathDirectories`: the filter is used only for the dedupe set. PATH becomes `${existing}${delimiter}${added}`, which keeps the existing text byte for byte. An absent or empty PATH becomes just the added directories. |
| #4831359366 (bare Claude command) | Fixed: the claim is valid. `ClaudeCliDetector.detectInSystemPath()` returns `{ path: cmd }` (for example `claude-code`), and `spawnProgramInTerminal` takes only absolute paths. | `cli-sign-in-launcher.ts`: a non-absolute detector path (checked against the platform's path flavour) is resolved through the optional dep `resolveOnPath` (default `resolveCliPath`, the same resolver the install runner gets in production). Absolute paths go through unchanged. If the name does not resolve, it stays bare, so the terminal's absolute-path check still rejects it, and the result is `launch-failed`. No composition change was needed. |
| #4831359459 (Windows Copilot via winget) | Fixed. Not confirmed on a machine. | Catalog: Copilot `installDirs` gains `{ base: 'localAppData', segments: ['Microsoft','WinGet','Links'] }`. This is where winget puts command links for portable packages installed at user scope, and winget adds that folder to PATH for new shells only. I could not run a clean `winget install GitHub.Copilot` on this machine (no WinGet Packages and Links folder exists here). A machine-scope install (`%ProgramFiles%\WinGet\Links`) is not covered, because `CliInstallDir.base` has no Program Files base. The reviewer asked for confirmation on a real machine before merge. That is still open. |
| #4831359473 (Kimi install dir) | Fixed: the claim is valid. `KimiCliAdapter` already falls back to `~/.kimi-code/bin`. | Catalog: Kimi `installDirs` gains `{ base: 'home', segments: ['.kimi-code','bin'] }`. |

## Decisions

- **No new error code when post-install verification cannot complete** (#5 deadline, #3 timeout). Options: (a) add a `verify-incomplete` `CliInstallErrorCode` with its own copy, or (b) reuse the current states. I chose (b). Evidence: `CliInstallErrorCode` lives in `libs/shared/src/lib/types/rpc/rpc-cli-setup.types.ts`, and the copy lives in `cli-setup-guide.component.ts`. Other agents own both files. A detection deadline now ends as `timeout`. A Copilot probe whose old child is still alive ends as `not-found-after-install` ("cannot find … yet. Restart Ptah, then check again"), the right remedy, and the scan does not cache Copilot as absent. Reversible.
- **Allowlist instead of a secret-pattern blocklist** for the installer env. An allowlist fails closed when a new secret name appears. Reversible.

## Files

- MODIFIED `libs/backend/cli-agent-runtime/src/lib/cli-setup/cli-install-runner.ts`
- MODIFIED `libs/backend/cli-agent-runtime/src/lib/cli-setup/cli-install-runner.spec.ts`
- CREATED `libs/backend/cli-agent-runtime/src/lib/cli-setup/cli-install-env.ts`
- MODIFIED `libs/backend/cli-agent-runtime/src/lib/cli-setup/cli-sign-in-launcher.ts`
- MODIFIED `libs/backend/cli-agent-runtime/src/lib/cli-setup/cli-sign-in-launcher.spec.ts` (also holds the `cliInstallDirectories` tests)
- MODIFIED `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts`
- MODIFIED `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.spec.ts`
- MODIFIED `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/fix-path.ts`
- MODIFIED `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/fix-path.spec.ts`
- MODIFIED `libs/shared/src/lib/providers/cli-setup-catalog.ts`
- MODIFIED `libs/shared/src/lib/providers/cli-setup-catalog.spec.ts`

## Tests added or changed

- Runner: dash-safe argv for bash and sh. An allowlisted env, in which ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, OPENAI_API_KEY and GITHUB_TOKEN are dropped and PATH, HOME, HTTPS_PROXY and LC_ALL are kept. A failed kill keeps ownership: a new start returns `already-running` until close, then the start is allowed. `terminateAll` kills a run whose kill failed, and a second call is idempotent. A timeout during hung detection publishes `timeout` and does not start detection twice; a late result is ignored and the provider is free. A cancel that races a clean exit stays bounded by the timeout. The exit-0 PATH expectation now includes `~/.kimi-code/bin`.
- Detection: the old test "rejects after invalidation" now asserts that the newer probe waits for the old child and then probes. A new test covers a forced scan after a failed older Copilot probe, which ends in a second probe and `installed: true`. A new test covers a bounded wait that expires: the older failure is rethrown and there is no second probe.
- fix-path: existing empty components are kept exactly, and an absent PATH is handled.
- Launcher: a bare `claude-code` is resolved on PATH, and an absolute path is not looked up. `cliInstallDirectories` now covers the WinGet Links and `.kimi-code/bin` folders.
- Catalog: new test for the Kimi and Copilot install folders.

## Checks (focused only; no `npm run verify` and no `nx`)

- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath <detection, fix-path, sign-in-launcher, install-runner specs>`: 94 passed, 1 failed. The failure was the exit-0 PATH expectation, caused by the new Kimi folder. After fixing it, a rerun of `cli-install-runner.spec.ts` gave 34/34 passed. The other three suites passed in the first run.
- `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/cli-setup-catalog.spec.ts`: 11/11 passed.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json`: exit 0. The same for `tsconfig.spec.json`: exit 0. `npx tsc --noEmit --project libs/shared/tsconfig.lib.json`: exit 0.
- `npx eslint <the 11 changed files>`: exit 0, no output.
- `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts`: `TOTAL 0 unsuppressed site(s)`.

## Out of scope

- The fix for #4831359459 still needs a check on a real Windows machine after a clean winget install of `GitHub.Copilot`.
