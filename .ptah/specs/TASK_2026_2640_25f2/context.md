# Context

The v2.1.5 publish run 52164380789 failed in its Windows build on attempt 1. One test of
`session-stats-repository.spec.ts` ("never falls back to a full-range synchronous transaction ...
(S5)") exceeded the 5 s Jest default. The other 1313 tests that ran passed. The publish dry run
passed the same test on Windows with the same code; its full suite took 797 s, against 933 s in the
failed run.

## Decision

Set `testTimeout: 30_000` for the library, as `harness-sync` does with 20 s. A limit on one test
would leave the next slow test with the same problem.

## Follow-up, not in this task

- Run this suite on Windows and macOS before a publish (a schedule, or when the library changes).
- Move it to its own job in `publish-electron.yml`, so that a slow test does not cost a full build.

## Added: the macOS build of the same run

Attempt 2 of the run got a macOS runner, and the production renderer build then failed with
`ERR_WORKER_OUT_OF_MEMORY`. The macOS runner has 7 GB, so Node uses a heap limit of about 2 GB.
Measured on Linux: the build fails in the same way with 2048 MB and passes with 3072 and 4096 MB.

- The build and copy steps now set `NODE_OPTIONS=--max-old-space-size=4096`, as `ci.yml` does.
- A dry run from a branch other than `release/electron` now builds macOS unsigned, without the
  `mac-release` environment. Before, its branch rule rejected that leg, so the macOS build was first
  tested in the real publish. A publish still always uses `mac-release`.
