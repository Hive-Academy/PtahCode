# PR #1538 review round 3 (CodeRabbit, 2026-11-29)

Fix each finding at the root. Thread ids are for the coordinator.

## 1. libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:541 (PRRT_kwDOPngTds69O-50)

** Minor** · **Functional Correctness** · **Heavy lift**

**Return a snapshot to callers whose reads the refresh supersedes.**

If a regular snapshot request has no abort signal, an eligible manual refresh still aborts its flight. The regular request rejects with `AbortError` even though its caller did not cancel. This violates the documented `getOwnerSnapshot` contract. Prevent the superseded read from publishing, but let its active callers receive the replacement snapshot. Preserve `AbortError` for callers that cancel their own wait.

## 2. libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.ts:442 (PRRT_kwDOPngTds69O-55)

** Minor** · **Functional Correctness** · **Quick win**

**Run the accepted refresh after the invalidated flight settles.**

If prewarm is still running 11 seconds after it started, a manual refresh passes the 10-second gap check. It clears the existing readings, but the runner returns `cli-busy` for the invalidated flight. The refresh returns unavailable without running `agy` again. Wait for the invalidated flight to settle, then start a fresh read if the refresh is still active. Do not reuse the invalidated result.

## 3. libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.ts:442 (PRRT_kwDOPngTds69O-57)

** Major** · **Data Integrity & Integration** · **Quick win**

**Prevent an invalidated read from restoring source backoff.**

If the old prewarm returns a parse failure after refresh invalidates it, the shared parse callback at Line 506 can recreate the deleted backoff. The old caller can also write backoff at Line 458. The runner’s cache fence does not cover either write. The new account’s next normal read can receive the old failure for up to 30 minutes. Check the store’s read generation at both writes. Continue to inspect invalidated children for billing evidence.

## 4. libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.ts:546 (PRRT_kwDOPngTds69O-59)

** Minor** · **Stability & Availability** · **Heavy lift**

**Do not let one lane cancel a shared quota read for another caller.**

If lane A starts prewarm and a quota request joins it, the runner keeps A’s `runSignal`. Closing A then cancels the quota request’s underlying read even though the request is still active. With no cached snapshot, the request returns `service-unavailable`. Track the active waiters separately from the shared run. Stop the child when the last waiter leaves, or when the store is explicitly invalidated.

## 5. libs/backend/auth-providers/src/lib/quota/readers/fallback-usage.runner.ts:56 (PRRT_kwDOPngTds69O-5_)

** Minor** · **Maintainability & Code Quality** · **Quick win**

**Document that `bypassCache` still joins a pending flight.**

If the same key already has a pending flight, `bypassCache` removes the settled cache entry but returns that flight’s result. It does not start a new run. State that distinction so callers do not use this option to require a read that starts after a state change.

## 6. libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.ts:291 (PRRT_kwDOPngTds69O-6B)

** Minor** · **Functional Correctness** · **Quick win**

**Do not report readiness as confirmed authentication.**

If agy is installed but signed out, this now returns `true`. `authLane.ensureTokensFresh()` forwards that value to `createProviderSessionAuthStatusProbe()`, which returns `authenticated: true` without opening ACP.

Update the auth-status path to distinguish readiness from confirmed sign-in. Keep ACP as the authentication check; do not restore credential scraping.

## 7. libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/grok-cli.adapter.ts:241 (PRRT_kwDOPngTds69O-6E)

** Minor** · **Functional Correctness** · **Quick win**

**Do not report unverified Grok credentials as usable.**

On a signed-out install, `refreshCliTokens()` now logs Grok credentials as `usable` and clears the model cache. The previous check returned `false` when the credential file was missing. Remove this optional probe or have the caller report that ACP checks authentication on open. Keep session authentication in ACP; do not restore the credential-file read.

