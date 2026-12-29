# Require an admitted run for every input into a bot session

Part of the bots program (`TASK_2026_2261_63e3`). First backend step of goal G25 ("bots in the main
chat"). No router, no new tab, no new UI and no migration. The command router of G25 comes later on
top of this change.

## Goal

Every model turn in a bot-marked session belongs to a bot run that the bot service admitted.
Without one, the input is refused at the send seam, and nothing is queued. The check fails closed.

## Rules

- **R1 Send admission.** `SessionStreamPump.sendMessage` and the slash-command path refuse an input
  into a bot-marked live session unless the caller passes the id of that session's `starting` or
  `running` bot run, checked against the bot run policy lookup at send time. A missing provider, an
  unavailable store or a different run id refuses (`SessionAdmissionRefusedError`).
- **R2 Bot marker on the live record.** A live session record knows that it is a bot session from
  the launch (resolved bot session) or from the stored `botId` marker. An ordinary session is not
  affected.
- **R3 Only the bot service sends.** The bot host passes the run id on each send. No other sender
  passes one. Automatic senders skip bot sessions explicitly:
  - idle compaction does not fire for a bot session;
  - the false-cancellation guard starts no recovery continuation in a bot session;
  - a surface submit into a bot session is refused;
  - a peer message from a bot session is refused.
- **R4 No background work in a bot run.** The bot run policy gate denies `Monitor`, and denies
  `Bash` and `PowerShell` calls with `run_in_background: true`, in `PreToolUse` and `canUseTool`.
  Plain `Bash` stays under the bot's own rules.
- **R5 Idle end.** When a bot run settles and nothing is queued for that conversation, the bot host
  ends the live query. The next run resumes the session by id, as today.
- **R6 Settle only the own run.** A `turn-settled` event settles a run only when it carries that
  run's id. An event without a run id, or with another run's id, is logged and dropped. The bot
  host binds a run to its session when the stream pump dispatches that run's turn to the SDK, and
  the next terminal state of that turn settles it. A state left over from the previous turn, or a
  background signal that commits the same terminal phase again, settles nothing.
- **R7 Required guard.** The bot session ownership guard is a required dependency of the chat and
  session handlers and of the gateway chat bridge. A host composition without it fails at
  resolution, not silently at run time.

## Out of scope

- Routing chat commands of a bot tab to the bot service (G25 router).
- Prompts in attended bot runs, attachments, the bot tab and the panel removal.
- The permission level of a live bot session.

## Coordination

Open pull requests touch nearby files. This change avoids them unless needed:

- the remote capability policy table (`libs/backend/remote-access/src/lib/policy/`);
- the remote client;
- the notice path of chat events.

## Tests

One test per sender and per rule:

- R1: a send into a bot session without a run id, with an unknown run id, with the run id of a
  settled run, and with an unavailable store is refused; with the active run id it is admitted;
  an ordinary session is unchanged. Same for the slash-command path.
- R3: idle compaction skips a bot record above the threshold; the guard returns no continuation
  for a bot session; `surface:action` submit into a bot session is rejected; `peerSession:send`
  from a bot session is rejected.
- R4: `Monitor` and background `Bash`/`PowerShell` are denied at both seams; plain `Bash` is
  unchanged.
- R5: settle with an empty queue ends the live query; settle with a queued run does not.
- R6: an event without a run id and an event with another run id settle nothing; a turn that
  ends idle without generating settles its own run; a late state of the previous turn and a
  repeated terminal phase do not settle the next run.
- R7: a missing guard fails the composition or refuses the call.

## Status

| Step | State |
|---|---|
| Plan | done |
| Implementation | done |
| Review | done (five rounds; blocking findings fixed) |
| Pull request | not opened |

## Follow-ups

- A stream error that forces the turn idle without a terminal reason is recorded as a completed
  run. This predates this change.
- The kickoff settle of a rollover should require a run id.
- A late result of an interrupted turn without a message id settles the turn again. Carry the
  result identity through the stream transformer, mark such an end as unattributed, and keep the
  bot run binding until an attributed end or the session end.
- The first message of an interrupted turn that had not generated yet can drop the skip of the
  previous turn end. Drain pending retirements again after the monitor wait.
- An abandoned interrupt retirement can skip the only end of the next run; that run then waits
  for its session end or a reconcile.
- Add one test that joins an acknowledged interrupt, the pump dispatch and the transformer drain.
