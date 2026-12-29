# Final Independent Code-Logic Review — TASK_2026_2563_a2c6

Verdict: **REVISE**

Review family: antigravity; implementer families: codex, claude

Scope: `git diff main...HEAD -- libs apps` (19 files in `libs/` and `apps/`), with focus on `HEAD` (`228521ee3c`), `bench/layout.mjs`, and callers of every changed export across Electron, CLI, and VS Code. No Blocking or Serious defect was found; one Moderate evidence/compatibility gap on D19 and three Minor defects remain.

## Findings

### 1. Moderate — D19's decision to keep `formatRevision` with `EMBED_BATCH_SIZE = 1` is not supported by `bench/layout.mjs`

- **File**: `.ptah/specs/TASK_2026_2563_a2c6/bench/layout.mjs:15-21`, `.ptah/specs/TASK_2026_2563_a2c6/decisions.md:26-29`, `libs/backend/memory-curator/src/lib/embedder/embed-batches.ts:19`, `libs/backend/memory-curator/src/lib/embedder/embedder-worker-client.ts:80`
- **Trigger**: Existing users have stored vectors built at batch 32 (`formatRevision: 'q8-cls-normalized-v1'`). With `EMBED_BATCH_SIZE = 1` and no `formatRevision` bump, new inserts, dirty repairs, and remaining backfill pages write batch-1 vectors into the same index while search queries are always embedded at batch 1. (`read in code`)
- **Effect**:
  - `decisions.md:28` concludes "A mixed index is not worse, so `formatRevision` stays" from `halfB8halfB32` (0.801 vs `b32` 0.794), but `bench/layout.mjs:20` builds `mix` from `A` (batch 32) and `C` (batch **8**), never from `A` (batch 32) and `ONE` (batch **1**). (`read in code`)
  - In `halfB8halfB32`, both halves have batch-quantization mismatch against batch-1 query vectors (`ONE.out[q]`). In the actual production `b1 + b32` index, the `b1` half matches the query quantization regime while `b32` vectors diverge (min cosine 0.9375, median 0.9778, `documented` in `decisions.md:27`). Whether `b1` rows systematically outrank `b32` rows or degrade retrieval in a `b1 + b32` index is unmeasured. (`inferred`)
  - Additional benchmark gaps: `layout.mjs:15` has no warm-up before `A` (biasing `textsPerSec.b32` low), uses self-queries from 512 `code_symbols` (`layout.mjs:8,18-19`) with no `memory_chunks` or relevance labels, and `research-1`'s batch-1 numbers (`decisions.md:29`) were measured with `spin: 1` (`bench/runs.jsonl:8,17`), not production's `allow_spinning: '0'` (`embedder-worker.ts:199`), where ORT thread-pool wakeup runs 32x as often per page. (`read in code`)
  - Note: `layout.mjs`'s first comparison (`cmp(A, B)` vs `cmp(A, ONE)`) **is** fair for showing that two random batch-32 orders already diverge nearly as much as batch 32 vs batch 1 on `code_symbols`. (`read in code`)
- **How confirmed**: Read `bench/layout.mjs:1-21`, `decisions.md:26-30`, `bench/runs.jsonl:8,10,15,17`, `embedder-worker.ts:199`, `embedder-worker-client.ts:80`.
- **Smallest fix**: Add `halfB1halfB32` (`i % 2 ? A : ONE`), a top-10 `b1`-share bias check (expected ~0.50 if unbiased), and a warm-up call to `bench/layout.mjs`; re-run on `code_symbols` and `memory_chunks` with `allow_spinning: '0'` before finalizing `formatRevision`.

### 2. Minor — Stale background units remain queued in `InferenceQueue.background` while interactive traffic stays non-empty

- **File**: `libs/backend/memory-curator/src/lib/embedder/inference-queue.ts:29-31,51-71`, `libs/backend/memory-curator/src/lib/embedder/embedder-worker.ts:382-385,426-428`
- **Trigger**: One or more background units are queued, then cancelled or expired, while interactive requests keep `this.interactive` non-empty and no live background unit is queued behind them. Additionally, `enqueue()` (`inference-queue.ts:31`) checks `request.cancelled()` but not `staleReason(request)` for `expiresAtMs`. (`read in code`)
- **Effect**: `this.background.some((waiting) => !staleReason(waiting.request))` returns `false`, so `this.burst` stays `0`, `preferBackground` never triggers, and `this.background.shift()` is never reached while `this.interactive` is non-empty. Stale background units stay unrejected, keeping `handleMessage` closures, `msg.texts`, and `cancellations` map entries alive in `embedder-worker.ts` and adding O(stale) scans to every interactive dispatch until `this.interactive` drains. (`read in code`, `inferred`)
- **How confirmed**: Read `inference-queue.ts:16-78` and `inference-queue.spec.ts:37-64` (the spec only observes `dead` rejecting because `interactive` drains and live `b` arrives).
- **Smallest fix**: Reject `staleReason(request)` on entry in `enqueue()`; at the top of `dispatch()`'s `while` loop, shift and reject stale heads of `this.background`, resetting `this.burst = 0` if `this.background` becomes empty, then compute `overtakes = request.interactive && this.background.length > 0`.

### 3. Minor — `CodeSymbolStore.fill` holds a 120 s lease without a heartbeat across a 32-text page now subject to up to 128 interactive overtakes

- **File**: `libs/backend/memory-curator/src/lib/code-symbol.store.ts:478-507`, `libs/backend/memory-curator/src/lib/embedder/embed-batches.ts:19`
- **Trigger**: `CodeSymbolStore.fill` claims a 120 s lease (`:478`) with no renewal heartbeat and calls `this.embedder.embed(32 texts, { inputType: 'document' })` (`:490,1485`) while continuous searches/reranks run. (`read in code`)
- **Effect**: With `EMBED_BATCH_SIZE = 1`, one 32-text page is 32 queue units, so up to `32 * 4 = 128` interactive units (including batched cross-encoder reranks) can overtake it instead of 4. Unlike `ReembedCoordinator.infer` (`reembed-coordinator.ts:724-731`), `fill` does not renew its lease while waiting; if the wait exceeds 120 s, `publishCodePage` returns `null` and discards the 32 computed vectors (dirty keys remain intact so `ReembedCoordinator` repairs them later — wasted CPU, no data loss). (`read in code`, `inferred`)
- **How confirmed**: Read `code-symbol.store.ts:471-511`, `reembed-coordinator.ts:701-731`, `inference-queue.ts:51-77`.
- **Smallest fix**: Wrap `this.embedderEmbed(...)` in `CodeSymbolStore.fill` with the same 40 s lease-renewal heartbeat (`LEASE_MS / 3`) used by `ReembedCoordinator.withHeartbeat`, or accept and document the best-effort discard.

### 4. Minor — Stale header comment in `embed-batches.ts` contradicts `EMBED_BATCH_SIZE = 1`

- **File**: `libs/backend/memory-curator/src/lib/embedder/embed-batches.ts:4-5`
- **Trigger**: Reading the file-header comment ("One transformers.js pipeline call per chunk of texts instead of one per text") directly above `EMBED_BATCH_SIZE = 1` (`:19`). (`read in code`)
- **Effect**: Misleads future maintainers about runtime batching behavior; no runtime defect. (`read in code`)
- **How confirmed**: Read `embed-batches.ts:1-20`.
- **Smallest fix**: Update the header comment to reflect that chunk size defaults to 1 (`EMBED_BATCH_SIZE`) while `embedInBatches` still accepts an explicit `batchSize` for callers/tests.

## Checked and Found Correct

Focused Jest command (`measured`, exited 0):
`npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/embedder/embed-batches.spec.ts libs/backend/memory-curator/src/lib/embedder/inference-budget.spec.ts libs/backend/memory-curator/src/lib/embedder/inference-queue.spec.ts libs/backend/memory-curator/src/lib/embedder/embedder-worker.spec.ts libs/backend/memory-curator/src/lib/embedder/embedder-worker-client.spec.ts libs/backend/memory-curator/src/lib/reembed-coordinator.spec.ts` -> 6 suites, 112 tests passed.

1. **Starvation and overtake bound (`inference-queue.ts`, `embed-batches.ts`, `embedder-worker.ts`)**: Live background work cannot starve (`read in code`, `inferred`). While any live background unit waits, `this.background.some(...)` is `true`, so `burst` strictly reaches `MAX_INTERACTIVE_BURST` (4) and dispatches background work (skipping stale heads without resetting `burst`). In `embedInBatches` (`embed-batches.ts:50-57`), `unit.run()` calls `resolve(tensor)` before returning (`inference-queue.ts:36`), so text `k+1` is pushed to `this.background` in the resumption microtask before `.catch().finally()` invokes `dispatch()` (`inference-queue.ts:71-77`). A 32-text page is bounded to at most 128 interactive overtakes, never unlimited.
2. **Mid-page cancellation, expiry, partial failure, and dispose (`embed-batches.ts`, `embedder-worker.ts`, `embedder-worker-client.ts`)**:
   - Cancellation/expiry mid-page: `EmbedderWorkerClient` rejects locally, sends `{ type: 'cancel', id }`, and sets `expiresAtMs` on requests with finite `deadlineMs` (`embedder-worker-client.ts:198-222`). After the in-flight single text finishes, `queue.enqueue` rejects on `request.cancelled()` (`inference-queue.ts:31`) or `dispatch()` rejects on `staleReason(request)` (`:60-64`), stopping remaining texts and publishing nothing. (`read in code`)
   - Partial failure: `embedInBatches` throws on the first failed chunk (`embed-batches.ts:52-56`), rejecting the entire `embed()` call without partial vectors; `InferenceQueue` clears `this.active` in `finally` and continues (`inference-queue.ts:71-77`). (`read in code`)
   - Dispose mid-page: `dispose()` calls `queue.cancelPending()` and replaces `embedder`/`reranker` loaders synchronously (`embedder-worker.ts:258-265`), flipping `owner !== embedder` (`:380`) so the next `embedInBatches` iteration rejects before touching the disposed pipeline; pipeline disposal awaits `settled` (the active text). (`read in code`)
3. **Every embedder caller across hosts (`read in code`)**:
   - All 15 non-test `.embed(` call sites audited (`code-symbol.store.ts:1294-1295,1485`, `memory-search.service.ts:285`, `memory.store.ts:794`, `embedding-provider-router.ts:187,209,222`, `reembed-coordinator.ts:252,730`, `search-worker-host-calls.ts:286,351,450`, `search-worker-host-embedder.ts:126`).
   - All production `inputType: 'query'` callers send 1 text (`[query]` / `[text]`; `search-worker-host-calls.ts:147` enforces length 1 for worker queries). Multi-text local callers (`ReembedCoordinator.infer`, `MemoryStore.embedChunks`, `CodeSymbolStore.fill`) all pass `inputType: 'document'` with no `deadlineMs` (no `expiresAtMs` timeout risk on 32-text pages).
   - No other `IEmbedderWorkerProcessFactory` exists outside `ElectronEmbedderWorkerFactory` (`lowerProcessPriority: true`) and `CliEmbedderWorkerFactory` (`lowerProcessPriority: false`); `tools/mcp-bench` uses `cli-engine` (`read in code`). VS Code registers no factory and keeps its BM25-only behavior.
4. **Changed exports and callers outside the diff (`read in code`)**:
   - `embedderThreadBudget` (`index.ts:129`), `EmbedderWorkerInitMessage` (only 2 factories + worker specs construct it), `ReembedCoordinator` (`boot-thoth-runtime.ts`, `cli-engine/thoth-runtime.ts`, `embedder-rpc.handlers.ts`, `embedding-settings.handlers.ts`), and `BackgroundWorkGovernor` (`whenClear` callers all keep existing `'timeout'` handling; only log text/comments changed).
   - `apps/ptah-electron/tsconfig.embedder-worker.json:3-7` includes `embedder/**/*.ts`, covering `inference-budget.ts` and `inference-queue.ts`.
5. **ReembedCoordinator pacing, leases, turns, and snapshots (`reembed-coordinator.ts`)**: `admit`, `observeGovernor`, `nextEligibleAt`, `episode`, `sameJob` (`sequence + 1` verified against `VectorIndexRegistry.claim`/`release` at `vector-index-registry.ts:107-168`), `withHeartbeat`, `dirty`/`cursor`/`drain` alternation, and `advance` retention on repair all hold (`read in code`, `measured` via 41 passing specs).

## Could Not Check

- Real Electron / CLI / macOS / Windows runtime measurements: running `bench/layout.mjs` (or `worker-in-electron.cjs`) against `~/.ptah/state/ptah.sqlite` and packaged builds, nice-value inheritance in Electron's sandbox, and `b=1` with `allow_spinning: '0'` throughput.
- Workspace-wide `tsc`, ESLint, `nx build-embedder-worker`, and `cli-engine`/`vscode-core`/`ptah-electron` Jest suites (outside the single allowed focused Jest command for this review).
- Mutation testing of the specs (source files are read-only).

## Recommendations

1. **Close D19's `halfB1halfB32` evidence gap (Finding 1)** — Evidence: `bench/layout.mjs:20`, `decisions.md:28`, `bench/runs.jsonl:8,17`. Expected effect: confirms whether existing batch-32 indexes suffer ranking bias or quality loss when mixed with batch-1 writes, and verifies `b=1, spin=0` CPU/throughput on both `code_symbols` and `memory_chunks`. Risk: if `b1 + b32` biases top-K results, shipping without a `formatRevision` bump degrades search until the next model change.
2. **Prune stale heads in `InferenceQueue` (Finding 2)** — Evidence: `inference-queue.ts:29-31,51-71`. Expected effect: immediately rejects expired/cancelled background units under continuous searches, frees `cancellations` entries, and makes overtake detection O(1). Risk: very low; unit-testable in `inference-queue.spec.ts`.
3. **Add lease heartbeat to `CodeSymbolStore.fill` (Finding 3)** — Evidence: `code-symbol.store.ts:478-507`. Expected effect: prevents 120 s lease expiry during heavy search/rerank traffic over a 32-text inline fill page. Risk: low; reuse the 40 s interval pattern from `reembed-coordinator.ts:701-722`.
4. **Update stale header comment in `embed-batches.ts:4-5` (Finding 4)** — Evidence: `embed-batches.ts:4-5,19`. Expected effect: eliminates contradictory documentation. Risk: none.

## Open questions

1. Does a `halfB1halfB32` mixed index (existing batch-32 rows + new batch-1 rows) bias batch-1 query top-10 retrieval toward batch-1 rows, and if so, should `formatRevision` be bumped?
2. What is the actual throughput and CPU cost of `EMBED_BATCH_SIZE = 1` combined with `allow_spinning: '0'` on `memory_chunks` (longer prose) as well as `code_symbols`?
