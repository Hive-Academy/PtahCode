# B4c code-logic review

Verdict: APPROVED
Review family: claude (implementer: codex)

Score: 8/10. The resolver agrees with the R1-G contract, and I found no behavioral defect. The score is not 9-10 because some failure paths have no test and raw ledger errors pass through.

Paths below are relative to `libs/backend/auth-providers/src/lib/providers/codex/`, unless they are full paths.

## Five logic questions

1. **How does this fail silently?** I found no path. A claim failure rejects (`codex-usage-ref.resolver.ts:37`), and the resolver stores nothing (`:39`).
2. **What user action causes unexpected behavior?** I found none in this batch. If the user moves to a different ambient home, that home gets `ambient:<fingerprint>`. The plan requires this result.
3. **What input produces a wrong result?** A direct caller can send a `profileId` with only spaces or a NUL character, and the resolver returns it. The contract allows this, and the production source cannot supply it (see "Checked and fine").
4. **What occurs when a dependency fails?** The promise rejects with the ledger error. The next call tries the claim again.
5. **What do the requirements not include?** The plan does not say which batch exports the resolver for callers outside `auth-providers` (defect 4).

## Defects

1. **Low: a ledger rejection can contain a file path.**
   - Location: `codex-usage-ref.resolver.ts:37`; source `libs/backend/persistence-sqlite/src/lib/session-store/session-store-database.ts:66`.
   - Evidence: the resolver does not catch the error. `open()` calls `fs.mkdirSync`, and a Node.js file system error message includes the path. The contract says that errors and logs do not echo a path. The resolver's own error obeys this rule. I did not reproduce the file system failure.
   - Suggested fix: in B7a and in the importer (B11b, B12), map the rejection to `unavailable-storage` or to a fixed log message. Do not log the raw error. As an alternative, make the resolver throw a fixed error and update the assertion at `codex-usage-ref.resolver.spec.ts:108`.

2. **Low: the spec does not test some failure paths.**
   - Location: `codex-usage-ref.resolver.spec.ts:99-124`.
   - Evidence: no test makes two first calls at the same time. No test sends an invalid fingerprint twice. No test sends `profileId: undefined` to the guard at `codex-usage-ref.resolver.ts:23`. The code is correct for all three cases by inspection.
   - Suggested fix: add `Promise.all` with two calls for one fingerprint and two fingerprints. Add an invalid fingerprint test that expects two claim calls and two rejections.

3. **Low: the two files do not agree with Prettier.**
   - Location: `codex-usage-ref.resolver.ts:38` and `codex-usage-ref.resolver.spec.ts:78-95` (long lines).
   - Evidence: `npx prettier --check` gives exit code 1 for both files.
   - Suggested fix: run `npx prettier --write` on the two files. The `lint-staged` hook also runs `nx format:write` at commit (`.lintstagedrc.mjs`).

4. **Low (plan gap, not a B4c fault): the package index does not export the resolver.**
   - Location: `libs/backend/auth-providers/src/index.ts`.
   - Evidence: the plan gives root listing to B11b (`phase-2-libraries.ts`) and B12 (`cli-engine/src/lib/container.ts`). These files are outside the package. A search of `implementation-plan.md` finds no `auth-providers/src/index` entry. The implementer report records this in "Remaining work".
   - Suggested fix: assign the export, or a port token, to B4b or to B11b.

## Checked and fine

- **Memo order:** the resolver sets the map only after the awaited claim succeeds (`codex-usage-ref.resolver.ts:37-39`).
- **Invalid fingerprint:** it cannot enter the map. The repository rejects it before the transaction (`codex-usage-scope.repository.ts:13-15`), and the rejection goes past `set`.
- **Memo keys:** the key is the full fingerprint. The named path does not read or write the map, so the two paths cannot collide.
- **Concurrent first calls:** each call can claim. The repository has no `await` between `BEGIN IMMEDIATE` and `COMMIT` (`codex-usage-scope.repository.ts:17-30`). Thus, two calls on one connection cannot nest transactions. The permanent row gives the same answer to both.
- **Named path:** it makes no claim. The 1 and 128 character limits and the reserved `ambient` forms agree with the contract. The 128 limit agrees with `sessionUsageContributionSchema` (`session-stats-repository.ts:38`).
- **Profile ID source:** `ProviderAccountStore.find` requires an opaque ID (`provider-account.store.ts:192`) of 8 to 64 characters (`provider-account.types.ts:82-84`). Thus, `ambient` (7 characters) cannot be a stored ID.
- **Fingerprint-shaped profile ID:** a 64-hex named ID cannot collide with an ambient reference. Each ambient reference is `ambient` or starts with `ambient:`.
- **Ambient reference length:** it is at most 72 characters.
- **Restart test:** it is real. It uses a file in a temporary directory, closes the database, opens it again and makes a second resolver (`spec.ts:44-54`). The test resolves the non-owner first, so an empty ledger would make the test fail.
- **DI test:** the child container registers only `CodexUsageScopeRepository` (`spec.ts:71-76`). The constructor has one injected dependency. A required account store token would make resolution fail.
- **Production registration:** `register-session-store.ts:67` registers the repository by class, so the class token at `resolver.ts:13` resolves. B4b must register the resolver as a singleton, or the memo lasts only for one instance.
- **Stubs:** I found no placeholder or mock data in the production file.

## What I ran

| Check | Result |
| --- | --- |
| Focused Jest run on the spec | Exit 0, 13 of 13 tests passed |
| `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json` | Exit 0 |
| `ptah_get_diagnostics` on the spec | 0 errors, 0 warnings |
| `npx eslint` on the two files | Exit 0 |
| `npx prettier --check` on the two files | Exit 1, both files (defect 3) |
| `npm run verify`, `nx` | Not run, as instructed |

The Jest log is in `.ptah/tmp/b4c-jest.log`. CI checks did not run for these untracked files.

## Decisions

- **Severity of defect 1.** Options: Low or Moderate. I selected Low, because the callers that log the rejection do not exist yet. This decision is reversible.
- **Profile ID format.** Options: require an opaque ID in the resolver, or keep the 1..128 contract. I kept the contract, because the store already validates the ID. This decision is reversible.
