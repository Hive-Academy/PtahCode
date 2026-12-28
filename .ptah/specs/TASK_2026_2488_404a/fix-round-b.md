# Batch B review fixes

Paths below are relative to `libs/frontend/chat/src/lib/services/`. Only the four listed source and test files and this report changed. M1 and M2 remain deferred.

## M3

- `chat-store/follow-up-queue.service.ts:155` maps the shared folder error code to a reason naming the unavailable session folder.
- `chat-store/follow-up-queue.service.ts:1679,1706–1708` retains the send outcome and routes that refusal through the existing queue failure handler. It settles the entry once, restores the full command to its tab and displays the reason. Other command failures retain their existing handling.

Tests in `chat-store/follow-up-queue.service.spec.ts`

- Line 882 — `names the unavailable session folder when returning a queued message`
- Line 1323 — `restores a held command when the session folder becomes unavailable`

## m1

Tests only. The sender tests use two tabs sharing a session, invoke the close callback with both keys still live, verify advisory deferral without RPC and replace the session before a refused continue returns to verify `errorAlreadyShown: false`.

- `message-sender.service.spec.ts:2262` — `isolates folder blocks by tab and clears only the closed tab`
- `message-sender.service.spec.ts:2282` — `defers a budget advisory before validation while the folder is unavailable`
- `message-sender.service.spec.ts:2293` — `reports a late folder failure for an obsolete session as unseen`
- `vitals/usage-vitals.cache.spec.ts:266` — `preserves the doubled retry floor across ledger invalidation` sends the ledger change halfway through the second delay and checks the millisecond before retry, the deadline and the single warning.

## Decisions

Reused the queue's failure handler instead of retaining a blocked command for automatic retry. The sender withdraws the prompt and the existing handler already restores text only for unsettled entries. This choice is local to the folder refusal branch.

## Verification

```sh
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.spec.ts libs/frontend/chat/src/lib/services/message-sender.service.spec.ts libs/frontend/chat/src/lib/services/vitals/usage-vitals.cache.spec.ts
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
npx eslint libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.spec.ts libs/frontend/chat/src/lib/services/message-sender.service.spec.ts libs/frontend/chat/src/lib/services/vitals/usage-vitals.cache.spec.ts
```

- Jest passed 234 tests in three suites after correcting the new test to expect null for a settled entry.
- Library TypeScript passed. ESLint exited 0 with 42 warnings from existing non-null assertions and the queue service file length.
- Ptah diagnostics found no errors in the four changed files and reported 382 sibling errors outside scope, matching the prior lane count. The dependency graph was incomplete.
- Read the repository angular-frontend-patterns skill directly because the host exposed no skill loader. No UI design or template changes.
