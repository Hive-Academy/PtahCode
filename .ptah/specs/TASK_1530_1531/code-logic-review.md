# Code Logic Review — `TASK_1530_1531`

## Summary

| Metric              | Value     |
| -------------------- | --------- |
| Overall score        | 8/10      |
| Assessment           | APPROVED  |
| Blocking issues       | 0         |
| Serious issues        | 0         |
| Moderate issues       | 1         |
| Failure modes found   | 0 new (1 fixed) |

## Five logic questions

### 1. How does this fail silently?

No new silent-failure path was introduced. The skip is recorded with an explicit, searchable
reason in `cron:runs` (`job-runner.ts:469-472`), via `markSkipped`, not swallowed. A genuine
`resolveForPath` failure that is *not* the native-runtime refusal is still rethrown unchanged
(`job-runner.ts:474`) and still reaches `run()`'s catch block, which calls `markFailed`
(`job-runner.ts:396-399`) — no change in visibility for that case.

### 2. What user action produces unexpected behaviour?

None identified for this diff. A user who sets Codex (or a provider-session id) as the
workspace's active provider and has a cron job attached to that workspace will now see
`skipped` runs with a clear reason instead of a crash loop — this is the intended behaviour
change, not a regression.

### 3. What input data produces a wrong answer?

The new branch is gated by `isNativeRuntimeRefusal`, which requires an exact message/providerId
match (`auth-required.error.ts:50-57,65-74`). Verified against the actual throw site in
`workspace-llm-resolver.ts:119-130`: it only rethrows when `error instanceof AuthRequiredError`
and `providerId` is `'openai-codex'` or a provider-session id — the same condition
`isNativeRuntimeRefusal` checks, so the guard and the throw site stay in lock-step. No
false-positive path found that would skip a job that should have failed or succeeded.

### 4. What happens when a dependency fails?

If `resolveForPath` throws anything else (network error, misconfigured provider, missing auth
unrelated to Codex), `isNativeRuntimeRefusal` returns `false` and the error is rethrown
unchanged (`job-runner.ts:474`), preserving the pre-fix behavior of `markFailed`. This was
explicitly checked against the resolver's own catch block (`workspace-llm-resolver.ts:131-137`),
which already degrades most other profile-build failures to a warning + process-wide-auth
fallback *inside* the resolver, rather than throwing — so by the time an error reaches
`JobRunner.dispatch`, it is already either the native-runtime refusal or a genuine failure
worth recording. No gap found.

### 5. What is missing that the requirements never mentioned?

The reason string interpolates `error.providerId` directly into job-runner output
(`job-runner.ts:471`) and into the logger metadata (`job-runner.ts:467`). `providerId` here is
always one of a small fixed set of known provider ids (`'openai-codex'` or a
`ProviderSessionProviderId`), never user-controlled free text, so this does not conflict with
the repo's "errors must not leak secrets/paths" convention (`file-settings-errors.ts` pattern) —
it is informational provider naming, not a path or secret.

## Failure modes

Scope reviewed: `JobRunner.dispatch` (`job-runner.ts:420-584`), `JobRunner.run`
(`job-runner.ts:286-419`), `isNativeRuntimeRefusal`/`AuthRequiredError`
(`auth-required.error.ts`), `WorkspaceLlmResolver.resolveForPath`
(`workspace-llm-resolver.ts:86-150`), and the new regression test
(`job-runner.spec.ts:364-384`). No failure mode was found in the new code; the one failure mode
this diff fixes (every scheduled fire against a Codex/provider-session workspace recorded as a
hard failure, forever) is closed by the new catch. Residual uncertainty: the resolver's
degrade-to-process-wide-auth fallback for *other* profile-build failures (not part of this diff)
means `auth` can legitimately be `undefined`/process-wide even on the happy path — this is
pre-existing behavior, not something this fix changes or needs to handle differently.

## Blocking issues

None.

## Serious issues

None.

## Moderate and minor issues

### Comment slightly overstates generality (Minor)

- File: `job-runner.ts:459-463`
- The comment says "Codex and provider-session chat have no background route... That is true of
  every host," which is accurate, but the surrounding doc comment at the top of the file
  (`job-runner.ts:25-30`) was not updated to mention this third terminal outcome path explicitly
  tied to issue #1530 — a reader of the file header alone would not learn that a
  `resolveForPath` refusal is one of the ways `skipped` gets reached. Not a correctness issue;
  flagged only because the header comment otherwise enumerates every skip source carefully.

### Type narrowing relies on exact string equality (Moderate)

- File: `auth-required.error.ts:50-57, 65-74`
- `isCodexNativeRuntimeRefusal`/`isProviderSessionNativeRuntimeRefusal` match on an exact
  `message` string. If `CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE` or
  `providerSessionNativeRuntimeRequiredMessage(...)` is ever edited at the throw site
  (`workspace-llm-resolver.ts` or wherever the profile resolver throws it) without updating this
  guard in lockstep, the skip silently stops matching and the job reverts to failing every fire
  — the exact bug #1530 reports, reintroduced with no compiler signal. This is pre-existing
  design (not introduced by this diff) and is already guarded by a shared constant rather than a
  duplicated literal, which mitigates most of the risk. Flagged as moderate because it is the
  single point of fragility this whole fix depends on, and no test asserts the constant's value
  itself (only that the mock built from the constant round-trips) — a future edit to the message
  text in one place and not the other would pass this new test by construction (the mock always
  uses the same constant) while breaking production behavior. No action required for this PR;
  worth a follow-up contract test asserting `isNativeRuntimeRefusal` against the resolver's real
  throw, not just a hand-built mock.

## Data flow

1. `JobRunner.run()` claims a slot, calls `dispatch()` — OK.
2. `dispatch()` reaches the non-`handler:` branch, calls `workspaceLlm.resolveForPath(...)` —
   OK, wrapped in try/catch.
3. On success: `model`/`auth` assigned, flow continues unchanged to `internalQuery.execute` —
   OK, no uninitialized-variable path exists (both `let` bindings are written before the first
   read in every path that does not return early).
4. On native-runtime refusal: logged at `warn`, function returns
   `{ outcome: 'skipped', reason }` immediately — OK, no `internalQuery.execute`, no stream
   drain, no `verifyOutputs` call occurs, matching the "no query ran" invariant.
5. On any other error: rethrown unchanged — OK, reaches `run()`'s catch, `markFailed` called,
   `lastRunAt` updated, matching prior behavior exactly.
6. Back in `run()`: `result.outcome === 'skipped'` → `markSkipped(runId, result.reason ?? ...)`,
   `lastRunAt` updated (handler did run and reach a verdict) — OK, matches the documented
   TASK_2026_315/C2 convention already in the file.

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| Scheduled job against a Codex/provider-session workspace no longer fails every fire | COMPLETE | none |
| Run history shows a clear, actionable reason instead of a crash | COMPLETE | none |
| Other `resolveForPath` failures still recorded as `markFailed` (no behavior change) | COMPLETE | none |
| `requiredOutputs` verification correctly bypassed on this skip path | COMPLETE | none — no query ran, so there is nothing to verify; this is consistent with the `handler:` branch's own `result.outcome !== 'skipped'` guard just above it |
| Regression test exercises the real `run()` → `dispatch()` path, not a stubbed shortcut | COMPLETE | none |

Implicit requirements not addressed: none identified. `lastRunAt` update semantics for this new
skip source were not explicitly requested but are correctly inherited from the existing
`outcome === 'skipped'` handling in `run()`.

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Codex as workspace provider | YES | `isNativeRuntimeRefusal` → skip | none |
| Provider-session id as workspace provider | YES | same guard (`isProviderSessionNativeRuntimeRefusal`) | none |
| `resolveForPath` throws an unrelated error (network, config) | YES | rethrown, `markFailed` as before | none |
| `job.requiredOutputs` set on a job that gets this skip | YES | `verifyOutputs` never called because the skip returns before the execute/stream/verify block | none |
| Abort signal fires while `resolveForPath` is in flight | YES (pre-existing) | `run()`'s outer `localCtl.signal.throwIfAborted()` calls bracket `dispatch()`; an abort during the awaited call surfaces as a normal abort, not a native-runtime skip, since `isNativeRuntimeRefusal` would return false for an `AbortError`-shaped rejection | none |
| Message/providerId literal drifts between throw site and guard | NO | n/a | see Moderate issue above — not introduced by this diff |

## Verdict

- Recommendation: APPROVE
- Confidence: HIGH
- Top risk: the fix's correctness is entirely dependent on `isNativeRuntimeRefusal`'s exact
  string/providerId match staying in sync with the resolver's actual throw site; that coupling
  predates this diff and is not made worse by it, but it is the one thing that could silently
  regress issue #1530 again.
- What a robust implementation would add: a contract-level test (even one, in
  `workspace-llm-resolver.spec.ts` or a shared integration spec) that calls the real
  `WorkspaceLlmResolver.resolveForPath` with a Codex-active workspace and asserts
  `isNativeRuntimeRefusal(caughtError)` is `true`, rather than relying only on a hand-built mock
  in `job-runner.spec.ts` that necessarily uses the same shared constants and therefore cannot
  catch a drift between the two call sites.
