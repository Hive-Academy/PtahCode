# Research 7: Electron main-process memory growth

Lane: claude (opus), 2026-12-20 16:47–16:58 local (14:47–14:58Z). Installed build 2.1.4, main PID 14306.
Code paths refer to this worktree (main 587b0a9f43). The installed 2.1.4 commit is unknown, so code may differ.
Paths: CAR = `libs/backend/cli-agent-runtime/src/lib/cli-agents`, SDK = `libs/backend/agent-sdk/src/lib`,
WI = `libs/backend/workspace-intelligence/src`, PE = `libs/backend/platform-electron/src/implementations`.

## Headline

**Measured.** The main process does not grow steadily. It follows a sawtooth: a retained floor of **750–840 MB**
Pss_Anon, with peaks of **2.1–2.8 GB**, 30–90 s apart. Every peak falls back to the floor. The floor was 845 MB at 16:14
(context.md) and 750–840 MB at 16:48–16:57, so the floor stayed flat over 40 min. The "PSS 2,340 MB at 16:47"
reading was a peak.
**Measured + read in code.** The peaks follow bursts of whole-file rewrites of `global-state.json` (56.7 MB, 22 rewrites
in 60 s). Each rewrite stringifies the whole map, then re-parses it and validates it with zod on the main thread.
That makes the global state store the first holder to bound. The second is the set of per-lane records and threads that
scale with lane count.

## 1. Time series (PID 14306)

**Measured** with `/tmp/r7/sample.sh`: every 30 s for 10 min, it reads `Pss`, `Pss_Anon`, `Rss` from `/proc/14306/smaps_rollup`, and
utime+stime from `/proc/14306/stat` divided by `CLK_TCK`.

| Local | Pss_Anon MB | CPU s | | Local | Pss_Anon MB | CPU s |
|---|---:|---:|---|---|---:|---:|
| 16:47:38 | 2,076 | 951.5 | | 16:53:08 | 1,099 | 1,033.9 |
| 16:48:08 | **830** | 956.7 | | 16:53:38 | 817 | 1,043.1 |
| 16:48:38 | 869 | 962.1 | | 16:54:08 | **774** | 1,050.7 |
| 16:49:08 | 1,028 | 966.6 | | 16:54:38 | 1,179 | 1,059.1 |
| 16:49:38 | 1,149 | 972.5 | | 16:55:09 | 1,745 | 1,075.6 |
| 16:50:08 | **746** | 977.6 | | 16:55:39 | 1,214 | 1,088.8 |
| 16:50:38 | **2,716** | 987.2 | | 16:56:09 | 804 | 1,096.2 |
| 16:51:08 | **734** | 993.4 | | 16:56:39 | 2,215 | 1,108.6 |
| 16:51:38 | 2,389 | 1,004.8 | | 16:57:09 | 2,301 | 1,138.7 |
| 16:52:08 | 753 | 1,017.3 | | 16:57:39 | **746** | 1,162.8 |
| 16:52:38 | 1,041 | 1,021.8 | | | | |

- CPU: 211 s in 601 s, which is 0.35 core on average. In the last minute it was 54 s, about 0.9 core (**measured**).
- Threads went from 68 to 74 (**measured**).
- **Measured**, 2 s resolution, 16:51:23–16:52:52. Pss_Anon (MB) and new inode of `global-state.json` (W):
  `1297 W, 1694 W, 1695, 1694, 1963 W, 1985 W, 2014, 2196 W, 2583, …, 1740, 2023 W, 2192, 1790 W, 1796, 1952 W, …,
  1637, 748, 753, 851 W, …, 836, 1003 W, 1042, …, 1040 W, …, 1060, 1227 W, 1391`. Each step up of 150–400 MB starts at a
  W. Drops come later, between writes, which is consistent with a major GC. The number of different inode/size states,
  polled every 0.5 s for 60 s, was **22** (4/min at 14:36Z in research-5).
- Log alignment (**measured**, log in UTC). No log line marks the drops, because the 2.1.4 build logs no GC or state
  write. Around the 16:47:38→16:48:08 drop, the log has only routine lane spawns (14:47:28 claude, 14:47:37 antigravity),
  `[background-work] lag cleared` at 14:47:45, and event-loop lag of 268–391 ms (14:47:25–14:47:39). Lag lines with
  `maxMs` 250–390 recur every 10–20 s in 14:45–14:48. The log has no `slow global state write`
  (`grep -c` = 0). That warning exists in the worktree (PE/electron-state-storage.ts:432), so it is newer than 2.1.4,
  or its logger is not wired.
- **Does memory fall again?** Yes, every 30–120 s, down to about 750 MB. No growth of the floor was measured in this window.

## 2. Anonymous memory split (smaps, 16:47:50, after the first drop)

**Measured**, `python3 -I /tmp/r7/smaps.py 14306`: anonymous pages grouped by mapping name. Total Anonymous 1,021 MB.

| Mapping | MB | Maps | Meaning (**documented**/inferred) |
|---|---:|---:|---|
| `[anon:v8-sandbox]` | 654 | 783 | V8 heap pages and ArrayBuffer backing stores of **all isolates in the process** (main + every worker_thread share the sandbox) |
| `[anon:partition_alloc]` | 247 | 884 | Chromium/Electron `malloc` (PartitionAlloc), including Node and native allocations |
| `[anon:v8]` | 87 | 6 | V8 code space, other non-sandbox V8 regions |
| `[anon:v8-pointer-table]` | 18 | 204 | External pointer table |
| other anon (`[anon]`, stacks, libs) | ~15 | — | |
| file-backed `ptah.sqlite` (not anon) | 98 RSS | 1 | SQLite mmap, cap 256 MiB (`persistence-sqlite/src/lib/sqlite-connection.service.ts:111`) |

- Worker threads cannot be split from the main isolate by mapping. All isolates allocate inside the one `v8-sandbox`
  region (**inferred** from the Electron sandbox layout; no per-isolate names in smaps). **Measured**: 22 threads named
  `WorkerThread` (the Node default name for `worker_threads`). They were created over the session at +287 s, +415 s, …,
  +2,678 s after process start. Each has 0.1–2.5 s CPU. 17 `ThreadPoolForeg`, 3 `V8Worker`, 4 `libuv-worker`.
- ArrayBuffers: not separable in smaps (inside the sandbox). **Not found** as a separate mapping.

## 3. Holders read in code

### 3.1 Global state (`PE/electron-state-storage.ts`), main thread, no worker (`platform-electron/src/registration.ts:147`)
- `data`, the live parsed tree, is persistent (:57, :402-407). `persistedData` is a second full tree (:63). It starts as
  `structuredClone` (:85), and each flush replaces it with `persistedStateSchema.parse(JSON.parse(serialized))` (:429, :447).
  The schema is a recursive `z.record(z.string(), electronStateJsonValueSchema)` (:31), which rebuilds objects.
- Per flush (`persist`, :413-436): `{...this.data}` copies the map shallowly, then `JSON.stringify` builds a ~57 MB string (:417).
  The temp-file write is async, `renameSync` follows, then `JSON.parse` and zod each build a tree. During the swap,
  old and new `persistedData` and `data` all exist at once.
- Trigger: a 300 ms debounce with a 1 s ceiling (:194-208). There is no byte or key cap.
- What fills it: `ptah:agent-output-checkpoint` keys, 95% of the file (research-5). The writer is CAR/agent-output-journal.service.ts:26-37,147-158.
  It holds one key per lane and writes every dirty lane every 15 s. Caps per key: stdout 64 Ki chars, 200 segments / 256 KiB, 200 files.
  The lane count has no cap. Release: `remove()` after a durable exit reference (:188-196), or a 7-day prune that runs once at wiring
  (`wiring/agent-events.ts:311`).
- So each running lane makes a 15 s tick that rewrites the full 57 MB and parses it twice. With N lanes active, ticks and other key
  writes coalesce into up to one flush per second (**inferred** from the debounce).

### 3.2 Lane records (`CAR/agent-process-manager.service.ts`, APM)
- `agents` Map (APM:484) holds finished agents for `COMPLETED_AGENT_TTL` = 30 min (`agent-process-manager-helpers.ts:54`)
  with their full state. The timer re-arms with no limit while `holdsQueuedWork`/`isRootBusy` (APM:5060-5066). Deletion is
  at APM:5077. There is **no count cap**. `ptah_agent_list` lists every record (APM:2781).
- Per record (`tracked-agent.ts:72-133`):
  - stdout and stderr up to `MAX_BUFFER_SIZE` 1 Mi chars each (helpers:19)
  - `accumulatedSegments` up to 500, with no byte cap (helpers:122)
  - `accumulatedStreamEvents` up to 50,000 + 5,000 slack (helpers:134,150)
  - `sdkHandle`, which keeps stream-loop and Codex text maps. `releaseSubprocess` (APM:4321) does not null it.
  - None of these is freed at exit or at idle release. They go only when the record is deleted.
- Restore (APM:2582-2690) is on demand (`chat:resume`, `session:cli-sessions`). It restores every non-running persisted ref of the
  session, from any date, with no count cap. Each gets a fresh 30-min TTL. Records are usually lean, but a lane cut by a restart
  brings its checkpoint tail (64 Ki chars + 200 segments). This explains "40 agents listed, including yesterday's" (**inferred**).
  The log shows `restored:11` at 14:03:52Z and 41 `Cleaned up completed agent` vs 34 `Spawning SDK agent` today (**measured**).
- Maps with no delete path:
  - `AgentReportRouter.recentBodies`/`burstTimestamps` (`agent-report-router.service.ts:304/293`) keep up to 8 report bodies of
    ≤1 MiB per agent (:86,:124). They are pruned only when the same agent reports again (:1294-1301), with no forget on agent removal.
  - `AgentOutputJournal.seqs` (journal:130) holds one number per lane and is never deleted.
  - `foreignLiveAgentIds` (APM:486) is not cleared by `disposeAll`.
  - `FalseCancellationGuard.hostRecoveries` (`SDK/helpers/session-lifecycle/false-cancellation-guard.ts:229`) is never deleted.

### 3.3 Spawn worker threads (`SDK/helpers/spawn-worker-pool.ts`)
- Each SDK child process (Claude, provider CLIs, git via `OffThreadProcessSpawner`) **borrows one worker_thread isolate for the whole
  life of the child** (`off-thread-process-spawner.ts:52-59`, pool :319-354). Its stdout comes back by `postMessage` (:549-563).
- Bounds: idle 4 workers, idle TTL 30 s (:39,:42), soft cap 24 (:51), hard cap 64 (:60). There are no `resourceLimits` (:180).
- So a long-lived `claude` stream-json child keeps one isolate in main as long as it lives. **Measured** 22 `WorkerThread` threads vs
  about 13–15 live SDK children of PID 14306 (stream-json, codex app-server, agy). The rest are the watchdog and per-workspace state
  workers plus idle pool members (**inferred** attribution).

### 3.4 Agent SDK sessions
- `SessionRegistry` (`SDK/helpers/session-lifecycle/session-registry.service.ts:281/289`) keeps no transcript, only a message queue.
  A sweep every 5 min removes records idle for 30 min, but **never records with a live query** (:865-881).
- `JsonlReader.transcriptCache` (`SDK/helpers/history/jsonl-reader.service.ts:225`): 8 entries / 24 MB of file size / 60 s TTL,
  but the TTL is lazy (:623,:663). The parsed size is larger than the file size (**inferred**).
- Per-tab hidden stream tail: 256 events / 512 KB per tab, with no cap on the tab count
  (`rpc-handlers/.../chat-stream-delivery-coordinator.service.ts:29-30,70`).

### 3.5 Workspace intelligence (per root)
- `DependencyGraph` `graphs`/`symbolIndexes` (`WI/ast/dependency-graph.service.ts:387-438`) live on the **main thread**, one full
  graph per caller root, **including every worktree root** (`protocol-dispatcher.ts:3730-3760`). There is no LRU or root cap.
  They are released only by `retainOnly(workspaceFolders)` on a folder change (`apps/ptah-electron/src/activation/wire-runtime.ts:554`).
  The size scales with repository size times the number of worktree roots queried.
- `CodeSymbolIndexer.roots` (`WI/services/code-symbol-indexer.service.ts:551`) caps per-file records at 2,000 per root. No root
  delete was found.
- Other per-root caches are LRU 8–16 roots (file index :154, analysis :183, diagnostics results :105, census :121).
- The tree-sitter cache is 100 trees, in a utilityProcess, but it falls back to main (`tree-sitter-parser.service.ts:88-115`).
- Per-workspace state storage: one worker thread plus a full host-side snapshot per open folder, with no maximum
  (`vscode-core/src/services/workspace-aware-state-storage.ts:140`, `PE/electron-state-storage-worker-host.ts:185,193`).

### 3.6 SQLite, RPC, misc
- ptah.sqlite in main: `mmap_size` 256 MiB, `temp_store=MEMORY`, and no `cache_size` anywhere, so the default is about 2 MiB
  (`sqlite-connection.service.ts:104-112`). sessions.sqlite uses defaults. Measured fds in main: ptah.sqlite and sessions.sqlite (+wal, shm).
- `IpcBridge.streamQueue` (`apps/ptah-electron/src/ipc/ipc-bridge.ts:182-186`) has no length cap. It is batched at
  64 events / 256 KB and drained by a timer. The event-loop monitor, breadcrumbs (64) and degradation reporter are bounded.
  No log ring buffer was found.

## 4. Holder table

Sizes are **inferred** unless marked. No heap snapshot was taken, so per-holder heap sizes are not measured.

| Holder | Scales with | Bound | Released when | Estimated size now (basis) |
|---|---|---|---|---|
| Global state `data` + `persistedData` | lanes × checkpoint size, time (7 d) | none | key removal / 7-day prune at wiring | ≥ 2 × 57 MB = 114 MB floor. Basis: **measured** 56.7 MB file, strings stored at least 1 byte/char, two full trees |
| Global state flush garbage | write rate × file size | none | next major GC | 150–400 MB per write, peaks to 2.8 GB. Basis: **measured** 2 s steps after each W |
| APM finished-lane records | lanes in last 30 min + restored refs | 30-min TTL, re-armable, no count cap | TTL / `disposeAll` | 0 to about 4 MB per lane in stdout+stderr strings (2 Mi chars) + ≤55k events. Real occupancy not measured |
| Report router `recentBodies` | agents that ever reported | 8 × 1 MiB per agent, agents unbounded | only on a new report from the same agent | ≤ 8 MiB per agent. Typical reports are small (not measured) |
| Spawn worker isolates | live SDK children | 64 hard | child exit, + 30 s idle | 22 threads **measured**. Per-isolate size not separable in smaps |
| Live-query sessions (`SessionRegistry`) | open chat sessions | none for live queries | session close | small (queue only) |
| JSONL transcript cache | transcript reads | 8 / 24 MB file bytes, lazy TTL | next get/insert / dispose | ≤ 24 MB of file bytes, parsed larger |
| Per-tab stream tail | tabs | 512 KB per tab | tab dispose | ≤ 0.5 MB × tabs |
| Dependency graph + symbol index | roots incl. worktrees × repo size | none | folder change `retainOnly` | not measured. One full graph per worktree queried |
| Per-workspace state worker + cache | open workspaces | none | `removeWorkspace` | 2 workspaces now; size not measured |
| SQLite mmap ptah.sqlite | DB size touched | 256 MiB | close | 98 MB RSS file-backed (**measured**, not anon) |
| IPC stream queue | burst rate | none on length | timer flush | transient |

## 5. Why the diagnostics worker exceeds 1024 MB

- **Read in code.** Electron spawns `utilityProcess.fork(file, [tsModulePath], { execArgv: ['--max-old-space-size=<mb>'] })`
  (`apps/ptah-electron/src/di/ts-diagnostics-worker-composition.ts:169-172`). Lane limits are scoped 1024 and unscoped 1792
  (`WI/diagnostics/ts-diagnostics-worker.ts:176-177`). The reported `heapUsedMb` is `process.memoryUsage().heapUsed` of that utility
  process itself, read after each run (`ts-diagnostics-worker-source.ts:262-271`). It is not a sum over threads.
- **Measured.** The flag reaches the command line (`ps` at 16:47 showed `--max-old…` on PID 172887). The log shows scoped runs
  completing at heapUsedMb **2278** (14:33:32Z, 20 programs), 2509 and 2280 (19 Dec), 1596 (14:46:13Z), and no OOM. V8 aborts
  once the old generation passes its limit, so a run that completes at 2.3 GB means that **the limit was not applied**.
- **Documented (third party).** "Electron 40's `utilityProcess.fork` delivers `execArgv` to `process.execArgv` but does not apply V8
  flags from it: `--expose-gc` and `--max-old-space-size` are no-ops" (https://github.com/dyad-sh/dyad/blob/main/rules/electron-workers.md).
  Related: https://github.com/electron/electron/issues/41248, #10413. Electron's own type doc only says "arguments passed to the
  executable" (`node_modules/electron/electron.d.ts:21991-21995`, Electron 44.4.3). No official statement was found that V8 flags apply.
- **Read in code.** The thread fallback uses `resourceLimits.maxOldGenerationSizeMb` (`ts-diagnostics-worker.ts:149-154`), which works.
  The `ERR_WORKER_OUT_OF_MEMORY` handling (:415-421) can therefore never fire in Electron. The worker keeps the compiler warm
  (programCount up to 20) until 60 s of idle (:184).
- Fix options (**inferred**):
  - (a) Inside the utility process, run the compiler in a `worker_thread` with `resourceLimits`. This restores a real cap and the OOM path.
  - (b) Measure `v8.getHeapStatistics().heap_size_limit` in the child and log it at start, to prove which limit holds.
  - (c) Bound `programCount` per run / recycle the worker when heapUsed passes the budget.

## Recommendations

1. **Stop full-file rewrites of global state for lane checkpoints.**
   - Evidence: §1 sawtooth, with steps after each write (measured). There are 22 rewrites/min of 56.7 MB. Each one runs
     stringify + parse + zod on main (PE/electron-state-storage.ts:413-436). Checkpoints are 95% of the file.
   - Change: move checkpoints to per-lane files or SQLite, and drop the zod re-parse (keep `persistedData` as the stringified
     text or skip it).
   - Effect: removes most allocation churn, the 2–2.8 GB peaks and part of the event-loop lag (250–390 ms lines). Keeps about
     115 MB off the floor.
   - Risk: crash-recovery semantics and migration of existing keys. It needs sequence checks and a fallback read.
2. **Apply a real heap cap to the diagnostics worker** (§5, option a + b).
   - Evidence: 2,278 MB with a 1,024 MB flag.
   - Effect: a scoped run is bounded at about 1 GB. The OOM message becomes reachable.
   - Risk: big checks fail sooner. Mitigate with the existing "pass files" guidance.
3. **Release lane buffers at exit and cap the record count.**
   - Change: free stdout/stderr/events/`sdkHandle` on `releaseSubprocess` and keep only a summary plus the tail. Cap `agents`
     (for example 64 finished, oldest first). Make restore lazy and limited to the N most recent. Add `forgetAgent` to
     `AgentReportRouter`.
   - Evidence: §3.2. Effect: a per-lane cost of up to MBs drops to KBs after exit. ptah_agent_list shows recent lanes only.
   - Risk: UI or `ptah_agent_read` after exit needs the persisted tail. Read it from storage on demand.
4. **Decouple long-lived children from spawn isolates.**
   - Evidence: §3.3, 22 WorkerThreads, one per live child.
   - Change: use the off-thread spawner for the spawn call only and hand the pipes to main, or multiplex several children per worker.
   - Effect: an isolate count independent of lane count. Risk: TASK_2026_341 moved spawns off main for Windows latency;
     keep the spawn itself off-thread.
5. **Bound per-root graphs.**
   - Change: an LRU of 2–4 roots for `DependencyGraph`, with worktree roots evicted first or served from the parent workspace graph
     when the files are identical.
   - Evidence: §3.5, no cap, main thread. Effect: growth with worktree lanes is removed. Risk: rebuild cost when the root changes.
6. Low cost: lower `mmap_size` under memory pressure, and put an eager TTL sweep on `JsonlReader` (timer instead of lazy).

## Open questions

- Per-holder heap sizes are not measured; §4 sizes are bounds or inferences. **The single diagnostic that settles them:** an
  in-app, opt-in `v8.getHeapStatistics()` + `v8.getHeapSpaceStatistics()` sample, logged by the main process and each worker
  next to each global-state flush (bytes, ms) and the `agents.size`/worker count. Main-heap churn per flush, the floor split, and
  the diagnostics `heap_size_limit` all come out of one log line set, with no snapshot or debugger.
- Whether the 2.1.4 build matches the worktree code (no `slow global state write` lines in the log).
- How much of the 654 MB `v8-sandbox` floor belongs to the 22 worker isolates vs the main isolate (not separable in smaps).
