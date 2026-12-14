Verdict: REVISE
Review family: claude (implementer: codex)

Score: 7/10. The coordinator core (transactions, revision rules, reclaim, manual release) is sound and matches R1-A. One registration defect can make the registry unresolvable in a host without SQLite. One plan gap leaves reservation children without ownership. A score of 8 needs defect 1 fixed. A score of 6 would need a revision or transaction defect, and I found none.

## Defects

1. **Moderate**: `libs/backend/auth-providers/src/lib/providers/register-providers.ts:124`. The registry gets the account store when `c.isRegistered(ProviderAccountStore, true)` is true.
   - Evidence: `libs/backend/auth-providers/src/lib/di/register.ts:330-335` always registers `ProviderAccountStore`, with no branch. Its constructor injects `PERSISTENCE_TOKENS.SQLITE_CONNECTION` (`provider-account.store.ts:130`).
   - Some hosts can run without that connection. The same file guards the store on it (`register.ts:339-340`). cli-engine also checks the connection (`cli-workspace-index.ts:58`, `thoth-runtime.ts:117`).
   - In such a host, the first `resolve(SDK_CODEX_HOME_REGISTRY)` throws a tsyringe resolution error. The registry does not change to the "no account store" mode (FR-15, E-8 "the account store when registered").
   - The spec does not catch this. The new test registers a fake store directly, and the lazy test has no `register.ts` store binding.
   - Fix: give the store only when `c.isRegistered(ProviderAccountStore, true) && c.isRegistered(PERSISTENCE_TOKENS.SQLITE_CONNECTION, true)`. Use the same guard as `register.ts:339`. Add a spec that registers `ProviderAccountStore` by class without `SQLITE_CONNECTION` and expects the registry to resolve with `store === undefined`.

2. **Moderate (plan gap, report to coordinator)**: `codex-home-coordinator.ts:41-50,78-96`. The `codex_home_reservations.child_pid` column exists, but no method writes it.
   - Evidence: R1-A "Child ownership" covers only leases. The `sign-in` and `device-auth` reservations will spawn a `codex login` child that writes `auth.json`.
   - Assume that the host crashes while that child is alive. On Windows, the child outlives its parent (see the comment at `provider-account-host.ts:84-88`).
   - The next writer then sees a dead host and `child_pid = null`. `reclaim` (`:217-224`) deletes the reservation and increments the revision. New leases and `isCurrent === true` results are then allowed, but the orphan child can still change the credentials. The stale-result rule (AC-33/AC-34) is broken in this window.
   - Fix: add `recordReservationChild(routeFingerprint, reservationId, childPid)` with the same positive safe integer rule and `stale-revision` when the row is absent. The batch that spawns `codex login` must record the PID before the child does work. If the coordinator rejects this, write the residual risk in `decisions.md`.

3. **Low**: `codex-home-coordinator.ts:173` with `provider-account-host.ts:96`. This process can leak one of its own leases, for example when a run ends without `releaseLease`. Nothing can then remove that lease until the process restarts.
   - `leaseOwnerGone` never reclaims a row with `owner.pid === current.pid`. `releaseHold` refuses a row with the same machine and pid. The leaked lease blocks every `reserve` (sign-in or sign-out) for that home, and the UI has no escape.
   - Also, `acquireLease` stores the caller's `owner` (`:125`), but `releaseHold` compares the row against `this.host`. If a caller passes an owner other than `CURRENT_LEASE_HOST`, the "this host" protection compares different identities.
   - Fix: either require `owner` to equal `this.host` (and assert it), or document that the R1-C release points must release on every path. Also consider an own-process escape that the admission service controls, for a `runId` with no active run.

4. **Low**: `codex-home-coordinator.ts:249-276`. The `user_version` check runs only when the connection opens.
   - The connection is cached for the life of the process. If a newer build later migrates the file to version 2, this connection continues to write version-1 assumptions. It does not refuse with `unavailable-storage`.
   - Fix (optional): read `PRAGMA user_version` inside each `immediate` transaction and refuse if it is greater than `SCHEMA_VERSION`. The cost is one pragma for each write.

5. **Low**: `codex-home-coordinator.ts:252`. `mkdirSync(..., { mode: 0o700 })` applies the mode only to directories that it creates.
   - It does not tighten an `~/.ptah/state` that exists already. The SQLite file and its `-wal` and `-shm` files are created with the umask default (usually 0644).
   - The columns hold only hashes, UUIDs, caller ids and timestamps. This is acceptable while callers keep `ownerId` and `runId` opaque. Do not put an email or a path into `ownerId`.
   - Fix (optional): `chmodSync(dir, 0o700)` after creation when this process owns the directory, or document the caller contract for `ownerId`.

6. **Low**: Prettier reports style issues in all four changed TypeScript files (`npx prettier --check`). ESLint passes. If lint-staged formats these files at commit, no action is necessary. Otherwise run Prettier in the fix round (as for B4c, D-23 item 3).

## Checked and fine

- **Transactions.** Every write goes through `immediate` (`:238-247`). That function runs `BEGIN IMMEDIATE`, then runs the operation, then runs `COMMIT`. `finally` rolls back when `db.inTransaction` is still true, which covers an operation error and a failed `COMMIT`. A `BEGIN` failure throws before the `try`, so no rollback runs on a transaction that never started. No operation calls `write` again, and better-sqlite3 is synchronous, so a reused connection never gets a nested `BEGIN`.
- **Connection setup.** `busy_timeout = 5000` is set before the first read. WAL is required (`!== 'wal'` refuses). A `user_version` greater than 1 refuses with `unavailable-storage` before any write, and the test at spec `:234-241` proves the version stays 999. Migration runs inside `BEGIN IMMEDIATE` and checks the version again under the lock, so two first openers are safe. SQLite DDL and `user_version` are transactional. A failed open closes the handle and leaves `this.database` unset, so the next call tries again.
- **Lazy open.** The constructor does no I/O. The registration spec proves that `homedir()` is not called and that `~/.ptah` is not created at registration or resolution.
- **Error handling.** `read` maps every error to `ProviderAccountStoreError('unavailable-storage')` with the fixed message. The commit-failure test puts the file path in the raw error and proves that the path does not reach the thrown error. The code has no fallback file, and the spec at `:225-232` proves that the factory is not called when the directory fails.
- **Schema writes on a read path.** A read writes the schema only while `user_version < 1`, so only once in the life of the file. After that, a read runs only pragmas and SELECTs. Setting `journal_mode = WAL` again is a no-op. Under contention, a read can wait at most 5 s during that one first migration and then fail with `unavailable-storage`. A read never changes a revision. The spec at `:206-223` proves that reads succeed while another connection holds the write lock and that `data_version` stays the same. I accept the implementer's decision.
- **Revision rules.** `reserve` increments the revision. `releaseReservation` increments it only when the route and id both match, and returns `false` otherwise. A stale completion after a replacement started is dropped (spec `:106-115`). `acquireLease` reclaims, refuses `busy` under a reservation, then compares `expectedRevision` (`stale-revision`), all in one transaction. A lease does not change the revision. `currentEpoch`, `isCurrent` and `listHolds` do not write.
- **`isCurrent`.** One SELECT statement checks that the revision is unchanged and that no reservation exists. The single statement gives a consistent snapshot, and an unknown route is revision 0. The test checks both host directions (spec `:47-66`).
- **Reclaim.** `reclaim` uses `leaseOwnerGone` with the injected `exists` probe. Another machine, a null pid or machine, a live host, or a live child stays `busy` (spec `:140-161`, all five cases). The reclaim of a dead reservation increments the revision, and the reclaim of a dead lease does not. This is correct:
  - Without the increment, a probe that read revision R+1 during the dead mutation becomes current again after the reclaim, although it read half-written credentials. Spec `:127-138` proves the drop.
  - A lease never mutates credentials, so reclaiming a lease has nothing to invalidate.
  - A reclaim commits even when the call then returns `busy` or `stale-revision`. This is correct, because the death proof does not depend on the outcome.
- **`releaseHold`.** It refuses without `confirm === true`. It matches the route, kind and id. It refuses a row with the same machine and the same pid as `this.host`. It deletes one row and increments the revision in one transaction, and a second release returns `false` (spec `:175-204`).
- **`recordLeaseChild`.** It accepts only a positive safe integer and throws `RangeError` for 0, -1, 1.5, NaN, Infinity and MAX_SAFE_INTEGER+1. A missing lease throws `stale-revision`.
- **Ids and stored data.** Ids come from `randomUUID()`. Timestamps come from `Date.now()`, and `ageMs` is clamped at 0. The machine value is the SHA-256 hash from `computeLeaseMachine`, not the host name. No key, token or path is stored or logged. The coordinator never picks, rotates, fails over or pools accounts, because every method acts on a fingerprint that the caller gives.
- **Registration (E-8).** The coordinator, the registry and `CodexUsageRefResolver` each register only when `isRegistered(token, true)` is false, so local and inherited host bindings stay (spec `:57-88`). The coordinator is a lazy `instanceCachingFactory` on `join(homedir(), '.ptah', 'state', 'codex-home-coordination.sqlite')` with `defaultBetterSqlite3Factory`. The registry gets the coordinator as `CodexCredentialRevisionReader` and looks up the store when it is first resolved (spec `:69-79`). None of this is inside an account-store branch.
- **Token.** Compared with `HEAD`, `tokens.ts` adds only `SDK_CODEX_HOME_COORDINATOR`. The other lines in the diff against `main` come from earlier commits on the branch.
- **Tests.** The tests use two real better-sqlite3 connections on one file, check both orders, use an injected `exists` probe for reclaim, and cover an unavailable directory, a newer `user_version` and a failed commit, both before and after initialization.

## What I ran

| Command | Result |
| --- | --- |
| `env -u NO_PROXY -u no_proxy npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath .../codex/codex-home-coordinator.spec.ts .../register-providers.spec.ts` | Passed: 2 suites, 37 tests (log `.ptah/tmp/b4b-review-jest.log`) |
| `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json` | Passed, exit 0 |
| `npx eslint` on the 4 changed `.ts` files and `tokens.ts` | Passed, exit 0 |
| `npx prettier --check` on the 4 changed `.ts` files | 4 files have style warnings (defect 6) |
| Read: coordinator and spec (whole), `git diff main` of registration, spec and tokens, `git diff HEAD` of tokens, `provider-account-host.ts:40-110`, `codex-home-registry.ts` constructor and `readRevision`, `di/register.ts:95-110,320-340`, `provider-account.store.ts:130`, `.ptah/tmp/r1a.md`, decision E-8, `B4b-report.md` | n/a |
