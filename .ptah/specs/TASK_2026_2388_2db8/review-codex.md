# Issue #1577 review

## Critical

None.

## Serious

- **Scope broadcaster cleanup to both IDs.** In `chat-session.service.ts:2907`, a late close for session A in tab T calls `noteUserStop(T)` even if T has already been rebound to session B. The queue compare-and-delete correctly preserves B's binding, but `chat-stream-broadcaster.service.ts:144–150` still marks B's active run or stream-end record as stopped. If B is running, the eventual end is recorded as unclean (line 562). If B already has a clean end, offline parent delivery returns `stopped` (`chat-session.service.ts:3095–3106`). The helper also accepts session IDs, so an ID equal to another session's ID can mark that session's state. Add a broadcaster operation for this RPC that checks both tab and session on the active run and the end record. Keep the existing stop helper for explicit aborts. With pair matching, it is safe to call cleanup when there is no end record or when the queue binding is absent.

## Moderate

- **Cover the observable host regression.** The new session tests at `chat-session.follow-up-queue.spec.ts:613` check the binding, success result and absence of an interrupt, but would pass if the broadcaster cleanup were removed. Extend the existing parent-delivery tests to call `noteTabClosed` and verify that the matching clean end is marked stopped and that no resume starts for the closed tab. Also verify that a delayed close leaves the new session's active run and clean end eligible for recovery, and that closing a duplicate preserves an end owned by the other tab.

## Minor

None.

## Other review checks

- `clearTabBinding` uses a synchronous Map comparison and deletion. A missing entry is harmless and a binding to a different session survives. The queue tests cover both cases.
- Skipping the notification on `streamAbortDispatched: true` is appropriate for this fix. The abort listener already dispatches `chat:abort`, and the host records a stop before attempting the interrupt. A second RPC adds no recovery protection for that stream.
- The pop-out `forceClose` path is a transfer, so applying close semantics indiscriminately could disrupt it. `reset` retains the tab and aborts if it has an active controller. An idle reset with a clean end still has a pre-existing stale-binding risk until rebind. That path is outside the duplicate-tab close in #1577.
- The handler validates before delegation. Both IDs use the existing UUID validator, and strictness is appropriate for the new two-field contract. `chat:abort` intentionally uses passthrough for its existing contract. UUID validation checks shape, while pair matching is needed to limit which host state the RPC can mutate.

## Verification

Ran `git diff origin/main` and reviewed all 12 changed files. Five targeted backend Jest suites passed (292 tests), including parent-delivery activation. Two targeted renderer Jest suites passed (31 tests), including tab-close integration.

VERDICT: CHANGES_REQUESTED
