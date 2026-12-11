# Backend review fixes

## Grok disk deduplication and session identity

Grok disk usage is suppressed when a billable, token-bearing ledger turn in the authorized workspace and summary period covers the prompt timestamp. The SQL matches either `native_thread_id` or `session_id`. The summary caches the lookup by session and timestamp. Prompts dated by the file modification time remain eligible for disk reporting because that time cannot identify a turn.

- Changed `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts`, `libs/backend/usage-analytics/src/lib/usage-summary.service.ts`, `libs/backend/usage-analytics/src/lib/sources/grok.source.ts`, and `libs/backend/usage-analytics/src/lib/usage-source.types.ts`.
- `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts` checks both session identifiers, workspace and period boundaries, coverage, fractional timestamps, and tokenless rows. `libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts` runs a real Grok disk fixture and SQLite ledger. It counts the ledgered prompt once, retains the unledgered prompt in the same session, and retains a prompt whose file modification time falls inside the ledger coverage.

## S0011 cost basis

The in-place S0011 migration marks model-priced non-subscription rows as `estimated`, matching normal ledger writes. It retains the existing mappings for provider-reported and subscription costs and leaves null costs without a persisted basis.

- Changed `libs/backend/persistence-sqlite/src/lib/session-store/session-store-migrations.ts`.
- `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts` applies S0011 to a version 10 fixture and checks model-priced Claude and Codex rows alongside subscription, reported, and null-cost rows.

## Disabled Antigravity windows after restart

The quota ledger persists disabled windows with their observation source when supplied. Restore retains the disabled state even without exhaustion. It keeps exhaustion only while its reset is in the future and restores no synthetic usage or reset.

- Changed `libs/backend/auth-providers/src/lib/quota/plan-limit-ledger.persistence.ts`.
- `libs/backend/auth-providers/src/lib/quota/plan-limit-ledger.service.spec.ts` verifies a disabled reading supersedes a known-reset hit and retains its disabled state without usage, reset, or exhaustion after restart. It also verifies that a persisted disabled window survives the expiration of its exhaustion.

## Kimi and pricing degradation reporting

Added the requested audit markers. The Kimi reader now reports an unreadable or incomplete index explicitly as partial and continues using validated session state. The pricing fallback reports bundled or unavailable provenance on a catalog error.

- Changed `libs/backend/usage-analytics/src/lib/sources/kimi.source.ts` and `libs/backend/usage-analytics/src/lib/usage-pricing.service.ts`.
- `libs/backend/usage-analytics/src/lib/sources/kimi.source.spec.ts` verifies the partial reason and retention of valid state-backed usage. The existing pricing specs exercise catalog and bundled pricing.

## Focused checks

| Check | Findings | Passed | Failed |
| --- | --- | ---: | ---: |
| Usage Analytics Jest | Grok dedupe, Kimi and pricing | 4 suites, 80 tests | 0 |
| SQLite persistence Jest | Grok dedupe, S0011 | 1 suite, 63 tests | 0 |
| Auth Providers Jest | Disabled Antigravity windows | 1 suite, 75 tests | 0 |
| TypeScript `--noEmit` | All findings | 3 project checks | 0 |
| ESLint | All findings | 1 check across 12 changed TypeScript files | 0 |
| `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts` | Kimi and pricing | 1 check, 4,949 files scanned | 0 unsuppressed sites |
| `node scripts/check-home-paths.mjs --all` | Kimi and pricing | 1 check | 0 violations |

All nine commands exited zero. Jest ran with the corresponding project config, `--runInBand --coverage=false --runTestsByPath`, and the named specs plus the existing Grok source and usage pricing specs. The three TypeScript checks used each affected project's `tsconfig.spec.json` and reported zero diagnostics.

ESLint found zero errors and three existing warnings. They cover a non-null assertion in `plan-limit-ledger.service.spec.ts`, the file-length limit in `session-stats-repository.ts`, and an unused initial assignment to `sourceAborted` in `usage-summary.service.ts`. Jest emitted a Node module-loading warning for the Auth Providers Jest config and completed the suite successfully.
