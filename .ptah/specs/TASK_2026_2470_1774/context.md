# Context - TASK_2026_2470_1774 (GitHub issue #1774)

## The issue

`mcp-bench` `src/transport/host-launcher.spec.ts` ›
"launchBenchHost › guard mode › catches a real-path handle the bench host
released before the stop" fails intermittently on CI `test (shard N/4)`
(the suite takes ~57 s). It failed on unrelated PRs on 2026-12-12:
#1773 (run 48998776504, shard 4) and #1767 (run 49000084871, shard 1);
`gh run rerun --failed` passed both times. Neither PR touched `mcp-bench`.

## What the test does

The fixture host (`FIXTURE_HOST`, mode `hold-real-briefly`) opens a handle on
a file under the fake real `~/.ptah` and keeps it open until it sees a release
file, then closes it and writes `<release>.done`. The test wraps the platform
open-handle probe to observe tree samples, launches the host with
`sampleIntervalMs: 100`, and after one sample writes the release file. The
bench run must then still fail at `host.stop()` with
`BenchHeldRealStateError`: the guard has to remember a real-path handle that
was open during the run but gone before the stop.

## Root cause found

Sampling starts at spawn (`guard.watch(child.pid)` in `launchBenchHost`,
right after `spawn`), while the fixture only opens its handle in the HTTP
listen callback, just before the ready line. The test waited for
`treeSamples >= 1` - *any* completed sample - so a sample that completed
before the host opened the handle satisfied the wait. The test then released
the handle immediately, and the only samples that could have seen it were
already over. On CI's linux runners the `/proc` probe completes in
milliseconds, so several samples fit between spawn and ready; on a loaded
shard the host can take longer than one 100 ms sample interval to boot, which
is why it is intermittent and passes on rerun. On a Windows developer
machine the PowerShell probe takes about a second, which is why it did not
reproduce there.

## The fix

Wait for the event that actually matters: a tree sample whose `open` list
contains the guarded real path (`sawRealPath`), polled with the existing
bounded `waitFor` deadline (30 s). Only then release the handle and stop the
host. The assertion itself is unchanged and not weakened: the stop must still
reject with `BenchHeldRealStateError`, which can now only come from a sample
that saw the handle while it was held.

## Where the work lives

- Worktree: `F:\My Apps\PtahCode\.claude-worktrees\mcp-bench-guard-flake`,
  branch `test/mcp-bench-guard-flake`.
- Nx project: `mcp-bench` (`tools/mcp-bench/project.json`).
- Changed file: `tools/mcp-bench/src/transport/host-launcher.spec.ts`.
