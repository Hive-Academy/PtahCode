APPROVE

# B4a logic review, round 2

New findings: 0 Blocking, 0 Serious, 0 Moderate, 2 Minor. All nine findings of round 1 are closed.

`ASR` = `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts`,
`APR` = `libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.ts`,
`PLH` = `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-live-history.ts`,
`FUQ` = `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts`,
`TS` = `libs/backend/agent-sdk/src/lib/provider-session/provider-session-turn-stream.ts`.

## Round 1 findings

"Red log" = the implementer's log of the run before the correction (`.ptah/tmp/b4afix-red-*.log`), which I read.

| Finding | State | Evidence in the code | Can the test fail without the correction? |
| --- | --- | --- | --- |
| B1 | CLOSED | `ASR:1401-1411`: an abort starts the shared cancel and always runs `stopAfterGrace` (1.5 s), which ends in `stopProcess` (`ASR:1561`). It does not depend on an earlier explicit Stop. An explicit Stop alone keeps a healthy process (`ASR:2972`) | Yes. Red log: the abort case, both "close during an explicit Stop" cases and the "legacy abort" test failed. No test ends the fake process by hand now |
| S1 | CLOSED | `PLH:301-314`: a root start goes only when no row of its root remains and a newer root exists. `PLH:232`: a late row of a removed root is not stored | Yes. Red log: 3 failures in the pool spec. The renderer test does not test the correction; it only shows why the start is necessary |
| S2 | CLOSED | `steered-turn-stats.ts:11-17` reads `messageEventIds`, which contain the root ID (`flat-stream-projector.ts:158`). Both renderers use it | Yes. The input comes from the real projector, accumulator and tree builder. Red log: 2 failures |
| M1 | CLOSED | `ASR:2929-2932` and `2951-2953`: after the active reply settled, Stop does not set the cancel flag, does not abort approvals and sends no cancel | Yes. Red log: failure |
| M2 | CLOSED | `ASR:2516-2530`: bounded wait (1 s) for the end of stdout. `ASR:2535` gives `auth-required`. `ASR:2538` lets `reportFailure` name the exit | Yes. Red log: 5 failures (reply in the pipe, exit code, key, and two exit/close cases) |
| M3 | CLOSED | `FUQ:1009-1048`: active tabs, background tabs of the session and the owner, unique by tab ID, with the exclusion and duplicate rules. `setMessages` goes through `updateTabInternal`, which also writes background workspaces | Yes. Red log: failure |
| M4 | CLOSED | Tests for B1, S1, S2 and M1 exist, and a test for a steer with a pending approval | Yes for B1, S1, S2, M1. The approval test passed at once, but it fails if the guard `pendingApprovals.size` (`ASR:2569`) is removed: the steer would then resolve |
| N1 | CLOSED | `ASR:2573`, `2585` and `APR:504`: only a guard refusal, a throw of `conn.prompt`, or a check before the dispatch gets `preSend` | Yes. Red log: failure |
| N2 | CLOSED | `flat-stream-projector.ts:270-272`: `toolStarts` has the old condition again. `toolOwners` holds the owner message | Yes. Red log: failure |

## New findings

### Blocking, Serious, Moderate

None.

### Minor

**R1. Stop during the wait for stdout after an exit marks a completed reply as interrupted.**

- Where: `ASR:2929-2932`, with the new wait at `ASR:2516-2530`.
- Scenario: agy writes its last reply and exits. The exit is reported first. The user clicks Stop in the wait
  (normally much less than 1 s) before the reply is read. The active call is not settled, so
  `turnCancelledByPtah` becomes true. The reply then arrives, but the turn is `interrupted` and sends no `usage`
  event. If no reply comes, the real cause (process exit) also has the status `interrupted`, not `failed`.
- The terminal still arrives once, and the usage is on the terminal. No message is lost.
- Correction: in `interruptAntigravity`, set `turnCancelledByPtah` and abort the approvals only if the active call
  is not settled **and** `!state.target.closed`. A closed process cannot take a cancel; join `promptSettled`.

**R2. If the user closes a chat and agy does not answer the cancel, the turn is recorded as `failed`.** Not a
regression.

- Where: `TS:652-669` (`endedWithoutTerminal`), used at `TS` in the `while (!terminal)` loop.
- Scenario: close during a turn, no answer in 1.5 s, kill. The exit ends the event hub (`APR:421-454`) before the
  runtime sends its `interrupted` terminal. The adapter then makes its own terminal with status `failed`.
  A chat that the user closed can thus have the phase `failed`. The usage of settled calls is not recorded.
- The code before B4a had the same order (kill, exit, hub end, then the rejection of the prompt).
- Correction (can be a follow-up): give `endedWithoutTerminal` the status `interrupted` if `session.closing` is set.

## The open point: a missing terminal event at close

It cannot leave a chat busy for ever.

1. `close()` calls `hub.end()` in a `finally` (`APR:450-453`): at the exit, or after at most 5 s.
2. `hub.end()` wakes each reader and `next()` returns `done` (`acp-event-hub.ts`, `finish`).
3. The adapter changes `done` into a terminal event (`TS:652-669`), settles the turn state, and its `finally` sets
   `busy = false`. If the reader already left, the `finally` calls `forceIdle`.
   `provider-session-chat-adapter.spec.ts:1115` covers a stream that ends without a terminal.
4. `waitForProcessExit` (used when a send opens the chat with `load`) has no 5 s bound in `close()`. The shared
   cancel still has its own 10 s bound (`ASR:2939-2944`). It then stops the process and wakes the waiter
   (`ASR:2973-2974`), so the runtime sends its terminal while the hub is still open. A failed kill rejects
   `stopped` and also ends the hub.
5. Open again: `closeEntry` removes the pool entry before it waits, and the session lock makes the new open wait for
   the close (at most 5 s). The new open gets a new session record and a new process. It does not read the old
   `busy` value or the old journal, which is disposed.

The only effect is the status in R2.

## Examined, no other fault found

- Abort against Stop: one `session/cancel`, one kill. The kill uses the captured generation.
- No unhandled rejection: `interruptAntigravity` and `stopAfterGrace` catch everything, `promptSettled` always ends
  through `runPromptTurn`, and both reply handlers are attached in the dispatch stack.
- No busy loop when the connection closes: the handler that sets `target.closed` (`ASR:2183`) is registered before
  the waiter in `awaitPromotedPrompt`.
- A turn that never settles: Stop (10 s), abort (1.5 s), exit (1 s) and the grace (5 s) are bounded. Without any of
  these, a silent agy keeps the turn open, as B4b intends.
- State: `steerTurn`, the cancel flag, approvals and turn ID are cleared in the `finally`. Late replies are fenced by
  `state.retired` and `steerTurn !== state`.
- Stop in the grace when the older reply never comes: the turn stays `completed`, `interrupt()` gives false, and
  `stillRunning` is false, so the adapter does not close the session a second time.
- Queue: `accepted` runs in the dispatch stack, so no Stop, refusal or close can take the item back. A `preSend`
  refusal keeps the item. Another failure after the dispatch removes it and shows `failed`: no double send.
- Trim: `count`, `turn.chars` and `chars` change together on each path (group, single row, clipped input). Each loop
  removes a row, clips the input, or stops. The start of the newest root is never removed.
- `project.json` and `testing/steered-turn.ts` follow the `machines-ui` pattern. `tsconfig.lib.json` excludes `testing/`.

## Checks and limits

- Run, exit 0: the B4a tests of the two `acp-runtime` specs (32 passed), the B4a tests of the pool spec (6 passed),
  the follow-up queue and presentation store specs (116 passed). Logs: `.ptah/tmp/b4a-review2-*.log`.
- Not run: the red state (I read the implementer's logs), type checks, lint, the other specs, a live agy, the
  rendered Electron UI. R1, R2 and the open point come from the code, not from a reproduction.
- The visual check of the split totals is still necessary before the pull request is ready.
