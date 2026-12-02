# Review: ci-fix-1 (commit 61b6f95642)

Verdict: APPROVE

## Checks run
- chat-ui `inspector-limits-lanes.component.spec.ts`: 15/15 pass.
- lane-routing `score-choice`, `capability-matrix.store`, `route-off-golden` specs: 54/54 pass.
- `tsc --noEmit -p libs/frontend/chat-ui/tsconfig.lib.json`: exit 0.

## Answers
1. Spec changes are plan-backed, not masking. H3 (`plan-part-GHI.md` ~line 60) says: "in both ranking modes", "Lift the system-CLI promotion veto", and "Carry a supported effort from pair evidence". So `resolvePair` exposed in off mode and seed-backed system-CLI promotion over the sentinel in both modes match the plan. The new spec asserts an own seed (`candidate`: 90) beats the family `user` cell (66). The family-only case stays rejected.
2. (a) No own-evidence-free promotion is added.
   - The restored legacy fallback runs only when `!hasEvidence && exploit === baseline && fixedModel === undefined` (`score.ts:272`). It reuses `promotedModel`, which requires `isPromotable(listed)` (no sentinel/auto IDs), `profileModel === listed.id`, `!noProfile`, and a total above baseline + `CLOSENESS_BAND` (`score.ts:379-393`).
   - It only considers models in the listing. Family-only profiles, unlisted models and sentinel IDs cannot win.
   - For the sentinel-fallback system-CLI case, the `concrete` branch (`score.ts:263-267`) already promoted an own-profile model. So the removed exclusion only matters when a concrete model is configured. That is the case H3 targets.
   - Route-off golden passes. Choice-mode goldens are not part of that fixture, and the score-choice spec passes.
3. (b)
   - The indicator still comes from `indicatorFor(result)`, which uses the shared most-restrictive `classifyLaneState` (`plan-limit-tiles.ts:128`). Only the rendered window list is widened.
   - Widening applies only when `limits.poolAlternatives` exists (`plan-limit-tiles.ts:103`). Other providers keep `result.windows`.
   - Windows come only from `snapshot.windows` of the session's own owner (`input.owners.find` on `sessionOwnerKey`). No other owner or account is mixed in.
   - `planWindowId` adds the pool segment only for pool-scoped windows, so a single-pool or legacy window keeps its old id shape. Windows are normalized in `applicableLimits` (`lane-state.ts:156`) and again in `displayPoolWindows`, so ids match between `renderedWindows`, tiles and `lane-tiles.ts:297`.
   - Duplicate window keys across pools get distinct ids. An unscoped window shared by several pools collapses to one entry through the `Map`, so there is no duplicate `@for` track key. This is covered by the new duplicate-window spec.
4. See "Checks run" above.

## Findings
| Severity | File:line | Finding | Fix |
| --- | --- | --- | --- |
| Minor | `plan-limit-tiles.ts:151-157` (`displayPoolWindows`) | An unscoped window shared by several pools is classified once per pool, and the last pool's state wins in the `Map`. State is identical for unscoped windows today, but this depends on the classifier staying pool-independent for them. | Keep the first entry (`if (!entries.has(id))`), or add a one-line comment. |
| Minor | `plan-limit-tiles.ts:153` | A snapshot window that falls in no applicable pool is silently dropped from the card. This is unreachable today because all pools are applicable when `poolAlternatives` is set. | Optional: add a test that pins this. |
| Minor | `score-choice.spec.ts:118` | There is no negative test for the restored fallback with a family-only profile and a concrete configured model. | Add one (expect model stays `selected`). |

No blocking or serious issues.

## Orchestrator resolution

APPROVE accepted. Three minor findings recorded as follow-ups (first-entry wins for shared
unscoped windows; pin the no-applicable-pool case; negative test for the restored fallback with
a family-only profile). Commit in the next push.
