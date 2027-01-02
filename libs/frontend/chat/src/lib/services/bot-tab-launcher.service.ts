import { Injectable, inject } from '@angular/core';
import {
  AppStateManager,
  ClaudeRpcService,
  ElectronLayoutService,
  LoggingService,
  SurfaceRouterService,
  surfaceNavigationLanded,
} from '@ptah-extension/core';
import {
  BotTabStateStore,
  TabManagerService,
} from '@ptah-extension/chat-state';
import {
  normalizeWorkspaceRoot,
  type RpcUserErrorCode,
} from '@ptah-extension/shared';
import { ActionBannerService } from './action-banner.service';
import { BotTabSyncService } from './bot-tab-sync.service';

export interface BotTabOpenRequest {
  readonly botId: string;
  /** Names the bot in a failure message. The tab uses the host's name. */
  readonly botName?: string;
  /** Null when no workspace is open. */
  readonly workspaceRoot: string | null;
}

export type BotTabOpenResult =
  | { readonly ok: true; readonly tabId: string }
  | {
      readonly ok: false;
      readonly message: string;
      /** The user moved to another workspace while the bot was opening. */
      readonly superseded?: true;
    };

const OPEN_ERROR_MESSAGES: Partial<Record<RpcUserErrorCode, string>> = {
  BOT_NOT_FOUND: 'This bot no longer exists.',
  BOT_ARCHIVED: 'This bot is archived. Restore it on the Bots page first.',
  BOT_DISABLED: 'This bot is disabled. Enable it on the Bots page first.',
  BOT_SCHEMA_UNSUPPORTED: 'This bot uses an unsupported format. Update Ptah.',
  PERSISTENCE_UNAVAILABLE:
    'Bot storage is unavailable. Retry when storage is ready.',
  UNAUTHORIZED_WORKSPACE: 'Open the workspace of this bot first.',
};

const WORKSPACE_CHANGED = {
  ok: false,
  superseded: true,
  message: 'The workspace changed while the bot was opening. Try again.',
} as const;

/** Opens a bot as a normal chat tab, from any page. */
@Injectable({ providedIn: 'root' })
export class BotTabLauncherService {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly router = inject(SurfaceRouterService);
  private readonly layout = inject(ElectronLayoutService);
  private readonly appState = inject(AppStateManager);
  private readonly tabs = inject(TabManagerService);
  private readonly store = inject(BotTabStateStore);
  private readonly sync = inject(BotTabSyncService);
  private readonly banner = inject(ActionBannerService);
  private readonly logger = inject(LoggingService);

  /** Never rejects: every failure comes back as a message for the user. */
  async open(request: BotTabOpenRequest): Promise<BotTabOpenResult> {
    const initialWorkspace = this.tabs.activeWorkspacePath;
    try {
      return await this.run(request, initialWorkspace);
    } catch (error: unknown) {
      if (
        this.tabs.activeWorkspacePath !== initialWorkspace &&
        (!request.workspaceRoot || !this.isShown(request.workspaceRoot))
      ) {
        return WORKSPACE_CHANGED;
      }
      this.logger.error('BotTabLauncher', 'Could not open a bot tab', error);
      return this.failed(request);
    }
  }

  /**
   * Open a bot from a link in a chat, in the workspace that chat shows. The
   * link has no room for an error, so a failure goes to the notifications. A
   * workspace switch by the user is not a failure to report.
   */
  async openFromChat(botId: string): Promise<void> {
    const workspaceRoot = this.tabs.activeWorkspacePath;
    const result = await this.open({ botId, workspaceRoot });
    if (!result.ok && !result.superseded) this.banner.showError(result.message);
  }

  private async run(
    request: BotTabOpenRequest,
    initialWorkspace: string | null,
  ): Promise<BotTabOpenResult> {
    const { botId, workspaceRoot } = request;
    if (!workspaceRoot) {
      return {
        ok: false,
        message: 'Open a workspace before you talk to a bot.',
      };
    }
    const opening = this.store.beginRequest();
    const result = await this.rpc.call('bots:open', { botId, workspaceRoot });
    // Only activate the requested workspace if the user has not since moved.
    if (this.tabs.activeWorkspacePath !== initialWorkspace)
      return WORKSPACE_CHANGED;
    if (!result.isSuccess()) return this.failed(request, result.errorCode);
    const { conversation } = result.data;
    // Moves a tab that is still open under an earlier session's ids.
    this.sync.apply(conversation, opening);

    // A new tab goes into the active workspace's tab set.
    if (!(await this.showWorkspace(workspaceRoot))) {
      return {
        ok: false,
        message: "Could not switch to this bot's workspace. Try again.",
      };
    }
    if (!this.isShown(workspaceRoot)) return WORKSPACE_CHANGED;
    const navigation = await this.router.navigateToSurface('chat');
    if (!this.isShown(workspaceRoot)) return WORKSPACE_CHANGED;
    if (!surfaceNavigationLanded(navigation)) {
      return { ok: false, message: 'Could not open the chat page. Try again.' };
    }

    // A push can have replaced the snapshot during the waits above.
    const current = this.store.get(conversation.id)() ?? conversation;
    const link = current.activeLink;
    if (!link) return this.failed(request);
    const { tabId } = this.tabs.openBotTab(
      {
        tabId: link.tabId,
        sessionId: link.sessionId,
        title: current.botName,
        bot: {
          botId,
          botName: current.botName,
          workspaceRoot: current.workspaceRoot,
          conversationId: current.id,
        },
      },
      { focus: true },
    );
    // Another tab that closed during the waits drops snapshots without a tab.
    if (this.store.get(current.id)() === null) {
      this.store.setFromReply(current, opening);
    }
    if (tabId !== link.tabId) {
      // The open tab belongs to a conversation that the host no longer uses.
      return {
        ok: false,
        message:
          'The open tab of this bot is out of date. Close it, then try again.',
      };
    }
    if (this.tabs.activeTabId() !== tabId) {
      // An open tab in another workspace's tab set is returned but not focused.
      return {
        ok: false,
        message:
          'The tab of this bot is open in another workspace. Close it there, then try again.',
      };
    }
    void this.appState.requestCanvasTab(
      tabId,
      this.tabs.activeWorkspacePath,
      current.botName,
      true,
    );
    return { ok: true, tabId };
  }

  private isShown(workspaceRoot: string): boolean {
    const active = this.tabs.activeWorkspacePath;
    // Null means a host with a single tab set, where nothing can be switched.
    return (
      active === null ||
      normalizeWorkspaceRoot(active) === normalizeWorkspaceRoot(workspaceRoot)
    );
  }

  private async showWorkspace(workspaceRoot: string): Promise<boolean> {
    if (this.isShown(workspaceRoot)) return true;
    const activation = await this.layout.activateFolder(
      workspaceRoot,
      () => true,
    );
    return activation.kind === 'active';
  }

  private failed(
    request: BotTabOpenRequest,
    code?: RpcUserErrorCode,
  ): BotTabOpenResult {
    return {
      ok: false,
      message:
        (code && OPEN_ERROR_MESSAGES[code]) ??
        `Could not open ${request.botName ?? 'this bot'}. Try again.`,
    };
  }
}
