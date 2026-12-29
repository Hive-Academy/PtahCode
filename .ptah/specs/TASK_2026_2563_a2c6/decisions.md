# Decisions - TASK_2026_2563_a2c6

| # | Decision | Evidence | Reversible |
| --- | --- | --- | --- |
| D1 | Type BUGFIX, depth Full, lanes `enabled`, approval `lane-review`. Pre-flight routing was below its confidence threshold (BUGFIX 0.39, Partial 0.08). | User request; `ptah_route_decide` 2026-12-20 | yes |
| D2 | All research lanes pinned by the user's request. Tracks 5 and 6 moved to codex and antigravity after ECONNREFUSED. | `context.md` Lane failures | yes |
| D3 | Thread budget `clamp(floor(logical / 4), 1, 4)`, not research-4's cap of 8. | research-1: 8 threads were not reliably faster than 6 and used more CPU per text | yes |
| D4 | One session and one budget for background and queries. A second session would add a second model copy in memory. | research-1 peak about 790 MiB per session | yes |
| D5 | Batch layout unchanged. | research-1: other layouts change vectors (cosine down to 0.95) | yes |
| D6 | Priority set inside the worker before the model load. | `bench/priority.mjs`: before = 4 threads at nice 10, after = 1 | yes |
| D7 | Checkpoint storage in a second pull request. | Different library and a data migration; separate rollback | yes |
| D8 | Voice worker limit moved to a follow-up. | `kokoro-js` 1.2.1 `from_pretrained` drops `session_options`; no measurements | yes |
| D9 | Raw key list removed from research-5. | 1,607 internal IDs, no analytic value | yes |
| D10 | Review round 1 accepted. Findings 1-6, 10, 11 change the plan; 7-9 move checkpoint storage to its own plan. | `implementation-plan-review.md`; finding 1 confirmed at `vector-coverage.ts:80`, `reembed-coordinator.ts:566-578,731` | yes |
| D11 | The limit is for the whole embedder process: one inference queue with interactive work first. | Finding 6: two ORT sessions have separate pools | yes |
| D12 | Alternate dirty and cursor pages instead of counting vector keys for progress. | Findings 4 and 5; it also ends cursor starvation | yes |
| D13 | User requirement: Ptah must know its running state. Third phase, own proposal and review. | User message 2026-12-20; `context.md` | yes |
| D14 | Bounded service in the inference queue: one background unit after four interactive units. | `implementation-plan-review-r2.md` finding 1; the value 4 is a judgment, not measured | yes |
| D15 | Resource model proposal returned for revision: drop the lane count cap, correct the free memory claim, no monitor without a consumer. | `runtime-resource-model-coordinator-notes.md`; freemem test | yes |

## After the code review (2026-12-20)

- D16: all three Minor findings of `code-logic-review.md` are fixed: the burst counts only interactive units that overtake waiting background work, a reclaimed job does not emit `preparing`, and the worker caps the thread count with the shared `MAX_EMBEDDER_THREADS`.
- D17: the planned checkpoint-storage redesign (PR 2) is replaced by the small fix in TASK_2026_2566_3b93. The cause was lanes without a parent session. Measure again before any storage redesign.
- D18: stale (cancelled or expired) background units do not count toward the interactive burst (`code-logic-review-fixes.md`, finding 1).
- D19, replaces the "batch size stays 32" rule of the plan: the worker embeds ONE text per pipeline call. Trigger: a measurement in a real Electron utility process under machine load 63 to 74 showed that a search waited 7 to 10 s behind one batch of 32. Evidence (`bench/layout.mjs`, 512 code texts):
  - Two batches of 32 with different neighbours already differ as much (min 0.9419, median 0.9787) as 32 differs from 1 (min 0.9375, median 0.9778). Keeping 32 therefore protected nothing.
  - Top-10 overlap with a single-text index: batch 32 0.794, batch 8 0.807, a half 8 / half 32 index 0.801. A mixed index is not worse, so `formatRevision` stays and no rebuild is forced.
  - Research-1 (quiet machine): batch 1 80.2 texts/s at 0.050 CPU s and 608 MiB, batch 32 73.8 at 0.054 and 787 MiB, call time 12 ms against 406 ms.
  - A page of the re-embed job stays 32 texts; only the model call changes.
- D20, evidence for D19 after the final review (finding 1): the first test mixed batch 8 with batch 32, not batch 1 with batch 32. The corrected `bench/layout.mjs` uses 512 rows of each table, warm-up, 4 threads, spinning off, and gives every row both roles. In an index that is half old (batch 32) and half new (batch 1), new rows take 50.9 % (code) and 48.9 % (memory) of the top-10 places; 50 % is no bias. The overlap with a single-text index rises from 0.815 to 0.887 (code) and from 0.904 to 0.938 (memory), which is partly by construction because that index is the reference. So `formatRevision` stays. Limits: 512 rows per table, self-queries, no human relevance labels. Time per text, batch 32 against 1: code 17.4 and 17.3 ms, memory 46.8 and 24.6 ms. Longest call: code 692 and 33 ms, memory 2,117 and 65 ms.
- D21 (final review, finding 3): `CodeSymbolStore.fill` keeps its 120 s lease without a heartbeat. At most 128 searches can overtake one page and a search call takes about 10 to 150 ms, so the wait stays far below 120 s. If it did expire, the page is discarded and repaired later, without data loss.
