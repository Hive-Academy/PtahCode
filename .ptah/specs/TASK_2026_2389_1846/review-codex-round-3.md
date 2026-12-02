# Codex round 3 review of #1580

Reviewed PR #1633 at `e6ee0abd4fe6e06dc5ea640e2324d85ed29fe6c2`, including the incremental diff from `6ff823e4b1` and the cumulative diff from the `origin/main` merge base.

## Round 2 disposition

- **Serious — resolved.** `hasOtherSessionIntent` requires an open intent with a different `ownerSessionId` in the tab's map entry (`chat-session.service.ts:3353–3362`). The post-resume check uses that predicate (`chat-session.service.ts:3138–3143`). Both production callers pass `[params.sessionId, params.tabId]` synchronously and close the intent in `finally` (`chat-session.service.ts:1936–1946`, `chat-session.service.ts:2476–2484`). This gives the same-session history load the same owner as the parent and preserves its newly resumed stream.
- **Minor — resolved.** The durable rebound or binding-loss check returns `not-owned` at `chat-session.service.ts:3124–3127`, ahead of the pending-intent check at `chat-session.service.ts:3138–3141`. The drainer schedules backoff for `user-active` and records `not-owned` without a retry timer (`parent-delivery-drainer.service.ts:454–461`).

## Intent bookkeeping and regression coverage

The `keys[0] ?? ''` fallback is unreachable for supported requests. Both call sites supply the required session ID and both RPC schemas require a UUID (`chat-rpc.handlers.ts:318–324`, `chat-rpc.handlers.ts:338–360`, `chat-rpc.schema.ts:118–119`, `chat-rpc.schema.ts:188–192`). The private test harnesses also supply a session ID first. The existing preflight and watchdog calls to `hasUserIntent` still check set size. Registration, removal by object identity, watch notification, and cancellation still use the same keys and fields (`chat-session.service.ts:3088`, `chat-session.service.ts:3187`, `chat-session.service.ts:3314–3345`, `chat-session.service.ts:3364–3366`).

The new regression reaches the real history-only service entry point (`chat-session-parent-delivery-activation.spec.ts:181–183`) after the parent enters the mocked SDK resume. The history promise remains unresolved while the parent settles, which keeps the synchronously registered intent open through the ownership check. The test asserts successful activation, successful history load, and no SDK interruption (`chat-session-parent-delivery-activation.spec.ts:358–385`). The neighboring foreign-session test exercises the opposite result under the same ordering (`chat-session-parent-delivery-activation.spec.ts:329–355`).

The permitted focused Jest command passed all 14 tests on the reviewed head. `context.md:132–139` records the same-session test failing against the intermediate implementation with `user-active` and passing with this fix. The intermediate diff corroborates that result because the old post-resume check consumed the watch and the unscoped intent signal. I verified the current head independently and relied on the recorded run for the intermediate failure.

## New finding

- **Minor — Session and tab UUIDs share a lookup key.** `beginUserIntent` inserts under both raw IDs, and `hasOtherSessionIntent` reads the raw tab key (`chat-session.service.ts:3314–3335`, `chat-session.service.ts:3353–3360`). If the recovering tab's ID equals another session's ID, an open request for that session in a different tab can appear to contend for the recovering tab and interrupt its stream (`chat-session.service.ts:3138–3140`). This requires an unusual cross-namespace UUID match. Track the intent's tab as well as its owner, or namespace the keys, in a follow-up issue.

Minor findings do not block approval and should go to a follow-up issue. No new blocking findings in the cumulative diff.

VERDICT: APPROVED
