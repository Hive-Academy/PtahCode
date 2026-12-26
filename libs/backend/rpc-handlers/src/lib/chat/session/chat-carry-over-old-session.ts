/**
 * The live side of a carry-over's old session. The new session has the same
 * tab id, so every lookup names the old session id and the tab together, and
 * the end is addressed by the old id (and, for Claude, its record's token).
 */
import { inject, injectable } from 'tsyringe';

import {
  isRootBusy,
  SDK_TOKENS,
  type CodexChatAdapter,
  type ProviderSessionChatAdapter,
  type SessionLifecycleManager,
} from '@ptah-extension/agent-sdk';
import type { IAgentAdapter, SessionId } from '@ptah-extension/shared';
import { TOKENS } from '@ptah-extension/vscode-core';

import type { ChatStreamBroadcaster, DetachedTab } from '../streaming/chat-stream-broadcaster.service';
import { CHAT_TOKENS } from '../tokens';

/** What this service uses of the Codex and the provider-session adapter. */
type NativeSessions = Pick<
  CodexChatAdapter | ProviderSessionChatAdapter,
  'findLiveChatSessions' | 'canSendFollowUp' | 'queuedInputCount' | 'closeSession'
>;

@injectable()
export class ChatCarryOverOldSession {
  constructor(
    @inject(SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER)
    private readonly claude: Pick<SessionLifecycleManager, 'findMatches'>,
    @inject(TOKENS.AGENT_ADAPTER)
    private readonly adapter: Pick<IAgentAdapter, 'endSessionIfTokenMatches'>,
    @inject(CHAT_TOKENS.STREAM_BROADCASTER)
    private readonly broadcaster: Pick<ChatStreamBroadcaster, 'detachTab'>,
    /** Absent or null: this host holds no live session of that runtime. */
    @inject(SDK_TOKENS.CODEX_CHAT_ADAPTER, { isOptional: true })
    private readonly codex?: NativeSessions | null,
    @inject(SDK_TOKENS.PROVIDER_SESSION_CHAT_ADAPTER, { isOptional: true })
    private readonly providerSessions?: NativeSessions | null,
  ) {}

  /** A turn runs in the session on this tab, or input waits for one. */
  isBusy(sessionId: SessionId, tabId: string): boolean {
    const record = this.claudeRecord(sessionId, tabId);
    if (record && (isRootBusy(record) || record.messageQueue.length > 0)) return true;
    return this.nativeOwners(sessionId, tabId).some(
      (owner) => !owner.canSendFollowUp(sessionId) || owner.queuedInputCount(sessionId) > 0,
    );
  }

  /**
   * Takes the tab from the old session's streams. It goes before the new start,
   * because a new Claude session aborts the old one of its tab at once.
   */
  detach(sessionId: SessionId, tabId: string): DetachedTab {
    return this.broadcaster.detachTab(tabId, sessionId);
  }

  /**
   * Ends the detached session while it is still bound to this tab. Two live
   * sessions of one tab make its Ptah MCP caller ambiguous: it then cannot
   * start child sessions and its lanes are read-only. A session another tab
   * took over stays. The chat itself is kept: opening it again resumes it.
   *
   * A turn that began after the last busy check ends too. To wait for it is
   * not safe: its approval and question cards do not go through the stream, so
   * they would show on the new chat's tab. Rejects when the end failed.
   */
  async release(sessionId: SessionId, tabId: string): Promise<void> {
    // `closeSession`, not `endSession`: a failed Codex `endSession` shows a
    // chat error on the tab, which now belongs to the new chat.
    const ends = this.nativeOwners(sessionId, tabId).map((owner) =>
      owner.closeSession(sessionId),
    );
    // A new Claude chat displaced this record already: then none is found.
    const record = this.claudeRecord(sessionId, tabId);
    if (record) {
      // Its cleanup by tab id would cancel a card of the new chat.
      record.tabHandedOver = true;
      // A deliberate end: `config-reinit` would start a successor of a child.
      ends.push(
        this.adapter
          .endSessionIfTokenMatches(sessionId, record.token, 'internal-abort')
          .then(() => undefined),
      );
    }
    await Promise.all(ends);
  }

  private claudeRecord(sessionId: SessionId, tabId: string) {
    return this.claude
      .findMatches(sessionId)
      .find((record) => record.realSessionId === sessionId && record.tabId === tabId);
  }

  private nativeOwners(sessionId: SessionId, tabId: string): NativeSessions[] {
    return [this.codex, this.providerSessions].filter(
      (owner): owner is NativeSessions =>
        owner
          ?.findLiveChatSessions(sessionId)
          .some((live) => live.sessionId === sessionId && live.tabId === tabId) === true,
    );
  }
}
