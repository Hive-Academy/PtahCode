# Close the remaining desktop-grant gaps before enablement

Follow-up of the desktop control hardening pull request (#2252, task TASK_2026_2507_79f0).

## Blocks

This task BLOCKS every change that lets a user turn desktop control on: the
`desktopControl:getState` and `desktopControl:revoke` RPCs, the renderer consent prompt and the
stop control, and the user handoff for typed text. None of them may merge before the six items
below are done, or each item is shown to be out of reach for the paths that change adds.

## Why it is safe to merge #2252 first

No path in #2252 can create a desktop grant. Three places keep it off:

- No code outside `DesktopGrantService` calls its `requestChallenge` or `answerChallenge`.
- `FORBIDDEN_PORT_KEYS` in `DesktopControlService` refuses both methods on the tool-facing port.
- `selectDesktopBackend` in `apps/ptah-electron/src/services/electron-desktop-control.ts` returns
  the null backend on every platform, and the setting `desktopControl.enabled` defaults to `false`.

## Items

1. Named Claude lane: re-check the grant at the commit point of `enqueue()` and at the last yield
   of `admittedTurns()` in `claude-sdk-lane-runner.ts`. A grant error must reach the manager as
   `DESKTOP_GRANT_ACTIVE` so the message is held and the lane is not closed (today `enqueue()`
   disposes the lane on any error and maps an unclassified error to `identity-unproved`).
2. Codex lane: run the spawn check after the queued admission in `startTurn()` and in `compact()`
   (`codex-app-server-lane.adapter.ts`, `codex-context.ts`). The runtime already has a
   post-admission hook (`checkBeforeDispatch`) that `startTurn()` does not pass.
3. Reconciler: a late turn-start event after an explicit Stop must not write `started` for a turn
   that a grant refused (`agent-message-reconciler.ts`, `onTurnStarted`). The held identity has to
   outlive Stop, or the event has to be checked against the refused turn.
4. A refused initial turn or cold-resume message is failed (`delivery-refused`), not held
   (`cursor-cli.adapter.ts`, `provider-session-lane-handle.ts`, the manager initial-turn handler
   and the dispatcher cold path). Carry a structured refusal and return the envelope to pending.
5. Redaction: the result of an unnamed wrapper call can repeat the text that the mask hides. An
   existing spec keeps that result visible on purpose. Decide the rule for a live grant, then
   change the spec with the code.
6. A refusal that reaches the open of the Codex chat adapter is reported as `runtime-failed`, with
   the refusal only as its cause (`CodexChatAdapter.failure()`). Report the refusal itself. Only a
   grant that starts during an open can reach this.

Each item needs a spec that fails without the fix.
