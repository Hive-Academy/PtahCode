# Context — TASK_2026_2468_1807

GitHub issue #1807, deferred from the review of PR #1803. Upstream repo
Hive-Academy/PtahCode; branch `fix/plan-limits-mixed-lane-groups`.

## Problem

`buildStatsLimitViewModel` (stats-limit-view-model.ts) marks every run's
`quotaOwner` as represented while it groups runs, before it knows whether the
lane group can display an account. A group with runs against more than one
account produces a "Multiple accounts" card with no windows
(`ownerState: 'multiple'`), and the represented check then skips the
individual configured account cards. The Inspector therefore loses the
configured Ollama Cloud quota windows and its request meter.

## Fix

Mark an owner as represented only when a card actually shows that owner,
i.e. in the single-owner provider-row branch. A "Multiple accounts" group
shows none, so its owners stay available for the configured-owner pass.
The session owner stays represented from the start (the plan tiles show it).

## Regression spec

In stats-limit-view-model.spec.ts (inspector owner supplement): two lanes of
one provider on two different accounts, plus a configured Ollama Cloud owner
with quota windows and a `provider-api` request meter. The mixed card keeps
its "Multiple accounts" notice and no windows, and the configured account
card keeps its quota windows and the `128 requests` meter.

## Verification

- Regression spec first: it failed before the fix (`configured` was
  `undefined`) and passes after it.
- Focused plan-limits suites: `npx jest --config libs/frontend/chat-ui/jest.config.ts
  --runInBand --coverage=false --testPathPatterns="session/plan-limits"` →
  12 suites, 225 tests passed.
- Scoped gate: `npm run verify -- -t lint,typecheck -p @ptah-extension/chat-ui`
  → exit 0 (2 tasks succeeded).
- Related tests: `npm run verify -- --related -p @ptah-extension/chat-ui`
  → exit 0 (1 task succeeded).
