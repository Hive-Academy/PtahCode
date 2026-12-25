# Decisions - TASK_2026_2470_1774

## Decision 1: wait for a sample that saw the handle, not for any sample

**Problem.** The test waited for `treeSamples >= 1` before releasing the
fixture's handle on the real path. Sampling starts at spawn, but the handle
opens only just before the ready line, so a sample that finished during boot
satisfied the wait without ever having been able to see the handle. The
release then closed the handle before any later sample could catch it, and
`host.stop()` resolved instead of rejecting.

**Options.**

1. Raise the jest timeout / `waitFor` deadline. Rejected: the failure is not
   a timeout; the wait returns too early, so a longer deadline changes
   nothing. There is no measured evidence that any timeout is too small.
2. Keep counting samples but only count ones that start after `launch()`
   resolves. Fixes the boot window, but still assumes a sample that starts
   after the handle exists must see it; if the probe cannot name the handle
   (per-handle timeout), the release still races the only useful sample.
3. **(Chosen)** Wait until a tree sample's `open` list actually contains the
   guarded real path (`sawRealPath`), using the existing bounded `waitFor`
   poll (25 ms poll, 30 s deadline). Then release. This waits on the event
   the test depends on - the guard having observed the handle - so the
   release can never precede it, on any platform or machine load.

**Why it does not weaken the test.** The final assertion is unchanged:
`host.stop()` must reject with `BenchHeldRealStateError`. After the release
the handle is closed, so that error can only come from the `held` entry
recorded by an earlier sample - exactly the "released before the stop"
behaviour the test exists to prove. If the probe never names the handle, the
bounded wait fails the test rather than letting it pass vacuously.

**Path comparison.** `realFile()` is the exact path the fixture opens. On
linux `/proc/<pid>/fd` readlink returns that string, so equality is exact. On
win32 `GetFinalPathNameByHandleW` returns the canonical path, which can
differ in case from the temp path, so the comparison is case-insensitive
there.

**Reversible.** Yes: one test file, no production code changed.

## Evidence

Machine: Windows developer host (win32, PowerShell handle probe ~1 s per tree
sample). The flake did not reproduce here in single runs before the fix -
consistent with the analysis that it needs a fast probe (CI linux) or a very
loaded host - so the evidence is the deterministic reasoning above plus the
runs below.

### Repeated runs of the fixed test (the flake's own test)

Command (12 times in a loop):

```
npx jest --config tools/mcp-bench/jest.config.ts --runInBand --coverage=false
  --runTestsByPath tools/mcp-bench/src/transport/host-launcher.spec.ts
  -t "catches a real-path handle"
```

Result: **12/12 passed**.

```
run  1: PASS  Tests: 63 skipped, 1 passed, 64 total  Time: 9.563 s
run  2: PASS  Tests: 63 skipped, 1 passed, 64 total  Time: 9.505 s
run  3: PASS  Tests: 63 skipped, 1 passed, 64 total  Time: 9.766 s
run  4: PASS  Tests: 63 skipped, 1 passed, 64 total  Time: 9.619 s
run  5: PASS  Tests: 63 skipped, 1 passed, 64 total  Time: 9.563 s
run  6: PASS  Tests: 63 skipped, 1 passed, 64 total  Time: 9.575 s
run  7: PASS  Tests: 63 skipped, 1 passed, 64 total  Time: 9.477 s
run  8: PASS  Tests: 63 skipped, 1 passed, 64 total  Time: 9.567 s
run  9: PASS  Tests: 63 skipped, 1 passed, 64 total  Time: 9.601 s
run 10: PASS  Tests: 63 skipped, 1 passed, 64 total  Time: 9.537 s
run 11: PASS  Tests: 63 skipped, 1 passed, 64 total  Time: 9.577 s
run 12: PASS  Tests: 63 skipped, 1 passed, 64 total  Time: 9.635 s
```

### Normal single run of the whole spec file

Command: the same jest invocation without `-t`.
Result: **1 suite passed, 64/64 tests passed**, 29.99 s.

### Scoped gates

- `npm run verify -- -t test -p mcp-bench` - exit 0, Nx: 1 task succeeded
  (`mcp-bench:test`, 2m 56s).
- `npm run verify -- -t lint,typecheck -p mcp-bench` - exit 0, Nx: 2 tasks
  succeeded (21.7 s).
