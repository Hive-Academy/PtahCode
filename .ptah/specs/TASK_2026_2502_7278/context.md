# Context — inotify watch exhaustion

## Trigger

On 2026-12-16 the `ptah-desktop` processes held 65,029 of 65,536 inotify watches
(`fs.inotify.max_user_watches`). `fs.inotify.max_user_instances` (128) was near
exhaustion too. Local test runs and the benchmark then failed with `ENOSPC`.

## State

The investigation is complete and the fix is implemented on
`fix/file-watcher-limit`. The measured evidence and the root causes are in
[`investigation-report.md`](./investigation-report.md).

## Headline finding

| Source | Watches | Bounded |
| --- | --- | --- |
| `TaskIndexService` chokidar watchers over `.ptah/specs/**`, one per root, one inotify watch **per file** | 41,804 | No — grew with every workspace root and every `tasks:*` request, never released |
| Workspace watch host (`@parcel/watcher`), directories only | 10,031 | Yes — 5 roots maximum, but `.ptah/specs` is not excluded for git-pool roots |

## What the fix does

| Part | State | Effect |
| --- | --- | --- |
| **F1** — `.ptah/specs` is watched through `IWorkspaceWatcher` (directories), not `createFileWatcher` (one watch per file) | done | about 5,500 watches saved per root, 89 % |
| **F2** — `TaskIndexService.stop(root)` plus a soft least-recently-used cap of 8 roots | done | the count stops growing with the number of agent sessions |
| **F3** — exclude `.ptah/specs` from the git-root subscriptions | **deferred** | see [`f3-deferral.md`](./f3-deferral.md): it would cost a live Git status signal for carrier edits made outside Ptah |
| **F4** — `watch-budget` and `watch-budget-high` notices from the watch host | done | the cost of each root is logged, and a warning precedes exhaustion |
| **F5** — `docs/development/linux-inotify-limits.md` | done | the contributor workaround, with a pointer to the cause |

Expected result at the measured root count: about 51,800 watches fall to roughly
15,000. The watches F3 would have saved stay until the user decides the trade in
`f3-deferral.md`.

Two limits of the F4 report, stated so nobody reads more into a log line than it
says: the probe counts ONE process, not the whole user, so a session can still
meet a ceiling that another program filled; and it is sampled per subscribe, so
it cannot see growth between two subscribes.

## How a root with no watch host is handled

The `createFileWatcher` path stays as the fallback, so correctness does not
depend on the host:

- **No `IWorkspaceWatcher` registered** (the Electron host only registers it when
  a watch host is configured, and the CLI likewise) — the fallback is armed, as
  before this change. On Windows and macOS that is one recursive `fs.watch`
  handle, so the fallback is cheap exactly where chokidar is not used.
- **The host refuses the subscription** (`watch()` throws, a degraded adapter) —
  the warning is logged and the fallback is armed.
- **`.ptah/specs` does not exist yet** — the directory cannot be subscribed, so
  the fallback is armed. `planGlobWatch` walks up to the nearest existing
  ancestor and prunes every branch that cannot lead to `.ptah/specs`, so this
  watches a handful of directories, not the workspace tree. The first
  `ensureStarted` after the directory appears swaps it for a host subscription.
- **A degraded host** reports `overflow` on a fixed cadence, which this service
  turns into one full rebuild each time, so the index stays correct while the
  host recovers.

## Measurement method

Read-only through `/proc`, with the app left running:

- watches per process: count `inotify wd:` lines in `/proc/<pid>/fdinfo/*`;
- watched paths: parse `ino:` and `sdev:` from each line, then join the inode
  numbers against `find /home/abdo /opt/Ptah /tmp -xdev -printf '%i %y %p\n'`.

The helper scripts stay in `.ptah/tmp/inotify/` (git-ignored):
`parse_fdinfo.py`, `resolve.py`, `breakdown.py`, `detail.py`.

The running app still holds the OLD watchers: a process cannot reload its own
code. The numbers above can only be re-measured after the user restarts Ptah,
which this task does not do.

No system value was changed, and Ptah was not stopped, restarted or signalled.
