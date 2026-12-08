# Implementation Plan Addendum: Usage Import Worker and Phase A Fixes (TASK_2026_2422_0dcd)

This addendum extends `implementation-plan.md` (components 1-11, Gate 2 APPROVED). Where the two
documents conflict, this addendum wins for the topics it covers: where the import runs, live-reader
gating, and the Phase A review fixes.

## Inputs and constraints

- Requirements used: `context.md`, `task-description.md`, `implementation-plan.md`, `decisions.md`
  (D16, D17), `batches.md` (header, Batches 1-16 COMPLETE), `review-phaseA-logic.md`,
  `review-phaseA-style.md`.
- User decision D17: the whole usage import runs in a worker, Claude/Codex plus the four new
  collectors. Import scans and ledger writes never run on the Electron main thread.
- Corrections applied: `implementation-plan.md` D-6 assumed that reconciliation timers already
  run in production. They do not (logic review finding 1). D-7 turned the live readers off
  whenever the store exists. Decision W6 below replaces that rule.
- Missing decision-critical input: none. One open question is listed at the end (W4, CLI scope).
  It does not block any batch.

## Codebase evidence

| Evidence | Location | Architectural implication |
| --- | --- | --- |
| Off-main SQLite work in this repo uses Electron `utilityProcess`, not `worker_threads`. The WAL worker resolves `process.parentPort` and throws when it is missing. | `libs/backend/persistence-sqlite/src/lib/wal-checkpoint/wal-checkpoint-worker.parent-port.ts:24-34` | The usage import worker is a utilityProcess. It loads its own better-sqlite3 that matches the Electron ABI. |
| The WAL worker entry imports the parent-port guard first, `require`s the better-sqlite3 external, then answers messages. | `wal-checkpoint/wal-checkpoint-worker.ts:14-36` | Copy this entry shape. |
| Electron-free libs declare a process port. The host implements the factory. | `wal-checkpoint/wal-checkpoint-worker.port.ts:10-21`; `apps/ptah-electron/src/services/platform/electron-wal-checkpoint-worker-factory.ts:18-26` | Put the port and client in the lib and the factory in the app. |
| A shared utilityProcess wrapper exists. | `apps/ptah-electron/src/services/platform/electron-utility-worker-process.ts:21-61` | Reuse it. Do not write a new fork wrapper. |
| The protocol is checked with zod on both sides, and nothing is cast across the boundary. | `wal-checkpoint/wal-checkpoint-worker-protocol.ts:13-50` | The import protocol follows the same rule. |
| The client handles kill on timeout, `exit`, a stale-worker guard, idempotent `dispose`, and an unref'd timer. | `wal-checkpoint/wal-checkpoint-worker-client.ts:33-171` (`:72`, `:98-103`, `:144-150`) | The import client copies this lifecycle. |
| The search worker has backoff (250 ms base, 30 s cap), `start()` prestart, a bounded async `dispose()` (2 s), and log forwarding. | `libs/backend/memory-curator/src/lib/search-worker.client.ts:69-70, :274, :284-300, :739`; `search-worker-log-forwarding.ts:9-30` | Copy the backoff, the prestart and the awaited dispose. The import worker forwards its logs the same way. |
| The search-worker bundle externalises `better-sqlite3`, `reflect-metadata` and `tsyringe`. | `apps/ptah-electron/project.json:177-196` | The import worker uses tsyringe-decorated classes, so it needs the same externals. |
| The `build-worker-host` bundle pulls barrel-heavy libs, with `vscode` aliased to the CLI shim and SDK externals. | `apps/ptah-electron/project.json:305-340` | This is the precedent for bundling barrels from agent-sdk and cli-agent-runtime into a standalone `.mjs`. |
| Every worker target is listed in `build.dependsOn` and in the `build-dev` commands. No packaging file names a worker. | `apps/ptah-electron/project.json:357-373, :396-415`; a grep for `wal-checkpoint-worker` finds only `project.json` and its tsconfig | Add a new target in the same 3 places. Packaging needs no change. |
| `libs/backend/worker-host` is the `ptah-worker serve/pair/grants` remote-machine CLI, tagged `scope:cli`. | `libs/backend/worker-host/src/lib/dispatch.ts:32`; `libs/backend/worker-host/project.json:6` | This confirms the brief's suspicion: do not use worker-host or worker-runtime. |
| The session store sets WAL and `busy_timeout = 5000`. Its own comment says Electron and the CLI already open the same file from 2 processes. | `libs/backend/persistence-sqlite/src/lib/session-store/session-store-database.ts:14-28` | A third connection (the worker) is supported by design. |
| `SessionStoreDatabase.ready()` opens the file and runs `SqliteMigrationRunner.applyAll`. A newer schema is refused. | `session-store-database.ts:44-75`; `libs/backend/persistence-sqlite/src/lib/migration-runner.ts:96` | The worker reuses `SessionStoreDatabase`. On a migrated file `applyAll` changes nothing. |
| `registerSessionStoreServices` builds the database but registers only repositories (`SessionStatsRepository` by class). | `libs/backend/persistence-sqlite/src/lib/session-store/register-session-store.ts:38-61` | Register `SessionStoreDatabase` by class too, so the host can await main-side migration and read `.path`. |
| The DB-backed repositories take only `{ ready() }`. | `session-stats-repository.ts:383-388`; `usage-cursor-repository.ts:176-180` | The worker builds `SessionStatsRepository` and `SqliteUsageCursorRepository` with `new`. |
| The service is transport-free. It takes collectors, sources, a cursor store and a logger. `start()` defers the first pass, and `requestRefresh()` does nothing until it has started. | `libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts:179-192, :198-207, :227-235` | The service runs unchanged inside the worker. The worker runtime calls `start()`. |
| Electron and the CLI bind the Claude/Codex collectors and the sources through host-only pieces: `ClaudeUsageSourceRegistry` (auth-providers profile roots) and the app file `claude-project-discovery.ts`. | `apps/ptah-electron/src/di/phase-2-libraries.ts:300-318`; `libs/backend/cli-engine/src/lib/container.ts:738-755`; `agent-sdk/src/lib/session-stats/usage-source-registry.ts:3` | Claude roots are resolved on main and sent to the worker as data. The worker composition lives in the app, so it can import `claude-project-discovery.ts`. |
| The Claude and Codex collectors depend only on the `IFileSystemProvider` type. | `agent-sdk/src/lib/session-stats/claude-jsonl-usage-collector.ts:4`; `cli-agent-runtime/.../codex-rollout-usage.reader.ts:30, :84, :107` | The worker passes an Electron-free file-system provider (see W1, Assumption A1). |
| Electron never starts the service. It stops it on `will-quit`. The guard spec pins that it is never started. | `apps/ptah-electron/src/di/container.ts:49-56, :64-71`; `apps/ptah-electron/src/main.ts:532`; `apps/ptah-electron/src/di/usage-reconciliation-composition.spec.ts:5-24` | The worker start goes in a new activation step. The guard spec is extended, not removed. |
| Off-main workers start right after migrations in boot-heavy-services and are disposed in shutdown before `SQLite close`. | `apps/ptah-electron/src/activation/boot-heavy-services.ts:285-289`; `wal-checkpoint-start.ts:20-40`; `search-worker-prestart.ts:21-33`; `shutdown.ts:349-363`; `boot-coordinator.ts:205-218, :265-267` | The import worker uses the same hooks. |
| The summary chooses its live sources once, in the constructor, from `statsRepository`. It reads import statuses only after the source reads have started. | `libs/backend/usage-analytics/src/lib/usage-summary.service.ts:52-62, :97-130, :131-132` | Gating needs the statuses read first, then a per-call source set. |
| Before this branch, live Grok and Kimi rows were deduplicated against the ledger with `findWorkspaceGrokTurn` and `hasWorkspaceKimiTurn`. | `git show 0d34f742fb:libs/backend/usage-analytics/src/lib/usage-summary.service.ts:326-358` | Gating (W6) brings these calls back, so they are not dead code. |
| Write-time demotion keeps `billable` set for both write orders. | `session-stats-repository.ts:688-763` | The Claude/Codex import dedupe holds (W5). |
| The read path applies a correlated `EXISTS` with an OR of 4 branches and the CASE canonical provider on both sides. | `session-stats-repository.ts:64-90` | Finding L3. Indexes already exist: `idx_session_usage_native_thread`, `idx_session_usage_codex_run` and `(session_id, occurred_at_ms)` (`session-store-migrations.ts:162, :192, :71`). |
| CLI teardown stops only the repository backfill. | `libs/backend/cli-engine/src/lib/bootstrap/shutdown-host-runtime.ts:80-109` | The CLI needs no change under W4. |

## Decisions

### W1. Worker mechanism: an Electron utilityProcess, copied from the WAL checkpoint worker

- Requirement: D17. No import scan or ledger write runs on the main thread.
- Chosen approach: a long-lived utilityProcess `usage-import-worker.mjs`. It is forked through
  `ElectronUtilityWorkerProcess` by a new `ElectronUsageImportWorkerFactory`, which implements a
  lib-owned `IUsageImportWorkerProcessFactory` port. The pieces copy the WAL worker split:
  `*.port.ts`, `*-protocol.ts` (zod), `*-runtime.ts` (transport-free), `*-client.ts` (host side)
  and an entry file whose first import is the parent-port guard.
- Lifecycle extras come from the search worker: `start()` prestart, exponential respawn
  backoff, and a bounded awaited `dispose()`.
- Where the code lives:
  - Port, protocol, runtime and client go in `libs/backend/usage-analytics/src/lib/import-worker/`.
    The usage-analytics lib stays Electron-free, as persistence-sqlite does for the WAL worker.
  - The entry and its composition go in `apps/ptah-electron/src/usage-import/`. This differs from
    the WAL and search workers, whose entries are lib files. The reason is that the composition
    needs pieces from 3 libs (agent-sdk, cli-agent-runtime, persistence-sqlite) plus the app file
    `claude-project-discovery.ts`. Only the composition root may depend on all of them, and
    putting the entry in a lib would add lib-to-lib edges that do not exist today.
- Rejected alternatives:
  - `node:worker_threads`. The repo's SQLite workers are all utilityProcess. In a thread, a
    better-sqlite3 crash kills the main process. A thread also shares the V8 heap limit and the
    Electron process, so the 2254 risk (main-process stalls) is only partly removed.
  - Reusing the search worker. It is read-only by contract (`search-worker.ts:6-9`), and the
    import must write.
  - `libs/backend/worker-host` / `worker-runtime`. This is the remote-machine worker CLI
    (`dispatch.ts:32`), not an in-app helper.
- Assumptions:
  - A1: `ElectronFileSystemProvider` (`libs/backend/platform-electron/src/implementations/electron-file-system-provider.ts:9-11` imports only `fs`, `fs/promises` and `path` at the top) can be imported without loading `electron`.
    - Check: `usage-import-worker-composition.spec.ts` mocks `electron` as a module that throws
      on load, then imports the composition.
    - If the check fails, the composition imports `CliFileSystemProvider` from `platform-cli`
      instead (`libs/backend/platform-cli/src/implementations/cli-file-system-provider.ts`).
      Never write a third implementation.
  - A2: the bundle needs the `build-worker-host` externals plus `electron`, `reflect-metadata`
    and `tsyringe`, and the `vscode` alias to `libs/backend/cli-engine/src/lib/shims/vscode-shim.ts`.
    `UsageReconciliationService` imports `TOKENS` from vscode-core at runtime
    (`usage-reconciliation.service.ts:4`).
    - Check: the PR's CI `build` (the local build is forbidden). After CI passes, read the bundle
      size from the build artifact log.
- Effect on existing code: `UsageReconciliationService` keeps its API. It stays registered in
  the main container (`expected-resolvable.ts:181`), but the main container never starts it.

### W2. Process boundaries

- Runs inside the worker:
  - `SessionStoreDatabase(dbPath, forwardingLogger)`;
  - `SessionStatsRepository`;
  - `SqliteUsageCursorRepository`, which is the cursor store, does the ledger writes through
    `commit()` → `SessionStatsRepository.recordEvent` and writes the import status;
  - the Claude and Codex collectors;
  - `createImportCollectors()`;
  - a `ReconciliationSources` object;
  - `UsageReconciliationService`.
- `SqliteSessionUsageSink` is not used in the worker. Cursor commits already go through
  `recordEvent`, where write-time demotion runs (`session-stats-repository.ts:549-562, :688-763`).
- Connection: `SessionStoreDatabase` opens its own better-sqlite3 handle. It applies the same
  pragmas as main: WAL, `busy_timeout = 5000`, `synchronous = NORMAL`.
- Migrations: the host forks the worker only after `await sessionStoreDatabase.ready()` on main
  has resolved. That call is the main connection's open-and-migrate.
  - The worker's own `applyAll` then changes nothing. Its downgrade guard (`migration-runner.ts:96`)
    turns a schema mismatch into `init-failed`, so the worker never migrates concurrently.
  - To make the database awaitable, `registerSessionStoreServices` also registers
    `SessionStoreDatabase` by class, next to `SessionStatsRepository`
    (`register-session-store.ts:61`).
- Main to worker messages (zod):
  - `init { dbPath, claudeRoots[], codexRoots[] }`;
  - `roots { claudeRoots[], codexRoots[] }`, sent when the host's root lists change;
  - `refresh`, which maps to `service.requestRefresh()` and keeps its 60 s throttle;
  - `shutdown`.
- Worker to main messages:
  - `ready`;
  - `init-failed { message }`;
  - `pass { changed: boolean, durationMs }`, used for observability only;
  - `log { level, message, context? }`, using the `forwardWorkerLog` shape;
  - `stopped`.
- Status and progress: the main thread learns import state only by reading `usage_import_status`.
  The summary already does this (`usage-summary.service.ts:131-132`). No progress is pushed to the
  renderer.
- Write-lock contention: a main-thread writer waits up to `busy_timeout` while the worker holds
  the write lock. That wait is synchronous on main.
  - The worker's longest transaction is one `commit()` (one collector chunk, at most 1 MiB of
    input). The runtime times every `commit` and sends a `log` warn when one takes more than
    100 ms.
  - WAL checkpoint inside a commit (Revision 1):
    - `SessionStoreDatabase` leaves `wal_autocheckpoint` at its default of 1000 pages, so a
      checkpoint can run inside a worker `COMMIT` while the write lock is held.
    - The WAL checkpoint worker serves only `ptah.sqlite`.
    - Decision:
      - Right after `ready()`, the worker composition runs `PRAGMA wal_autocheckpoint = 0` on
        its own connection. This is per connection, so the main connection is unchanged. The
        pragma text comes from `wal-checkpoint/wal-autocheckpoint-pragma.ts`.
      - The runtime runs `PRAGMA wal_checkpoint(PASSIVE)` after each pass, outside any
        transaction. PASSIVE never waits for and never blocks writers.
      - Worker commits then never include a checkpoint, and the passive checkpoints keep the WAL
        short, so the main connection's own auto-checkpoints stay cheap.
      - On `shutdown`, the connection close runs SQLite's normal close checkpoint.
  - Assumption A3: a worker commit of one chunk, including per-event demotion
    (`session-stats-repository.ts:688-763`), takes less than 100 ms against a ledger of about
    100k rows.
    - Check: a new opt-in perf spec, `usage-import-commit.perf.spec.ts`, following the
      `*.perf.spec.ts` precedent `electron-state-storage-large-profile.perf.spec.ts`.
      - It seeds 100k mixed live and replay rows: Claude, Codex and the 4 import providers, with
        native ids that collide with the chunk.
      - It commits a 1 MiB Claude chunk and a 1 MiB Codex chunk through
        `SqliteUsageCursorRepository.commit`, with `wal_autocheckpoint = 0`, and reports p50 and
        p95 over 10 runs.
      - Engine: `node:sqlite`, because the repo's session-store specs use it
        (`session-stats-repository.spec.ts:1`) and the installed better-sqlite3 targets the
        Electron ABI. This differs from the reviewer's request for better-sqlite3; the reason is
        given here. The SQL, the pragmas and the SQLite engine family are the same.
      - The production slow-commit warn line is the real-ABI measurement.
    - Byte budget rule: if p95 at 1 MiB is above 50 ms, the Batch 20 executor lowers
      `BYTE_BUDGET` (`usage-reconciliation.service.ts:99`) to 256 KiB for every collector and
      records the measured numbers in the batch report.
    - Do not split transactions, because the cursor and its events must commit together.

### W3. Lifecycle

- Start:
  - A new `apps/ptah-electron/src/activation/usage-import-start.ts` is called in
    `boot-heavy-services.ts` right after the WAL scheduler start (`:287-289`).
  - It first awaits `SESSION_STORE_GATE.whenReady()` (the legacy copy-forward) and
    `SessionStoreDatabase.ready()`. Then it arms one unref'd 20 s timer, `USAGE_IMPORT_START_DELAY_MS`,
    so the fork and the first scan never compete with boot I/O.
  - After that it calls `client.start()`.
  - The returned handle is stored in `refs.usageImportWorker`.
- Clean stop:
  - `shutdown.ts` calls `refs.usageImportWorker?.dispose()` in the same half as the WAL and search
    workers (`:349-363`), before `SQLite close`.
  - `dispose()` posts `shutdown`. The worker calls `service.stop()` and `db.close()`, then exits.
  - The client awaits the exit for at most 2 s (`exitWaitMs`, as `search-worker.client.ts:112`)
    and then kills the process.
  - A kill during a transaction is safe: SQLite rolls back, and the cursor and its events are
    atomic.
  - `ElectronDIContainer.stopUsageReconciliation()` (`main.ts:532`) stays for the backfill
    service.
- Crash and restart:
  - The client respawns on `exit` or `init-failed` with backoff: 5 s base, doubling, 10 min cap.
  - A worker that stays `ready` for 10 min resets the failure count.
  - After 5 consecutive failures inside one hour, the client stops respawning and its health
    becomes `failed`.
  - Health values are `starting | running | backing-off | failed | stopped`, exposed through the
    new port `UsageImportHealth.getImportHealth()`.
- What the user sees (Revision 1: health no longer switches modes):
  - A worker in `backing-off` or `failed` changes no provider's mode.
    - A provider that has caught up stays in ledger mode, and the W6 live tail covers the time
      since its last pass.
    - A provider that never caught up stays in live mode.
  - The import statuses add a degraded note with the path-free reason "Background usage import
    is not running; newer usage is read live". This is derived at read time, so the main thread
    writes nothing for it.
  - An `init-failed` message is logged at warn on the host.
- Repository identity for imported rows (Revision 1, review finding 4):
  - Before 2254 the backfill ran as the service's `afterPass` (`usage-reconciliation.service.ts:259`).
    The worker does not run the backfill, because the backfill needs git probes and the main
    container's resolver.
  - Decision: `UsageImportWorkerClient` takes an `onPassChanged` callback.
    - `usage-import-start.ts` wires it to `RepositoryIdentityBackfillService.runOnce()`
      (`repository-identity-backfill.service.ts:81`), debounced 30 s, on main.
    - It runs at most once per 30 s, and only after a `pass` message with `changed: true`.
    - `runOnce` is single-flight already. The hourly schedule (`:63-71`) stays as the safety net.
  - Accepted deferral: one backfill run reads and writes pages of 200 rows and runs git probes on
    main.
    - This is the same main-thread cost the hourly backfill already has today, and 2254 kept it.
    - After a first large import, the first debounced run may page through many rows. Pages
      yield between statements, so no single statement is long. The cost is total time, not one
      block.
    - Moving the DB half of the backfill into the worker is recorded as a follow-up task.
      Repository identity resolution needs the main container's git resolver, so it is not part
      of this task.
- Bundling:
  - New target `build-usage-import-worker` in `apps/ptah-electron/project.json`, cloned from
    `build-search-worker` (`:177-196`), with the A2 externals and alias.
  - New `apps/ptah-electron/tsconfig.usage-import-worker.json`, cloned from
    `tsconfig.wal-checkpoint-worker.json`.
  - Revision 1 (review finding 3): the target name `build-usage-import-worker` is added in 6
    places:
    - `build.dependsOn` (`project.json:357-373`);
    - `test.dependsOn` (`project.json:569` onward). The Electron `test` target then builds the
      bundle before the specs that read the outputs;
    - the `build-dev` commands (`:396-415`);
    - the `serve:watch` commands (`:501` onward);
    - `EXPECTED_ESM_TARGETS` (`apps/ptah-electron/src/config/esm-bundle-gate.spec.ts:153`);
    - `OWN_PROJECT_BUILD_TARGETS` (`esm-bundle-gate.spec.ts:248`).
  - The gate spec checks that the discovered ESM targets equal this list exactly, and that each
    name is wired into these places. Its bare-run self-test for `-worker` targets also proves the
    guard's fail-fast error text.
  - Entry import order (review finding 5): the parent-port guard is first, then
    `import 'reflect-metadata'` (as at `search-worker.ts:12-14`), then everything else.
    `UsageReconciliationService` and the repositories are tsyringe-decorated, and the search-worker
    banner does not inject the polyfill.
  - The factory path is `path.join(dirnameGlobal ?? ~/.ptah, 'usage-import-worker.mjs')`, as at
    `phase-2-libraries.ts:542-549`.

### W4. CLI host (cli-engine): no import there; live readers stay on until caught up

- Chosen approach: cli-engine keeps not starting the import (`container.ts:738-755` unchanged
  apart from comments). It gets correct numbers through W6:
  - Without caught-up rows, its live Grok and Kimi readers stay on.
  - The CLI and Electron share `~/.ptah/state/sessions.sqlite` (`session-store-database.ts:22-27`),
    so rows that Electron's worker imported are used by the CLI once their status is `caught-up`.
  - `UsageImportHealth` is unbound in the CLI, which the summary treats as `stopped`. Health
    only adds notes; it never picks the mode (W6, Revision 1). Freshness comes from the
    persisted `lastPassAtMs` through the live tail.
- Rationale:
  - The CLI is the benchmark and lane host, and repo rules require it to keep working.
  - An in-process import would put synchronous SQLite writes on the event loop that serves the
    CLI's JSON-RPC and agent streams. That is the same hazard 2254 removed.
  - A CLI worker would need a second process transport (`child_process.fork` plus a bundle).
    No retained CLI requirement asks for that.
- Rejected alternatives:
  - In-process with yields: the writes are still synchronous on the RPC loop.
  - The same worker through `child_process.fork`: a second transport and a second bundle for no
    stated requirement.
- Effect (Revision 1, review finding 2):
  - A CLI-only user sees the following for Grok, Kimi and OpenCode:
    - For a provider that Electron never caught up: full live-reader totals, as before this
      branch.
    - For a provider that Electron did catch up: the ledger up to that provider's
      `lastPassAtMs`, plus a live tail read from `lastPassAtMs − 10 min` up to now (W6). Usage
      after Electron's last run is therefore not lost.
    - When `lastPassAtMs` is more than 24 h old, the status adds a `stale` note ("Imported
      through <date>; newer usage read live").
  - Antigravity has no live reader. In the CLI it shows ledger rows only: live lane rows plus
    whatever Electron imported. Its stale note names the gap.
  - This is the open question at the end.

### W5. Claude/Codex reconciliation is back, and dedupe against live rows holds

- Turning on the Claude/Codex collectors brings back the historical capture that TASK_2254 had
  stopped. Duplicates are ruled out at write time and at read time:
  - Write time: `writeEventInTransaction` demotes a replay row that a live row owns, and demotes
    in the other direction too (`session-stats-repository.ts:688-763`).
  - Read time: Claude `sdk-owner` rows match by `session_id`. Codex checkpoint and `cli-lane`
    rows match by `native_thread_id` or `run_id`. Both are covered by the `billableAnalyticsUsageSql`
    branches (`:64-90`), which W7 keeps logically identical.
- The logic review confirmed this: "Dedupe order: replay-first and live-first use the same
  ownership predicate" (`review-phaseA-logic.md:87`).
- New requirement: the worker runtime spec includes 2 fixtures.
  - Claude: a Claude JSONL turn that is already recorded live by `sdk-owner`. Expected: 0 extra
    billable rows.
  - Codex: a Codex rollout whose thread has a `codex-checkpoint` row. Expected: 0 extra billable
    rows.
- Volume: Claude history can be large. The pass budgets (16 files, 4 MiB, 2 s continuation)
  keep the worker cooperative. Time to catch up does not affect the main thread.

### W6. Live-reader gating per provider (Serious findings L2 and addendum review 1-2; revised)

- Inputs per provider p in `{grok, kimi-cli, opencode}`:
  - the persisted `usage_import_status` row: `caughtUpAtMs`, `lastPassAtMs`, `state`;
  - the optional health value.
  The health value is only used for notes.
- The mode depends on whether the provider has ever caught up, not on its current state:
  - **Live mode**: `caughtUpAtMs IS NULL`. The provider has never completed a cycle.
    - The live reader reads the whole window.
    - The provider's replay rows are excluded from every ledger aggregate.
    - Live reader rows are deduplicated against live ledger rows with the base-commit checks
      (`findWorkspaceGrokTurn` / `hasWorkspaceKimiTurn`, base `:326-358`).
    - OpenCode has no per-turn check here (base behaviour), because its replay rows are
      excluded.
  - **Ledger mode with a live tail**: `caughtUpAtMs IS NOT NULL`. This holds whatever the
    current `state` is (`caught-up`, `importing`, `error`), and whatever the health is.
    - All of the provider's ledger rows (replay and live) count for the whole window.
    - The live reader also runs, but only for the tail
      `[max(since, lastPassAtMs − TAIL_OVERLAP_MS), until)`, with `TAIL_OVERLAP_MS = 10 min`.
    - Each tail row is kept only if no billable ledger row of the provider (live **or**
      replay) has the same native session id and turn time.
    - The tail is skipped when `now − lastPassAtMs < TAIL_SKIP_MS`, with
      `TAIL_SKIP_MS = 2 min`. The worker writes `lastPassAtMs` at the end of every pass (see
      the heartbeat below), so a running worker keeps the tail empty or tiny.
- Why this is sound:
  - **No drop after a catch-up.** `recordImportError` sets only `state` and `lastError`
    (`usage-reconciliation.service.ts:451`), and the patch semantics keep omitted fields. So
    `caughtUpAtMs` survives an `error` (addendum review finding 1). A locked OpenCode DB, a worker
    crash or a backoff never turns months of imported rows off.
  - **No silent undercount.** Whenever the import may be behind, the tail adds turns newer than
    the last pass. That covers the CLI with no worker, Electron's 20 s start delay, a failed
    worker and a closed desktop app (addendum review finding 2).
  - **No double count.**
    - The tail check matches both live and replay rows. Replay rows of these providers carry the
      native session id (`sessionId = runId = nativeThreadId`, `session-stats-repository.ts:40-46`).
    - The 10 min overlap only re-reads turns that the check then drops.
    - Antigravity has no dated live reader (`cli-session.source.ts:1-20`). It stays ledger-only
      and gets the stale note only.
- Turn-identity check (repository, component 3):
  - `findWorkspaceGrokTurn` and `hasWorkspaceKimiTurn` get a `match: 'live' | 'any'` argument.
    `'any'` drops the `source = 'live'` restriction.
  - A new `hasWorkspaceOpenCodeTurn(workspaceKey, sessionId, timestampMs, fromMs, untilMs)`
    matches on `native_thread_id` + `occurred_at_ms`, using `idx_session_usage_native_thread`.
  - Assumption A4: for the same source record, the live source and the import collector produce
    the same `(native session id, timestampMs)`.
    - Check: in Batch 22b, one spec per provider feeds one fixture file through `GrokSource` and
      `GrokUpdatesCollector`, `KimiSource` and `KimiWireCollector`, and `OpenCodeSource` and
      `OpenCodeDbCollector`, and asserts that the pairs are equal.
    - If a pair differs, that provider's check falls back to session id plus a ±1 s window.
      Record the reason in the batch report.
- Heartbeat (component 4):
  - At the end of every pass, the service writes `lastPassAtMs = now` for every import collector
    whose `caughtUpAtMs` is set. This is one small UPSERT per provider, in the worker.
  - Today only status changes write `lastPassAtMs` (`:427, :451, :470, :473`).
- Notes (path-free, derived at read time; no main-thread writes), added to the provider's
  `UsageSourceStatus.reason`:
  - Live mode: "Import in progress; showing live totals".
  - `error` after a catch-up: "Import retrying; imported totals shown, newer usage read live".
  - Health `backing-off` or `failed`: "Background usage import is not running; newer usage read
    live".
  - `lastPassAtMs` older than 24 h: "Imported through <ISO date>; newer usage read live". This is
    the `stale` note, and it is the only one Antigravity gets.
- Ordering change: `summarize` reads the import statuses (one indexed read) before it starts the
  source reads. Each source reads its own `[since', until)` window. This needs no source change,
  because sources already take `since` and `until` (`usage-summary.service.ts:118`).
- Repository change: the analytics read methods get an optional filter,
  `{ excludeReplayProviders?: readonly string[] }`, used only for live-mode providers. It is
  implemented once as `t.source = 'replay' AND t.provider_id IN (SELECT value FROM json_each(?))`,
  bound to the provider's stored aliases from `ALIAS_GROUPS`. The methods are:
  - `getWorkspaceUsageGroups`;
  - `getWorkspaceTopSessions`;
  - `getWorkspaceSessionCount`;
  - `getWorkspaceMessageCount`;
  - `getAnalyticsValuationRows`;
  - `getRepositoryUsageTotals`;
  - `getRepositoryWorktreeTotals`.
- Rejected alternatives:
  - Gating on the current `state` and on health (Revision 0). A transient error throws away a
    complete ledger, so totals drop.
  - Trusting `caught-up` with no freshness check. The CLI and the time after launch undercount
    silently.
  - A `stale` note only, with no tail. The numbers would still be low.

### W7. The overlap query cost on the main thread (Serious finding L3)

- Chosen approach: rewrite `overlappingLiveUsageSql` as 4 separate `EXISTS` subqueries joined
  by `OR`, one per ownership branch.
  - Each branch's equality (`live.native_thread_id = ?`, `live.run_id = ?`, `live.session_id = ?`)
    leads, so SQLite can use the existing indexes (`session-store-migrations.ts:71, :162, :192`).
  - The canonical-provider CASE moves after the indexed equality, as a residual filter.
- Verification: an `EXPLAIN QUERY PLAN` spec asserts `SEARCH live USING INDEX` for each branch.
  A 100k-row fixture spec asserts that the summary query plan has no `SCAN live`. Wall-clock
  timing is not asserted, because it is flaky.
- Rejected alternatives:
  - Rely on `billable` alone. The code comment at `:87` says historical alias pairs can both be
    billable. A one-time repair would be a heavy migration on main at open, which conflicts with
    D17.
  - A new stored `dedupe_owner` column. It needs a migration plus a backfill on main, with the
    same objection.
- No new migration is needed.

### W8. Composition guard

- `usage-reconciliation-composition.spec.ts` keeps its current assertions: no
  `usageReconciliationService.start(` and no `setAfterPass` in either container.
- It adds these assertions:
  - `apps/ptah-electron/src/activation/usage-import-start.ts` does not contain
    `UsageReconciliationService` or `.start(` on that service. It does reference
    `USAGE_IMPORT_WORKER_CLIENT` / `UsageImportWorkerClient`.
  - `boot-heavy-services.ts` calls `startUsageImportAfterMigrations`.
  - `shutdown.ts` contains `usageImportWorker?.dispose()` before the `SQLite close` label.
  - The CLI `container.ts` still has no import start.

## Component specifications

### 1. Import-status contract (single schema)

- Purpose: one definition of the import-status row (finding S3).
- Responsibilities:
  - Hold `UsageImportState`, `UsageImportStatus`, `UsageImportStatusPatch`,
    `importStateSchema`, `importStatusRowSchema` and `importStatusPatchSchema`.
  - `usage-cursor-repository.ts` and `session-stats-repository.ts` import them.
  - usage-analytics replaces `ReconciliationImportState`, `ReconciliationImportStatus` and
    `ReconciliationImportStatusPatch` (`usage-reconciliation.service.ts:44-66`) with type imports
    from the `@ptah-extension/persistence-sqlite` barrel. This edge already exists
    (`usage-summary.service.ts:4`).
- Verified contracts: `usage-cursor-repository.ts:3-60` (types and schemas);
  `review-phaseA-style.md:24-30`.
- Failure behaviour: none new. A row that fails the schema throws, as it does today.
- Verification seam: `usage-cursor-repository.spec.ts` and `session-stats-repository.spec.ts`
  (import status read), unchanged in behaviour. `tsc` proves there is a single source.
- Files:
  - CREATE `libs/backend/persistence-sqlite/src/lib/session-store/usage-import-status.ts`.
  - MODIFY `usage-cursor-repository.ts`, `persistence-sqlite/src/index.ts`.
  - MODIFY `libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts`, which moves
    its ports and tokens out (component 2).

### 2. Reconciliation ports and tokens module

- Purpose: separate the ports and tokens from the 533-line service (finding M6). The worker
  client and the summary then depend on a port, not on the service file.
- Responsibilities:
  - Move `ReconciliationCursor`, `CollectResult`, `ReconciliationCollector`, `ImportCollector`,
    `ReconciliationCursorStore`, `ReconciliationSources`, `UsageReconciliationRefresh`,
    `USAGE_RECONCILIATION_TOKENS` to `usage-reconciliation.types.ts`.
  - Add `UsageImportHealth` and the token `USAGE_RECONCILIATION_TOKENS.IMPORT_HEALTH =
    Symbol.for('UsageReconciliationImportHealth')`.
  - The service re-exports them, so the barrel is unchanged. No new `vscode-core` import.
- Verified contracts: `usage-reconciliation.service.ts:7-97`; `usage-summary.service.ts:15`.
- Failure behaviour: not applicable.
- Verification seam: the existing service and summary specs compile and pass.
- Files:
  - CREATE `libs/backend/usage-analytics/src/lib/usage-reconciliation.types.ts`.
  - MODIFY `usage-reconciliation.service.ts`.

### 3. Session stats repository split and query rewrite

- Purpose: make the file smaller (finding S2), fix the read cost (finding L3) and add the
  gating filter (W6).
- Responsibilities:
  - `usage-analytics-sql.ts`: `canonicalProviderSql`, `ALIAS_GROUPS`, `nativeIdOwnsReplaySql`,
    `insideLiveCoverageSql`, the rewritten `overlappingLiveUsageSql` (W7),
    `billableAnalyticsUsageSql` and the new `replayExclusionSql`.
  - `repository-usage-queries.ts`: `getRepositoryUsageTotals`, `getRepositoryWorktreeTotals`,
    `REPOSITORY_WORKTREE_LIMIT` and the `RepositoryWorktree*` types.
  - `provider-turn-queries.ts`: `findWorkspaceGrokTurn`, `hasWorkspaceKimiTurn`,
    `getGrokReplayCostEvidence` and the `GrokReplayCost*` / `WorkspaceGrokTurnMatch` types.
    Revision 1 adds:
    - a `match: 'live' | 'any'` argument on the Grok and Kimi turn checks, used by the W6 tail
      check;
    - a new `hasWorkspaceOpenCodeTurn`, with a delegate on the repository.
  - `SessionStatsRepository` keeps thin delegating methods, so the public API and the barrel
    exports are unchanged.
  - The 7 analytics read methods accept `{ excludeReplayProviders }`.
- Verified contracts: `session-stats-repository.ts:64-90, :447-528, :1042-1155, :1228-1264`.
- Dependencies: the new modules depend on `SqliteDatabase` and zod only. They do not import back
  into the repository, so there is no cycle.
- Failure behaviour: unchanged. Validation errors throw before the SQL runs.
- Quality: `session-stats-repository.ts` drops below the 700-line `max-lines` limit.
- Verification seam:
  - `usage-analytics-sql.spec.ts` (new): runs `EXPLAIN QUERY PLAN` on a real in-memory DB with
    the session-store migrations applied. Each branch is a `SEARCH ... USING INDEX`. The replay
    exclusion drops only the named providers' replay rows.
  - `session-stats-repository.spec.ts` (Revision 1): `match: 'any'` finds a replay row, while
    `'live'` does not. `hasWorkspaceOpenCodeTurn` hits and misses.
  - The existing `session-stats-repository.spec.ts` dedupe and totals cases still pass unchanged.
- Files:
  - CREATE `libs/backend/persistence-sqlite/src/lib/session-store/usage-analytics-sql.ts`,
    `repository-usage-queries.ts`, `provider-turn-queries.ts` and `usage-analytics-sql.spec.ts`.
  - MODIFY `session-stats-repository.ts` and `session-stats-repository.spec.ts`. The spec blocks
    for the moved methods stay, and they now test the delegates.

### 4. Reconciliation service fixes

- Purpose: fix the scheduler-level findings L5, L9, L10 and L15 (the service part), plus
  M5, M7, m9 and m12.
- Responsibilities:
  - L5: in `scan()` (`:282-289`), catch a failure of the `JSON.parse` / `keySchema.parse`, log a
    warn with a `degradation-audit:` comment, `saveDiscoveryKey(null)` and begin a new cycle.
  - L9: track errors per `(collector, file)` in this cycle. A successful read of every file that
    errored earlier clears the collector's `error` and sets it to `importing`. A stored `error`
    on resume is cleared by the first successful file read of that collector.
  - L10: keep the malformed and skipped counts in memory for each cycle. Write them as absolutes
    in `completeCycle`, and reset them in `beginCycle`. Losing a cycle's counts after a crash is
    acceptable, because the counts are diagnostics.
  - L15: charge `nextOffset - startOffset` (or `consumedBytes`) instead of `max(0, delta)` (`:423`).
  - Heartbeat (W6, Revision 1): at the end of each pass, write `lastPassAtMs = now` for every
    import collector whose stored `caughtUpAtMs` is set. Leave `state` and `caughtUpAtMs` as
    they are.
  - Keep `caughtUpAtMs` on error writes. `recordImportError` (`:451`) already omits it. A spec
    pins this, because W6 depends on it.
  - A3 byte budget: apply the `BYTE_BUDGET` rule from W2 once the perf spec has run.
  - m9: move `IMPORT_STATUS_PROVIDER_IDS`, `ImportCollectorId` and `ImportProviderId` into
    `collectors/import-collector-ids.ts`. `collectors/index.ts` only re-exports, and stops
    exporting `SourceUnreadableError`, `readJsonlChunk`, `MAX_JSONL_LINE_BYTES` and the chunk types.
  - M5: export `createImportCollectors`, `ImportCollectorId` and `IMPORT_STATUS_PROVIDER_IDS`
    from the lib barrel. The worker composition needs them.
  - M7 and m12:
    - Doc comment on `createImportCollectors`: the collectors are dependency-free by design and
      built with `new` so the worker can compose them without DI. The order is a persisted
      contract (`FIRST_IMPORT_INDEX`, the discovery key `source` index), and reordering
      invalidates stored keys, which L5 now recovers from.
    - Fix the `ReconciliationImportStatus` "structural copy" comment, which goes away with
      component 1.
- Verified contracts: `usage-reconciliation.service.ts:282-289, :357-406, :423`;
  `di/registration.ts:19-35`; `collectors/index.ts:1-21`.
- Failure behaviour: a corrupt key starts a fresh cycle and no longer wedges. A transient error
  heals within one pass.
- Verification seam: new cases in `usage-reconciliation.service.spec.ts`:
  - a corrupt key, and a key whose `source` is >= the collector count;
  - error then success in the same cycle;
  - a resumed stored error;
  - a re-read that does not inflate the counts;
  - a reset charged against the budget;
  - a heartbeat that advances `lastPassAtMs` but keeps `caughtUpAtMs`;
  - `caught-up` → `error` keeps `caughtUpAtMs`.
- A3 perf spec: `usage-import-commit.perf.spec.ts` lives in persistence-sqlite and is placed in
  Batch 18b.
- Files: MODIFY `usage-reconciliation.service.ts`, `usage-reconciliation.service.spec.ts`,
  `collectors/index.ts`, `di/registration.ts` and `src/index.ts`; CREATE
  `collectors/import-collector-ids.ts`. All are under `libs/backend/usage-analytics/src/`.

### 5. JSONL reader, Kimi and Antigravity collector fixes

- Purpose: fix findings L4, L6, L12, L13 and L15 (the reader part).
- Responsibilities:
  - L4 (Kimi and Antigravity): when the workspace or session cannot be resolved, return
    `{ events: [], next: <cursor unchanged>, more: false }`.
    - Once the unresolved line's file `mtime` is more than 1 h old, count it as `skipped` and
      advance.
    - Age comes from the file mtime, because the collectors are stateless across passes.
  - L6 (Kimi): `wholeTurnsEnd` returns the start of an open turn. When the open turn starts at
    offset 0 of the chunk and the chunk is full, the collector re-reads with the turn as the
    whole budget, up to `MAX_JSONL_LINE_BYTES`-style cap of 4 MiB. Beyond that cap it counts the
    turn as skipped and advances past it.
  - L12 (reader): the fingerprint adds a SHA-1 of the 4 KiB window that ends at `cursor.offset`,
    and checks `size >= offset`. A mismatch resets the cursor to 0.
  - L13 (Antigravity): a missing `input_tokens` or `output_tokens` becomes `null`, not 0.
  - L15 (reader): report `startOffset` so the service can charge a reset re-read.
- Verified contracts: `jsonl-chunk-reader.ts:42-48, :84-130`; `kimi-wire.collector.ts:59-93`;
  `antigravity-transcript.collector.ts:75-78, :140-142`.
- Failure behaviour: no lost rows on late resolution. A rewritten prefix is re-imported, and
  replay upserts by event key make the re-import idempotent.
- Verification seam: one spec case per finding in the 3 collector or reader specs.
- Files: MODIFY under `libs/backend/usage-analytics/src/lib/collectors/`:
  `jsonl-chunk-reader.ts`, `jsonl-chunk-reader.spec.ts`, `kimi-wire.collector.ts`,
  `kimi-wire.collector.spec.ts`, `antigravity-transcript.collector.ts` and
  `antigravity-transcript.collector.spec.ts`.

### 6. OpenCode collector fixes, the Antigravity map spec and the path-key twin

- Purpose: fix findings L7, L8, M4 and m11 (the map spec).
- Responsibilities:
  - L7: when the settled prefix is blocked by an open message, the collector keeps paging past
    it.
    - `byteOffset` stays at the open message's rowid.
    - `lastEventKey` stores the scan high-water rowid, which is where the next page starts.
    - The open message's range is re-read once it completes or is more than 1 h old.
    - Upserts are idempotent by message id.
  - L8: the fingerprint becomes `MAX(rowid)` plus the id of the row at the cursor. A missing
    cursor row, or `MAX(rowid) < cursor`, resets the cursor.
  - M4:
    - `workspaceMatches` in `sources/file-facts.ts:56` is routed through `worktreePathKey` (from
      the persistence-sqlite barrel). The POSIX case is kept and Windows is folded, which
      matches the ledger key.
    - A new table-driven spec runs the same inputs through `worktreePathKey` and through
      `SELECT ${worktreePathKeySql('x')}` on SQLite, and asserts that they are equal. Non-ASCII
      Windows paths are listed as a known, documented difference.
  - m11: add a direct `antigravity-workspace-map.spec.ts`.
  - Also register `SessionStoreDatabase` by class in `register-session-store.ts` (W2). This file
    goes in this batch only because of the file cap; it has no logical link to the rest.
- Verified contracts: `opencode-db.collector.ts:107-114, :150-155`; `worktree-path-key.ts:11-26`;
  `register-session-store.ts:61`.
- Failure behaviour: OpenCode lock failures still raise `SourceUnreadableError`, and the cursor
  does not move.
- Verification seam:
  - the OpenCode spec: more than 500 rows after an open message; a deleted oldest session; rowid
    reuse;
  - the parity spec;
  - the map spec;
  - `register-session-store` covered by the smoke spec (expected-resolvable entry added in
    component 10).
- Files:
  - MODIFY `libs/backend/usage-analytics/src/lib/collectors/opencode-db.collector.ts`,
    `opencode-db.collector.spec.ts` and `libs/backend/usage-analytics/src/lib/sources/file-facts.ts`.
  - CREATE `libs/backend/usage-analytics/src/lib/collectors/antigravity-workspace-map.spec.ts`.
  - CREATE `libs/backend/persistence-sqlite/src/lib/session-store/worktree-path-key.parity.spec.ts`.
  - MODIFY `libs/backend/persistence-sqlite/src/lib/session-store/register-session-store.ts`.

### 7. Import worker port, protocol, runtime and client (lib side)

- Purpose: the transport-free worker logic and the host client (W1-W3).
- Responsibilities:
  - `usage-import-worker.port.ts`: `IUsageImportWorkerProcess` (`postMessage`, `on('message')`,
    `on('exit')`, `kill`) and `IUsageImportWorkerProcessFactory.spawn()`. These are identical in
    shape to `wal-checkpoint-worker.port.ts:10-21`.
  - `usage-import-worker-protocol.ts`: zod schemas for the W2 messages. Root lists are arrays of
    absolute paths, at most 64 entries, each at most 4096 characters. `dbPath` is non-empty.
  - `usage-import-worker-runtime.ts`: `UsageImportWorkerRuntime({ post, compose })`.
    - On `init` it calls `compose(dbPath, roots, logger)`, which returns `{ service, close }`.
      It then calls `service.start()` and posts `ready`.
    - On `refresh` it calls `requestRefresh()`. On `roots` it swaps the roots holder.
    - On `shutdown` it calls `service.stop()`, then `close()`, then posts `stopped`.
    - It never throws. Errors are posted as `log` or `init-failed`.
    - It wraps the cursor store's `commit` to time it and warn when a commit takes more than
      100 ms (A3).
    - After each pass it runs `PRAGMA wal_checkpoint(PASSIVE)` outside any transaction (W2,
      Revision 1). It then posts `pass { changed, durationMs }`.
  - `usage-import-worker-client.ts`: `UsageImportWorkerClient`, which implements
    `UsageReconciliationTrigger` (`enqueue` does nothing), `UsageReconciliationRefresh` and
    `UsageImportHealth`.
    - `start(init: () => Promise<InitPayload>)`.
    - `requestRefresh()`, which posts `refresh` only while running, at most once per 60 s. It
      also re-sends roots when they change, checked at most every 10 min.
    - The backoff and failure cap from W3.
    - `dispose(): Promise<void>` with a 2 s bounded exit.
    - It is constructed with `(factory, logger, options?)`. The `options` include
      `onPassChanged?: () => void`. The client calls it, debounced 30 s, after a `pass` message
      with `changed: true` (W3, Revision 1). The debounce timer is unref'd and is cleared in
      `dispose()`.
- Dependencies: usage-analytics internals and platform-core types. It does not depend on
  `electron` or `vscode-core` values. The logger type is a local `Pick`-style interface.
- Failure behaviour: listed in the failure-modes table below.
- Verification seam:
  - Runtime spec: a fake `compose` with an in-memory store; the message sequences; a malformed
    message gives a `log` and no throw; W5's 2 dedupe fixtures use a real migrated in-memory DB
    and real collectors on temporary files.
  - Client spec: a fake factory and fake timers. Covers backoff growth, the cap, `failed` after
    5 failures, a reset after 10 min ready, dispose bounding, stale-worker messages being
    ignored, and refresh throttling. Revision 1 adds:
    - `onPassChanged` is debounced;
    - it is not called for `changed: false`;
    - it is cancelled by `dispose`.
  - The runtime spec also asserts that the passive checkpoint runs after each pass and never
    inside a commit.
- Files: CREATE under `libs/backend/usage-analytics/src/lib/import-worker/`:
  `usage-import-worker.port.ts`, `usage-import-worker-protocol.ts`,
  `usage-import-worker-runtime.ts`, `usage-import-worker-client.ts`,
  `usage-import-worker-runtime.spec.ts` and `usage-import-worker-client.spec.ts`.

### 8. Summary gating and size

- Purpose: W6, plus finding m8.
- Responsibilities:
  - `usage-source-gating.ts`: `planProviderReads(statuses, health, since, until, now)` returns,
    per provider, either:
    - `{ mode: 'live', since }`, or
    - `{ mode: 'ledger', tail: { since } | null, notes }`, following the W6 rules.
    It also returns the `excludeReplayProviders` list, which holds live-mode providers only. The
    function is pure, with no I/O.
  - `usage-summary-status.ts`: move `importedProviderStatuses`, `importedProviderStatus`, the
    status mapping, `coversGrokTurn` and the valuation helpers out of the service (`:592-740`).
    Add the W6 note texts.
  - `usage-summary.service.ts`:
    - read the statuses first, plan the reads, then start the sources, each with its own window;
    - pass the filter to the repository reads;
    - restore the Grok and Kimi live dedupe calls:
      - live mode uses `match: 'live'`;
      - tail rows use `match: 'any'`, and OpenCode tail rows use `hasWorkspaceOpenCodeTurn`;
    - remove `sourceAborted = false` (`:341`, `no-useless-assignment`);
    - inject `@inject(USAGE_RECONCILIATION_TOKENS.IMPORT_HEALTH, { isOptional: true })`.
  - Export the new public types and the import-worker client, port and protocol from
    `src/index.ts`.
- Verified contracts: `usage-summary.service.ts:29-36, :52-62, :131-132, :341, :452, :592-605`;
  base `:326-358`.
- Failure behaviour:
  - A failed status read (`ImportStatusRead = 'failed'`) puts every provider in live mode with
    its replay rows excluded. Without the status row the code cannot tell whether a provider ever
    caught up, and live mode is the safe answer.
  - An aborted read keeps today's partial status.
- Quality: `usage-summary.service.ts` stays at or under 700 lines.
- Verification seam:
  - `usage-source-gating.spec.ts`, a table-driven spec of the pure planner:
    - `caughtUpAtMs` null → live;
    - `caught-up` with a fresh `lastPassAtMs` → ledger with no tail;
    - `caught-up` then `error` → still ledger, with a tail and a note;
    - health `failed` or `backing-off` → still ledger, with a note;
    - `lastPassAtMs` older than 24 h → ledger, a tail and the stale note;
    - health unbound (CLI) with an old `lastPassAtMs` → ledger plus a tail from
      `lastPassAtMs − 10 min`;
    - Antigravity → ledger, never a tail.
  - `usage-summary.service.spec.ts` gets a shared stats-repository mock factory (m11) and these
    cases:
    - `importing` → the live reader is used and the replay is excluded;
    - `caught-up` then `error` → the totals equal the ledger totals (no drop);
    - a CLI-shaped case: no `IMPORT_HEALTH`, `lastPassAtMs` 3 days old, a Grok turn after it in
      the live fixture → counted once; a Grok turn before it that is already in the ledger as
      replay → not counted twice;
    - a status read failure → live;
    - a Grok or Kimi live turn already held live in the ledger → not counted twice.
  - A4 identity specs, one per provider, comparing live source and collector output for the
    same fixture. They go in `usage-source-gating.spec.ts`.
- Files: under `libs/backend/usage-analytics/src/`: MODIFY `lib/usage-summary.service.ts`,
  `lib/usage-summary.service.spec.ts` and `index.ts`; CREATE `lib/usage-source-gating.ts`,
  `lib/usage-source-gating.spec.ts` and `lib/usage-summary-status.ts`.

### 9. Electron worker entry, composition, factory and bundle

- Purpose: W1 and W3 bundling.
- Responsibilities:
  - `usage-import-worker.entry.ts`:
    - Import order: the parent-port guard first, `import 'reflect-metadata'` second, then
      everything else (review finding 5).
    - It `require`s better-sqlite3 and builds `UsageImportWorkerRuntime` with `compose` from the
      composition file.
  - The composition runs `PRAGMA wal_autocheckpoint = 0` on its connection after `ready()` (W2).
  - `usage-import-worker-composition.ts`: `composeUsageImport(dbPath, roots, logger)` builds:
    - `SessionStoreDatabase(dbPath, logger)`;
    - the repositories;
    - `ClaudeJsonlUsageCollector(fs)` and `CodexRolloutUsageCollector(fs)`;
    - `createImportCollectors()`;
    - sources (`listClaudeRoots` from the roots holder, `listCodexRoots` from the roots holder,
      `listClaudeProjectFiles`, `listCodexFiles`, `realpath` through fs);
    - `new UsageReconciliationService(...)`.
    It returns `{ service, close: () => db.close() }`.
  - The parent-port guard is local to the app folder, mirroring
    `wal-checkpoint-worker.parent-port.ts`.
  - `ElectronUsageImportWorkerFactory` follows `electron-wal-checkpoint-worker-factory.ts:18-26`
    with the service name `ptah-usage-import-worker`.
  - `project.json` target and `tsconfig.usage-import-worker.json` (W3).
- Failure behaviour: a compose throw (open, migrate or schema refusal) is posted by the runtime
  as `init-failed`.
- Verification seam: `usage-import-worker-composition.spec.ts` checks:
  - A1, by mocking `electron` to throw;
  - that compose on a temporary migrated DB returns a service whose `requestRefresh` runs one
    pass over a temporary Claude root without throwing;
  - that `close` closes the DB;
  - a load case (review finding 5): import `reflect-metadata`, then import the composition
    module, whose graph includes the `@injectable` service and repositories, and construct it.
    No "reflect" TypeError may occur. A second case, using `jest.isolateModules`, loads the
    composition without the polyfill and expects the tsyringe metadata error. This proves the
    import order matters.
    - Verified: `apps/ptah-electron/jest.config.ts:15` loads only `jest.setup.ts`, and that file
      does not import `reflect-metadata`. The negative case is therefore valid.
  - that `PRAGMA wal_autocheckpoint` reads 0 on the worker connection after compose.
- `esm-bundle-gate.spec.ts` (Batch 23b) proves the bundle wiring and the guard's bare-run error.
- Files:
  - Batch 23: CREATE `apps/ptah-electron/src/usage-import/usage-import-worker.entry.ts` (it holds
    the guard inline), `usage-import-worker-composition.ts` and
    `usage-import-worker-composition.spec.ts`; CREATE
    `apps/ptah-electron/src/services/platform/electron-usage-import-worker-factory.ts` and
    `apps/ptah-electron/tsconfig.usage-import-worker.json`.
  - Batch 23b: MODIFY `apps/ptah-electron/project.json` (the target; `build.dependsOn`,
    `test.dependsOn`, `build-dev`, `serve:watch`) and
    `apps/ptah-electron/src/config/esm-bundle-gate.spec.ts` (`EXPECTED_ESM_TARGETS`,
    `OWN_PROJECT_BUILD_TARGETS`).

### 10. Electron host wiring, lifecycle and guard

- Purpose: W3 start and stop, W8, and the DI bindings.
- Responsibilities:
  - `phase-2-libraries.ts`:
    - register `USAGE_IMPORT_WORKER_CLIENT` (a token in usage-analytics types) as an
      `instanceCachingFactory` → `new UsageImportWorkerClient(new ElectronUsageImportWorkerFactory(path), logger)`;
    - rebind `PLATFORM_TOKENS.USAGE_RECONCILIATION_TRIGGER`, `USAGE_RECONCILIATION_TOKENS.REFRESH`
      and `IMPORT_HEALTH` to that client with `useToken` (`:317-318`). This replaces the binding
      to the service, which is never started;
    - keep the Claude/Codex/sources registrations, because the CLI-shaped service stays
      resolvable.
  - `usage-import-start.ts`: `startUsageImportAfterMigrations(container, signal)`.
    - Awaits the gate and `SessionStoreDatabase.ready()`, then the 20 s delay.
    - Its init payload resolves the Claude roots on main through
      `ClaudeUsageSourceRegistry(...).listRoots()` (async, fs only) and the Codex roots through
      `selectedCodexUsageRoots()`.
    - It passes `onPassChanged`, which resolves `RepositoryIdentityBackfillService` (if
      registered) and calls `runOnce()`. Errors are logged at warn (W3, Revision 1).
    - Returns `{ dispose(): Promise<void> }` or `null`.
    - Errors are logged at warn with a `degradation-audit:` comment.
  - `boot-heavy-services.ts`: call it after `:287-289` and store the result in
    `refs.usageImportWorker`.
  - `boot-coordinator.ts`: add a `usageImportWorker` ref, typed and defaulted to null.
  - `shutdown.ts`: dispose it beside the search worker. Await its exit with the search worker's
    bounded exit, before `SQLite close`.
  - `expected-resolvable.ts`: add `USAGE_IMPORT_WORKER_CLIENT`, `IMPORT_HEALTH` and
    `SessionStoreDatabase`.
  - Extend `usage-reconciliation-composition.spec.ts` with the W8 assertions.
  - `container.ts`: update the 2254 comment to name the worker. The code is unchanged, so the
    `TASK_2026_2254_b94b` marker that the spec checks stays.
- Failure behaviour: no session store means the start returns `null` and no worker runs. The
  summary falls back to live mode.
- Verification seam: `usage-import-start.spec.ts` checks:
  - with no registration → `null`;
  - the gate is awaited before the fork;
  - the delay;
  - the init payload;
  - dispose is passed through.
  Also the composition spec, `shutdown.spec.ts` (order: the import worker is disposed before
  `SQLite close`) and `container.smoke.spec.ts`.
- Files (2 batches): see Batches 23 and 24.

## Integration architecture

- Data flow:
  1. On boot, `bootThothRuntime` migrates `ptah.sqlite`. Independently, the first session read
     migrates `sessions.sqlite` on main.
  2. `startUsageImportAfterMigrations` awaits the session gate and `SessionStoreDatabase.ready()`,
     then waits 20 s.
  3. `client.start(init)` resolves the roots on main and forks `usage-import-worker.mjs`, then
     posts `init`.
  4. The worker composes, opens its own WAL connection (`applyAll` changes nothing), calls
     `service.start()` and posts `ready`.
  5. Each pass the worker scans collectors under the budgets. `cursorStore.commit` writes the
     events and the cursor in one transaction, with demotion. Import status rows are written.
     The worker posts `pass`.
  6. A dashboard RPC runs `summarize` on main:
     - it calls `refresh.requestRefresh()`, which posts `refresh` (throttled);
     - it reads `usage_import_status` and `health`, chooses the modes, and runs the live readers
       for live-mode providers;
     - it runs the ledger reads with the replay exclusion for live-mode providers only;
     - it runs the live tail for caught-up providers from `lastPassAtMs − 10 min`, deduplicated
       against every billable ledger row of the provider;
     - it returns the statuses with the W6 notes.
  6b. When a `pass` reports `changed`, the debounced `onPassChanged` runs
      `RepositoryIdentityBackfillService.runOnce()` on main.
  7. On quit, shutdown disposes the worker (`shutdown` message, at most 2 s, then kill), then
     `SQLite close`.
- State and persistence:
  - The worker owns the cursors, the discovery key and the import statuses (writer).
  - Main owns the live writes (sink) and every read.
  - The client's health is in memory on main and lives for the app session.
- External boundaries: every message is checked with zod on arrival. Collector input (CLI files,
  the OpenCode DB, Antigravity logs) is already validated by the collectors. Paths never appear in
  `last_error` (`failureReason`).
- Observability:
  - Worker `log` messages appear on the host logger with the prefix `[usage-import-worker]`.
  - A slow commit warns.
  - `init-failed` and `exit` warn.
  - `failed` health is visible in the dashboard import statuses.

## Failure modes and user-visible fallback

| Failure | Detection | System response | User sees |
| --- | --- | --- | --- |
| The worker bundle is missing or the fork throws | `factory.spawn` throws in `start` | Backoff and retry, then `failed` after 5 attempts | No mode change (Revision 1). A provider that has caught up shows the ledger plus a live tail; one that has not shows live totals. Note: "Background usage import is not running; newer usage read live" |
| Schema refused or open failed in the worker | `init-failed` | Same backoff | Same |
| The worker crashes during a pass | `exit` | Respawn with backoff. The open transaction is rolled back, so the cursor and its events stay consistent | No change. The mode follows `caughtUpAtMs` only |
| A transient collector error (OpenCode locked) | Collector throws | Status `error` for that collector, healed by the next successful read (L9). `caughtUpAtMs` is kept | Once caught up: ledger plus a live tail and a "retrying" note; totals do not drop. Before the first catch-up: live mode |
| A corrupt discovery key | Parse throws | The key is cleared and a new cycle starts (L5) | Nothing |
| Write-lock contention | Main writer waits up to `busy_timeout` | The worker keeps transactions to one chunk, has no auto-checkpoint inside its commits (passive checkpoint after each pass), lowers the byte budget if A3 fails, and warns when a commit takes more than 100 ms | No main-thread wait beyond one chunk commit (A3) |
| Quit while a pass runs | `dispose` | `shutdown` message, then kill after 2 s, before `SQLite close` | Nothing |
| CLI host, or Electron's start delay | Not applicable (W4) | No worker or not started yet; health unbound or `starting` | Before the first catch-up: live totals. After it: ledger plus a live tail from `lastPassAtMs`, and a stale note after 24 h |
| Repository identity of imported rows | `pass.changed` | Debounced `runOnce()` on main (W3) | The Repository card includes imported rows within about 30 s of a changing pass |

## Finding → resolution table

| ID | Severity | Finding | Resolution | Component / batch |
| --- | --- | --- | --- | --- |
| L1 | Blocking | Reconciliation never started | Fix: the worker (W1-W3). Live mode before the first catch-up, then ledger plus a live tail (W6) | 7, 8, 9, 10 / B22-B24 |
| L2 | Serious | Live readers gated on the store, not on import state | Fix: W6 per provider, keyed on persisted `caughtUpAtMs` plus a live tail from `lastPassAtMs` (Revision 1) | 3, 4, 8 / B18, B20, B22b |
| L3 | Serious | Correlated overlap `EXISTS` cost on main | Fix: index-friendly branches (W7) and a query-plan spec | 3 / B18 |
| L4 | Serious | Cursor advances past an unresolved Kimi or Antigravity workspace | Fix: hold the cursor; skip after 1 h by mtime | 5 / B19 |
| L5 | Serious | A corrupt or out-of-range discovery key wedges | Fix: catch, clear, new cycle | 4 / B20 |
| L6 | Moderate | A split Kimi turn is overwritten | Fix: carry the open turn; cap at 4 MiB, then skip | 5 / B19 |
| L7 | Moderate | An OpenCode open message blocks paging | Fix: high-water cursor in `lastEventKey` | 6 / B21 |
| L8 | Moderate | OpenCode fingerprint and rowid reuse | Fix: `MAX(rowid)` plus the id at the cursor | 6 / B21 |
| L9 | Moderate | Sticky `error` status | Fix: per-file error tracking, healed by success | 4 / B20 |
| L10 | Moderate | Malformed and skipped counts double | Fix: per-cycle in memory, written at cycle end | 4 / B20 |
| L11 | Moderate | Native-id ownership undercounts resumed sessions; demotion never undone | Defer to a follow-up task. The fix needs a lane-run `coverage_end` in the cli-agent-runtime lane recorder (outside this task's surface). The effect is an undercount only (no double count), which the review confirms (`:64`) | none |
| L12 | Moderate | JSONL fingerprint covers only the first line | Fix: hash of the window ending at the cursor plus a size check | 5 / B19 |
| L13 | Minor | Antigravity missing tokens become 0 | Fix: `null` | 5 / B19 |
| L14 | Minor | `findWorkspaceGrokTurn` and `hasWorkspaceKimiTurn` are dead | No deletion. W6 makes them production callers again (base-commit dedupe). Moved to `provider-turn-queries.ts` | 3, 8 / B18, B21 |
| L15 | Minor | A reset re-read costs 0 budget | Fix: charge the chunk span | 4, 5 / B19, B20 |
| S1 | Serious | Dead repository methods | As L14: kept with production callers. Their spec blocks stay and are retargeted to the delegates | 3 / B18 |
| S2 | Serious | `session-stats-repository.ts` over `max-lines` | Fix: split into 3 modules with delegates | 3 / B18 |
| S3 | Serious | Import-status schema copied 3 times | Fix: `usage-import-status.ts`; usage-analytics imports the types | 1 / B17 |
| M4 | Moderate | Path-key TS/SQL twin, and a third normaliser | Fix: parity spec; route `workspaceMatches` through `worktreePathKey` | 6 / B21 |
| M5 | Moderate | Barrel inconsistent | Fix: export `createImportCollectors` and the ids; trim `collectors/index.ts` | 4 / B20 |
| M6 | Moderate | Ports, tokens and service in one file; vscode-core drift | Fix: `usage-reconciliation.types.ts`. No new vscode-core imports; the worker code uses local logger types | 2, 7 / B17, B22 |
| M7 | Moderate | Collectors built with `new` at registration | Keep, and document as dependency-free by design. The worker composes them without DI, which is a real second use of the factory | 4 / B20 |
| m8 | Minor | `no-useless-assignment`; summary near the limit | Fix: remove the assignment; extract the status helpers | 8 / B22b |
| m9 | Minor | Collector id table mixed into the barrel | Fix: `import-collector-ids.ts` | 4 / B20 |
| m10 | Minor | `worktrees` / `worktreeCount` / `reason` flat shape | Defer the shape change. The Phase B UI is approved (D15), and changing the shared contract reopens the dashboard batches. Cheap fix now: a doc line on the valid combinations in `rpc-analytics.types.ts` | B24b (doc only) |
| m11 | Minor | Summary spec helpers; no map spec | Fix: shared mock factory in the summary spec; new `antigravity-workspace-map.spec.ts` | 6, 8 / B21, B22b |
| m12 | Minor | Doc comments | Fix with S3, M5 and M7 | 1, 4 / B17, B20 |

Note: B19 and B20 follow the order in the batch table below. The component numbers are the
logical grouping.

## Architecture-level quality requirements

- Functional:
  - Imported providers never show totals lower than the base commit's live readers for the
    same window.
  - Once a provider has caught up, its totals come from the ledger plus a deduplicated live
    tail after its last pass. A later error, a worker failure or a CLI host never lowers them.
  - Claude/Codex replay adds 0 billable rows for turns already recorded live.
- Performance:
  - No collector `collect`, cursor `commit` or status write runs on the Electron main thread.
    The guard spec proves this statically, and the main container has no `start(` call.
  - Each overlap branch uses an index (query-plan spec).
  - A worker commit should take 100 ms or less, measured by the Batch 18b perf spec, with no
    checkpoint inside it. The worker warns when a commit takes longer.
- Security: zod at both ends of the worker channel. No paths in status errors. Parameterised SQL;
  the provider lists are bound through `json_each(?)`.
- Maintainability:
  - usage-analytics stays Electron-free and adds no new vscode-core value imports.
  - The persistence-sqlite and usage-analytics barrels stay backward compatible.
  - `session-stats-repository.ts` and `usage-summary.service.ts` stay within `max-lines`.
  - No `eslint-disable` of module boundaries.
- Testability: each component has its own seam, listed above. No spec forks a real
  utilityProcess.

## Proposed batches (Batches 17+)

Each batch has at most 6 files and 2 projects, and the batches are file-disjoint. Lane checks are
focused only: no nx, no `npm run verify`, no build. Prefix Electron and cli-engine `tsc` and smoke
specs with `NODE_OPTIONS=--max-old-space-size=6144` (PowerShell:
`$env:NODE_OPTIONS='--max-old-space-size=6144';`). The paths below are relative to the worktree
root `C:\projects\PtahCode\.claude-worktrees\usage-ledger-all-providers`.

| Batch | Name | Depends on | Parallel-safe with | Projects |
| --- | --- | --- | --- | --- |
| 17 | Import-status contract + reconciliation types | 16 | none (runs first) | persistence-sqlite, usage-analytics |
| 18 | Repository split + overlap rewrite + replay filter + turn checks | 17 | 19 | persistence-sqlite |
| 18b | A3 commit perf spec | 18 | 19 | persistence-sqlite |
| 19 | JSONL reader, Kimi, Antigravity fixes | 17 | 18, 18b | usage-analytics |
| 20 | Reconciliation service fixes + heartbeat + ids + barrel | 18b, 19 | none | usage-analytics |
| 21 | OpenCode fixes, map spec, path-key parity, store registration | 20 | none | usage-analytics, persistence-sqlite |
| 22 | Worker lib side (component 7) | 21 | none | usage-analytics |
| 22b | Summary gating (component 8) | 22 | 23 | usage-analytics |
| 23 | Electron worker entry, composition, factory, tsconfig | 22 | 22b | ptah-electron |
| 23b | Bundle target wiring + esm-bundle-gate spec | 23 | 22b | ptah-electron |
| 24 | Electron DI bindings + expected-resolvable + start | 22b, 23b | none | ptah-electron |
| 24b | Shutdown, guard spec, container comment, m10 doc | 24 | none | ptah-electron, shared |

Notes (Revision 1):
- Batch 20 now waits for 18b, because the A3 measurement can change `BYTE_BUDGET`.
- Batch 21 no longer overlaps 18. The shared-file check is kept: no 2 parallel batches may write
  the same file.
- `expected-resolvable.ts` is in Batch 24 together with the `phase-2-libraries.ts` bindings, so
  the smoke spec passes at the end of Batch 24.
- The `boot-coordinator.ts` ref (Batch 24) exists before its disposal in `shutdown.ts`
  (Batch 24b). In between, a quit leaves the worker to Electron's own child cleanup, which is
  harmless.
- Batches 24 and 24b are sequential in one project, and no lane checks Electron while the other
  edits it.

### Batch 17: Import-status contract + reconciliation types

- Files:
  - CREATE `libs/backend/persistence-sqlite/src/lib/session-store/usage-import-status.ts`;
  - MODIFY `libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.ts`;
  - MODIFY `libs/backend/persistence-sqlite/src/index.ts`;
  - CREATE `libs/backend/usage-analytics/src/lib/usage-reconciliation.types.ts`;
  - MODIFY `libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts`.
  `session-stats-repository.ts` only switches its import in Batch 18, which is why it is not here.
- Checks:
  - `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts`
  - `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/usage-reconciliation.service.spec.ts`
  - `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json`
  - `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json`
  - `npx eslint <the 5 files>`

### Batch 18: Repository split + overlap rewrite + replay filter

- Files (all under `libs/backend/persistence-sqlite/src/lib/session-store/`):
  - MODIFY `session-stats-repository.ts`;
  - CREATE `usage-analytics-sql.ts`;
  - CREATE `repository-usage-queries.ts`;
  - CREATE `provider-turn-queries.ts`;
  - CREATE `usage-analytics-sql.spec.ts`;
  - MODIFY `session-stats-repository.spec.ts`.
- Checks:
  - `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/usage-analytics-sql.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/ledger-workspace-key.spec.ts`
  - `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json`
  - `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.spec.json`
  - `npx eslint <the 6 files>`. It must report no `max-lines` warning on the repository file.

### Batch 18b: A3 commit perf spec

- Files: CREATE
  `libs/backend/persistence-sqlite/src/lib/session-store/usage-import-commit.perf.spec.ts`.
  - It is gated by `PTAH_PERF_SPECS=1`, using the `perfDescribe` precedent in
    `libs/backend/platform-electron/src/implementations/electron-state-storage-large-profile.perf.spec.ts:55-56`.
  - It uses `node:sqlite`, seeds 100k ledger rows and sets `wal_autocheckpoint = 0`.
  - It commits a 1 MiB Claude chunk and a 1 MiB Codex chunk through
    `SqliteUsageCursorRepository.commit`, including demotion, over 10 runs, and prints p50 and p95.
- Checks:
  - `PTAH_PERF_SPECS=1 npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/usage-import-commit.perf.spec.ts`.
    Record p50 and p95 in the batch report. Batch 20 applies the W2 budget rule from these
    numbers.
  - `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.spec.json`
  - `npx eslint <the file>`

### Batch 19: JSONL reader, Kimi, Antigravity fixes

- Files (all under `libs/backend/usage-analytics/src/lib/collectors/`):
  - MODIFY `jsonl-chunk-reader.ts` and `jsonl-chunk-reader.spec.ts`;
  - MODIFY `kimi-wire.collector.ts` and `kimi-wire.collector.spec.ts`;
  - MODIFY `antigravity-transcript.collector.ts` and `antigravity-transcript.collector.spec.ts`.
- Checks:
  - `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath <the 3 specs>`
  - `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json`
  - `npx eslint <the 6 files>`

### Batch 20: Reconciliation service fixes + ids + barrel

- Files (all under `libs/backend/usage-analytics/src/`):
  - MODIFY `lib/usage-reconciliation.service.ts` and `lib/usage-reconciliation.service.spec.ts`;
  - CREATE `lib/collectors/import-collector-ids.ts`;
  - MODIFY `lib/collectors/index.ts`;
  - MODIFY `lib/di/registration.ts`;
  - MODIFY `index.ts`.
- The collectors that import the id type switch to `./import-collector-ids` in Batch 21
  (OpenCode) or keep their barrel `import type`, which stays valid.
- Checks:
  - `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/usage-reconciliation.service.spec.ts libs/backend/usage-analytics/src/lib/di/registration.spec.ts`
  - `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json`
  - `npx eslint <the 6 files>`

### Batch 21: OpenCode fixes, map spec, path-key parity, store registration

- Files:
  - MODIFY `libs/backend/usage-analytics/src/lib/collectors/opencode-db.collector.ts` and
    `opencode-db.collector.spec.ts`;
  - CREATE `libs/backend/usage-analytics/src/lib/collectors/antigravity-workspace-map.spec.ts`;
  - MODIFY `libs/backend/usage-analytics/src/lib/sources/file-facts.ts`;
  - CREATE `libs/backend/persistence-sqlite/src/lib/session-store/worktree-path-key.parity.spec.ts`;
  - MODIFY `libs/backend/persistence-sqlite/src/lib/session-store/register-session-store.ts`.
- Checks:
  - `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath <the opencode, map and existing sources specs that cover file-facts>`
  - `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/worktree-path-key.parity.spec.ts`
  - `npx tsc --noEmit` for both `tsconfig.lib.json` files
  - `npx eslint <the 6 files>`

### Batch 22: Worker lib side (component 7)

- Files: the 6 CREATE files in `libs/backend/usage-analytics/src/lib/import-worker/` (component 7).
- Checks:
  - `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-runtime.spec.ts libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-client.spec.ts`
  - `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json`
  - `npx eslint <the 6 files>`

### Batch 22b: Summary gating (component 8)

- Files:
  - MODIFY `libs/backend/usage-analytics/src/lib/usage-summary.service.ts` and
    `usage-summary.service.spec.ts`;
  - CREATE `libs/backend/usage-analytics/src/lib/usage-source-gating.ts` and
    `usage-source-gating.spec.ts`. The spec also holds the A4 identity cases;
  - CREATE `libs/backend/usage-analytics/src/lib/usage-summary-status.ts`;
  - MODIFY `libs/backend/usage-analytics/src/index.ts`. This file is also touched in Batch 20,
    which runs earlier, so they do not overlap.
  6 files, 1 project.
- Checks:
  - `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts libs/backend/usage-analytics/src/lib/usage-source-gating.spec.ts`
  - `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json`
  - `npx eslint <the 6 files>`. It must report no `max-lines` warning on the summary file.

### Batch 23: Electron worker entry, composition, factory, tsconfig (component 9, part 1)

- Files:
  - CREATE `apps/ptah-electron/src/usage-import/usage-import-worker.entry.ts`,
    `usage-import-worker-composition.ts` and `usage-import-worker-composition.spec.ts`;
  - CREATE `apps/ptah-electron/src/services/platform/electron-usage-import-worker-factory.ts`;
  - CREATE `apps/ptah-electron/tsconfig.usage-import-worker.json`.
  5 files.
- Verified: `apps/ptah-electron/jest.setup.ts` does not import `reflect-metadata`, so the
  negative load case in the composition spec is valid.
- Checks:
  - `NODE_OPTIONS=--max-old-space-size=6144 npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/usage-import/usage-import-worker-composition.spec.ts`
  - `NODE_OPTIONS=--max-old-space-size=6144 npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json`
  - `npx eslint <the 4 .ts files>`

### Batch 23b: Bundle target wiring + esm-bundle-gate spec (component 9, part 2)

- Files:
  - MODIFY `apps/ptah-electron/project.json`:
    - add the new `build-usage-import-worker` target, cloned from `build-search-worker`, with
      the A2 externals and alias;
    - add the name to `build.dependsOn`, `test.dependsOn`, the `build-dev` commands and the
      `serve:watch` commands.
  - MODIFY `apps/ptah-electron/src/config/esm-bundle-gate.spec.ts`: add the name to
    `EXPECTED_ESM_TARGETS` (`:153`) and `OWN_PROJECT_BUILD_TARGETS` (`:248`).
  2 files.
- Checks:
  - `node -e "JSON.parse(require('fs').readFileSync('apps/ptah-electron/project.json','utf8'))"`
  - `NODE_OPTIONS=--max-old-space-size=6144 npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/config/esm-bundle-gate.spec.ts`
  - If the gate's per-target bare-run self-test needs the built `dist/.../usage-import-worker.mjs`
    and skips or fails without it, the lane reports that. It must not build. The coordinator's
    `npm run verify -- -t test -p ptah-electron` goes through `test.dependsOn`, which builds the
    worker bundles, and CI runs the self-test.
  - `npx eslint apps/ptah-electron/src/config/esm-bundle-gate.spec.ts`

### Batch 24: Electron DI bindings + expected-resolvable + start (component 10, part 1)

- Files:
  - MODIFY `apps/ptah-electron/src/di/phase-2-libraries.ts`;
  - MODIFY `apps/ptah-electron/src/di/expected-resolvable.ts`. It is in the same batch as the
    bindings so the smoke spec passes at the end of this batch;
  - CREATE `apps/ptah-electron/src/activation/usage-import-start.ts` and
    `usage-import-start.spec.ts`. The spec includes the debounced `runOnce` wiring and the case
    where the backfill is unregistered;
  - MODIFY `apps/ptah-electron/src/activation/boot-heavy-services.ts`;
  - MODIFY `apps/ptah-electron/src/activation/boot-coordinator.ts`.
  6 files.
- Checks:
  - `NODE_OPTIONS=--max-old-space-size=6144 npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/activation/usage-import-start.spec.ts apps/ptah-electron/src/di/container.smoke.spec.ts apps/ptah-electron/src/activation/boot-order.spec.ts apps/ptah-electron/src/activation/boot-coordinator.spec.ts`
  - `NODE_OPTIONS=--max-old-space-size=6144 npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json`
  - `npx eslint <the 6 files>`

### Batch 24b: Shutdown, guard spec, container comment, m10 doc (component 10, part 2)

- Files:
  - MODIFY `apps/ptah-electron/src/activation/shutdown.ts` and `shutdown.spec.ts`;
  - MODIFY `apps/ptah-electron/src/di/usage-reconciliation-composition.spec.ts`;
  - MODIFY `apps/ptah-electron/src/di/container.ts` (comment only);
  - MODIFY `libs/shared/src/lib/types/rpc/rpc-analytics.types.ts` (m10 doc line).
  5 files, 2 projects.
- Checks:
  - `NODE_OPTIONS=--max-old-space-size=6144 npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/activation/shutdown.spec.ts apps/ptah-electron/src/di/usage-reconciliation-composition.spec.ts apps/ptah-electron/src/di/container.smoke.spec.ts`
    The composition spec reads the cli-engine `container.ts` too. The "if one exists" cli-engine
    spec line from Revision 0 is dropped.
  - `NODE_OPTIONS=--max-old-space-size=6144 npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json`
  - `NODE_OPTIONS=--max-old-space-size=6144 npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json`.
    This confirms the CLI still compiles against the changed usage-analytics barrel.
  - `npx tsc --noEmit --project libs/shared/tsconfig.lib.json`
  - `npx eslint <the 5 files>`

After Batch 24b the coordinator runs the inner loop:
`npm run verify -- --related -p persistence-sqlite,usage-analytics,ptah-electron,cli-engine,shared`,
then `npm run verify -- -t lint,typecheck -p persistence-sqlite,usage-analytics,ptah-electron,cli-engine,shared`.
CI is the full gate, including the A2 bundle and the esm-bundle-gate self-test.

## Team-leader handoff

- Recommended executors:
  - backend-developer for Batches 17-22b, which are lib logic and SQL.
  - backend-developer for Batches 23-24b, which are Electron composition.
  - code-logic-reviewer after Batch 22b, focused on the W6 tail dedupe and double-count risk.
  - code-logic-reviewer again after 24b, focused on the shutdown ordering and the backfill
    debounce.
- Complexity: HIGH. It adds a new process boundary, changes the repository read semantics,
  touches 5 projects and changes the build target set.
- Ordering: 17 → (18 → 18b) ∥ 19 → 20 → 21 → 22 → (22b ∥ (23 → 23b)) → 24 → 24b.
- Parallel-safe work: 18 and 18b with 19; 22b with 23 and 23b.
- Verification points:
  - A1 (no `electron` load in the composition);
  - A2 (CI bundle and the esm-bundle-gate);
  - A3 (perf spec numbers and the budget rule);
  - A4 (live/collector turn identity);
  - W5 dedupe fixtures;
  - W6 planner table and the CLI-shaped summary case;
  - W7 query plans;
  - the extended guard spec;
  - `expected-resolvable` and the smoke spec at the end of Batch 24.

## Open question for the user

1. CLI-only users (no desktop app running): should the CLI also run the import, in a forked
   child process?
   - Recommended (no CLI import): the plan keeps the CLI importer off (W4). Since Revision 1 the
     CLI numbers are correct either way:
     - Grok, Kimi and OpenCode use live totals before the first catch-up, and the ledger plus a
       live tail after it.
     - Antigravity history made outside Ptah, after the desktop app's last run, stays missing
       until the app runs again, and a stale note says so.
   - Alternative (CLI import): a `child_process.fork` transport plus a CLI bundle, about 1 extra
     batch.
   - Nothing in Batches 17-24b depends on the answer.

## Revision 1 log (gate review `review-addendum.md`)

| Review finding | Severity | Change made |
| --- | --- | --- |
| 1. W6 keyed on the current state; an error or restart throws away the ledger | Serious | W6 rewritten. The mode is keyed on the persisted `caughtUpAtMs`, which `recordImportError` keeps (`:451`). After the first catch-up a provider stays in ledger mode through `error`, `backing-off` and `failed`; those only add notes. Before the first catch-up it is in live mode with replay exclusion. Component 4 pins "`caught-up` → `error` keeps `caughtUpAtMs`". The planner spec has a "`caught-up` then `error` → still ledger" case. The failure-table rows and W3 "What the user sees" are updated |
| 2. A stale `caught-up` undercounts in the CLI and during the start delay | Serious | W6 adds a live tail from `max(since, lastPassAtMs − 10 min)` to now, skipped when the last pass is less than 2 min old. Tail rows are deduplicated against every billable ledger row (live or replay): `match: 'any'` on the Grok and Kimi checks and the new `hasWorkspaceOpenCodeTurn` (component 3). The worker writes a per-pass `lastPassAtMs` heartbeat (component 4). A `stale` note appears after 24 h. A4 (turn identity) is added with its check. W4 documents the CLI behaviour. The summary spec has a CLI-shaped case (health unbound, `lastPassAtMs` 3 days old) |
| 3. Batch 23 breaks `esm-bundle-gate.spec.ts` | Serious | W3 bundling lists the 6 places: `build.dependsOn`, `test.dependsOn`, `build-dev`, `serve:watch`, `EXPECTED_ESM_TARGETS` and `OWN_PROJECT_BUILD_TARGETS`. New Batch 23b holds `project.json` and `esm-bundle-gate.spec.ts` and runs the gate spec. Batch 23 is down to 5 files |
| 4. Repository identity for imported rows not wired | Moderate | W3 adds `onPassChanged`, which runs a debounced (30 s) `RepositoryIdentityBackfillService.runOnce()` on main after a pass with `changed: true`. The main-thread page cost is accepted explicitly, and moving the DB half off main is a recorded follow-up. Added to the client (component 7), the start (component 10), the data flow and the Batch 24 spec |
| 5. Bundle recipe incomplete for tsyringe | Moderate | The entry's import order is fixed: guard, then `reflect-metadata`, then everything else (W3, component 9). The composition spec gets a positive and a negative load case. `jest.setup.ts` was checked and does not preload the polyfill. The esm-bundle-gate bare-run self-test covers the bundle |
| 6. A3 tested on the wrong thing | Moderate | The worker connection uses `wal_autocheckpoint = 0`, with `wal_checkpoint(PASSIVE)` after each pass, so no checkpoint runs inside a worker commit (W2, components 7 and 9). A3 is now an opt-in perf spec (Batch 18b) on a 100k-row seeded ledger, including demotion. If p95 is above 50 ms, `BYTE_BUDGET` drops to 256 KiB (Batch 20). Deviation, with its reason: `node:sqlite` instead of better-sqlite3, because the repo's session-store specs use `node:sqlite` and the installed better-sqlite3 targets the Electron ABI. The production slow-commit warn line is the real-ABI measurement |
| 7. Batch table inconsistencies | Minor | Batch 22 renamed "Worker lib side (component 7)". 22b is a single project. `expected-resolvable.ts` moved into Batch 24 with the bindings. The "if one exists" cli-engine line is dropped. Batch 21 is no longer parallel with 18, and the shared-file check is kept. Batch 23 is split into 23 and 23b. Every batch has at most 6 files and 2 projects |

## Revision 2 log (gate review `review-addendum-r2.md`, applied by the orchestrator)

These rules override any earlier text in this addendum that conflicts with them.

- **N1 (Serious): live-tail watermark.** `lastPassAtMs` is no longer written after every pass.
  - When a discovery cycle starts (the stored `discoveryKey` is null), the service records
    `cycleStartedAtMs = now`. It is persisted with the cursor state, so a cycle resumed after a
    restart keeps its original start.
  - Only when that cycle completes (`discoveryKey` returns to null), the service writes
    `lastPassAtMs = cycleStartedAtMs` for each import collector that ended the cycle without an
    `error`.
  - So `lastPassAtMs` means "every file was visited at least once after this time". The live
    tail reads `[max(since, lastPassAtMs − TAIL_OVERLAP_MS), until)`. `TAIL_SKIP_MS` is removed:
    the tail always runs, and its dedupe against ledger rows keeps it correct.
  - The `stale` note (24 h) uses the same field.
  - Batch 20 owns this, with a spec: a turn appended to a not-yet-visited file during a
    multi-pass cycle is counted exactly once, by the tail before the cycle completes and by the
    ledger after.
- **N2 (Moderate): ruled not reachable.** The summary range is at most 90 days
  (`rpc-analytics.types.ts:13`: `7 | 30 | 90`), so `since >= now − 90 d`. The window start is
  `firstPassStartedAtMs − 90 d` and `firstPassStartedAtMs <= now`, so `since` is never before
  the window start. A spec in Batch 22b pins this with a 90-day query on day 0 and on day 120.
- **N3 (Moderate): backfill cadence.** The client calls `RepositoryIdentityBackfillService.runOnce()`
  only after 60 s with no data-changing pass, and at most once every 5 min. Batch 24 tests this
  with fake timers.
- **N4 (Minor).** Batch 22b adds the A4 fixture test: the live reader and the importer report the
  same session id and turn time for one Grok and one Kimi turn. The race where a turn is imported
  between the aggregate read and the tail dedupe is accepted: it undercounts that one call only,
  and the next summary corrects it.
- **WAL size (Minor).** Accepted. The main connection keeps its default auto-checkpoint.
- **Batch 18b.** It is opt-in (`PTAH_PERF_SPECS=1`). The orchestrator runs it once during
  acceptance and records the p95 in `batches.md`.
- **R3 executor notes (review-addendum-r3.md, APPROVED).**
  - `cycleStartedAtMs` goes into the strict discovery-key JSON. An old key without it fails to
    parse and starts a fresh cycle.
  - If it is missing on a resume, skip writing `lastPassAtMs`; never substitute `now`.
  - Keep a spec asserting that the live tail spans about 10 min when the worker is healthy.
