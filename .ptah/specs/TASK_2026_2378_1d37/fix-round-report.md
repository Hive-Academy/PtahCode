# Fix round report

1. `review-failure.ts:23` restores publication-blocked and HTTP status precedence for real GitHub errors. `review-failure.spec.ts:8` now uses real instances, keeps a legacy duck-typed case, and tests every code in lanes and publication plus HTTP status variants.
2. `review-github/src/index.ts:6` exports `describeNetworkCause`; `review-orchestrator.service.ts:315` uses it on the cause, retaining the safe log gate. The `logs only a safe cause code` test covers nested undici and unsafe codes.
3. `review-orchestrator.service.ts:345` passes the abort signal to getPull; `stops an in-flight pull on abort without saving a failure` verifies no retry or saved failure.
4. `review-orchestrator.service.ts:348` caps guard calls at two with one 1-second delay. `exhausts two transient ...` verifies the final error and call count; the second-attempt success test remains.

## Mapping audit

Pre-round means immediately before these fixes, not the repository baseline. HTTP cases assume code http; 403 rate headers mean one of the existing recognized headers.

| Code or case | Pre-round | Post-round |
|---|---|---|
| missing-token | github-auth | github-auth |
| authentication | github-auth | github-auth |
| permission | github-auth | github-auth |
| rate-limit | github-rate-limit | github-rate-limit |
| malformed-response | github-http | github-http |
| http without status | github-http | github-http |
| timeout | github-http | github-http |
| publication-unavailable | github-http | publication-blocked |
| diff-too-large | diff-too-large | diff-too-large |
| http 401 | github-http | github-auth |
| http 403 | github-http | github-auth |
| http 403 with rate headers | github-http | github-rate-limit |
| http 429 | github-http | github-rate-limit |
| http 500 | github-http | github-http |
| http 406 | github-http | github-http |

The original git diff shows status rules were used before the GitHub instance branch; the restored HTTP status cases match those rules. Previously, statusless codes other than publication and diff fell through to stage-dependent handling; the earlier lane intentionally introduced the code-based classification.

## Verification

- `npx jest --config libs/backend/review-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/review-core/src/lib/review-orchestrator.service.spec.ts libs/backend/review-core/src/lib/review-failure.spec.ts`: 2 suites, 87 tests passed, 0 failed. Initial run: 86 passed, 1 failed due to safe TypeError fallback; assertion corrected.
- `npx tsc --noEmit --project libs/backend/review-core/tsconfig.lib.json`: pass, 0 errors.
- `npx tsc --noEmit --project libs/backend/review-core/tsconfig.spec.json`: pass, 0 errors.
- `npx tsc --noEmit --project libs/backend/review-github/tsconfig.lib.json`: pass, 0 errors.
- `npx eslint libs/backend/review-core/src/lib/review-failure.ts libs/backend/review-core/src/lib/review-failure.spec.ts libs/backend/review-core/src/lib/review-orchestrator.service.ts libs/backend/review-core/src/lib/review-orchestrator.service.spec.ts libs/backend/review-github/src/index.ts`: pass, 0 errors, 1 existing unused `_saveError` warning.

Logs: `.ptah/tmp/fix-jest.log`, `.ptah/tmp/fix-eslint.log`, and `.ptah/tmp/libs_backend_*tsconfig*.log`.

## Decisions

- Call `describeNetworkCause` on the outer error's cause, since calling it on the GitHub error itself would select its generic `http` code. Its safe name fallback is retained; reversible.
- Preserve code-first classification for non-http GitHub errors and status precedence for http, per the requested rules; reversible.
