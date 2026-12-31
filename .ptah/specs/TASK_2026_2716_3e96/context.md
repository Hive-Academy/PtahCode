# Context

## Cause
- The bot list store only changes on local writes. No push tells the renderer that a bot record changed.
- The conversation snapshot (`bots:status`, `bots:conversation-changed`) carries no enabled or archived state.
- The renderer never consumes `bots:conversation-changed`. The conversation store polls `bots:status` (5 s idle, 2 s active).
- So a disable from another window or a paired device reaches neither the panel input nor the poll result.
- A deleted bot is already handled by the poll (`BOT_NOT_FOUND` clears the store), but shows no notice.

## Plan
1. Shared: optional `botState` ('enabled' | 'disabled' | 'archived') on `BotConversation`; new push `bots:bot-changed` with `{ botId, state }` where state also allows 'deleted'.
2. Backend: `toBotConversation` sets `botState` (repair path through `bots:status`). `BotsRpcHandlers` reports each successful update, set-enabled, archive, restore and delete through an optional callback. The Electron composition sends it through the webview manager, like the conversation push.
3. Renderer: `BotConversationStore` keeps the bot state (from status reads and from the push). The panel shows the existing disabled notice from it, keeps the draft, history and Stop. Enabling restores the controls. A deleted bot shows a notice and no active controls.
