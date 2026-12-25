# Approve

The harness can hit EPIPE during a successful shutdown. The worker sends `closed` and schedules exit with code 0 on the next immediate, without waiting for an acknowledgement (`pi-worker.ts:673–680`). The host's `PiChannel.receive` sends an acknowledgement for every chunk, including the final chunk of `closed`, before returning the decoded message (`pi-protocol.ts:463–468`). The pipe can close before that write completes. The connection check skips known disconnects and the callback handles errors that race the check. This explains a possible CI failure, though the stack alone doesn't identify the frame.

**An exit before the ping is answered still fails the test.** The worker clears the turn before sending `settled`, ignores the stale refusal, and sends `pong` only in response to a ping (`pi-worker.ts:731–743, 777–781, 669–671`). This test uses a fresh harness and sends just one ping (`pi-worker.spec.ts:941–963`). No earlier pong can satisfy the wait.

Without a queued pong, `next('pong')` throws `Missing pong` as soon as it observes a non-null exit code or a fault, or after 15 seconds otherwise (`pi-worker.spec.ts:201–218`). A disconnect alone can take the full timeout. Even after a pong, `close()` requires both `closed` and exit code 0 (lines 280–283).

The callback discards all asynchronous send errors, so a failed request can lose its original diagnostic. That tradeoff is acceptable here because the test still requires the worker's replies and clean exit.

Reviewed the diff and traced the source. I did not rerun Jest or reproduce the CI failure.
