VERDICT: APPROVED

# Re-review r2 — implementation-plan.md (scoped to F1-F9 + orchestrator B8 change)

Scope: the nine findings of `review-implementation-plan.md` and the author's answers in
`review-plan-response.md`, against the revised plan at HEAD `61f80b5169`. Untouched sections not
re-reviewed. Every new `file:line` claim re-read in code.

| Finding | Resolved | Evidence |
|---|---|---|
| F1 (Serious, `earlierAuthorsOf` deletion) | yes | Component 3 now names all four callers — `route-decide.service.ts:67,595` (verified: import :67, call :595), `phase-plan.spec.ts:12,28`, `live-model-options.spec.ts:7,143` (both verified). B4's write set adds `live-model-options.spec.ts` and keeps the export; B5 (which rewires the service) deletes it, with `phase-plan.ts` added to B5's write set for that deletion only. Compile-safe at every batch boundary; B4→B5 order guarantees disjointness. |
| F2 (Serious, trace mode reached brief-field rung) | yes | Component 6 rewritten as two mode-dependent ladders: trace = today's ladder → (a) → (c), never (b); brief = (b) → (c); deadline guard mode-aware ("No path in trace mode reaches rung (b)"). Matches approved R1.4 verbatim. Test plan 6 adds the trace over-budget and expired-deadline cases; AD14 records it. |
| F3 (Serious, R15/R16 spec fallout batched after the code) | yes | AD13: code stays in B2; B2's write set now owns the expectation edits in `route-off-golden.spec.ts`, `route-choice.spec.ts`, `route-decide.rank-for-spawn.spec.ts`, `route-decide.gate.spec.ts`, `phase-plan.spec.ts`, with a run-then-edit-only-what-moves rule and a batch-report listing. New citations verified: `gate.spec.ts:456,493-494` (grok `total: 55, limit: 0`, no-usage-source; opencode 50 at :496 — the plan's re-check note is apt), `rank-for-spawn.spec.ts:232-249` (copilot `limit: 0` at :246, pick unchanged), `phase-plan.spec.ts:1086-1093` (`learned: 5` = folded exploration, exactly the R15 fixture). `compile-reasons.spec.ts` correctly stays in B3: hand-built parts with `priorSource: 'seed'` (:1114,:1127), no scoring import (:1-14), and `compile-reasons.ts:396` renders `priorSource` generically so `'local'` needs no code change. The author's sweep found more fallout than F3 named — the right call. |
| F4 (Moderate, B6 no-change files) | yes | B6 write set drops `spawn-route-resolver.ts`, `protocol-dispatcher.ts`, `agent-tool.dispatcher.ts`, `agent-process.types.ts` ("belong to B8 only"); keeps the resolver spec for R2.3 tests. |
| F5 (Moderate, fallback `on` table) | yes | Component 5 now has the full 2×2 table keyed on the primary's kind; the previously missing cell (non-lane primary → lane fallback = `[spawn-failed, run-failed]`) matches the example's design card, and lane-primary → non-lane fallback now carries `spawn-refused`, matching the example's plan/implement Agent fallbacks. The three remaining divergences are recorded in AD12 with accurate evidence (I re-checked every example `on` set: AD12's claims (1)-(3) are exact) and a sound rationale (`review-rejected` would otherwise be a dead enum value). |
| F6 (Minor, citation drift) | yes | All six corrected: `decide()` `:243-245`, reuse `:221-226`, pre-flight paths `:213-241` (verified: reuse branch 214-240, call :241), `nowMs` `:860-862`, `toLaneCandidate` `:115-143`, structured branch `:372-382`, `orderScored` `:672-694`/`:681-687`. |
| F7 (Minor, A3) | yes | A3 and component 3 R15.1-2 now expect no change (`phase-plan.ts:686` copies spread parts; `spread.ts:148-153,169` writes preference/override), keep a parts-sum invariant spec, and edit only if it fails. |
| F8 (Minor, unnamed parity tests) | yes | Test plan 9 names `do-args.spec.ts` (R2.5), `confidence-band.spec.ts` (R4.3), `fallbacks.spec.ts` (R5.1) — all under B5's `LR/brief/*.ts (C, incl. specs)`; B5 acceptance adds R20.4 with a row-to-spec mapping gate. |
| F9 (Minor, asymmetric check stagger) | yes | B3 note is now symmetric: no project check for B2 or B3 while either lane edits; one combined inner loop after both are idle; focused `--runTestsByPath` stays lane-local. Handoff "Parallel-safe work" line matches. |
| Orchestrator change (B8 consumes `deriveLaneLimitVerdict`) | sound | `LR` may import `@ptah-extension/shared` (`index.ts:1-9` verified), so calling the sibling's pure function from new `LR/pipeline/recent-limit.ts` (in B8's write set) with host-gathered inputs via the optional `recentLimitInputs` port removes the verdict-logic fork the first draft risked. Mapping (only `at-limit` + basis `recent-failure` → near-limit; engine wins when known, so only `unknown` lanes change) is consistent with R21.1's "even when its usage source is absent". The unmerged signature is honestly held in A9 with a concrete pre-B8 check, the risk row covers divergence, and B8 never writes `SH/utils/lane-limit-evidence.ts` or `SH/utils/index.ts`. |

## Batch disjointness after the moves

Shared files are all sequential under the declared order B1 → {B2, B3} → B4 → B5 → {B6, B7} → B8:
`phase-plan.spec.ts` and `rank-for-spawn.spec.ts` (B2 then B4), `route-decide.gate.spec.ts` (B2 then
B5), `phase-plan.ts` (B4 then B5, deletion only), B8's reuse of B3/B5/B6 files. No two
parallel-eligible batches (B2∥B3, B6∥B7) share a file.

## New Blocking/Serious issues

None. The changed sections introduce no contract contradiction, no compile break at any batch
boundary, and no off-limits write.

Score: 9/10 — every finding resolved with verified evidence, the F3 sweep exceeded the review's
own list, and the B8 redesign removes the largest fork risk; what separates it from 10 is only
the irreducible A9 dependency on an unmerged sibling signature, which is gated and recorded.

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| APPROVED | approve / second revision | All nine findings resolved yes with code-verified evidence; no new Blocking/Serious | yes |
