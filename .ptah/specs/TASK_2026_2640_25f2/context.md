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
