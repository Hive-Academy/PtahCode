# Context

## Problem

A `ptah-electron` Jest run sometimes ends with no test summary: a few PASS
lines, no FAIL, exit code 1 (seen on 28 and 29 Dec in two unrelated PRs). The
next suite due in both runs was `src/di/pi/pi-composition.spec.ts`.

## Cause (proven)

Specs wait for a child to write its pid with `until(() => existsSync(pidFile))`
and then parse `Number(readFileSync(pidFile, 'utf8').trim())`. The child writes
with `writeFileSync`, which creates the file before it writes. In that gap the
file is empty and the pid is `Number('')`, which is 0. `process.kill(0, 0)` does
not throw, and the `finally` cleanup of the spec runs `process.kill(0,
'SIGKILL')`. Pid 0 addresses the caller's whole process group, so Jest dies
without a summary and Nx only sees a non-zero exit.

Proof: a scratch Jest run in its own session (`setsid`) with a child that writes
its pid 60 ms after it creates the file printed `PARSED PID 0` and the whole
group was killed (exit 137, no summary).

Sites: `pi-composition.spec.ts` (six pid files and three cleanups),
`pi-worker-shells.spec.ts` (`lateChildPid`, kills), `pi-worker.spec.ts`,
`pi-isolation.spec.ts`, `esm-bundle-gate.spec.ts`. In product code the default
`kill` of `pi-worker-shells.ts` and `ts-diagnostics-worker-composition.ts`
(`pid > 0`) did not refuse 0, 1 or negative groups.

## Fix

- `src/di/safe-pid.ts`: `isSignalablePid`, `parsePidText`, `assertSignalablePid`,
  `signalPid`, `signalProcessGroup`. Only integers above 1, other than our own
  pid, may be signalled.
- `src/di/pi/pi-test-pids.ts`: `waitForPidFile` waits until the file holds a
  positive integer above 1 (same 500 x 4 ms budget, nothing longer).
- All pid-file readers and kill cleanups in the specs use the helpers.
- `pi-worker-shells.ts` default `kill` is `guardedKill`; targets parsed from `ps`
  must be signalable and not the host pid. `ts-diagnostics-worker-composition.ts`
  and `pi-isolation.ts` use `isSignalablePid`.
- Specs: helper tests with an empty file first, refused values never reach
  `process.kill`.

No `forceExit`, no silenced logs, no longer timeouts, no exit-code change.
`tunnel-key-core.cjs` (plain CJS root helper) was left as it is: it verifies the
start time of the pid before it signals.

## Product code that could turn a bad value into pid 0 or 1

`killProcessTree` (libs/backend/platform-core/src/utils/process-tree-reaper.ts)
had no guard on POSIX: pid 0 gives `kill(-0)` (our own group) and pid 1 gives
`kill(-1)` (every process the user may signal). Its only caller that reads a pid
from persisted data is the provider-session orphan sweep. It now refuses a pid
that is not an integer above 1, before either `process.kill` call, and tells the
caller through `onError`.
