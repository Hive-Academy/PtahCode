# TASK_2026_2378_1d37 — Harden review GitHub requests and fix thread sync

Type BUGFIX, depth Minimal. Worktree: `.claude-worktrees/review-github-resilience`, branch `fix/review-github-resilience`.

## Evidence (investigated on the dev machine, installed Electron build, 2026-12-01)

Sources: `~/.config/Ptah/logs/Ptah Electron-2026-*.log`, `~/.ptah/state/ptah.sqlite` (review_* tables, read-only).

1. **Thread sync never works.** `Review thread sync failed` every minute (about 1440/day since Nov 16).
   ZodError `unrecognized_keys: enabled, dryRun, publicationPaused` from `RepoIdentitySchema.parse` (`.strict()`)
   in `GithubReviewAdapter.path()`. Cause: `ReviewOrchestratorService.syncThreads` iterates
   `settings.repositories` entries (full settings rows) and passes the row itself to `github.listOpenPulls` /
   `listOwnReviewsAndThreads`. `ReviewSyncScheduleService.enabledRepos` already strips to `{owner,name}`, but
   `syncThreads` re-reads settings and loses that.
2. **"GitHub request failed / timed out" kills whole attempts.** 65 of 267 failed attempts.
   - `GithubReviewAdapter.request()` catch swallows the original fetch error: `throw new GitHubReviewError('http','GitHub request failed')`.
     No log, no `cause`. The real error (for example `UND_ERR_CONNECT_TIMEOUT`, `ECONNRESET`, `ENOTFOUND`) is lost.
   - The retry loop retries only HTTP 5xx, never network-level errors.
   - Failures land 10-15 s (median 10.5 s; undici connect timeout is 10 s) after a stage completes, i.e. inside
     `ReviewOrchestratorService.guard()` which does a fresh `github.getPull` before and after every stage
     (about six per attempt). One transient failure discards a 10-18 minute run.
   - Network is healthy when probed (curl and Node fetch 25/25 ok, DNS 2-8 ms); no event-loop hangs correlate
     (0/54). So the true cause is unknown and must be made visible and tolerated, not guessed.
3. **Misleading stage/code.** A guard failure after triage is stored with `failureStage='lanes'` and code `lane-failed`
   (or `lane-timeout` for a timeout) because `failureStage` is set to `lanes` before the guard call, and
   `classifyReviewFailure` checks the `stage === 'lanes'` branch before any GitHub check. `GitHubReviewError`
   carries `code`/`status` but the classifier only reads `status`.
4. (Not code) bot token lacks "Commit statuses: Read and write". Owner action. Out of scope.

## Plan: two file-disjoint lanes

- **Lane A (orchestrator side)** write set: `libs/backend/review-core/src/lib/review-orchestrator.service.ts`,
  `review-orchestrator.service.spec.ts`, `review-failure.ts`, `review-failure.spec.ts` (and `review-failure-retry.ts` only if needed).
  Items: syncThreads identity fix; guard tolerance for transient GitHub failures; failure stage/code classification; log the error cause.
- **Lane B (adapter side)** write set: `libs/backend/review-github/src/lib/github-review.error.ts`,
  `github-review.adapter.ts` and `github-review.adapter.spec.ts`, plus cause-preservation only in
  `github-review-status.adapter.ts` / `github-review-publication.adapter.ts` (+ specs) if they swallow fetch errors the same way.
  Items: keep and log the fetch error cause; retry network-level GET errors; same for GraphQL reads.

Review: independent `claude` lane on `git diff main...HEAD` (code-logic). Verify: scoped `npm run verify` per CLAUDE.md.

## Decisions
| # | Decision | Evidence | Reversible |
|---|---|---|---|
| D1 | Do not change the 15 s per-request timeout. | Healthy network, cause unknown. | yes |
| D2 | No fix for the status-permission problem. | Token configuration, not code. | n/a |
| D3 | antigravity gets one narrow lane, codex the other. | antigravity Claude/GPT 5 h window at 90%; codex has confirmed room. | yes |

## Lane exhaustion / failures (this run)
| Lane | Family | Cause | Evidence | Reset |
|---|---|---|---|---|
| antigravity | antigravity | tool-schema error, not a limit: `ptah_inspect` `base` pattern `(?!` rejected by its validator; 0 tool calls | lane output, agent 92bd6e18 | n/a |
| claude (review lane) | claude | weekly usage limit, out of credits | lane output "You've hit your weekly limit · resets Dec 4, 3pm (Africa/Cairo)"; signal reset-at 2026-12-04T13:00Z; agent d07809a1 | 2026-12-04T13:00Z |

## Review routing
Implementers: codex (lane A, lane B). Reviewer must not be codex. claude lane exhausted, antigravity unusable (schema error), so fallback order: other family (kimi lane) -> in-process subagent with a recorded reason and weaker-evidence label.

## Verification done by the orchestrator (not lane claims)
- `npm run verify -- --related -p @ptah-extension/review-github`: pass (exit 0).
- review-core under Electron's Node (`npm run test:native -- review-core`): 40 suites / 502 tests pass. Under system Node 20 four sqlite suites SIGSEGV (better-sqlite3 13 built for Electron ABI, needs Node >= 22): environment, not the diff.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/review-core,@ptah-extension/review-github`: 4/4 pass.
