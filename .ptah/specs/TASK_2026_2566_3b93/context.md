# Context

Side task of TASK_2026_2563_a2c6 (adaptive background resources). This replaces the larger storage redesign that was planned there as PR 2.

## Problem

Electron's `global-state.json` reached about 56 MB. 357 output checkpoints held 53.7 MB of it (95 %). The store stringifies, parses and validates the whole file on the main thread for each write. In a 90 s sample the main process moved between 602 MB and 2,299 MB with 16 rewrites.

## Cause (confirmed on this machine, logs of 2026-12-10 to 2026-12-20)

- `persistCliSessionReference` returns early for a lane without a parent session and never calls `onPersisted`. The exit handler removes the checkpoint only in that callback.
- 352 of 357 checkpoints belong to parentless lanes. 987 cleaned-up lanes have no checkpoint, and none of them was parentless at its end.
- Parentless lanes appear in the logs from 2026-12-18. The sampled one ran in `review/attempts/...` (the automatic pull request review).

## Decisions

1. Do not write checkpoints for a parentless lane. Evidence: `restoreAgents` reads a checkpoint only through a `CliSessionReference`, which is keyed by the parent. The other reader (`agent-process-manager.service.ts:1328`) needs an in-memory record, which already holds the output.
2. Discard a leftover on exit. A lane that gets a parent while it runs is marked for a checkpoint.
3. Startup removes only expired and malformed checkpoints, with all deletes started together (sequential deletes cause one full rewrite each). A count limit of 64 was written first and then removed: the review showed that it can delete the only output of an interrupted lane. Old leftovers therefore expire within 7 days.
4. Not in this change: a separate file per checkpoint, and the main-thread parse and validate step. Measure again after this fix first.
5. A failed tick write is retried only when no later write or discard of the same lane is queued (review finding 4). A queued `remove` does not cancel the retry, because it only acknowledges an older turn (second review, finding 1).
6. Later work (review findings 2 and 3, both older than this change): a running lane whose tab id resolves while it is quiet has no reference under the new parent; a late exit persist after the parent resolves does not remove the checkpoint.
