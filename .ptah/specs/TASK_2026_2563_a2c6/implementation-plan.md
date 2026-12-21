# TASK_2026_2563_a2c6 - Implementation plan

Author: orchestrator (Claude, in-process). Evidence: `research-1` to `research-6` and `context.md` in this folder.

## Goal and acceptance

1. The embedder process runs one inference at a time, with at most the machine budget of intra-op threads. On 28 logical CPUs: 4, not 20.
2. The re-embed job makes progress while sessions generate, at a low duty cycle, and never bursts over the budget.
3. (PR 2) Agent output checkpoints no longer live in `global-state.json`, so a small state change does not rewrite 56 MB.
4. Progress and log text state what happens.
5. Stored vectors stay valid: same model, batch size (32), batch order, pooling, dtype, `formatRevision`.
6. Electron first. CLI keeps working with the same budget. VS Code has no embedder factory and keeps its behaviour.

Delivery: two pull requests. PR 1 = batches A, A2 and B (this branch). PR 2 = checkpoint storage (own plan, branch and worktree).

## PR 1

### Batch A - machine budget for the embedder worker

Write set:
- new `libs/backend/memory-curator/src/lib/embedder/inference-budget.ts` and `inference-budget.spec.ts`
- `libs/backend/memory-curator/src/lib/embedder/embedder-worker-protocol.ts`, `embedder-worker.ts`, `embedder-worker.spec.ts`
- `libs/backend/memory-curator/src/index.ts` (export)
- `apps/ptah-electron/src/services/platform/electron-embedder-worker-factory.ts` and a spec for it
- `libs/backend/cli-engine/src/lib/thoth/cli-embedder-worker-factory.ts` and a spec for it

Design:
- `embedderThreadBudget(logicalCpus: number): number` = `clamp(floor(logicalCpus / 4), 1, 4)`. Non-finite or < 1 gives 1.
  The caller passes `os.availableParallelism()`. Pure function, no OS access, so the spec is a table:
  1->1, 2->1, 4->1, 8->2, 12->3, 16->4, 28->4, 64->4.
- `EmbedderWorkerInitMessage` gets two REQUIRED fields, so a host that forgets them fails typecheck:
  `intraOpThreads: number` and `lowerProcessPriority: boolean`.
- `embedder-worker.ts` passes to `mod.pipeline` for BOTH targets:
  `session_options: { intraOpNumThreads, interOpNumThreads: 1, extra: { session: { intra_op: { allow_spinning: '0' } } } }`.
  Before `init` arrives the worker default is 1 thread.
- When `lowerProcessPriority` is true the worker calls `os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL)` in the
  `init` handler, before any model load. Order matters on Linux: new threads inherit the nice value of their creator.
  Measured: set before load, the main thread and all 3 pool threads have nice 10; set after load, only the main thread has it.
  A failure is logged or ignored with a `degradation-audit` comment; it never blocks embedding.
- Electron passes `true` (own utility process). CLI passes `false`: its worker is a thread, and on macOS and Windows
  `setPriority` would lower the whole CLI process.

Evidence: 4 threads with spinning off: 71.9 texts/s, 0.050 CPU s/text; default: 83.0 texts/s, 0.238 CPU s/text (two of three
default runs noisy). Vectors are identical across thread counts (cosine 1.0 to 7 decimals, 256 short symbol texts; bit identity is not proven). Values for machines other than 28 logical CPUs are inferred.

### Batch A2 - one inference queue in the worker (review finding 6)

Write set: `embedder-worker.ts`, `embedder-worker-protocol.ts`, `embedder-worker-client.ts`, their specs (same batch as A).
- A thread count bounds one ORT session, and the worker holds two (embedder, reranker) that can overlap. The worker therefore runs all
  inference through ONE queue, one ORT call at a time. The budget is then the limit for the whole process.
- The queue unit is one batch of at most 32 texts, or one rerank call. Two levels: interactive first, then background, FIFO in each.
  `EmbedRequest` gets `interactive: boolean`, set by the client from `inputType === 'query'`. Rerank is interactive. Warm-up is background.
- Bounded service: after `MAX_INTERACTIVE_BURST = 4` consecutive interactive units, one waiting background unit runs, then the count resets.
  So an interactive request waits for the running unit, earlier interactive work, and at most one background batch per four of those.
- Background progress is then certain under constant searches. A document page can still wait longer than its lease: `infer()` renews
  the lease while it waits, with the same heartbeat as the warm-up (`reembed-coordinator.ts:525-533`). A rejected unit never stops the queue.
- Batch composition inside one embed request does not change.

### Batch B - paced re-embed instead of stall (revised after review)

Write set: `libs/backend/memory-curator/src/lib/reembed-coordinator.ts` and its spec;
`libs/backend/vscode-core/src/diagnostics/background-work-governor.ts` and its spec (log text only).

Pace the cost, not the step:
- Admission result has three values: `clear`, `paced` (the 5 s wait ended with outcome `timeout` AND the governor is still not clear), or `stopped`.
  An `AbortError` from `whenClear` means `stopped`: use the coordinator stop path (release, settle the manual promise, no reschedule, no `failed`).
- In `paced` mode a unit that ran inference is followed by `PACED_INFERENCE_PAUSE_MS = 5_000`. A unit without inference (hashing, count,
  covered page, reconcile, repair) is followed by `PACED_SCAN_PAUSE_MS = 250`. In `clear` mode the delay stays 0.
- In `paced` mode the next unit does not wait the 5 s admission again. `nextEligibleAt` holds the pause: a refresh, retry or other wake-up
  while busy cannot shorten it. It is cleared when the governor becomes clear. The manual rebuild keeps its present priority.
- Only successful continuations are transformed. `fail`, `checkpoint-pressure`, the retirement-only exemption and the workspace page path keep
  their present results. `checkedAt` and `pressure` survive a release. Paced success resets `backoff`.

Lease (finding 1):
- Release after a paced inference page only, at a persisted cursor. Keep the lease and `index.count` / `index.coverage` through count and
  reconcile, including repairs, and renew it. Discard the scans only on real lease loss, generation change or shutdown.

Progress and cursor starvation (findings 4 and 5):
- No key counting. Alternate the work instead: one dirty page, then one cursor page. The cursor page is read with an empty dirty list, so it advances
  `cursor` and `completed`. When the cursor pass is complete, drain the remaining dirty pages, then reconcile. `ready` still needs an empty dirty queue.
- Emit a snapshot after each publication and keep the last counts on reclaim. `total` and `completed` keep their present meaning (cursor traversal).

Governor ceiling log: remove "proceeding", because the adopter decides.

Estimates (inferred, not acceptance limits): inference pages are between 997 (31,895 / 32) and about 2,400. Clear: about 8 to 20 min.
Permanently busy: the pauses alone take 1.4 to 3.4 h; batch time, scans and repairs add to it. This is not an upper bound. Sustained edits extend it. End-to-end time is unmeasured.

### Tests for PR 1

- Budget table. Worker: `session_options` for both targets; one-thread default before `init`; priority set before the first load; a priority
  failure does not stop embedding; never two ORT calls at once; interactive before background; a failed unit does not stop the queue.
- Client: `interactive` from `inputType`. Factories: Electron and CLI init messages.
- Coordinator, fake timers: permanent busy reaches `ready` with the 513-row fixture; empty index; manual; late gap; orphan; lease loss;
  queued wake-up does not shorten the pause; constant searches with a queued warm-up and a document page through publication; slow queue
  longer than the lease; clear then busy; WAL pressure while busy; standalone retirement; governor already disposed and
  disposed during the wait; dirty refill does not stop the cursor; emitted counts through a pause.
- Coordinator measures the built app before and after: thread count, CPU, and search latency during a re-embed.

### Binding implementation notes

Notes 1 to 7 of `implementation-plan-review-r2.md` are part of this plan: queue only runnable model calls (loads stay outside the slot);
dispose does not wait for the queue; skip expired units that have not started; alternate only during a live cursor pass; keep the turn across an
intentional release; timing figures are scenarios; observe governor disposal between waits.

## PR 2 - agent output checkpoints in their own files

NOT approved here. Review findings 7, 8 and 9 (write order, durable migration, downgrade, startup cost) need a separate plan,
`checkpoint-storage-plan.md`, with its own review before any code. Goal and evidence stay as in acceptance item 3.

## Not in this task (one follow-up task each)

- Voice worker threads: `kokoro-js` 1.2.1 drops `session_options`; no voice measurements exist.
- Vectors depend on batch layout (cosine down to 0.95): retrieval effect unknown.
- TypeScript diagnostics worker: 2.5 GB PSS with a 1 GB heap flag. Tree-sitter worker CPU that the log does not explain.
- `observation_queue`: 33,521 pending rows, 275 MB. Overlapping plan-usage probes (up to 715 MiB RSS together).
- Battery and thermal pacing. Local vectors built for workspaces with a hosted provider.

## Lane-introduced constraints

- None that remove a capability. Trade-off: sampled throughput with a clear app is about 13 % lower, so equal work takes about 15 % longer.
