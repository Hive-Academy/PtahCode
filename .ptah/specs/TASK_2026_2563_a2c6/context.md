# TASK_2026_2563_a2c6 - Context

## User request (2026-12-20)

Start a task with all CLI lanes, including the second Claude account. Do evidence-based research, then
make the proper fix so Ptah adapts to the capabilities of the user's machine. Recap the earlier memory
and performance work and find what it missed. Goal: "a powerful and yet responsive application".

## Gate 0.1

- Type BUGFIX, depth Full (cross-cutting). Flow: research -> plan -> document review -> implement -> review -> tests -> PR.
- Lanes `enabled` (explicit user request). Approval: `lane-review`.
- Lanes: codex, antigravity (Gemini), grok, claude (named second account), llama code, unsloth intern.
  kimi is AT LIMIT (monthly, resets 2026-12-25 00:00 UTC): not used. copilot, cursor, opencode, pi, codex-api: not installed.

## Measured evidence (installed Ptah 2.1.4, Linux, i7-14700K: 20 cores / 28 logical CPUs, 30 GiB RAM)

App start 16:03:40 local (14:03:40Z). Samples 16:13 to 16:17.

| Fact | Value |
| --- | --- |
| Embedder utility process (PID 15625) CPU time after 571 s | 83 min = 8.7 cores on average |
| Its threads | 20 busy threads, about 4 min CPU each; main thread 3.5 min |
| Burst sampled at 16:15 | 1016 % CPU |
| Embedder memory | about 950 MB anonymous after the model load; 1.3 GB RSS at 16:17 |
| Electron main process | 240 s CPU in 10 min, 845 MB anonymous, 0.9 to 1.3 GB RSS |
| Renderer | 270 s CPU in 10 min, 243 MB anonymous |
| Utility PID 24481 (role not identified) | 174 s CPU in 8 min |
| Utility PID 15072 (loads @parcel/watcher) | 42 s CPU |
| Idle `claude` child processes | 6 to 8, about 150 to 215 MB RSS each |
| Jest workers of an agent's test run (NOT Ptah code) | 2 x about 2.8 GB; counted in the app's cgroup |
| `~/.config/Ptah/global-state.json` | 53 MB, modified during the session |
| `ptah.sqlite` | 2.9 GB; WAL 64 MB; `observation_queue` 275 MB |
| Re-embed job (namespace 2, code) | stage `embedding`, `completed` 0 of 70,441; 38,584 vectors stored; 31,895 distinct hashes without a vector; 6,592 dirty rows |
| Job progress 16:14:29 to 16:16:57 | none; `updated_at` stayed 16:13:29 |
| Log | `deferral ceiling reached - proceeding` for lane `memory-reembed` (`maxDeferMs` 5000), states `lagging` and `foreground-busy` |

Re-run the read-only queries against `~/.ptah/state/ptah.sqlite` with `mode=ro` only.
Logs: `~/.config/Ptah/logs/Ptah Electron-2026-12-20.log`.

## Code facts (checked on main 587b0a9f43)

- `libs/backend/memory-curator/src/lib/embedder/embedder-worker.ts:190` calls `mod.pipeline(task, modelId, { dtype, progress_callback })`.
  It passes no `session_options`, so onnxruntime uses its default thread count. Batch size: `embed-batches.ts` `EMBED_BATCH_SIZE = 32`.
- No `intraOpNumThreads`, `interOpNumThreads` or `OMP_NUM_THREADS` in the repository.
- `BackgroundWorkGovernor` (`libs/backend/vscode-core/src/diagnostics/background-work-governor.ts`) has two inputs:
  foreground sessions that generate, and event-loop lag. It does not see CPU load, free memory, battery, or the cost of a unit.
  It is a start gate only. It sets no size for the work that it admits.
- `reembed-coordinator.ts:410-418`: after a 5 s wait it calls `defer('busy')` when the governor is still not clear.
  So the log text "proceeding" is wrong for this lane.
- Machine-aware code is limited to `freemem` in session and lane admission. `availableParallelism`, `cpus()` and
  `powerMonitor` battery state are not used in the non-test TypeScript sources that were searched.
- `@huggingface/transformers` 3.8.1, `onnxruntime-node` 1.24.3, Electron 44.4.3.

## Hypotheses to test (not facts)

- H1: onnxruntime defaults to one intra-op thread per physical core (20 here). That explains the 71 % total CPU.
- H2: the rebuild cannot finish while sessions are active (starvation), and then bursts with all cores when the gate opens.
- H3: the model change in TASK_2026_2487_01f9 shipped without a CPU budget or a measurement of re-embed CPU cost.
- H4: more background work has no machine-aware limit.

## Earlier work to recap

TASK_2026_2487_01f9 (memory, WAL, models), TASK_2026_2312_c3ef (code index), TASK_2026_2282_5d12 (diagnostics worker cage),
TASK_2026_2286_c7e2 (startup probes), TASK_2026_2502_7278 (inotify), TASK_2026_437 (governor; comments in the source).
Their folders are in `.ptah/specs/` of the main checkout and of this worktree when tracked.

## Lane failures

- llama code (pc-23b5bd72) and unsloth intern (pc-1f6b20e0): ECONNREFUSED at about 3 min, 0 tool calls. Ports 11434 and 8888
  do not listen. Not a usage limit. The servers were not started, to keep the benchmark clean and the machine responsive.
  Track 5 moved to codex, track 6 to antigravity (2026-12-20).

## Added user requirement (2026-12-20, after the plan went to review)

The design must know the CURRENT RUNNING STATE, not only the machine: 2 workspaces, each with several sessions, each session with
several CLI lanes, plus memory, index and tools. It must separate what Ptah controls from what it does not, and improve the first.

Measured by owner over the process tree of PID 14306 (20 s CPU window, PSS so shared pages are not counted twice):

| Owner | Processes | PSS MB | Cores | Control |
| --- | --- | --- | --- | --- |
| Ptah's own processes | 16 | 5,431 | 1.30 | full |
| claude children | 10 | 781 | 0.04 | start, count, idle lifetime; not their size |
| codex children | 6 | 334 | 0.01 | same |
| Tools that agents run | 11 | 70 | 0.00 | none directly; a test run reached about 5.6 GB earlier |
| MCP servers | 1 | 27 | 0.00 | idle lifetime |

One snapshot with little lane activity. MemAvailable 17.1 GiB, memory pressure 0.

Consequence: PR 1 and PR 2 stay. A third phase adds one runtime resource model (owner attribution, live budget, admission).

## Why output checkpoints remain (confirmed 2026-12-20)

- `persistCliSessionReference` (`agent-events.ts:586-606`) returns early for a lane without `parentSessionId` and never calls `onPersisted`. The `agent:exited` handler removes the checkpoint only in that callback.
- Measured against the logs of 2026-12-10 to 2026-12-20: 357 checkpoints, 352 of them belong to lanes logged as parentless. 987 cleaned-up lanes have no checkpoint, and none of these was parentless at its end.
- 5 checkpoints are not explained by this (running lanes or another cause).
- PR 2 must decide what a finished parentless lane keeps, because no session reference holds its output. It must also stop the whole-file rewrite, because running lanes still write checkpoints.

## Program state

| Phase | Task | Pull request | State |
|---|---|---|---|
| 1. CPU use of the local embedding worker | TASK_2026_2563_a2c6 | this branch | in review |
| 2. Output checkpoints of parentless lanes | TASK_2026_2566_3b93 | #1959 | in review |
| 3. Live resource model (pressure, sessions, lanes) | not created | none | proposal needs revision, see `runtime-resource-model-coordinator-notes.md` |
