# Run the webview e2e tests with 4 CI workers

## Why

The webview-e2e job runs 401 Playwright tests with 2 workers on `ubuntu-latest`
(4 vCPUs on a public repository). Measured on 2026-12-28 to 2026-12-29: median job
13.2 min (max 19.7) against a 20 min limit; test step median 10.9 min.

Check on 2027-01-01 of the last 52 successful runs of `webview-e2e.yml` (run duration
from start to end): median 14.7 min, mean 15.4, min 10.4, max 32.7. The reason holds.

## Change

`libs/frontend/webview-e2e-harness/playwright.config.ts`: `workers` is 4 in CI (was 2).
The test set, the retry count (1) and the 20 min limit do not change.

## Not tested locally

The CI runner is the only place that measures this. No e2e run was made locally.

## Proof of gain

Compare run durations of `webview-e2e.yml` on pull requests before and after the merge
(same query: successful runs, start to end). Check that no test is newly flaky
(retries in the report).
