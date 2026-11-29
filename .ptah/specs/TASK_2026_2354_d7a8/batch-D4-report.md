# Batch D4 packaged capability seed

## Changes

Added `capability-seed.asset.ts` and its Jest spec under `libs/backend/lane-routing/src/lib/matrix/seed/`. The module exports `CAPABILITY_SEED_ASSET` as a schema-version-1 literal dated 2026-11-29.

## Rows encoded

| Family | Strong | Good | Weak | Total |
| --- | ---: | ---: | ---: | ---: |
| codex | 6 | 2 | 2 | 10 |
| antigravity | 1 | 0 | 0 | 1 |

Each row preserves the Terminal-Bench 4.1 source URL and model cell, publication date, fetch date, and rank-derived implementation label.

## Aliases encoded

Ten Codex aliases map the exact model and max effort to the corresponding CLI slug at max effort. One Antigravity alias maps Gemini 4 Hydrogen at high effort to `gemini-4-hydrogen-high`. Its evidence reference cites the documented vendor ID form and the live CLI ID.

## Gaps encoded

Six entries cover the Antigravity Opus medium-effort mismatch, the two Kimi preview/highspeed models lacking board rows, the two unconfirmed Kimi provider IDs, provider-dependent OpenCode models, in-process Claude tiers, and five unmeasured task kinds.

## Tests

Five tests cover parser acceptance and zero rejections, provenance and label scope, exact alias IDs and Codex effort, all six gaps, and the stale flags of all eleven profiles on both requested dates. Only the three GPT-5.6 profiles are stale on December 24.

## Verification

1. `npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/matrix/seed/capability-seed.asset.spec.ts` exited 0. Output tail:

   ```text
   Test Suites: 1 passed, 1 total
   Tests:       5 passed, 5 total
   Snapshots:   0 total
   Time:        82.789 s
   Ran all test suites within paths "libs/backend/lane-routing/src/lib/matrix/seed/capability-seed.asset.spec.ts".
   ```
2. `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json` exited 0 with no output.
3. `npx eslint libs/backend/lane-routing/src/lib/matrix/seed/capability-seed.asset.ts libs/backend/lane-routing/src/lib/matrix/seed/capability-seed.asset.spec.ts` exited 0 with no output.

## Deviations from the research

- D31 authorizes the research rank terciles with `NOASSERTION`. Raw percentages appear only in the research-defined notes.
- D32 confirms the exact-effort policy for all ten Codex targets.
- D33 adds live CLI confirmation to the Antigravity evidence and preserves the three GPT-5.6 rows. It removes both Kimi aliases. Their two rows were omitted to satisfy the zero-`noAlias` requirement, and a separate gap names both IDs and the missing live confirmation.

## Not done

Packaged seed loading and store integration are outside D4. No D4 implementation work remains.
