# Routing effort review fixes

Confirmed and fixed all four findings in code-logic-review.md. No findings rejected.

1. Both scoring paths now check native support for the selected model and recognize a lowered policy effort without requiring a seed. Seed detection reads the matrix layers so local and user overrides preserve routing even for unchanged policy efforts. The score-choice tests cover unseeded models, unsupported efforts and both kinds of shadowing with performance routing on and off.
2. A winning legacy pair supplies both effort fields. A non-policy pair must beat an equally applicable model-wide score to replace it. Regression cases compare a stronger pair and a tied pair. The spawn and gate assertions now require the same effort in both modes.
3. rankForSpawn rescores the pinned lane with fixed policy effort, exploration disabled and no floor, using the pool-aware scorer. It stores the pinned result even when the unpinned ranking picked the same lane. Alternatives keep the original ranking and choice. Spawn tests cover lane-only and explicit model pins, a competing pair and a held pin with an unpinned alternative.
4. The tier matcher accepts adjacent digits on either side. Policy tests include claude-opus5, gpt-astra2 and 3fable2 and retain the astral, octopus and fables exclusions.

## Verification

The initial regression run reproduced 14 failures in three suites before the production fixes. Final checks ran sequentially.

- Focused Jest with --runInBand --coverage=false --runTestsByPath passed 203 tests in eight suites covering score-choice, score, tier-effort-policy, route-decide.rank-for-spawn, route-choice, live-model-options, warnings and route-off-golden.
- tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json passed.
- ESLint on the six edited TypeScript files returned zero errors and one max-lines warning for route-decide.service.ts (955 counted lines, limit 700).

Changes for this review are confined to the routing library and this report. No commit or push.
