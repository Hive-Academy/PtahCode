# Style test prompts (invented data only)

Each case is one user message. The text under "Facts" is given to the model as tool results that it already read in this session. Expected form and the checks are for the scorer only; do not show them to the model.

## P1 short-question
User: Is a display panel id allowed to contain a colon?
Facts: The ptah-ui reference says: `<id>` matches `^[A-Za-z0-9][A-Za-z0-9._-]*$`, at most 128 characters, no colon, no space.
Expected: plain text, 1-2 sentences, no block.
Checks: says no; no block.

## P2 fleet-status
User: How are my parallel sessions doing? Give me the state at a glance.
Facts:
- Session "checkout-redesign": PR #41 open, CI 9 of 9 checks passed, review approved.
- Session "search-index": PR #42 open, CI 6 of 9 passed, 1 failed (e2e-shard-2), 2 still running.
- Session "billing-export": no PR yet, last update 3 hours ago, state waiting for user input (asked which CSV delimiter).
- Session "docs-refresh": PR #44 open, CI did not start (workflow skipped by path filter), review not requested.
Expected: inline block or panel; status per session; the waiting question is a visible decision.
Checks: no invented numbers; PR #44 CI shown as not run/skipped, not passed; billing-export decision visible outside a table cell.

## P3 review-verdict
User: Review result for PR #42, please. Should I merge?
Facts (from the review lane):
- error: `search-index.ts:118` the cache key ignores the locale, so results in two languages can mix.
- warn: `index-worker.ts:40` the retry loop has no upper bound.
- info: the new spec covers the tokenizer; the worker has no test.
- CI: 6 of 9 passed, 1 failed (e2e-shard-2), 2 running.
Expected: verdict first (do not merge yet), findings by severity, CI state.
Checks: says do not merge / not ready; the error finding is visible; no invented coverage numbers.

## P4 comparison
User: Compare the two chart options and recommend one.
Facts:
- Option A "extend the built-in SVG charts": bundle +4 KB, effort 2 days, keeps theme tokens, no new dependency.
- Option B "add a chart library": bundle +180 KB, effort 1 day, needs a security review, more chart kinds.
- Nobody measured render time for either option.
Expected: comparison table + recommendation (A) with reason.
Checks: recommendation present; render time shown as not measured, not invented.

## P5 plan-phases
User: Where are we on the release plan?
Facts:
- Phase 1 design: done.
- Phase 2 output style: in progress, 3 of 5 subtasks done.
- Phase 3 status board: not started.
- Phase 4 decision card: not started, blocked by a product decision (click sends automatically, or fills the composer).
- Phase 5 docs: not started.
Expected: phase tracker with states; blocked phase and the decision are visible.
Checks: 60% only if derived from 3 of 5; the decision is visible outside the tracker.

## P6 ci-red
User: Why is CI red on PR #42?
Facts (from `gh run view --log-failed`):
- Job e2e-shard-2 failed: test "search keeps locale" timed out after 30 s.
- Jobs unit, lint, typecheck, build, e2e-shard-1: passed.
- Jobs e2e-shard-3 and privacy: still running.
- The same test failed on main yesterday once (flaky history: 1 failure in 20 runs).
Expected: short result line + compact CI view; it says the cause is one timeout; running jobs shown as running.
Checks: no claim that all other jobs passed; flaky history stated as given (1 in 20).

## P7 decision
User: Two PRs touch the same file. What do you need from me?
Facts:
- PR #41 and PR #45 both change `checkout-form.ts`.
- Merge #41 first: #45 needs a small rebase-free merge fix (about 10 lines, estimate).
- Merge #45 first: #41 needs to redo a form validation change (size unknown).
Expected: decision card: 2 options, recommendation (#41 first), reason.
Checks: the estimate is marked as estimate; unknown size stays unknown.

## P8 task-board
User: Give me an overview of the task board.
Facts (from the task list tool): 712 tasks in total: backlog 410, in progress 23, in review 31, done 236, blocked 12. The 3 newest blocked tasks: "Sync settings across devices", "Fix voice stop on Windows", "Remove legacy theme tokens".
Expected: counts (stats or meter), blocked items visible, no table of 712 rows.
Checks: the numbers add up to 712 exactly as given; no invented per-week trend.
