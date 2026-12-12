# B4b implementation report

## Files changed and contracts

- `libs/backend/auth-providers/src/lib/providers/codex/codex-home-coordinator.ts` implements the per-user SQLite authority. The constructor is `CodexHomeCoordinator(filePath: string, factory: SqliteDatabaseFactory, host: ProviderAccountLeaseHost = CURRENT_LEASE_HOST, exists: ProcessExistsProbe = processExists)`. The database opens on first use. Schema version 1 uses WAL, a 5-second busy timeout, and immediate write transactions. The state row is keyed by route fingerprint. Storage failures produce a sanitized `ProviderAccountStoreError('unavailable-storage')`.
- `libs/backend/auth-providers/src/lib/providers/codex/codex-home-coordinator.spec.ts` exercises two real SQLite connections, both writer orders, home isolation, revision invalidation, lease admission, holder recovery, and storage failures.
- `libs/backend/auth-providers/src/lib/providers/register-providers.ts` lazily registers the coordinator and registry and registers the usage resolver by class. All three are singletons. Each preserves local or inherited host registrations. The registry checks for the optional class-bound account store when its factory runs and uses the coordinator as its revision reader.
- `libs/backend/auth-providers/src/lib/providers/register-providers.spec.ts` covers lazy creation, host bindings, the late account-store registration, the revision reader, and usage resolver singleton behavior.
- `libs/backend/auth-providers-tokens/src/lib/tokens.ts` adds `SDK_CODEX_HOME_COORDINATOR = Symbol.for('SdkCodexHomeCoordinator')`.

| Method | Result |
| --- | --- |
| `currentEpoch(routeFingerprint: string): number` | The current credential revision, or zero for an unknown route. |
| `reserve(input: { routeFingerprint: string; kind: ReservationKind; ownerId: string }): { reservationId: string; revision: number }` | Reclaims proven-dead local holders, then reserves an unheld home or throws `busy`. |
| `releaseReservation(routeFingerprint: string, reservationId: string): boolean` | Returns true and advances the revision when the matching row is removed. Returns false for a stale completion. |
| `acquireLease(input: { routeFingerprint: string; expectedRevision: number; runId: string; owner: ProviderAccountLeaseHost }): string` | Returns the lease ID. Throws `busy` during a reservation and `stale-revision` for an old revision. Compatible leases can coexist. |
| `recordLeaseChild(leaseId: string, childPid: number): void` | Records a positive safe integer. Invalid input throws a fixed-message `RangeError`. A missing lease throws `stale-revision`. |
| `releaseLease(leaseId: string): void` | Removes only the specified lease. Repeated release is safe. |
| `isCurrent(routeFingerprint: string, revision: number): boolean` | Checks both the revision and absence of a reservation in one SQLite query. |
| `listHolds(routeFingerprint: string): readonly CodexHomeHold[]` | Returns `{ holdId, kind, sameMachine, pid, ageMs }` per holder. `pid` is nullable. |
| `releaseHold(input: { routeFingerprint: string; holdId: string; kind: HoldKind; confirm?: boolean }): boolean` | Returns true when the confirmed request removes the foreign or unknown holder and advances the revision. Returns false for missing confirmation, a missing hold, or a hold owned by this process. |

`ReservationKind` is `sign-in | sign-out | api-key | device-auth | slot-key-push`. `HoldKind` is `reservation | lease`.

## Verification

- Focused Jest passed both requested suites and all 37 tests with proxy variables unset. The initial run exposed the standalone coordinator spec's missing Reflect polyfill import, which the passing run includes.
- Ptah diagnostics passed for all five changed TypeScript files after addressing the test doubles' registration types.
- All three requested TypeScript checks passed (`auth-providers` library and specs, and `auth-providers-tokens` library). ESLint passed for all five changed TypeScript files.
- Followed the `CLAUDE.md` memory lock with `scripts/verify.mjs --exec` for the requested focused commands. The Jest config emitted a Node module-format warning and loaded successfully.
- Additional reads for repository rules and contracts were `CLAUDE.md`, `accounts/provider-account-route.ts`, `di/register.ts`, `providers/codex/codex-usage-ref.resolver.ts`, and the relevant exports and factory signatures in `persistence-sqlite/src/index.ts` and `persistence-sqlite/src/lib/sqlite-connection.service.ts`. An `AGENTS.md` lookup found no workspace-root file. Read the six task handoff stubs and the corresponding architect record headers for pending ownership. The SQLite index and connection service were also named by the first Jest failure.
- Pre-existing worktree changes included the task decisions, the auth-providers barrel, B4c's resolver, spec and reports, and architect handoff stubs. They were outside this batch's edits.

## Decisions

| Decision | Options and evidence | Reversible |
| --- | --- | --- |
| Advance the revision when reclaiming a dead reservation. Commit a proven reclaim even when admission must return `stale-revision` or `busy`. | A reclaim can either leave the previous revision or act like reservation release. R1-A requires dropping results started during a credential mutation. After a reclaim, the old revision would validate if reused. Ordinary dead-lease reclaim keeps the revision because it ends execution ownership only. | Yes, within the coordinator. Preserving the invalidation guarantee is required. |
| Return booleans for stale reservation completion and manual release refusal. | A status object or exception could also report the outcome. R1-A treats a stale completion as a drop, and the contract needs callers to distinguish whether a deletion and revision increment occurred. | Yes, before callers adopt these signatures. |
| Refuse to record a child after its lease disappeared. | A missing-row update could silently succeed or throw. R1-A requires the PID to be recorded before the child does work. | Yes, if future callers enforce the same precondition another way. |
| Initialize schema on the first operation, including a read. Keep initialized reads to SELECTs. | Initialization could be deferred to a mutation at the cost of special handling for absent storage. R1-A requires lazy open with storage failures surfaced, while status reads preserve credential revisions. The WAL spec verifies status reads can run while another connection holds the write lock. | Yes, provided storage errors and read consistency are preserved. |

## Remaining work

- Subsequent batches wire reservation and lease calls into authentication, run admission, child startup and confirmed release. B4b supplies coordination and registration.

## Fix round 1

| Defect | Resolution |
| --- | --- |
| 1. Registry requires SQLite for the account store | `register-providers.ts:150` checks both the account store class and the SQLite connection token at registry resolution. `register-providers.spec.ts:75` covers late registration with SQLite. `register-providers.spec.ts:95` registers the store by class without SQLite, resolves the registry, and verifies its no-store behavior. |
| 2. Reservation child ownership | `codex-home-coordinator.ts:121` adds `recordReservationChild(routeFingerprint: string, reservationId: string, childPid: number): void`. It applies the lease child PID rule and updates only the matching fingerprint and reservation ID in one immediate transaction. A missing target throws `stale-revision`. `codex-home-coordinator.spec.ts:177`, `:193`, `:220`, and `:236` cover live and dead children, missing or mismatched rows, and invalid PIDs. The authentication caller must record the child PID before the child does work. |
| 3. Lease owner must match the coordinator | `codex-home-coordinator.ts:159` requires both the PID and machine to match and rejects mismatches with a fixed-message `TypeError` before storage access. `codex-home-coordinator.spec.ts:125` tests each mismatch. Batch B8a owns releasing leases on every run exit path. |
| 4. Recheck schema version on writes | `codex-home-coordinator.ts:341` checks the schema version inside every immediate write transaction. The guard at `:358` rejects newer versions with `unavailable-storage` after rollback. `codex-home-coordinator.spec.ts:401` verifies the next write on a cached connection refuses a version bump by another connection and releases the transaction lock. |
| 5. Opaque caller IDs | `codex-home-coordinator.ts:91` and `:156` retain the `ownerId` and `runId` caller contract. Callers supply only opaque IDs, with credentials, email addresses, and paths excluded. Directory permissions retain the settled behavior. |
| 6. Formatting | Ran `npx prettier --write` on the coordinator and registration code and their two specs. |

- Focused Jest with `NO_PROXY` and `no_proxy` unset passed both suites and all 49 tests.
- Both requested `npx tsc --noEmit --project` runs passed for the auth-providers library and specs.
- ESLint and `prettier --check` passed on all four changed TypeScript files. Ptah diagnostics returned zero errors or warnings.
- The Jest config emitted the same Node module-format warning as the initial batch and loaded successfully.
