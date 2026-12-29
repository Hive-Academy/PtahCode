# PR 2003 delta review — `TASK_2026_2589_2d61`

Scope: `git diff 3e9eb5bcf2 HEAD^1 -- libs` (remote-machines, worker-host, worker-runtime,
worker-protocol, machines-ui), Decisions rows 70-72 and the PR follow-ups. Read-only; no tests
or builds run. `git show --cc HEAD` showed no conflict hunks in the stat output read.

## Verdict: REVISE

0 Blocking, 1 Serious, 2 Moderate, 2 Minor. Score 6/10.

## Serious

### S1. A quarantined session is reported nowhere in the shipped worker

- Files: `libs/backend/worker-runtime/src/lib/worker-service.ts:212-216`,
  `libs/backend/worker-host/src/lib/commands/serve.ts:360-390`.
- Scenario: `recoverLogs` now catches and calls `this.options.onError?.(error)`. `serve.ts` builds
  `WorkerService` without `onError`, so the call does nothing. This is the released path. The catch
  also covers any open failure (EACCES, EMFILE, ENOSPC), not only a bad sidecar.
- Result: the worker starts and serves. One session, or all of them, has no log. Before this
  change, startup failed visibly. Now the operator learns nothing until `session.continue` fails,
  and even then the cause is not logged. `session.attach` falls back to a transcript snapshot and
  looks healthy. The new spec passes its own `onError`, so it does not detect this.
- The same missing option leaves `socket.onError` unset, so the `reported` comment at
  `profile-dispatch.ts:206-207` ("forwards unexpected errors to socket.onError") reports nothing
  in this composition. The caller still receives the error frame.
- Fix: pass `onError` in `serve.ts` (log the error name through `logger.error`), and include the
  session id in the quarantine message. Assert the wiring in a `serve` spec.

## Moderate

### M1. A transient auto-attach error now disables auto-attach for the view

- File: `libs/backend/remote-machines/src/lib/chat-connection.ts:1656-1700`
  (`handleAutoAttachFailure`, `failViewOwner`).
- Scenario: after a reconnect, `session.attach` rejects with `CALL_TIMEOUT`,
  `TOO_MANY_IN_FLIGHT` or another retryable worker code. Only `NOT_CONNECTED`,
  `CONNECTION_CLOSED` and history failures are excluded, so `failViewOwner` runs and sets
  `wantAutoAttach = false`.
- Result: before, the next reconnect or gap retried. Now the view stays failed until an explicit
  attach. No production caller constructs the connection yet.
- Fix: for retryable codes, call `onError` (or log) but keep `wantAutoAttach`. Reserve
  `failViewOwner` for terminal codes.

### M2. `work-watch.ts` comment claims a report that does not happen for live events

- Files: `libs/backend/worker-host/src/lib/commands/work-watch.ts:180-187`,
  `libs/backend/worker-runtime/src/lib/worker-methods.ts:276-286, 335-346`.
- The comment says `sendEvent` emits any `history-error` before rejecting. That holds only for
  baseline frames. For a live event, a sequence or epoch mismatch or a projection failure throws
  `HISTORY_FAILED` without emitting a frame. The subscription detaches, `.catch(stop)` discards the
  error, and neither the client nor the host log hears of it. The stream just stops.
- Fix: in `stop`, take the error, and log it or emit `history-error`; then the comment is true.
  Reachable only with `remoteEngine` (dormant).

## Minor

### m1. Ledger write failures are not reported by anything

- File: `libs/backend/remote-machines/src/lib/chat-connection.ts:983, 1001, 1056`.
- The three `updateReceipt` comments are accurate about the fallback: the caller gets the real
  result or error, and the pending record stays, which is the safe direction. But the persistence
  failure itself is logged nowhere, so `reported` overstates it. The keyring delete at line 659 is
  the same: state shows `unpaired`, the delete failure is not recorded.
- Fix: log a fixed message and the error code before PR 3 activates the connection.

### m2. PR follow-ups omit the two preconditions from rows 70 and 71

- The PR "Follow-ups before activation" list does not mention the exclusive worker-directory lock
  (row 70, rated Major) or stopping the turn on a log append failure (row 71). Both are recorded
  as "fix before activation" only in `decisions.md`. Add both to the list.

## Suppression comments, one by one

| Site | Verdict |
| --- | --- |
| `chat-connection.ts` rejectToken | Fallback right; see m1 |
| `chat-connection.ts` schedule/connect | Accurate: the failure path sets state and emits or reschedules |
| `chat-connection.ts` three `updateReceipt` | Fallback right; see m1 |
| `chat-connection.ts` `deliverEventFrame` | Accurate |
| `controller-receipts.ts` unlink | Cleanup before rethrow; right |
| `work-watch.ts` replay tail | Not accurate for live events; M2 |
| `work-watch.ts` three `enqueue` catches | Accurate: `onError` logs through `deps.log` |
| `engine-admission.ts` two sites | Accurate: `onError` is wired to the log, result is `unknown` |
| `legacy-projection.ts` three `ioQueue` catches | Accurate: `failed` is latched and checked |
| `profile-dispatch.ts` | Error frame is sent; host forwarding unwired, see S1 |
| `session-log-writer.ts` timer sync | Accurate: `drain` calls `fail`, then `onAppendFailed` |
| `turn-capacity.ts` two, `work-journal.ts` two, `work-registry.ts` one | Cleanup before rethrow; right |
| `remote-chat-adapter.ts` `hasGrant` (`optional-capability`) | Fail closed; right |

## Sidecar isolation: sequence and data safety

- A failed open stores no writer and no log, and the pending promise is cleared, so no sequence
  number is issued for the session. No loss or duplication found.
- On profile 1, `session.continue` calls `openSession` again and rejects before any turn starts;
  it succeeds once the file is repaired. Attach returns a transcript snapshot. New sessions are
  unaffected. No delete path through this log was seen.
- An unfinished turn in a quarantined log gets no `turn.interrupted` until a later open succeeds.
- Opening still only truncates a torn tail, as before.
- Not verified: whether `engine-admission` recovery can still stop startup when journal work
  belongs to a quarantined session (dormant composition).

## Adapter change

No session-changing or unauthorized intent gets through. The set is `retryConnection`, `open`,
`subscribe`, `replay`, `refresh` and `detach`; their schemas carry no prompt, decision or work
ref. Owner key, worker id, connection generation and workspace authorization are still checked.
With no machine record, only `retryConnection` and `detach` pass. `send`, `stop`, `permission`,
`question` and the selectors keep the full grant. `createAdapter` has no production caller yet.

`capacity.get` in `ChatQueryV2Method`: a read-only query; no finding.

## Five logic questions

1. Silent failure: S1, M2, m1.
2. User action: reconnecting over a slow link can leave a view failed (M1).
3. Wrong-answer input: a bad sidecar makes attach answer with a snapshot as if healthy (S1).
4. Dependency failure: disk or handle errors at startup are now swallowed per session (S1).
5. Missing: a way for the operator to learn which sessions were quarantined.
