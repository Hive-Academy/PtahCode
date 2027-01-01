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
- Each block starts on its own line, without indentation: the parser ignores a block that
  follows prose on its line. Both full formats and the reminder say so. A block that does
  follow prose is never read aloud (a quoted example must not be); the stage shows it as a
  caption so the result is not lost.
- A block that never closes is not read twice. The loop knows which streamed sentences of it
  really play or still wait (the facts stay on the stream block, not on the reply record, which
  drops an ended sentence), speaks the part of the block that the stream held back, and reads
  the visible text only when the block did not play (its speech failed, a cut that the
  listener did not ask for took it before it started, or its Retry failed) or when the played
  text cannot be matched with the block. Whatever the listener cuts with Stop, Skip, mute or
  barge-in stays silent from then on, heard or not (the block remembers who cut it); the caption
  still shows the text and Retry still works. Skip still only ends its own reply: later replies
  and other groups speak. A failed sentence with nothing heard, and a cut by anything other than
  the listener (a dropped queue), still read the visible text. A reply that holds only an
  unclosed block reads that block, not the fallback line.
- `withoutNarration` also removes the instruction that sits before a Command Center status
  block.
- A Command Center tab gets the voice instruction, including its first turn before the
  tab has a session.
- Specs cover the first-turn format and the voice turn loop.

Follow-up (own small PR, with an Electron check): while a reply streams, the chat shows
parts of a spoken block. A frame that ends in a partial opener (`<!-- spo`) shows as text,
and a block with a blank line inside it is split by the streaming Markdown renderer, so the
tail shows the rest of the body without its opener. Strip spoken blocks from the whole
streaming source before it is split into Markdown blocks, and hold a possible partial opener
until it is clear. Code: execution-node.component.ts (streaming source) and
streaming-markdown-renderer.ts.

Known and accepted:
- Known, accepted (repeat rather than lose): a failed sentence anywhere in an unclosed block
  makes the turn end read the visible text, so heard sentences of that block repeat; a Retry
  that fails on one sentence while another plays counts as played (the failure keeps its Retry
  action); a second Retry that fails after the first was partly heard reads the visible text.
- An unclosed one-sentence closing block after a valid opening block is not read and not
  captioned (as before this branch). When the budget monitor pauses speech inside an unclosed
  block, its cleaned text can differ from what played, and the visible text is read too. A
  quoted example after the only valid block can show as a caption.
- A second new Command Center tab that sends its first turn while the claim is still unbound
  also gets the full instruction, because the claim does not name its tab. The effect is small:
  that tab writes hidden blocks and gets a stop line on its next turn. Command Center has one
  session tab per workspace, and the claim would need the pending tab from the store of the
  Command Center to tell them apart, so it is not changed here.
- A Command Center turn that the backend starts itself carries no voice instruction and is
  read as plain reply text (decision of the user).
- The status block of a queued Command Center message still shows in the queued list after a
  reload. It did before this branch.
- Idea for a later change, not built: let the parser accept a complete block at the end of a
  line without reading quoted examples aloud.
