# TASK_2026_2379_60cb B4b lane-routing follow-up

## Files changed

- `libs/backend/lane-routing/src/index.ts` exports `createRouteDeadline`, `withinBudget`, and `RouteDeadline` from the existing implementation.
- `libs/backend/lane-routing/src/lib/route-spawn.types.ts` adds the optional input field.
- `libs/backend/lane-routing/src/lib/route-decide.service.ts` validates and records the effective pinned model, compares it against eligible siblings, and returns the ranked alternative.
- `libs/backend/lane-routing/src/lib/pipeline/phase-pool.ts` shares catalog-backed sibling pool scoring with the existing B3 substitution path. `pipeline/phase-plan.ts` carries the phase's choice scoring inputs into the spawn comparison.
- `libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts` adds the regression cases below. `pipeline/model-pool.test-support.ts` allows the fixture to vary Claude/GPT utilization.

## Dispatcher contract

Pass `RankForSpawnInput.requestModel?: string` alongside `pin`. Use the effective model the spawn would execute. Runtime validation requires a string of at most 200 characters containing a non-whitespace character and preserves the supplied value. Omit the field when the effective model is unavailable. Unpinned ranking has no model override.

The pinned lane and supplied model remain in `facts.laneId` and `facts.model`. A catalog-listed, promotable model from another known pool on the same eligible lane can be offered when its pool is `confirmed-room` or `unknown` and its additive total exceeds the pinned model's total, or when the pinned model's pool is full. The result is `kind: 'pin-held'` with `reason: 'ranked-lower'` or `'at-limit'`, and `alternative: { laneId, model, effort, total }`. Derive the dispatcher's `pinHeld` boolean from `result.kind === 'pin-held'`. The same-lane alternative takes priority over a cross-lane alternative and carries its own score and effort.

If the ranked lane is the pin and the only improvement is in the same pool, the result is `kind: 'chosen'` with `alternative: null`. When a sibling does not qualify, cross-lane ranking still supplies the fallback for a held pin if one is available. A full effective pinned pool holds the pin even when the alternative is null. Omitting `requestModel` retains the previous lane-based behavior.

## Tests

- `holds the full pinned Claude model and offers Gemini with its own score` also covers omission of `requestModel`.
- `compares a better model %s against the effective pinned model` covers better choices in the same and different pools.
- `offers no sibling with Gemini at %s%% and catalog %j` covers near-limit Gemini and an unlisted Gemini with a sentinel in the listing.
- `rejects an invalid effective request model %p` covers a blank value, a number and an overlong value.

## Checks

- Focused Jest passed all 330 tests in eight suites. The suites were `pipeline/route-off-golden`, `route-decide.gate`, `route-decide.rank-for-spawn`, `pipeline/gather`, `pipeline/assemble-gate`, `reasons/compile-reasons`, `ranking/score`, and `pipeline/phase-plan`.
- Lane-routing library and spec `tsc --noEmit` checks passed.
- ESLint passed on all seven changed TypeScript files with zero errors. It reported the existing `max-lines` warning for `route-decide.service.ts` and skipped `@nx/enforce-module-boundaries` because no cached project graph was available.
- Final library `tsc --noEmit` checks passed for `platform-cli`, `cli-engine`, and `vscode-lm-tools`.
