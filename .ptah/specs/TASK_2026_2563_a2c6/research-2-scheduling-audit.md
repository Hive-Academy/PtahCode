# Research 2 - Scheduling audit (background admission, re-embed burst-or-stall)

Lane: research-2. Worktree on `fix/adaptive-background-resources` (code = main 587b0a9f43). Installed app 2.1.4.
Markers: **[M]** measured, **[C]** read in code, **[D]** documented, **[I]** inferred. Times are UTC (local = UTC+2).
DB reads used Python `sqlite3` with `?mode=ro` (no `sqlite3` CLI on the machine). Helper: `/tmp/r2s/q.py`.

## Summary

- H2 is confirmed. While a session generates, the re-embed job does no work. It does not proceed at the 5 s ceiling. It defers and retries in a loop. When the gate opens, it runs pages back to back with the default onnxruntime thread pool. [M][C]
- The governor admits with a binary state and no size. No adopter scales its work to the machine. [C]
- `completed` stays 0 because dirty pages never advance the counter or the cursor. [C][M]
- A large and probably first-rank cause of Electron main-process CPU and of the `lagging` state is not the re-embed job. It is a full 53 MB `global-state.json` rewrite on the main thread every 2 to 9 s. [M][I]

## 1. Re-embed coordinator state machine

### Trace from `start` to `ready` [C]

1. `start(5000)` (`boot-thoth-runtime.ts:278`, CLI `thoth-runtime.ts:159`) -> `schedule` -> `run` -> `step` (`reembed-coordinator.ts:283-322`). One step at a time. `run` re-schedules with the delay that `step` returns.
2. `step` (`:360-494`): checks `writable`, `paused`, vec status and schema. Then it reads `indexesReady`. If both indexes are `ready`, it emits `ready` and polls every `IDLE_MS` = 30 s.
3. Governor gate (`:410-418`): if not clear, `whenClear({maxDeferMs: 5000})`. If the state is still not clear after the wait, `return this.defer('busy')`.
4. Preflight (`:431-447`, `:771-800`): every 5 s, `statfs` + WAL size. WAL growth >= 32 MiB above 512 MiB -> `checkpoint-pressure`. Low disk -> `fail`.
5. Claim (`:449-467`): `registry.claim(route, owner, LEASE_MS=120000)`. A claim fails if another owner holds a live lease (`vector-index-registry.ts:71-79`). Failure -> `defer('busy')`.
6. `processIndex` (`:496-585`): `renew` lease -> code `hashing` (256 rows a step, `code-vector-backfill.ts:19-51`) -> `installing` -> `downloading` (`embedder.warmup()`, once a process) -> `ensure` table -> count (`scanCoverage`) -> `embedding` with `total`.
7. `page` (`:627-721`): reads up to 32 dirty keys first (`registry.dirty` `LIMIT 32 ORDER BY source_key`, `vector-index-registry.ts:193-199`). With no dirty keys it reads the next 32 hashes after the cursor (`nextHashes`, `vector-coverage.ts:12-24`). `resolveMisses` drops hashes that already have a vector (`code-vector-keys.ts:18-35`). Inference: `embedder.embed(texts)` (32 texts). Publish in one transaction.
8. Empty page -> `reconcile` (`:723-769`) -> publish `ready` only if no dirty key is left (`vector-index-registry.ts:320`).
9. `advance` (`:587-605`) returns 0, so the next step starts at once. The only pause between pages is the governor check.

### Why `completed` = 0 with 38,584 vectors and 6,592 dirty rows

- `progress()` returns the old `job` unchanged when `dirty.length > 0` (`reembed-coordinator.ts:635-645`). A dirty page does not move the cursor and does not add to `completed`. [C]
- `claim` resets `completed` to 0 when the `selection_revision` changes (`vector-index-registry.ts:83-89`). The model change made a new space, so the job restarted at 0. [C]
- Most stored vectors did not come from this job. `CodeSymbolStore.fill` embeds new symbols inline and publishes with the job's unchanged progress (`code-symbol.store.ts:471-510`). `resolveMisses` then skips those hashes. [C][I]
- DB state [M] (14:28Z and 14:32-14:33Z): job ns 2 `embedding`, cursor `NULL`, `completed` 0, `total` 70,441, no lease, `sequence` 3466, `updated_at` 14:23:28. Dirty 6,592. Vectors 38,692 (was 38,584 at 14:13). All 32 keys of the first dirty page have a live symbol and no vector. Mean text length 91 characters.
- 60 s of samples: no change to `sequence`, dirty count or vector count. The job is idle, not looping on a bad page. [M]

### Does dirty work starve the main cursor? [C][I]

Yes, by design. The main cursor waits until the dirty queue is empty. At 32 keys a page, 6,592 keys need 206 pages first. The queue refills while the job holds the lease: `fill` cannot claim (`code-symbol.store.ts:479`), so the new symbols of an edit stay dirty. The refill rate follows the edit rate of agents. With many active lanes, the main cursor can wait for a long time. Also, the UI shows 0 % during all dirty work.

### Can the job finish while any session generates? No. [C][M]

- `foreground-busy` is true while any session is `generating` (`background-work-governor.ts:24-27`).
- The gate never admits a page in a busy state. It always `defer`s (`reembed-coordinator.ts:417`).
- Log: `foreground-busy` ceiling for `code-symbol-indexer` (600 s) at 14:23:25 and for `memory-curator` (600 s) at 14:24:47. So the state was not clear for 10 min from about 14:13. The job `updated_at` stopped at 14:13:29 (the last `memory-reembed` ceiling line). 14:23:28 matches the indexer `fill` that ran 3 s after its own ceiling. [M][I]
- This research lane is itself a generating session. So this audit also holds the job. [I]

### Each step when the governor is not clear [C]

| Point | Behaviour |
| --- | --- |
| `whenClear` 5 s | Waits. If the state becomes clear, the waiter resolves `clear` and the step continues. |
| 5 s timeout | The governor logs `deferral ceiling reached — proceeding` once for each episode (`background-work-governor.ts:407-415`). The governor does not know what the adopter does next. |
| `isClear()` false | `defer('busy')`: `release()` the lease, emit `waiting`, `backoff = min(10000, backoff*2)`. |
| Backoff | 250 -> 500 -> 1000 -> 2000 -> 4000 -> 8000 -> 10000 ms cap. Reset to 250 only when a step returns 0 (`:301`). |
| Steady cycle | 5 s wait + 10 s backoff = one check each 15 s. No lease is held, no inference, one `waiting` emit each cycle. |
| State clears during backoff | The job starts at most 10 s late. Then it runs pages with delay 0. |

So the 5 s value only sets the poll period. It is not a starvation ceiling. The log line "proceeding" is false for this lane. The lane is the only adopter that re-checks `isClear()` after a timeout. The default 10 min ceiling (R-P7) does not apply to it.

### Is work repeated after a restart? [C]

- Kept: cursor, `completed`, dirty queue, published vectors. `resolveMisses` prevents a second inference for a stored hash.
- Repeated: model warmup (`warmed` is in memory, `:522-546`); the count scan when the stage is `pending`/`installing` (`index.count` is in memory); the page in flight (max 32 texts); the preflight. After a crash, the old lease blocks a claim for up to 120 s (`LEASE_MS`).
- With cursor `NULL`, the main pass re-reads all 70,441 hashes from the start. This is SQL only for hashes with vectors. [C][I]

## 2. Shared embedder worker [C]

One `EmbedderWorkerClient` and one utility process (Electron) or worker thread (CLI, `register-thoth-libraries.ts:88`). VS Code has no factory, so no embedder (`embedder-worker-client.ts:16-18`).

| Caller | Call | Kind |
| --- | --- | --- |
| Re-embed coordinator | `reembed-coordinator.ts:611`, 32 texts | background |
| Code index inline fill | `code-symbol.store.ts:1485` (from `fill`, 32 a batch) | background, no governor |
| Memory ingest inline | `memory.store.ts:794` | background, no governor |
| Code query | `code-symbol.store.ts:1294`, `reembed-coordinator.ts:237` | user-facing |
| Memory query | `memory-search.service.ts:285`, `search-worker-host-embedder.ts:126`, router `embedding-provider-router.ts:222` | user-facing |
| Reranker | `search-worker-host-calls.ts:383-406` -> `rerank` | user-facing, second model in the same process |

- No queue, no priority, no preemption. The worker calls `handleMessage` for each message at once (`embedder-worker.ts:68-79`, `:318-350`). A query runs at the same time as a batch and competes for the same intra-op thread pool. [C]
- A deadline only rejects the caller (`embedder-worker-client.ts:199-204`). The worker still computes the abandoned request. [C]
- Wait time: not measured. Proxy: the indexer run reports `embedMsTotal` 3653 ms for 892 symbols (log 14:06:23). That is about 130 ms per 32-text batch with short texts. [M][I] Worst case is one long-text batch plus the reranker on a pool that is already full. No bound exists in code.
- Thread use [M]: utility PID 15625 maps `libonnxruntime.so.1` and has 58 threads now. Two pipelines (embed and rerank) each get a default pool. onnxruntime defaults intra-op threads to the physical core count when the value is 0 [D] (https://onnxruntime.ai/docs/performance/tune-performance/threading.html). The transformers.js session accepts `session_options` [M: `transformers.node.cjs`], and `intraOpNumThreads` is a Node option (`onnxruntime-common/dist/esm/inference-session.d.ts:49`). H1 is consistent with the data; it is not proved.

## 3. Governor adopters [C]

| Adopter (file) | Lane | maxDeferMs | On timeout | Heavy work runs in | Machine-aware |
| --- | --- | --- | --- | --- | --- |
| Re-embed (`reembed-coordinator.ts:410`) | `memory-reembed` | 5,000 | defers again (no work) | inference: utility process / CLI worker thread; publish: main thread SQLite | no |
| Code symbol indexer (`code-symbol-indexer.service.ts:1454`) | `code-symbol-indexer` | 600,000 default | runs batch | parse: tree-sitter utility process; embed: embedder process; writes: main | no |
| Dependency graph (`dependency-graph.service.ts:1487`, `:177`) | `dependency-graph` | 1,000 | parses chunk | tree-sitter (main or worker by host) | no |
| File index rebuild (`folder-index-live-sync.ts:406`) | `workspace-file-index-rebuild` | 600,000 | rebuild runs | main thread | no |
| Curator pass (`curator-pass-admission.ts:116`) | `memory-curator` | 600,000 | pass runs | LLM call (network); SQLite main | no |
| Internal query gate (`internal-query-concurrency-gate.ts:269`) | per caller | 600,000 + 60,000 queue | query runs | SDK child process | no |
| Retention (`retention-run-budget.ts:97`, config `:112`) | `memory-retention` | 5,000, then paced 250 ms | paced mode: min batch size, 10 s window | main thread SQLite | no (paced only) |
| Daily backup (`backup.service.ts:100,107,473`) | `sqlite-daily-backup` | 15 min to 2 h | backup runs | backup worker | no |
| Table size report (`table-size-report.service.ts:65`) | `sqlite-table-size-report` | 600,000 | runs | main thread | no |
| Install-scope migration (`boot-heavy-services.ts:197`) | `install-scope-migration` | 600,000 | runs | main thread | no |
| User-layer pass (`plugin-activation.ts:237`) | user-layer lane | 600,000 | runs | main thread | no |

- Non-governor admission: session and lane spawn use `freemem` (`session-memory-admission.ts`, `SharedMemoryGate`). [C]
- Other machine hints that exist: background git children get `PRIORITY_BELOW_NORMAL` (`exec-git.ts:750-762`). The cron scheduler reads battery state (`electron-power-monitor.ts:49`). No `availableParallelism`, `cpus()` or thread setting exists. [C]
- Log, 14:03-14:33Z [M]: 27 `lagging` entries, 26 clears, 13 ceiling lines. Lanes: `memory-reembed` 8, one each for indexer, curator, retention, dependency graph and file index rebuild.

## 4. Main process 240 s and renderer 270 s CPU in 10 min

Ranked likely causes for the main process:

1. **Global state rewrite (strong).** `ElectronStateStorage` for `global-state.json` has no worker (`platform-electron/src/registration.ts:146-155`). Each `update` serializes the whole object on the main thread, at most once per second (`electron-state-storage.ts:184-211`). The file is 55.9 MB. 53.2 MB of it is 351 `ptah:agent-output-checkpoint` keys [M]. One `JSON.stringify` of a copy takes 148-193 ms [M, separate node process]. The file mtime changed at 16:30:53, :31:02, :31:06 and :31:08 [M]. At one write each 2-9 s, that is about 20-75 s of stringify per 10 min plus UTF-8 encode and write [I]. The 150-370 ms lag samples match one stringify and can explain many `lagging` entries [I]. So this also holds the re-embed job.
2. Boot work. Slow RPC handlers at 14:03-14:05Z: `agent:listMessageReceipts` 12.1 s, `provider:getPlanLimits` 9.9 s, `analytics:spendSummary` 6.4 s, `session:list` 5.9 s [M]. 415 `task-end-hook` lines (a duplicate-ignored storm at 14:03:57) [M]. CPU share not known [I].
3. Agent and lane management. Several codex and antigravity lanes, 6-8 `claude` children, SDK stream parsing and hook handling (`AgentProcessManager` 65, `SdkQueryRunner` 42 lines) [M count, I cost].
4. Synchronous SQLite on the main thread: page publish, `fill`, retention, `resolveMisses` [C]. Small for each page [I].

Renderer: the log has 34 long animation frames with a sum of 12.6 s (max 958 ms) [M]. That is about 5 % of 270 s. The cause of the rest is not found in the log. Candidates [I]: streaming chat render of several sessions, and push events (`electron RPC` 322 lines).

**PID 24481 = tree-sitter worker [M].** Start 16:06:03 local (`ps lstart`). 492 s before 16:14:17 is 16:06:05. The first `[tree-sitter-worker]` log line is 14:06:04.596Z. Its maps have no native module (WASM grammar). Its main thread holds about 361 s CPU at 14:30Z. The only indexer run logs `parseMsTotal` 6,356 ms. Other parse users are probably the dependency graph and MCP AST tools that agents call [I]. It was idle in a 10 s sample [M].

## 5. Design: continuous low-impact rebuild

Goal: the job always makes some progress, and never uses all cores.

| Option | Change | Fixes starvation | Fixes burst | Failure modes |
| --- | --- | --- | --- | --- |
| A. Thread cap from core count | Pass `session_options: {intraOpNumThreads, interOpNumThreads: 1}` in `embedder-worker.ts:190` from a value in the `init` message | no | yes (cap) | Fixed cap still runs flat out on an idle box. Single query latency goes up a little. 1-2 cores on small laptops is slow but safe. |
| B. Duty cycle in the coordinator | When busy after 5 s, do one page then wait (paced mode, as in `retention-run-budget.ts:13-14,97-130`). When clear, wait about 1x page time between pages | yes | partial | Longer total time. Each page is still an all-core burst without A. Lag from main-thread publish is small. |
| C. OS priority | `os.setPriority(child.pid, BELOW_NORMAL)` after `utilityProcess.fork` (precedent `exec-git.ts:758`) | no | no (uses idle cores) | On Linux, `setpriority` acts on one thread; pool threads inherit only if set before model load [D: man 2 setpriority]. Queries in the same process also get low priority. Not possible for the CLI worker thread. Fans and battery still run at 100 %. |
| D. Governor with resource budget | `whenClear` returns a grant (threads, duty) from state, `loadavg`, `freemem`, battery | yes | yes | Touches 11 adopters and 3 hosts. A grant cannot change ORT threads after session creation. Highest risk. |

**Recommended smallest change: A + B, then C as a cheap extra.**

- A gives a ceiling for every caller of the worker (re-embed, `fill`, ingest, queries).
- B replaces "defer forever while busy" with a slow, bounded trickle. Example: 1 page each 5 s while busy, about 50 % duty while clear.
- Together: about 2-4 of 28 logical CPUs at most, and constant progress. 6,592 dirty keys at 1 page each 5 s take about 17 min while busy [I].

Where the logic lives:

- A pure function `computeBackgroundBudget({availableParallelism, freemem, totalmem, onBattery?})` in `libs/backend/vscode-core/src/diagnostics/` beside the governor. It uses only `node:os`, so it is host-agnostic and keeps the edge direction (memory-curator already imports vscode-core).
- `memory-curator` reads the budget and sends `intraOpThreads` in the embedder `init` message (`embedder-worker-protocol.ts:31`). It applies B in `reembed-coordinator.ts`.
- `apps/ptah-electron` adds battery state (existing `electron-power-monitor.ts`) and C in `electron-utility-worker-process.ts` / the embedder factory.
- Electron: all of A, B and C. CLI: A and B (worker thread, no lag source without `--verbose`, foreground source only). VS Code: no embedder, so A and B have no effect. The budget function is still safe to call.

Small related fixes: count dirty pages in `completed` (or show a separate dirty count). Make the ceiling log neutral ("ceiling reached") or let the adopter log its own decision.

## Recommendations

1. **Cap onnxruntime threads (A).** Evidence: no `session_options` (`embedder-worker.ts:190`), 58 threads, 1016 % burst. Effect: background inference uses at most about 2-4 cores on this box. Risk: low; query latency up a little; needs a per-host default.
2. **Paced mode for re-embed while busy (B).** Evidence: `reembed-coordinator.ts:410-418`, no job change 14:13-14:33 with sessions active. Effect: steady progress, no starvation. Risk: low; follows the retention pattern; a slower total rebuild.
3. **Move `global-state.json` off the main thread or out of the checkpoint keys.** Evidence: 53.2 MB of checkpoints, 150-190 ms stringify, a write each 2-9 s. Effect: less main CPU and fewer `lagging` episodes, so less background deferral. Risk: medium; it is a state-storage change (probably for another lane).
4. **Below-normal OS priority for the embedder process (C), set before model load.** Evidence: precedent `exec-git.ts:758`. Effect: foreground wins CPU contention. Risk: low; Linux per-thread semantics must be tested.
5. **Correct progress and logs.** Count dirty work in `completed`; fix "proceeding" text. Effect: the UI and the logs tell the truth. Risk: very low.
6. **Defer the governor-budget redesign (D)** until A and B are measured. Risk of D: high, touches all adopters.

## Open questions

- Did the job drain any dirty keys between 14:03Z and 14:13Z? There is no per-page log, and there is no earlier dirty count. [not found]
- Real batch time with a capped pool versus the default pool for 32 texts (91 and 512 tokens) on this CPU. This needs a bench in a lane that may run code.
- Which writer updates `ptah:agent-output-checkpoint` keys, and how often? (`agent-output-journal.service.ts` is the likely owner. [I])
- What used the remaining about 355 s of CPU in the tree-sitter worker? Its callers have no parse-time log.
- Does `setpriority` on the utility process PID before model load reach the ORT pool threads on Linux? This needs a test.
- What renderer work uses about 250 s of CPU that the long-frame log does not show? This needs a renderer profile.
