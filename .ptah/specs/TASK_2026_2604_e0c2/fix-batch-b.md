# Batch B: rpc-handlers and vscode-lm-tools (findings 1, 2)

Read first: fix-common.md, code-review-pr1.md (same folder).

Write set
- libs/backend/vscode-lm-tools/src/lib/code-execution/lane-availability-snapshot.ts and its spec
- libs/backend/rpc-handlers/src/lib/chat/session/user-lane-submission-recorder.ts and its spec
- libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts and the chat-session.*.spec.ts files that cover the send and the follow-up queue
- libs/backend/rpc-handlers/src/lib/chat/follow-up/chat-follow-up-queue.service.ts and its spec
- libs/backend/rpc-handlers/src/lib/chat/ptah-cli/chat-ptah-cli.service.ts only if the changed recorder contract needs it

Another writer edits `agent-sdk/src/lib/delegate-first/**` at the same time. Use only `DelegateFirstService.noteUserMessage({ tabId, sessionId })`, which does not change.

## Finding 1
`LaneAvailabilitySnapshotStore.load`: when `limitsOf` returns undefined, store `{ status: 'unknown', checkedAt: now }` instead of an early return that keeps the old value. Do not store null: a null value has an infinite age, and then each edit would start a new provider read and wait for it. Keep the debug log. A refresh that throws or passes the time limit still keeps the last value.
Tests: available, then missing limits, gives unknown at once; a second read inside 60 s starts no new refresh; the next good refresh gives available again.

## Finding 2: the small-edit budget resets too early
`UserLaneSubmissionRecorder.note()` resets the budget when the message is recorded. A follow-up with `queueIntent: 'next-turn'` can wait in the queue while the current turn runs, so that turn gets the allowance of the next one. A rejected send keeps the reset.
Design:
- `note()` records the lane pin as now, but does not reset the budget. The reset belongs to acceptance.
- A message that is not a held follow-up: reset once when the adapter accepted it (after `await submission` succeeds, or the resume or start delivered the prompt). A rejected send does no reset.
- A follow-up (`queueIntent: 'next-turn'`): reset when its state becomes `delivered` or `steered` in `ChatFollowUpQueueService.onStateChange`. This is the point where a turn claims it. A withdrawn or failed item does no reset. A follow-up that a resume delivered (`acceptResumed`) has no such state change from the adapter: check this and reset on acceptance there.
- Keep the present filters: `origin: 'generated'` never resets, and a duplicate `clientMessageId` never resets again. So the recorder must own the pending reset by tab and `clientMessageId`, and the queue service only tells the recorder about the state change. Pending entries must not stay after withdrawal, failure, undo or `clear`.
- `delivered` can arrive before `sendMessageToSession` resolves (idle session). The pending entry must exist before the send starts.
- Check for a DI cycle before you inject the recorder into the queue service. Use an optional dependency. The reset must not depend on whether the pin registry exists. An error in it must never stop a send or a queue event.
- Trace every caller of `noteChat` / `note` (slash command, local command, start, continue, resume, ptah-cli start and continue) and keep a reset for each accepted user message.
Tests: a queued follow-up does not reset until `delivered`; withdrawn and failed do not reset; `steered` resets; a rejected direct send does not reset; an accepted one resets once; generated does not reset; idle follow-up resets once.
