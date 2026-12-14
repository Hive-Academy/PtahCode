# Independent Review — PR #1769 Round 6 Uncommitted Change Set

Reviewed workspace: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-codex-multi-account-finish-0cf95c51c654` (branch `feat/codex-multi-account-finish`, uncommitted diff of 21 modified files plus untracked `libs/backend/cli-engine/src/lib/cli-account-database.ts`).

---

## Finding 1 — CLI Codex lane lazy account database open

**Verdict: `closed` (with lifecycle and edge-case defects below; fail-closed invariant preserved)**

The core defect is closed: `registerCliCodexLaneFactory` now awaits `openAccountDatabase()` before calling `CodexAccountRefService.refForHome(home)` (`libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts:127,198-201`). `createCliAccountDatabaseOpener` (`libs/backend/cli-engine/src/lib/cli-account-database.ts:20-46`) never reports ownership itself and swallows open failures so `refForHome` still runs against the closed connection and fails closed with `ProviderAccountStoreError('unavailable-storage')` (`libs/backend/auth-providers/src/lib/providers/codex/codex-account-ref.service.ts:28-41`).

### Defects in this fix

1. **Leaked SQLite handle on `thoth: 'off'` teardown (lifecycle)**
   - `with-engine.ts:411,416-431` only sets `ctx.thothRefs` when `thothTier !== 'off'`, and `with-engine.ts:479-492` only calls `disposeThoth` (which calls `sqliteConnection.close()`, `libs/backend/cli-engine/src/lib/bootstrap/thoth-runtime.ts:211-212`) when `ctx.thothRefs` is truthy.
   - Neither `shutdownHostRuntime` (`libs/backend/cli-engine/src/lib/bootstrap/shutdown-host-runtime.ts:180-210`) nor `defaultDispose` (`libs/backend/cli-engine/src/lib/bootstrap/with-engine.ts:637-641`) closes `PERSISTENCE_TOKENS.SQLITE_CONNECTION`, and `SqliteConnectionService` does not implement `dispose()`.
   - Consequently, opening SQLite lazily on the default `thoth: 'off'` tier leaves the WAL connection open through teardown until process exit (and leaks handles across multiple `withEngine` runs in-process).

2. **Resolved no-op promise cached permanently if `SQLITE_CONNECTION` is absent at first call (or closed later)**
   - `libs/backend/cli-engine/src/lib/cli-account-database.ts:26,39-44`: `opened ??= openAccountDatabase(container)` caches the resolved promise even when `container.isRegistered(PERSISTENCE_TOKENS.SQLITE_CONNECTION, true)` returned `false` (line `39`) or `connection.isOpen` was `true` and later closed (line `44`).
   - `libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts:195` explicitly notes that SQLite may register after composition. If a call occurs before registration, `opened` permanently caches the no-op resolution and never opens SQLite on later calls.

3. **Unconditional `opened = undefined` in `catch` (minor defensive concurrency gap)**
   - `libs/backend/cli-engine/src/lib/cli-account-database.ts:26-31`: `opened = undefined` does not check `if (opened === attempt)`. Under strict JS microtask FIFO, two direct waiters on the same rejected promise run their `catch` handlers back-to-back before either caller resumes, so this is hard to trigger directly, but guarding `opened === attempt` prevents a stale rejection from ever clearing a newer in-flight attempt.

---

## Finding 2 — Account removal invalidation & worker roots epoch

**Verdict: `not closed` (two concurrency windows still allow commits under a removed account's reference)**

The design—`ProviderAccountStore.onProfileRemoved` (`libs/backend/auth-providers/src/lib/accounts/provider-account.store.ts:154-157,466-476`), Electron wiring in `startUsageImportAfterMigrations` (`apps/ptah-electron/src/activation/usage-import-start.ts:95-109,138-139`), `UsageImportWorkerClient.invalidateRoots()` (`libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-client.ts:192-197`), and the snapshot `epoch` (`libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-runtime.ts:59-78,196-203`)—addresses the right places and does not weaken fail-closed behavior. However, two real async races remain open:

### Defects in this fix

1. **`invalidateRoots()` silently drops removals while the worker is `'starting'` (Major concurrency bug)**
   - `libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-client.ts:192-197`:
     ```ts
     invalidateRoots(): void {
       const child = this.process;
       if (this.health !== 'running' || !child) return;
     ```
   - During `spawn()` (`usage-import-worker-client.ts:230-263`), `this.health` is `'starting'` across `await init()` (line `236`) and across the entire worker boot/composition until the worker posts `{ type: 'ready' }` (`usage-import-worker-client.ts:269-279`).
   - If an account is removed after `init()` reads the account store (or after `{ type: 'init' }` is sent) and before `{ type: 'ready' }` arrives, `invalidateRoots()` returns without queueing a re-check. When `{ type: 'ready' }` arrives (`269-279`), `this.health` flips to `'running'` with no re-check, so the worker scans and commits rows under the removed profile's `accountRef` for up to 10 minutes.
   - Because `apps/ptah-electron/src/activation/usage-import-start.ts:138-139` calls `client.start(init)` and immediately subscribes `watchRemovals()`, this window is open on every startup and every worker respawn.

2. **`validateRoot` checks `epoch` BEFORE `await this.currentSessions(...)`, not after (Major concurrency bug)**
   - `libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts:542-561`:
     - Line `548` checks `entry.epoch !== this.sources.codexRootsEpoch?.()`.
     - Line `554` then suspends on async filesystem I/O: `if (await this.currentSessions(entry, entry.homePath) === entry.canonicalRoot) return true;`.
     - If the host's `{ type: 'roots' }` IPC message arrives while `currentSessions` is awaiting I/O, `UsageImportWorkerRuntime.setRoots` (`usage-import-worker-runtime.ts:196-203`) increments `this.roots.epoch`, yet `validateRoot` returns `true` without re-checking `entry.epoch`, and `scanFile` (`usage-reconciliation.service.ts:829-830`) immediately executes `await this.cursors.commit(chunk.next, chunk.events)` under the stale `accountRef`.
   - Re-checking `entry.epoch === this.sources.codexRootsEpoch?.()` synchronously after `await this.currentSessions(...)` (before returning `true`) closes this window.

3. **Failed `checkRoots()` during invalidation keeps the removed owner's roots**
   - `libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-client.ts:352-353,366`: if `init()` throws during an invalidation-triggered `checkRoots`, the `catch` block resends `this.sentRoots` (which still contains the removed profile) with `coverage: partial`. Worse, if `this.sentRoots` already had `{ claude: 'partial', codex: 'partial' }`, `key === this.sentRootsKey` (`366`) suppresses sending `{ type: 'roots' }` altogether, so the worker's `epoch` never advances and it continues committing under the removed profile until the next interval.

---

## Finding 3 — `CodexHomeRegistry.distinctUsageRoots` configured-path match

**Verdict: `closed` (one cross-platform edge case noted; fail-closed invariant strengthened)**

`libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.ts:171-175` now compares `profile.canonical_route === configuredPath` in addition to `matchesHome(profile, canonicalPath, routeFingerprint)`, matching `identifyHome` (`117-118`). A registered named home replaced by a symlink to an unclaimed directory is no longer emitted as an ambient root, and `namedRoute` (`183`) fails it closed with `coverage = 'partial'`.

### Residual edge case

- `configuredPath` is `this.ambientResolver.path` (`path.resolve(...)`), whereas `profile.canonical_route` is canonicalized with `realpathSync.native` (`libs/backend/auth-providers/src/lib/accounts/provider-account-route.ts:34`). If a parent directory of `CODEX_HOME` is a symlink (e.g., `/tmp` -> `/private/tmp` on macOS, or a symlinked `$HOME`), `profile.canonical_route === configuredPath` compares `/private/tmp/named` to `/tmp/named` and evaluates to `false`, allowing the symlink target to enter discovery as an ambient root.

---

## Finding 4 — `CodexHomeResolver` preserving absolute `CODEX_HOME` with trailing space

**Verdict: `closed` (fail-closed invariant preserved; minor residual asymmetries noted)**

`libs/backend/auth-providers/src/lib/providers/codex/codex-home-resolver.ts:13-18,41-42` keeps any `isAbsolute(value)` path verbatim (preserving trailing spaces) while still trimming non-absolute values so blank values fall back to `~/.codex`.

### Residual asymmetries

1. **Relative `CODEX_HOME` ending in a space**: `CodexHomeResolver` trims non-absolute values (`codex-home-resolver.ts:15-17`), whereas the lane (`libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts:148-154`, `apps/ptah-electron/src/di/codex-lane-composition.ts:132-140`) passes `input.env['CODEX_HOME']` verbatim to `canonical(...)`.
2. **Whitespace-only `CODEX_HOME`**: `CodexHomeResolver` falls back to `~/.codex`, whereas the lane only rejects `input.env['CODEX_HOME'] === ''` (`codex-lane-runtime-composition.ts:142`, `codex-lane-composition.ts:132`), so `'   '` resolves to `<cwd>/   ` rather than being refused.

---

## Same defect class elsewhere

1. **Same class as Finding 4 — `resolveCodexHome` still trims `CODEX_HOME` unconditionally**
   - `libs/backend/codex-runtime/src/lib/codex-home-path.ts:5-12` (line `10`):
     `environment['CODEX_HOME']?.trim() || join(homeDirectory(), '.codex')`
   - Active callers include:
     - `apps/ptah-electron/src/di/codex-account-probe-composition.ts:33` (`electronCodexAccountHome`)
     - `libs/backend/auth-providers/src/lib/providers/codex/codex-auth.service.ts:26`
     - `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts:361` (`readAccountStatus`)
   - For any absolute `CODEX_HOME` ending in a space, these callers still resolve a different directory than both `CodexHomeResolver` and the Codex lane.

2. **Same class as Finding 1 — CLI usage reconciliation reads `CodexAccountRefService` without opening the account database**
   - `libs/backend/cli-engine/src/lib/container.ts:332-348` (`createCliReconciliationSources`, line `338`): `listCodexRoots` calls `c.resolve(CodexAccountRefService).usageRoots()` without calling `createCliAccountDatabaseOpener`. On the default `thoth: 'off'` tier (when no Codex lane launch has opened SQLite first), `usageRoots()` hits the closed database and degrades to `{ roots: [], coverage: 'partial' }`.

3. **Same class as Finding 3 — `CodexHomeRegistry.identifyHome` parent-symlink comparison**
   - `libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.ts:118` compares `profile.canonical_route === canonicalHome` directly without canonicalizing the parent directory of `canonicalHome`.

---

## Test quality

All new and updated tests would fail without their respective production changes and generally assert observable behavior rather than private internals, with the following specific coverage gaps:

- **`libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.spec.ts:60-128`**:
  - Tests lazy open order, retry after failed open, reuse after success, and absent SQLite registration.
  - **Gaps**: (a) `refForHome` is mocked to return `'ambient:fixture'` even when `open === false`, so the test does not exercise real fail-closed refusal against a closed connection; (b) no test for two concurrent launches sharing one `openAndMigrate` call (or concurrent failure + retry); (c) no test for `SQLITE_CONNECTION` registered after an initial call.
- **`libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-client.spec.ts:137-195`**:
  - Tests immediate invalidation inside the 10 min interval, queued re-check when a check is in flight, and no-op before `start()`.
  - **Gap**: no test for `invalidateRoots()` arriving while `health === 'starting'` (which would have caught Finding 2 defect #1).
- **`libs/backend/usage-analytics/src/lib/usage-reconciliation.spec.ts:193-222`**:
  - Tests discarding a chunk when `epoch` changes during `codex.collect` and committing when `epoch` is unchanged.
  - **Gap**: does not bump `epoch` while `await this.currentSessions(...)` is suspended inside `validateRoot` (which would have caught Finding 2 defect #2).
- **`apps/ptah-electron/src/activation/usage-import-start.spec.ts:209-238`**:
  - Solid behavioral tests for removal subscription, `invalidateRoots()` call, `dispose()` unsubscription, and absent `ProviderAccountService`. Minor gap: does not cover `ProviderAccountService` resolution throwing.
- **`libs/backend/auth-providers/src/lib/accounts/provider-account.store.spec.ts:123-141`**:
  - Strong real-SQLite behavioral test covering refused removal (no event), failing listener isolation, committed removal delivery, and unsubscribe.
- **`libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-runtime.spec.ts:195-239`**:
  - Verifies epoch increments on valid `roots` updates and stays unchanged on invalid messages.
- **`libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.spec.ts:151-152`**:
  - Verifies redirected named home is excluded from `distinctUsageRoots()` with `coverage: 'partial'`. Gap: uses an already-canonical parent path, so symlinked-parent mismatch is untested.
- **`libs/backend/auth-providers/src/lib/providers/codex/codex-home-resolver.spec.ts:30-34`**:
  - Verifies trailing space on an absolute `CODEX_HOME` is preserved.

---

## Privacy

Checked all 21 modified files (via `.ptah/tmp/round6-diff.patch` / `git diff`) and untracked `libs/backend/cli-engine/src/lib/cli-account-database.ts`:
- No real user home paths (`/home/...`, `/Users/...`, `C:\Users\...`), no real usernames, no email addresses, and no real account names appear in any changed or added tracked/code file.
- All test paths and identifiers are synthetic (`/tmp/codex-home`, `/synthetic/codex`, `resolve('synthetic-env-home')`, `profile-one`, `Work`, `Personal`).

---

## What could not be checked

- **Runtime execution**: No Jest specs, `tsc --noEmit`, or ESLint runs were executed; this review is based on static inspection of the full diff, untracked file, and surrounding callers/implementations.
- **Non-code untracked artifacts**: `.ptah/specs/TASK_2026_2444_0645/impl/visual/` and `.ptah/specs/TASK_2026_2444_0645/impl/open-findings-round6.md` were not inspected.
