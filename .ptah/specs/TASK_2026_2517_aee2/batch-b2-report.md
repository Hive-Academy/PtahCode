# PR1 Batch B2 — Antigravity seed matching

The packaged `antigravity/gemini-4-hydrogen-high/high` profile matches an exact live ID with a known empty effort list. Both scoring modes resolve the strong seed prior (80) and retain the suffixed model ID without setting `routedEffort`.

## Files changed

- `libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.ts` exports the Antigravity suffix parser and uses it for known empty lists. Explicit non-empty lists take precedence, and unknown lists still match.
- `libs/backend/lane-routing/src/lib/ranking/score.ts` uses the encoded effort for pair resolution and choice-mode floor checks, including when choice mode falls back to prior-only promotion. Explicit effort support still controls whether ranking supplies a separate execution effort.
- `libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.spec.ts` covers the packaged Hydrogen profile, unmatched diagnostics, conflicting suffixes, provider models, and empty, non-empty, and unknown lists.
- `libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts` covers the strong prior and absent execution effort in both modes and verifies that prior-only promotion respects the floor.

## Decisions

- Kept the suffix as an effective scoring effort. Treating it as an adjustable native effort would conflict with the adapter's empty list. The change is reversible within the matcher and scorer.

## Verification

Commands ran from the worktree root under the repository's verification lock. The focused specs check the native ID and absent execution override at the scoring boundary. A live Antigravity invocation was not captured in these checks.

### Jest — pass

```sh
node scripts/verify.mjs --exec --task batch-b2-jest -- npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.spec.ts libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts libs/backend/lane-routing/src/lib/ranking/score.spec.ts
```

```text
Test Suites: 3 passed, 3 total
Tests:       96 passed, 96 total
Snapshots:   0 total
Time:        1.413 s, estimated 4 s
Ran all test suites within paths "libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.spec.ts", "libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts", "libs/backend/lane-routing/src/lib/ranking/score.spec.ts".
[verify 2026-12-17T19:38:26.018Z] lock released after 1.8s, exit code 0
```

### TypeScript — pass

```sh
node scripts/verify.mjs --exec --task batch-b2-tsc -- npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json
```

```text
[verify 2026-12-17T19:38:32.902Z] lock slot 1 acquired after 0s: batch-b2-tsc
[verify 2026-12-17T19:38:32.903Z] starting npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json
[verify 2026-12-17T19:38:35.648Z] lock released after 2.7s, exit code 0
```

### ESLint — pass with an unavailable rule

ESLint skipped `@nx/enforce-module-boundaries` because the worktree had no cached project graph.

```sh
node scripts/verify.mjs --exec --task batch-b2-eslint -- npx eslint libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.ts libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.spec.ts libs/backend/lane-routing/src/lib/ranking/score.ts libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts
```

```text
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries
[verify 2026-12-17T19:38:43.018Z] lock released after 0.6s, exit code 0
```
