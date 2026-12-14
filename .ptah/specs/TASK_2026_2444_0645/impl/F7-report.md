# F7 report — one ledger snapshot for every Codex suppression input

Finding fixed: PR 1769 thread on `usage-summary.service.ts:134`, "Ledger totals and fallback
deduplication observe different writes". Specification: design note section 2.8.

Status: implemented and verified with focused checks. Nothing was committed or pushed.

## Changes

### `libs/backend/persistence-sqlite/src/lib/session-store/provider-turn-queries.ts`
- `:196-216`: new types `UsageDb`, `CodexLaneWindow`, `CodexThreadEvidence`
  (`checkpoint`, `laneWindows`, `replayCounts`) and `CodexOwnershipEvidence`
  (account reference, then native thread id, then evidence).
- `:221-247`: one shared SQL predicate for each Codex producer (checkpoint, lane, replay):
  joins, workspace, range and billable-row definition. The per-thread reads and the whole-range
  read use the same text, so they cannot drift apart.
- `:268`, `:297`, `:324`: synchronous bodies `readCodexReplayCounts`, `readCodexLaneWindows`
  and `readHasWorkspaceCodexRun`. The async `codexReplayCounts`, `codexLaneWindows` and
  `hasWorkspaceCodexRun` are now thin wrappers. They keep their signatures and their validation
  before the connection opens. An existing spec checks that validation.
- `:353` `readCodexOwnershipEvidence(db, workspace, from, until)`: synchronous. It reads, for the
  whole range, checkpoint membership (the same predicate as `hasWorkspaceCodexRun(..., false)`),
  every lane window and the replay timestamp multiplicities, in three grouped queries. A key that
  the per-thread reads can never match (an empty thread or an account longer than 128 characters)
  is skipped. It is not fatal.
- `usageTurnHighWater` (`:253`) and the `maxRowId` parameter stay, because
  `provider-turn-queries.spec.ts` (not in this write set) still tests them. The summary no longer
  calls them.

### `libs/backend/persistence-sqlite/src/lib/session-store/workspace-usage-queries.ts`
- `:105` `getWorkspaceUsageGroups` is now a thin async wrapper. It validates before
  `store.ready()`, as before.
- `:125` `readWorkspaceUsageGroups(db, ...)`: the synchronous query body, unchanged SQL.

### `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts`
- `:33` `WorkspaceUsageSnapshot { groups, codexThreads }`. The evidence types are re-exported
  from this module. `src/index.ts` is not in the write set, so the consumer derives the type
  from the method's return type.
- `:190` `readWorkspaceUsageSnapshot(workspaceKey, fromMs, untilMs, overrides?, filter?)`: it
  awaits `store.ready()` ONCE, outside the transaction. Then it runs `readWorkspaceUsageGroups`
  and `readCodexOwnershipEvidence` synchronously inside the transaction.
- `:204` `readInTransaction`: `BEGIN DEFERRED`, the synchronous reads, `COMMIT`. On any failure
  (including a failed `COMMIT`) it runs `ROLLBACK` and rethrows. The callback cannot await.
- `:298` `rollbackTransaction` has an optional `operation` label (default `'usage write'`), so a
  failed read rollback logs "usage read". Existing callers do not change.

### `libs/backend/usage-analytics/src/lib/usage-summary.service.ts`
- The `usageTurnHighWater()` read and `replayHighWater` are removed. `codexOwnership`
  (`:136`) holds the evidence from the snapshot.
- `:262`: the hourly slice loop is replaced by ONE `readWorkspaceUsageSnapshot` call for the whole
  range, with all overrides and the same `readFilter`. The group loop is unchanged. It still
  checks the abort signal on each row, and it now yields every 20 ms (`:264-298`), as the
  contribution loop does.
- The hourly override buckets (`byHour`, `LEDGER_SLICE_MS`) are removed (`:180`). The overrides
  join by row id and revision, so one list for the whole range gives the same groups.
  `addOverride` and `priceLedgerGrokTurns` lost their unused timestamp argument.
- `ledgerHoldsTurn` (`:542`, `:561`): a Codex row is matched against the snapshot's evidence
  (checkpoint, then lane windows, then a private copy of the replay counts that each matched event
  consumes). It falls back to the per-thread async reads only when there is no snapshot (the
  ledger read failed). This is the same as the earlier degraded path, which ran unbounded when the
  high-water read failed.
- Deadline and partial-result behavior are unchanged. If the budget is already aborted, the
  service runs no ledger SQL. An abort during or after the snapshot drops the rows, skips the
  count and ranking queries, and reports the ledger `partial` / `time-budget`. Later sources
  report `time-budget`. Pricing, model lookups and file reads stay outside the transaction.

## Tests added or changed

`session-stats-repository.spec.ts` (new `describe('readWorkspaceUsageSnapshot')`, `:1787`):
- `:1804`: groups equal `getWorkspaceUsageGroups`. The evidence equals the per-thread reads for
  each (account, thread), and for keys the snapshot does not hold. The test excludes another
  workspace, another account, a nonbillable row and a row out of range.
- `:1843`: `ready()` runs once, and `exec` receives exactly `BEGIN DEFERRED`, `COMMIT`. A failing
  read gives `BEGIN DEFERRED`, `ROLLBACK` and a rethrow, and the next snapshot succeeds.
- `:1878` (the snapshot proof): a WAL file database with a second connection. That connection
  writes right after the totals query and before the evidence queries, through the real write
  path. It writes (a) a later live checkpoint that demotes an EXISTING billable replay row in
  place, and (b) a new replay row. The snapshot shows the totals with the replay row and the
  evidence with that row only (`checkpoint: false`, no new row). A follow-up read proves the
  writes landed. Mutation check: when the `BEGIN DEFERRED`/`COMMIT` pair is removed, this test
  fails.
- The helpers `openTestStoreOn` and `adaptTestDatabase` were extracted from `openTestStore`.
  They give a second connection to the same file.

`usage-summary.service.spec.ts`:
- A stub snapshot (`stubSnapshot`, `stubCodexThread`, `:47-62`) answers the snapshot from the
  mocked group read plus explicit Codex evidence. Because of this, the existing stub-repository
  tests keep their assertions on `getWorkspaceUsageGroups`.
- New suite `one ledger state for the totals and the Codex fallback deduplication` (`:1499`), on a
  real SQLite repository:
  - `:1531`: a replay row stored after the first ledger read and before the snapshot. It enters
    the totals (40) AND suppresses its fallback event (Codex 0). The old high-water code
    double-counted this case.
  - `:1546`: a checkpoint written after the snapshot. The totals do not include it, so it
    suppresses nothing (the fallback counts 40). The next summary is consistent the other way.
  - `:1561` (the review case): an EXISTING replay row is made nonbillable by a LATER live checkpoint
    write. The totals hold the row (40) and the fallback is suppressed (0), so there is no double
    count. A row-limit approach gives 80 here. The next summary sees the demotion in both
    places (ledger 0, fallback 40).
  - Mutation check: when the service is forced back to the per-thread reads, `:1546` and `:1561`
    fail.
- `:657`: if the snapshot fails, the ledger is `unavailable`, and the per-thread fallback reads
  run as before.
- `:670`: the deadline behavior. An abort during the snapshot gives the ledger `partial` /
  `time-budget`, runs no count or ranking query, and gives Codex `time-budget`.
- `:688`: one snapshot call with the whole range, all overrides and the same filter as the other
  ledger reads.
- Changed: `:173` (title only: "snapshot" in place of "slices"), `:306` (fact cap with one
  whole-range read, plus a repeated key that still merges), `:331` and the Codex account, lane
  and replay tests (evidence now comes from the snapshot, and the per-thread reads must not run).
- `:1332`: the root-listing fixture no longer compiled. It now returns the shared
  `CodexRootListing` from `@ptah-extension/auth-providers-tokens`
  (`{ roots, coverage: 'complete' }`), as the brief directed.

## Commands and results (final run)

- `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/provider-turn-queries.spec.ts`
  gave `Test Suites: 2 passed, 2 total` and `Tests: 146 passed, 146 total`.
- `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts`
  gave `Test Suites: 1 passed, 1 total` and `Tests: 85 passed, 85 total`.
- `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json` exited 0 with 0 errors.
- `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.spec.json` exited 0 with 0 errors.
- `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json` exited 0 with 0 errors.
- `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.spec.json` exited 0 with 0 errors.
- `npx eslint <the 6 changed files>` exited 0. The only output was the usual "No cached
  ProjectGraph" notice for `@nx/enforce-module-boundaries`.
- `node scripts/check-home-paths.mjs <the 6 changed files>` exited 0.

## Expected transition errors (other lanes)

- At the first type check, `usage-analytics/tsconfig.lib.json` reported one error in another
  lane's file: `usage-reconciliation.service.ts(530,25): TS2488 Type 'CodexRootListing' must have a
  '[Symbol.iterator]()' method`. I did not touch it. It was gone at the final run, so the other
  lane has probably finished that change. There are no open errors now.

## Open items

- The snapshot holds every Codex thread's evidence for the range in memory (grouped rows, one per
  thread, account and timestamp). This is bounded by the ledger size of one workspace and range.
  It has no row cap, because a cap would make the deduplication guess. If a very large 90-day
  workspace shows a cost, a later change can restrict the evidence to the threads that the Codex
  disk reader returned. That reader would then have to finish before the snapshot.
- The session count, message count and top-session reads still run as separate reads after the
  snapshot. They are not suppression inputs and are outside this finding's scope.
- `usageTurnHighWater` and `codexReplayCounts(..., maxRowId)` no longer have a production caller.
  A remove-and-update of `provider-turn-queries.spec.ts` (not in this write set) can delete
  them later.
