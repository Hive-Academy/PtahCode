# Workflow speed-up: measurements and ranked plan

## Data window and sources

- GitHub Actions, 2026-12-28 10:00 to 2026-12-29 19:00 UTC (about 33 hours):
  586 workflow runs, 2,728 jobs, step timings of 12 sampled runs, annotations of
  12 cancelled macOS jobs, commit statuses and check runs of 97 PR heads.
- 19 merged PRs with CI data in the window; 32 PR runs with the affected
  project list of the test shards.
- Local verify lock: 2,214 "lock slot acquired after Ns" lines from verify
  logs (2026-12-27 to 2026-12-29).
- Release: the last 15 runs of `publish-electron.yml`.

## Measured facts

| Fact | Value |
| --- | --- |
| Jobs per PR push (all workflows) | about 20 jobs, about 170 runner-minutes |
| CI workflow per PR push | 11 jobs, 110 runner-minutes |
| Electron E2E per PR push | 6 jobs, 45 runner-minutes |
| Linux queue wait, first attempt | mean 11.2 min, p75 12.9, p90 33.0, max 162 |
| Linux jobs queued, 29 Dec 13:30-18:00 UTC | 43 to 107 while about 20 jobs ran |
| CI wall time of a green PR run | median 37.7 min, mean 57.6, p90 118 |
| Same, without the macOS job | median 21.9 min, mean 30.8, p90 61 |
| Last job of a green PR run | macOS job in 16 of 31 runs |
| CI attempts whose only bad jobs were a cancelled macOS job | 44 of 149 (any cancel reason) |
| Minutes from macOS job creation to its cancel | mean 36, median 22, sum 26 hours |
| Lost CI PR attempts by cause (job annotations, 149 attempts) | no runner 33 (22%), replaced head 25 (17%), real failure 20 (13%), manual cancel 13 (9%), time limit 0 |
| Lost Electron E2E PR attempts by cause | replaced head 15, manual cancel 6, real failure 3 |
| Actions cache store | 11.1 GB in 34 entries against the 10 GB quota; oldest Nx entry about 1 hour old; no typecheck Nx entry left |
| Cache entries saved by PR runs | node_modules 643 to 939 MB, Electron E2E node_modules 764 MB, Playwright 270 MB, Nx checks about 500 MB per push |
| Cache keys with no main entry | Electron E2E node_modules (`node-modules-v2-`) and Playwright: every PR saves its own copy |
| Same key, different content | webview-e2e (`npm ci` with scripts, 939 MB) and setup-ci (`--ignore-scripts`, 643 MB) share `node-modules-Linux-<hash>` |
| Electron E2E dependency install on a cache miss | 132 shard jobs, 35 s install plus 61 s native rebuild |
| webview-e2e job | median 13.2 min, p90 16.0, max 19.7 against a 20 min limit; test step median 10.9 min (401 tests, 2 workers); install 3.6 min on a cache miss |
| Pushes per merged PR | mean 3.2, median 2, p90 6 |
| Last push to merge | median 91 min, mean 131 |
| CI end to merge | median 13 min |
| CI runs on main (push) | 20 runs, 67 runner-minutes each, never cancelled |
| Failed CI steps, PR runs | 12 test shards, 6 degradation-audit, 1 ui-class-audit, 1 typecheck, 1 task carriers, 3 Windows real-git |
| Test shard failures from whole-tree guard specs | 4 of the 7 identified (permission write sites x2, settings-core TC-18, task-specs contract guard) |
| Tests and lint in CI | run with `--skip-nx-cache` since 2026-12-26 (guard specs read files outside their task hash) |
| PtahCode Review final status | error 49, failure 9, success 9, pending 2 (69 heads); 41 errors say "4 of 4 lenses ran" |
| Projects affected per PR run | real-git projects in 30 of 32, ptah-electron in 28 of 32 |
| Local verify lock wait | mean 0.7 min, p90 1.9, max 8.5 over 2,214 checks |
| Pre-push hook run time | 7 to 11 s (plus 28 to 38 s lock wait in the two sampled logs) |
| Child session `steer` mode | queues until the running turn ends (`session-spawner.service.ts` deliverMessage) |
| Last release (v2.1.5) | 8 failed publish runs over about 2 days before one passed |

## Five largest time losses

1. Linux queue wait at peak: p90 33 min per job, up to 162 min. Demand per push
   (about 20 jobs) is larger than the runner capacity when many PRs are live.
2. The macOS job: it adds 16 min to the median CI wall time (27 min mean,
   57 min p90). 22% of CI attempts fail only because GitHub did not give it a
   runner, about 36 min lost each, and then a rerun waits again.
3. Fast guards that fail only in CI: 12 failures in 33 hours (degradation-audit,
   ui-class-audit, whole-tree guard specs, task carriers). Each one costs a full
   CI cycle (median 38 min wall) and a new push of about 20 jobs.
4. Every push reruns every affected test: 3.2 pushes per PR, and tests and lint
   skip the Nx cache, so unchanged projects run again (about 35 runner-minutes
   of test shards per push).
5. CI runs on main: 20 runs of 67 runner-minutes each in 33 hours; during merge
   bursts 5 to 7 of them wait in front of PR jobs.

## Ranked plan

Savings marked "est." are estimates from the measured values above.

| # | Bottleneck | Measured cost | Cause (evidence) | Fix | Expected saving | Risk to accuracy | Effort | Proof of gain |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Fast guards fail only in CI | 12 CI round trips / 33 h | Local related-test runs do not select whole-tree guard specs; guards are not in any tracked local command | `npm run preflight`: the fast guards of the CI `checks` job, task carrier check and the whole-tree guard specs, in one command under the verify lock; pre-push runs the fast guards | est. 8 of 12 round trips, about 5 h PR latency and 1,400 runner-minutes per day | None, adds checks | S | Count CI failures of these steps for 3 days after the merge |
| 2 | macOS "not acquired" cancels need a manual rerun | 33 of 149 attempts | GitHub macOS capacity; rerun depends on a private polling script | Tracked workflow on `workflow_run`: when the only bad jobs of a CI run of the current PR head are "not acquired", rerun its failed jobs (attempt limit) | est. 2 to 10 min per event, and no stall while no session watches | None, the same jobs run | S | Time from cancel to rerun start, before and after |
| 3 | Every push reruns all tests | about 35 runner-min per push | `--skip-nx-cache` because guard specs read files outside their inputs | Declare the inputs of the whole-tree guard specs (list from item 1), then drop `--skip-nx-cache` for tests | est. 40 to 60% of test shard minutes on re-pushes | Medium: a missed input gives a stale pass; needs a guard that fails on an undeclared cross-project read | L | Cache hit rate and shard minutes on re-pushes |
| 4 | macOS job on the PR critical path | +16 min median, +57 min p90 per CI run | Scarce GitHub macOS runners | Proposal: run the macOS job on PRs only for OS-sensitive paths; keep it on every main run and before a release | est. 16 min median, 27 min mean per PR | Coverage before merge goes down for macOS-only defects | S | CI wall time with and without macOS |
| 5 | Main runs queue in front of PRs | 20 x 67 runner-min / 33 h | One concurrency group per main commit, never cancelled | Proposal: one group for main pushes; GitHub keeps the running one and the newest pending one | est. 30 to 50% of main run minutes during bursts | A broken middle commit is caught one run later, still after merge | XS | Main runs per day, PR queue wait at peak |
| 6 | Each PR is tested alone, then again on main | about 67 runner-min per merge | No merge queue; the main run repeats the PR run | Proposal: GitHub merge queue (repository setting); the main run can then skip trees that the queue tested | est. most main runs, plus automatic merges | Low; needs a ruleset change | M | Merges per hour, main runs per merge |
| 7 | Urgent message to a busy child waits for its turn end | over 1 hour once | `steer` maps to "held-until-turn-end" | Deliver `steer` into the running turn where the adapter supports it, like the chat "Send now" | est. up to the length of one turn per urgent fix | Low; product change with tests | M | Message delivery time in child sessions |
| 8 | PtahCode Review ends in error | 49 of 69 heads | A partial review (all lenses ran, prompt truncated) is always `error`, so Critical/Major findings show as error | Map "all lenses ran, findings posted" to failure or success with a caveat in the text | Little time; clearer merge signal | Positive | S | Status mix over the next PR heads |
| 2a | Cache store over quota, caches evicted within about 1 hour | 11.1 of 10 GB; about 1 GB saved per PR for keys that main never saves | PR runs save node_modules and Playwright; Electron E2E and Playwright keys have no main producer | Main-only cache producers (a small workflow on main pushes that change package-lock.json) and restore-only steps on PRs; one key per install flavor | est. 1.6 min per Electron E2E shard on a miss, and the Nx caches stay warm | None, same contents | S | Cache usage, entry ages and install-step runs |
| 2b | webview-e2e near its 20 min limit | median 13.2, max 19.7 min; one run cancelled at the limit | 401 tests on 2 workers on a 4 vCPU runner; a cache miss adds 3.6 min | Playwright workers 2 to 4 in CI, and restore the shared node_modules cache | est. 4 to 6 min per run, and no more limit cancels | Low: check for new flaky tests in the first runs | XS | Test-step time and retries after the change |
| 9 | Release blockers found only during the release | 8 failed publish runs before v2.1.5 | No regular publish dry-run on main | Proposal: a weekly publish dry-run on main (build and package, no release) | est. 1 to 2 days per release | None; uses macOS and Windows runners | S | Failed publish runs per release |

## Rejected ideas (small saving)

- More verify lock slots: the measured wait is 0.7 min per check on average.
- Project-level affected filters for the real-git or Electron E2E jobs: the
  projects are affected in 28 to 30 of 32 PR runs.
- Build the Electron E2E app once and share it: saves about 8 runner-minutes
  per push but adds a serial job that waits in the same queue.
- Faster pre-push hook: it runs 7 to 11 s.
- Fewer test shards: setup is about 40 s of a 6 to 10 min shard.
- Handoff cost: no measured data in this window; not a surgical fix.
