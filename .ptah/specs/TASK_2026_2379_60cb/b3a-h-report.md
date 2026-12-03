# TASK_2026_2379_60cb — B3 part a

Implemented H1, H2, H4, and H5 on `feat/host-routing-hooks`. Production and test edits are in `libs/backend/lane-routing`. This report is the task deliverable.

## Files changed

- `pipeline/__fixtures__/route-off-golden.json`
- `pipeline/live-model-options.spec.ts`
- `pipeline/model-refine.spec.ts`
- `pipeline/model-refine.ts`
- `pipeline/phase-plan.spec.ts`
- `pipeline/phase-plan.ts`
- `pipeline/phase-resolve.ts`
- `pipeline/route-off-golden.spec.ts`
- `ranking/hard-constraints.spec.ts`
- `ranking/hard-constraints.ts`
- `ranking/rotation.store.ts`
- `ranking/score.spec.ts`
- `ranking/score.ts`
- `ranking/spread.spec.ts`
- `ranking/spread.ts`
- `route-decide.gate.spec.ts`
- `route-decide.rank-for-spawn.spec.ts`
- `route-decide.service.ts`
- `route-spawn.types.ts`

The paths above are relative to `libs/backend/lane-routing/src/lib/`.

## Acceptance evidence

- **H1** — `ranking/score.spec.ts`, “ties room and no-usage-source with equal score inputs and rejects at-limit”, exercises the shared adjustment with identical prior, learned and preference inputs, ordinary and timed-out unknown evidence, effective near-limit, and at-limit. `ranking/spread.spec.ts`, “scores legacy room and no-usage-source equally and excludes at-limit”, verifies the same equality and exclusion on the legacy path. `pipeline/route-off-golden.spec.ts`, “pins today's off-mode gate result for $name”, verifies the raw synthetic evidence and then compares the projected gate against the legacy fixture. The reviewed JSON diff contains eight total changes from 50 to 55, eight limit parts from −5 to 0, and three explanation edits. The three ranking cases retain their `seed-catalog-unmatched` reasons.
- **H2** — `ranking/spread.spec.ts`, “rotates six equal primaries through a cap of four and protects strictly higher totals”, exercises ordinal tie rotation and strict precedence across a narrower cut. `pipeline/model-refine.spec.ts`, “rotates a width-four offer over six peers and keeps higher primaries when payload fit shrinks”, exercises the provider cap and byte-driven shrink. `route-decide.gate.spec.ts`, “rotates cap-four membership over six tied lanes even with fixed picks and winner rotation disabled”, verifies persisted cursor advancement from the first boundary option despite the provider always choosing `o2`. Every equal peer appears across repeated offers.
- **H4** — `pipeline/phase-plan.spec.ts`, “collects chosen earlier authors in roster order, including previous reviews”, verifies original roster ordering even when resolutions were recorded out of order. `ranking/hard-constraints.spec.ts`, “excludes every earlier author family, including child sessions and subagents”, “re-ranks independent reviewers when the pin shares an author family”, and “discloses the family fallback when the independent candidate lacks required capabilities” verify family exclusion and fallback. Gate tests “finalizes review proposals in roster order and ignores later authors”, “keeps a valid review proposal after the earlier review leaves one eligible candidate”, “revalidates a review pin after an earlier review has picked its family”, and “discloses the fallback when every eligible document reviewer shares the plan family” exercise the two-pass flow. `route-decide.rank-for-spawn.spec.ts`, “excludes earlier author families forwarded from verified route history”, exercises the optional backend input for A.16.
- **H5** — `route-decide.gate.spec.ts`, “pins the nine-phase FEATURE golden for strict caps, independent document review and equal limit evidence”, pins the roster order and all nine chosen statuses. It exercises six eligible lanes across five families, a Claude plan with a Codex-family document reviewer, equal totals of 55 for confirmed room and `no-usage-source`, and cap-pruned totals at or below the minimum kept total. The lower-scoring primary is five points below the leaders and remains inside the closeness band.

## Implementation and verification notes

- The phase planner supplies final totals and the prior option cursor. The model fit applies the same comparator at the provider cap and at each payload width because the actual width is known there. The serialized write advances the option cursor from the sent width.
- The rich limit reader takes precedence in gather. The golden harness supplies grok's existing explicit at-limit input through that reader in the third case and asserts and projects its trace alongside the new synthetic inputs.
- A.16 can supply earlier authors from host-verified route history through `RankForSpawnInput.earlierAuthors`. Verification here covers the lane-routing caller boundary. Separate `platform-cli` and `cli-engine` TypeScript checks were outside the requested focused command list.
- The workspace skill search surfaced no matching CLI skill for this backend TypeScript routing change.

## Checks

Ran from `C:\projects\PtahCode\.claude-worktrees\host-routing-hooks`.

```powershell
npx.cmd --no-install jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/ranking/score.spec.ts libs/backend/lane-routing/src/lib/ranking/spread.spec.ts libs/backend/lane-routing/src/lib/ranking/hard-constraints.spec.ts libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts libs/backend/lane-routing/src/lib/pipeline/model-refine.spec.ts libs/backend/lane-routing/src/lib/pipeline/route-off-golden.spec.ts libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts libs/backend/lane-routing/src/lib/pipeline/gather.spec.ts libs/backend/lane-routing/src/lib/pipeline/assemble-gate.spec.ts libs/backend/lane-routing/src/lib/reasons/compile-reasons.spec.ts libs/backend/lane-routing/src/lib/pipeline/live-model-options.spec.ts
npx.cmd --no-install tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json
npx.cmd --no-install tsc --noEmit --project libs/backend/lane-routing/tsconfig.spec.json
npx.cmd --no-install eslint libs/backend/lane-routing/src/lib/pipeline/__fixtures__/route-off-golden.json libs/backend/lane-routing/src/lib/pipeline/live-model-options.spec.ts libs/backend/lane-routing/src/lib/pipeline/model-refine.spec.ts libs/backend/lane-routing/src/lib/pipeline/model-refine.ts libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts libs/backend/lane-routing/src/lib/pipeline/phase-plan.ts libs/backend/lane-routing/src/lib/pipeline/phase-resolve.ts libs/backend/lane-routing/src/lib/pipeline/route-off-golden.spec.ts libs/backend/lane-routing/src/lib/ranking/hard-constraints.spec.ts libs/backend/lane-routing/src/lib/ranking/hard-constraints.ts libs/backend/lane-routing/src/lib/ranking/rotation.store.ts libs/backend/lane-routing/src/lib/ranking/score.spec.ts libs/backend/lane-routing/src/lib/ranking/score.ts libs/backend/lane-routing/src/lib/ranking/spread.spec.ts libs/backend/lane-routing/src/lib/ranking/spread.ts libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts libs/backend/lane-routing/src/lib/route-decide.service.ts libs/backend/lane-routing/src/lib/route-spawn.types.ts
```

- Jest passed on all 12 suites and all 405 tests. This includes the six requested output-pinning suites.
- Both lane-routing TypeScript checks exited 0.
- ESLint exited 0 with no errors. It reported `max-lines` warnings in `pipeline/phase-plan.ts` and `route-decide.service.ts`, and ignored the JSON fixture because no configuration matched it. It also reported that `@nx/enforce-module-boundaries` was skipped because no cached project graph was available.

