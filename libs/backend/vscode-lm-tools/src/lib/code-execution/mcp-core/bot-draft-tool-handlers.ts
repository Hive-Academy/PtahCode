import type {
  McpCallerBinding,
  McpCallerCapability,
} from '@ptah-extension/platform-core';
import {
  BOT_DRAFT_TOOL_ERROR_CODES,
  type BotDraftSessionKind,
  type BotDraftSurface,
  type BotDraftStatusToolResult,
  type BotDraftToolErrorCode,
  type BotGetToolResult,
  type BotListToolResult,
  type BotProposeToolResult,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import { checkAgentProposalCaller } from './agent-proposal-caller-gate';
import {
  BOT_DRAFT_STATUS_TOOL_NAME,
  BOT_GET_TOOL_NAME,
  BOT_LIST_TOOL_NAME,
  BOT_PROPOSE_TOOL_NAME,
  BOT_PROPOSE_UPDATE_TOOL_NAME,
  isBotDraftTool,
} from './bot-draft-tools';
import { BOT_PROPOSE_RESULT_BUDGET } from './tool-result-budget';

/** Caller identity passed from the host-bound MCP context to `BotDraftToolsPort`. */
export interface BotDraftCaller {
  readonly sessionId: string;
  readonly rootSessionId: string;
  readonly sessionKind: BotDraftSessionKind;
  readonly sessionTitle: string | null;
  readonly workspaceRoot: string | null;
  readonly surface: BotDraftSurface;
}

/** Optional host port serving the five `ptah_bot_*` MCP tools. */
export interface BotDraftToolsPort {
  list(raw: unknown, caller: BotDraftCaller): Promise<BotListToolResult>;
  get(raw: unknown, caller: BotDraftCaller): Promise<BotGetToolResult>;
  propose(raw: unknown, caller: BotDraftCaller): Promise<BotProposeToolResult>;
  proposeUpdate(
    raw: unknown,
    caller: BotDraftCaller,
  ): Promise<BotProposeToolResult>;
  status(
    raw: unknown,
    caller: BotDraftCaller,
  ): Promise<BotDraftStatusToolResult>;
}

/** Optional host probe that identifies bot sessions and their children. */
export interface BotSessionProbe {
  isBotOrBotChild(sessionId: string): Promise<boolean>;
}

export interface BotDraftToolCallerContext {
  readonly sessionId?: string;
  readonly agentId?: string;
  readonly binding?: McpCallerBinding;
  readonly capability?: McpCallerCapability;
  readonly workspaceRoot?: string | null;
  readonly sessionTitle?: string | null;
  readonly surface?: BotDraftSurface;
}

export interface BotDraftToolHandlerDependencies {
  readonly botDraftTools?: BotDraftToolsPort;
  readonly botSessionProbe?: BotSessionProbe;
  readonly isChildCaller?: (sessionId: string) => boolean | Promise<boolean>;
  readonly getParentSessionId?: (
    sessionId: string,
  ) => string | null | undefined | Promise<string | null | undefined>;
  readonly getSessionTitle?: (
    sessionId: string,
  ) => string | null | undefined | Promise<string | null | undefined>;
  readonly logger?: Pick<Logger, 'warn'>;
}

export interface BotDraftToolReply {
  readonly text: string;
  readonly isError: boolean;
  readonly errorCode?: BotDraftToolErrorCode;
}

export const BOT_DRAFT_REQUEST_FAILED_MESSAGE = 'Bot draft request failed.';

export const BOT_DRAFT_TOOL_ERROR_MESSAGES: Readonly<
  Record<BotDraftToolErrorCode, string>
> = {
  INVALID_PARAMS: 'Invalid bot draft parameters.',
  NO_REVIEW_SURFACE: 'Bot drafts need a chat session the user can see.',
  BOT_SESSION_REFUSED: 'A bot cannot create or change bots.',
  DRAFT_LIMIT: 'Ask the user to review or reject the open drafts first.',
  NOT_FOUND: 'Bot draft not found.',
  REVISION_CONFLICT: 'Bot revision changed.',
  UNAVAILABLE: 'Bots are not available in this host.',
};

const TOOL_ERROR_CODE_SET: ReadonlySet<string> = new Set(
  BOT_DRAFT_TOOL_ERROR_CODES,
);

function errorReply(
  code: BotDraftToolErrorCode,
  message: string = BOT_DRAFT_TOOL_ERROR_MESSAGES[code],
): BotDraftToolReply {
  return {
    text: message,
    isError: true,
    errorCode: code,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function extractToolError(
  error: unknown,
): { readonly code: BotDraftToolErrorCode; readonly message: string } | null {
  if (error === null || typeof error !== 'object') return null;
  const candidate = error as { code?: unknown; message?: unknown };
  if (
    typeof candidate.code !== 'string' ||
    !TOOL_ERROR_CODE_SET.has(candidate.code)
  ) {
    return null;
  }
  const code = candidate.code as BotDraftToolErrorCode;
  const message =
    typeof candidate.message === 'string' && candidate.message.trim().length > 0
      ? candidate.message.trim()
      : BOT_DRAFT_TOOL_ERROR_MESSAGES[code];
  return { code, message };
}

/**
 * True when `tools/list` should include `ptah_bot_*` for this caller.
 * Fails closed whenever ports are absent, caller is non-session/lane/gateway/child/bot,
 * or any probe throws.
 */
export async function canListBotDraftTools(
  caller: BotDraftToolCallerContext,
  deps: Pick<
    BotDraftToolHandlerDependencies,
    | 'botDraftTools'
    | 'botSessionProbe'
    | 'isChildCaller'
    | 'getParentSessionId'
    | 'getSessionTitle'
    | 'logger'
  >,
): Promise<boolean> {
  const probe = deps.botSessionProbe;
  if (!deps.botDraftTools || !probe) {
    return false;
  }
  const gate = await checkAgentProposalCaller({
    sessionId: caller.sessionId,
    agentId: caller.agentId,
    binding: caller.binding,
    capability: caller.capability,
    workspaceRoot: caller.workspaceRoot,
    sessionTitle: caller.sessionTitle,
    isChildSession: deps.isChildCaller,
    resolveParentSessionId: deps.getParentSessionId,
    resolveSessionTitle: deps.getSessionTitle,
    isRestrictedSession: (id) => probe.isBotOrBotChild(id),
    messages: {
      noReviewSurface: BOT_DRAFT_TOOL_ERROR_MESSAGES.NO_REVIEW_SURFACE,
      restrictedSession: BOT_DRAFT_TOOL_ERROR_MESSAGES.BOT_SESSION_REFUSED,
    },
    logger: deps.logger,
  });
  return gate.ok;
}

/**
 * The chat card parses this reply to find the saved draft, so the text must
 * stay whole. The last diagnostics are left out when it would be too long; the
 * card shows them all.
 */
function proposalReply(result: BotProposeToolResult): BotDraftToolReply {
  let text = JSON.stringify(result);
  for (
    let kept = result.diagnostics.length - 1;
    kept >= 0 && text.length > BOT_PROPOSE_RESULT_BUDGET.chars;
    kept--
  ) {
    text = JSON.stringify({
      ...result,
      diagnostics: result.diagnostics.slice(0, kept),
      message: `${result.message} ${result.diagnostics.length - kept} more diagnostics are shown in the review card.`,
    });
  }
  return { text, isError: false };
}

/**
 * Execute one `ptah_bot_*` MCP tool call with fail-closed caller gating,
 * optional host port checks, minimal object argument guard, and contract
 * error mapping.
 */
export async function handleBotDraftToolCall(
  name: string,
  args: unknown,
  callerContext: BotDraftToolCallerContext,
  deps: BotDraftToolHandlerDependencies,
): Promise<BotDraftToolReply> {
  if (!isBotDraftTool(name)) {
    return errorReply('NOT_FOUND');
  }
  const probe = deps.botSessionProbe;
  if (!deps.botDraftTools || !probe) {
    return errorReply('UNAVAILABLE');
  }

  const gate = await checkAgentProposalCaller({
    sessionId: callerContext.sessionId,
    agentId: callerContext.agentId,
    binding: callerContext.binding,
    capability: callerContext.capability,
    workspaceRoot: callerContext.workspaceRoot,
    sessionTitle: callerContext.sessionTitle,
    isChildSession: deps.isChildCaller,
    resolveParentSessionId: deps.getParentSessionId,
    resolveSessionTitle: deps.getSessionTitle,
    isRestrictedSession: (id) => probe.isBotOrBotChild(id),
    messages: {
      noReviewSurface: BOT_DRAFT_TOOL_ERROR_MESSAGES.NO_REVIEW_SURFACE,
      restrictedSession: BOT_DRAFT_TOOL_ERROR_MESSAGES.BOT_SESSION_REFUSED,
    },
    logger: deps.logger,
  });
  if (!gate.ok) {
    return errorReply(gate.code, gate.message);
  }

  if (!isPlainObject(args)) {
    return errorReply('INVALID_PARAMS');
  }

  const caller: BotDraftCaller = {
    sessionId: gate.sessionId,
    rootSessionId: gate.rootSessionId,
    sessionKind: gate.sessionKind,
    sessionTitle: gate.sessionTitle,
    workspaceRoot: gate.workspaceRoot,
    surface: callerContext.surface ?? 'chat',
  };

  try {
    let result: unknown;
    switch (name) {
      case BOT_LIST_TOOL_NAME:
        result = await deps.botDraftTools.list(args, caller);
        break;
      case BOT_GET_TOOL_NAME:
        result = await deps.botDraftTools.get(args, caller);
        break;
      case BOT_PROPOSE_TOOL_NAME:
        return proposalReply(await deps.botDraftTools.propose(args, caller));
      case BOT_PROPOSE_UPDATE_TOOL_NAME:
        return proposalReply(
          await deps.botDraftTools.proposeUpdate(args, caller),
        );
      case BOT_DRAFT_STATUS_TOOL_NAME:
        result = await deps.botDraftTools.status(args, caller);
        break;
    }
    return {
      text: JSON.stringify(result),
      isError: false,
    };
  } catch (error: unknown) {
    const mapped = extractToolError(error);
    if (mapped) {
      return errorReply(mapped.code, mapped.message);
    }
    deps.logger?.warn('[MCP] bot draft tool request failed', {
      tool: name,
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      text: BOT_DRAFT_REQUEST_FAILED_MESSAGE,
      isError: true,
    };
  }
}
