# Linux workaround for inotify watch limits

If tests or the benchmark fail with `ENOSPC` while starting a file watcher,
your Linux account may have exhausted `fs.inotify.max_user_watches` even
when the disk has plenty of free space.

## Check watch usage

Read the limit, then replace `12345` with the PID of the process you want
to inspect, such as the Electron main process.

```sh
cat /proc/sys/fs/inotify/max_user_watches
pid=12345
awk '/^inotify wd:/ { n++ } END { print n+0 }' /proc/"$pid"/fdinfo/*
```

Each `inotify wd:` line represents one watch. The count covers one process.
All processes running under your user ID share the limit, so check other
large consumers too. The process reporting the error may simply be the
next one that tried to add a watch.

The [watcher investigation](../../.ptah/specs/TASK_2026_2502_7278/investigation-report.md)
found that the Linux task index watched one file at a time under
`.ptah/specs` — about 6,200 watches per workspace root — and kept every root
it had ever warmed. TASK_2026_2502 replaced that with directory watches
through the workspace watch host and added a cap on the roots that keep a
watcher, so a session now costs about 705 watches per root instead.

Ptah reports its own use: the watch host logs `[WorkspaceWatcher]
watch-budget` with the cost of each root after it subscribes, and
`[WorkspaceWatcher] watch-budget-high` at WARN once the process passes 80
percent of the ceiling. Look for those lines before you raise the limit.
Many parallel agent sessions can still exhaust the ceiling, because every
Ptah process, every agent CLI and every editor on the machine draws on the
same budget.

## Raise the limit on your development machine

Raising the limit is a developer workaround. It gives processes more room
to allocate watches without reducing their watch usage. Record the current
value first. Use the example value only if it exceeds your current limit.

```sh
sysctl fs.inotify.max_user_watches
```

For a temporary increase until reboot, run the following with administrator
privileges.

```sh
sudo sysctl -w fs.inotify.max_user_watches=524288
```

To keep the increase across reboots, use `sudoedit` to put this line in
`/etc/sysctl.d/90-ptah-inotify.conf`.

```ini
fs.inotify.max_user_watches = 524288
```

Apply just that file and check the effective value.

```sh
sudo sysctl -p /etc/sysctl.d/90-ptah-inotify.conf
sysctl fs.inotify.max_user_watches
```

## Parallel agent sessions

`fs.inotify.max_user_instances` limits inotify instances separately.
Each libuv event loop that watches files uses one inotify descriptor.
Many parallel agent processes can exhaust this limit even if each watches
only a few files. Raising the watch limit leaves the instance limit unchanged.
