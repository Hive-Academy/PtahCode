# inotify exhaustion in the Ptah desktop app — investigation report

Date: 2026-12-16. Host: Linux 7.0.0-48-generic. Measurement is read-only through
`/proc`. The running app was not stopped, restarted or signalled. No sysctl value
was changed.

---

## 1. Summary

The desktop app holds **51,835 of 65,536** inotify watches at measurement time.
One source produces **41,804** of them: the task-spec index gives every workspace
root its own chokidar watcher over `.ptah/specs/**`, and chokidar opens one
inotify watch **per file**, not per directory. A root is added for every
workspace folder and every `tasks:*` request, and no root is ever released while
the app runs. With 47 agent worktrees in this repository, a working day crosses
the limit.

A second source, the workspace watch host, holds **10,031** watches. It is
bounded by design (5 roots maximum), but each root costs about 2,000 watches and
the git-root subscriptions do not exclude `.ptah/specs`.

---

## 2. Measured numbers

System limits:

| Limit | Value |
| --- | --- |
| `fs.inotify.max_user_watches` | 65,536 |
| `fs.inotify.max_user_instances` | 128 |

Watches per process (sum of `inotify wd:` lines in `/proc/<pid>/fdinfo/*`):

| PID | Process | Watches | Age |
| --- | --- | --- | --- |
| 53504 | `ptah-desktop` main process | **41,808** | 25 h |
| 1087406 | `ptah-desktop` utility (`NodeService`), workspace watch host | **10,031** | 17 min |
| others | 6 more `ptah-desktop` children | 3–4 each | — |
| — | **Ptah total** | **≈ 51,843** | — |

Each process keeps 2 inotify instances, because libuv shares one inotify file
descriptor per event loop. Instance pressure (79 of 128 in use) therefore comes
from the **number of processes** (Electron children plus one `claude` CLI process
per session), not from the number of watchers.

### 2.1 Main process, 41,808 watches

| Path category | Watches | Share |
| --- | --- | --- |
| `<root>/.ptah/specs/**` | 41,780 | 99.93 % |
| `<root>/.claude/**` | 23 | 0.06 % |
| other | 5 | 0.01 % |

By file type: **37,024 files** and 4,784 directories. A directory-only watcher
cannot produce that shape; one watch per file can.

By workspace root (7 roots held at once):

| Root | Watches |
| --- | --- |
| `.claude-worktrees/feat-chat-stats-sidebar-compact-eaeb447d8f1a` | 6,309 |
| `PtahCode` (main checkout) | 6,196 |
| `.claude-worktrees/fix-cc-sidebar-double-scrollbar-d0779f8edccd` | 6,193 |
| `.claude-worktrees/fix-custom-provider-tool-call-hardening-e39ed1e0b8fa` | 6,182 |
| `.claude-worktrees/fix-cc-voice-status-narration-aba41030b408` | 6,181 |
| `.claude-worktrees/chore-intern-stage-a-pilot-dataset-088fcda7404b` | 6,180 |
| `.claude-worktrees/docs-local-model-roles-design-63bd10111038` | 4,486 |
| `.claude-worktrees/fix-mcp-untokened-file-read-e44b4882961b` | 76 |

The on-disk tree confirms the cost per root: `.ptah/specs` in the main checkout
holds **705 directories and 5,523 files**, which is 6,228 paths. The two
incomplete roots (4,486 and 76) are watchers that were still arming.

### 2.2 Watch host utility process, 10,031 watches

All 10,031 are **directories**; `@parcel/watcher` watches directories only.

| Path category | Watches |
| --- | --- |
| source tree (`libs`, `apps`, `plugins`, `tools`, `docs`, …) | 6,498 |
| `.ptah/specs` (4 worktree roots only) | 2,740 |
| `.git` (main checkout only) | 435 |
| `.claude` | 306 |
| `.ptah` (other) | 52 |

By root: 5 roots, 1,832 to 2,068 watches each. The workspace tree holds 2,102
directories after the `WATCH_IGNORED_DIRS` prune, and `.git` holds 438, so the
numbers match the trees exactly. `node_modules`, `dist`, `.nx` and `tmp` are
correctly pruned; their symlinks in worktrees are not followed.

---

## 3. Root causes with evidence

### C1 (critical) — chokidar watches every file of `.ptah/specs`

`TaskIndexService.startWatcher` asks the file-system provider for a watcher over
`.ptah/specs/**`:

- `libs/backend/task-specs/src/lib/task-index.service.ts:735` —
  `this.fs.createFileWatcher(SPECS_GLOB, { cwd: root })`.

On Linux that call lands on chokidar, because native recursive `fs.watch` is used
only on Windows and macOS:

- `libs/backend/platform-core/src/utils/recursive-file-watcher.ts:12` — "Windows
  (`win32`) and macOS (`darwin`) provide native kernel-level recursive
  `fs.watch`; other platforms (`linux`) keep the caller's chokidar fallback."
- `libs/backend/platform-electron/src/implementations/electron-file-system-provider.ts:274`
  — `chokidar.watch(plan.watchRoot, { ignoreInitial: true, persistent: true,
  ignored: … })`. There is no `depth` option and no file-level prune.

The repository already records the per-file cost, for Windows:

- `libs/backend/platform-core/src/utils/recursive-file-watcher.ts:7` — "On
  Windows, chokidar 5 opens one native `fs.watch` handle per FILE." The same
  holds on Linux, where each handle is one inotify watch. The measured 37,024
  file watches are the proof.

Cost: **6,228 watches per root**, of which 5,523 (89 %) are files that a
directory watch would cover for free.

### C2 (critical) — a root's watcher is never released

`TaskIndexService` keeps one `WorkspaceState` per normalized root and removes it
only when the whole container is disposed:

- `libs/backend/task-specs/src/lib/task-index.service.ts:291` — `ensureStarted`
  creates the state and latches `started`.
- `libs/backend/task-specs/src/lib/task-index.service.ts:693` — `dispose()` is
  the **only** place that calls `state.watcher?.dispose()` and `states.clear()`.
  There is no per-root stop, no eviction and no cap.

Two callers add roots without bound:

- `libs/backend/task-specs/src/lib/di/start-index.ts:121` — every
  `onDidChangeWorkspaceFolders` event calls `warm()`, which calls
  `ensureStarted(root)` for the new active root. The old root keeps its watcher.
- `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts:435` and 13
  further call sites — every `tasks:*` request calls `ensureStarted(root)` for a
  caller-supplied root. The code says so itself at
  `tasks-rpc.handlers.ts:1780`: "`index.ensureStarted(root)` starts a recursive
  file watcher on the root".

Each agent session that uses a task tool in its own worktree therefore adds a
permanent 6,228-watch watcher to the main process. Seven roots were held after
25 hours of uptime. Eleven roots would exhaust the limit on their own.

### C3 (major) — the git-root subscriptions do not exclude `.ptah/specs`

The native ignore set of the watch host is the **intersection** of the
subscribers' exclusions:

- `libs/backend/platform-core/src/workspace-watch/native-ignore-set-planner.ts:50`
  — `planNativeIgnoreSet`, and
  `libs/backend/platform-core/src/workspace-watch/workspace-watch-host-core.ts:14`
  — "its `ignore` list is the INTERSECTION of the subscribers' exclusions".

`GitWatcherService` subscribes with an empty glob list and relies on directory
names only:

- `apps/ptah-electron/src/services/git-watcher.service.ts:687` —
  `excludeGlobs: []`, `excludeDirNames: WATCH_IGNORED_DIR_NAMES`.
- `libs/shared/src/lib/constants/workspace-scan.constants.ts:59` —
  `WATCH_IGNORED_DIRS` holds `node_modules`, `dist`, `.nx`, `tmp` and others, but
  **not** `.ptah`.

The folder index does exclude the tree
(`libs/backend/workspace-intelligence/src/file-indexing/workspace-default-excludes.ts:22`
— `'**/.ptah/specs/**'`), and the measurement shows the result: the root watched
by the folder index has **0** `.ptah/specs` watches, while each of the four
git-pool roots pays 656 to 707.

Cost: about **680 watches per leased root**, 2,740 in total.

### C4 (minor, by design) — `.git` is never natively ignored

`native-ignore-set-planner.ts:19` — "Nothing naming `.git` is ever included:
nested-repo detection needs the `.git` create events." This costs 435 watches in
the main checkout and is the price of nested-repository detection. Worktrees pay
nothing, because their `.git` is a file.

### C5 (context, not a defect) — watch instances follow process count

79 of 128 inotify instances are in use. The Ptah processes account for 10. The
rest are the `claude` CLI processes (1 to 8 watches each), `codex` lanes and
desktop services. Many parallel sessions, not the watcher design, drive this
limit. It needs no product change, but a watch budget should take it into
account.

---

## 4. Duplication and disposal

| Question | Answer |
| --- | --- |
| Are watchers duplicated per root? | Yes. Each root pays `.ptah/specs` twice: once per file in the main process (C1) and once per directory in the watch host (C3). |
| Are watchers duplicated per session or tab? | No. Each process holds one chokidar watcher per root, and the watch host holds one native subscription per root, shared by its subscribers. |
| Is `node_modules` watched? | No, in either family. Worktree symlinks are not followed. |
| Is `.git` watched? | Yes, 435 directory watches for the common git directory. Intended (C4). |
| Are `dist`, `.nx`, `.angular`, `coverage`, `tmp` watched? | No. |
| Are the worktrees under `.claude-worktrees` watched? | Not as nested paths of the main root (the segment rules prune them), but each worktree opened as a root of its own is watched in full. |
| Are watchers disposed? | The watch host disposes correctly (`workspace-watch-host-core.ts:467`, `workspace-watch-supervisor.ts:304`, lease expiry after 180 s). The task-spec index never disposes a single root (C2). |

---

## 5. Fix plan, ranked by effect

### F1 — Watch directories, not files, on Linux (about 36,000 watches saved)

Replace the chokidar fallback for `.ptah/specs/**` with a directory-level
recursive watch. `@parcel/watcher` is already a dependency, already loaded in the
desktop app, and watches directories only.

Two options, in order of preference:

1. **Reuse the workspace watch host.** Subscribe `.ptah/specs` through
   `IWorkspaceWatcher` instead of `IFileSystemProvider.createFileWatcher`. For a
   root the host already watches, the extra cost is **zero**: the root is
   recursively watched already, and the subscriber only needs its own coalescer.
   This also removes C3 as a side effect, because the specs tree is then a
   subscriber of record rather than an accident.
2. **Extend `createGlobFileWatcher`.** Add a Linux branch that uses
   `@parcel/watcher` for the planned watch root and keeps the plan predicates as
   the event filter. This is contained in `platform-core` plus the two Node
   providers, and it fixes every chokidar caller at once.

Expected result: 6,228 watches per root fall to about 705, a **89 % reduction**,
and 41,804 fall to about 4,900.

Risk: `@parcel/watcher` reports events with a different shape and has its own
overflow signal. Both are already handled by the watch host, which is why option 1
is preferred.

### F2 — Give the task-spec index a root lifecycle (bounds the growth)

Add `stop(root)` to `TaskIndexService` and call it when a workspace folder
closes. Add a least-recently-used cap on watched roots, in the shape the folder
index already uses
(`libs/backend/workspace-intelligence/src/file-indexing/workspace-file-index.service.ts:139`,
a soft cap that never evicts an open folder). A root warmed only by a `tasks:*`
request should index without a watcher, or hold one with a short idle timeout;
such a root has no renderer that needs live pushes.

Expected result: the main process stops growing with the number of agent
sessions. With F1 in place, 7 roots cost about 4,900 watches instead of 41,804,
and the cap keeps a 20-session day inside the budget.

### F3 — Exclude `.ptah` from the git-root subscriptions (2,740 watches saved)

Give `GitWatcherService.subscribeWorkspace` the exclusions it already means:
either add `.ptah` to `WATCH_IGNORED_DIRS`, or pass
`excludeGlobs: ['**/.ptah/specs/**']` so the intersection keeps it. A git status
feed does not need events from the spec tree.

Check first whether any consumer depends on git events for `.ptah/specs` files;
the task carriers are committed, so a status refresh after a task update is the
one behavior to verify.

### F4 — Report the watch budget (operability, no watches saved)

Log the watch count per root when a watcher arms, and warn once when the process
passes a share of `max_user_watches`. The failure today is an `ENOSPC` in an
unrelated test run, far from its cause. Reading
`/proc/sys/fs/inotify/max_user_watches` is cheap and Linux-only.

### F5 — Document the developer workaround (immediate relief)

Until F1 ships, a raised `fs.inotify.max_user_watches` is the only relief for a
machine with many worktrees. Record it in the contributor documentation as a
workaround, with the cause, so it is not mistaken for a fix. This report does not
change any sysctl value.

---

## 6. Verification plan for the fix

1. Measure the watch count per process before and after, with the same `/proc`
   method used here (the helper scripts are in `.ptah/tmp/inotify/`).
2. Confirm that a task-spec change still reaches the Tasks board live on Linux:
   edit a `task.md` and observe `tasks:changed`.
3. Confirm that the git status feed still refreshes after a commit made outside
   Ptah.
4. Run the focused checks for `task-specs`, `platform-core`, `platform-electron`
   and `ptah-electron`.
