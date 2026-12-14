# Code-logic review: batch B11h

Verdict: APPROVED
Review family: claude (implementer: codex)

I found no Blocking, Serious, or Moderate defect. There are three Low items. None of them stops the batch.
Score: 8/10. The claim logic matches the contract. The test gaps below keep the score below 9.

Paths are relative to `libs/backend/persistence-sqlite/src/lib/session-store/`.

## Defects

1. **Low.** `codex-usage-scope.repository.spec.ts:75-78`: the two-connection test does not cause lock contention.
   - Evidence: `store.ready()` resolves immediately, and `BEGIN IMMEDIATE` to `COMMIT` is synchronous (`codex-usage-scope.repository.ts:18-32`). The two claims run one after the other. By inspection, the test also passes without `BEGIN IMMEDIATE`. No test covers `SQLITE_BUSY` propagation.
   - The contract case (two instances, two connections, one file, one owner, restart) is covered.
   - Suggested fix: add one case. The first connection holds `BEGIN IMMEDIATE`. The second has `PRAGMA busy_timeout = 20`. Assert that the claim rejects and writes no row. Then release the lock and claim again.
2. **Low.** `session-stats-repository.account-ref.spec.ts:175-179`: the lookup test has no positive five-argument case for an ambient value.
   - Evidence: `scopedAmbient` is stored for `event-b` in the first test, but this test only asserts `false` for `scopedAmbient`. No row stored as `ambient:<fingerprint>` is found through `hasWorkspaceCodexRun`.
   - Suggested fix: record a `codex-checkpoint` turn with `scopedAmbient`. Assert `true` for that reference and `false` for the four-argument call.
3. **Low (information, the schema belongs to B11e).** `session-store-migrations.ts:296-300`: the schema does not enforce one `legacy_keys = 1` row.
   - Evidence: there is no partial unique index. Only the `NOT EXISTS` insert at `codex-usage-scope.repository.ts:21-24` keeps the invariant. This is sufficient, because it is the only writer and SQLite has one writer at a time.
   - Optional fix: `CREATE UNIQUE INDEX ... ON codex_import_key_scope(legacy_keys) WHERE legacy_keys = 1`. No change is necessary for this batch.

## Checked and fine

**Five logic questions**

1. Silent failure: none found. Each database error rejects. The repository does not return a guessed `legacyOwner`.
2. User actions that cause a failure: a second process holds the write lock for more than 5 s. The claim then rejects, and the caller must map it (B4c).
3. Data that gives a wrong result: none found. A repeat claim by the owner or by a non-owner changes no row.
4. Dependency failure: `ready()` after `close()` rejects. A `BEGIN` failure is outside the `try` block, so no false `ROLLBACK` occurs. An insert, read, or `COMMIT` failure causes a rollback and keeps the original error.
5. Missing items: only the resolver and the error mapping, which belong to B4c.

**Other checks**

- Nested transaction: there is no `await` between `BEGIN` and `COMMIT`. The other write paths that I read (`recordEvent`, cursor `commit`, repository identity, workspace key rewrite) are also synchronous inside their transactions.
- Busy handling: the ledger connection sets `busy_timeout = 5000` (`session-store-database.ts:18`). `BEGIN IMMEDIATE` takes the write lock before the reads. The same `exec`/`prepare` calls work on `node:sqlite` and `better-sqlite3`.
- Owner read: two owner rows cannot occur through this code. A caller row with `legacy_keys = 0` stays unchanged and returns `false`. A ledger with a `0` row and no owner cannot occur, because there is no delete path. If external code made that state, the plain insert rejects on the primary key.
- Fingerprint: the check accepts exactly 64 lower-case hex characters. This matches the SHA-256 hex digest at `auth-providers/.../provider-account-route.ts:41-42`, which the registry passes on (`codex-home-registry.ts:201`). The check runs before `ready()`.
- Privacy: the table holds only the fingerprint, the flag, and the time. The repository logs nothing itself. The error messages contain no input.
- Registration: unconditional, registered by class, and returned in `RegisteredSessionStore`. The repository owns no resource, so the close order does not change. The CLI and Electron containers call `registerSessionStoreServices`.
- `index.ts`: the two export lines are present, and the type check passes.
- Account-ref spec against the B11e case list and D-21:
  - Named and scoped ambient rows by event key: proven.
  - No row for explicit ambient or no reference, also after a named revision (D-21): proven.
  - One row for a multi-model turn, the later-model case, and conflicting references: proven.
  - Duplicate, stale, accepted, ambient, and omitted revisions keep the first account: proven.
  - Lengths 0, 1, 128, 129: proven.
  - Rollback after the first event: proven. The assertions before the rollback show that the rows were in the open transaction.
  - Both lookup signatures: proven, with the gap in item 2.
  - D-21 lookup limits ('' and 129 characters): covered in `provider-turn-queries.spec.ts:41-48`.

## What I ran

| Command | Result |
| --- | --- |
| `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath` (the two B11h specs) | 2 suites, 24 tests passed |
| `npx tsc --noEmit -p libs/backend/persistence-sqlite/tsconfig.lib.json` | pass |
| `npx tsc --noEmit -p libs/backend/persistence-sqlite/tsconfig.spec.json` | pass |
| `npx eslint` (repository, the two specs, registration, `index.ts`) | pass |

I did not run `npm run verify` or `nx`. I did not run a mutation test, because I must not edit source files.
I wrote the report in one step after the checks, not as a skeleton first.

## Decisions

- The three items are Low, so the verdict is APPROVED. The alternative was REVISE for the contention test. The contract case is covered, and the decision is reversible.
