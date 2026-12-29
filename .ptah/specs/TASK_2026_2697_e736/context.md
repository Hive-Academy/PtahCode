# Context: review card, tool bindings and change notifier for bot drafts

PR 2 of the bot draft work. PR 1 (TASK_2026_2695_12f6) holds the contract, the store, the
migration, the tools and the accept path, and nothing reaches it from the app. This task
switches it on for the Electron desktop app only.

## What this task adds

- The five `ptah_bot_*` tools are bound in the Electron composition. The CLI host stays unbound.
- A change notifier pushes `bots:draft-changed` to the open webviews.
- The review card in the chat. It shows tools, memory, approvals, scope, purpose and the
  instructions before any accept. Hidden characters are shown as markers. Accept sends the
  stored text, not the text on screen. Remote clients see a "review in the desktop app" notice
  and send no request.
- "Create bot" and "Create and turn on" are two separate buttons. Neither is pre-selected.
- The Bots page opens a bot in a conversation for `?botId=<id>&mode=talk`.
- Follow-ups from the PR 1 review: a timeout on catalog and desktop-control reads in accept,
  a narrower hidden-character strip in update proposals, and a refusal of unknown tool ids.

## Removed from the first card design

- "Update the existing bot instead": the card sent a create and the backend refuses the
  mismatch. The card says to rename the bot, or reject the draft and ask the agent.
- "Review in panel" and "Open in full editor": no target for them yet.

## Known limit

A saved bot whose values exceed the draft limits cannot be updated through a draft. It fails
closed.
