# Round 9 Codex attribution fixes

## R9-1 — Cold lookup

- `libs/backend/usage-analytics/src/lib/sources/codex.source.ts:29` walks the dated sessions directories and matches requested native IDs against rollout filenames before opening any body. The lookup runs independently of the full Codex spend parser and its cache.
- `libs/backend/usage-analytics/src/lib/sources/codex.source.ts:134` streams matching heads in 16 KiB chunks with a 256 KiB cap. It verifies `session_meta.payload.id` and uses model evidence from `session_meta` or `turn_context`. It stops after the first chunk that yields both, checking complete records already read for conflicting evidence. The walk still reconciles conflicts across matching rollout files.
- `libs/backend/usage-analytics/src/lib/sources/codex.source.ts:25` holds a process-lifetime cache on the singleton analytics service's Codex source, capped at 20,000 confirmed IDs. Missing and ambiguous results are retried. A cancelled walk does not populate the cache.
- `libs/backend/usage-analytics/src/lib/usage-summary.service.ts:21` gives model attribution up to 5 seconds. The independent source reads retain their 10-second budget. The lookup uses the combined parent RPC and model deadline at lines 71 and 159, and passes that signal to each head stream.
- Attribution is based on head evidence. A model first recorded beyond 256 KiB remains unattributed, and model changes later in the rollout are outside this lookup. Confirmed cache entries are reused until eviction or process exit.

## Unreadable rollouts

- `libs/backend/usage-analytics/src/lib/sources/codex.source.ts:46` catches a failure opening or reading a matching file and continues with the models already accepted. An unreadable ID stays eligible for a retry. Directory errors propagate to the existing valuation error handler, while a missing directory is treated as an absent session store or day (`libs/backend/usage-analytics/src/lib/sources/codex.source.ts:169`).

## Tests

- `libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts:39` verifies cold attribution within the 5-second signal using 512 unrelated rollouts and a 128 MiB matching rollout. It checks the matching file was the only body opened, that the reader stopped before the byte cap, and that a second lookup reused the cached model.
- `libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts:61` injects a stream read error for one match, verifies another match survives, and checks the failed ID is retried.
- `libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts:83` verifies the 256 KiB cap and checks that missing evidence is retried. Line 98 verifies a directory walk failure still propagates.
- `libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts:675` updates the existing deadline test to trigger the 5-second model budget and verifies that known-model pricing survives.

## Focused verification

```powershell
npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts libs/backend/usage-analytics/src/lib/usage-pricing.service.spec.ts
npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json
npx eslint libs/backend/usage-analytics/src/lib/sources/codex.source.ts libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts libs/backend/usage-analytics/src/lib/usage-summary.service.ts libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts
```

| Check | Result |
|---|---|
| Jest | 3 suites passed, 67 tests passed, 0 failed |
| TypeScript | Exit 0, 0 errors |
| ESLint | Exit 0, 0 errors, 1 existing warning at `usage-summary.service.ts:279` for `sourceAborted` |

Verification used synthetic fixtures. Live Electron cold-start latency was not remeasured.

## Round 9 changed files

- `libs/backend/usage-analytics/src/lib/sources/codex.source.ts`
- `libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts`
- `libs/backend/usage-analytics/src/lib/usage-summary.service.ts`
- `libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts`
- `.ptah/specs/TASK_2026_2401_881a/fix-round-9-report.md`
