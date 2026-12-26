# Code logic review - TASK_2026_2563_a2c6, PR 1 (batches A, A2, B)

Verdict: APPROVED

Review family: claude; implementer family: codex

Scope: `git diff` (12 files) and the untracked `inference-budget.ts`, `inference-queue.ts`, their specs and the two factory specs.
I found no Blocking, Serious or Moderate defect. The three findings below are Minor. None of them blocks the pull request.

## Findings

### 1. Minor - the burst counter grows while no background unit waits

- File: `libs/backend/memory-curator/src/lib/embedder/inference-queue.ts:52-55,69`
- Trigger: 10 interactive units run with an empty background queue, so `burst` becomes 10. Then a background batch and a
  search arrive while the tenth unit runs. The queue prefers background (`burst >= 4`), so the search waits one background batch.
- Effect: a search can wait for one 32-text batch (about 0.45 s at 4 threads, inferred from the research-1 rate) after
  four interactive units, even when no background unit waited during those four units. The plan says "one *waiting* background
  unit". The stated bound (one background unit for each four interactive units) still holds, so this is a small latency cost only.
- Confirmed: by reading only.
- Smallest fix: count the burst only while background work waits, for example
  `this.burst = request.interactive ? (this.background.length ? this.burst + 1 : 0) : 0;`.

### 2. Minor - each paced page claim emits a `preparing` snapshot

- File: `libs/backend/memory-curator/src/lib/reembed-coordinator.ts:531-545` with the paced release at `:587-591`
- Trigger: permanent busy state. After each paced inference page the coordinator releases the lease. The next step claims again
  and calls `emit('preparing')`. Then `processIndex` calls `emit('embedding')` in the same synchronous run (`:661`).
- Effect: every 5 s, listeners get `preparing` and then `embedding`, with two `sequence` increments. A renderer that shows each
  push can show a short "preparing" label during a long busy re-embed. This is against acceptance item 4 (the text states what happens).
  The counts stay correct.
- Confirmed: by reading only. I did not check how the renderer shows the `preparing` stage.
- Smallest fix: on a claim where `sameJob` is true, do not emit `preparing`. Keep the emit for a new job.

### 3. Minor - the worker drops an out-of-range thread count to 1, not to the cap

- File: `libs/backend/memory-curator/src/lib/embedder/embedder-worker.ts:354-356`; `embedder-worker.spec.ts` case `5` codifies it
- Trigger: a later change raises the cap in `embedderThreadBudget` above 4 (research-4 suggested 8). The worker
  receives 5 or more and uses 1 thread.
- Effect: none today, because `inference-budget.ts:3` caps at 4. After such a change, embedding becomes about 4 times
  slower with no error. No test connects the budget function to the worker limit.
- Confirmed: by reading only.
- Smallest fix: clamp in the worker (`Math.min(4, threads)` for integers of 1 or more), or share one exported constant for the cap.

## What I checked and found correct

Commands run (focused, from the worktree root):
- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath` for
  `inference-queue`, `inference-budget`, `embedder-worker`, `embedder-worker-client` and `reembed-coordinator` specs: 102 passed.
- `npx jest --config libs/backend/cli-engine/jest.config.cjs ... cli-embedder-worker-factory.spec.ts`: 1 passed. Batch A could not
  run it because it used the `.ts` config name. The CLI factory test passes with the `.cjs` config.

1. Queue (`inference-queue.ts`)
   - Each unit settles exactly once: run resolves, `.catch(unit.reject)` rejects a thrown unit, dispatch rejects stale units,
     and `cancelPending` rejects queued units. `active` is cleared in `finally`, so a failed unit cannot keep the slot.
   - A synchronous throw in `call` becomes a rejection because `run` is `async`.
   - A cancelled or expired unit is skipped before start and does not change `burst`. A running unit keeps the slot until it settles.
   - The embedder and the reranker share one module-level queue (`embedder-worker.ts:252`). Rerank is interactive and warm-up is background.
   - onnxruntime-node 1.24.3 `run` is a synchronous binding call inside `setImmediate` (`onnxruntime-node/dist/backend.js`), so
     native calls could not overlap before this change either. The value of the queue is the priority order. This is correct and not a defect.
2. Worker load and dispose
   - Model loads are outside the slot (`embedder.get()` before `queue.enqueue`), so a cold reranker does not block warm embeddings.
   - Load failure: `cached = undefined` in the loader `catch`, so the next request retries. Waiting callers get the error.
   - Dispose: `cancelPending` runs first, then the loaders are swapped synchronously. The next batch of an older request fails
     at `enqueue` because `owner !== embedder`. The old pipeline is released only after the running unit settles.
3. Client and protocol
   - Cancel race with a result: the client posts `cancel` only while the slot exists. The worker deletes the cancel entry in
     `finally`. A late cancel or a late reply has no effect. Port order guarantees that the request arrives before its cancel.
   - Crash and restart: `handleExit` rejects all pending requests. The next `ensureWorker` calls `factory.spawn()`, which posts
     `init` again, so the thread budget and the priority apply to each new process.
   - `expiresAtMs` uses `Date.now()` in both processes on the same host. Only a wall-clock step between post and dispatch can
     change the result. The client timer still sends `cancel` in that case.
   - `interactive` survives every path: `PERSISTENCE_TOKENS.EMBEDDER` is the `EmbedderWorkerClient` itself (`di/register.ts:82`),
     and all query callers pass `inputType: 'query'`. Re-embed and inline writes pass `document`.
4. Priority
   - `loadModel` is a synchronous binding call on the worker main thread (`binding.d.ts:25`, `backend.js` constructor). On Linux the
     ORT pool threads therefore inherit the nice value that `init` set. `init` is the first message of each spawn in both factories.
   - A throw from `setPriority` is caught. The spec checks that embedding still works after the throw.
   - The CLI passes `lowerProcessPriority: false`, so it does not renice. It still gets the thread budget.
5. Session options through `@huggingface/transformers` 3.8.1
   - `pipeline` passes `session_options` into `pretrainedOptions` (`src/pipelines.js:3480-3492`). `getSession` copies it
     (`src/models.js:250`), and `createInferenceSession` passes it to `InferenceSession.create` (`src/backends/onnx.js:156`).
     The embedder (`feature-extraction`) and the reranker (`text-classification`) use the same path.
   - The native binding knows `extra`, `intraOpNumThreads` and `interOpNumThreads` (strings in `onnxruntime_binding.node`). The
     nested `extra` object was accepted in `bench/recreate.jsonl` (session created, thread count 11 to 14 with 4 threads).
6. Coordinator (`reembed-coordinator.ts`)
   - Admission: `clear`, `paced` (5 s timeout in the same episode) and `stopped` (abort or disposed governor, with the stop path).
     The governor resolves waiters before it notifies listeners, so a clear during the wait returns `clear`.
   - `nextEligibleAt` holds the pause against `retry`, `refreshWorkspace` and `ensure` wake-ups (`:476-477`). The clear listener
     resets it and wakes a paused loop. A new busy episode needs a new 5 s admission, also when it starts during `preflight` (`:507-512`).
   - The lease is released only after a paced inference page without a coverage scan. It is kept through count, hashing, warm-up,
     covered pages and repairs. `advance` keeps the coverage scan only when `renew` still succeeds.
   - Turn order: dirty, cursor, dirty, and so on during a live pass. An empty cursor page sets `drain`. `drain` empties the queue,
     then `reconcile` runs. Lease loss resets the turn to `dirty`, and the loop returns to `drain` after one empty cursor page.
     A code dirty page always has `hashes` (the dirty keys), so `last` is defined and the loop cannot spin on tombstones.
   - `ready` comes only from `reconcile`, after the coverage scan and an empty dirty queue (the registry checks the queue under its lock).
   - Dispose during each await (`admit`, `preflight`, `withHeartbeat`, `page`) ends with an aborted signal and no publish after release.
     Governor disposal calls `dispose()` through `onChange`, also during a paced pause.
   - Two processes: each publish is checked against the lease sequence. A peer that advances the job during a pause refreshes the
     counts on the next claim.
7. The other callers of `whenClear` (backup, retention, curator, indexers, plugin activation) still treat `timeout` as "proceed". The
   governor change only edits comments and the log text, so their behavior does not change.
8. Tests: the coordinator specs use the real `BackgroundWorkGovernor`, the real registry on SQLite and, in one case, the real
   `InferenceQueue`. They check order, pause timing, `whenClear` call counts, lease owners and the final `ready` state, not only mocks.
   The queue spec checks the exact dispatch order, so removal of the burst rule makes it fail.

## What I could not check

- Mutation checks: the rules make all source files read-only, so I did not remove the fixed behavior to see the tests fail.
  My test-strength claims in item 8 come from reading the assertions.
- Real Electron behavior: thread count, nice values in a packaged utility process (sandbox policy), CPU use and search latency
  during a re-embed. These need the coordinator's measurement on the built app.
- The renderer display of rapid `preparing` and `embedding` pushes (finding 2).
- Windows and macOS `setPriority` effect on the whole utility process. It is correct by documentation, but I did not run it.
- `npx tsc` and ESLint: the coordinator runs the project checks now.
