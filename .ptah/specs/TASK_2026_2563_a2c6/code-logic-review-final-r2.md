# Final Independent Code-Logic Review (Round 2) — TASK_2026_2563_a2c6

Verdict: **APPROVED**

Review family: antigravity; implementer families: codex, claude

Scope: `git show HEAD` (`947d9b415d`, 7 files changed), verifying the four resolutions to `code-logic-review-final.md`.

## Findings

None.

## Verification of the Four Items

### 1. D20 (`decisions.md:31`) and `bench/layout.mjs:1-40` — Conclusion supported

- **Checked (`read in code`)**:
  - `bench/layout.mjs:8-11` now runs against both `code_symbols` (`GROUP BY text_hash ... LIMIT 512`) and `memory_chunks` (`SELECT DISTINCT text ... ORDER BY id LIMIT 512`).
  - `bench/layout.mjs:12,18` matches production `embedder-worker.ts:194-200` (`Alibaba-NLP/gte-modernbert-base`, `dtype: 'q8'`, `intraOpNumThreads: 4`, `interOpNumThreads: 1`, `allow_spinning: '0'`, `pooling: 'cls'`, `normalize: true`) and warms the pipeline (`texts.slice(0, 32)`) before timing `A`.
  - `bench/layout.mjs:27-40` builds `mixedWithOldB32.b1` (`mixed(ONE)`), pairing `ONE` (batch 1) with `A` (batch 32) across both parities (`parity` 0 and 1). Every row takes both roles (`old` and `new`), eliminating row-level hubness bias, and the denominator `2 * n * 10` matches total top-10 slots across `2` parities × `n` queries (`top(q, X)` excludes `i === q`, giving exact 50/50 candidate balance across the two parities).
- **Conclusion (`documented`, `inferred`)**: D20 reports `newLayoutShare` of 50.9% (`code_symbols`) and 48.9% (`memory_chunks`) against batch-1 queries — straddling 50% with opposite signs, which rules out a systematic ranking advantage for batch-1 rows over stored batch-32 rows. With `allow_spinning: '0'`, batch 1 is equal or faster per text (code 17.3 vs 17.4 ms; memory 24.6 vs 46.8 ms) with much shorter worst-case call latency (33 vs 692 ms; 65 vs 2,117 ms). D20 explicitly states the overlap-by-construction caveat and sample limits (512 rows/table, self-queries, no human labels). Keeping `formatRevision` is supported.
- Note (non-defect): `bench/layout.mjs:1` still has the older script comment mentioning batch 8; it is a research script outside `libs/` and `apps/`.

### 2. `inference-queue.ts:53-89` and `inference-queue.spec.ts:66-84` — No new defect

- **Checked (`read in code`)**:
  - `dropStaleBackground()` (`inference-queue.ts:54-60`) iterates backwards (`length - 1` down to `0`), splicing and rejecting every cancelled or expired background unit while preserving FIFO order for surviving units, and resets `this.burst = 0` when `this.background` empties. Because `unit.reject` is a native Promise rejector, rejection handlers run asynchronously as microtasks and cannot re-enter `dispatch()` synchronously; `embedder-worker.ts:380` `cancelled()` is a pure boolean check.
  - Because `this.active === undefined` implies both queues are empty between synchronous turns (`inference-queue.ts:62-89`), any queued background unit is guaranteed to reach `dropStaleBackground()` as soon as the single currently active unit settles, even under continuous interactive traffic.
  - `overtakes = request.interactive && this.background.length > 0` (`inference-queue.ts:78`) accurately reflects overtaking live waiting background work since `dropStaleBackground()` ran immediately prior at `:64`. In the negligible case where a background unit crosses `expiresAtMs` during a synchronous loop skipping stale interactive units, it is pruned at the next dispatch (or skipped and `burst` reset at `:72-79` if `preferBackground` pops it).
  - `enqueue()` (`inference-queue.ts:31`) still checks `request.cancelled()` rather than `staleReason(request)`; an already-expired unit submitted while `active` is busy waits at most one active call before `dropStaleBackground()` (or `:72`) rejects it without running or affecting fairness.
  - New regression test (`inference-queue.spec.ts:66-84`) confirms a cancelled background unit rejects at the next dispatch (`searches < 3`) under continuous interactive submissions.

### 3. D21 (`decisions.md:32`) — `CodeSymbolStore.fill` lease accepted

- **Checked (`read in code`)**:
  - `CodeSymbolStore.fill` (`code-symbol.store.ts:471-511`) claims a 120 s lease (`:478`), embeds up to 32 texts per page (`:483-491`), and commits via `publishCodePage` (`code-vector-backfill.ts:84-105` -> `VectorIndexRegistry.publish`/`commit` in `vector-index-registry.ts:243-354`).
  - `commit()` checks `lease_expiry > now` atomically inside the write transaction (`vector-index-registry.ts:293,328`); on expiry it rolls back and returns `null`, leaving `embedding_index_dirty` entries intact so `ReembedCoordinator` repairs the page later without data loss. (Note: `commit()` does not extend `lease_expiry` across multi-page `fill` calls, which is pre-existing behavior outside this diff and degrades identically to safe dirty-queue repair.)
  - With `EMBED_BATCH_SIZE = 1`, one 32-text page has at most `32 * 4 = 128` interactive overtakes; under typical query latencies (~10–150 ms) this stays well below 120 s. No concrete reachable failure mode contradicts D21.

### 4. `embed-batches.ts:1-8` — Header fixed

- **Checked (`read in code`)**: Lines 1–8 now describe one pipeline call per chunk of `EMBED_BATCH_SIZE` texts, matching `EMBED_BATCH_SIZE = 1` (`:19`) and `embedInBatches` (`:38-59`).

## Checks Run

- Focused Jest (`measured`, exited 0):
  `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/embedder/inference-queue.spec.ts libs/backend/memory-curator/src/lib/embedder/embed-batches.spec.ts libs/backend/memory-curator/src/lib/embedder/embedder-worker.spec.ts` -> 3 suites, 29 tests passed.
- TypeScript diagnostics (`measured`, `ptah_get_diagnostics` on `inference-queue.ts`, `inference-queue.spec.ts`, `embed-batches.ts`): 0 errors, 0 warnings.

## Could Not Check

- Did not re-run `bench/layout.mjs` locally; verified the script's indexing, warm-up, session options, and symmetric parity math by inspection (`read in code`) and accepted D20's reported run numbers as `documented`.

## Recommendations

1. **Proceed with push / PR** — all four findings from `code-logic-review-final.md` are cleanly resolved with tests and diagnostics green (evidence: Jest 29/29 pass, `ptah_get_diagnostics` clean, D20/D21 recorded; expected effect: unblocks PR 1; risk: low).

## Open questions

None.
