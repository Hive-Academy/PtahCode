# Context — one grace window before a provider-no-response stop

## Symptom

A chat session ended twice in one hour with:

> Ptah watchdog ended the turn because the provider sent no response for 180 seconds
> while no work was accounted for.

The person who saw it believed a workspace switch caused it.

## Finding: the workspace switch is not the cause

Evidence from the host log and the CLI session record of the day:

- The first stop had no workspace switch inside its 180 s window. The last switch was 16 s before
  the prompt, and it switched to the session's own workspace.
- The second stop had a switch 28 s before the silence began, and the session produced six more
  assistant and tool frames after that switch.
- A second chat session completed turns inside both windows while the active workspace was another
  one. That session ran a smaller model; the stalled session ran the largest one.
- An earlier switch during a running turn did no harm at all.
- `workspace:switch` (`libs/backend/rpc-handlers/src/lib/handlers/workspace-rpc.handlers.ts:372`)
  only sets the workspace context and the active folder, records the recent list, and defers a
  session import and a file re-index. It never touches the session registry, the SDK query, the
  input stream, MCP servers, permission or hook callbacks, the provider proxy or the renderer
  stream.

## Finding: the provider was silent and its retry was never announced

Both stops share one shape:

1. The CLI issues a request.
2. Nothing comes back.
3. About 135 s later the CLI reissues the identical request. The two request records carry the same
   request digest and the same previous-message id, so it is a retry of the same call.
4. The retry also answers nothing inside the remaining time.
5. The guard ends the turn at exactly 180.000 s after the last frame the host saw.

The guard already accounts for a retry the CLI announces: `build-safe-env.ts:83` sets the SDK
first-byte wait below the guard window so that an `api_retry` frame arrives first, and
`no-activity-watchdog.ts` raises `retryUntil` on that frame. No such frame reached the guard in
either stop. The proof is the stop time: an accounted retry would have moved the deadline out by at
least one window, and both stops landed on the plain window to the millisecond.

So a live retry looked exactly like a dead provider.

## A third stop, same shape

A child session died the same way later the same day, in its first turn, after several tool results:

- Last frame the host saw: a tool result.
- The CLI issued the next request 23 ms later.
- It reissued the identical request 136.4 s after that. Same request digest, same thread position.
- No `api_retry` frame reached the guard: the stop landed on the plain window to the millisecond,
  180.000 s after the last frame.
- Model: the largest one, both requested and resolved.

Two new facts from this stop:

1. **The stall is per request, not per model.** Another turn on the same model completed 15 s before
   this stop fired, and a second session completed a turn inside the same window. The provider was
   serving other requests while this one stayed silent.
2. **The retry interval is stable.** The three stops reissued at 133.1 s, 136.8 s and 136.4 s.

### Would one grace window have saved these turns?

Not provable, and the task does not claim it. What the data does show:

- In all three stops a retry of the same request was in flight when the guard stopped the turn. The
  stop was premature in every case.
- In none of them did the retry answer in the 43 s to 47 s that remained of the window.
- There is no data for the window after 180 s, because the host aborted the query there and tore the
  SDK down. The grace is what would produce that data.

The mechanical benefit is concrete: the retry starts about 135 s into the silence, and the CLI waits
about the same again for its own first byte. With one grace the second attempt's outcome — an
answer, an error result, or an `api_retry` frame the guard can account for — lands inside the guard
window instead of being cut off. Without the grace the host learns nothing about the retry at all.

## The fix

`NoActivityWatchdog` now grants ONE grace window before it stops a silent turn.

- At most one grace per silent period. A silent period is the time since the window last reset.
- Only real provider activity restores it: a message that `showsSdkWork` accepts, or a tool or
  compaction lifecycle hook. The grace never restores itself.
- The restore lands at the next window reset, not at the frame itself. A frame that shows work
  without resetting the window, such as the progress of another query's task, must not buy a second
  grace.
- A provider that stays silent is still stopped, after `2 x timeoutMs`.
- No grace while an `api_retry` frame accounts for the silence (`retryUntil !== 0`), and none while
  a tool, task, hook or compaction is open. Those already account for their own time. The grace
  neither adds to it nor shortens it.

### Diagnostics

A fifth constructor callback reports `grace-started` and `about-to-stop` with
`WatchdogSilenceDiagnostic`: the measured silence, the window, the open tool, task, hook, compaction
and wakeup counts, whether a retry was announced and what it still accounts for, whether outward
events occurred, and whether the grace is spent. Counts and durations only. No prompt, message or
tool content can reach it. `SessionQueryExecutor` logs the first at info level and the second at
warning level.

### The measured time in the message

`onTimeout` now passes the measured silence, and `SessionQueryExecutor` builds
`ProviderTurnEndError` from it, so a stop reports the true total (360 s with the default window)
rather than one window.

Consumers checked:

- `session-query-executor.service.ts` — the guard stop: now measured. The input-closed path never
  named a duration.
- `session-control.service.ts` — an externally caused end with the same cause. It never measured
  anything, so the constructor default changed from one window to no duration at all. That matches
  `session-child-outcome.ts:52`, which already names no number for the same reason.
- `cli-agent-runtime` and `rpc-handlers` match on the error type or on the sentence prefix, which is
  unchanged.
- `NO_ACTIVITY_TIMEOUT_MS` keeps its value. Its documentation and `noActivityWindowMs` now say that
  a window is one of two phases.

## Follow-up (not in this task)

**Why does the CLI retry without an `api_retry` frame?** The installed CLI binary contains the
`api_retry` and `retry_wait_ms` strings, so it can emit the frame, and the host observes every raw
SDK message. Still, neither stop raised the guard deadline. Two readings remain open: the CLI emits
the frame only for the first-byte class of failure and retried here for another reason, or the frame
was emitted and dropped before the host stream. Settling it needs a run that records the raw SDK
message stream. Until then the grace is the safety net, which is why it must not be removed when the
answer arrives.

Out of scope here by instruction: a tail of the CLI session file, automatic resume or replay of a
turn, and any change to the SDK first-byte wait.

## Independent review

A reviewer that did not write the change approved the core logic and raised four findings. Three are
fixed here:

1. **A stale note could renew the grace on a bare window reset.** A frame that shows work without
   resetting the window left a note behind; a later reset of any kind consumed it. The grace branch
   now clears that note when it starts, so only activity after the grace can hand it back.
2. **A stale `retryUntil` denied the grace to a later silence.** Only an assistant or stream frame
   clears `retryUntil`, so after an announced retry followed by, for example, a tool result, the
   next silent period would have stopped at one window — the incident again. The test is now
   `retryUntil >= quietUntil`, which asks whether the retry, rather than the quiet window, is what
   this deadline waited for. A leftover value is smaller than a later window's `quietUntil` and can
   no longer deny the grace.
3. **The stop log named the grace even when none ran.** A stop after an announced retry now has its
   own wording.

The fourth finding, that a hold for a person restarts the measured silence, is intended: the
existing contract says that wait is not charged to the provider. The limit is now documented beside
the measurement instead of changed.

Seven of the named test gaps are now covered: the grace never renews itself over ten windows of
silence, a bare reset after a non-resetting frame buys nothing, a stale `retryUntil` still allows a
grace, an `api_retry` inside the grace adds no window, open work is neither graced nor shortened, a
turn boundary hands the grace back, a hold inside the grace, a stop during the grace, and the
executor wiring for both log lines and the measured duration.

## Review on the pull request

An automated reviewer on the pull request raised one more finding, also fixed here:

4. **The silence logs exposed the configured provider base URL.** Both new lines attached
   `ANTHROPIC_BASE_URL` to their payload, and the grace-start line runs at `info` for turns that then
   recover, so a URL carrying a token in its path or query could reach the output channel for a turn
   that never fails. Before this change only the accepted stop logged it. Both lines now carry the
   session, the model and the counts only, and the executor spec asserts that neither payload has a
   `providerBaseUrl` field.

The lens review on the same head reported no verified findings across its three available lenses; its
fourth lens did not run, for budget.

## Verification

- `npm run verify -- --related -p @ptah-extension/agent-sdk` — passed.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk` — passed (2 tasks).
- The watchdog spec: 87 tests, all passed. The query executor spec: 91 tests, all passed.
- Without the grace branch, 7 of the first 8 grace tests fail. The eighth only checks that a
  throwing diagnostic subscriber cannot break the guard.

## Specs that changed on purpose

Every spec that asserted a stop after ONE silent window now asserts it after the window and its
grace (`STOP_AFTER`). Every `onTimeout` assertion carries the measured second argument. The spec
that reproduced the old 181 s race now shows that the grace carries the turn past that wait.
