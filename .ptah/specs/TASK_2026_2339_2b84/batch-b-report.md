# Batch B report: OpenCode Go quota on the documented endpoint

## Decision

The OpenCode Go plan-usage reader now calls only the documented
`GET https://opencode.ai/inference/go/v1/usage` endpoint (the old one was `/zen/go/v1/usage`).
Its Bearer token comes only from a Go API key stored in Ptah (`identityKind: 'credential'`,
the `provider-key` slot for `opencode-go`). Ptah no longer reads keys from OpenCode's own
`auth.json`, `OPENCODE_API_KEY` or the v2 `opencode.db` store.

- Reversible: yes. The old discovery code is still in git history.
- Evidence: the predecessor handoffs `toolu_013oVkycDXLYcB5XvfGVWkD3.md` and
  `toolu_016yMNsbUT7ozX1wQs4YhDWx.md`. The second one is now marked consumed.

## Files

- MODIFIED `libs/backend/auth-providers/src/lib/quota/opencode-go-credential.ts`. A predecessor
  rewrote it. It keeps only `openCodeDataDir`, `hasOpenCodeGoCredentialSync` (now always
  `false`) and `resetOpenCodeGoCredentialCacheForTests` (now does nothing).
- MODIFIED `libs/backend/auth-providers/src/lib/quota/readers/opencode-go-plan-usage.reader.ts`:
  - The URL is the new endpoint.
  - The signature is now `(now, fetcher)`. The `readAuth`, `env` and `readStoreKey`
    parameters are gone.
  - The `OpenCodeStoreKeyReader` type, the `cli-store` branch and the OAuth `expiresAt`
    pre-check are removed.
  - Unchanged: 401 → `unsupported-auth`, 403 → `no-usage-source`, any other non-OK status or
    an invalid body → `service-unavailable`, the 5 s timeout and abort handling, and how the
    three windows are mapped.
  - The only production call site is `plan-usage.service.ts:267`,
    `createOpenCodeGoPlanUsageReader(now)`. It still matches the new signature.
- MODIFIED `libs/backend/auth-providers/src/lib/quota/readers/opencode-go-plan-usage.reader.spec.ts`:
  - Kept, using the 2-argument signature: the 403 `it.each`, the Bearer-token check (it now
    also checks the URL), the three-window mapping with the "no secret in the result" check,
    401, and the malformed-body and timeout cases.
  - Added two tests:
    - **Regression test:** a `cli-store` owner gets `no-usage-source` and no request is made.
    - A blank stored credential gets `unsupported-config` and no request is made.
  - Deleted six tests for the v1 and v2 stores and OAuth expiry, including the
    `node:sqlite` one.
- MODIFIED `libs/backend/auth-providers/src/lib/quota/opencode-go-credential.spec.ts`:
  - The `openCodeDataDir` test is kept word for word.
  - The `hasOpenCodeGoCredentialSync` test now checks that it always returns `false`.
  - Added a smoke test for `resetOpenCodeGoCredentialCacheForTests`.
  - Deleted the `openCodeGoKeyFromAuth`, `readOpenCodeGoKey` and v2-store test blocks.

## Stack observed

- The reader is a plain factory with no DI (`plan-usage.service.ts:267`).
- The response is validated with zod.
- The credential arrives as a `PlanSecret` from `PlanCredentialSource`.
- The `auth-providers` barrel (`src/index.ts`) exports none of the removed symbols.
- A grep across `libs/` found no other users of `readOpenCodeGoKey`,
  `readOpenCodeGoStoreCredential`, `openCodeGoKeyFromAuth` or `OpenCodeStore*`. The grep hit
  its time limit, so the result may be incomplete.

## Verification

- **Jest: BLOCKED by the environment.** I ran
  `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath <2 specs>`.
  It failed with `SyntaxError: Invalid or unexpected token` in
  `<worktree>/node_modules/jest/bin/jest.js`. That file is 324 bytes of zeros.
  - The worktree's `node_modules` is a broken partial copy: `typescript` and `zod` are
    missing, and at least `jest` is zero-filled. It was written at 15:21 and has not changed
    since.
  - `tsc` and `eslint` would resolve through the same broken `node_modules`, so I did not
    run them.
  - I did not edit or delete `node_modules`. It is outside my write set.
- **`ptah_get_diagnostics`: UNAVAILABLE.** I tried 3 times, scoped to the 4 files. Each time
  it returned "TypeScript check still running after 45s".
- **Not verified:** no compile, lint or test result exists for this batch. The coordinator
  must run the inner loop or rely on CI.

## Plan deviations

None in scope or shape. Two small judgement calls:

- `hasOpenCodeGoCredentialSync` keeps its unused `env` parameter, with
  `eslint-disable-next-line @typescript-eslint/no-unused-vars`. The repo's ignore pattern only
  covers names starting with `_`, and renaming a parameter of an exported function would be
  needless API churn. The parameter exists only so existing call sites keep compiling.
- In the spec, the redacted placeholder values from the handoff were replaced with plain test
  strings (`'go'`, `'secret'`).

## Proposed Removals / follow-ups

- **Follow-up (out of scope):** `hasOpenCodeGoCredentialSync` now always returns `false`.
  `provider-owner.resolver.ts::ownerForOpenCode` therefore never attributes a running
  OpenCode CLI lane to a Go-specific owner. Those lanes always fall into the generic
  `opencode` CLI-store owner bucket.
  - The follow-up should give the resolver a signal based on the stored Ptah key (for
    example, whether a `provider-key` exists for `opencode-go`).
  - After that, `hasOpenCodeGoCredentialSync`, `resetOpenCodeGoCredentialCacheForTests` and
    their uses in the resolver spec can be removed.
  - I did not touch `provider-owner.resolver.ts` or its spec.
- **Candidate removal:** `openCodeDataDir` may have no production users left now that the
  discovery code is gone. Confirm with a reference search, then remove it in the follow-up.
- **Environment:** repair the worktree `node_modules`, for example by removing it so Node
  resolves the main checkout's `node_modules`, or by doing a clean install. Then run
  `npm run verify -- --related -p auth-providers` and
  `npm run verify -- -t lint,typecheck -p auth-providers`.

WROTE: `.ptah/specs/TASK_2026_2339_2b84/batch-b-report.md`

Verdict: the code is written. Verification is blocked because the worktree `node_modules` is
broken and `ptah_get_diagnostics` timed out.
