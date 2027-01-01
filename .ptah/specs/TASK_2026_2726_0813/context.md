# Context

Goal G22, front desk mode for voice. Main already has the Delegate first switch in chat,
the Command Center orchestrator rules and the own preferences text for the voice agent.
Three gaps were left.

- A. Chat and Command Center each held their own copy of the spoken-format text. They now
  share one text, `SPOKEN_BLOCK_FORMAT` in libs/shared. The earlier chat text stays in the
  list of legacy lines, so a stored prompt that ends with it is still cleaned.
- C. A spec that a reply without a spoken block, as a backend-started Command Center turn
  has, is read in full. The decision of the user: generated Command Center voice turns read
  plain reply text.
- B. When live voice starts in a chat where Delegate first is off, one dismissible hint
  offers the existing switch. It shows for providers that have the switch, never changes a
  setting by itself, and does not come back once turned on or dismissed (stored in the
  renderer storage). No new setting. Reversible: remove the hint component block.

Known follow-up, not part of this task: after a reload, the Command Center status block of a
queued message still shows in the queued list (queued-follow-up-event.ts, queued-message-list).
