# B11h session ledger Codex usage scope

## Files changed and contracts

- `codex-usage-scope.repository.ts` adds `claimLegacyScope(routeFingerprint: string): Promise<{ legacyOwner: boolean }>`. It validates the route fingerprint before `ready()`, serializes both inserts and the owner read with `BEGIN IMMEDIATE`, and reports ownership after commit. The first ambient fingerprint wins for the lifetime of the ledger. Subsequent fingerprints get a `legacy_keys = 0` row. The repository propagates storage failures for the caller to map to `unavailable-storage`.
- `register-session-store.ts` constructs the repository with the session ledger and registers it by class. The returned `RegisteredSessionStore.codexUsageScope` is the registered instance.
- `src/index.ts` adds the two public value exports `defaultBetterSqlite3Factory` and `CodexUsageScopeRepository`.
- `codex-usage-scope.repository.spec.ts` covers stable repeat claims, both claim orders across two file connections, restart, validation before ledger access, an injected insert failure with rollback, and class resolution through session-store registration.
- `session-stats-repository.account-ref.spec.ts` covers named and scoped ambient references, full event keys, multi-model attribution, conflicting references, D-21 revision behavior, length boundaries, multi-event rollback, and both lookup signatures.

## Verification

- `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/codex-usage-scope.repository.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.account-ref.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/provider-turn-queries.spec.ts` passed 3 suites and 28 tests. Two initial runs hit TypeScript errors in the mock logger for the registration test. The final run used a test-only fixture cast to the concrete logger type.
- `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json` passed.
- `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.spec.json` passed.
- `npx eslint libs/backend/persistence-sqlite/src/lib/session-store/codex-usage-scope.repository.ts libs/backend/persistence-sqlite/src/lib/session-store/codex-usage-scope.repository.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.account-ref.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/register-session-store.ts libs/backend/persistence-sqlite/src/index.ts` passed.
- All shell checks used `node scripts/verify.mjs --exec` to honor the shared memory lock.
- `ptah_get_diagnostics` on the five changed TypeScript files reported 0 errors and 0 warnings.

## Decisions

- Require exactly 64 lowercase hex characters. A variable-length hex check would accept strings the current SHA-256 producer never emits. The validation can be revised at the input boundary if the producer format changes. The registry delegates fingerprint generation, so I made one additional targeted source lookup in `libs/backend/auth-providers/src/lib/accounts/provider-account-route.ts:40–43` to confirm the algorithm and encoding.
- Pass the existing stats repository's rollback capability into the scope repository and reuse the stats transaction pattern. A separate rollback implementation would duplicate the original-error preservation logic. This is reversible if the helper later moves into a shared transaction module.
- Exercise registration in the new claim spec using the child container and fake timers. A separate registration spec would require another file, and the existing registration entry point suffices. The assertion can move into a dedicated registration spec later.

## Remaining work

- B11h is complete. B4c owns the resolver that consumes the claim and maps storage failures.
- The worktree has concurrent changes from B11e and other lanes, including usage analytics and task documentation. This batch wrote only the five authorized source and spec files and this report.
- No matching local SQLite skill was listed. The repository's CLI verification rules supplied the workflow.

## Fix round 1

- Added a file-backed SQLite contention test. The first connection holds `BEGIN IMMEDIATE` while the second uses a 20 ms busy timeout. The competing claim surfaces SQLite's lock error and leaves the table empty. After rollback releases the lock, the second connection retries successfully and persists the sole owner.
- Extended the Codex checkpoint lookup test with a scoped ambient turn. Its five-argument lookup succeeds with the matching reference, and its four-argument legacy lookup returns false.

- `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/codex-usage-scope.repository.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.account-ref.spec.ts` passed both suites and all 25 tests.
- `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.spec.json` passed.
- `npx eslint libs/backend/persistence-sqlite/src/lib/session-store/codex-usage-scope.repository.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.account-ref.spec.ts` passed.
- The requested checks ran under the shared memory lock. The supplementary Ptah diagnostics hit its 1024 MB memory limit. The direct spec TypeScript check passed.
