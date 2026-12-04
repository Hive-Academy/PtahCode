# Batch A Parts 3-4: Codex account probe (App Server)

## Files

Created:
- `libs/backend/codex-runtime/src/lib/codex-account-probe.ts`: `CodexAccountProbe` (`forHost`,
  `probe(home, {includeQuota?, refresh?})`, `clearCache`, `close`), `CodexAccountProbeResult`,
  `codexQuotaExhausted`, timeout and cache constants. Re-exported from `codex-runtime/src/index.ts`.
- `libs/backend/codex-runtime/src/lib/codex-account-probe.spec.ts`: 16 tests.
- `apps/ptah-electron/src/di/codex-account-probe-composition.ts`: `electronCodexAccountHome()`,
  `electronCodexAccountProbe(container, logger)` (WeakMap singleton per container).

Modified:
- `libs/backend/cli-agent-runtime/.../codex/codex-app-server-lane.adapter.ts` and spec: optional
  `probeAccount?` on `CodexLaneRuntimeProvider`; private `assertAccountUsable` after
  `profiles.resolve`.
- `apps/ptah-electron/src/di/codex-lane-composition.ts`: wires `probeAccount` with `includeQuota: true`.
- `libs/backend/auth-providers/.../codex/codex-readiness.reader.ts` and spec: optional 5th
  `account` parameter; `refresh` passed through.
- `apps/ptah-electron/src/di/codex-login-composition.ts`: passes the probe to the reader.

## RPC calls and limits

- `account/read { refreshToken: false }` gives the sign-in state. The email is stripped from the result.
- `account/rateLimits/read` runs only when `includeQuota` is set. Quota is exhausted when
  `ordinaryUsageAllowed === false`.
- Timeout: 10 s per probe. A slow App Server must not block lane start for long.
- Cache: 30 s per Codex home, for `signed-in` and `signed-out` results only. Failures are not
  cached, so the next call retries. Concurrent calls for one home share one in-flight read.
  `refresh: true` skips the cache.
- Each probe starts a short-lived App Server and closes it when done. Nothing keeps running.

## Zero-model-turn guard

`CodexAppServerLaneAdapter.runSdk` calls `assertAccountUsable(binary.path,
resolved.lane.identity.normalizedHome, binary.selection)` after resolving the profile and before
any thread or turn starts.
- Signed out: throws `Codex is not signed in. Sign in to Codex before starting a lane.`
- Quota exhausted: throws a usage-limit error.
- Unavailable, timeout or a rejected probe: logs a warning and the lane continues, so a probe
  failure never blocks a lane that would work.
- No probe provided: the check is skipped.

## Decisions

- `createProcess` returns the narrow `CodexAccountProbeProcess` type instead of the full
  `CodexAppServerProcess`. The real process fits it, and specs can use a light fake.
- `resolveCodexHome` is not exported from the `auth-providers` barrel. So
  `electronCodexAccountHome()` copies its rule and resolves symlinks to the real path, which the
  probe's home check needs.
- The lane probe checks the home the lane itself passes (`resolved.lane.identity.normalizedHome`),
  not `electronCodexAccountHome()`. That home is already canonical and follows the composition's
  `input.env`. `binaryPath` and `selection` are ignored; the probe picks its executable from the
  shared selection snapshot on each read.
- An `unavailable` result at the `home` stage maps to `{outcome: 'unreadable', unreadable: 'home'}`,
  because the readiness sign-in type requires `outcome`. An `unavailable` result at the `start`
  stage falls back to `auth.getSignInOutcome()`.

## Proposed Removals

These are for the user to review. Nothing here was dropped silently.
- Readiness no longer shows a `stale` sign-in state, because `account/read` gives no token-age
  data. It also no longer reflects the exact on-disk `auth.json` state.
- Neither rollout-usage reader was removed. Both are proposed as follow-up work:
  - The `auth-providers` reader is the offline quota fallback.
  - The `cli-agent-runtime` reader supplies the resume-gate context size and usage reconciliation.
- `'provider-cli'` is not an existing shared source label. The probe uses its own literal.
- The lane guard adds about 1-2 s of App Server start-up when the cache is cold.
- The lane's `detect()` still uses the `auth.json` credential probe. It was not changed; that is
  out of scope.

## Verification

- `codex-account-probe.spec.ts`: 16/16 passed (focused jest).
- Every other check runs in the coordinator's scoped inner loop. See `status.md` and the PR
  test plan for the results.
