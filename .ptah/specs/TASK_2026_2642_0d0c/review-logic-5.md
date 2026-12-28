**CHANGES REQUIRED**

| Item | Status |
| --- | --- |
| M3 | Open. A rejected steer can still execute, and priority can bypass older work indefinitely. |
| N1 residue | Fixed. Cleanup retains acknowledgement across failed releases, checks the token on retry and skips repeat retirement. |

## Findings

### Major 1 · A rejected steer can execute later

`bot-run-pump.ts:224–231,698–707` catches and logs a failed `failQueuedRun` write, then reports `BOT_ACTIVE_WORK`. If SQLite is busy for that write alone, the reservation remains queued. When the target completes, `bot-conversation.service.ts:514–524` pumps the queue and can send the prompt the caller was told had failed.

Keep the reservation ineligible for claims until its outcome commits. Retry failed cleanup by run ID and report persistence uncertainty until failure is durable. Promote unresolved reservations during dead-owner recovery in the same transaction that interrupts their target. Test a one-shot write failure followed by normal completion and a duplicate retry.

### Major 2 · Natural completion during interrupt incorrectly grants priority

`bot-conversation.service.ts:484–511` persists `steered` for every terminal event while `interruptTurn` is pending, including completion and failure. If completion wins and the interrupt then returns false, `bot-run-pump.ts:224–234` sees that the target is gone and dispatches. The incorrect state gives the reservation priority over an older follow-up at `bot-run-queries.ts:42–46`. The test at `bot-run-pump.spec.ts:1111–1121` settles directly through the repository, bypassing this event handler.

Preserve natural terminal outcomes. Correlate interruption acknowledgement with the target before recording `steered`. Exercise the service with a deferred interrupt, emit completion before resolving it false, and assert the older follow-up runs first.

### Major 3 · Successive steers can starve ordinary work

`bot-run-queries.ts:42–46` ranks every successor of a steered run ahead of every ordinary row. With ordinary Q waiting behind A, steer A to B, then B to C and repeat. Each new successor takes the next claim regardless of Q's age. Sequence only breaks ties within a priority class.

Bound consecutive priority claims per conversation while ordinary work waits. Persist the count across restarts, give the first recovered steer priority, then serve the oldest ordinary row at the bound. Apply the same ordering to the queue snapshot and claim query and test a chain longer than the bound.
