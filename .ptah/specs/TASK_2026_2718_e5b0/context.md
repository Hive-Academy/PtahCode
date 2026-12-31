# Context

Prompt rules made the written reply repeat the spoken blocks and the read-back, so each
reply showed the same text twice.

Changes on this branch:

- The spoken instruction says the written reply answers on its own, once, and does not
  copy a block word for word.
- The Command Center spoken format and orchestrator rules ask for spoken blocks only when
  a live voice reminder for the turn asks for them.
- The delegate-first persona and the Command Center orchestrator rules give the read-back
  once, just before the first delegation.
- A Command Center tab gets the voice instruction, including its first turn before the
  tab has a session.
- Specs cover the first-turn format and the voice turn loop.
