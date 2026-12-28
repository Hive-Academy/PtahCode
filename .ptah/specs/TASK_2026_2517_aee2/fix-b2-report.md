# B2 review fixes

## Findings

- **#4** In `libs/backend/lane-routing/src/lib/pipeline/assemble-gate.ts`, a recognized Antigravity model suffix paired with a known empty fallback effort list yields `lane-takes-no-effort`. Tests in `libs/backend/lane-routing/src/lib/brief/brief-input.spec.ts` exercise the path through `optionOf` and `spawnDoOf`. The spawn action preserves `gemini-4-hydrogen-high` and omits `effort`. Controls cover a suffixless Antigravity model, a non-empty fallback list, and a Codex model with the same suffix.
- **#5** In `libs/backend/lane-routing/src/lib/ranking/score.ts`, both scoring modes exclude listed models with a conflicting encoded effort from promotion when a pin or rule fixes the effort and no model is fixed. Tests in `libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts` cover conflicting and matching fixed efforts and an explicitly fixed model in each scoring mode.
- **#6** In `libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.ts`, suffix detection requires a non-empty stem and recognizes `max`, consistent with the Antigravity ACP profile. Tests in `libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.spec.ts` cover bare `-high` and `gemini-4-hydrogen-max`.

## Verification

Commands ran sequentially from the worktree root under the repository verification lock.

### Jest

Passed with 73 tests across 3 suites.

```bash
node scripts/verify.mjs --exec --task fix-b2-jest -- npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/brief/brief-input.spec.ts libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.spec.ts
```

```text
Test Suites: 3 passed, 3 total
Tests:       73 passed, 73 total
Snapshots:   0 total
Time:        2.122 s
Ran all test suites within paths "libs/backend/lane-routing/src/lib/brief/brief-input.spec.ts", "libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts", "libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.spec.ts".
[verify 2026-12-17T20:03:48.133Z] lock released after 2.4s, exit code 0
```

### TypeScript

Passed with no diagnostics.

```bash
node scripts/verify.mjs --exec --task fix-b2-tsc -- npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json
```

```text
[verify 2026-12-17T20:03:57.730Z] lock released after 2.6s, exit code 0
```

### ESLint

Passed with the existing file-length warning in `assemble-gate.ts`.

```bash
node scripts/verify.mjs --exec --task fix-b2-eslint -- npx eslint libs/backend/lane-routing/src/lib/brief/brief-input.spec.ts libs/backend/lane-routing/src/lib/ranking/score-choice.spec.ts libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.spec.ts libs/backend/lane-routing/src/lib/pipeline/assemble-gate.ts libs/backend/lane-routing/src/lib/ranking/score.ts libs/backend/lane-routing/src/lib/matrix/seed-catalog-match.ts
```

```text
<worktree>/libs/backend/lane-routing/src/lib/pipeline/assemble-gate.ts
  747:1  warning  File has too many lines (763). Maximum allowed is 700  max-lines

✖ 1 problem (0 errors, 1 warning)

[verify 2026-12-17T20:04:05.754Z] lock released after 0.6s, exit code 0
```

