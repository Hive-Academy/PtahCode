import {
  DestroyRef,
  Injectable,
  Injector,
  effect,
  inject,
  untracked,
} from '@angular/core';
import {
  AppStateManager,
  ClaudeRpcService,
  LoggingService,
} from '@ptah-extension/core';
import {
  BotTabStateStore,
  TabManagerService,
  TabWorkspacePartitionService,
  type BotUnavailableReason,
} from '@ptah-extension/chat-state';
import type { BotTabBinding, TabState } from '@ptah-extension/chat-types';
import type {
  BotConversation,
  BotsBotChangedEvent,
  RpcUserErrorCode,
} from '@ptah-extension/shared';
import { ComposerDraftStore } from './composer-draft.store';

const UNAVAILABLE_BY_CODE: Partial<
  Record<RpcUserErrorCode, BotUnavailableReason>
> = {
  BOT_NOT_FOUND: 'deleted',
  BOT_ARCHIVED: 'archived',
  BOT_DISABLED: 'disabled',
};

type BotTab = TabState & { bot: BotTabBinding };

function isBotTab(tab: TabState): tab is BotTab {
  return !!tab.bot;
}

/**
 * Keeps the open bot tabs equal to what the host says about their
 * conversations: the live snapshot, the tab id and the session id.
 *
 * The host gives every session of a bot its own tab id, so a tab restored
 * after a restart, or open during a rollover, can point at an ended session.
 */
@Injectable({ providedIn: 'root' })
export class BotTabSyncService {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly appState = inject(AppStateManager);
  private readonly tabs = inject(TabManagerService);
  private readonly partition = inject(TabWorkspacePartitionService);
  private readonly store = inject(BotTabStateStore);
  private readonly drafts = inject(ComposerDraftStore);
  private readonly logger = inject(LoggingService);
  private readonly injector = inject(Injector);

  /** Tab ids already refreshed on this page, so each asks the host once. */
  private readonly refreshed = new Set<string>();
  /** Tabs replaced in a background workspace, which the canvas cannot tile yet. */
  private readonly untiled = new Set<string>();
  private started = false;

  constructor() {
    const stopListening = this.tabs.onTabClosed(() => this.forgetClosedTabs());
    inject(DestroyRef).onDestroy(stopListening);
  }

  /**
   * Refresh the restored bot tabs at startup and on every workspace switch,
   * because a workspace restores its tabs only when it is first shown.
   */
  start(): void {
    if (this.started) return;
    this.started = true;
    effect(
      () => {
        this.tabs.activeWorkspacePath$();
        untracked(() => {
          for (const tab of this.tabs.tabs()) {
            if (!isBotTab(tab) || this.refreshed.has(tab.id)) continue;
            void this.refresh(tab);
          }
        });
      },
      { injector: this.injector },
    );
  }

  /**
   * Store a host snapshot and move the conversation's open tab to its ids.
   * Pass `request` (`BotTabStateStore.beginRequest`) for the snapshot of a
   * `bots:open` reply, which is ignored when something newer arrived.
   *
   * @returns false when the snapshot was ignored.
   */
  apply(conversation: BotConversation, request?: number): boolean {
    if (request === undefined) this.store.set(conversation);
    else if (!this.store.setFromReply(conversation, request)) return false;
    this.followActiveLink(conversation);
    // A first turn started elsewhere gives an open, unbound tab its session.
    this.attachMissingSession(conversation);
    return true;
  }

  private followActiveLink(conversation: BotConversation): void {
    const link = conversation.activeLink;
    const tab = this.tabs.findBotTabByConversation(conversation.id);
    if (!link || !tab || tab.id === link.tabId) return;

    // Read first: the replacement closes the old tab, which drops its draft.
    const draft = this.drafts.draftForClose(tab.id);
    const replaced = this.tabs.rebindBotTab({
      conversationId: conversation.id,
      newTabId: link.tabId,
      newSessionId: link.sessionId,
    });
    if (!replaced) {
      this.logger.warn(
        'BotTabSync',
        'Could not move a bot tab: its new tab id is already in use',
        {
          conversationId: conversation.id,
          tabId: tab.id,
          newTabId: link.tabId,
        },
      );
      return;
    }
    this.store.markRebound(conversation.id);
    // The rollover push can precede the reply to the send that asked for it.
    // The composer clears a sent draft only after that reply.
    if (
      draft &&
      (draft.text || draft.files.length || draft.images.length) &&
      !this.store.isSubmitting(tab.id, draft)
    ) {
      this.drafts.save(link.tabId, draft);
    }
    this.requestTile(link.tabId);
  }

  /**
   * Ask the host again about one open bot tab, whatever it asked before. The
   * reply follows the same stale-reply guard as every other snapshot.
   */
  async refreshConversation(conversationId: string): Promise<void> {
    const tab = this.tabs.findBotTabByConversation(conversationId);
    if (tab && isBotTab(tab)) await this.refresh(tab);
  }

  /** Follow a change of the bot record in every open tab of that bot. */
  applyBotChange({ botId, state }: BotsBotChangedEvent): void {
    const ofBot = (tab: TabState) => tab.bot?.botId === botId;
    const open = [
      ...this.tabs.tabs().filter(ofBot),
      ...this.partition.findBackgroundTabs(ofBot),
    ].filter(isBotTab);
    for (const tab of open) {
      if (state === 'deleted' || state === 'archived') {
        this.store.markUnavailable(tab.bot.conversationId, state);
        continue;
      }
      const known =
        this.store.unavailability(tab) ??
        this.store.snapshotForTab(tab)?.botState;
      if (known !== state) void this.refresh(tab);
    }
  }

  private forgetClosedTabs(): void {
    untracked(() => {
      for (const id of this.store.conversationIds()) {
        if (!this.tabs.findBotTabByConversation(id)) this.store.clear(id);
      }
    });
  }

  private async refresh(tab: BotTab): Promise<void> {
    const { botId, workspaceRoot, conversationId } = tab.bot;
    this.refreshed.add(tab.id);
    const request = this.store.beginRequest();
    try {
      const result = await this.rpc.call('bots:open', { botId, workspaceRoot });
      if (result.isSuccess()) {
        const { conversation } = result.data;
        this.apply(conversation, request);
      } else {
        const reason =
          result.errorCode && UNAVAILABLE_BY_CODE[result.errorCode];
        if (!reason) this.retryLater(tab.id, result.error);
        else if (this.tabs.findBotTabByConversation(conversationId)) {
          this.store.markUnavailable(conversationId, reason, request);
        }
      }
    } catch (error: unknown) {
      this.retryLater(tab.id, error);
    }
    const current = this.tabs.findBotTabByConversation(conversationId);
    if (current && this.untiled.delete(current.id)) {
      this.requestTile(current.id);
    }
  }

  /** The next workspace switch asks again; the tab stays usable until then. */
  private retryLater(tabId: string, error: unknown): void {
    this.refreshed.delete(tabId);
    this.logger.warn('BotTabSync', 'Could not refresh a bot tab', { error });
  }

  /** A tab saved before its first turn reported a session id lacks that id. */
  private attachMissingSession(conversation: BotConversation): void {
    const link = conversation.activeLink;
    const tab = this.tabs.findBotTabByConversation(conversation.id);
    if (link?.sessionId && tab?.id === link.tabId && !tab.claudeSessionId) {
      this.tabs.attachSession(tab.id, link.sessionId);
    }
  }

  /**
   * Give a replaced tab its canvas tile. The canvas drops a request for a
   * workspace it does not show, so that one waits for the workspace switch.
   */
  private requestTile(tabId: string): void {
    const found = this.tabs.findTabByIdAcrossWorkspaces(tabId);
    if (!found) return;
    if (found.workspacePath !== this.tabs.activeWorkspacePath) {
      this.untiled.add(tabId);
      return;
    }
    void this.appState.requestCanvasTab(
      tabId,
      found.workspacePath,
      found.tab.title,
      this.tabs.activeTabId() === tabId,
    );
  }
}
