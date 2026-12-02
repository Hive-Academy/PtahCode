# Review B3a (H1, H2, H4, H5), TASK_2026_2379_60cb

Verdict: **APPROVE** (no blocker, no major). Confidence: medium-high.

## Checks run (read-only)
- Jest, 9 changed lane-routing suites (`model-refine`, `phase-plan`, `route-off-golden`, `hard-constraints`, `score`, `spread`, `route-decide.gate`, `route-decide.rank-for-spawn`, `live-model-options`): 281/281 pass.
- `tsc --noEmit` on `libs/backend/vscode-lm-tools`, `libs/backend/platform-cli` and `libs/backend/cli-engine` (`tsconfig.lib.json`): all exit 0. `RankForSpawnInput.earlierAuthors` is optional, so it is backward compatible.

## Judged items
1. **H1 golden**: The `git diff -U0` of the fixture shows exactly 8 `total` 50 to 55 edits, 8 `limit` -5 to 0 edits, and 3 `explanation` edits. Nothing else changed. Chosen `score`/`reason` stay at 50, and grok remains excluded. The `seed-catalog-unmatched` reasons from c49d2a3668 are untouched. `limitAdjustment` (`ranking/score.ts`, new) is shared by the additive scorer and the legacy `spread.ts` path. It keeps the at-limit throw. It returns 0 only for effective `unknown` with `status === 'no-usage-source'`, and other unknowns stay at -5. The golden spec supplies synthetic evidence, asserts the status, then strips the trace fields before the JSON comparison, as the plan says.
2. **H2**: `orderCappedOptions` (`ranking/spread.ts`) sorts by final total (`toOption.score = effectiveTotal`) and breaks ties by ordinal id. It rotates only the exact-total group spanning the cut, starting after the cursor. The cursor is `optionRotationKey` (`<phase>|<kind>|options`), which is distinct from the winner key and needs no storage version change. `sliceOptions` caps only primaries when `width < primaryCount`, so alternates never consume width ahead of an omitted primary. `computePrunedLanes` marks `option-cap` or `payload-fit` only for in-band primaries that are missing from the offered set. The service commits `firstBoundaryId` from the actually sent width (`outcome.offered.get(...).length`), and only when `outcome.sent`. The write goes through the existing serialized `queueRotationWrite`. Off mode (caller `unset`) never sends, so it writes no cursor and never calls the ranker.
3. **H4**: `earlierAuthorsOf` walks the original roster until the phase id, takes chosen resolutions of every kind, and so ignores later authors. `forbiddenReviewerFamilies` now uses all known executors. A pin that hits `reviewer-family` re-ranks without the pin. A family block with no independent candidate gives `exclusionReason: 'reviewer-family'` with `needsDisclosedFallback: true`. That check now runs before the missing-capability check, and a spec pins it. Reviews are planned, sent, then re-planned in roster order in `storePass`. `resolvePhase` treats a model option that is now family-excluded as a local re-rank (`fallback(null)`) rather than `bad-output`.
4. **Types**: See the checks above. The only exported-type change is the optional `earlierAuthors` field.
5. **Tests**: They assert behavior: boundary rotation across repeated offers with fixed provider picks, strict order at a narrower width, roster-order authors, and the disclosed fallback. The gate golden pins nine phases. I found no tautologies.

## Findings
| Severity | File:line | Finding | Fix |
| --- | --- | --- | --- |
| minor | `route-decide.service.ts` runGate pass 2 (`planReview` called twice per review) | Each review is planned once for the question and again in `storePass`. This is idempotent today (`remember` dedupes) but doubles planning cost and is easy to break if `planRoutePhases` gains side effects. | Cache the re-plan or comment the invariant. Optional. |
| minor | `ranking/hard-constraints.ts:294` | A reviewer-family pin conflict re-ranks silently when independent reviewers remain. The reason text carries no signal that the pin was overridden. | Add a pin-overridden note to the reasons if the product wants it disclosed. |
| minor | `ranking/rotation.store.ts:110` | The option key suffix `|options` shares the 200-key cap (`ROTATION_MAX_KEYS`) with winner keys. A phase id ending in `|options` would collide in theory. | Accept, or reject ids containing `|` upstream. |
| minor | `ranking/spread.ts` `orderCappedOptions` | When `primaries.length <= width` the input order is returned unsorted. This relies on the caller's rotation-first order and is correct only because no cut applies. | Document the precondition. |
| minor | `RankForSpawnInput.earlierAuthors` (`route-spawn.types.ts:19`) | The field is typed but not runtime-validated in lane-routing. A.16 must supply host-verified data. | Zod-parse at the A.16 boundary, outside this batch. |
| minor | `phase-plan.ts` and `route-decide.service.ts` | ESLint `max-lines` warnings (already reported by the implementer). | Split in a follow-up. |

## Residual uncertainty
I did not run the full 12-suite set, only the 9 changed suites. I did not trace `rotation.save` merge semantics, but the pre-existing write path already saved partial picks (previously `emptyRotationState()` plus winners), so option-only writes follow the same path.

## Orchestrator resolution

APPROVE accepted. Minor findings deferred: earlierAuthors runtime validation goes into the B4b
(A.16 boundary) brief; the others are recorded as follow-ups with no behavior impact today.
