import { DestroyRef, Injectable, InjectionToken, inject, signal } from '@angular/core';
import {
  ChatStore,
  CommandCenterOriginStampAdapter,
  MessageSenderService,
} from '@ptah-extension/chat';
import {
  CommandCenterRecordsService,
  CommandCenterSendLockService,
  TabId,
  TabManagerService,
  commandCenterPersonaFor,
} from '@ptah-extension/chat-state';
import { AppStateManager, ClaudeRpcService } from '@ptah-extension/core';
import type { SendMessageOptions } from '@ptah-extension/chat-types';
import { SessionId, type ChatSessionSummary } from '@ptah-extension/shared';
import { CommandCenterStore } from './command-center.store';
import { buildStatusContext } from './status-context';

const BACKFILL_CONCURRENCY = 4;
const BACKFILL_WAIT_MS = 5_000;

/** What the page's attachment tray hands the coordinator for one send. */
export interface CommandCenterAttachmentsSnapshot {
  readonly options: Pick<SendMessageOptions, 'files' | 'images'>;
  readonly removeSent: () => void;
}

// The canvas owns live tile state. Keep its successful adoption replies
// across page instances so returning to Command Center does not requeue them.
const ADOPTED_TABS = new InjectionToken<Set<string>>('Command Center adopted tabs', {
  factory: () => {
    const adopted = new Set<string>();
    const unsubscribe = inject(TabManagerService).onTabClosed?.((closed) => {
      if (closed && closed.kind !== 'reset') adopted.delete(closed.tabId);
    });
    if (unsubscribe) inject(DestroyRef).onDestroy(unsubscribe);
    return adopted;
  },
});

/** Owns the marked Command Center tab across page visits. */
@Injectable({ providedIn: 'root' })
export class CommandCenterSessionCoordinator {
  private readonly tabs = inject(TabManagerService);
  private readonly records = inject(CommandCenterRecordsService);
  private readonly lock = inject(CommandCenterSendLockService);
  private readonly sender = inject(MessageSenderService);
  private readonly chat = inject(ChatStore);
  private readonly rpc = inject(ClaudeRpcService);
  private readonly originStamp = inject(CommandCenterOriginStampAdapter);
  private readonly appState = inject(AppStateManager);
  private readonly store = inject(CommandCenterStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly ownerToken = crypto.randomUUID();
  private readonly adoptedTabs = inject(ADOPTED_TABS);
  private backfillToken: { workspace: string } | null = null;
  private sessionListRequest = 0;
  private openGeneration = 0;
  private readonly _sessions = signal<readonly ChatSessionSummary[]>([]);
  public readonly sessions = this._sessions.asReadonly();
  private readonly _listStatus = signal<'loading' | 'ready' | 'error'>(
    'loading',
  );
  public readonly listStatus = this._listStatus.asReadonly();
  public readonly showAll = signal(false);
  public readonly choosing = signal(false);
  public readonly currentTabId = signal<string | null>(null);
  public readonly currentSessionId = signal<string | null>(null);
  public readonly recordedSessionId = signal<string | null>(null);
  private statusContextProvider: (() => string | null) | null = () =>
    buildStatusContext(this.store.nodes());
  /** Set by the page from its own attachment tray; read once per send. */
  private attachmentsProvider: (() => CommandCenterAttachmentsSnapshot) | null =
    null;

  public constructor() {
    this.destroyRef.onDestroy(() => this.releaseVoice());
  }

  public setStatusContextProvider(
    provider: (() => string | null) | null,
  ): void {
    this.statusContextProvider = provider;
  }

  /** The page's attachment tray, consulted by `send` on every real turn. */
  public setAttachmentsProvider(
    provider: (() => CommandCenterAttachmentsSnapshot) | null,
  ): void {
    this.attachmentsProvider = provider;
  }

  /** Enter the page without selecting a session. */
  public async openStart(): Promise<string | null> {
    const workspace = this.tabs.activeWorkspacePath;
    if (this.backfillToken?.workspace !== workspace) this.backfillToken = null;
    const generation = ++this.openGeneration;
    const request = ++this.sessionListRequest;
    this.stopVoiceLocally();
    this.store.setSession(null, null, workspace);
    this.showAll.set(false);
    if (!workspace) {
      this._sessions.set([]);
      this._listStatus.set('error');
      this.currentTabId.set(null);
      this.currentSessionId.set(null);
      this.fail('Open a workspace to use Command Center.');
      return null;
    }
    this.store.setSessionStatus('idle');
    this._listStatus.set('loading');
    const markedTabs = this.tabs
      .tabs()
      .filter(
        (tab) =>
          tab.commandCenterOrigin?.workspaceId === workspace &&
          commandCenterPersonaFor(tab) !== undefined,
      );
    const activeId = this.records.readActiveTabId(workspace);
    const current = markedTabs.find((tab) => tab.id === activeId);
    this.currentTabId.set(current?.id ?? null);
    this.currentSessionId.set(current?.claudeSessionId ?? null);
    const recordedId = this.records.readLastSession(workspace)?.sdkSessionId;
    this.recordedSessionId.set(recordedId ?? null);

    const ids = new Set<string>();
    for (const tab of markedTabs) {
      if (tab.claudeSessionId) ids.add(tab.claudeSessionId);
      // A draft or an already loaded tab can retry a refused tile on page entry.
      if (!tab.claudeSessionId || tab.hasLiveSession || tab.messages.length > 0) {
        this.requestTile(tab.id, workspace);
      }
    }
    if (recordedId) ids.add(recordedId);
    for (const rootId of this.records.readRunManifestRootIds(workspace)) {
      ids.add(rootId);
    }
    let lateWork: Promise<void> | null = null;
    if (ids.size) {
      const token = (this.backfillToken ??= { workspace });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const work = this.backfill([...ids], token);
      // Bound only the wait for the first list.
      try {
        const timedOut = await Promise.race([
          work.then(() => false),
          new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(true), BACKFILL_WAIT_MS);
          }),
        ]);
        if (timedOut) lateWork = work;
      } finally {
        clearTimeout(timer);
      }
    }
    if (this.isListRequestCurrent(request, workspace)) {
      const read = this.refreshSessions(workspace);
      // refreshSessions takes its request id synchronously, so a load that
      // starts while this read is pending is newer than listRequest.
      const listRequest = this.sessionListRequest;
      await read;
      if (lateWork) {
        this.refreshAfterLateStamps(lateWork, generation, workspace, listRequest);
      }
    }
    return null;
  }

  /**
   * The page does not follow organization pushes, so roots stamped after the
   * deadline need one more filtered read. A newer page entry, any newer list
   * load (a user refresh or pagination) or the All sessions mode cancels it.
   */
  private refreshAfterLateStamps(
    work: Promise<void>,
    generation: number,
    workspace: string,
    listRequest: number,
  ): void {
    // degradation-audit: reported — refreshSessions shows its own list error state
    void work
      .then(() => {
        if (
          !this.destroyRef.destroyed &&
          generation === this.openGeneration &&
          listRequest === this.sessionListRequest &&
          !this.showAll() &&
          this.tabs.activeWorkspacePath === workspace
        ) {
          return this.refreshSessions(workspace);
        }
        return undefined;
      })
      .catch(() => undefined);
  }

  private async backfill(roots: string[], token: { workspace: string }): Promise<void> {
    const { workspace } = token;
    for (let i = 0; i < roots.length; i += BACKFILL_CONCURRENCY) {
      if (
        this.destroyRef.destroyed ||
        token !== this.backfillToken ||
        this.tabs.activeWorkspacePath !== workspace
      ) return;
      await Promise.allSettled(
        roots
          .slice(i, i + BACKFILL_CONCURRENCY)
          .filter((id) => this.isSafeToStamp(id, workspace))
          .map(async (id) => this.originStamp.stampAndWait(workspace, id)),
      );
    }
  }

  /**
   * An id already open in a tab this page does not own as a Command Center
   * tab belongs to someone else's conversation (a child session, or a plain
   * chat tab that merely reused a stale recorded or manifest id). Stamping
   * it would mark that session as a Command Center root.
   */
  private isSafeToStamp(id: string, workspace: string): boolean {
    const owner = this.tabs.findTabBySessionId(id);
    return (
      !owner ||
      (owner.commandCenterOrigin?.workspaceId === workspace &&
        commandCenterPersonaFor(owner) !== undefined)
    );
  }

  private isListRequestCurrent(request: number, workspace: string): boolean {
    return (
      !this.destroyRef.destroyed &&
      request === this.sessionListRequest &&
      this.tabs.activeWorkspacePath === workspace
    );
  }

  public async refreshSessions(
    workspace = this.tabs.activeWorkspacePath,
  ): Promise<void> {
    if (this.backfillToken?.workspace !== workspace) this.backfillToken = null;
    const request = ++this.sessionListRequest;
    if (!workspace) {
      this._listStatus.set('error');
      return;
    }
    this._listStatus.set('loading');
    try {
      const sessions = new Map<string, ChatSessionSummary>();
      const all = this.showAll();
      const limit = all ? 50 : 10;
      let filtered = true;
      let offset = 0;
      let hasMore: boolean;
      do {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);
        let result;
        try {
          result = await this.rpc.call(
            'session:list',
            {
              workspacePath: workspace,
              limit,
              offset,
              ...(filtered ? { origin: ['command-center'] } : {}),
            },
            { signal: controller.signal },
          );
        } finally {
          clearTimeout(timeout);
        }
        if (!this.isListRequestCurrent(request, workspace)) return;
        if (!result.success || !Array.isArray(result.data?.sessions))
          throw new Error('session list unavailable');
        if (filtered && result.data.organizationAvailable !== true) {
          if (offset !== 0) throw new Error('session organization unavailable');
          // Discard the probe and restart the entire list in legacy mode.
          filtered = false;
          hasMore = true;
          continue;
        }
        for (const session of result.data.sessions) {
          if (!sessions.has(session.id)) sessions.set(session.id, session);
        }
        offset += result.data.sessions.length;
        hasMore = all && result.data.hasMore && result.data.sessions.length > 0;
      } while (hasMore);
      const rows = [...sessions.values()];
      if (!filtered) rows.sort((a, b) => b.lastActivityAt - a.lastActivityAt);
      this._sessions.set(rows);
      this._listStatus.set('ready');
    } catch {
      // degradation-audit: reported — the start view shows a retry control without exposing RPC errors
      if (this.isListRequestCurrent(request, workspace))
        this._listStatus.set('error');
    }
  }

  public openAllSessions(): void {
    this.showAll.set(true);
    void this.refreshSessions();
  }

  public async chooseSession(sessionId: string): Promise<string | null> {
    if (this.choosing()) return null;
    const workspace = this.tabs.activeWorkspacePath;
    if (!workspace) return null;
    this.choosing.set(true);
    try {
      const current = this.tabs
        .tabs()
        .find(
          (tab) =>
            tab.id === this.currentTabId() &&
            tab.claudeSessionId === sessionId &&
            tab.commandCenterOrigin?.workspaceId === workspace,
        );
      if (current) {
        this.tabs.switchTab(current.id);
        if (current.messages.length === 0 && !current.hasLiveSession) {
          try {
            await this.chat.switchSession(SessionId.from(sessionId), {
              targetTabId: TabId.from(current.id),
            });
            if (this.tabs.activeWorkspacePath !== workspace) return null;
          } catch {
            // degradation-audit: reported — restore failure is shown through a fixed message
            this.store.setSession(null, null, workspace);
            this.fail('Could not restore the Command Center session.');
            return null;
          }
        }
        this.store.setSession(current.id, sessionId, workspace);
        this.store.setSessionStatus(
          current.status === 'streaming' ||
            current.status === 'awaiting-background' ||
            current.status === 'sleeping'
            ? 'running'
            : 'idle',
        );
        this.requestTile(current.id, workspace);
        return current.id;
      }
      const openTab = this.tabs.findTabBySessionId(sessionId);
      if (openTab) {
        this.tabs.switchTab(openTab.id);
        this.fail(
          'This session is already open in another tab. Close it there to resume it in Command Center.',
        );
        return null;
      }
      const tabId = this.tabs.createCommandCenterTab('Command Center');
      this.tabs.attachSession(tabId, sessionId);
      this.tabs.switchTab(tabId);
      try {
        await this.chat.switchSession(SessionId.from(sessionId), {
          targetTabId: TabId.from(tabId),
        });
        if (this.tabs.activeWorkspacePath !== workspace) return null;
        this.store.setSession(tabId, sessionId, workspace);
        const restored = this.tabs.tabs().find((tab) => tab.id === tabId);
        this.store.setSessionStatus(
          restored?.status === 'streaming' ||
            restored?.status === 'awaiting-background' ||
            restored?.status === 'sleeping'
            ? 'running'
            : 'idle',
        );
        this.requestTile(tabId, workspace);
        return tabId;
      } catch {
        // degradation-audit: reported — restore failure is shown through a fixed message
        this.tabs.forceCloseTab(tabId);
        this.lock.clearForRoot(tabId);
        if (this.records.readActiveTabId(workspace) === tabId)
          this.records.setActiveTabId(workspace, null);
        if (this.currentTabId() === tabId) this.currentTabId.set(null);
        this.fail('Could not restore the Command Center session.');
        return null;
      }
    } finally {
      this.choosing.set(false);
    }
  }

  public chooseCurrentTab(): string | null {
    const workspace = this.tabs.activeWorkspacePath;
    const tab = this.tabs
      .tabs()
      .find(
        (candidate) =>
          candidate.id === this.currentTabId() &&
          candidate.commandCenterOrigin?.workspaceId === workspace,
      );
    if (!tab || !workspace) return null;
    if (tab.claudeSessionId) {
      void this.chooseSession(tab.claudeSessionId);
      return tab.id;
    }
    this.tabs.switchTab(tab.id);
    this.store.setSession(tab.id, null, workspace);
    this.store.setSessionStatus('idle');
    this.requestTile(tab.id, workspace);
    return tab.id;
  }

  public newCommandCenter(): string | null {
    const workspace = this.tabs.activeWorkspacePath;
    if (!workspace) {
      this.fail('Open a workspace to use Command Center.');
      return null;
    }
    this.stopVoiceLocally();
    const tabId = this.tabs.createCommandCenterTab('Command Center');
    this.tabs.switchTab(tabId);
    this.store.setSession(tabId, null, workspace);
    this.store.setSessionStatus('idle');
    this.requestTile(tabId, workspace);
    return tabId;
  }

  private requestTile(tabId: string, workspace: string): void {
    if (
      this.adoptedTabs.has(tabId) ||
      this.appState.canvasTabRequests().some((request) => request.tabId === tabId)
    ) {
      return;
    }
    const adoptedTabs = this.adoptedTabs;
    void this.appState.requestCanvasTab(tabId, workspace, 'Command Center', false).then(
      (adopted) => {
        if (adopted) adoptedTabs.add(tabId);
      },
      () => { /* A failed adoption can retry on the next entry. */ },
    );
  }

  /** Engage the capture send lock for the selected tab. Mic and output state belong to the voice loop. */
  public startVoice(): void {
    const tabId = this.store.markedTabId();
    if (!tabId) return;
    this.lock.engage(tabId, this.store.sessionId(), this.ownerToken);
  }

  /** Release the capture send lock and reset capture levels. Never aborts the turn. */
  public stopVoiceLocally(): void {
    this.releaseVoice();
    this.store.resetLevels();
  }

  private releaseVoice(): void {
    this.lock.release(this.ownerToken);
  }

  /**
   * Confirmed Work stop: abort the selected session's turn. Capture, output
   * and the send lock are left as they are; only a confirmed abort shows Stopped.
   */
  /** True only when the abort succeeded and the stopped session is still the one shown. */
  public async stop(): Promise<boolean> {
    const tabId = this.store.markedTabId();
    const workspace = this.store.workspace();
    const sessionId =
      (tabId &&
        this.tabs.findTabByIdAcrossWorkspaces(tabId)?.tab.claudeSessionId) ??
      this.store.sessionId();
    if (!sessionId) {
      this.store.setSessionStatus('stopped');
      return true;
    }
    const bindingIsCurrent = () =>
      this.store.markedTabId() === tabId &&
      this.store.workspace() === workspace;
    try {
      const result = await this.rpc.call('chat:abort', {
        sessionId: SessionId.from(sessionId),
        source: 'command-center',
      });
      if (!bindingIsCurrent()) return false;
      if (result.success) {
        this.store.setSessionStatus('stopped');
        return true;
      }
      this.fail('Could not stop the session.');
    } catch {
      // degradation-audit: reported — abort failure is shown through the safe fail message
      if (bindingIsCurrent()) this.fail('Could not stop the session.');
    }
    return false;
  }

  /**
   * Send the human-readable request. A status context travels privately on
   * this send's system prompt, never in the message text. The page's pending
   * attachments ride along unless `attach` is false (the silent status ping).
   */
  public async send(
    content: string,
    statusContext?: string,
    options?: { readonly attach?: boolean },
  ): Promise<boolean> {
    if (
      this.store.markedTabId() &&
      this.store.workspace() !== this.tabs.activeWorkspacePath
    ) {
      this.store.setToast({
        message:
          'Command Center is switching to the selected workspace. Send again when it is ready.',
        tone: 'error',
      });
      return false;
    }
    const workspaceAtStart = this.tabs.activeWorkspacePath;
    const markedTabId = this.store.markedTabId();
    const tabId = markedTabId ?? this.newCommandCenter();
    if (!markedTabId && this.tabs.activeWorkspacePath !== workspaceAtStart) {
      this.store.setToast({
        message:
          'Command Center is switching to the selected workspace. Send again when it is ready.',
        tone: 'error',
      });
      return false;
    }
    if (!tabId) return false;
    const workspace = this.store.workspace();
    const bindingIsCurrent = () =>
      this.store.markedTabId() === tabId &&
      this.store.workspace() === workspace;
    const attachments =
      options?.attach !== false ? this.attachmentsProvider?.() : undefined;
    try {
      const result = await this.sender.send(content, {
        tabId,
        ownerToken: this.ownerToken,
        ...(statusContext ? { commandCenterStatusContext: statusContext } : {}),
        ...attachments?.options,
      });
      if (!result.success) {
        if (bindingIsCurrent())
          this.fail('Could not send the Command Center message.');
        return false;
      }
      attachments?.removeSent();
      if (!bindingIsCurrent()) return true;
      const sessionId =
        this.tabs.findTabByIdAcrossWorkspaces(tabId)?.tab.claudeSessionId ??
        null;
      this.store.setSession(tabId, sessionId, workspace);
      this.store.setSessionStatus('running');
      return true;
    } catch {
      // degradation-audit: reported — send failure is shown through the safe fail message
      if (bindingIsCurrent())
        this.fail('Could not send the Command Center message.');
      return false;
    }
  }

  public sendStatusTurn(content: string): Promise<boolean> {
    return this.send(content, this.statusContextProvider?.() ?? undefined, {
      attach: false,
    });
  }

  public sendLaunchTurn(content: string): Promise<boolean> {
    return this.send(content);
  }

  public answerQuestion(
    response: Parameters<ChatStore['handleQuestionResponse']>[0],
  ): void {
    const tabId = this.store.markedTabId();
    if (tabId) this.chat.handleQuestionResponse(response, tabId);
  }

  private fail(message: string): void {
    this.store.setSessionStatus('error');
    this.store.setToast({ message, tone: 'error' });
  }
}
