/** Host-neutral DI tokens for the bot drafts domain and ports. */
export const BOT_DRAFT_TOKENS = {
  SERVICE: Symbol.for('PtahBotDraftService'),
  REPOSITORY: Symbol.for('PtahBotDraftRepository'),
  DESKTOP_CONTROL: Symbol.for('PtahBotDraftDesktopControl'),
  CHANGE_NOTIFIER: Symbol.for('PtahBotDraftChangeNotifier'),
  BOTS_PORT: Symbol.for('PtahBotDraftBotsPort'),
} as const;
