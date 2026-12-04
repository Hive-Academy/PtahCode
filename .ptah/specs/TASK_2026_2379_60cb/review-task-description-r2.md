Verdict: REVISE

Scope of this review: Gate 1 round 2, scoped to the revised `task-description.md`
(598 lines) against the eight round-1 findings, and a full read of the new sections
G and H. Code was checked read-only with ripgrep; no test, build or gate was run and
no other file was written.

## Round-1 findings

1. **OPEN — Blocking.** C.6–C.7 cap the model spend, but the rule only counts a
   host pre-flight that "starts after the revision's trigger and before its reminder
   is delivered" (lines 396-399), while C.10's late-pre-flight rule only covers a
   pre-flight that started *before* delivery (lines 461-465). A pre-flight that
   starts before the trigger and dispatches after it is covered by neither rule, so
   C.17's fixture "a host pre-flight for the same session running while the revision
   is routed" (lines 482-486) can pass with two provider dispatches. The round-1 ask
   to "share the budget across those paths" is therefore not fully met. Carried as
   finding 2.

2. **RESOLVED.** The approval identity, the pending-only plan writes, the
   reservation before async work, the kept reservation on failure, the latest-pending
   rule, the already-delivered pre-flight case, and delivery as the first eligible
   turn are all stated (lines 366-401, 413-424, C.6-C.7 at 445-451, C.10 at
   461-465, C.14 at 472-473). The four required tests exist (C.6, C.7, C.14, C.17).

3. **OPEN — Moderate.** T2 is only attributable on the RPC path when the request
   carries a session id (lines 354-359, C.2 at 431-434), but
   `TasksUpdateStatusParamsSchema` has exactly `workspaceRoot`, `taskId`, `status`
   (`libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.schema.ts:143-147`) and
   the document does not put adding that field in scope. "RPC with a session id runs
   Gate 0.1" is not testable today. Carried as finding 3.

4. **RESOLVED.** The degraded-case table (lines 170-176) plus A.10 (208-213), A.17
   (233-234), A.18 (235-238), A.19 (239-242) and A.20 (243-246) cover the missing
   ranker, `unavailable`, throw and timeout, the invalid stored value, both lane
   selectors, and the compatibility hosts. A.4 (188-192) requires exact
   `alternative.model`/`effort` assertions. The first-party caller set is deferred to
   the architect in A.20, which is acceptable for a Gate 1 handoff.

5. **RESOLVED.** The counted event is a successful start (255-256),
   route-plus-pin counts as routed (260-262), refusals are policy-only (263-265),
   dedupe identities are named (274-277), the split by policy and `pinReason`
   presence is required at both levels (287-292), F.6 is conditional on all four
   counters (311-313), and the five fixtures exist (313, 323-329, 314-316).

6. **OPEN — Blocking.** The scope was not updated for the new H section. The
   in-scope list names only A, F, C and G (lines 84-94); the Context names A, F, C,
   G and findings 14/15/17 but not H (67-70); the Classification still says "three
   independent behaviours" (74-79). Worse, the out-of-scope paragraph says "Every
   dogfood finding ... other than 14, 15 and 17 — findings 1-13 and 16 are separate
   follow-up tasks" (102-108), while H implements findings 6, 7, 12 (partly), 19, 21
   and 23 per `routing-dogfood.md` rows 6, 7, 12, 19, 21 and 23. Carried as
   findings 1 and 16.

7. **RESOLVED.** All eight corrected citations were re-checked and are accurate:
   `spawn-route-resolver.ts` branches 27-28, 51, 57-79, 81-82;
   `lane-outcome-recorder.service.ts:113`; `0054_lane_outcome_records.ts:41,59`;
   `post-tool-use-hook-handler.ts:355-365`; `post-tool-use-callback-registry.ts:8-27`;
   `exit-plan-mode.service.ts:59-90,70`; `tasks-rpc.handlers.ts:836`;
   `protocol-dispatcher.ts:3279,1449`; `task-writer.service.ts:956-961,1023`;
   `routing-reminder.format.ts:10,46-64`.

8. **RESOLVED.** The four answers are in "Resolved questions" (578-592) and are
   bound by C.2 (431-434) and F.15 (332-333).

## New findings

1. **Blocking — the document is not yet one coherent PR.** `task-description.md`
   requires H (514-548) but denies it in three places: Scope in-scope (84-94),
   Context (67-70) and Classification (74-79); and the out-of-scope clause
   (102-108) makes findings 6, 7, 19, 21 and 23 follow-ups. `routing-dogfood.md`
   marks 6 "Follow-up", 7 "Fix here or follow-up (decide in architecture)", 19
   "Fix here (H1, H2)", 21 and 23 "Fix here with H ... needs architect confirmation",
   and 22 "add a test under H if it does not". H contains no permission-profile
   eligibility criterion for 21/23 and no error-derived `at-limit` test for 22, so
   both directions of the dogfood table are unrecorded.
   Exact change: add H to Scope in-scope and to the Context/Classification sentence
   and estimate; replace the blanket "1-13 and 16" sentence with the exact follow-up
   list (1, 2, 5, 8, 9, 10, 11, 16, 18, 20-process, 22-stop-text), record the H
   mapping (H1/H2 = 19, H3 = 6, H4 = 7, H5 = 19/6/7) in `decisions.md`, and either
   add a criterion for 21/23 (permission-profile eligibility) or mark them
   follow-ups in both files. Do not claim H is out of scope anywhere.

2. **Serious — C's model budget has an uncovered overlap.** Rule text at 396-399 and
   C.10 at 461-465 leave the "pre-flight started before the trigger, dispatched
   after it" case undefined, and C.17's fixture does not state the pre-flight's start
   relative to the trigger.
   Exact change: define the budget over every host pre-flight dispatch that overlaps
   the revision's window from trigger to delivery/discard, or state the ordering
   rule (a pre-flight already in flight when the trigger fires keeps its dispatch and
   the gate then resolves by ranking), and name that start position in C.17.

3. **Moderate — C.2's RPC branch is untestable.** `tasks:updateStatus` cannot carry a
   session id (`tasks-rpc.schema.ts:143-147`; handler at `tasks-rpc.handlers.ts:836`),
   and the document does not require adding one.
   Exact change: either add "extend `TasksUpdateStatusParamsSchema` with an optional
   caller `sessionId`" to the trigger contract and test both cases, or delete the RPC
   branch and attribute T2 only to the MCP call.

4. **Blocking — H2 is unsatisfiable with tied scores and its premise is already
   true.** `laneQuestion` builds `options` from `plan.ranked` in score order
   (`pipeline/phase-plan.ts:377-397`) and `sliceOptions` keeps the first `width`
   entries (`pipeline/model-refine.ts:487-501`), with the cap at 4
   (`routing-constants.ts:126`); the existing spec already pins "fifth is pruned by
   option-cap" (`model-refine.spec.ts:350,367`). So "apply the cap after scoring and
   keep the highest-scoring candidates" describes today's code, not a defect. And
   "scores at least as high as a kept candidate" is violated by construction in H2's
   own test: 8 eligible lanes with a cap of 4 must prune 4, and after H1 makes them
   tie, each pruned lane scores the same as a kept one. It also contradicts H5's
   strict "outranks a kept one" (548).
   Exact change: name the real defect the cap causes (e.g. the per-phase width of 4
   and its interaction with the closeness band/rotation) and state a tie rule
   ("strictly lower score, or an equal score that loses the named tie-break");
   otherwise drop H2 as a no-op and keep H5's strict form.

5. **Blocking — H4's `fallbackCause: 'no-cross-side-reviewer'` cannot be stored.**
   `FALLBACK_CAUSES` has 12 values and not this one
   (`contracts/route-decide-result.schema.ts:22-35`); a row with no cross-side
   candidate is an `UnavailableEntrySchema`, whose `fallbackCause` is required to be
   `null` (`:254`). Adding the value also touches `compile-reasons` and its
   `it.each(FALLBACK_CAUSES)` tests (`reasons/compile-reasons.spec.ts:478,850`).
   Exact change: use the existing `exclusionReason: 'reviewer-family'` plus
   `needsDisclosedFallback: true` (`route-decide-result.schema.ts:233-286`) and name
   that as the weaker-evidence label, or add the cause to `FALLBACK_CAUSES`, the
   unavailable schema and the reason compiler, and say so explicitly.

6. **Serious — H1 collides with the pinned off-mode golden fixture and its
   undefined terms.** The fixture is compared with strict `toEqual`
   (`route-off-golden.spec.ts:552`) and every `unknown` lane carries
   `parts.limit: -5`, `total: 50` and `limit -5` in the explanation (e.g.
   `__fixtures__/route-off-golden.json` implement-gate codex/grok rows at lines
   14-17, 24, 90). H1 makes those `0` and totals `55`, so the pinned result cannot
   hold unchanged. I am not asking for a fixture edit; the document must state how
   the off-mode golden contract is preserved or that a recorded decision supersedes
   it. Separately, "a known stale reading" has no adjust value and no carrier:
   `score.ts:427-442` sees only `candidate.limitState`, `LIMIT_ADJUST` has no stale
   or at-limit key (`routing-constants.ts:39-43`), and `stale`/`no-usage-source` are
   `LaneStateReason`/`LimitEvidence.status` values (`lane-state.ts:186-189,
   241-254`). "at-limit" is never scored at all: `score.ts:428` throws.
   Exact change: name the evidence field and the adjust value for a known stale
   reading, drop `at-limit` from the negative-limit rule, and rewrite the test as
   "`unknown` with `LimitEvidence.status: 'no-usage-source'` versus
   `confirmed-room`", both tied at 0. Record the golden-fixture consequence in
   `decisions.md`.

7. **Serious — H3 contradicts A.8 and leaves two values unnamed.** A.8 says a routed
   spawn "shall behave as today except for the route-plus-pin fixes in criteria
   15-16" (203-206), while H3 changes the model of any pinned spawn without a model
   to the routed model (538-540). `OUTCOME_MODEL_SOURCES` is
   `request | setting | ptah-default | cli-default`
   (`libs/shared/src/lib/types/lane-outcome.types.ts:89`), so "`model_source` shall
   show which" has no value for a routed model; the columns that do exist are
   `routed_model`/`routed_effort` (`0078_lane_outcome_choice_keys.ts:18-19`). The
   data is otherwise grounded: `RouteSpawnFacts` carries `model` and `effort`
   (`agent-process.types.ts:515-525`) and the resolver currently drops them
   (`spawn-route-resolver.ts:30-42`). Effort evidence is optional
   (`lane-model-listing.port.ts:7-8`) and today's fixtures carry none
   (`route-off-golden.spec.ts:173-176`).
   Exact change: amend A.8 to admit H3; name the exact `model_source` value (or
   assert `routed_model`/`routed_effort`); define effort precedence and the fallback
   marker when the evidence carries no `efforts`; and state whether the existing
   "no profile" reason satisfies H3's "reason shall say which" (the golden `reason`
   text is also asserted exactly, `route-off-golden.spec.ts:552`).

8. **Serious — H4's "reviewed run" has no source or identity.** The route input
   carries phase ids, kinds and `reviews` only
   (`contracts/route-decide-args.schema.ts:20-31`); `implementersOf` derives families
   only from chosen `implement` phases (`pipeline/phase-plan.ts:505-517`), and
   `forbiddenReviewerFamilies` consumes only that list
   (`ranking/hard-constraints.ts:127-144`). Nothing can name the author of a run
   outside the route, so "or the reviewed run" (541-543) is untestable. The
   "route's earlier phase" half *is* grounded and is a real defect: a `plan` ->
   `plan-review` pair is not excluded today because the plan phase is not
   `kind: 'implement'`.
   Exact change: keep "the route's earlier phase", generalize it to every chosen
   earlier phase, and add that fixture; move the "reviewed run" clause to a
   follow-up, or define the input/store key and its identity. Keep "subagents and
   child sessions" (testable: they carry `SUBAGENT_FAMILY`,
   `ranking/candidate.types.ts:42,49`).

9. **Serious — G3 requires an API change and an allocation rule the document does not
   state.** `readLimits` makes one batch call, `source.limitEvidence(rows)`, raced
   against one deadline (`pipeline/gather.ts:347-392`); there is no per-row read, so
   "each row shall have a deadline derived from the remaining gather budget" (507-509)
   is not implementable or assertable without changing the port. The per-row
   observable does exist (`LimitEvidenceSchema.lookup: 'ok' | 'no-owner' | 'timeout' |
   'failed'`, `route-decide-result.schema.ts:88-103`).
   Exact change: state that the limit-evidence port becomes per-row (or that the
   gather fans out one bounded read per row), define how the remaining budget is
   allocated across rows, and assert `lookup: 'timeout'` for the slow row and
   `lookup: 'ok'` plus a non-neutral state for the fast rows.

10. **Moderate — G2's timeout reason is unnamed and "actually failed" is
    ambiguous.** The code path fabricates both reasons today
    (`gather.ts:694-721`, constants at
    `matrix/capability-matrix.store.ts:57,60`), which is the defect. G2 (504-506)
    asks for "a reason text of its own" without naming it, and a reader timeout is
    reported as `failed: true` today (`gather.ts:374-382`), which G2 does not
    classify.
    Exact change: name the new constants/prefixes (matrix timeout and, separately,
    outcome-reader timeout/failure), define whether a reader timeout counts as
    "actually failed", and require the test to assert the exact new token and the
    absence of `matrix-invalid:`/`outcomes-unavailable`.

11. **Moderate — C.1 is unconditional while another rule suppresses the gate.** C.1
    says the system "shall call `route_decide` ... once" for an approved plan
    (428-430), but the Phases rule says no gate runs when a required task type or
    depth has no source (408-411), and C.16 repeats that (477-481).
    Exact change: condition C.1 on "when the required task type and depth have a
    source", and cite the `labels-missing` case.

12. **Moderate — A.15's "routing source shall mark it as a pin override" has no
    value, and the outcome row has no route fields.** `OUTCOME_ROUTING_SOURCES` is
    `model | ranking | pin | not-routed`
    (`lane-outcome.types.ts:61-67`), `routing_source` is a NOT NULL column with a
    default (`0054_lane_outcome_records.ts:59`), and no migration or outcome type
    carries `routeId`/`phaseId`. The resolver overwrites `route` with the new spawn
    facts (`spawn-route-resolver.ts:37,79`), which is the defect.
    Exact change: name the exact stored field and value that marks the override
    (a new `routing_source` value with a migration, or `pin` plus named
    route columns), and state that the route columns/fields are added.

13. **Moderate — H5's "at least 3 distinct executors" is not implied by H1-H4.**
    Spreading work is rotation's job, and rotation bias is dogfood finding 5, marked
    follow-up (`routing-dogfood.md` row 5, out of scope at lines 102-108). H5
    (546-548) does not fix the rotation state, the tie-break, or the fixture inputs,
    so the expected executor count is not derivable from the requirements.
    Exact change: name the rotation fixture state and tie-break that make 3
    executors deterministic, or drop the count and keep only the H2/H4 invariants.

14. **Minor — G1's "catalog-match diagnostics" has no named observable.** The
    matrix load returns a `reasons` array and the seed match comes from
    `matchSeedToCatalog` (`matrix/capability-matrix.store.ts:36`), so a test can
    assert a reason entry, but the criterion (501-503) does not say where the
    diagnostic surfaces.
    Exact change: name the field and the expected diagnostic, or drop the clause.

15. **Minor — F.6 does not say whether the policy and `pinReason` splits are
    present with zeros.** F.5 requires both levels to carry the splits (308-310);
    F.6 requires "zero totals" and an empty `sessions` (311-313). A test cannot
    choose between zero-valued buckets and absent ones.
    Exact change: state the zero-valued shape.

16. **Minor — H is missing from the decision and risk records.** `decisions.md`
    row 10 lists H1-H4 only, not H5; the Risks table (569-576) covers only A/C risks
    and no H risk (e.g. removing the unknown penalty favouring lanes with no usage
    source); the estimate (76-79) still says L.
    Exact change: record H5 and the H risk, re-estimate, and bind H to the same
    "no scope additions" rule.

## Criterion check: G and H

| Criterion | Testable as written | Grounded in code | Consistent with A/F/C |
| --- | --- | --- | --- |
| G1 (501-503) | Partly (diagnostic surface unnamed) | Yes (`gather.ts:663-680` awaits `listing`) | Yes |
| G2 (504-506) | Partly (reason text unnamed) | Yes (`gather.ts:694-721`) | Yes |
| G3 (507-509) | Outcome yes; deadline rule no | Partly (batch port, one deadline) | Yes |
| G4 (510-512) | Yes (negative assertion) | Yes | Yes |
| H1 (526-530) | Partly (`stale`, `at-limit`, `no-usage-source` vocabulary) | Partly (`score.ts:427-442`) | G yes; golden fixture no |
| H2 (531-534) | No (tie contradiction) | No (already score-ordered) | H5 no |
| H3 (535-540) | Partly (`model_source`, effort) | Partly (`RouteSpawnFacts`) | A.8 no |
| H4 (541-545) | Partly ("reviewed run" no) | Partly (implement-only) | Result schema no |
| H5 (546-548) | Partly (rotation) | Partly | H2 no |

Consistency notes that are not separate findings: G4's "not all neutral" and H1's
neutral limit part are different score parts and do not conflict; G is a prerequisite
for H and that ordering is stated (516-517); H3's model selection does not change the
`Routing:` reminder rows, which show executors only (417-420).

## Golden fixture check

`libs/backend/lane-routing/src/lib/pipeline/__fixtures__/` holds one file,
`route-off-golden.json`, compared with `toEqual` at `route-off-golden.spec.ts:552`.
One criterion conflicts with its pinned expectations: **H1** changes every
`unknown` lane's `parts.limit` from `-5` to `0`, its `total` from `50` to `55`, and
the `limit -5` text in `explanation`/`reason` (fixture lines 14-17, 24, 90, and the
same shape in the other two gate cases). H3's `lane-default`-only rule does not
conflict by itself, because the pinned rows have no evidence row (reason "no
profile", neutral matrix at `route-off-golden.spec.ts:102-118`); its "reason shall
say which" wording may, as noted in finding 7. G1-G4 and H2/H4/H5 are not exercised
by this fixture. This review does not ask for a fixture change; the document must
state how the pinned off-mode result is reconciled with H1, or record the
superseding decision.

## Follow-up candidates (cannot be tested as written)

- H4's "or the reviewed run" clause (541-543): no input or store identity names the
  author of a reviewed run. Keep the earlier-phase half in this PR; move the rest
  to a follow-up, or define the source.
- H5's distinct-executor count (546-548): depends on rotation, which is dogfood
  finding 5 and explicitly out of scope. Move the count to a follow-up unless the
  document defines the rotation state.
- C.2's RPC-with-session branch (431-434): the request contract has no session id.
  Add the field in scope or move the branch to a follow-up.

Everything else in G and H stays in this PR once findings 1-12 are applied; the
remaining criteria are testable and grounded.
