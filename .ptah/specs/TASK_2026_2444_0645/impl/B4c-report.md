# B4c implementation report

## Files changed and contracts

- `libs/backend/auth-providers/src/lib/providers/codex/codex-usage-ref.resolver.ts` adds the injectable `CodexUsageRefResolver`. A valid named profile ID is returned directly. Ambient routes use the class-injected `CodexUsageScopeRepository`. The ledger owner receives `ambient` and other ambient fingerprints receive `ambient:<fingerprint>`. The resolver caches each successful ambient result per instance and propagates claim failures so later calls can retry.
- `libs/backend/auth-providers/src/lib/providers/codex/codex-usage-ref.resolver.spec.ts` uses a real file-backed session ledger, the production migrations and a real `CodexUsageScopeRepository`. It checks ownership across a database and resolver reopen, both live/import orders, class injection with only the ledger repository registered, named ID boundaries and reserved references, storage failure and retry, and memoization for both ambient outcomes.
- The worktree status also listed six existing untracked software-architect handoff stubs. B4c made no changes to those files or to persistence-sqlite.

## Verification

- Ptah diagnostics for both changed TypeScript files passed with zero errors and warnings.
- The requested focused Jest run passed all 13 tests. Node emitted a module-loading warning for the Jest configuration before the suite ran.
- Both requested `npx tsc --noEmit` project checks passed for `tsconfig.lib.json` and `tsconfig.spec.json`.
- ESLint passed for both changed TypeScript files.
- Jest, both TypeScript commands and ESLint ran under the workspace's shared verification lock.

## Decisions

- **Ledger fixture.** Used the public `SessionStoreDatabase` with a Node SQLite factory. The other options were full session-store registration or a narrow repository fake. The persistence package exports `SessionStoreDatabase`, and the production class runs the session migrations with a Node SQLite-compatible database API. This choice is reversible within the spec.
- **Concurrent misses.** Cached committed references in a single map and left concurrent first reads to the repository. The optional alternative was a second map for in-flight requests. The claim transaction makes repeat reads return the same permanent owner. This choice can be reversed inside the resolver if concurrent claims warrant coalescing.
- **Read scope.** Read the task carrier, implementation plan and `CLAUDE.md` for batch and verification rules. Inspected `register-session-store.ts` and `session-store-database.ts` to choose between the two public ledger setup paths authorized in the test instructions. The Ptah task-folder listing returned no matches, so a scoped native filename listing identified the task artifacts. No matching local backend skill was available.

## Remaining work

- B4b wires the resolver in `register-providers.ts`. A later batch can add an auth-providers index export if a caller outside the package needs the class.

## Fix round 1

- Mapped every ledger claim rejection, including invalid fingerprints, to `ProviderAccountStoreError('unavailable-storage')` with the default summary. The memo is updated only after a successful claim, so a failed call can retry.
- Updated the SQLite failure test to verify the fixed error code and message, the absence of the path and fingerprint, and a successful retry. Added cases for concurrent first calls with one or two fingerprints, two separate claim attempts for an invalid fingerprint, and an undefined profile ID.
- Ran Prettier on the resolver and its spec. The coordinator handled the package index export separately.
- All 17 focused Jest tests passed. Node emitted the same module-loading warning for the Jest configuration as in the initial run.
- Both `tsc --noEmit` project checks, ESLint and Prettier check passed. Ptah diagnostics reported zero errors or warnings. No transient B4b type errors appeared.
