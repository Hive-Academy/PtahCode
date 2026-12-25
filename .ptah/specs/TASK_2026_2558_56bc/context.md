# Run the built-in Pi chat on Windows and macOS

Follow-up of `TASK_2026_2549_3549`, decision 25. The first release of Pi runs on Linux only.

## Why it is Linux only now

- File tools pin directories through `/proc/self/fd`, so that a path cannot change between the approval and the effect.
- The shell tool runs under a Python subreaper, so that detached child processes also stop on abort, timeout and close. It needs `/usr/bin/python3`.
- The controls were tested with real processes on Linux only. No weaker fallback was accepted.

## What this task must add

- Windows: an equivalent file identity check, and a process tree stop. `libs/backend/platform-core/src/utils/windows-job-gate.ts` and the `windows-job-native` library are possible starting points.
- macOS: an equivalent file identity check, and a stop for detached child processes.
- A shell choice for each system, and the same real-process tests that run on Linux.
- The host check in `pi-operations.ts` then reports these systems as supported, and the one-line reason in the settings disappears.

## Not verified

Pi in a packaged application, and in a `utilityProcess` on Windows or macOS.
