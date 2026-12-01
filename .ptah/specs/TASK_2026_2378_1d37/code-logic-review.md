# Code Logic Review — `TASK_2026_2378_1d37`

Verdict: REVISE

## Summary

| Metric              | Value          |
| ------------------- | -------------- |
| Overall score       | 6/10           |
| Assessment          | REVISE         |
| Blocking issues     | 0              |
| Serious issues      | 1              |
| Moderate issues     | 1              |
| Minor issues        | 3              |
| Failure modes found | 3              |

Scope reviewed: the full uncommitted diff (11 files, +359/−50) in worktree `review-github-resilience`, plus every consumer of the changed behaviour: `classifyReviewFailure` callers, the publication outbox/service chain, the status coordinator, persistence (`sqlite-review.repository.ts`, migration `0067_review_failure_records.ts`), the RPC schema (`review-run.schema.ts`), the frontend failure rendering, the `Logger` serialization paths, DI registration/composition, the Electron esbuild bundle shape, and the sync scheduler. Suites were not re-run (memory-safe rule); the orchestrator-reported green runs (review-core 40 suites/502 tests, review-github 3 suites/73 tests, lint, typecheck) are consistent with what the code shows.

Score rationale: the four intended fixes are implemented correctly and tested against the original bugs (score floor 5–6 "real gaps"). What separates this from 7–8 "sound" is one real behavioural regression introduced by the classifier reorder (finding 1) plus an observability gap that partially defeats the change's own goal of making the network cause visible (finding 2). Nothing found rises to Blocking: no data loss, no leak of token/URL/response text into persistent logs, no retry-safety violation.

## Five logic questions

### 1. How does this fail silently?

- A deliberate publication stop is now recorded as a transient-looking GitHub failure. `classifyReviewFailure` maps a real `GitHubReviewError('publication-unavailable', …)` to `github-http` instead of `publication-blocked` (review-failure.ts:23-25 vs the now-shadowed branch at :28). The persisted run and the UI then show a GitHub-outage code for what is actually "publication paused / head moved / secret in content". Details in finding 1.
- The attempt-level failure log usually reports `causeCode: 'TypeError'` instead of the real network code, because the extraction at review-orchestrator.service.ts:315-317 walks only one `cause` level while undici puts the useful code one level deeper. The adapter's per-attempt warn log does capture it, so the information exists but not where an operator correlates by `attemptId`. Details in finding 2.
- Pre-existing and unchanged: `syncThreads` catches per repository, logs, and continues (review-orchestrator.service.ts:139-141) — a repo whose sync always fails produces no run-level signal. Acceptable by design; noted because this task's evidence (#1) lived exactly in that log line.

### 2. What user action produces unexpected behaviour?

An operator pauses publication (or resumes a run whose PR head moved) while an attempt is between the policy gate and the adapter write: the attempt fails with code `github-http` where it previously failed with `publication-blocked`. Same for a finding body that trips the secret check. Retry cadence is unchanged (only `diff-too-large` is non-retryable, review-failure-retry.ts:7), so the user-visible delta is the wrong label, not wrong scheduling. Separately: pressing "retry" on a run that failed inside a guard now correctly shows stage `other` — the intended new behaviour.

### 3. What input data produces a wrong answer rather than an error?

- A GraphQL non-OK response carries no `status` on the thrown error (github-review.adapter.ts:362 — the status argument is not passed), so a GraphQL 429 classifies as `github-http` with no `retryAt`. This is unchanged from before the diff (previously it fell to the stage fallback) and is currently harmless because `graphql()` only feeds thread pagination, never the guard. Not a regression; recorded as a residual gap.
- Theoretical only: a `cause.code` consisting of 1–80 word/dot/dash characters passes the orchestrator's log gate (review-orchestrator.service.ts:319). Error `code` fields are enum-like constants in practice; no path puts a token there. Residual risk, not a finding.

### 4. What happens when a dependency fails, times out, or returns a shape it should not?

GitHub down or hanging: each adapter GET makes up to 3 attempts with at most two 15 s timeouts (github-review.adapter.ts:168-199); each guard makes up to 3 such calls with 1 s/3 s abortable backoff (review-orchestrator.service.ts:345-359) — worst ≈ 95 s (repeated timeouts) to ≈ 141 s (slow-then-fail) per guard. The attempt survives this: the 20 s heartbeat keeps renewing the 60 s lease during the async waits and each renewal pushes `attemptDeadline` out by 60 min (:250-259, :224), so no lease expiry, no deadline pass, no double run; the attempt then fails once, stage `other`, code `github-http`, and head retry eligibility (10 min/30 min/2 h, stop after 3) applies as before. Token missing → `github-auth`, no retry. Malformed payload → `malformed-response` → `github-http` (was stage-dependent `unknown`/`lane-failed`) — more accurate, no consumer treats it specially. 401/403/404/429 are not retried at either layer (adapter spec :343-347 verifies 400/401/429 single-call).

### 5. What is missing that the requirements never mentioned?

- The nested-cause walk in the orchestrator's `causeCode` (the adapter has `describeNetworkCause`; the orchestrator re-implemented a shallower version).
- A real-instance test for `publication-unavailable` classification — the existing spec uses a plain `Error` with assigned `name`/`code` (review-failure.spec.ts:18), which the new `instanceof` branch does not catch, so the regression in finding 1 is invisible to the suite.
- The guard does not pass the abort signal its port already accepts (github-review.port.ts:63).
- Consistency note: `request()` retries HTTP 5xx (github-review.adapter.ts:214-218) but `graphql()` does not retry 5xx at all (:362) — pre-existing asymmetry, slightly more visible now that both share the network-retry loop.

## Findings

1. **Serious — classification regression: real `GitHubReviewError('publication-unavailable')` now maps to `github-http`, not `publication-blocked`.**
   Evidence: review-failure.ts:23-25 — the new `instanceof GitHubReviewError` branch handles `rate-limit`, `authentication`/`permission`/`missing-token`, and `diff-too-large`, then falls through to `'github-http'`; `publication-unavailable` is not mapped, so the pre-existing branch at :28 is unreachable for real instances. Reachability: `GithubReviewPublicationAdapter.check()` throws it when publication is paused or the head moved (github-review-publication.adapter.ts:98, :102, :105) and the secret scan throws it at :209 and :311; it propagates through `PublicationOutboxService.publish`'s rethrow (publication-outbox.service.ts:108-113) and `ReviewPublicationService.publish` (which gates on policy at :63-64, so the paused case needs a mid-attempt race, but the secret case is deterministic) into the orchestrator catch (review-orchestrator.service.ts:314) with stage `publication`. The status-coordinator path cannot deliver it (all port errors are swallowed and persisted there, review-status-coordinator.service.ts:159-182). The existing spec masks the regression: review-failure.spec.ts:18 builds a *fake* (`Object.assign(new Error(...), { name: 'GitHubReviewError', code: 'publication-unavailable' })`) which fails `instanceof` and still passes via :28. Impact: wrong persisted/UI failure code for a deliberate stop; retry behaviour unchanged (only `diff-too-large` is non-retryable), so no scheduling damage — but the operator is told "GitHub HTTP problem" for "publication paused / head moved / secret detected".
   Fix: add `error.code === 'publication-unavailable' ? 'publication-blocked' :` to the chain at review-failure.ts:23-25, and change review-failure.spec.ts:18 to use `new GitHubReviewError('publication-unavailable', 'Review publication is paused')` so the mapping is pinned for real instances.

2. **Moderate — attempt-level `causeCode` extraction stops one `cause` level short, so it usually logs `TypeError`.**
   Evidence: review-orchestrator.service.ts:315-317 reads `error.cause.code ?? error.cause.name`. Undici rejects with `TypeError: fetch failed` whose own `cause` holds the real code (`ECONNRESET`, `UND_ERR_CONNECT_TIMEOUT`, `ENOTFOUND`); the adapter preserves exactly that shape (github-review.adapter.ts:198-199). Result: the failure log tied to `attemptId` (:318-319) reports `causeCode: 'TypeError'` for the common cases, while the useful code only appears in the adapter's per-attempt warn line (github-review.adapter.ts:192). The change's stated goal was to make the true cause visible; at the correlation point it mostly is not.
   Fix: replace the inline extraction with the already-exported `describeNetworkCause` (github-review.error.ts:21-30 walks up to 4 levels, code first, sanitized) — review-core already imports from `@ptah-extension/review-github`.

3. **Minor — the guard's `getPull` is not given the abort signal.**
   Evidence: review-orchestrator.service.ts:346 calls `this.github.getPull(claim.repo, claim.prNumber)`; the port accepts a signal (github-review.port.ts:63) and the adapter honours it via `AbortSignal.any` (github-review.adapter.ts:173). On shutdown an in-flight guard request therefore runs until it settles — bounded by the adapter's own 15 s timeout (:172), then the `signal?.aborted` checks (:348, :358, :361) exit without retry, failure save, or release (the abort-during-backoff spec asserts exactly this). No hang and no wrong state; an attempt's shutdown can lag the abort by up to ~15 s.
   Fix: pass `signal` as the third argument; the resulting `'GitHub request aborted'` (code `timeout`) is already converted to `return false` by the `signal?.aborted` check at :348 before the retry test.

4. **Minor — guard × adapter retry multiplication: recommend 2 guard attempts, not 3.**
   Evidence: adapter worst case per call ≈ 30.3 s (two timeouts) to 45.6 s (three slow failures) (github-review.adapter.ts:168-199); three guard attempts plus 1 s/3 s backoff (review-orchestrator.service.ts:345-359) give ≈ 95–141 s per guard. This is *safe*: the heartbeat interval (:250-259) fires throughout the async waits, the lease cannot expire, and `attemptDeadline` is re-extended on every renewal (:253); `drain`'s deadline only gates new claims (:223). So the cost is latency, not correctness: a flapping GitHub adds up to ~2.3 min before the attempt fails. Because the adapter already retries 3× inside each guard call, a 2nd guard attempt yields 6 HTTP tries (~62–92 s worst) and the 3rd adds three more for diminishing returns — the marginal success probability between 6 and 9 tries of a read-only GET is small, and the first guard runs before any stage work, so the extra minute buys little. Recommendation: keep the transient-error policy, drop to 2 guard attempts (`attempt >= 2` at :349) unless operational data shows the third attempt rescuing runs. Not a defect; a tuning recommendation with the safety analysis the task asked for.

5. **Minor — `graphql()` retries any POST routed through it, with no read-only opt-in.**
   Evidence: github-review.adapter.ts:330-366 wraps the retry loop around the generic `graphql(query, variables)`; both current call sites are read-only queries (:373, :389), so today's retries are idempotent. A future mutation passed to the same helper would be retried after an ambiguous network failure (the server may have applied it). Lane B recorded this as a deliberate decision; the risk arrives only with the first mutation caller.
   Fix (when a mutation appears, not now): split `graphqlQuery`/`graphqlMutation` or add an explicit `retry: boolean` parameter.

## Failure modes

### FM1 — Deliberate publication stop recorded as transient GitHub failure

- Trigger: publication paused between the service policy gate and the adapter `check()`; PR head moves after the guard; finding/walkthrough body contains a secret-shaped string.
- Symptom: run fails with persisted code `github-http` (UI shows a GitHub-outage label) instead of `publication-blocked`; operators misread a policy stop as infrastructure flakiness.
- Evidence: review-failure.ts:23-25 (missing mapping), github-review-publication.adapter.ts:98/:102/:105/:209/:311 (throw sites), publication-outbox.service.ts:108-113 (rethrow), review-orchestrator.service.ts:314 (classify).
- Current handling: classified `github-http`; retried on the normal schedule (same as `publication-blocked` — only `diff-too-large` stops retries), so the damage is the label, not the cadence.
- Recommendation: finding 1's one-line mapping plus a real-instance spec.

### FM2 — Attempt failure log names `TypeError` instead of the network code

- Trigger: any guard/stage failure whose root cause is an undici network error (the production symptom this task set out to expose).
- Symptom: `Review attempt failed` log extras show `causeCode: 'TypeError'`; the real code (`ECONNRESET`, …) appears only in a separate adapter warn line with no `attemptId`.
- Evidence: review-orchestrator.service.ts:315-319 vs github-review.error.ts:21-30.
- Current handling: logged, gated by `/^[\w.-]{1,80}$/`, no leak.
- Recommendation: reuse `describeNetworkCause` in the orchestrator.

### FM3 — Shutdown waits for an in-flight guard request

- Trigger: host aborts while the guard's `getPull` is mid-flight.
- Symptom: up to ~15 s delay before the attempt unwinds as `partial` (no failure saved, no release — correct end state).
- Evidence: review-orchestrator.service.ts:346 (no signal), github-review.adapter.ts:172 (15 s bound), :348/:358/:361 (post-settle abort checks).
- Current handling: bounded wait, correct state.
- Recommendation: pass the signal (finding 3).

## Checked and fine

- **a. Retry multiplication / latency:** worst ≈ 95–141 s per guard is real but safe — heartbeat (20 s) renews the 60 s lease during async waits and extends `attemptDeadline` 60 min per renewal (review-orchestrator.service.ts:250-259); no lease expiry, deadline pass, or double run; recommendation on 2 vs 3 attempts recorded as finding 4.
- **b. Idempotency of retries:** `request()` is GET-only (github-review.adapter.ts:177); GraphQL body is a re-serialized string per attempt; body is read inside the try with a fresh `Response` rebuilt per attempt (:185-187, :345-347); `clearTimeout` in `finally` per attempt (:200-202, :359); backoff `delay()` clears its timer and listener on both paths (:128-135); caller-signal aborts throw before the retry branch (:189).
- **c. Abort handling:** `request()` honours the optional signal via `AbortSignal.any` (:173); the abort path throws `'GitHub request aborted'` and is neither retried nor saved (guard checks `signal?.aborted` first, :348; stage/orchestrator catch map aborts to `partial` with no `saveFailure` — asserted by the abort-during-backoff spec). No shutdown hang; bounded 15 s wait captured as finding 3.
- **d. Stage `other`:** present in `REVIEW_FAILURE_STAGES` (review-failure.ts:12) and `ReviewFailureStageSchema` (review-run.schema.ts:42); sqlite columns are unconstrained TEXT (0067_review_failure_records.ts:3-5) so no CHECK violation; query repository passes strings through (review-query.repository.ts:91); frontend renders stage/code/message as opaque text; `github-http` pre-exists in both enums. The wrapper (review-orchestrator.service.ts:242-248) restores the prior stage on success and leaves `other` only on throw; traced all five guard call sites — later stage failures still report `context`/`lanes`/`verification`/`publication` correctly.
- **e. Classification (other than finding 1):** `rate-limit` → `github-rate-limit` is the intended fix (the adapter throws it without `status`, so the old status branch never fired — old result was `lane-failed`/`unknown`); non-GitHub errors with 429/403+headers still reach the old status branches; `diff-too-large` preserved on both paths; `malformed-response` → `github-http` is more accurate and has no special consumer. `instanceof` is reliable: one esbuild bundle for Electron main (`bundle: true`, tsconfig paths to lib sources, `@ptah-extension/*` not external), and review-core already runtime-imports review-github (publication-outbox.service.ts:11) with `instanceof GitHubReviewError` already used in rpc-handlers (review-finding-response.ts:116).
- **f. Log safety:** `describeNetworkCause` accepts only `^[A-Za-z0-9_]{1,80}$` codes/names (github-review.error.ts:26-27); adapter/status/publication warn lines log path without query and no host, token, or response text (github-review.adapter.ts:192, github-review-status.adapter.ts:66, github-review-publication.adapter.ts:129 — the status path embeds the head sha, which is not secret); the persistent output channel serializes only error name/message/stack and never `cause` (logger.ts:19-38, :292-297), and the orchestrator's extras are allowlisted + regex-gated (review-orchestrator.service.ts:318-319); `saveFailure` stores the sanitized message (review-failure-sanitizer.ts:1-9); the RPC/renderer path re-reads the sanitized DB row. Raw `cause` reaches only the dev console (`console.error(error)`, logger.ts:361-365), which production disables (environment.constants.ts:14).
- **g. DI:** `registerReviewGithubServices` registers the status adapter as a singleton (registration.ts:11) resolved from phase 2 (phase-2-libraries.ts:557) after `TOKENS.LOGGER` in phase 0; tsyringe resolves the optional trailing param (optionality is TS-only), and the pre-existing required `TOKENS.LOGGER` in `GithubReviewPublicationAdapter` (already an injected dependency of the status adapter) means no container that worked before can fail now; all direct `new GithubReviewStatusAdapter(...)` callers are specs using two arguments, which still compile and behave (`logger?.warn`).
- **h. Test quality:** each new test fails without its fix by construction — the sync test's strict `RepoIdentitySchema.parse` fakes reject the old full-row argument (caught → `changed` 0 + `logger.error` called, both asserted against); guard tests assert call counts, warn lines, and `saveFailure` payloads the old code contradicts; stage-`other` and `github-*` assertions fail against the old stage/classifier; the unsafe-causeCode case asserts absence, not just presence. Fake timers are scoped (`beforeEach`/`afterEach`), the 31 s advance matches the new two-timeout behaviour, and no new test uses real-time waits. Gaps: no real-instance `publication-unavailable` test (finding 1) and no nested-cause test (finding 2).
- **i. Other callers/exports:** `classifyReviewFailure` has exactly one production caller (review-orchestrator.service.ts:314); the new 6th constructor parameter is optional and all existing constructions use ≤5 args; `describeNetworkCause` is used only inside review-github; the sync scheduler strips identities before `syncThreads` and is overlap-guarded (`tickActive`, review-sync-schedule.service.ts:111), so longer retrying syncs skip ticks instead of stacking; module boundaries allow scope:extension → scope:extension (eslint.config.mjs:294-296).

## Review family

Reviewer: Kimi (Moonshot AI) via the kimi CLI lane. Implementers: two codex lanes (OpenAI family). Reviewer family differs from both implementers, satisfying the routing constraint in context.md ("Reviewer must not be codex"). Lane reports were treated as claims; every load-bearing claim above was re-verified against the code.

## Residual risks

- I did not execute the test suites, lint, or typecheck (memory-safe rule); the verdict rests on reading the diff and its consumers, cross-checked against the orchestrator's reported green runs. If those runs were misreported, findings could be understated.
- The dev-console path prints raw error objects including the undici `cause` chain (host/IP, never the token — it travels in a header, and request URLs carry no credentials). Production disables console logging; if an operator runs with `PTAH_LOG_LEVEL=debug`/`NODE_ENV=development`, hostnames/IPs may reach the terminal. Judged acceptable; flagged for awareness.
- The `causeCode` log gate (`/^[\w.-]{1,80}$/`) would pass a token-shaped string if one ever appeared in an error `code` field; no current path does that. The adapter-side gate is stricter (no dots/dashes).
- GraphQL errors carry no `status`/`retryAt` (github-review.adapter.ts:360-362), so a GraphQL 429 is indistinguishable from a plain failure downstream. Unchanged by this diff; worth a follow-up if GraphQL usage grows.
- `syncThreads`' per-repo catch still logs the raw error object (review-orchestrator.service.ts:140); safe on the persistent channel per finding (f), but it is the one remaining place a future Logger change could expose `cause` — the sanitized one-line summary used elsewhere (`new Error(summary)`) would be safer.
