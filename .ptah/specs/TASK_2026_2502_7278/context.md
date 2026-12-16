# Context — inotify watch exhaustion

## Trigger

On 2026-12-16 the `ptah-desktop` processes held 65,029 of 65,536 inotify watches
(`fs.inotify.max_user_watches`). `fs.inotify.max_user_instances` (128) was near
exhaustion too. Local test runs and the benchmark then failed with `ENOSPC`.

## State

Investigation is complete. The measured evidence, the root causes with
`file:line` references and a ranked fix plan are in
[`investigation-report.md`](./investigation-report.md).

**No product code is changed and no pull request is open.** The task waits for
the user to approve the plan.

## Headline finding

| Source | Watches | Bounded |
| --- | --- | --- |
| `TaskIndexService` chokidar watchers over `.ptah/specs/**`, one per root, one inotify watch **per file** | 41,804 | No — grows with every workspace root and every `tasks:*` request, never released |
| Workspace watch host (`@parcel/watcher`), directories only | 10,031 | Yes — 5 roots maximum, but `.ptah/specs` is not excluded for git-pool roots |

## Fix plan, short form

1. **F1** — watch directories instead of files on Linux, preferably by routing
   `.ptah/specs` through the existing workspace watch host. Saves about 36,000
   watches (89 % per root).
2. **F2** — give `TaskIndexService` a per-root stop and a least-recently-used
   cap, so the count stops growing with the number of agent sessions.
3. **F3** — exclude `.ptah` from the git-root subscriptions. Saves 2,740.
4. **F4** — log the watch budget and warn before exhaustion.
5. **F5** — document the raised-limit workaround until F1 ships.

## Measurement method

Read-only through `/proc`, with the app left running:

- watches per process: count `inotify wd:` lines in `/proc/<pid>/fdinfo/*`;
- watched paths: parse `ino:` and `sdev:` from each line, then join the inode
  numbers against `find /home/abdo /opt/Ptah /tmp -xdev -printf '%i %y %p\n'`.

The helper scripts stay in `.ptah/tmp/inotify/` (git-ignored):
`parse_fdinfo.py`, `resolve.py`, `breakdown.py`, `detail.py`.

No system value was changed, and Ptah was not stopped, restarted or signalled.
