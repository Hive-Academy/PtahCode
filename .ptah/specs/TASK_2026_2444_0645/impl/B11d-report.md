# B11d usage summaries by Codex account

## Changes

- `usage-source.types.ts:17–18` adds the optional `UsageContribution.accountRef` field. It is an opaque, non-secret reference. An omitted value means `ambient`.
- `usage-summary.service.ts:395–401` uses source, account, and contribution key for report deduplication. A JSON tuple preserves field boundaries when an identifier contains a colon.
- `usage-summary.service.ts:534–547` adds the account to the lookup cache key and passes it to the five-argument `hasWorkspaceCodexRun` call. Both paths use `ambient` when the reference is absent.
- `usage-summary.service.spec.ts:569–609` adds four cases. The existing legacy overlap test at `:307–334` still uses contributions without an account reference.

## Electron root handoff

`apps/ptah-electron/src/activation/usage-import-start.ts:82–95` copies the roots array into the worker init payload and passes the payload factory to the client. This preserves the `root`, `accountRef`, and `routeFingerprint` fields on each record. The runtime stores root records and exposes them through the holder at `usage-import-worker-runtime.ts:107–108,152–154`. `apps/ptah-electron/src/usage-import/usage-import-worker-composition.ts:67–77` returns the holder's `codexRoots` directly from `ReconciliationSources.listCodexRoots`. Both Electron handoffs preserve the records, so no source or spec changes were needed in Electron.

## Test cases

- Named accounts share a thread ID. The summary counts the live ledger turn for A once and keeps B's fallback usage.
- Ambient B has a live ledger turn. Ambient A owns the legacy scope and supplies no account reference. The summary counts B's ledger turn once and keeps A's fallback usage. This covers G-4 and AC-43.
- The same G-4 and AC-43 case uses an explicit `ambient` reference for A.
- Equal contribution keys in two named accounts both count. Repeated entries for the same account count once. Explicit and omitted `ambient` references share the same deduplication scope.

The overlap cases send repeated contributions for both accounts. Each verifies exactly one repository lookup per reference with the shared thread ID.

## Open items

- **Ledger model lookup.** `usage-summary.service.ts:205–237` collects native thread IDs into one set. `sources/codex.source.ts:40–65,73–81` searches a single home and caches models by thread ID. `usage-summary-status.ts:200–203` uses that same thread ID to apply model evidence. Two accounts with the same ID can receive the same model attribution and pricing. The valuation query projects the native ID at `persistence-sqlite/src/lib/session-store/workspace-usage-queries.ts:89–95` and has no account reference. Account-aware valuation requires a separate change.
- **Fallback session grouping.** `usage-summary.service.ts:414–440,497` groups fallback sessions and their models by source and session ID. If both accounts contribute the same thread ID, their usage facts count both contributions, but their session count and top-session row combine them. This remains open under the B11d scope.
- **Separate batches.** B11b owns the collector fields and account-scoped keys. B11i owns persistence adapters. B11j owns the thread-only ledger overlap and demotion paths listed in D-20.

## Verification commands

The Jest selector includes the four specs that name `UsageContribution` or `hasWorkspaceCodexRun` and five specs that use the related `SessionUsageContribution` type. The repository lock ran each Jest, TypeScript, and ESLint command below as `node scripts/verify.mjs --exec --task b11d-<name> -- <command>`, one check at a time. The two Jest runs used the same test paths.

```bash
npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts \
  libs/backend/usage-analytics/src/lib/review-lane-spend.spec.ts \
  libs/backend/usage-analytics/src/lib/sources/cold-start-budget.spec.ts \
  libs/backend/usage-analytics/src/lib/usage-pricing.service.spec.ts \
  libs/backend/usage-analytics/src/lib/collectors/antigravity-transcript.collector.spec.ts \
  libs/backend/usage-analytics/src/lib/collectors/grok-updates.collector.spec.ts \
  libs/backend/usage-analytics/src/lib/collectors/kimi-wire.collector.spec.ts \
  libs/backend/usage-analytics/src/lib/collectors/opencode-db.collector.spec.ts \
  libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-runtime.spec.ts

npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json

npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.spec.json

npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json

npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json

npx eslint \
  libs/backend/usage-analytics/src/lib/usage-summary.service.ts \
  libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts \
  libs/backend/usage-analytics/src/lib/usage-source.types.ts

npx prettier --check \
  libs/backend/usage-analytics/src/lib/usage-summary.service.ts \
  libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts \
  libs/backend/usage-analytics/src/lib/usage-source.types.ts
```

## Verification results

Logs are in `.ptah/tmp/b11d-*.log`.

| Check | Result |
| --- | --- |
| Jest, first run | Exit 1. 8 suites passed and 1 failed to compile. All 126 tests that ran passed. The mock was corrected to accept both repository call signatures. |
| Jest, retry | Exit 0. 9 suites and 201 tests passed. 0 failures. |
| TypeScript, usage-analytics library | Exit 0. 0 errors. |
| TypeScript, usage-analytics specs | Exit 0. 0 errors. |
| TypeScript, Electron app | Exit 0. 0 errors. |
| TypeScript, cli-engine library | Exit 0. 0 errors. |
| ESLint | Exit 0. 3 files passed. 0 errors and 0 warnings. |
| Prettier | Exit 1. 0 files passed and 3 were flagged. Each file contains pre-existing formatting differences. The patch avoids whole-file reformatting. |

Electron Jest was outside the requested checks because the Electron files needed no edits. No workspace-wide or runtime checks ran.
