# TASK_2026_2499_234f — Lane effort depends on the model tier (Phase B)

Parent: TASK_2026_2484_b68b. Project: `lane-routing` (`libs/backend/lane-routing`).

## Causes

1. `pipeline/tier-effort-policy.ts` gives `high`/`xhigh` to plan, review, completion,
   contract and logic phases. `ranking/score.ts` uses it as baseline and floor for every
   model, also for top-tier models.
2. `matrix/seed/capability-seed.asset.ts` alias targets carry `effort: 'max'`. Only `max`
   gets pair evidence. Other efforts are `prior` only, and `score.ts` skips them. Thus the
   router selects `max` for Codex.

User decision: do not hold effort at `high` or above for top-tier models. The router and
decision model keep the choice of model and effort.

## Plan

1. Add in `tier-effort-policy.ts` a pure function that returns the policy effort for a
   model. A top-tier model id (name segment `astra`, `opus` or `fable`, for example
   `gpt-6.3-astra`, `claude-opus-5-5`, `opus`) gets one level less: `xhigh` -> `high`,
   `high` -> `medium`. `medium`, `low` and `max` do not change. Unknown ids and
   `lane-default` do not change.
2. `ranking/score.ts` `scoreChoice`: when `choice.effortFixed` is false, use the model's
   effort for the baseline, the loop, the floor, exploration, and the legacy promotion.
   A pin or a rule effort stays unchanged.
3. Make the policy effort win ties between efforts of one model (evaluate it first). A
   model-wide profile gives all efforts the same total; without this the first effort in
   `MODEL_EFFORTS` (`low`) wins.
4. Remove `effort: 'max'` from the alias targets of the seed asset. The label then applies
   to the model at each effort. Keep `benchmarkEffort` (provenance). Keep the Gemini
   target (its model id contains the effort). Update the asset spec.
5. `brief/warnings.ts` `effortBelowPolicy` and `brief/why.ts`: compare with the effort of
   the chosen model, so a top-tier `medium` choice gives no false `effort-below-policy`.
6. Check `route-decide.service.ts` (~395-420) and `route-record.registry.ts`: a seed pick
   without `routedEffort` must still send the chosen effort.
7. Tests for each item.

Not in scope: cost in the score, exploration changes, configured-model marking (Phase C).
