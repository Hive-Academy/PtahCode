# Batch B3 second fix report

## Changes

Paths below are relative to `libs/frontend/chat/src/lib/services/`.

| Finding | Change | Regression coverage |
| --- | --- | --- |
| Held advisory survives Stop | `beginStop` immediately settles a held automatic advisory as `stopped`. Submitted advisories retain the existing Stop tracking. `chat-store/follow-up-queue.service.ts:833`. | Stops before the first advisory timer tick, then advances the timer after the tab returns to idle and verifies zero submissions. `chat-store/follow-up-queue.service.spec.ts:325`. |
| Cancelled submit reply arrives after Stop cleanup | A submit reply with `cancelled: true` always settles as `stopped`. The pending Cancel callback runs before settlement for every outcome except delivery. `chat-store/follow-up-queue.service.ts:436`, `:563`. | Completes Stop and drains its cleanup microtask before resolving the original submit. Verifies `stopped`, a successful Cancel result, callback ordering, and no second submission. `chat-store/follow-up-queue.service.spec.ts:339`. |

Both outcomes use the existing coordinator cancellation at `session-auto-handoff-coordinator.service.ts:370`. The focused coordinator suite verifies that the cancelled session remains cancelled after returning to idle and never queues a second advisory at `session-auto-handoff-coordinator.service.spec.ts:553`.

The backend's `stopGeneration` check returns `cancelled: true` for a next-turn submission interrupted by Stop. Verified in `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:2531`. The sender forwards the reply from `chat:continue` in `libs/frontend/chat/src/lib/services/message-sender.service.ts:979`.

## Checks

- Both new tests failed against the original implementation, reproducing both defects. Log at `.ptah/tmp/b3-fix2-regressions.log`.
- Focused Jest passed 134 tests across the queue and coordinator suites. Log at `.ptah/tmp/b3-fix2-jest.log`.
- TypeScript passed with `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`. Log at `.ptah/tmp/b3-fix2-tsc.log`.
- ESLint passed on the two changed files with zero errors and 41 existing warnings. Log at `.ptah/tmp/b3-fix2-eslint.log`.
