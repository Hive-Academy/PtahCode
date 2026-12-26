REVISE

# Code Logic Review — `TASK_2026_2589_2d61` (PR 1, review B)

## Summary

| Metric              | Value          |
| ------------------- | -------------- |
| Overall score       | 6/10           |
| Assessment          | NEEDS_REVISION |
| Blocking issues     | 0              |
| Serious issues      | 1              |
| Moderate issues     | 3              |
| Minor issues        | 2              |
| Failure modes found | 6              |

The score is not higher because one released-path behaviour (reconnect after close 1009) regresses. It is not lower because pre-auth bounding, admin gating and dormancy held where I traced them.

## Scope and limits of this review

This is a partial read. A token budget advisory ended the review before every file in `b.diff` was read.

- Read: `machine-connection.ts` (most product ranges), `admin-client.ts`, `work.ts`, `work-watch.ts` (lines 1-712), the diffs of `serve.ts`, `grants.ts`, `dispatch.ts`, `status.ts`, `admin-handlers.ts`, `machines-store.ts`, `session-event-reducer.ts`, `remote-transcript.ts`, `transcript-events.ts`, `machines-api.ts`, `services.ts`, and most of the `remote-sessions.ts` diff (some lines were cut from the output).
- Not read in full: `chat-connection.ts`, `controller-receipts.ts`, `remote-work-store.ts`, `remote-chat-adapter.ts`, `transcript-event-validators.ts`, `libs/frontend/chat-types`, `libs/shared` `remote-chat.types.ts`, and the specs. A clean result is not claimed for them.
- Dormancy: an import search found no production consumer of `ChatConnection`, `ControllerReceiptsLedger`, `RemoteWorkStore` or `RemoteChatAdapter` (only exports and each other). No production caller supplies `ServeOptions.remoteEngine`, so `work-watch` and the admin listener are not reachable.
- No tests, typecheck or diagnostics were run.

## Serious issues

### S1. Any close 1009 leaves the machine offline, with no reconnect and no reason

- File: `libs/backend/remote-machines/src/lib/machine-connection.ts`, `closed()` (`const wasOversize = code === WS_CLOSE_MESSAGE_TOO_BIG || attempt.oversize`, and the branch after it); `recordHistoryError` at lines 525-528.
- Scenario: the released 2.1.4 worker closes with 1009 when a client request frame exceeds its 1 MiB `maxPayload` (`worker-server.ts:49`). `PromptSchema` allows 200,000 characters (`methods.ts:188`), and JSON escaping can push that past 1 MiB. The new app treats this as "the remote sent too much". The same branch handles an inbound history over 8 MiB.
- Impact: before this change the app reconnected with backoff. Now it goes `offline` with `reason` cleared and no `nextRetryAt`. `historyError` has no consumer: `machines-service.ts` passes no `onHistoryError` and never reads the field. The user sees an unexplained offline machine until a manual retry. The recorded message also blames the wrong side.
- Fix: apply loop suppression only when the local receiver detected the violation (`attempt.oversize`). A peer-sent 1009 (`code === 1009` without `attempt.oversize`) should call `this.schedule()`. For local oversize, drop the offending session track and reconnect with backoff, or surface a state reason from the closed union. Add a regression test for a peer-initiated 1009.

## Moderate and minor issues

### M1 (Moderate). History truncation can drop nearly the whole transcript (live v1 path)

- File: `libs/backend/worker-host/src/lib/commands/work-watch.ts:108-119` (`fitLegacy`), applied without an engine at `remote-sessions.ts` `session.attach` (`legacySnapshot`) and `subscribe` (`legacyFrame`, `fanOut.subscribe(..., fitLegacy)`).
- Scenario: history over 1 MiB ends with, or recently contains, a standalone event. `session-replay.service.ts` around lines 400-445 emits `agent_completed` and background terminal events with `messageId: task_<id>` and no `message_start` or `message_complete`. Walking backwards, `!pending.has(messageId)` breaks on that event.
- Impact: everything older is discarded. If the event is last, the user sees only "Older history is not shown." although most of the budget is free.
- Fix: treat a message ID that has no `message_start` or `message_complete` anywhere in `events` as a standalone event: keep it and continue, without `break`. Add a test with a trailing `agent_completed`.

### M2 (Moderate). Serialized attach can re-subscribe a session after detach

- File: `machine-connection.ts:1109-1160` (`attach` through `serializeAttach`) against `detach()`, which is not on the chain.
- Scenario: attach A is in flight, attach B (refresh or reconnect reopen) is queued, and the user closes the view. `detach` deletes the track and sends `session.detach` at once. B then runs, creates a new track and sends `session.attach`.
- Impact: the worker streams a session that no view holds, and every reconnect re-attaches it. Before this change both attaches were sent before the detach.
- Fix: capture a per-session detach generation when `attach` is called and abort the queued work if it changed, or run `detach` on the same chain.

### M3 (Moderate, dormant). The tested operator revoke handler is not the one that is installed

- File: `admin-handlers.ts` `createAdmin2RevokeHandler` against `work-watch.ts:574-581`.
- `createAdmin2RevokeHandler` has no production caller. The installed `admin.grants.revoke` is a second inline implementation with no explicit operator check; it relies on `ProfileDispatch` admin gating (`profile-dispatch.ts:152-155`), which does hold. Tests of the factory prove nothing about the installed handler.
- Fix: register the factory's handler in `createWorkWatch`, or delete the factory and test the inline one.

### m1 (Minor). Non-`work` commands now accept the new flags silently

`dispatch.ts`: `--force`, `--work` and `--generation` are global `parseArgs` options. For example, `locks release <id> --force` used to fail and is now ignored. Reject these flags outside `work`.

### m2 (Minor, dormant until an admin address is published)

`status.ts` `runningEndpoint` now runs `assertPrivateAdminSocket` for every caller. A missing or mis-permissioned admin socket would break `status`, `pair` and `grants`, which only need the TCP endpoint. Validate the socket only in `withOperator`, which already does so.

## Five logic questions

1. Silent failure: S1 (the oversize record is never read), M1 (truncation far beyond what is needed).
2. Unexpected user action: a very large prompt takes the machine offline (S1); closing a view during a refresh leaves it subscribed (M2).
3. Wrong answer from data: a history over 1 MiB with a task notification (M1).
4. Dependency failure: a peer close 1009 is misclassified (S1). The pre-auth guard fails closed and destroys both streams.
5. Missing from requirements: no rule separates a peer-sent 1009 from a local receive limit.

## Data flow (released v1 path)

1. SSH stream to `PreAuthBoundedDuplex` (1 MiB): OK.
2. `hello`, identity, `auth`, grant check: OK. `release()` and the 8 MiB opt-in happen only after them.
3. `WorkerClient` accepts over 1 MiB only for `worker:baseline` and `session.attach` snapshot results: OK.
4. Reattach and cursor tracking: no defect found beyond M2.
5. Close handling: S1.
6. Worker `session.attach` without an engine: authorization is a pass-through as before; truncation has M1.
7. Renderer store detach and reopen ordering, and the reducer target change: no defect found.

## Focus areas with no finding (within the read scope)

- Force release: `engine-admission.ts:505-509` refuses `force` unless the caller is the operator with no grant, token or actor key.
- Admin methods: restricted to admin sockets by `profile-dispatch.ts:152-155`.
- Per-grant authorization on the legacy engine path: `legacyContext.check` verifies the token, grant workspace and live `allowed` (dormant).
- Old app or CLI against the new worker, and new CLI against an old worker: `grants revoke` falls back to `adminCall` when no `endpoint.admin` exists.

## Requirements fulfilment

| Requirement                          | Status   | Gap                                   |
| ------------------------------------ | -------- | ------------------------------------- |
| 8 MiB ceiling and pre-auth guard     | COMPLETE | none found                            |
| v1 behaviour unchanged               | PARTIAL  | S1, M2                                |
| Offline cursor fix (machine path)    | COMPLETE | none found; chat path not read        |
| Operator-only force release          | COMPLETE | none found                            |
| Nothing activated, profile stays 1   | COMPLETE | legacy truncation (M1) is live        |

## Verdict

- Recommendation: REVISE
- Confidence: MEDIUM for the files read, none for the files listed as not read.
- Top risk: a peer-sent 1009 leaves a paired machine offline with no explanation.
- Still needed: a second pass over the unread files.
