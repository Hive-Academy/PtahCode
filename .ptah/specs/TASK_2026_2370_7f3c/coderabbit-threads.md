=== THREAD PRRT_kwDOPngTds69ojqs apps/ptah-electron/src/di/codex-account-probe-composition.ts:33

**<picture><img src="https://storage.googleapis.com/coderabbit_public_assets/review-comment-icons-v1/amber-16.svg" width="16" height="16" align="absmiddle" alt=""></picture> Minor** · **Functional Correctness** · **Quick win**

**Resolve the lane account home before probing so login clears the same cache key.**

Electron login clears the account-probe cache under the real path of the Codex home. The lane `probeAccount` path passes its `accountHome` without resolving symlinks. When `CODEX_HOME` is a symlink and the adapter falls back to the unresolved default, the probe caches a `signed-out` result under the symlink key. Login does not clear that key. The lane can keep reporting `missing` until the probe cache window expires. The readiness check at line 361 already resolves the home, so the lane probe should use the same resolution.








=== THREAD PRRT_kwDOPngTds69ojq3 apps/ptah-electron/src/di/codex-login-composition.ts:65

**<picture><img src="https://storage.googleapis.com/coderabbit_public_assets/review-comment-icons-v1/amber-16.svg" width="16" height="16" align="absmiddle" alt=""></picture> Minor** · **Functional Correctness** · **Quick win**

**Clear the readiness reader's cached result when sign-in completes.**

The sign-in callback at `codex-login-composition.ts:65` invalidates only the account probe. `CodexReadinessReader` keeps its own cached result in `last` (`codex-readiness.reader.ts:61-64`). The probe invalidation does not reach that cache. After a signed-out read is stored, a successful sign-in followed by an ordinary `read()` within 60 seconds returns the cached `signed-out` result and never calls the account probe (`codex-readiness.reader.ts:110-117`). The stale result persists until the 60-second window expires or a caller passes `refresh`.

Sign-in completion must also invalidate the reader's cached result, so the next ordinary read reaches the account read. Refresh reads already bypass this cache, so the change affects only ordinary reads.







=== THREAD PRRT_kwDOPngTds69ojq9 libs/backend/auth-providers/src/lib/providers/codex/codex-auth.service.ts:29

**<picture><img src="https://storage.googleapis.com/coderabbit_public_assets/review-comment-icons-v1/amber-16.svg" width="16" height="16" align="absmiddle" alt=""></picture> Minor** · **Data Integrity & Integration** · **Quick win**

**Use the same home identity for all auth methods.**

If `CODEX_HOME` is a symlink to account home A at construction, the retained delegate pins A. If the symlink later points to home B, `isAuthenticated()` resolves B, but `getTokenStatus()`, `getSignInOutcome()` and `clearCache()` still use A. When A is signed out and B is signed in, the same service gives conflicting answers.

Resolve the home consistently for all methods. If the facade should follow the symlink, obtain the delegate from `owner.forHome(this.home)` for each operation. This keeps stable paths unchanged and makes all operations follow a retargeted path.







=== THREAD PRRT_kwDOPngTds69ojrI libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts:331

**<picture><img src="https://storage.googleapis.com/coderabbit_public_assets/review-comment-icons-v1/amber-16.svg" width="16" height="16" align="absmiddle" alt=""></picture> Minor** · **Functional Correctness** · **Quick win**

**Return a model-list failure when the Codex sign-in state is unreadable and no catalog is returned.**

When `getSignInOutcome()` returns `'unreadable'`, the sign-in check yields `undefined`. The `signedIn === false` branch does not run, and no `lastFailure` is set. The fetcher then returns `[]`. The base code threw `not-signed-in` for the same unreadable state, because `isAuthenticated()` returned `false`. The docstring also limits `[]` to a catalog that answered with no models.

An unreadable account with an empty or failed catalog now reports a successful empty list. The caller loses the error reason that the base revision reported.

Keep `[]` for a signed-in account whose catalog answered with no models. For an unreadable account with no catalog, throw a classified `ModelListError` instead. Choose the reason from `ModelListFailureReason`. Keep the `lastFailure` throw ahead of this branch, so a classified adapter failure is not replaced.







