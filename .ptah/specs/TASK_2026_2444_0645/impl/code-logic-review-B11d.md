# Code logic review: batch B11d

## Verdict

**APPROVED. Score: 8/10.**

The B11d change agrees with its contract. I found no defect that blocks the batch.
I found one Moderate defect in the path around the batch. It is not reachable now.
The coordinator must give it an owner batch before PR #1769 is ready.

The score is not 9 or higher because the fallback reader does not supply an account yet.
It is not 6 or lower because the changed code is correct and the tests prove it on the summary output.

## Defects

### D1. Moderate. The Codex fallback reader never sets `accountRef`, and no batch gives it one

- **Where:** `libs/backend/usage-analytics/src/lib/sources/codex.source.ts:40` and `:142`.
  The consumer is `usage-summary.service.ts:534`.
- **Evidence:**
  - `CodexSource` reads one home: `CODEX_HOME` or `~/.codex`. Its contributions have no `accountRef`.
  - The summary therefore asks the ledger for `'ambient'` for every fallback contribution.
  - The query at `provider-turn-queries.ts:209` and `:218` needs an exact account match.
  - A second ambient home writes `ambient:<fp>` for its live turns (plan R1-G).
- **Failure scenario:** Two hosts with different `CODEX_HOME` values share one ledger. The second
  host is not the legacy owner. Its live turn is in the ledger as `ambient:<fp B>`. Its fallback
  reader reads the same turn and asks for `'ambient'`. No row matches. The summary counts the turn
  two times.
- **Reachability:** Not reachable now. No writer sets `accountRef` yet (B11b and B11f are open).
  It becomes reachable when those batches land.
- **Not covered by D-25:** D-25 says that B11b gives fallback contributions an `accountRef`.
  The B11b write set does not contain `codex.source.ts`. B11a changed that file only to
  normalize import roots. The plan (C11 and line 148) asks for one source for each distinct root.
  I found no open batch that does this.
- **Note:** B11d does not cause this defect. The repository default at HEAD was also `'ambient'`.
- **Fix:** Add to B11k, or to B11b: give `CodexSource` the resolved roots. Set `accountRef` on each
  contribution from its root. Add a test with a non-owner ambient home and one live turn.
  Correct the text of D-25.

## Checks

1. **Keys keep accounts apart: pass.**
   - The dedup key is a JSON tuple of source, account and contribution key (`:395-399`).
   - The lookup cache key contains the account (`:535-541`).
   - Both use `?? 'ambient'`. An absent reference and `'ambient'` are the same.
   - Old behavior for contributions without a reference does not change. Source IDs contain no
     colon, so the old string key and the new tuple group the same rows.
2. **Invalid `accountRef`: not reachable now. No defect.**
   - `''` or more than 128 characters makes `accountRefInput.parse` throw
     (`provider-turn-queries.ts:203`).
   - The throw goes to the catch of that source in the source loop. The summary does not fail.
   - The `codex` status becomes `unavailable`. Codex rows that the loop added before the throw stay.
     The loop drops the other Codex rows. Other sources continue.
   - No producer sets `UsageContribution.accountRef` today. A future producer that takes it from
     `CodexImportRoot` has the same 1..128 limit (`codex.source.ts:25`).
3. **Non-Codex providers: pass.** Their contributions have no `accountRef`. The new key element is
   the constant `'ambient'`. The cache hits and the repository calls do not change.
4. **Plan test cases: pass, with one limit.**
   - A missing account in the cache key suppresses the other account. Then `codex` is not 11.
   - A repository call with the wrong reference also changes the `codex` total.
   - The three rows of the `it.each` assert `claude-ledger` 30, `codex` 11 and `messageCount` 2.
   - The dedup test asserts 63 tokens and 3 messages.
   - Limit: the "imports" in these tests are fallback reader contributions. The ledger total is a
     fixed mock value. The tests do not prove the handling of imported ledger rows. That path is
     in SQL and belongs to B11j.
   - Limit: the round 4 case uses a fallback reference that no production reader sets (see D1).
5. **Electron forwarding claim: confirmed.**
   - `usage-import-start.ts:85` copies the array. The elements do not change.
   - `usage-import-worker-composition.ts:73` returns the holder roots.
   - `usage-import-worker-runtime.ts:153` normalizes each element with `toCodexImportRoot`.
   - The protocol schema accepts strings and records (`usage-import-worker-protocol.ts:34`).
   - `phase-2-libraries.ts:327` still supplies `selectedCodexUsageRoots()`. B11b changes this.

## What I ran

| Check | Result |
| --- | --- |
| Jest, `usage-summary.service.spec.ts` | Exit 0. 75 of 75 tests passed. |
| `tsc --noEmit`, `usage-analytics/tsconfig.lib.json` | Exit 0. |
| `tsc --noEmit`, `usage-analytics/tsconfig.spec.json` | Exit 0. |
| ESLint, 3 changed files | Exit 0. |

I did not run the Electron type check, `nx` or `npm run verify`.
Logs: `.ptah/tmp/b11d-review-*.log`.
