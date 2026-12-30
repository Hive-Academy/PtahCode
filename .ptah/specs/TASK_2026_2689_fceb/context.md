# Settle each bot run once, even after an interrupt

Part of the bots program (`TASK_2026_2261_63e3`). Follow-up of `TASK_2026_2684_73a0` (send
admission), which binds a bot run to its session when the run's turn is dispatched and settles it
on the next real turn end of that turn.

## Problem

Two narrow paths remain after an interrupted turn (for example a steer):

1. **Settled twice.** A late result of the interrupted turn that carries no message id ends the
   turn again. When the next run is already bound, that end settles the next run early, with the
   outcome of the old turn.
2. **Never settled.** When the cleanup of an interrupted turn is abandoned (the interrupt timed
   out or failed and the query was replaced), the next run still skips one turn end. If the next
   run's only end comes without a generating phase, it is skipped and the run waits for its
   session end or a reconcile.

A user of the bot chat would see a run that ends too early or never ends.

## Rules

- **S1** A result without a message id that reports an aborted turn, and that arrives before the
  bound run's own user message is echoed, does not settle the bound run: it can still belong to
  the interrupted turn. The binding stays until the run's own end or the session end. Any other
  result settles the bound run.
- **S2** The dispatch names the prompt whose cleanup is still due. Only the turn end that retires
  that prompt is skipped, so an abandoned, timed-out or replaced cleanup skips nothing else.
- The bot host requires the turn state registry. Without it, nothing settles from a turn state.
- **S3** No path leaves a bot run running after its turn ended, and no turn end settles another
  run.

## Tests

Tests come first and fail on the code before the fix:

- S1: interrupted turn, next run dispatched, late result of the old turn without a message id:
  the next run is not settled; its own end settles it once.
- S2: abandoned or timed-out cleanup, next run's only end has no generating phase: the run
  settles.
- S3: a joined test of an acknowledged interrupt, the pump dispatch and the transformer drain.

## Status

| Step | State |
|---|---|
| Plan | done |
| Implementation | done |
| Review | done (two rounds; blocking findings fixed) |
| Pull request | not opened |

## Remaining cases

- The interrupted turn sends no result, and the bound run's own result has no message id,
  reports an aborted turn and comes before its echo (for example a delivery failure). The run
  stays bound until the session ends or the conversation is read with no turn active; that read
  records it as interrupted. A later fix can settle a kept binding when the session goes idle
  with nothing queued.
- A success result without a message id from the interrupted turn that is handled after the next
  run was sent settles the next run early. This was already possible before this change.
- No test covers an interrupt with user message echoes turned off.
