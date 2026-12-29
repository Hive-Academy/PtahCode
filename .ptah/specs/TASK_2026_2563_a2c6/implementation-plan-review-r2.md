Verdict: REVISE

1. **Serious — A2 can starve the very job B admits.** Documented at `implementation-plan.md:7-8,49-54` and `decisions.md:15`. Read in code at `search-worker-host-calls.ts:45-47,348-352,404-408,470-484`, `reembed-coordinator.ts:47,504,525-545,607-614`, `vector-index-registry.ts:291-308`. Two different query embeds can be outstanding. As each completes, the host can refill its slot while the other runs. Inferred failure — under continuous distinct searches, every dispatch finds interactive work. A queued warm-up can renew forever. A queued document page has no heartbeat, so even eventual service after lease expiry loses publication. Coordinator fake timers alone cannot detect this. Strict interactive priority and guaranteed background progress conflict. The smallest policy change is to reserve the next dispatch for one waiting background batch after a bounded interactive burst, retaining FIFO within each class. Amend the interactive wait guarantee accordingly. Test continuous replenishment with a queued warm-up and a document page through publication, plus expiry during a slow queue. This policy choice is the sole reason to revise.

## Round 1 disposition

| Finding | Status | Evidence and assessment |
| --- | --- | --- |
| 1 | Closed | `implementation-plan.md:71-73,90` retains both generators across scan yields and repairs, including the unconditional yield at `vector-coverage.ts:80`. |
| 2 | Closed | `implementation-plan.md:62-63,91-92` routes rejected waits through stop at `reembed-coordinator.ts:251-269`. The new wait bypass needs the separate check below. |
| 3 | Partly closed | `implementation-plan.md:62-69` protects wakeups and existing outcomes. The admission interface cannot distinguish disposal from busy on a cached paced turn (`background-work-governor.ts:135-138,252-258`). |
| 4 | Closed | `implementation-plan.md:75-78` drops key counting. Cursor pages measure traversal, including hits (`code-vector-backfill.ts:76-80`, `reembed-coordinator.ts:635-644,713`). |
| 5 | Closed | `implementation-plan.md:78,92` covers post-publication emission and reclaim, addressing `reembed-coordinator.ts:455-465,580-592`. |
| 6 | Closed | `decisions.md:15` and `implementation-plan.md:49-52,87-89` serialize active inference across both models. This bounds concurrent intra-op work. Both loaded pools can still exist (`embedder-worker.ts:226,243-248,266-278`). |
| 10 | Partly closed | `implementation-plan.md:64-66,76-83` separates scan and inference cost and addresses cursor starvation. The high-end estimate still treats partly covered pages too loosely. See note 6. |
| 11 | Closed | `implementation-plan.md:43-44,82-83,110` qualifies precision, timing and throughput versus duration. `research-1-embedder-benchmark.md:43-56,78-82` supports the narrower claims. |

## Implementation notes

The following scenarios are inferred from the cited code. The tests are proposed.

1. **Queue only runnable model calls.** `embedder-worker.ts:142-161,225-248,266-278,291-295,331-349`, `embed-batches.ts:44-50`. A queued warm-up that awaits another queued embed deadlocks. A cold reranker loading inside the sole slot blocks warm embeddings. Await shared loads outside the slot, then submit each extractor invocation and classifier call once. Keep both warm-up calls background, including the optional fire-and-forget rerank. Preserve ordered results. Test an interactive call between two batches, a stalled second model and a failed optional warm-up.

2. **Dispose independently of the queue.** `embedder-worker.ts:196-199,227-239,331-334`, `embedder-worker-client.ts:160-168,316-327`, `embedder-worker-client.spec.ts:613-631,672-680`, `embedder-worker.spec.ts:41-63`. Cancel pending loads immediately, reject queued work and prevent older continuations from submitting another batch. Let the active call settle before freeing its pipeline. Preserve retry after disposal in direct worker tests. Update required interactive flags there and at `embedder-worker-client.spec.ts:529`. Test disposal with one active call, one buffered call and one loading target.

3. **Timeout ownership matters.** `embedder-worker-client.ts:108-121,185-211` removes only the pending reply. Expired interactive work can still consume the queue. Skip unstarted units on direct client cancellation or expiry, without freeing a running slot early. `search-worker-host-calls.ts:346-380,402-438,441-451` deliberately shares work across waiters and sheds overlapping reranks. Preserve a surviving waiter's result. No caller requiring simultaneous native execution was found in these paths. Test short and long joined waiters and a late reply. The host's hung-call timer logs only (`search-worker-host-calls.ts:520-539`).

4. **Alternate only during a live cursor pass.** `reembed-coordinator.ts:634-675,708-720`, `memory-vector-backfill.ts:41-51,72-105`, `code-vector-backfill.ts:76-80,91-103`, `vector-index-registry.ts:216-225,308-321`. An empty acknowledgment list is legal with outstanding dirty keys for non-ready publication. Use the selected list for progress and reads. Keep the actual queue available to drain at cursor exhaustion before reconcile. A dirty-only job already finished traversal. Preserve its drain semantics, especially memory's early reconcile branch. Preserve rebuilding's full memory overwrites and embedding's hit filter. A dirty memory tombstone can have zero rows. Test both kinds with overlapping keys, edits behind the cursor and an empty cursor page with dirty work remaining. Ready can commit once repairs finish and the queue empties.

5. **Preserve the next turn across intentional release.** `reembed-coordinator.ts:272-277,462-465,587-594,731-752`, `code-symbol.store.ts:478-509`. A fresh ActiveIndex defaulting to dirty on every claim would repeat dirty inference indefinitely. Keep turn state by job across release, reset on replacement and retain the lease through coverage repairs even when they infer. Release the updated lease after a normal paced inference publication, including a dirty acknowledgment with unchanged cursor. Inline fill can claim during that pause, including multiple batches. During retained scans a failed claim leaves work for the dirty drain. Only fill uses coversDirtyQueue for its dirty-to-ready shortcut. Test both claim outcomes and a peer advancing the job during the pause.

6. **Use the revised timing figures as scenarios.** `implementation-plan.md:82-83`, `context.md:34`, `code-vector-backfill.ts:76-80`, `reembed-coordinator.ts:607-614`. At the stated static counts, 2,202 cursor pages plus 206 dirty pages can each have at least one miss. At five seconds per inference pause, 2,408 pauses alone take about 3.34 hours. The distribution of misses, per-batch costs and extra repairs are unmeasured. Avoid treating four hours as an upper bound.

7. **Observe disposal between waits.** `reembed-coordinator.ts:123,283-319,410-447`, `background-work-governor.ts:97-107,135-138,252-269,384-400`. A disposed governor remains non-clear. Once paced, skipping whenClear forever can admit work after disposal. Use the existing change signal alongside admission to stop on disposal and reset pacing on clear. Detach on shutdown. Keep the initial wait for already-disposed detection. Recheck eligibility before work even after schedule(0). An expired deadline during the same busy episode permits a paced unit without another five-second wait. A clear result followed by renewed busy needs fresh admission. Test disposal during each pause, clear and re-busy between ticks, and repeated 250 ms covered scans with no extra wait. Base the pause on actual nonempty inference, including warm-up, and preserve pressure backoff.

## Recommendations

1. Resolve the queue priority conflict first (`implementation-plan.md:49-54`). Bounded service allows background progress at the cost of occasional extra interactive latency.
2. Exercise the worker and coordinator together under contention (`implementation-plan.md:87-93`). Controlled promises expose starvation and lease expiry. Real search latency still needs the planned app measurement.

## Open questions

- Does strict priority take precedence over progress during sustained search saturation, or may one waiting background batch run after a bounded interactive burst (`implementation-plan.md:7-8,51-53`)?
