# PR #1718 review fixes: platform and Electron activation

## #4831359379 (Major): Windows sign-in window has no working stdin/stdout. Verdict: FIXED

**Claim verified.** On win32, `spawnProgramInTerminal` spawned the CLI directly with
`userConsole: true`. `OffThreadProcessSpawner.spawnProcess`
(`libs/backend/agent-sdk/src/lib/helpers/off-thread-process-spawner.ts:1002-1027`) maps that
flag to `stdioMode: 'ignore'` and `windowsHide: false`. For an `ignore` slot 0-2, libuv
opens the `NUL` device and passes it with `STARTF_USESTDHANDLES`. Because Electron has no
console, the child gets a new visible console, but its standard handles are `NUL`. The
window stays blank. The CLI reads EOF on stdin and its prompts are discarded, so an
interactive sign-in cannot work.

**Fix.** Windows now uses the same hidden trampoline as the existing `cmd` terminal launch
in `prepareTerminalLaunch`: `cmd.exe /d /c start "" <program>`, spawned with
`ignoreStdio: true`, which keeps the trampoline hidden. `start` creates a new console and
does not redirect the program's standard handles, so the console it opens is the
program's real stdin/stdout. The existing interactive `cmd.exe` terminal launch already
relies on this behaviour. `cwd` reaches the program through the trampoline's own working
directory, so no path is added to the `cmd` source. `cmd` comes from `ComSpec`, with
`%SystemRoot%\System32\cmd.exe` as the fallback.

Because `cmd` re-parses its command line and Node quotes an element only when it holds
whitespace, a program path that contains `% " & | < > ^` or a line break is refused.
`prepareWindowsProgramLaunch` returns `null` and the launch reports `launch-failed`, so the
guide keeps its manual steps. None of these characters occurs in a normal install path.
The early-exit probe still applies. `start` exits 0 when it hands the program off, which
counts as a launch, and a non-zero exit (for example, the program could not be found)
counts as `launch-failed`. macOS and Linux run the program inside a real terminal
emulator, do not have this flaw, and are unchanged.

Files:
- `libs/backend/platform-core/src/utils/terminal-launch.ts`: new exported
  `prepareWindowsProgramLaunch(program, env)`; the win32 branch uses it; doc updated.
- `libs/backend/platform-core/src/utils/terminal-launch.spec.ts`: the win32 argv test now
  asserts the trampoline argv `['/d','/c','start','',exe]`, `ignoreStdio: true`, and no
  `userConsole` or `needsConsole`. New test: a path with a metacharacter is refused before
  any spawn. New `prepareWindowsProgramLaunch` tests cover the ComSpec/SystemRoot fallback,
  metacharacter refusal and a relative path.

Out of scope, reported only: after this change, `ProcessSpawnRequest.userConsole` in
`libs/backend/platform-core/src/interfaces/process-spawner.interface.ts` has no production
consumer. Its doc ("a console that the user reads and types into") describes behaviour the
spawner does not deliver, because the stdio is `NUL`. Correct that doc or remove the flag;
that also touches agent-sdk's spawner and its spec, which are outside this batch.

## #4831359251 (Minor): installers started during boot can outlive quit. Verdict: FIXED

**Claim verified.** `registerRpcSurface` runs in `wireRuntimePreWindow`, before the window
opens. The runner is registered in phase 2 (`cli-setup-composition.ts`). However,
`refs.cliInstallRunner` was set only in `captureShutdownHandles`, at the end of
`postWindow` after `booter.startOrJoin(...)`. If the user quit during boot, `shutdown.ts:371`
(`refs.cliInstallRunner?.terminateAll()`) found `null`.

**Fix.** The runner capture moved out of `captureShutdownHandles` into a new exported
`captureCliInstallRunner(container, coordinator, logger)`. It uses the same pattern:
`isRegistered`, then `resolve`, then a warn-and-null catch with the degradation-audit
justification. `wireRuntimePreWindow` calls it immediately before `registerRpcSurface`.
Resolving the runner spawns nothing.

Files:
- `apps/ptah-electron/src/activation/wire-runtime.ts`: new `captureCliInstallRunner`; it is
  called before `registerRpcSurface`; the block was removed from `captureShutdownHandles`.
- `apps/ptah-electron/src/activation/boot-coordinator.ts`: the `cliInstallRunner` ref doc
  now records the earlier capture point.
- `apps/ptah-electron/src/activation/wire-runtime.spec.ts`: the runner tests (null when
  unregistered, captured without calling `terminateAll`, resolve failure logged and null)
  now target `captureCliInstallRunner`.
- `apps/ptah-electron/src/activation/wire-runtime.boot-order.spec.ts`: new ordering pin.
  `captureCliInstallRunner(container, coordinator` must precede `registerRpcSurface(` in
  `wireRuntimePreWindow`, and `captureShutdownHandles` must no longer mention
  `CLI_INSTALL_RUNNER`.

`shutdown.ts`, `post-window.ts` and `cli-setup-composition.ts` did not change; the quit
path already reads the ref.

## Checks (worktree, focused only)

| Command | Result |
| --- | --- |
| `npx jest --config libs/backend/platform-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-core/src/utils/terminal-launch.spec.ts` | 1 suite, 39 tests passed |
| `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath .../wire-runtime.spec.ts .../wire-runtime.boot-order.spec.ts .../main.quit-path.spec.ts` | 3 suites, 76 tests passed |
| `npx tsc --noEmit --project libs/backend/platform-core/tsconfig.lib.json` | exit 0 |
| `NODE_OPTIONS=--max-old-space-size=6144 npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` | exit 0 |
| `npx eslint` on the 6 changed files | exit 0, no output |
| `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts` | `TOTAL 0 unsuppressed site(s)` |

Not run: a manual Windows sign-in launch in Electron, because launching Electron was out of
scope for this batch. The win32 behaviour comes from the spawner and libuv stdio semantics
and from the existing `cmd /c start` terminal precedent. Confirm it by hand: click "Sign in"
on Windows and answer the CLI prompt in the new window.
