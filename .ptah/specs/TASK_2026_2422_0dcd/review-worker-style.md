# Worker-phase style review - TASK_2026_2422_0dcd

Range `2429ce4976^..c8fa39d77e` (74 files). I read the Electron side (factory, entry, parent-port guard, composition, start, DI diff, shutdown diff, project.json), the runtime/client/protocol/port, the persistence-sqlite helpers (prepared-statement-cache, usage-import-status, migration S0013, worktree-path-key parity spec) and the barrel diffs. I compared them with the search-worker and WAL-checkpoint precedents. I did not read every query-module and spec body line by line. The remaining uncertainty is mainly the three query modules, usage-summary.service and usage-source-gating.

Verdict: **REVISE**. There are no Blocking findings. There are 3 Serious findings (dead in-process path, duplicated helpers, over-wide worker bundle graph) and several Moderate and Minor ones.

## Serious

### S1. The in-process start path is still live at shutdown and still registered
- `apps/ptah-electron/src/di/container.ts:70-72`: `stopUsageReconciliation()` runs `isRegistered(UsageReconciliationService)` and then `resolve(UsageReconciliationService).stop()`.
  - `registerUsageAnalytics` (`libs/backend/usage-analytics/src/lib/di/registration.ts:43`) still does `registerSingleton(UsageReconciliationService)`. So `isRegistered` is always true.
  - Quit therefore constructs the in-process service graph (collectors, cursor repository, import collectors) only to call `stop()` on something that never started.
  - That is wasted work on the quit path, and it is a hidden second owner of the import.
- `apps/ptah-electron/src/di/phase-2-libraries.ts:303-320`: `CLAUDE_COLLECTOR`, `CODEX_COLLECTOR` and `CURSOR_STORE` are registered only for that dead service. `SOURCES` is still needed because `usage-import-start.ts:120` resolves it for the roots.
- The comment at `phase-2-libraries.ts:322-324` ("The service registrations above stay so the CLI-shaped service resolves") describes the `platform-cli` benchmark, not Electron. `expected-resolvable.ts:182` keeps `USAGE_RECONCILIATION_SERVICE` as an expected Electron resolvable for the same reason.
- Fix:
  - Drop the `UsageReconciliationService` resolve and stop from `ElectronDIContainer.stopUsageReconciliation`.
  - Drop the Electron-side `CLAUDE_COLLECTOR`, `CODEX_COLLECTOR` and `CURSOR_STORE` registrations.
  - Drop the `USAGE_RECONCILIATION_SERVICE` row from `expected-resolvable.ts`.
  - Keep the singleton only where `platform-cli` or `cli-engine` needs it. Do this by moving `registerSingleton(UsageReconciliationService)` out of the shared `registerUsageAnalytics`, or by having `cli-engine` register it.
  - If you keep the registration deliberately, fix the comments so they say why.

### S2. `toTransferableLogContext` is copied from the search worker, and its sibling helpers drift
- `libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-protocol.ts:85-96` is a line-for-line copy of `libs/backend/memory-curator/src/lib/search-worker.protocol.ts:441-460`. The copy is also **exported from the usage-analytics barrel** (`index.ts`), which makes a third public name for the same helper.
- Related duplications:
  - The `{name,message,stack}` error schema and rebuild-an-Error logic (`usageImportWorkerErrorSchema`, `forwardWorkerLog` at `usage-import-worker-client.ts:68-84`) mirror `serializeWorkerError` in the search protocol.
  - `UsageImportWorkerLogger` (`usage-import-worker.port.ts:27`) is the same debug/info/warn/error shape that every worker redefines, and the shape also exists in the search precedent.
  - Both persistence-sqlite constructors now spell `Pick<Logger,'debug'|'info'|'warn'|'error'>` inline (`session-store-database.ts:35`, `migration-runner.ts:54`).
- Fix:
  - Move the log-context sanitiser and the error serialiser to one shared home. `platform-core` is the natural place because both libs already depend on it. Have both workers import it.
  - Export one named logger type (for example `WorkerLogger`) and use it in the two persistence-sqlite constructors.
  - Remove `toTransferableLogContext` from the usage-analytics barrel.

### S3. The worker bundle pulls a graph the code claims it does not have
- `usage-import-worker-composition.ts:18` says "No `electron` import anywhere in this graph (Assumption A1)". But `project.json:197-233` externalises `electron`, `@anthropic-ai/claude-agent-sdk`, `@openai/codex-sdk`, `@cursor/sdk`, `@parcel/watcher`, `@huggingface/transformers` and `kokoro-js`.
- The same target aliases `vscode` to `libs/backend/cli-engine/src/lib/shims/vscode-shim.ts`. The search-worker and WAL-worker targets have neither the externals nor the alias, and they bundle only their own lib.
- The cause is the barrel imports in the composition: `@ptah-extension/agent-sdk`, `@ptah-extension/cli-agent-runtime` and the `@ptah-extension/platform-electron` barrel. The barrel exports `registerPlatformElectronServices`, the dialogs, the notifications and more.
- This is a Nx boundary and "do not spread the vscode leak" smell. A worker that only needs `ElectronFileSystemProvider.realpath` and two collectors loads, parses and shims the whole host graph on every spawn and respawn. That costs bundle size and cold start. It also hides a real `electron` or `vscode` import if one is added later.
- Fix:
  - Import the minimal pieces through secondary entry points or deep lib exports. A candidate is a `platform-electron` entry for the file-system provider, or a plain `node:fs/promises` `realpath` in the composition.
  - Then drop the alias and the unneeded externals from the target, so that "no electron" is true and enforceable.
  - If the leak cannot be avoided, state it honestly in the comment and keep a bundle gate that fails when `electron` or `vscode` appears in the bundle.

## Moderate

### M1. Plan-internal labels in code comments are unintelligible without the plan
- Examples: "Revision 2, N3" (`usage-import-worker-client.ts:15`), "(A3)" (`usage-import-worker-runtime.ts:17,34`), "Assumption A1" and "W2, Revision 1" (`usage-import-worker-composition.ts:18,48`), "D-7, W6" (`usage-summary-status.ts:34`), "plan D-4/D-5/D-7/D-8" (`usage-analytics-sql.ts:67`, `usage-summary.service.ts:29,595`, `import-collector-ids.ts:2`).
- These point at an addendum that is not in the repo history a future maintainer will read. The `TASK_2026_2254_b94b` references in `phase-2-libraries.ts` and `container.ts` are fine, because they name a task folder.
- Fix: replace each label with the reason in a sentence, or the task id plus the document name.

### M2. Barrel over-export (`libs/backend/usage-analytics/src/index.ts`)
- No source outside the lib uses these exports: `usageImportInitPayloadSchema`, `usageImportRootsSchema`, `usageImportLogLevelSchema`, `usageImportWorkerErrorSchema`, `usageImportWorkerInboundSchema`, `usageImportWorkerOutboundSchema`, `MAX_IMPORT_PATH_LENGTH`, `MAX_IMPORT_ROOTS`, `SLOW_COMMIT_MS`, `STALE_IMPORT_MS`, `GATED_PROVIDER_IDS`, `planProviderReads`, `UsageImportPragmaDatabase`, `UsageImportService`, `UsageImportComposeHooks`, and 8 of the 9 `USAGE_IMPORT_*_MS` constants.
- The app uses `USAGE_IMPORT_PASS_QUIET_MS` (in a spec only), `UsageImportWorkerClient`, `UsageImportWorkerRuntime`, `createImportCollectors` and the compose and root types.
- The search and WAL precedents export the client, runtime and port types, not their schemas or timing constants.
- Fix: export only what the app imports (the client, the runtime, `UsageImportCompose` and its direct dependencies, the port types, `createImportCollectors`). A spec that needs a constant can deep-import it from its own lib.

### M3. `DI -> activation` import direction
- `phase-2-libraries.ts:185` and `expected-resolvable.ts:56` import `USAGE_IMPORT_WORKER_CLIENT` and `createUsageImportWorkerClient` from `../activation/usage-import-start`. The DI layer now depends on an activation module, which itself imports `../di/repository-backfill-availability`. That is a cycle in spirit.
- The `ElectronUsageImportWorkerFactory` and the token live in different places, and the wal-checkpoint and search precedents keep their tokens and clients out of the activation file.
- Fix: move the token and `createUsageImportWorkerClient` into `apps/ptah-electron/src/usage-import/` (or a `di` file). Leave only `startUsageImportAfterMigrations` and the handle in `activation/`.

### M4. Parent-port guard differs from the precedent
- `usage-import-worker.parent-port.ts:30` uses `Reflect.get(process, 'parentPort')`. The search guard (`search-worker.parent-port.ts`) and the WAL guard use `'parentPort' in process ? process.parentPort : undefined`. The interface is also named `UsageImportParentPort` against the precedent's `ElectronParentPortLike`.
- The behaviour is the same, but there are three copies of the guard in three shapes. The guard's third copy is a reason to share one in `platform-core`. The same S2 move could carry it.
- Fix: at minimum adopt the same expression and name. Better, share the guard.

### M5. Test fixture falls back to the real home directory
- `usage-import-worker-composition.spec.ts:26`: `homedir: () => mockHome.dir || actual.homedir()`.
- `mockHome.dir` is set synchronously at module load (line 48), so it is normally set. But the `||` silently reads the developer's real transcripts if the assignment is ever reordered or removed. The spec header says that must never happen.
- Fix: make the mock throw when `mockHome.dir` is empty (`if (!mockHome.dir) throw ...`).
- Positive: the collector specs inject `home` explicitly and the composition spec redirects `os.homedir`. I found no spec that reads the real home.

### M6. Test-helper duplication
- `openNodeSqlite` and `sqlValue` (`usage-import-worker-composition.spec.ts:55-110`) are another copy of the `node:sqlite` adapter used by `bot-retention.spec.ts`, `sqlite-bot-repository.spec.ts` and others. The header says "as the session-store specs do".
- Fix: promote one adapter to `libs/backend/persistence-sqlite/src/lib/testing/` and import it.

## Minor

- `usage-import-worker-client.ts:35-43`: nine `USAGE_IMPORT_*` constants are `export`ed so that tests can read them. See M2. Keep them internal, or group them in one frozen `USAGE_IMPORT_TIMING` object.
- `usage-import-worker-runtime.ts` (`instrumentCursorStore`): optional methods are re-bound one by one with `if (store.x) wrapped.x = store.x.bind(store)`. A new optional method on `ReconciliationCursorStore` would be silently lost. A spread of the store plus an override of `saveCursor` is safer.
- `electron-usage-import-worker-factory.ts:15` exports `USAGE_IMPORT_WORKER_FILE`. This matches the WAL precedent, so it is fine. The `__dirname` fallback at `phase-2-libraries.ts:327` (`globalThis as unknown as {__dirname?}`) is a third inline copy of the same cast (lines 511 and 1018). A `resolveBundleDir()` helper would remove them.
- `usage-import-worker-composition.ts:55-62`: the local `disableAutoCheckpoint` duplicates `applyWalAutoCheckpointPragma` in `libs/backend/persistence-sqlite/src/lib/wal-checkpoint/wal-autocheckpoint-pragma.ts`, with different error handling. That helper is not exported from the barrel. Export it and reuse it, or note why it is separate.
- `session-stats-repository.ts` is 678 lines against the 700 `max-lines` warn. It is split by responsibility into `provider-turn-queries`, `repository-usage-queries`, `workspace-usage-queries` and `usage-analytics-sql`, which is sound. `usage-reconciliation.service.ts` (557) and `usage-summary.service.ts` (637) are close to the limit, so the next addition should split.
- `prepared-statement-cache.ts`: a keyed `WeakMap` on the connection works. If `slow-statement-timing` wraps the db, the statements belong to the wrapper. The doc comment says "closed and dropped", but a closed connection kept alive elsewhere keeps its statements. Low risk. Say so in the comment.
- `worktree-path-key.parity.spec.ts` opens `node:sqlite` directly and documents one known gap. That is honest and not vacuous, since it asserts both sides.

## Consistency with the precedents (checked)

| Aspect | Verdict |
| --- | --- |
| Factory (`ElectronUsageImportWorkerFactory` and `ElectronUtilityWorkerProcess.fork`) | PASS - same shape as the search and WAL factories |
| Entry plus guard imported first plus `reflect-metadata` second | PASS (guard expression differs, see M4) |
| Zod protocol with inbound and outbound discriminated unions | PASS, and the `log` and error-schema duplication is S2 |
| Client owns backoff, respawn and bounded dispose | PASS |
| Three-place worker wiring (`project.json` target in three lists, ESM gate, guard text) | PASS (`esm-bundle-gate.spec.ts` updated) |
| Shutdown budget and `requiresDeferredDisposal` | PASS (`shutdown.ts:763-843`) |
| Port types `I*` and `export type` | PASS |
| New migration `S0013` appended, named like its neighbours | PASS |
| New `as any`, `@ts-ignore` or `eslint-disable` | None found in the files I read. Remaining casts: `globalThis as unknown as {...}` (precedent) and `Reflect.get`. |

## Test quality
- The runtime, client, composition, gating and aggregate-rebuild specs assert concrete behaviour. I found no vacuous test and no `.skip` apart from the gated perf spec (`usage-import-commit.perf.spec.ts:51`, which skips unless `PERF_ENABLED` is set) and the optional driver (`opencode-db.collector.spec.ts:26`).
- The perf spec only guards a regression when its env flag is set. It should say in its header that CI does not run it, or it should be wired to a named script.

## Verdict
**REVISE.** Resolve S1 first: the dead in-process construction on quit is a real behavioural cost, and it contradicts the stated architecture. Then S2 and S3. M2 and M3 are quick and cheap to do in the same pass.
