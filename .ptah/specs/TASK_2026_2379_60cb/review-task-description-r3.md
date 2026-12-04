Verdict: APPROVED

Scope of this review: Gate 1 cross-side re-check (round 3), limited to round-1 findings 1, 3, 6
and round-2 findings 1-16 of `review-task-description-r2.md`, against the revised
`task-description.md` (655 lines) and the binding answers in `decisions.md` rows 14-22. Code was
checked read-only (ripgrep/read); no test, build or gate was run and no other file was written.
Line numbers below are the revised `task-description.md`.

## Round-1 findings (carried into r2)

1. **RESOLVED** (carried as r2 finding 2). The uncovered overlap is now defined by an explicit
   ordering rule: a host pre-flight already in flight when the trigger fires keeps its dispatch,
   and the Gate 0.1 run for that revision ranks every phase with 0 further dispatches (416-420,
   `decisions.md` #20). The closing sentence states the window invariant ("the window from
   trigger to delivery or discard holds at most one host-initiated dispatch for the session,
   whichever path started first", 419-420), which is the budget-over-the-whole-window definition
   the finding asked for. C.17 now names the pre-flight's start position in both fixtures:
   "starts after the trigger and before delivery" and "started before the trigger and is still
   in flight when it fires (that pre-flight keeps its one dispatch; the gate makes 0 dispatches
   and ranks every phase)" (508-511). The late pre-flight rule is unchanged (486-488).
2. **RESOLVED** (was resolved in r2; re-verified unchanged). Approved-plan identity, reservation,
   pending-revision and delivery rules stand at 391-422, 432-445, 468-474, 484-488.
3. **RESOLVED** (carried as r2 finding 3). T2 is now attributed only on the MCP
   `ptah_task_update` path; the text states the `tasks:updateStatus` RPC carries no session id
   (`tasks-rpc.schema.ts:143-147`) and never triggers (372-376, `decisions.md` #20). C.2 tests
   both directions: the attributed MCP transition runs Gate 0.1 once, and "any
   `tasks:updateStatus` RPC call" does not (454-457). The untestable RPC branch is gone.
6. **RESOLVED** (carried as r2 findings 1 and 16; see there). Scope, Context, Classification,
   the follow-up list, the decision records and the estimate now all include H.

## Round-2 findings

1. **RESOLVED — document coherence.** H is now claimed everywhere it was denied: Scope in-scope
   lists G and H with the dogfood mapping (97-102); Context names G (finding 17) and H
   (findings 6, 7, 12 in part, 19) with the mapping "H1/H2 = 19, H3 = 6 and 12 in part, H4 = 7,
   H5 = the combined invariants" (70-72); Classification counts "five behaviours (A, F, C, G, H)"
   at estimate XL (78-83). The blanket "1-13 and 16" sentence is replaced by an exact list:
   follow-ups 1, 2, 5, 8, 9, 10, 11, 13, 16, 18, 21, 23, the stop-text part of 22, the
   reviewed-run clause of H4 and the H5 executor count (110-115), with 6, 7, 12 (in part), 14,
   15, 17 and 19 declared in scope through A, G and H (115-116). Findings 21/23 are follow-ups
   in both files (111-113; `decisions.md` #22), and finding 22's error-derived `at-limit` check
   is bound to architecture with a test if it fails (113-114; Risks, 630). No sentence claims H
   is out of scope. The requested mapping lives in the Context (71-72) rather than as a
   decisions row, but `decisions.md` #10 and #15-#19 bind each H item; the substance is recorded.
2. **RESOLVED — budget overlap.** See round-1 finding 1 above: ordering rule (416-420) plus both
   C.17 start positions (508-511). Verified the cited "both Gate 0.1 passes" at
   `route-decide.service.ts:479,500` are `pass1Run`/`pass2Run`.
3. **RESOLVED — C.2 RPC branch.** Removed per `decisions.md` #20; see round-1 finding 3 above.
4. **RESOLVED — H2.** The real defect is now named: the cap already runs after scoring, and a
   fixed tie order always prunes the same lanes (`decisions.md` #15, which records the r2
   correction). H2 states the tie rule in the finding's own form: a pruned candidate has "a
   strictly lower score than every kept candidate, or an equal score and lose a tie-break that
   is not a fixed lane order" (573-575). The test is deterministic: all lanes tied, cap 4,
   "successive routes from a defined starting state put every eligible lane in the kept set at
   least once" (575-577), with the tie-break state made an explicit input (Risks, 631). H5 keeps
   only the strict invariant ("no `option-cap` prune of a candidate with a strictly higher score
   than a kept one", 599), so the H2/H5 contradiction is gone.
5. **RESOLVED — H4 fallback storage.** H4 now uses the existing `exclusionReason:
   'reviewer-family'` with `needsDisclosedFallback: true` and adds no new fallback cause
   (593-595, `decisions.md` #18; Risks, 633). These fields exist as r2 verified
   (`route-decide-result.schema.ts:233-286`), so the row is storable and no schema or
   reason-compiler change is needed.
6. **RESOLVED — H1 vs golden fixture.** H1 is narrowed to `unknown` with `LimitEvidence.status:
   'no-usage-source'` scoring 0 like `confirmed-room`; every other `unknown` reading keeps -5;
   `at-limit` is dropped from the rule (excluded before scoring, `score.ts:428`) (562-566,
   `decisions.md` #16). The required test is verbatim: `no-usage-source` vs `confirmed-room`,
   equal priors and learned parts, both limit part 0, tied (566-568). The golden-fixture
   collision is reconciled by a recorded superseding decision: the fixture changes on purpose
   for its `no-usage-source` lanes (`parts.limit` -5 to 0, `total` 50 to 55, the `limit -5`
   text), `decisions.md` #16 supersedes the pinned values, and "no other field of that fixture
   shall change because of H1" (568-572). The undefined "stale" term no longer appears.
7. **RESOLVED — H3.** A.8 is amended to admit "the routed model and effort choice of criterion
   5.3 (H3)" (217-218). H3 names the exact stored value: new `model_source` value `route` added
   to `OUTCOME_MODEL_SOURCES`, with the choice in the existing `routed_model`/`routed_effort`
   columns; tests assert `model_source: 'route'` with `routed_model` set and
   `model_source: 'setting'` otherwise (586-589). Effort precedence is defined (request, then
   routed, then setting/default) including the no-efforts-in-evidence fallback (584-586), and
   the existing "no profile" reason text is stated to satisfy the reason requirement
   (581-582, `decisions.md` #17).
8. **RESOLVED — H4 "reviewed run".** The clause is removed from H4 and listed as a follow-up
   (114; `decisions.md` #18). The kept half is generalized as asked: author families come from
   "any chosen earlier phase of the same route (any kind, not only `implement`)" (590-592),
   subagents and child sessions stay excluded (592), and the `plan` -> `plan-review`
   claude-family fixture is named (595-597).
9. **RESOLVED — G3.** The criterion now states the fan-out and the allocation rule: "one bounded
   limit read per row through the existing limit-evidence port, all rows in parallel, each with
   the same deadline: the remaining gather budget minus a settlement margin" (539-542,
   `decisions.md` #21), and asserts `lookup: 'timeout'` for the slow row and `lookup: 'ok'` with
   a non-neutral limit state for each fast row (543-545). Verified the existing port signature
   `limitEvidence?(rows)` (`route-candidate-source.port.ts:14-16`) takes a row array, so a
   per-row fan-out is implementable without changing the port, and both asserted `lookup` values
   exist in `LimitEvidenceSchema` (`route-decide-result.schema.ts:88-103`).
10. **RESOLVED — G2.** The new tokens are named: `matrix-timeout` when the matrix load misses the
    budget, `outcomes-timeout` when the outcome reader does; a timeout is explicitly not a file
    or reader failure, so `matrix-invalid:` is reserved for missing/unreadable/invalid files and
    `outcomes-unavailable` for a throw or rejection (532-536, `decisions.md` #21). Tests assert
    the exact new tokens and the absence of the old ones in the timeout fixtures (536-538).
11. **RESOLVED — C.1 condition.** C.1 is now conditioned on "the required task type and depth
    have a source", cites the `labels-missing` log and cross-references criterion 3.16
    (449-453), matching the Phases rule (429-432) and C.16 (500-504).
12. **RESOLVED — A.15 stored marker.** The marker is named exactly: `routing_source: 'pin'`
    kept, plus two new nullable outcome columns `route_id` and `phase_id` added by a new
    outcome-store migration and on the shared outcome record type; a non-null `route_id` on a
    `pin` row is the pin-override marker (237-240). The test asserts both columns for the
    override and both null for a pinned spawn without a route (240-242). No enum migration of
    `routing_source` is needed.
13. **RESOLVED — H5 count.** The "at least 3 distinct executors" count is dropped and listed as
    a follow-up with the rotation finding 5 (114-115; `decisions.md` #19). H5 keeps the three
    derivable invariants: no strictly-higher-score `option-cap` prune, no same-family reviewer,
    no score gap caused only by a missing usage source (598-601).
14. **RESOLVED — G1 observable.** The diagnostic surface is named: the matrix load's `reasons`
    array shall still contain the catalog-match entry produced by `matchSeedToCatalog`
    (`matrix/capability-matrix.store.ts:36`), and the test asserts that `reasons` entry
    (527-531).
15. **RESOLVED — F.6 zero shape.** The zero-valued shape is stated: `bypass` present with zero
    totals and empty `sessions`, and "the policy and `pinReason`-presence split buckets in
    `totals` shall be present with value 0, not absent" (326-328); the routed-only fixture keeps
    the session in `sessions` with zero bypass counts (328-329).
16. **RESOLVED — records and estimate.** Estimate is XL (78; `decisions.md` #22). H5 is recorded
    (`decisions.md` #19). The Risks table gains four H rows: no-usage-source lanes favoured
    (630), tie-break determinism (631), routed-model cost/availability (632) and empty reviewer
    rosters (633). H is bound to the "no scope additions" rule in the in-scope bullet (102) and
    the out-of-scope paragraph (118-119).

## New (introduced by revision)

None. The revised text was checked for internal contradictions and untestable criteria; the
cross-references it adds (A.8 -> 5.3, C.1 -> 3.16, F.2 -> 1.6/1.10, Risks -> 5.2) all resolve,
and the new code citations introduced by the revision (`route-decide.service.ts:479,500`;
`route-candidate-source.port.ts:14-16` behaviour) were verified accurate.

Observation, not a finding: `routing-dogfood.md` (mtime 20:27) was modified after this revision
(20:24) — rows 26-29 postdate it. Row 29 says "Fix here with C — confirm in architecture" and
rows 26-28 say "Follow-up"; none is yet reflected in the scope lists. Rows 24-25, which do
predate or accompany the revision, are corrections whose substance is implemented by the H1/H2
and H4 rewrites (`decisions.md` #15, #18) under their parent findings 19 and 7. Reconciling
rows 26-29 is a scope decision for the next checkpoint, not a defect of this revision.
