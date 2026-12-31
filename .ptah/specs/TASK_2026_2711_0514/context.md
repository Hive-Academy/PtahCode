# Own preferences for the voice agent (G22, last part)

The answer-first and delegate-first behaviour is on `main` (TASK_2026_2688_0938). The open part
of the goal is a text of the user: how the front desk agent should speak and work.

## Decisions

- One text, stored on the host, for all workspaces. Default empty: nothing changes for a user
  who does not write one.
- It applies where the answer-first rules apply: a Command Center tab with "Hands-on" off, and a
  chat tab with "Delegate first" on. It does not apply to other chats, child sessions, bots or
  lanes.
- The host adds the text to the instructions. The page never sends it, so a message does not wait
  for a settings read, and a paired device gets the same behaviour. A device cannot read or change
  the text.
- The text comes after the built-in rules and is marked as the user's own preferences. It adds
  style and habits; it does not replace the rules for spoken blocks, delegation or permissions.
- At most 2000 characters. The host checks the limit; the field shows the count.
- A change applies from the next message. The page says so.
