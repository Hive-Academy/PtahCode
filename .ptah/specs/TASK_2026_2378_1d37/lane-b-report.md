# Lane B report

Implemented and verified the GitHub adapter resilience changes. No review-core files were changed by this lane; no commits or pushes were made.

## Changes

- `libs/backend/review-github/src/lib/github-review.error.ts:5`: preserves the optional final constructor argument as the standard Error cause; `describeNetworkCause` walks up to three nested causes and accepts only short safe code/name strings.
- `libs/backend/review-github/src/lib/github-review.adapter.ts:164`: GET network and body-read failures retry within the existing three-attempt budget and backoff; own timeouts are limited to two. Logs contain the attempt, path without query, elapsed time, timeout flag, and sanitized cause. GraphQL applies the same network retry and cause preservation at line 329. Both existing GraphQL call sites are read-only queries, in thread and comment pagination.
- `libs/backend/review-github/src/lib/github-review-status.adapter.ts:18`: adds optional injected logger; network and timeout causes are retained and logged without retry.
- `libs/backend/review-github/src/lib/github-review-publication.adapter.ts:109`: retains and logs mutation network and timeout causes without retry.
- `libs/backend/review-github/src/lib/github-review.adapter.spec.ts:294`: updates the existing timeout/token-leak test for two attempts and fake timers, and adds retry, non-retry, GraphQL and cause sanitization tests.
- `libs/backend/review-github/src/lib/github-review-status.adapter.spec.ts:98`: adds network cause coverage and extends the timeout test with cause and call-count assertions.
- `libs/backend/review-github/src/lib/github-review-publication.adapter.spec.ts:107`: adds network and timeout cause coverage.

## Tests added

- retries a network error and succeeds
- preserves the last network cause after three attempts and logs only safe details
- does not retry HTTP 400; does not retry HTTP 401; does not retry HTTP 429
- retries GraphQL network errors and preserves the final cause
- describes only sanitized network codes or names
- preserves a status network cause without retrying
- preserves a mutation network cause without retrying
- preserves a mutation timeout cause without retrying

Existing tests updated: times out and keeps the token out of errors and logs; times out an unresponsive GitHub request.

## Dependency injection

`libs/backend/review-github/src/di/registration.ts:7` registers both adapters as tsyringe singletons. Electron's `apps/ptah-electron/src/di/container.ts:44` registers phase 0 before phase 2; `phase-0-platform.ts:59` registers `TOKENS.LOGGER`, and `phase-2-libraries.ts:557` registers the GitHub services. Thus both injected loggers are available during normal Electron resolution. This conclusion is based on composition inspection, not a new container integration test.

## Verification

All commands ran to completion; logs are in `.ptah/tmp/`.

- `npx jest --config libs/backend/review-github/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/review-github/src/lib/github-review.adapter.spec.ts libs/backend/review-github/src/lib/github-review-status.adapter.spec.ts libs/backend/review-github/src/lib/github-review-publication.adapter.spec.ts` — PASS: 3 suites, 73 tests, 0 failed.
- `npx tsc --noEmit --project libs/backend/review-github/tsconfig.lib.json` — PASS, 0 errors.
- `npx tsc --noEmit --project libs/backend/review-github/tsconfig.spec.json` — PASS, 0 errors.
- `npx eslint libs/backend/review-github/src/lib/github-review.error.ts libs/backend/review-github/src/lib/github-review.adapter.ts libs/backend/review-github/src/lib/github-review.adapter.spec.ts libs/backend/review-github/src/lib/github-review-status.adapter.ts libs/backend/review-github/src/lib/github-review-status.adapter.spec.ts libs/backend/review-github/src/lib/github-review-publication.adapter.ts libs/backend/review-github/src/lib/github-review-publication.adapter.spec.ts` — PASS, exit 0; Nx module-boundary rule skipped because no cached project graph was available (seven notices).

## Decisions

- Apply GraphQL retries to current calls: both call sites are read-only queries; per-call opt-in is an alternative if future mutations are introduced. Reversible.
- Inject the status logger as an optional final constructor parameter: preserves direct callers while production DI supplies it; a required constructor argument would require changing callers. Reversible.
- Use ES Error options for cause: supported by the configured TypeScript library and both type checks. A readonly field is an alternative. Reversible.
- Restrict reported codes and names to 1–80 ASCII letters, digits and underscores: prevents unsafe strings entering logs. Alternative unrestricted strings could leak secrets. Reversible.

No clarification needed. Token and tool-call counts unavailable.
