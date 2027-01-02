import type { BotRunPolicyProvider } from '@ptah-extension/agent-sdk';
import type {
  BotDelegationCallerPort,
  BotDelegationCallerResolution,
} from '@ptah-extension/bots';
import { isGatewayRoutingId } from '@ptah-extension/platform-core';
import type { WebviewManager } from '@ptah-extension/vscode-core';
import type {
  ChatSessionCallerCapProvider,
  ChatSessionCallerRefusal,
} from './chat-session-caller-cap.provider';

export interface BotDelegationCallerDependencies {
  readonly callers: Pick<ChatSessionCallerCapProvider, 'read'>;
  /** Finds bot sessions through their links, also when a record has no marker. */
  readonly botPolicies: Pick<BotRunPolicyProvider, 'lookup'>;
  readonly webviews?: Pick<WebviewManager, 'getActiveWebviews'>;
}

const REASONS: Readonly<Record<ChatSessionCallerRefusal, string>> = {
  'not-live':
    'Only a running Claude chat session of Ptah can delegate a task to a bot.',
  bot: 'A bot session cannot delegate a task to a bot.',
  unattended: 'An unattended session cannot delegate a task to a bot.',
  unreadable: 'The limits of the calling session could not be read. Try again.',
};

function refused(
  refusal: ChatSessionCallerRefusal,
): BotDelegationCallerResolution {
  return {
    ok: false,
    code: 'BOT_DELEGATION_CALLER_UNSUPPORTED',
    reason: REASONS[refusal],
  };
}

/** Accepts only a live Claude SDK chat session, and returns its limits. */
export class BotDelegationCallerAdapter implements BotDelegationCallerPort {
  constructor(private readonly deps: BotDelegationCallerDependencies) {}

  resolveCaller(callerSessionId: string): BotDelegationCallerResolution {
    const reading = this.deps.callers.read(callerSessionId);
    if (!reading.ok) return refused(reading.refusal);
    const owner = this.deps.botPolicies.lookup({
      routingId: reading.tabId,
      sessionId: reading.sessionId ?? undefined,
    });
    if (owner.kind === 'unavailable') return refused('unreadable');
    if (owner.kind !== 'none') return refused('bot');
    return {
      ok: true,
      cap: {
        callerSessionId,
        level: reading.level,
        deny: [...reading.deny],
        attended: this.isAttended(reading.tabId),
        callerRuntime: 'claude-sdk',
      },
      workspaceRoot: reading.workspaceRoot,
    };
  }

  /**
   * A permission prompt of a chat tab goes to every open renderer, so a live
   * renderer is what lets a user answer it. The prompts of a messaging gateway
   * session go to the messaging app instead.
   *
   * This is only the attendance of the caller. The attendance feed marks no
   * bot tab of a delegated run as open yet, so until it does an `ask` of such
   * a run is denied, also when this is true.
   */
  private isAttended(tabId: string): boolean {
    return (
      !isGatewayRoutingId(tabId) &&
      (this.deps.webviews?.getActiveWebviews().length ?? 0) > 0
    );
  }
}
