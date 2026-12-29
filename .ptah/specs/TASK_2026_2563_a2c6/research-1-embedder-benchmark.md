# Local embedding performance on the i7-14700K

## Measured results and inferred backlog time

Medians of three runs. Parentheses show min–max. Batch 32 in hash order unless stated. Last five rows vary one setting at four threads. Latencies in ms.

| Intra-op or change | Texts/s (range) | CPU s/text | p50 | p95 | Peak MiB | Idle tail CPU s | 31,895 min |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | 29.1 (27.3–30.9) | 0.03448 | 1073 | 1273 | 790 | 0.000 | 18.26 |
| 2 | 47.6 (43.3–49.3) | 0.04218 | 626 | 780 | 786 | 0.200 | 11.17 |
| 4 (base) | 73.8 (73.1–77.7) | 0.05439 | 406 | 509 | 787 | 0.600 | 7.20 |
| 6 | 93.6 (85.3–96.8) | 0.06420 | 330 | 398 | 785 | 1.000 | 5.68 |
| 8 | 84.8 (71.9–104.9) | 0.09437 | 331 | 489 | 784 | 1.400 | 6.27 |
| 12 | 88.2 (87.5–89.8) | 0.13613 | 346 | 431 | 793 | 2.232 | 6.03 |
| Auto | 83.0 (50.1–95.1) | 0.23808 | 359 | 492 | 791 | 3.797 | 6.40 |
| Batch 1 | 80.2 (78.6–84.8) | 0.05007 | 12 | 16 | 608 | 0.603 | — |
| Batch 8 | 98.9 (97.5–113.2) | 0.04065 | 78 | 104 | 638 | 0.600 | — |
| Spin off | 71.9 (65.3–75.8) | 0.04986 | 423 | 517 | 785 | 0.000 | — |
| Arena off | 70.6 (68.1–72.2) | 0.05692 | 414 | 574 | 743 | 0.600 | — |
| Sorted | 90.7 (88.5–95.1) | 0.04427 | 308 | 526 | 744 | 0.631 | — |

### Measured spread and load

Min–max across runs. Each pair is pre-run one-minute load / estimated other busy cores in round order. Asterisk flags possible noise.

| Setting | CPU s/text | p50 ms | p95 ms | Peak MiB | Load ms | Load / other cores |
|---|---:|---:|---:|---:|---:|---|
| 1 | 0.03256–0.03684 | 991–1109 | 1256–1394 | 779–795 | 326–362 | 2.87/1.1 · 7.82/3.0 · 9.32/5.5\* |
| 2 | 0.04081–0.04533 | 623–702 | 765–935 | 779–789 | 349–399 | 2.68/1.9 · 8.35/8.3\* · 7.34/3.1 |
| 4 (base) | 0.05168–0.05487 | 393–410 | 478–515 | 781–793 | 334–379 | 2.87/2.6 · 7.15/3.9 · 7.82/3.6 |
| 6 | 0.06225–0.07047 | 316–371 | 382–482 | 783–797 | 320–354 | 2.71/1.0 · 8.38/2.8\* · 7.14/3.6 |
| 8 | 0.07638–0.11086 | 286–405 | 372–627 | 782–790 | 322–525 | 3.13/0.7 · 7.98/7.3\* · 9.12/5.2\* |
| 12 | 0.13354–0.13703 | 345–365 | 430–447 | 793–793 | 322–359 | 3.13/3.8 · 7.98/3.8 · 6.91/3.5 |
| Auto | 0.20976–0.30887 | 321–374 | 398–1533 | 785–799 | 360–382 | 3.84/3.2 · 6.76/5.2\* · 7.68/11.1\* |
| Batch 1 | 0.04737–0.05116 | 12–12 | 14–17 | 598–609 | 329–349 | 5.38/4.6\* · 6.73/4.4\* · 7.07/2.5 |
| Batch 8 | 0.03554–0.04118 | 69–80 | 92–110 | 635–641 | 333–384 | 5.67/1.9 · 6.89/3.2 · 9.43/4.8\* |
| Spin off | 0.04780–0.05420 | 407–471 | 481–624 | 783–793 | 333–337 | 5.45/2.1 · 6.79/3.4 · 7.63/4.5\* |
| Arena off | 0.05556–0.05907 | 410–431 | 518–678 | 730–749 | 342–422 | 5.45/5.9\* · 6.68/4.5\* · 7.37/3.5 |
| Sorted | 0.04205–0.04533 | 305–316 | 454–571 | 741–745 | 325–408 | 6.74/1.5 · 6.74/4.0\* · 9.30/4.0\* |

### Measured thread counts and vector agreement

Process threads before pipeline → after warm-up. Cosines compare each 768-dimensional result to the same input in round one at 4 threads and batch 32, restoring original indices after sorting. Minimum over all rounds and median of round medians.

| Setting | Threads | Min cosine | Median cosine | ≤ 0.9999 per round |
|---|---:|---:|---:|---:|
| 1 | 11 → 11 | 1.0000000 | 1.0000000 | 0/0/0 |
| 2 | 11 → 12 | 1.0000000 | 1.0000000 | 0/0/0 |
| 4 (base) | 11 → 14 | 1.0000000 | 1.0000000 | 0/0/0 |
| 6 | 11 → 16 | 1.0000000 | 1.0000000 | 0/0/0 |
| 8 | 11 → 18 | 1.0000000 | 1.0000000 | 0/0/0 |
| 12 | 11 → 22 | 1.0000000 | 1.0000000 | 0/0/0 |
| Auto | 11 → 30 | 1.0000000 | 1.0000000 | 0/0/0 |
| Batch 1 | 11 → 14 | 0.9508331 | 0.9765584 | 256/256/256 |
| Batch 8 | 11 → 14 | 0.9608345 | 0.9792765 | 256/256/256 |
| Spin off | 11 → 14 | 1.0000000 | 1.0000000 | 0/0/0 |
| Arena off | 11 → 14 | 1.0000000 | 1.0000000 | 0/0/0 |
| Sorted | 11 → 14 | 0.9637030 | 0.9790065 | 256/256/256 |

### Measured recreation cost

[Same-process probe](bench/recreate.mjs) → [seven calls](bench/recreate.jsonl). Initial 4-thread load 346.4 ms. Alternating after disposal, 2-thread reload median 269.1 ms (265.9–282.8), 4-thread 260.4 ms (257.0–306.6). Add 4.4–6.2 ms disposal. All flagged noisy (1-minute load 8.61). Warm filesystem, excludes imports and first inference. Thread count returned to 11 before each reload.

**Measured.** The probe intercepted InferenceSession.create, then invoked the original. Its first call received intraOpNumThreads 4, interOpNumThreads 1, enableCpuMemArena true, enableMemPattern true, extra.session.intra_op.allow_spinning "0" and executionProviders ["cpu"]. This confirms forwarding, independent of whether a particular graph uses memory patterns.

## Method and audit trail

**Measured.** Linux, Node v26.15.0 (`node -v`), `lscpu` → i7-14700K, 20 cores, 28 logical CPUs. `getconf CLK_TCK` → 100. `node -e "console.log(require('onnxruntime-node').env.versions)"` → common and node 1.24.3. Transformers.js 3.8.1 (`node_modules/@huggingface/transformers/package.json:3`). Commands from the worktree root, with logs appended under bench.

```sh
D=.ptah/specs/TASK_2026_2563_a2c6/bench
node scripts/verify.mjs --exec --task embed-bench -- node "$D/run.mjs"
node scripts/verify.mjs --exec --task embed-bench -- node "$D/recreate.mjs"
```

**Measured.** First command → length min/median/p95/max 52/104/132/153 JS string units. A preliminary attempt ended with `worker exited 0` before IPC delivery and contributed no rows. The successful run waited for IPC completion. [Raw trials](bench/runs.jsonl) include UTC start and 1/5/15-minute pre-run load. [Reload trials](bench/recreate.jsonl) include the same loads. No symbol text or vector was logged.

**Read in code.** [run.mjs](bench/run.mjs#L14) takes 256 distinct hashes in hash order from code_symbols via mode=ro, using memory temp storage. This deterministic sample is shared via IPC. Lines 46–81 use the local cache only, Alibaba-NLP/gte-modernbert-base q8, CLS, normalized, one warm-up batch and 250 ms pause. Production references under `libs/backend/memory-curator/src/lib/embedder/` are `embedder-worker-protocol.ts:16–20`, `embed-batches.ts:13,44–48` and `embedder-worker.ts:178–195`. The latter supplies no session options.

**Read in code.** [run.mjs](bench/run.mjs#L82) times sequential pipeline calls including tokenization and conversion to lists, excluding initialization, warm-up, IPC and SQLite. CPU is process user + system time. RSS is per-child Linux maxRSS through the post-run pause, including model loading. The tail is separate CPU seconds during 200 ms of no requests after the last batch. Percentiles are nearest rank per run (8 batches at size 32, so p95 is the maximum). Three differently ordered sweeps, fresh process per point. Explicit settings hold inter-op at 1, memory pattern on, spin and CPU arena on unless varied. Default passes an empty options object, so affinity may also differ.

**Inferred.** Times are 31,895 ÷ median texts/s ÷ 60, using the backlog in [context.md:34](context.md#L34). They assume uninterrupted work with this length mix. No governor waits, storage, deduplication, Electron transport or foreground responsiveness measured. Other busy cores estimate host busy CPU from /proc/stat minus child CPU over the timed interval. Flag \* where this reaches 4 cores or pre-run 1-minute load reaches 8. These are screening thresholds, not proof of contention. Retain every run. Load averages can include earlier trials.

## What the settings control

**Read in code.** Both thread counts start at 0 (auto) in ORT 1.24.3 [thread_utils.h:10–14](https://github.com/microsoft/onnxruntime/blob/v1.24.3/onnxruntime/core/util/thread_utils.h#L10-L14) and [session_options.h:93–149](https://github.com/microsoft/onnxruntime/blob/v1.24.3/onnxruntime/core/framework/session_options.h#L93-L149). Execution defaults to sequential, arena and memory pattern enabled. [inference_session.cc:434–500](https://github.com/microsoft/onnxruntime/blob/v1.24.3/onnxruntime/core/session/inference_session.cc#L434-L500) creates the inter-op pool only in parallel mode. Thus zero extra inter-op workers here, one graph execution stream.

**Documented.** [ORT threading](https://onnxruntime.ai/docs/performance/tune-performance/threading.html) describes auto intra-op as a caller plus a helper per remaining physical core, with default affinity. Explicit counts include the caller. The process deltas above support H1 on this machine. They do not establish how much of Ptah’s earlier CPU came from inference versus waiting.

**Read in code.** Under `node_modules/@huggingface/transformers/src/`, `pipelines.js:3460,3492,3502,3545,3564` forwards session_options via from_pretrained. `models.js:7869–7883,1121–1135,250–253,338–354` copies options and supplies execution providers. `backends/onnx.js:149–156` calls InferenceSession.create with them. `node_modules/onnxruntime-node/lib/backend.ts:42–44` passes them to loadModel. The [1.24.3 Node binding:182–284](https://github.com/microsoft/onnxruntime/blob/v1.24.3/js/node/src/session_options_helper.cc#L182-L284) applies both counts and both memory booleans, recursively joining extra keys with dots. Use string leaves, e.g. `extra: {session: {intra_op: {allow_spinning: '0'}}}`.

**Read in code.** A live thread-count setter was not found. Counts are SessionOptions at creation, absent from RunOptions and the live interface (`node_modules/onnxruntime-common/lib/inference-session.ts:49–105,416–464,524–644`). Recreate to resize the pool with this API. Batch size can change between calls.

## Recommendations

1. **Inferred from thread and CPU tables.** For Electron background work on this host, start with 4 intra-op threads, sequential execution and spinning disabled. Test 2 under pressure and 6 on sustained idle. Four with spin off used 0.04986 vs auto 0.23808 CPU s/text at 71.9 vs 83.0 texts/s. Its 200 ms tail used under 0.0002 CPU s in every trial versus 0.600 median with spin on. Risk: slower completion under a cap. Only four was tested without spin. Auto had two noisy runs, so the exact speed ranking is uncertain.
2. **Inferred from recreation timings.** Set counts at session creation in the shared worker. Let Electron, VS Code and CLI supply budgets appropriate to each host. For transient pressure pause between batches, reserving reloads for sustained changes. Avoids repeated quarter-second reloads. Risk: current batch still runs to completion (4-thread p95 median 509 ms).
3. **Inferred from cosine and memory tables.** Preserve batch boundaries and order for vector compatibility. Batch 8 saved 149 MiB and cut median p95 to 104 ms, but every comparison missed the cosine target. Sorting also failed. Gate either on retrieval evaluation. For memory pressure with unchanged layout, test disabling the CPU arena first (44 MiB lower median peak, risk of higher latency and CPU). Thread caps alone showed little RSS relief.

## Open questions

- **Inferred from load and timing spread.** What caps maintain Electron input latency on smaller CPUs and under concurrent indexing? Repeat with controlled foreground work, including 2 and 6 with spin off.
- **Measured gap.** Retrieval quality and the cause of layout-dependent differences were not tested. How do changed batch neighbors and padding affect ranking against existing stored vectors?
- **Measured gap.** Does the arena saving persist across long jobs and multiple model sessions? The sample covers one short symbol workload.
