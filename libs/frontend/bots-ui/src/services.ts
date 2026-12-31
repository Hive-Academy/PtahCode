/**
 * Bots UI Library - Services-only entry point
 *
 * Lightweight barrel for EAGER code (the webview's `app.config.ts`, which
 * registers push handlers in `MESSAGE_HANDLERS`). It exports no component and
 * not `BotConversationStore`: the store lives in the lazily loaded Bots page
 * and hears `bots:bot-changed` through this feed.
 *
 *   import { BotChangesFeed } from '@ptah-extension/bots-ui/services';
 */
export { BotChangesFeed, type BotChangeListener } from './lib/bot-changes-feed';
