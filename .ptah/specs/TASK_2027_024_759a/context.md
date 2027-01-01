# Make the Pi worker command stop spec independent of runner speed

## What failed
On a Windows runner the test "pinned Pi worker > stops a running command and its children
after transport failure" failed once and passed on the rerun. The failed log shows that the
test body finished (4.7 s, like its neighbours). The 43 s is the run time of the whole spec
file. The error came from the cleanup after the test:

    EPERM, Permission denied: '...\Temp\ptah-worker-spec-XXXXXX'
      at dispose (pi-worker.test-support.ts) -> rmSync(scratch)

## Cause
The test waits by events: `up.txt`, the pid file, the worker exit and "the writer is gone".
It never waited for the rest of the killed process tree. Windows refuses to delete a
directory while a process that was just killed still has it as its working directory, and the
process object can outlive the kill for a moment. `rmSync` was called once, without a retry.
The `finally` that ran `rmSync` also hid a failed `check()` when both failed.

## Change
- `pi-test-cleanup.ts`: `removeWhenReleased` tries again only after EPERM, EBUSY or
  ENOTEMPTY, until the directory is released. Any other error, and a directory that is still
  held at the 10 s deadline, is thrown. The deadline stays inside the 30 s test timeout. A process that really stays alive still fails the test.
- `dispose` in `pi-worker.test-support.ts` uses it, and keeps a failed `check()` as the first
  error.
- No assertion of the spec changed. The test still proves that the writer is gone and that
  `late.txt` was never written.

## Not changed
The Windows command still sleeps 4 s before it writes `late.txt`. That time is the meaning of
"stopped before it could write", not a wait. The failed run did not fail there.

## Proof
The new `pi-test-cleanup.spec.ts` covers the retry, the deadline and the errors that are not
retried. The EPERM itself cannot be reproduced on Linux.
