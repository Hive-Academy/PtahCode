# Return at once when a message to a busy child is held

## Problem

`ptah_session_send` to a child that is in a turn: on Codex and provider (ACP) sessions the
peer queue resolves its promise only when the message is admitted, which is after the running
turn ends. The call blocks for a whole turn. Orders and reports can then cross. On Claude chat
sessions the call already returns at once and the message waits in the child's FIFO.

## Change (pull request 1 of 2)

- `AIMessageOptions.onQueued`: called once when a peer message is held for a later turn.
- Codex peer queue and provider-session follow-up queue call it; the spawner returns
  `held-until-turn-end` as soon as it fires (`sendUntilHeld`).
- A held message that is lost later (session ended) gives the parent a notice through the
  existing `sendParentNotice`. No new store or registry.
- Handoff: messages held by a Claude chat child are claimed when the handoff starts and replayed in
  order to the successor, or back to the child when the start fails.
- Messages of the parent that are lost with a session or a failed handoff give it one notice.
- Tool text and `agent-sessions.md` say what happens, and that held messages live in memory and
  are lost at an app restart.
- Unchanged and covered by specs: idle child starts a turn, `if-idle` refuses a busy child,
  FIFO order, `steer` is held like `queue` and never interrupts a turn.

## Not in this pull request

Steer into the running turn (Codex and provider sessions). It needs the peer label of a steered
message in the chat (`handleConsumedPrompt`, `session-history-replayer`) and an Electron check in
both themes. It is left to a follow-up task.

## Input for a separate goal that tracks work without an owner

Held messages are in memory only: a restart loses them without a notice.

## Not tested

No end-to-end run with a real Codex or provider session; specs use adapter test doubles.
