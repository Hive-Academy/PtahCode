# Whole-Diff Code Logic Review (`TASK_2026_2444_0645`, batches F1–F8)

**Verdict:** `REVISE`

## Findings

| Severity | Location | What breaks | Smallest fix |
| --- | --- | --- | --- |
| **Serious** | `libs/backend/auth-providers/src/lib/providers/codex/codex-account-ref.service.ts:31-39`, `apps/ptah-electron/src/di/codex-usage-roots.ts:99-108`, `libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.ts:5-13` | `codexSessionsRootFor(canonicalPath)` calls `realpathSync.native(join(canonicalHome, 'sessions'))`. When any registered or ambient Codex home is valid but has no `sessions/` directory yet (e.g., a newly added managed Codex account from `withManagedAccountDirectory` or a signed-in home before its first rollout), `realpathSync.native` throws `ENOENT`. Both `CodexAccountRefService.usageRoots()` and `electronCodexUsageRoots()` catch all errors and set `coverage = 'partial'`. That forces `CodexSource.read()` (`codex.source.ts:198-199`) and `UsageReconciliationService.listCodexRoots()` (`usage-reconciliation.service.ts:566` -> `finishPartialRootCycle`) into permanent partial coverage (`state = 'importing'`, `cycle_incomplete = 1`), so Codex usage never catches up and the dashboard permanently shows an actionable incomplete-history warning. Every spec in `codex-account-ref.service.spec.ts` and `codex-usage-roots.spec.ts` pre-created `sessions/`, so this normal path was untested. | Distinguish a genuinely absent `sessions` entry from a broken/dangling symlink or escape: resolve `home = realpathSync.native(canonicalHome)` and call `lstatSync(join(home, 'sessions'))`. Only when `lstatSync` throws `ENOENT` (a dangling symlink succeeds `lstatSync` and still fails `realpathSync.native`), return `undefined` (or skip) without marking `coverage = 'partial'`. Any existing non-directory, dangling/escaping symlink, or non-`ENOENT` error (`EACCES`, `EIO`) must continue to throw and mark `coverage = 'partial'`. Add a test for a valid home with no `sessions/` directory yet. |
| **Moderate** | `libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts:536-545`, `libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-protocol.ts:28-34`, `libs/backend/usage-analytics/src/lib/sources/codex.source.ts:24-32` | Both `codexImportRootSchema` and `importRootSchema` allow `routeFingerprint: ''` even when `homePath` is present, and `currentSessions()` gates fingerprint revalidation on `if (entry.routeFingerprint)`. A malformed structured root with `homePath` set and an empty `routeFingerprint` skips physical-identity revalidation instead of failing closed. | In `currentSessions()` (`usage-reconciliation.service.ts:537`), throw when `homePath` is present and `!entry.routeFingerprint`, and refine `codexImportRootSchema` / `importRootSchema` so `homePath !== undefined` requires a non-empty hex `routeFingerprint`. |
| **Minor** | `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.ts:84-86,268` | Outside the diff, `selectedCodexUsageRoots()` (still exported from `cli-agent-runtime/src/index.ts:184`, used only as the default arg of `listCodexRolloutFiles`) and `readCodexRolloutUsage()` (used by `LaneResumeGate` at `lane-resume-gate.ts:108` for resume gating, not ledger attribution) still construct `join(codexHomeDir(), 'sessions')` lexically without `codexSessionsRootFor`. | Not a ledger-attribution bypass, but deprecate/remove `selectedCodexUsageRoots` once no callers rely on it, and consider validating the `sessions` boundary in `readCodexRolloutUsage` if resume gating should share the same containment invariant. |
| **Minor** | `libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts:194`, `libs/backend/cli-engine/src/lib/container.ts:335-343` | Electron tracks launched homes in `ElectronCodexLaunchedHomes` (`apps/ptah-electron/src/di/codex-usage-roots.ts:26-111`) so a selected lane home outside `distinctUsageRoots()` joins discovery (Design Note 2.3, Discoverability). `cli-engine` calls `CodexAccountRefService.refForHome` and `usageRoots()` directly without tracking launched homes; if a CLI lane launches with `HOME=''` and a custom `USERPROFILE` differing from `os.homedir()`, `cli-engine`'s `listCodexRoots()` would not include that launched home. | Only hits the rare `HOME=''` + `USERPROFILE` override case in CLI; if CLI parity with Electron's Discoverability rule is desired, share the launched-home tracker pattern with `cli-engine`. |

---

## Seven Target Defects Summary

1. **Defect 1 (Ledger snapshot):** Fixed. `SessionStatsRepository.readWorkspaceUsageSnapshot` (`session-stats-repository.ts:190-214`) awaits `this.store.ready()` once outside `readInTransaction`, then runs `readWorkspaceUsageGroups` and `readCodexOwnershipEvidence` synchronously in one `BEGIN DEFERRED` / `COMMIT` transaction. `UsageAnalyticsService.summarize` (`usage-summary.service.ts:281-282,580-599`) consumes `snapshot.codexThreads` for checkpoint, lane-window, and replay-count suppression (cloning `replayCounts` per thread so each fallback event consumes one stored replay row). Verified that `'openai-codex'` is not in `GATED_PROVIDER_IDS`, so `readFilter` never excludes Codex replay rows from `groups`.
2. **Defect 2 (Sessions containment):** Fixed on the happy/escape paths, **with one Serious regression on absent `sessions/`** (see Findings table above). `codexSessionsRootFor` (`codex-sessions-root.ts:5-13`) and `resolveCodexSessions` (`codex.source.ts:44-55`) enforce strict containment (`root !== home && root.startsWith(prefix)`) on every use in both `CodexSource` (listing, model lookup, directory/file reads) and `UsageReconciliationService` (listing, pending, fresh, pre-collect, pre-commit).
3. **Defect 3 (Home identity revalidation):** Fixed (with one Moderate defensive gap for empty `routeFingerprint` alongside `homePath`; see Findings table). `UsageReconciliationService.currentSessions` (`usage-reconciliation.service.ts:536-545`) re-stats `home`, recomputes `providerRouteFingerprint`, and rejects mismatches in `listCodexRoots`, the pending branch (`line 339`), the fresh branch (`lines 387, 391`), and `scanFile` before `collect` (`line 821`) and before `commit` (`line 825`).
4. **Defect 4 (CLI lane host wiring):** Fixed. `libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts:194` wires `usageRefForHome: (home) => container.resolve(CodexAccountRefService).refForHome(home)` lazily per call, and `libs/backend/cli-engine/src/lib/container.ts:335-343` wires `listCodexRoots` lazily to `c.resolve(CodexAccountRefService).usageRoots()`.
5. **Defect 5 (Electron lane selected home):** Fixed. `CodexHomeRegistry.identifyHome` (`codex-home-registry.ts:111-127`) resolves the passed home's own route fingerprint when no stored profile matches (missing OS default does not veto a valid selected home), `resolveElectronCodexUsageRef` (`codex-runtime-composition.ts:842-850`) delegates to `electronCodexUsageRef` -> `CodexAccountRefService.refForHome`, and `ElectronCodexLaunchedHomes` (`codex-usage-roots.ts:26-111`) adds launched homes to Electron's import listing.
6. **Defect 6 (Discovery coverage):** Fixed (subject to the `ENOENT` regression in Findings). `warnedUsageDegradation` is removed from `CodexHomeRegistry`; `distinctUsageRoots()` returns `{ roots, coverage }` on every call and propagates through `CodexAccountRefService.usageRoots()`, `electronCodexUsageRoots()`, `CodexSource.roots()`, and `UsageReconciliationService.listCodexRoots()`.
7. **Defect 7 (Durable partial coverage):** Fixed. Migration S0015 adds `cycle_incomplete INTEGER NOT NULL DEFAULT 0`, `UsageReconciliationService.finishPartialRootCycle` writes `{ state: 'importing', cycleIncomplete: true }` without timestamps, `toUsageImportRoots` + `UsageImportWorkerClient` propagate per-provider coverage (including failed refreshes), and `withRootImportStatus` + `importStatusRowStatus` ensure `cycleIncomplete: true` outranks an earlier `caughtUpAtMs`.

---

## Audit Sections A–G

### A. Same defect class elsewhere (single-path invariant)

**Checked:** Repository-wide `ptah_grep` (non-spec `.ts` files) for `CodexUsageRefResolver`, `distinctUsageRoots`, `listCodexRoots`, `resolveElectronCodexUsageRef`, `codexUsageRoots`, `providerRouteFingerprint`, `codexSessionsRootFor`, `SDK_CODEX_HOME_REGISTRY`, `CodexAccountRefService`, `usageRefForHome`, `usageRef`, `accountRef`, `selectedCodexUsageRoots`, `readCodexRolloutUsage`, and `'sessions'` across `apps/ptah-electron/src`, `libs/backend/auth-providers`, `libs/backend/usage-analytics`, `libs/backend/cli-engine`, and `libs/backend/cli-agent-runtime`.

**Found:**
- `CodexUsageRefResolver` is now called in production **only** inside `CodexAccountRefService` (`codex-account-ref.service.ts:17-18,45`), registered in `register-providers.ts:162-163`, and exported from `auth-providers/src/index.ts:56`.
- `distinctUsageRoots` is called in production **only** inside `CodexAccountRefService.usageRoots()` (`codex-account-ref.service.ts:28`).
- All five launch/import paths route through `CodexAccountRefService`: Electron chat (`codex-runtime-composition.ts:915`), Electron lane (`codex-lane-composition.ts:174`), CLI lane (`cli-engine/src/lib/codex-lane-runtime-composition.ts:194`), Electron importer/reader (`phase-2-libraries.ts:331` -> `electronCodexUsageRoots`), and CLI importer/reader (`cli-engine/src/lib/container.ts:338`). `cli-engine` does not instantiate `CodexChatAdapter` / `CodexChatHostPorts`.
- One outside-diff site still constructs `join(codexHomeDir(), 'sessions')` lexically: `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.ts:84-86,268` (`selectedCodexUsageRoots`, unused by `cli-engine`, and `readCodexRolloutUsage`, used only by `LaneResumeGate` at `lane-resume-gate.ts:108`). Recorded as Minor.

### B. Callers outside the diff

**Checked:** `ptah_grep` across all production and spec files for every changed/added/removed exported symbol: `resolveElectronCodexUsageRef`, `distinctUsageRoots`, `listCodexRoots`, `codexUsageRoots` (0 hits — fully removed), `CodexUsageRefResolver`, `codexSessionsRootFor`, `CodexImportRoot`, `CodexRootListing`, `readWorkspaceUsageSnapshot`, `createCliReconciliationSources`. Also ran `npx tsc --noEmit` on `auth-providers`, `persistence-sqlite`, `usage-analytics`, `cli-engine`, and `ptah-electron`.

**Found:** No un-updated callers outside the diff. All production and spec callers of `listCodexRoots`, `distinctUsageRoots`, and `resolveElectronCodexUsageRef` match the updated signatures and return types, and all 5 `tsc --noEmit` checks exited 0.

### C. Transaction safety in `session-stats-repository.ts`

**Checked:** Full read of `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts:190-214,293-304`, `workspace-usage-queries.ts:125-185`, and `provider-turn-queries.ts:334-380`.

**Found:** No finding.
- `this.store.ready()` is awaited once at `session-stats-repository.ts:192` **before** calling `this.readInTransaction(db, ...)`.
- `readInTransaction` (`lines 204-214`) is strictly synchronous (`read: () => T`), calling synchronous `readWorkspaceUsageGroups` and `readCodexOwnershipEvidence` with zero `await`s between `BEGIN DEFERRED` and `COMMIT`.
- Every throw inside `read()` or `db.exec('COMMIT')` enters `catch`, calls `this.rollbackTransaction(db, 'usage read')` (which logs and swallows a secondary `ROLLBACK` error if SQLite already rolled back), and rethrows the original error.
- Because `BEGIN DEFERRED` executes before `try`, if an external transaction is already open on `db`, `BEGIN DEFERRED` throws immediately without leaving a new transaction open or rolling back the outer transaction. Because Node.js is single-threaded and there is no `await` inside `readInTransaction`, concurrent calls cannot interleave inside the transaction, and `readInTransaction` is `private` with no nested callers.

### D. Migration S0015 and `SAVE_IMPORT_STATUS_SQL`

**Checked:** Full read of `libs/backend/persistence-sqlite/src/lib/session-store/session-store-migrations.ts:303-323`, `usage-import-status.ts:13-54`, and `usage-cursor-repository.ts:50-69,174-199`.

**Found:** No finding.
- `S0015_USAGE_IMPORT_COVERAGE` (`session-store-migrations.ts:303-305`): `ALTER TABLE usage_import_status ADD COLUMN cycle_incomplete INTEGER NOT NULL DEFAULT 0;` safely upgrades an on-disk version 14 database, populating existing rows with integer `0`.
- `importStatusRowSchema` (`usage-import-status.ts:18`) parses `cycleIncomplete` with `z.union([z.literal(0), z.literal(1)]).transform(value => value === 1)` — a string `'0'`/`'1'` is rejected, never coerced.
- `SAVE_IMPORT_STATUS_SQL` (`usage-cursor-repository.ts:50-69`) has exactly **18** `?` placeholders: 11 in `VALUES (...)` (`source_id`, `state`, `window_start_ms`, `first_pass_started_at_ms`, `caught_up_at_ms`, `last_pass_at_ms`, `last_error`, `malformed_records`, `skipped_records`, `updated_at_ms`, `cycle_incomplete`) and 7 `CASE WHEN ?` presence flags in `ON CONFLICT(source_id) DO UPDATE SET` (`first_pass_started_at_ms`, `caught_up_at_ms`, `last_pass_at_ms`, `last_error`, `malformed_records`, `skipped_records`, `cycle_incomplete`).
- `saveImportStatus` (`usage-cursor-repository.ts:191-198`) binds exactly **18** arguments in matching order (`1..11` values, `12..18` `provided(...)` flags).

### E. Fail-closed behaviour

**Checked:** `codex-home-registry.ts:108-175,218-263`, `codex-account-ref.service.ts:21-50`, `apps/ptah-electron/src/di/codex-usage-roots.ts:57-111`, `libs/backend/cli-engine/src/lib/container.ts:332-348`, `usage-import-worker-client.ts:321-338`, and `usage-reconciliation.service.ts:536-600`.

**Found:**
- Ownership is never guessed on missing/unreadable store or failed revalidation: `CodexHomeRegistry.usageProfiles()` throws `ProviderAccountStoreError('unavailable-storage')` when `!this.store`, `identifyHome()` returns `{ kind: 'degraded' }` on any store error, multi-match, or `namedRoute` revalidation failure (checking `matchesHome` before revalidation so a replaced named directory never becomes `ambient`), and `CodexAccountRefService.refForHome()` throws `ProviderAccountStoreError('unavailable-storage')` on `'degraded'` or ledger errors.
- `distinctUsageRoots()` returns `{ roots: [], coverage: 'partial' }` when `usageProfiles()` throws, and reserves named paths/fingerprints against ambient even if their revalidation fails.
- Failed root refresh in `UsageImportWorkerClient.checkRoots()` marks both providers `'partial'` until a refresh succeeds.
- One Moderate defensive gap found in `currentSessions()` (`usage-reconciliation.service.ts:537`): an empty `routeFingerprint` paired with `homePath` skips fingerprint verification (see Findings table).

### F. Coverage honesty

**Checked:** End-to-end trace through `CodexHomeRegistry.distinctUsageRoots()` -> `CodexAccountRefService.usageRoots()` -> `electronCodexUsageRoots()` -> `usage-import-start.ts:86-105` -> `toUsageImportRoots()` (`usage-import-worker-protocol.ts:86-126`) -> `UsageImportWorkerClient` (`rootsKey` at `lines 74-80`, `spawn` at `lines 232-233`, `checkRoots` at `lines 321-338`) -> `UsageImportWorkerRuntime.setRoots()` -> `usage-import-worker-composition.ts:74-78` -> `UsageReconciliationService` (`listRoots`, `listCodexRoots`, `validateRoot`, `resolveScanFile`, `saveDiscoveryKey`, `finishPartialRootCycle`, `completeCycle`) -> `UsageAnalyticsService.withRootImportStatus()` (`usage-summary.service.ts:34-44`) -> `importStatusRowStatus()` (`usage-summary-status.ts:100-129`).

**Found:**
- Propagation and precedence are sound: `coverage` travels on both `init` and `roots`, joins `rootsKey`, is tracked independently for Claude and Codex, survives bounded passes and restarts via `discoveryKey.incomplete`, persists `cycle_incomplete = 1` with `state = 'importing'` (omitting timestamps so previous `caughtUpAtMs` and `lastPassAtMs` are retained), and outranks an earlier `caughtUpAtMs` in `importStatusRowStatus()` until a subsequent fully-covered cycle writes `cycleIncomplete: false`.
- **Serious false-positive partial coverage:** `CodexAccountRefService.usageRoots()` and `electronCodexUsageRoots()` treat `ENOENT` on an absent `sessions/` subdirectory of a valid home as `coverage: 'partial'` (see Findings table).

### G. Privacy

**Checked:** Filtered `git diff HEAD -- ':!*.spec.ts' ':!.ptah/*'` for all added log/throw/error lines, and inspected all new non-spec source files (`codex-import-root.ts`, `provider-route-fingerprint.ts`, `codex-account-ref.service.ts`, `codex-sessions-root.ts`).

**Found:** No finding. All new log messages (`usage-import-start.ts:99`, `codex-usage-roots.ts:65`, `usage-reconciliation.service.ts:582`) and thrown errors (`codex-sessions-root.ts:10`, `codex.source.ts:49,63`, `usage-reconciliation.service.ts:543`, `codex-account-ref.service.ts:23,47`) use static text or counts/limits only and contain no Codex home path or account name. Both callers of `codexSessionsRootFor` (`codex-account-ref.service.ts:36`, `codex-usage-roots.ts:105`) catch and discard raw `node:fs` errors without logging or rethrowing them.

---

## Verification Evidence

Commands executed in `/home/abdo/projects/PtahCode/.claude-worktrees/feat-codex-multi-account-finish-0cf95c51c654`:
- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath ...` (5 suites, 54 tests): **PASS**
- `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath ...` (4 suites, 191 tests): **PASS**
- `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath ...` (8 suites, 312 tests): **PASS**
- `npx jest --config libs/backend/cli-engine/jest.config.cjs --runInBand --coverage=false --runTestsByPath ...` (2 suites, 26 tests): **PASS**
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath ...` (5 suites, 87 tests): **PASS**
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json`: **PASS (0 errors)**
- `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json`: **PASS (0 errors)**
- `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json`: **PASS (0 errors)**
- `npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json`: **PASS (0 errors)**
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json`: **PASS (0 errors)**

## Not Verified

- `ptah_get_diagnostics` with 6 files across 6 projects exceeded its 1024 MB memory cap; replaced by per-project `npx tsc --noEmit` above.
- `tsconfig.spec.json` and `npx eslint` were not re-run (spec compilation was exercised by Jest; `eslint` in a lane omits `@nx/enforce-module-boundaries` per known lane constraints).
- Windows-specific filesystem behavior (junctions, case-insensitive `startsWith` on `realpathSync.native` paths) was reviewed by inspection only on this Linux host.
