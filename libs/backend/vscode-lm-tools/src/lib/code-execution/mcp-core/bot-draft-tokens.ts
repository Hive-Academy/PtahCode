/** Host-neutral DI tokens and lookup port for agent bot draft MCP tools. */
export const BOT_DRAFT_TOOLS_TOKEN = Symbol.for('PtahBotDraftToolsPort');

export const BOT_SESSION_PROBE_TOKEN = Symbol.for('PtahBotSessionProbe');

export const BOT_DRAFT_SESSION_LOOKUP_TOKEN = Symbol.for(
  'PtahBotDraftSessionLookup',
);

export interface BotDraftSessionLookup {
  isChildCaller(sessionId: string): boolean | Promise<boolean>;
  getParentSessionId(
    sessionId: string,
  ): string | null | undefined | Promise<string | null | undefined>;
  getSessionTitle(
    sessionId: string,
  ): string | null | undefined | Promise<string | null | undefined>;
}
