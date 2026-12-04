# Code Logic Review 2 - TASK_2026_2397_c4d1

Verdict: APPROVE (0 blocking, 0 moderate, 2 minor)

## Finding status
1. Cold index vs deadline: fixed. tasks-namespace.builder.ts ~1041-1054 starts the index only after the readiness timer is cleared, wait capped at 1s and reduced to keep a 1s writer reserve; rejection handled in startIndexWithin (~812). Writer notify joins the start.
2. Carrier on disk never UNKNOWN: fixed. task-writer.service.ts writeCreatedCarrier sets context.writtenResult right after the write; onTimeout (~617) prefers operation.result then writtenResult. No timeout wrapper exists around carrierWrite, so no later failure can overwrite it.
3. indexPending: fixed and documented (writer type, builder result+note ~1180, tool description).
4. Detached write: fixed. trackWrite is wrapped in .catch; logger calls are try-guarded; notify never rejects.

## Checked, no defect
- Single settlement: settle runs once from runCreate; the .catch settles only if no result.
- Replay: stored result is the pending or non-pending success for the same carrier; consistent.
- Counter: decrement in finally; notification never rejects; waiter timer cleared in finally.
- Non-create ready() path unchanged (ensureStarted still awaited when !createContext).

## Minor
- task-writer.service.ts ~615/618: a response-timer caller gets the pending result while the stored operation.result may later become non-pending; replay returns a superset, harmless.
- A hung applyFolderChange keeps hasWriteInFlight true indefinitely (pre-existing semantics).

Tests not run (per instructions); fix-1-report claims they fail on old code, not independently verified.
