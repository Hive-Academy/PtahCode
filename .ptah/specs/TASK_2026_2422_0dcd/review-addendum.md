VERDICT: REVISE

Scope: `implementation-plan-addendum-worker.md` checked against the code in the worktree, with
`review-phaseA-logic.md` and `review-phaseA-style.md`. Read-only. Nothing was built or run.

Verified as the plan claims:
- The parent-port guard and entry shape (`wal-checkpoint-worker.parent-port.ts:24-34`,
  `wal-checkpoint-worker.ts:14-36`).
- `ElectronUtilityWorkerProcess.fork` (`electron-utility-worker-process.ts:21-61`) and the factory
  shape (`electron-wal-checkpoint-worker-factory.ts:18-26`).
- Search-worker backoff 250 ms to 30 s, an awaited `dispose()` and `exitWaitMs = 2000`
  (`search-worker.client.ts:69-70, :159, :284`). The plan's own 5 s to 10 min backoff is a
  deliberate change.
- `SessionStoreDatabase.ready()` opens and migrates, and the downgrade guard throws
  (`session-store-database.ts:44-70`, `migration-runner.ts:96`).
- Every transaction that writes uses `BEGIN IMMEDIATE`, so `busy_timeout = 5000` applies and there
  is no BUSY_SNAPSHOT upgrade failure (`usage-cursor-repository.ts:258`,
  `session-stats-repository.ts:412, :426, :555`).
- The backfill service is separate from reconciliation and is started on main
  (`container.ts:53-55`).
- electron-builder packages `dist/**` through `files: '**/*'` (`electron-builder.yml:28-29`), so a
  new `.mjs` needs no packaging change.

## Findings

1. **Serious. W6 keys on the current state, so a transient error or a worker restart throws away a
   complete ledger.**
   - Evidence:
     - W6 uses ledger-only mode only if `state === 'caught-up'` and the health is not
       `backing-off` or `failed`. In every other case the provider's replay rows are excluded.
     - `recordImportError` writes `state: 'error'` over a caught-up row
       (`usage-reconciliation.service.ts:441-445`).
     - `completeCycle` is the only code that writes `caught-up` (`:473`).
     - The OpenCode DB is locked whenever the OpenCode app is open, which is common. The plan's
       failure table (row 4) accepts "live reader until caught-up again".
     - A worker crash loop flips the health between `running` and `backing-off`.
   - Impact:
     - A provider with months of imported history falls back to the base live reader. This is the
       exact "totals drop" that L2 was meant to fix.
     - OpenCode and Grok can flip on every refresh.
     - Antigravity stays ledger-only, so providers become inconsistent with each other.
   - Fix:
     - Gate on "has ever caught up", that is `caughtUpAtMs != null` (the patch keeps it, so the
       field survives an `error` patch).
     - Treat later `error` or a worker failure as a degraded note on the status, not as a mode
       switch.
     - Use live mode with replay exclusion only before the first catch-up.
     - Add summary specs for `caught-up`, then `error`, then still ledger-only.

2. **Serious. A stale `caught-up` is trusted, which silently undercounts.**
   - Evidence:
     - `caught-up` carries no freshness check (`:473`, W6).
     - Health `stopped` is trusted, which includes the 20 s start delay and a CLI host where
       `IMPORT_HEALTH` is unbound (W4 and W3).
   - Impact:
     - The CLI never imports (`container.ts:738-755`). Once Electron has marked Grok or Kimi
       caught-up, the CLI turns the live readers off. Every Grok or Kimi turn made outside Ptah
       lanes after Electron's last pass is missing, with no warning, for as long as the user
       does not open Electron.
     - The same happens in Electron for the first minutes after launch.
     - W4's "kept working" is true for compilation, not for the numbers.
   - Fix:
     - Require freshness for ledger-only mode: health `running` with a recent `lastPassAtMs`, or
       `lastPassAtMs` within N hours.
     - Otherwise keep the ledger rows and add the live reader for the tail only
       (`since = lastPassAtMs`), deduplicated against replay rows as well as live rows.
     - At minimum, mark the status `stale` with a reason.
     - Document the CLI behaviour. Add a CLI-shaped summary spec with health unbound and an old
       `lastPassAtMs`.

3. **Serious. Batch 23 breaks `esm-bundle-gate.spec.ts`, and no check in the plan catches it.**
   - Evidence:
     - `esm-bundle-gate.spec.ts:154-164` asserts set equality of the discovered ESM targets with
       `EXPECTED_ESM_TARGETS`.
     - `:244-268` asserts that `build.dependsOn` is exactly the own-project list. It also asserts
       that each name appears in the `build-dev` and `serve:watch` commands.
     - It runs the worker-shaped self-test on every `-worker` target.
     - The spec is not in Batch 23's files or checks. Batch 23's jest check runs only the
       composition spec.
     - `project.json` `test.dependsOn` (`:582-592`) lists every worker target. The plan names
       `build.dependsOn`, `build-dev` and the watch list, but not `test.dependsOn`.
   - Impact: CI `test` fails on a green local batch. The Electron `test` target also would not
     build the new bundle before the specs that read the outputs.
   - Fix:
     - Add `apps/ptah-electron/src/config/esm-bundle-gate.spec.ts` to Batch 23 (it makes 6 files).
     - Add `build-usage-import-worker` to `EXPECTED_ESM_TARGETS` and `OWN_PROJECT_BUILD_TARGETS`.
     - Add it to `build.dependsOn`, `build-dev`, `serve:watch` and `test.dependsOn`.
     - Run that spec in the Batch 23 checks.
   - Answer to question 6: a `build-usage-import-worker` target is needed. Packaging needs no
     change.

4. **Moderate. Repository identity for imported rows is not wired.**
   - Evidence:
     - Before 2254, `afterPass` ran the backfill after each pass (`usage-reconciliation.service.ts:259`).
     - The plan's worker has no `afterPass`, and the `pass` message is "observability only"
       (W2).
     - `RepositoryIdentityBackfillService` on main runs once at start and then hourly
       (`repository-identity-backfill.service.ts:24-28, :63`). One pass walks every unresolved
       row in pages of 200, with git probes, on main.
   - Impact:
     - Imported rows have no `repository_id` for up to an hour, so the Repository card
       (task-description requirement) undercounts them.
     - After a first large import, the backfill does a long main-thread loop of reads and writes
       on the shared DB. D17 wants this work off main.
   - Fix:
     - Have the client call `backfill.runOnce()` on main when `pass.changed` is true. Debounce
       it, and keep it single-flight (it already is).
     - Add a note about the main-thread page cost, or move the DB part off main later. Accept
       the deferral explicitly.

5. **Moderate. The bundle recipe is incomplete for tsyringe.**
   - Evidence:
     - A2 lists `reflect-metadata` and `tsyringe` as externals. The search-worker banner has no
       `import 'reflect-metadata'`.
     - `search-worker.ts:14` imports it in source. The worker-host banner injects it.
     - The plan's entry must import the parent-port guard first.
   - Impact: `UsageReconciliationService` is `@injectable`, and the bundle throws at load without
     the polyfill. Local specs cannot show this. Only CI `build` shows it, and only at runtime.
   - Fix: say that the entry's second import is `reflect-metadata`, after the guard. Add a
     composition spec case that loads the entry's composition graph. The esm-bundle-gate bare-run
     self-test then also proves the fail-fast error text.

6. **Moderate. The write-lock assumption A3 is tested on the wrong thing.**
   - Evidence:
     - A3 times a 1 MiB fixture commit "on node:sqlite or better-sqlite3".
     - A commit includes per-event demotion (`session-stats-repository.ts:688-763`) against a
       large ledger.
     - `SessionStoreDatabase` leaves `wal_autocheckpoint` at its default. The 1000-page
       checkpoint can happen inside a commit, inside `BEGIN IMMEDIATE`. WAL checkpointing in the
       worker (`wal-checkpoint-worker`) is only for `ptah.sqlite`.
   - Impact: main-thread writers, such as the live sink, wait synchronously up to 5 s while the
     worker is in a slow commit. The 100 ms threshold only produces a log line.
   - Fix:
     - Run the A3 spec on better-sqlite3 with a seeded ledger of about 100k rows.
     - Consider lowering the byte budget for Claude/Codex. State that the checkpoint inside the
       commit is accepted or moved (`wal_autocheckpoint=0` plus a periodic worker checkpoint).

7. **Minor. Batch table inconsistencies.**
   - The Batch 22 row is named "Worker lib side + summary gating" but the body is component 7
     only.
   - Batch 20 shows "parallel with 18" and Batch 21 "18 (not on file-facts)". The files are
     disjoint, so this is OK. Keep the "no shared file" check.
   - Batches 24 and 24b are in the same project and run in sequence. `expected-resolvable.ts`
     (24b) lands after the `phase-2-libraries.ts` bindings (24), so the smoke spec fails
     between them. Move `expected-resolvable.ts` into Batch 24, or run the specs only after 24b.
   - The cli-engine container spec check is "if one exists". Name the spec or drop the line.
   - Ordering and file-disjointness are otherwise correct, and the cap of 6 files holds. Batch 23
     reaches 7 with finding 3, so split off the `project.json` and gate-spec files into a
     Batch 23b.

## Answers to the seven questions

1. **Worker pattern.** Exists and works as claimed. The entry in the app instead of a lib is
   justified, and the esbuild `main` can point into `apps/`. Findings 3 and 5 cover the bundle
   wiring.
2. **Two connections.** Safe. WAL is set, writes use `BEGIN IMMEDIATE`, `busy_timeout` is 5000,
   and the fork after `ready()` makes the worker's `applyAll` a no-op. The weak point is the lock
   duration (finding 6).
3. **No main-thread work.** Collectors, `commit` and status writes are off main. Still on main:
   the roots resolution (async fs), the overlap query (made index-friendly in W7), the summary
   reads, and the repository backfill (finding 4).
4. **Live-reader gating.** Double counting is prevented in live mode, because replay rows are
   excluded. Totals do drop on error and on worker failure (finding 1). They also stay stale after
   a catch-up with no worker (finding 2).
5. **Review coverage.** Every Blocking, Serious and Moderate finding is either resolved or
   deferred. The L11 deferral is sound: it only undercounts, and the fix is outside this surface.
   The resolution for L2 is incomplete (findings 1 and 2).
6. **Batch split.** Mostly sound. See findings 3 and 7. `build-usage-import-worker` is required.
   No packaging change is needed.
7. **CLI host.** It compiles and nothing starts there. Its numbers are at risk (finding 2).
