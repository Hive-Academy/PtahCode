Verdict: APPROVED
Review family: claude (implementer: codex)

Scope: revise round 1 of 2 for batch B4b. I checked each defect of `code-logic-review-B4b.md` against decision D-24, and I looked for new defects that the fixes cause. I read the coordinator and its spec in full, and the `git diff main` of `register-providers.ts` and its spec.

## Defects

1. **Closed.** `libs/backend/auth-providers/src/lib/providers/register-providers.ts:150-152` (diff hunk at `@@ -101`) gives the account store only when `c.isRegistered(ProviderAccountStore, true) && c.isRegistered(PERSISTENCE_TOKENS.SQLITE_CONNECTION, true)`. The check runs in the registry factory at first resolution, so a late registration still counts.
   - `register-providers.spec.ts` "looks up the optional account store when the registry is first resolved" registers both tokens after `registerProviders` and proves that `store.find` is called.
   - `register-providers.spec.ts` "uses no-store mode when the account store class is registered without SQLite" registers `ProviderAccountStore` by class, asserts that `SQLITE_CONNECTION` is absent, resolves the registry without a tsyringe error, and gets `named-unavailable`. This is the exact case of the first review.
2. **Closed.** `codex-home-coordinator.ts:121-136` adds `recordReservationChild(routeFingerprint, reservationId, childPid)`. It uses the same `assertChildPid` rule (`:65-68`) before storage access. The `UPDATE` matches both the fingerprint and the reservation ID in one `write` transaction, and zero changes throw `stale-revision`.
   - Reclaim honors the child: `readHolds` (`:296-297`) selects `child_pid AS childPid` for reservations, and `leaseOwnerGone` (`provider-account-host.ts:97`) keeps a hold while `exists(childPid)` is true.
   - Spec `codex-home-coordinator.spec.ts:177-191` proves a dead host with a live child stays `busy`, the revision does not change, and `isCurrent` stays false. Spec `:193-218` proves a dead host and dead child are reclaimed with a revision increment. Spec `:220-234` covers a wrong fingerprint, an unknown ID and a released reservation. Spec `:236-252` covers the six invalid PIDs and proves `child_pid` stays null.
3. **Closed.** `codex-home-coordinator.ts:159-161` refuses an owner whose `pid` or `machine` differs from `this.host`, with the fixed message `Lease owner must match the coordinator host.`, before any storage access. Spec `:124-134` tests a same-machine peer and a remote host, and proves the factory is not called. The `releaseHold` "this host" protection (`:259-263`) now compares the same identity that `acquireLease` stores. The release rule for every run path is in D-24 item 3 for B8a/R1-C.
4. **Closed.** `write` (`:338-345`) calls `readSupportedVersion` (`:358-364`) as the first step inside `immediate`. A version greater than `SCHEMA_VERSION` throws, `finally` (`:354`) rolls back, and `read` (`:330-336`) maps the error to `unavailable-storage`. Spec `:396-411` opens the cached connection, raises `user_version` to 2 from a second connection, and proves that `reserve` fails, no row is written, the version stays 2, and the lock is released (a later write succeeds after the version goes back to 1).
5. **Closed (no code change, as decided).** D-24 item 5 records the caller contract: `ownerId` and `runId` are opaque IDs, and permissions follow the umask when the directory exists. The code stores only those caller values, hashes, UUIDs and timestamps.
6. **Closed.** `npx prettier --check` passes on the four changed files.

## New defects

None found.

Checks for new defects:

- `recordReservationChild` throws `RangeError` before `write`, so an invalid PID never opens the database or starts a transaction. The `stale-revision` throw is outside `write`, so `read` does not remap it to `unavailable-storage`.
- The `TypeError` in `acquireLease` is outside `write`, so it keeps its own type and message. The spec proves it.
- The version check inside `write` adds one pragma before each operation. It does not nest a transaction. The migration path in `open` (`:377-385`) calls `immediate` directly, not `write`, so a version-0 file still migrates.
- The registry factory evaluates both `isRegistered` calls before `c.resolve(ProviderAccountStore)`, so the store constructor never runs without the connection.
- Observation, not a defect: the read paths (`currentEpoch`, `isCurrent`, `listHolds`) on a cached connection do not recheck `user_version`. D-24 item 4 limits the check to write transactions, and a read never changes the file. A newer build that changes the read schema would make a read on an old connection fail or read old columns. This is outside the D-24 scope.

## What I ran

| Command | Result |
| --- | --- |
| `env -u NO_PROXY -u no_proxy npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath .../codex/codex-home-coordinator.spec.ts .../register-providers.spec.ts` | Passed: 2 suites, 49 tests (log `.ptah/tmp/b4b-r1-jest.log`) |
| `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json` | Passed, exit 0 |
| `npx eslint` on the 4 changed `.ts` files | Passed, exit 0 |
| `npx prettier --check` on the 4 changed `.ts` files | Passed: all files use Prettier code style |
| Read: coordinator and spec (whole, relevant ranges), `git diff main` of `register-providers.ts` and spec, `leaseOwnerGone` in `provider-account-host.ts:92-98`, D-24, `## Fix round 1` in `B4b-report.md` | n/a |
