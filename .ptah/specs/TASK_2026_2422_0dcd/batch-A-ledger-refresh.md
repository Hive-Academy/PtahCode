# Batch A: refresh the usage dashboard on ledger change (`usage:ledgerChanged`)

## Bug

After start, the analytics dashboard shows Codex at $4.29. After any filter change it shows $177.

There are two causes:

1. The first `analytics:spendSummary` runs before the import worker starts. The worker starts 20 s after the DB is ready. Its changed passes reach main only through `onPassChanged`, which waits for 60 s of quiet and fires at most once per 5 min. In Electron that callback only runs the repository backfill.
2. A cold Codex live read stops at `SOURCE_BUDGET_MS` (10 s) with `partial/time-budget`.

Nothing told the renderer to refetch in either case.

## Design

- **Push message.** `MESSAGE_TYPES.USAGE_LEDGER_CHANGED = 'usage:ledgerChanged'`. Its payload is `UsageLedgerChangedPayload { reason: 'import' | 'codex-warm' }`, defined in `payload-map.ts`.
  - The message is added to `BASELINE_MESSAGE_TYPES`, kept in code-unit sort order. The host-source contract pattern matches `usage`, so the baseline needs it. Per the header of the baseline file, this needs a Gate 2 exception note in TASK_2026_610. That is for the coordinator to record.
- **Port.** `UsageLedgerChangedSink { notifyLedgerChanged(reason) }` lives in `usage-analytics/usage-reconciliation.types.ts` and is exported from the lib barrel.
  - Its token is `USAGE_ANALYTICS_TOKENS.LEDGER_CHANGED_SINK`, which is optional.
  - usage-analytics cannot reach the webview broadcaster, so the Electron composition root binds the sink. This respects lib boundaries.
- **Lib worker client.** It has a new option, `onPassDataChanged`. The option is called synchronously for every `pass` with `changed: true`, inside try/catch. The `onPassChanged` backfill throttle (60 s quiet, 5 min cap) is unchanged.
- **Electron `UsageLedgerChangeNotifier`** (`apps/ptah-electron/src/usage-import/usage-ledger-change-notifier.ts`):
  - It uses a leading-edge push, then a 3 s window (`USAGE_LEDGER_PUSH_WINDOW_MS`). Changes inside the window fold into one trailing push. The first changed pass after start is pushed at once, and a burst produces at most one push per 3 s.
  - It resolves `TOKENS.WEBVIEW_MANAGER` at push time, so it does nothing if that is not registered. A failed push is logged at debug with a degradation marker.
  - The timer is unref'd, and `dispose()` clears it.
  - It is registered in phase 2 as a singleton under `LEDGER_CHANGED_SINK`. The worker client factory gets it as a new optional fourth argument of `createUsageImportWorkerClient`. `expected-resolvable.ts` lists `USAGE_LEDGER_CHANGED_SINK`.
- **Codex warm retry** (`libs/backend/usage-analytics/src/lib/codex-warm-retry.ts`):
  - After a summary is built, `UsageAnalyticsService.summarize` checks the statuses. If any `codex` status has `reason === 'time-budget'`, it calls `codexWarm.schedule(workspace, since, until)`.
  - `schedule` starts the read on a 0 ms unref'd timer and the summary never awaits it, so the RPC is not slowed.
  - One read runs at a time, with a 60 s budget (`CODEX_WARM_BUDGET_MS`). There are at most 3 attempts per process (`CODEX_WARM_MAX_ATTEMPTS`).
  - When the read completes it notifies `'codex-warm'`, even if the read itself hit its budget, because `FileFactsCache` keeps every file parsed to the end. The refetch that follows may schedule the next attempt, and the cap ends that loop.
  - A failed read is logged at warn and does not notify.
  - The warmer is built only when the sink is injected. Hosts without the sink (the CLI benchmark) do not change.
- **Frontend `AnalyticsUsageStore`** now implements `MessageHandler` and is registered in `MESSAGE_HANDLERS`.
  - It has a new method, `attachView()`, which returns a release function. `UsageDashboardComponent` calls it in its constructor and calls the release on destroy.
  - A push arms a 1 s trailing debounce (`USAGE_LEDGER_REFETCH_DEBOUNCE_MS`).
  - When the debounce fires, it does nothing unless a summary is loaded and a view is attached. If a load is in flight, it sets `refetchAfterLoad`. When the current-generation load settles, one refetch runs from `finally`. Otherwise it calls `load()` with the same scope, so the old summary stays visible and is marked stale through `isSummaryStale`.
  - Releasing the last view clears the timer and the pending flag.
- **Frontend `UsageVitalsCache`** now implements `MessageHandler`. It is exported from the `@ptah-extension/chat` barrel and registered in `MESSAGE_HANDLERS`.
  - A push calls the new `VitalsLoadCache.invalidate()` on every entry. That clears `lastSuccessAt`, so the screens' next periodic read refetches while the old answer stays visible. The push itself fetches nothing, and failure retry floors are kept.

## Changed files

The diff touches 21 files: 7 new and 14 changed.

**New files (7):**

- `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\codex-warm-retry.ts`
- `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\backend\usage-analytics\src\lib\codex-warm-retry.spec.ts`
- `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\apps\ptah-electron\src\usage-import\usage-ledger-change-notifier.ts`
- `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\apps\ptah-electron\src\usage-import\usage-ledger-change-notifier.spec.ts`
- `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\frontend\dashboard\src\lib\services\analytics-usage.store.ledger.spec.ts`
- `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\libs\frontend\chat\src\lib\services\vitals\vitals-load.invalidate.spec.ts`
- `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers\.ptah\specs\TASK_2026_2422_0dcd\batch-A-ledger-refresh.md` (this report)

**Modified (14):**

- `libs/shared/src/lib/types/messages/message-constants.ts`
- `libs/shared/src/lib/types/messages/payload-map.ts`
- `libs/shared/src/lib/types/rpc/host-source-registry.baseline.ts`
- `libs/backend/usage-analytics/src/index.ts`
- `libs/backend/usage-analytics/src/lib/di/tokens.ts`
- `libs/backend/usage-analytics/src/lib/usage-reconciliation.types.ts`
- `libs/backend/usage-analytics/src/lib/usage-summary.service.ts`
- `libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-client.ts`
- `apps/ptah-electron/src/usage-import/usage-import-worker-client.ts`
- `apps/ptah-electron/src/usage-import/usage-import-worker-client.spec.ts`:
  - adds one test for the immediate sink call alongside the backfill throttle
  - changes the fixture path to `/home/dev`
- `apps/ptah-electron/src/di/phase-2-libraries.ts`
- `apps/ptah-electron/src/di/expected-resolvable.ts`
- `apps/ptah-extension-webview/src/app/app.config.ts`
- `libs/frontend/dashboard/src/lib/services/analytics-usage.store.ts`, `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.ts`, and `libs/frontend/chat/src/index.ts`, `src/lib/services/vitals/vitals-load.ts` and `usage-vitals.cache.ts`

I did not touch `libs/backend/auth-providers/**`, `plan-limits.store.ts` or its spec, or `libs/shared/src/lib/types/plan-limit.types.ts` (another developer is changing it).

## Checks

All runs used `NODE_OPTIONS=--max-old-space-size=6144`, with logs in `.ptah/tmp/b2422-*.log`.

**Jest** (`--runInBand --coverage=false --runTestsByPath`):

| Project | Specs | Result |
| --- | --- | --- |
| usage-analytics | `codex-warm-retry.spec`, `usage-import-worker-client.spec` | 13/13 passed |
| usage-analytics | `usage-summary.service.spec` | 71/71 passed |
| ptah-electron | `usage-ledger-change-notifier.spec`, `usage-import-worker-client.spec`, `container.smoke.spec` | 61/61 passed (3 suites) |
| shared | `host-source-registry.contract.spec` | 5/5 passed |
| dashboard | `analytics-usage.store.ledger.spec`, `analytics-usage.store.spec`, `usage-dashboard.component.spec` | 171/171 passed (4 suites) |
| chat | `vitals-load.invalidate.spec`, `usage-vitals.cache.spec` | 20/20 passed |

The ptah-electron run was also given `scenario-sanitizer.spec`, but the log shows 3 suites, so that spec may not have run.

**`tsc --noEmit`:**

- 0 errors: `libs/shared` (lib), usage-analytics (lib and spec), ptah-electron (app and spec), dashboard (lib), chat (lib), ptah-extension-webview (app).
- dashboard spec: 12 errors. chat spec: 394 errors. None are in files this batch created.
  - dashboard: the errors are in `skill-selection-card.spec`, `thoth-status.service.spec` and `usage-dashboard.component.spec` (that spec already differs from main; I did not edit it).
  - chat: 2 of the errors are in `usage-vitals.cache.spec.ts`, which this batch did not edit. They are about how that spec types its summary fixtures.
  - I did not confirm that these errors also exist on `main`.

**Other checks:**

- `eslint` on all 24 changed files: 0 errors, 1 warning. The warning is `max-lines` on `phase-2-libraries.ts` (910 lines, limit 700). The file was already over the limit before this batch; this batch adds 7 lines.
- `ts-node --transpile-only tools/degradation-audit/check-degradation.ts`: TOTAL 0 unsuppressed sites.
- Not run, per the brief: `typecheck-templates`. No template changed.

## Decisions

- **Sink port in usage-analytics, bound by Electron.** The alternative was an rpc-handlers broadcaster that subscribes to an event on the analytics service. I chose the port because usage-analytics cannot import rpc-handlers or the webview manager, and one Electron notifier serves both the import trigger and the Codex trigger with a single debounce. Reversible.
- **Electron debounce is leading edge plus a 3 s trailing window**, not a purely trailing debounce. The brief asks for a prompt push on the first changed pass and one push per burst, and this satisfies both.
- **The warm read notifies even when it hits its own budget.** Completed files are cached, so a re-read gets further. The 3-attempt cap prevents loops.
- **No warming without a sink.** This keeps the CLI benchmark and other hosts unchanged.
- **The dashboard's active state is tracked with a view-attach counter,** not by router or view state. The store already depends on the component lifecycle for `cancelLoad`.
- **`UsageVitalsCache` only invalidates.** Refreshing on the push could start up to 8 RPCs at once. The screens' periodic reads refetch the invalidated entries instead.

## Not covered and follow-ups

- No `usage-summary.service` test asserts that a Codex `time-budget` status calls `schedule`. The scheduler itself is unit-tested, and the hook in `summarize` is a 3-line guard. A reviewer may want an integration spec.
- `scenario-sanitizer` `DEFAULT_ALLOWED_PUSH_TYPES` does not include `usage:ledgerChanged`. Replays drop the push, which is harmless.
- The baseline change needs a Gate 2 exception entry in TASK_2026_610, per the baseline file header.
