# Kimi plan-usage meter fix round

1. **Custom CLI homes.** The owner resolver uses trimmed `KIMI_CODE_HOME` with `~/.kimi-code` as the default. The reader reuses that owner key for its account fingerprint, keeping attribution aligned with the spawned process's store.
2. **Explicit unknown owners.** The reader requires a `cli-store` identity with the exact local owner key. An explicit unknown owner gets `sourceInvalid: true` before any spawn.
3. **Ready origin and redirects.** The executor accepts a canonical loopback HTTP origin only on the port passed to Kimi, with a root path and no query, fragment, or credentials. Both HTTP calls reject redirects. A usage redirect produces an unavailable reading. A shutdown redirect fails the best-effort shutdown and preserves the usage reading.
4. **Incomplete success envelopes.** An `ok` result requires business code zero and a `quota.usages` object. An existing usages object with no known keys still establishes an empty window set. The explicit error kind still maps to not signed in.
5. **POSIX installer fallback.** The meter checks for `~/.kimi-code/bin/kimi` and tries it after an executable-not-found result for `kimi` on PATH.
6. **Concurrent waiter cancellation.** Each request's signal cancels its own wait. The shared run keeps its existing deadline, so a second waiter can still receive the result.
7. **HTTP resource cleanup.** The executor counts streamed usage bytes and cancels the body if it exceeds the 48 KiB cap. It cancels the shutdown body without buffering it. Both requests combine their own timeout with the executor's abort signal. The executor aborts HTTP on direct kill, tree kill, or disposal and checks the signal before starting shutdown.
8. **Readiness diagnosis at the overall deadline.** Left open. The shared runner selects the timeout result before the child close handler can classify its stdout. Matching the close-path diagnosis would require changing shared runner behavior or introducing a separate readiness deadline.

## Decisions

Kept shutdown best effort and cancelled its response body immediately. The response content is unused, and a bounded drain would add work after the status arrives. The choice is reversible if a future API contract requires inspecting that response. Findings 2–7 have regression coverage in the reader spec. The owner resolver spec was left untouched because there was no adjacent Kimi test to mirror.

## Verification

- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/quota/readers/kimi-cli-usage.source.spec.ts libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.spec.ts` — 2 suites passed, 0 failed. 107 tests passed, 0 failed. Exit 0.
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json` — 1 check passed, 0 failed. 0 TypeScript errors. Exit 0.
- `npx eslint libs/backend/auth-providers/src/lib/quota/readers/kimi-cli-usage.source.ts libs/backend/auth-providers/src/lib/quota/readers/kimi-cli-usage.source.spec.ts libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts` — 3 files passed, 0 failed. 0 errors and 0 warnings. Exit 0.

The separate scoped Ptah diagnostics call did not return results within its 45-second window. The requested TypeScript command completed successfully.
