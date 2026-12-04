# Code Logic Review — TASK_2026_2394_6a2a

Verdict: REVISE (1 blocking, 4 moderate, 3 minor). Review is static; no tests were run by the reviewer.

## Findings

### B1 (blocking) New message type breaks the shared host-source contract spec
- File: `libs/shared/src/lib/types/messages/message-constants.ts:57` (`SDK_PERMISSION_CLOSE: 'chat:permission-close'`) vs `libs/shared/src/lib/types/rpc/host-source-registry.baseline.ts:422` (has `chat:permission-response`, no `chat:permission-close`).
- `host-source-registry.contract.spec.ts:50-67` runs `expectNoAddedHostSourceNames(Object.values(MESSAGE_TYPES), BASELINE_MESSAGE_TYPES)`. Adding a MESSAGE_TYPES entry makes it fail. Batch 2 ran only 5 shared tests (the new schema spec), so this was not seen. The baseline file says a change needs a Gate 2 exception (TASK_2026_610).
- Fix: regenerate/extend the baseline per its header (`scripts/generate-host-source-registry-baseline.ts`) with the exception, or avoid a new message type (add `kind` to the existing `chat:permission-response` path). Run that spec before pushing.

### M1 (moderate) Host-attributed recovery is uncapped
- `false-cancellation-guard.ts:332` (`if (!hostCause && !reserveContinuation(...))`) skips the quota for every host-attributed case. There is no per-session total, no consecutive counter and no backstop, so a persistent cause costs one model turn per cycle without bound.
- Realistic loop: the agent retries the cancelled tool, the host cancels it again, the guard injects another continuation, and so on. Each recovery is logged (`yielded`, `Cancellation result classified`), so the loop is visible but not stopped.
- Misattribution makes this worse: `session-query-executor.service.ts` labels `options.signal.aborted` and `!decision` in the callback as `host-cancel` (`callback-signal-aborted`, `callback-no-decision`). The SDK/runtime itself aborts a per-tool signal (the very incident under investigation), so a runtime-caused cancel counts as "host" and gets unlimited recovery. The old hourly cap of 2 was the only brake.
- Fix: keep a separate, larger cap for host-attributed recovery (for example 5 per hour per session, plus a consecutive limit that resets when a tool result is not a cancellation). Do not treat `callback-signal-aborted`/`callback-no-decision` as correlated host cause. Treat them as ambiguous.

### M2 (moderate) A malformed human answer is converted to a non-interrupting host closure
- `libs/backend/vscode-core/src/services/webview-message-handler.service.ts:458-465`: if `PermissionResponseSchema.safeParse(payload)` fails, `origin = 'host-delivery-failed'`, and the agent gets "The user did not deny it. Do not stop. Continue ... ask again." A real human Deny/Deny-with-message with an unexpected shape (extra decision value, non-string reason) would thus be reported to the agent as not a denial and can be retried. The Electron bridge instead drops invalid answers (`ipc-bridge.ts` returns early), so the two hosts disagree.
- Fix: on a failed parse of a non-closure message, log and leave the request pending (or answer a plain interrupting deny). Never produce a host closure from a human-answer message.

### M3 (moderate) Today's incident (parallel read-only tools plus background notification, no prompt) is mostly only logged, not reliably recovered
- Path: no callback, no abort, so the Shape A results classify as `ambiguous` (quota 2 per hour). `finishTurn` queues a continuation, but `isCurrent()` (guard:311-317) requires `nextTurn.trigger === undefined`. The SDK then starts the notification-driven turn; `observe` sets `trigger = 'task-notification'` on `nextTurn` (guard:231, 242). When the pump drains the queue, `admit()` (stream-pump:246) fails with `stale-turn` and the continuation is dropped. The model reads "STOP... wait for the user" in the notification turn and stops. Nothing recovers it.
- If the continuation happens to be yielded before the notification message is observed, it is recovered, but only up to the 2/hour cap. Outcome depends on ordering, not on the guard.
- Fix: when the next turn is host-triggered, carry the pending recovery into it (or inject the correction text with the notification turn) rather than vetoing. Or prove with a spec the ordering that occurs. No spec covers a task-notification turn following a cancelled turn (spec has no `task-notification` case).

### M4 (moderate) Deliberate host stops are treated as recoverable
- `false-cancellation-guard.ts:146-150`: only `user-stop`, `send-now` and `human-steer` set `humanStop`. `host-stop` (parent agent hard-stop, `session-spawner.service.ts:1942`), `runtime-cap`, `tab-close`, `parent-steer` and budget-type ends set `hostAbort`, which is classified `host-attributed` and recoverable. The pump vetoes via `session.ending` / abort signal / non-empty queue, which covers most cases, but `interruptCurrentTurn(..., 'host-stop')` that does not end the record (parallel `interruptSession` race) can yield "[Ptah automatic continuation] ... Continue the task." after a deliberate stop. A Shape B ("stopped while running") result is exactly what an interrupted running tool produces.
- Fix: treat `host-stop`, `runtime-cap`, `parent-steer` and `tab-close` as non-recoverable (veto), and recover only causes that are accidental (`internal-abort`, delivery/timeout/teardown of a permission).

### m1 (minor) Stop while a permission is pending returns "Continue with other work" text
- `sdk-permission-handler.ts:1833-1835` (`onAbort` -> `cancelRequest('host-teardown')`) returns a `interrupt:false` deny saying the user did not deny and to continue. On a user Stop the SDK is interrupted too, so this should be discarded, and the guard sees `humanStop` first. Low risk, but the text can misdirect if the SDK delivers it.

### m2 (minor) Late human answer after a closure is silently ignored
- `handleResponse` (`sdk-permission-handler.ts:1652-1657`) returns false with a warn for an unknown id. Only `host-timeout` sends `PERMISSION_AUTO_RESOLVED` (`:1624`); teardown/delivery-failed closures leave a card the user can click, and the click is dropped with no feedback.

### m3 (minor) Privacy/logging
- `sdk-permission-handler.ts:1603` and `:1641` still log the user's deny reason text (batch 1 follow-up notes this); the new `cancelRequest` hands `reason` to logs at `:1620`.

## Answers to the review questions
1. Safety of human Deny. A human Deny reaches the handler through `handleResponse`, which strips any renderer-supplied `origin` (`:1757`, `origin: undefined`), and returns `interrupt:true` (plain) or the "explicitly chose to deny it" template (with message). The executor maps both to `user-deny` (`session-query-executor.service.ts permissionDenial`), which vetoes recovery for the whole turn and also at yield time (`isCurrent` checks `userDeny`). User Stop is `humanStop` (recorded before `interrupt()`, `session-control.service.ts:144`). So no path was found where a recognised human Deny is re-run. Exceptions are M2 (malformed answer) and the renderer-initiated close below.
   - Forgery: `chat:permission-close` takes only `{id, kind}` validated by `PermissionClosureRequestSchema`; the host selects the origin (`expired -> host-timeout`, `unroutable -> host-delivery-failed`). The renderer can cancel a pending request of any id without a decision, but it could already allow it, so no privilege gain. Not forgeable via `origin` in the response path.
2. Loops: see M1. Each recovery is logged; there is no backstop for host-attributed cases.
3. Matching: Shape A is a prefix match on `is_error` tool_result text; Shape B needs the prefix plus the no-prompt correction. Ordinary output and user text that merely quote the sentence do not match (only the start of an error result counts). No misfire found.
4. Incident: see M3. Mostly logged, recovery depends on ordering.
5. Handler: waiter registered synchronously in `awaitResponse` before delivery; timer and abort listener cleared in the `resolve` wrapper (`:1839-1844`); early-aborted path resolves without registering; `cancelRequest` is idempotent (`:1785`). No double settlement found.
6. Compatibility: `cancelRequest?` is optional. The bridges call `handler.cancelRequest?.()` (`ipc-bridge.ts:783`, `webview-message-handler.service.ts:491`); a handler without it silently drops a closure and the request stays pending until its own deadline. Codex, provider-session and MCP resolvers receive a plain `deny` with a host reason, so they cannot distinguish host from human. Acceptable but noted.
7. Tests: the guard spec lacks a task-notification case and a persistent-host loop case; batch 2 did not run the shared contract spec (B1).

## Checked and found correct
- Guard turn ownership: `finishTurn` retires the turn before queuing; repeated terminal results are idempotent (`:287`).
- User deny that settles while a continuation is pending still vetoes (spec line 181, `isCurrent`).
- `handleResponse` strips renderer origin; closure message schema is strict on `id` and `kind`.
- Timer/abort-listener cleanup and early-abort handling in `awaitResponse`.
- Executor wrappers re-throw callback errors and return the SDK decision unchanged.
