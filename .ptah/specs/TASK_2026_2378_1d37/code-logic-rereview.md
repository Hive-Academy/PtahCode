# Code Logic Re-Review — `TASK_2026_2378_1d37` (fix round)

Verdict: APPROVED

Re-reviewed the uncommitted diff (now 12 files, +386/−54) in worktree `review-github-resilience` against the fix-round report (treated as claims). Fix-round deltas confirmed confined to the declared write set: `review-failure.ts`/`.spec.ts`, `review-orchestrator.service.ts`/`.spec.ts`, and one export line in `review-github/src/index.ts`; the review-github adapter files are byte-identical to round 1 (same diffstat). Suites not re-run (read-only rules); reported runs (87 tests, tsc ×3, eslint) are consistent with the code read.

## Per-finding status

### Finding 1 (Serious — publication-unavailable misclassified): Resolved

`review-failure.ts:23-28` now maps, inside the `instanceof GitHubReviewError` branch: `rate-limit`→`github-rate-limit`; `authentication`/`permission`/`missing-token`→`github-auth`; `diff-too-large`→`diff-too-large`; `publication-unavailable`→`publication-blocked` (:26); then HTTP-status precedence for `code === 'http'` (429 or 403+rate-headers→`github-rate-limit`, 401/403→`github-auth`), else `github-http`. The spec uses real instances: `review-failure.spec.ts:18` (`new GitHubReviewError('publication-unavailable', …)` → `publication-blocked`) and the `classifies GitHub %s before lane failures` table (:30-37) which includes `['publication-unavailable', 'publication-blocked']` in stages `lanes` and `publication`. If the `publication-unavailable` mapping were deleted, both would fall to `github-http` and fail — the regression is pinned. A duck-typed legacy case (`Object.assign(new Error(…), { name: 'GitHubReviewError' })` → `unknown`, :21) documents that only real instances take the new branch.

Original-vs-now for a REAL `GitHubReviewError` (original = `git show main:…/review-failure.ts`; a real instance never has a `headers` property, so `rateLimited` is false on both sides):

| Error (code, status) | Original `lanes` | Original `context`/`publication` | Now (all stages) | Assessment |
|---|---|---|---|---|
| missing-token | lane-unavailable¹ | unknown | github-auth | Intended (brief's list) |
| authentication | lane-failed | unknown | github-auth | Intended² |
| permission | lane-failed | unknown | github-auth | Intended² |
| rate-limit | lane-failed | unknown | github-rate-limit | Intended² |
| malformed-response | lane-failed | unknown | github-http | Intended (brief's list) |
| http, no status | lane-failed | unknown | github-http | Intended (brief's list) |
| http, 401 | github-auth | github-auth | github-auth | Same — previously correct, preserved |
| http, 403 | github-auth | github-auth | github-auth | Same — preserved |
| http, 403 + rate headers | github-auth³ | github-auth³ | github-auth³ | Same — sub-branch unreachable for real instances on both sides |
| http, 429 | github-rate-limit | github-rate-limit | github-rate-limit | Same — preserved |
| http, 404/406/500 | github-http | github-http | github-http | Same — preserved |
| timeout | lane-timeout⁴ | unknown | github-http | Intended (brief's list) |
| publication-unavailable | publication-blocked | publication-blocked | publication-blocked | Restored (the round-1 regression) |
| diff-too-large | diff-too-large | diff-too-large | diff-too-large | Same — preserved |

¹ message "GitHub bot token is unavailable" matches the original `/unavailable/` lane test. ² Outside the brief's narrow parenthetical but required by the round-1 fix set ("GitHubReviewError classified by its own code BEFORE the lane fallback") and consistent with the original's own status rules (401/403→`github-auth`, 429→`github-rate-limit`); the old results (`lane-failed`/`unknown`) were the bug of context.md item 3, not previously-correct behaviour. ³ `GitHubReviewError` never carries `headers`, so `rateLimited` is false for real instances in both versions; the new `status === 403 && rateLimited` sub-branch is defensive parity, exercised in the spec only by artificially attaching `headers` (`review-failure.spec.ts:41`). ⁴ message "GitHub request timed out" matched `/timed out/`.

No previously-correct result changed for the worse.

### Finding 2 (Moderate — causeCode logged `TypeError`): Resolved

`review-orchestrator.service.ts:315-316` now computes `causeCode = describeNetworkCause(error.cause)` (imported from `@ptah-extension/review-github`, exported at `review-github/src/index.ts:6`). For the real undici shape — `GitHubReviewError.cause = TypeError('fetch failed')` whose `.cause` has `code: 'UND_ERR_CONNECT_TIMEOUT'` — `describeNetworkCause` (`github-review.error.ts:21-30`) skips the codeless TypeError, keeps its name, and returns the nested `UND_ERR_CONNECT_TIMEOUT`: the real code is now logged at the attempt level. Calling it on `error.cause` rather than the error is correct for every construction in review-github: the error's own `code` ('http'/'timeout') matches the code regex and would shadow the chain; all cause-carrying throw sites (adapter `request()` :198-199, `graphql()` :357-358, status adapter :67-68, publication adapter :130-131) pass the raw fetch rejection. For the own-timeout shape the cause is an abort `DOMException`/`Error` whose `code` is numeric or absent and whose `name` is `AbortError` — logged as `AbortError`, a safe short string. Errors built without a cause (`rate-limit`, `authentication`, 404s, `missing-token`) yield `undefined` and no `causeCode` key. Nothing beyond `^[A-Za-z0-9_]{1,80}$` can be returned, and the orchestrator re-gates with `/^[\w.-]{1,80}$/` (:318) — the composition can only log strict-pattern strings; messages/URLs/hosts never pass. The updated spec builds the exact nested shape and asserts both the safe code and the `TypeError` fallback for an unsafe nested code, plus a JSON sweep for URL/secret absence (`review-orchestrator.service.spec.ts:213-227`).

### Finding 3 (Minor — guard getPull without signal): Resolved

`review-orchestrator.service.ts:345` passes `signal` as getPull's third argument. In the catch, `if (signal?.aborted) return false;` (:348) runs before the transient test, and the adapter only throws `'GitHub request aborted'` when that same signal is aborted (`github-review.adapter.ts:170,189` and the backoff `delay()`), so an abort is never retried and never reaches `classifyReviewFailure`/`saveFailure`. The process-level catch still maps aborts to `status = 'partial'` with no release (`:311-312, :330`), leaving the attempt for resume — unchanged. The new spec `stops an in-flight pull on abort without saving a failure` asserts the signal is passed (`toHaveBeenCalledWith(claim.repo, claim.prNumber, controller.signal)`), one call, no saved failure; against the old code the mock's promise never settles (no signal received), so the test hangs and fails — a real detector.

### Finding 4 (Minor — 3 guard attempts): Resolved

Cap is now 2 with a single 1 s abortable backoff: the throw condition `attempt >= 2` (:349) fires on the second failure, so at most 2 getPull calls and one `Review guard retry 1` warn; the backoff timer/listener cleanup is unchanged and correct. No off-by-one: attempt 1 failure → retry; attempt 2 failure → throw. `exhausts two transient %s errors and records the last failure` asserts 2 calls, 1 warn, `saveFailure` with the *last* error, release `failed`; under the old cap of 3 the mock queue (2 rejections) would let the third call hit the default resolving mock, so no failure would be saved and the call-count assertion would fail — detects the old behaviour. Worst-case guard latency drops to ≈ 62–92 s; the lease/heartbeat analysis from round 1 is unaffected.

## New defects introduced by the fix round

None found.

- `index.ts:6` adds `describeNetworkCause` to the *existing* export from `./lib/github-review.error` — no new module edge. review-github still imports nothing from review-core (grep: only a spec comment mentions it), so no cycle; the review-core→review-github runtime edge pre-exists (`publication-outbox.service.ts:11`) and both libs ship in the same esbuild bundle, so the `instanceof`/function identity is single-copy.
- `describeNetworkCause(cause)` is now called on every caught error, not just GitHub ones: for causeless errors it returns `undefined` immediately (loop guard `typeof current === 'object'`), and for foreign causes it applies the same strict sanitization. No throw path.
- Informational (not a finding): the `http && status === 403 && rateLimited` sub-branch is unreachable for real `GitHubReviewError` instances because the class never carries `headers` — identical unreachability existed in the original status rules, and the spec exercises it only via an artificial `Object.assign(error, { headers })` (`review-failure.spec.ts:41`). Harmless defensive parity.
- Round-1 residuals stand unchanged and are not re-litigated here: dev-console (non-prod) printing of raw error causes, GraphQL errors carrying no `status`/`retryAt`, and the syncThreads per-repo catch logging the raw error object (safe on the persistent channel).

## Score

9/10. All four round-1 findings are resolved with tests that genuinely detect the old behaviour, the classification table shows no regression against the original for any real `GitHubReviewError`, and the one new export is cycle-free. What keeps this from 10: the fix-round report's own mapping table lists `http 403 with rate headers` as a behavioural change although it is unreachable for real instances (cosmetic inaccuracy in the report, not the code), and the residual items above remain open by design.
