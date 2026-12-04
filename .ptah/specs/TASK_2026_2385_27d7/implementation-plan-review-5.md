# Confirmation: implementation-plan.md (review-4 applied, PR 1a/1b)
Verdict: REVISE
Reviewer family: codex

## Review-4 items

| Item | Status | Plan section | Note |
| --- | --- | --- | --- |
| 1. Selector evidence and cleanup | APPLIED | D3 steps 1–2 and result table, C3 git fixture | Matching-URL numbered lookup supplies explicit non-main evidence before the main/OID gate. Missing base waits. A verified copy permits cleanup only after harvest succeeds or reports already harvested. Retryable failures retain the copy. |
| 2. Run-bound checkpoint | APPLIED | D2 ledger, D8 checkpoint, C3 composition fixture, C8 adapter | The snapshot pins the run for both calls, with repo/task validation, deterministic selection and a two-run replay fixture that reaches the harvester. |
| 3. Legacy marker promotion | APPLIED | D8 “Legacy marker hit”, C3 composition fixture | Validated marker seeds the pinned checkpoint without a grade write, carries the count once, and uses `marker-failed` on write failure. The fixture verifies replay after folder removal. |
| 4. Open-detail refresh | APPLIED | D10 “Refresh of an open detail” | Persisted learning changes trigger the existing overlay event. The bound view fixture checks state and reason against the status tool for the projected run. |
| 5. Label the integration path | APPLIED | Integration architecture steps 2, 5, 6 and state table, A3 | The PR 1 path and stored-URL binding are explicit, and the PR 2/3 branches are labelled. The integration steps still need the 1a/1b distinction below. |

## PR 1a self-containment

The intended slice is implementable with the existing disk reader, marker and timer plus 0083. D9 reserves `merge_commit`, `head_oid`, `harvest_checkpoint` and `next_attempt_at` for 1b, along with the selector, numbered lookup and checkpoint contracts. The scope and Delivery split also defer A8/§4.6 to 1b. The handoff as written leaves the wait's store operations and poll registration underspecified and gives conflicting instructions about which PR uses the later contracts.

The existing reconciler does **not** arm a poll for a merged task waiting on learning. Its merged branch deletes the watch before detaching close-out (`task-pr-reconciler.service.ts:74–92`). `arm()` exits on an empty watch map and polls only entries in that map (`:124–151`). A stored run resumed directly by the C2 startup/index scan also needs to register a watch. An unrelated PR timer does not recheck the waiting run.

## Blockers

1. **The 1a wait needs a store transition and a cleanup retry.** `task-close-out.service.ts:236–257` starts the step before invoking the harvester, `sqlite-task-end.store.ts:222–236` increments attempts on start, and the finish API excludes `pending`. The service also skips a worktree refusal with reason `learning-pending` on automatic resume. In C1/C3 and the 1a file list, specify a store write that records the wait before a charged start, using the 0083 schema. Apply the learning gate to automatic and manual cleanup, and allow an opted-in automatic retry of the refusal once learning releases the gate.
2. **The 1a poll needs to watch the stored waiting run.** In C2, register or rearm the existing timer by stored run ID when either merged close-out or the startup/index resume returns with learning still `pending`/`awaiting-main-update`. Have a tick resume that run directly and stop watching when it leaves the wait. Extend the 1a fixture to cover the only watched task, with no index change and no new PR lookup.
3. **The 1a batch has conflicting contract and migration instructions.** C2 still directs the reconciler to record merge refs, D2 and Integration steps 2 and 4–6 give the combined PR 1 path using 1b contracts, and D8 explicitly assigns `harvest_checkpoint` to 0083. Mark those operations 1b-only in place, give the 1a integration flow its local disk read and marker, and make the C1/C8 implementation instructions and D8 storage owner match the D9 schema split. This keeps 1a lanes from building calls or SQL against contracts and columns absent from their batch.

## Notes for batching PR 1a

- Update the typed close-out store fixture in the same batch as the 1a store interface additions.
- Carry the prescribed `taskKindForRole` barrel export with its 1a consumer.
- Source-only confirmation. No builds or tests were run.
