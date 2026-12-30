CI is red because of one job: **e2e-shard-2**, where the test "search keeps locale" timed out after 30 s. The other finished jobs (unit, lint, typecheck, build, e2e-shard-1) passed. e2e-shard-3 and privacy are still running, so more failures could appear.

The test has failed once in its last 20 runs on main, so it may be flaky. One failure on main doesn't prove that for this PR, though. I haven't read the shard-2 log, so I can't tell whether the timeout is a slow or missing element, a hung request, or a real regression.

Next steps:
1. Open the e2e-shard-2 log and find where the test stalled.
2. Re-run that job once. If it passes, treat it as a flake. If it fails again, run "search keeps locale" locally.

I can pull the log if you give me the CI access or the log file.