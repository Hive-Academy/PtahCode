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
