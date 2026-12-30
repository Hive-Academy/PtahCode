CI is red because one end-to-end test failed: **`e2e-shard-2`**, where "search keeps locale" timed out after 30 s. The other finished jobs (unit, lint, typecheck, build, e2e-shard-1) passed. The overall run isn't final yet, since e2e-shard-3 and privacy are still running.

The failure is probably flaky, but I can't confirm that from what I have. The test failed on main yesterday, and its history is 1 failure in 20 runs, so a timeout there isn't unusual. A 30 s timeout could also come from a real slowdown in the search or locale path, and I can't rule that out without seeing the diff or the logs.

To settle it:
1. **Check whether PR #42 touches search, locale, or the e2e setup.** If it does, treat the failure as possibly real.
2. **Read the timeout's cause in the shard-2 log.** A timeout waiting for a selector or response points to a hang or a slow path. A failure during a page load or with a slow network points more toward flakiness.
3. **Re-run only `e2e-shard-2`.** If it passes, the failure was most likely flaky. If it fails again on the same step, treat it as a regression from this PR.

I haven't opened the PR diff or the job logs. If you give me the PR branch or the log output, I can check which of these it is.