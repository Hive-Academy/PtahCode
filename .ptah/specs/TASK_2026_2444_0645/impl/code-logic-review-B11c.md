Verdict: APPROVED

Review family: claude (implementer: codex)

# B11c code-logic review

Score: 8/10. B11c meets the R1-G "Root record and worker protocol" contract. I found no Blocking or Serious defect. One Moderate and three Low items remain as follow-ups. None of them merges two accounts in the changed code.

## Five logic questions

1. **Silent failure:** If a later roots check gets one invalid record, the worker keeps the old roots and old `accountRef` values. The only signal is a warning (`usage-import-worker-client.ts:318-321`).
2. **User action that causes a failure:** A change of the ambient login at the same path reaches the worker late (defect 2).
3. **Data that gives a wrong result:** I found none in the changed code. A record and a string for the same path stay as two entries on the wire. Reconciliation then keeps the first account and logs a warning (B11a behavior).
4. **Dependency failure:** A rejection from `init()` or from the schema gives a warning. At spawn time it counts toward backoff. At roots-check time the old roots stay.
5. **Missing requirement:** The contract does not say what to do with one bad record in a list. Today the schema rejects the full message (defect 1).

## Defects

1. **Moderate**: One bad Codex record stops the import of all providers.
   - Location: `libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-protocol.ts:25-35`, with `usage-import-worker-client.ts:188` and `:312`.
   - Evidence:
     - The client parses the full payload. One record with an extra key, an uppercase fingerprint, or an `accountRef` of more than 128 characters fails the parse.
     - At spawn, five such failures set health to `failed`. The Claude import and the import providers then stop too.
     - `normalizeCodexImportRoot` (`sources/codex.source.ts:23-34`) skips only the bad entry and accepts extra keys. Thus the two layers behave differently.
     - `.strict()` is not in the contract. A TypeScript caller can return an object with extra fields as `CodexImportRoot`, and the compiler accepts it in most cases.
   - Impact today: none. No current producer returns records. B11b adds the producer.
   - Suggested fix: In B11b, make the producer return exactly the three fields, and add a test that parses its output with `usageImportInitPayloadSchema`. As an alternative, remove `.strict()` so Zod strips unknown keys, and filter bad Codex entries one at a time on main.

2. **Low** (the design existed before B11c): The worker can use a stale account after the account at one path changes.
   - Location: `libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-client.ts:144-147`.
   - Evidence:
     - `refresh` is posted before `checkRoots` resolves and posts `roots`. The pass that this `refresh` starts can use the old `accountRef`.
     - The roots check runs only from `requestRefresh()`, at most one time in 10 minutes. The periodic passes of the worker use the old value until then.
   - Impact: Turns that are imported in this interval can stay attributed to the old account, because the cursor moves forward. A named home has one account for each path, so the risk applies mainly to the ambient home.
   - Suggested fix: Record this as a residual risk for B11b. If B11b needs a tighter bound, send `roots` before `refresh`, or push `roots` when the account changes.

3. **Low**: Two new assertions depend on POSIX paths.
   - Location: `usage-import-worker-runtime.spec.ts` ("swaps the roots holder") and `usage-import-worker-client.spec.ts:135-159`.
   - Evidence: `toCodexImportRoot` calls `resolve()` on a string (`usage-import-worker-protocol.ts:41`). On Windows, `resolve('/synthetic/codex')` gives a path with a drive letter. The expected records keep the POSIX string.
   - Impact: These tests will fail on a Windows developer machine. I did not run them on Windows. The Windows CI job runs only the real-git specs.
   - Suggested fix: Build the fixture roots with `resolve(...)`, as the protocol spec does.

4. **Low**: Some tests are absent.
   - Location: `usage-import-worker-protocol.spec.ts:19-46`.
   - Evidence:
     - No case checks the 4096-character limit for a string or for a record `root`.
     - No client case changes only `routeFingerprint`.
     - The test that reaches the collector uses `init` only, not `roots`.
   - Suggested fix: Add the three cases.

## Checked and fine

- `init` and `roots` use the same `codexRoots` schema (`usage-import-worker-protocol.ts:32-35`, `:46-59`). The limits of 64 roots and 4096 characters apply to both.
- The path refinement applies to strings and to the record `root`. A relative root in a record is rejected. The protocol spec uses the real schema for both message types.
- `accountRef` accepts 1 to 128 characters. `routeFingerprint` accepts lower-case hex or an empty string. This matches the normalizer in `codex.source.ts`.
- A legacy string becomes `{ root, accountRef: 'ambient', routeFingerprint: '' }`. A record is not changed.
- Neither the client nor the runtime removes duplicate entries. Thus they cannot merge two accounts.
- The client key uses all normalized fields in schema order (`usage-import-worker-client.ts:71-73`). A move to another account at the same path sends `roots`. A string and the equal ambient record do not.
- The runtime normalizes at `init` and at `roots` (`usage-import-worker-runtime.ts:152-162`). The composition returns the holder entries unchanged (`usage-import-worker-composition.ts:73`). Reconciliation passes `accountRef` to the collector for each file (`usage-reconciliation.service.ts:500-504`, `:759-761`).
- A saved discovery file also gets the `accountRef` of its current root (`usage-reconciliation.service.ts:342`).
- Error paths do not echo input values. I checked a Zod probe: messages contain the field path, the regex pattern, and unknown key names. They do not contain the values. The runtime logs only `issue.message`.
- No wire field carries a key, a token, an email address, or a credential path. The change adds no rotation and no pooling.
- The client and the worker ship in one Electron build, so a version mismatch between them is not a practical case. A new worker accepts old string messages.
- The 64-root limit is part of the settled contract. More than 64 distinct homes would reject the payload. B11b must keep this in mind (same effect as defect 1).

## Decisions

- Verdict: APPROVED and not REVISE. The options were to hold the batch for defect 1, or to pass it to B11b. No current producer can cause defect 1, and the contract allows a strict schema. This decision is reversible.

## What I ran

| Command | Result |
| --- | --- |
| `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath` (3 import-worker specs) | 3 suites passed, 61 tests passed |
| `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json` | Passed, no output |
| `npx eslint` (6 import-worker files) | Passed, no output |
| `node -e` Zod probe for error message content and Windows path behavior | No input values in messages; `win32.resolve` adds a drive letter |

I did not run `npm run verify`, `nx`, the spec type check, or the Electron type check. The implementer report says that the last two passed.
