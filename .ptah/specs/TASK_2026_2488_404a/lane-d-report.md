# Batch D · Usage summary validation

## Evidence

The December 14 Electron log contains 23 spendSummary failure entries. The supplied Zod trace identifies facts[3].modelId. In ~/.ptah/state/sessions.sqlite, opened with mode=ro&immutable=1, I grouped session_usage_turns by model, provider and producer after testing the old ASCII allowlist and length bound. The only rejected value in the database snapshot was `<synthetic>`, with 24 Anthropic transcript-replay rows dated December 12–16 UTC. Eight occurred on December 14 in PtahCode worktrees. No database changes were made.

This is a confirmed incompatible value and the strongest ledger candidate. The log omits the value and the failed request's exact row set. The immutable snapshot excludes pending WAL changes and live readers can contribute additional IDs, so the historical index cannot be proven. Bracketed variants are a separate reproducible contract gap.

SessionStatsRepository.writeEventRows (session-stats-repository.ts lines 328 and 408) canonicalizes then stores the model string. canonicalUsageModelId (usage-attribution.ts lines 43–45) only rewrites one Grok alias. ClaudeLedgerSource.scanRoot (claude-ledger.source.ts line 159) also forwards r.model directly. The original fact projection passed these strings to final validation.

## Why the error arrives near 24 seconds

analytics-rpc.handlers.ts lines 41 and 105–126 arm a 24,000 ms abort timer and await summarize immediately. Earlier completion or failure clears the timer. The service starts concurrent readers, processes ledger groups, then awaits and folds source results. Abort can stop collection with partial data. UsageSummarySchema.parse still validates accumulated facts after sorting. Ledger top sessions also have an earlier individual parse. The trace points to the service's final fact validation, before the handler's second parse. The 24,081.6 ms sample fits collection using the budget plus final processing. The trace cannot isolate a particular slow reader. No scan or deadline changes were made.

## Decisions

- Keep provider, source and session validation strict. Use a separate 160-character model pattern for facts and top sessions. The SDK stream transformer documents [1m]. agent-message-rpc.handlers.ts lines 35–43 documents opus[1m], claude-opus-4@1m and Gemini 3.1 Pro (High), supporting brackets, @, internal spaces and parentheses. No verified plus example surfaced, so plus remains outside the allowlist.
- Preserve counts and costs by grouping rejected models under UNATTRIBUTED_MODEL_ID instead of deleting rows or permitting angle brackets. Invalid providers use UNKNOWN_USAGE_PROVIDER_ID. Invalid contribution sources use the planned reader ID. Omit invalid session identifiers from rankings while retaining facts. Warn once per summary without logging raw invalid values. Live pricing and deduplication see original IDs. Ledger valuation is unchanged.
- These output choices are reversible without a migration. Distinct malformed IDs can share one bucket and an invalid session can leave fewer ranked sessions. The ID guard does not suppress validation failures for unrelated fields. Future supported ID shapes can extend the model pattern.

## Files

- libs/shared/src/lib/types/rpc/rpc-analytics.types.ts
- libs/shared/src/lib/types/rpc/rpc-analytics.types.spec.ts
- libs/backend/usage-analytics/src/lib/usage-summary.service.ts
- libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts
- .ptah/specs/TASK_2026_2488_404a/lane-d-report.md

## Verification

Ptah diagnostics on the four TypeScript files returned zero errors and warnings. Focused commands ran serially under the repository's verify.mjs --exec lock. All exited 0.

- 31 tests passed — `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/types/rpc/rpc-analytics.types.spec.ts`
- 92 tests passed — `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts`
- Lint passed — `npx eslint libs/shared/src/lib/types/rpc/rpc-analytics.types.ts libs/shared/src/lib/types/rpc/rpc-analytics.types.spec.ts libs/backend/usage-analytics/src/lib/usage-summary.service.ts libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts`
- Shared type check passed — `npx tsc --noEmit --project libs/shared/tsconfig.lib.json`
- Usage analytics type check passed — `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json`

Regression coverage includes strict non-model IDs, rejected markup and length bounds, ledger facts and rankings with [1m] and <synthetic>, warning frequency, and unchanged live pricing inputs. No full application replay was run.
