# Lane A report

Implementation and regression coverage completed. Final check results are recorded below.

## Changes

- `libs/backend/review-core/src/lib/review-orchestrator.service.ts:117`: pass a plain identity to both GitHub thread-sync calls and `syncFindingResolution`. The discovery settings path also normalizes at line 211; `pollAndRecord` already normalizes input at line 90. Guard failures use stage `other` (line 241), with a restored previous stage after successful checks. `getPull` retries only transient GitHub failures up to three times, using abortable one- and three-second delays (line 340). Error logging includes only an allowlisted cause code/name (line 315).
- `libs/backend/review-core/src/lib/review-failure.ts:23`: map GitHubReviewError codes before lane fallbacks; preserve non-GitHub classification.
- `libs/backend/review-core/src/lib/review-orchestrator.service.spec.ts:106`: strict identity and guard regression tests.
- `libs/backend/review-core/src/lib/review-failure.spec.ts:28`: GitHub mappings in lanes and context and non-GitHub lane fallback cases.
- No changes to `review-failure-retry.ts`; its existing policy is sufficient. Lane B owns the separately modified review-github files.

## Tests added

- `passes strict repository identities during thread sync`
- `retries a transient network error and continues on the second pull`
- `exhausts three transient %s errors and records the last failure` (timeout and HTTP 503)
- `does not retry non-transient %s` (rate-limit, authentication, permission, HTTP 404)
- `stops retrying when aborted during backoff`
- `records a guard failure after triage as other`
- `restores the lanes stage after a successful guard`
- `logs only a safe cause code: %s` (safe and unsafe strings)
- `classifies GitHub %s before lane failures` (eight codes in both lanes and context)
- `keeps non-GitHub lane classification for %s` (failed, timeout, unavailable)

The sync test detects the original bug by construction: the original `repo` was the full settings row, containing `enabled`, `dryRun`, and `publicationPaused`, and the strict schema in the fake rejects those keys. Since sync catches that error, the expected review and persistence calls and changed count would be absent. This is reasoning from the original expression; no files were reverted. The abort case checks no further requests, no failure saved, and no release: shutdown retains the internally partial attempt for resume.

## Retry policy and UI finding (3c)

- `libs/backend/review-core/src/lib/review-failure-retry.ts:7` declares only `diff-too-large` non-retryable. `persistence/sqlite-review.repository.ts:241` increments automatic-head failure count on failed release, sets eligibility after 10 minutes, 30 minutes, then two hours (lines 249–253), and forces count to at least three with no eligibility for non-retryable codes (lines 254–260). `enqueue` at line 203 and `claimNext` at line 218 stop automatic retries once count reaches three; manual claims bypass that gate. Thus the third automatic failure stops automatic retries even though the third release records a two-hour timestamp. A newly eligible/changed head has separate behavior in enqueue.
- `persistence/review-query.repository.ts:91` returns saved stage, code, and message, and derives `automaticRetriesStopped` solely from count >= 3 (line 93). `libs/backend/review-contracts/src/lib/review-run.schema.ts:43` defines the allowed codes and retry shape.
- `libs/frontend/review-runs-ui/src/lib/components/review-run-detail.component.ts:35` displays stage, message and code, so the visible text changes to `other` and `github-http`. The list component at `review-runs-list.component.ts:61` displays stage and message, so its stage changes to `other`. Detail lines 38–39 and list lines 65–68 choose `Automatic retries stopped` or `Retry after` from the derived retry state, not failure code/stage. Moving unknown/lane-failed/lane-timeout to github-http therefore does not worsen retry cadence or change the retry-label decision. The visible failure message stays the sanitized error message.
- `libs/backend/review-core/src/lib/stages/lens-stage.runner.ts:26` retries lane result reason strings; this is a separate stage-result mechanism, not persisted failure-code or guard handling. `lanes/review-lane.runner.ts:238` creates those reason strings. Neither changes with this classifier.
- Search covered `libs/backend`, `libs/frontend/review-runs-ui`, `apps/ptah-electron`, and `libs/shared` for failure_code, failureCode, automaticRetriesStopped, NON_RETRYABLE_REVIEW_FAILURE_CODES, next_eligible_at, lane-failed, lane-timeout, and the retry labels. Other hits were schemas/migrations/tests or unrelated subsystems; no additional review failure retry decisions were found. The latter two paths had no matches.

## Decisions

- Preserve the original thrown error and temporarily set the failure stage around guards, restoring the prior value after success; wrapping errors was an alternative. This protects error classification and is reversible.
- Use an abortable timer and fake timers in tests instead of an injected clock. This keeps the change local and is reversible.
- Retain three guard attempts as explicitly requested; see latency note below. Discovery normalizes identities too, to enforce the same boundary consistently; reversible.

## Notes for reviewer

Lane B's current adapter has up to three HTTP attempts, a 15-second deadline per request, at most two timeout events, and up to 0.5 seconds total adapter backoff. Three guard calls can therefore take nearly 3 × (45 + 0.5) + 4 = 140.5 seconds if slow requests nearly reach their deadlines before retryable errors; repeated actual timeouts alone take about 3 × (30 + 0.2) + 4 = 94.6 seconds. These are approximate and assume the underlying fetch honors abort, excluding scheduling and token lookup. Three guard attempts meet the requested resilience; given the long combined ceiling, I recommend considering two guard attempts after operational timing data, rather than changing the explicit requirement here. Guard checks abort between requests and during its backoff; an already running getPull is not passed the signal by this change.

## Verification


- `npx jest --config libs/backend/review-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/review-core/src/lib/review-orchestrator.service.spec.ts libs/backend/review-core/src/lib/review-failure.spec.ts` — PASS, 2 suites passed, 79 tests passed, 0 failed. Log: `.ptah/tmp/lane-a-jest-final2.log`.
- `npx tsc --noEmit --project libs/backend/review-core/tsconfig.lib.json` — PASS, exit 0, 0 errors. Log: `.ptah/tmp/lane-a-tsc-lib-final2.log`.
- `npx tsc --noEmit --project libs/backend/review-core/tsconfig.spec.json` — PASS, exit 0, 0 errors. Log: `.ptah/tmp/lane-a-tsc-spec-final2.log`.
- `npx eslint libs/backend/review-core/src/lib/review-orchestrator.service.ts libs/backend/review-core/src/lib/review-orchestrator.service.spec.ts libs/backend/review-core/src/lib/review-failure.ts libs/backend/review-core/src/lib/review-failure.spec.ts` — PASS, exit 0, 0 errors, 1 pre-existing unused `_saveError` warning. Log: `.ptah/tmp/lane-a-eslint-final2.log`.

No commits or pushes. Token usage is unavailable.
