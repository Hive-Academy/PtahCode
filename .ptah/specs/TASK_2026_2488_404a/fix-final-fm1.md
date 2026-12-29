# F-m1 regression coverage

Added two Jest tests in `libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts`. No service defect surfaced. Production code is unchanged.

- Same-day `<synthetic>` and `<error>` rows produce one `UNATTRIBUTED_MODEL_ID` fact. It preserves 6 uncached input, 9 output, 14 cache read and 17 cache write tokens. Both cost fields total $3.75. The summary passes `UsageSummarySchema`.
- An invalid session ID drops out of the rankings while its usage fact remains. A valid session stays ranked. Both the retained fact and the ranked session use `UNKNOWN_USAGE_PROVIDER_ID` for invalid providers.
- Each summary emits exactly one warning, `[UsageAnalytics] Invalid usage id replaced`.

## Verification

All three focused commands exited 0 under the repository lock.

- `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts` passed 94 tests, 0 failures. Existing pricing tests logged missing pricing for `openai-codex/gpt-5`.
- `npx eslint libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts` passed.
- `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json` passed.
- Ptah diagnostics reported zero errors and warnings.

## Decisions

The first run surfaced a second warning from an unstubbed repository identity lookup. The fixture now returns an empty identity list so both cases check the full warning count. Filtering warnings by message would hide unexpected calls. This test-only stub is reversible.
