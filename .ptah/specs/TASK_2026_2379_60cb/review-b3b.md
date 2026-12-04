# Review B3b (H3, I3/I4, I7 routing, route-namespace pool plumbing)

Verdict: APPROVE (0 blocking, 0 serious, 3 minor/moderate).

Checks run (read-only): jest on route-off-golden, rank-for-spawn, score, phase-plan specs: 4 suites, 84 tests pass.
`tsc --noEmit -p tsconfig.lib.json` clean for agent-sdk, rpc-handlers, lane-routing, vscode-lm-tools. eslint on changed files: 0 errors, 1 max-lines warning.

## Priority 1: golden probe removal

Legitimate, plan-mandated H3 delta, not a regression. But it is a real off-mode (decision-model timeout -> deterministic scorer) change, so it should be stated as such.

- `plan-part-GHI.md:65` explicitly orders: "remove only the Codex promotion probe from that case after moving the assertion to the focused test", because the probe "manufactures that promotion".
- The legacy (non-`choice`) `score()` path changed: `score.ts:151-175`. For a system CLI lane with no configured model, `promotedModel` now runs with baseline `-Infinity` and `resolveListed` consults `matrix.resolvePair`. `capability-matrix.store.ts` now always exposes `resolvePair` (previously only when `choice`). So with the probe left in, codex (5 delivered runs on listed `gpt-5.2-codex`) would now get `model: gpt-5.2-codex`, changing the pinned codex row/JSON. The old guard comment ("today it must keep lane-default") is exactly what H3 reverses.
- No other golden case lost coverage: codex still listed with no own cell resolves to `lane-default` (the JSON passes unchanged), so the "no evidence -> sentinel" arm is still pinned. The Ptah-CLI promotion and configured-fallback cases are untouched.
- Focused replacement coverage exists: `score.spec.ts` and `route-decide.rank-for-spawn.spec.ts` (Codex promotion, listing-status fallbacks).

## Findings

| # | Severity | File:line | Finding | Fix |
|---|---|---|---|---|
| 1 | Moderate | `pipeline/route-off-golden.spec.ts:1-16` (header) | Header still says "Later batches must keep these results identical when performance routing is off" and "system CLI lanes are never promoted today". After H3 that is false in the legacy scorer, and the deleted probe was the only off-mode pin of the system-CLI no-promotion arm. | Update the header to say H3 intentionally lifts the system-CLI veto in the legacy path, and add a small off-mode golden case (or a `score.spec` legacy-path test, if one is missing) that pins codex promotion with the legacy scorer so the intended delta is a pinned fixture rather than only an absent input. |
| 2 | Minor | `ranking/score.ts:147-163, 174` | Legacy path with `-Infinity` baseline promotes the best own-profile listed model even when its own cell is far below the family cell (no closeness test at all). Matches plan wording ("would otherwise produce a sentinel") but a seed-only weak profile beats `lane-default` unconditionally. Legacy path also sets display `effort` = `routedEffort` (`score.ts:~190`), whereas the plan keeps the policy label separate. | Accept, or require `!resolved.noProfile` plus non-prior evidence if reviewers want "evidence-backed" literally. Add a test that a poorer own cell still promotes (documenting intent). |
| 3 | Minor | `pipeline/phase-plan.ts:762` | 771 lines, over the 700 max-lines lint warning. Pre-existing size trend, grown by this batch. | Extract `scoreModelPool`/`laneForModel`/`poolSubstitutionReason` to `pipeline/model-pool.ts`. |
| 4 | Minor | `pipeline/phase-plan.ts:~213-223` | `modelScores` is computed with `pinModel` before `constrainPhase` decides `pinAccepted`; later paths use `candidate.id === pinnedId ? pinModel`. If a pin were resolved but rejected without excluding the candidate, the stored score carries the pin model. Observed behavior: rejected pins exclude the candidate, so not reachable today. | Key `modelScores` use on `pinAccepted`, or document the invariant. |

## Q2: H3 selection and effort

Sound. `isOwnModelId` (`score.ts:~447`) trims/lowercases and excludes `lane-default`, auto, and the family sentinel; `isPromotable` excludes `auto`. Order: legacy closeness result, then configured model, then `lane-default` (`score.ts:164-175`). `usableModels` returns `[]` for non-`ok` listing status, so an unusable listing yields the fallback. The reason naming is in `assemble-gate`/reasons and is covered by the tests. `routedEffort` is set only from `pairProfile`/`evidence==='pair'` pairs that pass `supportsEffort` and `isOwnModelId` (`score.ts:~313`); a policy label alone never sets it. `routedEfforts` is stored in `RouteRecordRegistry` and carried to `RouteSpawnFacts`; a held pin keeps `heldEffort`.

## Q3: I3/I4

Sound. `scoreModelPool` (`phase-plan.ts:~660-695`):
- Selects the model under a neutral quota, then classifies the effective model with shared `classifyOwnerModelLimits` (`laneForModel`) before constraints.
- Applies `limitAdjustment` to the effective state and recomputes the total.
- Substitutes only if the selected state is `at-limit`, the sibling pool differs (`poolSubstitutionReason`), and the sibling is `confirmed-room`/`unknown` (near-limit never offered as free).
- Keeps the best total. If there is none, the candidate stays `at-limit` and is excluded.
- A pinned model is never substituted.
- The reason string names both pool labels.
- Alternates are resolved per pool, `at-limit` ones dropped, and `poolSubstitution` is inherited only for same-pool-as-substitute models.
- Unmapped or sentinel models are conservatively classified, so they never trigger spurious substitution.

Reuse is correct (shared classifier, `modelPoolKeyForModel`, `poolAlternatives` gate in the builder). The only non-shared logic is the pool-label lookup.

## Q4: shared type

`RouteSpawnFacts.routedEffort?: string` is additive and optional. Typecheck clean for agent-sdk, rpc-handlers, lane-routing and vscode-lm-tools.

## Q5: tests

Meaningful: they use the boundary values 95/100, one-snapshot Claude 100%/Gemini 0%, and the score 72 -> total 77 pin. The I7 test (`rank-for-spawn.spec.ts:169`) asserts the `at-limit` rule on the marked lane and `limit: 0` on the clean control, not just the winner. The namespace builder spec pins both pool states. Gap: finding 1 (legacy-path codex promotion is no longer pinned in the golden).

## Orchestrator resolution

All four findings fixed by the implementing lane (`b3b-fix-report.md`): golden header documents
the H1/H3 deltas and a legacy-path Codex promotion test pins it; display effort no longer
overwritten by `routedEffort`; pool helpers moved to `phase-pool.ts`/`phase-score.ts`; pinned
model checked before its scores are used. Orchestrator rerun: 7 lane-routing suites, 252 tests
passed; `tsc --noEmit` for vscode-lm-tools lib passed.
