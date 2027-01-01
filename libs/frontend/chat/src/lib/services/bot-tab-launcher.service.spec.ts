import { TestBed } from '@angular/core/testing';
import {
  BotTabStateStore,
  MODEL_REFRESH_CONTROL,
  TabManagerService,
} from '@ptah-extension/chat-state';
import {
  AppStateManager,
  ClaudeRpcService,
  ElectronLayoutService,
  RpcResult,
  SurfaceRouterService,
  type FolderActivation,
} from '@ptah-extension/core';
import type { BotConversation } from '@ptah-extension/shared';
import { ActionBannerService } from './action-banner.service';
import { BotTabLauncherService } from './bot-tab-launcher.service';
import { BotTabSyncService } from './bot-tab-sync.service';

const WS_A = '/ws/a';
const WS_B = '/ws/b';
const TAB_1 = '11111111-1111-4111-8111-111111111111';
const TAB_2 = '22222222-2222-4222-8222-222222222222';
const BOT_ID = '55555555-5555-4555-8555-555555555555';
const CONVERSATION_ID = '66666666-6666-4666-8666-666666666666';
const REQUEST = { botId: BOT_ID, botName: 'Helper', workspaceRoot: WS_A };

function conversation(tabId: string): BotConversation {
  return {
    id: CONVERSATION_ID,
    botId: BOT_ID,
    botName: 'Helper',
    workspaceRoot: WS_A,
    phase: 'idle',
    currentRevision: 1,
    activeRun: null,
    queued: [],
    activeLink: {
      id: '77777777-7777-4777-8777-777777777777',
      ordinal: 0,
      tabId,
      sessionId: null,
      state: 'active',
      predecessorId: null,
      successorId: null,
      failure: null,
      createdAt: 1,
      endedAt: null,
    },
    rolloverPrompt: null,
    lastRolloverFailure: null,
    botState: 'enabled',
  };
}

describe('BotTabLauncherService', () => {
  const call = jest.fn();
  const showError = jest.fn();
  const requestCanvasTab = jest.fn(async () => true);
  const navigateToSurface = jest.fn();
  const activateFolder = jest.fn<Promise<FolderActivation>, [string]>();
  let tabs: TabManagerService;
  let launcher: BotTabLauncherService;

  const hostOpens = (tabId: string) =>
    call.mockResolvedValue(
      new RpcResult(true, { conversation: conversation(tabId), tabId }),
    );

  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    jest.clearAllMocks();
    navigateToSurface.mockResolvedValue('navigated');
    hostOpens(TAB_1);
    TestBed.configureTestingModule({
      providers: [
        {
          provide: MODEL_REFRESH_CONTROL,
          useValue: { refreshModels: jest.fn(async () => undefined) },
        },
        { provide: ClaudeRpcService, useValue: { call } },
        { provide: AppStateManager, useValue: { requestCanvasTab } },
        { provide: SurfaceRouterService, useValue: { navigateToSurface } },
        { provide: ActionBannerService, useValue: { showError } },
        { provide: ElectronLayoutService, useValue: { activateFolder } },
      ],
    });
    tabs = TestBed.inject(TabManagerService);
    tabs.switchWorkspace(WS_A);
    launcher = TestBed.inject(BotTabLauncherService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.useRealTimers();
    localStorage.clear();
  });

  it('opens a focused bot tab with its snapshot and canvas tile', async () => {
    await expect(launcher.open(REQUEST)).resolves.toEqual({
      ok: true,
      tabId: TAB_1,
    });

    expect(call).toHaveBeenCalledWith('bots:open', {
      botId: BOT_ID,
      workspaceRoot: WS_A,
    });
    expect(navigateToSurface).toHaveBeenCalledWith('chat');
    expect(activateFolder).not.toHaveBeenCalled();
    expect(tabs.activeTab()).toMatchObject({
      id: TAB_1,
      title: 'Helper',
      bot: {
        botId: BOT_ID,
        botName: 'Helper',
        workspaceRoot: WS_A,
        conversationId: CONVERSATION_ID,
      },
    });
    expect(TestBed.inject(BotTabStateStore).get(CONVERSATION_ID)()?.id).toBe(
      CONVERSATION_ID,
    );
    expect(requestCanvasTab).toHaveBeenCalledWith(TAB_1, WS_A, 'Helper', true);
  });

  it('moves a tab with stale ids instead of opening a second one', async () => {
    await launcher.open(REQUEST);
    tabs.createTab('chat');
    hostOpens(TAB_2);

    await expect(launcher.open(REQUEST)).resolves.toEqual({
      ok: true,
      tabId: TAB_2,
    });
    expect(tabs.tabs()).toHaveLength(2);
    expect(tabs.activeTabId()).toBe(TAB_2);
  });

  it('uses the ids of a rollover that lands while the page opens', async () => {
    navigateToSurface.mockImplementation(async () => {
      TestBed.inject(BotTabSyncService).apply(conversation(TAB_2));
      return 'navigated';
    });

    await expect(launcher.open(REQUEST)).resolves.toEqual({
      ok: true,
      tabId: TAB_2,
    });
  });

  it('shows the workspace of the bot before it creates the tab', async () => {
    tabs.switchWorkspace(WS_B);
    activateFolder.mockImplementation(async (path) => {
      tabs.switchWorkspace(path);
      return { kind: 'active', path };
    });

    await expect(launcher.open(REQUEST)).resolves.toMatchObject({ ok: true });

    expect(activateFolder).toHaveBeenCalledWith(WS_A, expect.any(Function));
    expect(tabs.findTabByIdAcrossWorkspaces(TAB_1)?.workspacePath).toBe(WS_A);
    expect(requestCanvasTab).toHaveBeenCalledWith(TAB_1, WS_A, 'Helper', true);
  });

  it.each(['success', 'refusal', 'exception'])(
    'ignores a late bots:open %s after a workspace change',
    async (outcome) => {
      if (outcome === 'refusal') {
        call.mockResolvedValueOnce(
          new RpcResult(false, undefined, 'unavailable', 'BOT_DISABLED'),
        );
      } else if (outcome === 'exception') {
        call.mockRejectedValueOnce(new Error('unavailable'));
      }
      const opening = launcher.openFromChat(BOT_ID);
      tabs.switchWorkspace(WS_B);
      await opening;

      expect(tabs.activeWorkspacePath).toBe(WS_B);
      expect(activateFolder).not.toHaveBeenCalled();
      expect(navigateToSurface).not.toHaveBeenCalled();
      expect(requestCanvasTab).not.toHaveBeenCalled();
      expect(tabs.findTabByIdAcrossWorkspaces(TAB_1)).toBeNull();
      expect(showError).not.toHaveBeenCalled();
    },
  );

  it('opens nothing when the workspace switch fails', async () => {
    tabs.switchWorkspace(WS_B);
    activateFolder.mockResolvedValue({ kind: 'superseded' });

    await expect(launcher.open(REQUEST)).resolves.toEqual({
      ok: false,
      message: "Could not switch to this bot's workspace. Try again.",
    });
    expect(navigateToSurface).not.toHaveBeenCalled();
    expect(tabs.tabs()).toHaveLength(0);
  });

  describe('when the user switches the workspace while the page opens', () => {
    beforeEach(() => {
      navigateToSurface.mockImplementation(async () => {
        tabs.switchWorkspace(WS_B);
        return 'navigated';
      });
    });

    it('opens no tab and no tile', async () => {
      await expect(launcher.open(REQUEST)).resolves.toEqual({
        ok: false,
        superseded: true,
        message: 'The workspace changed while the bot was opening. Try again.',
      });

      expect(tabs.activeWorkspacePath).toBe(WS_B);
      expect(tabs.tabs()).toHaveLength(0);
      expect(tabs.findTabByIdAcrossWorkspaces(TAB_1)).toBeNull();
      expect(requestCanvasTab).not.toHaveBeenCalled();
    });

    it('does not report success for a tab that is already open', async () => {
      navigateToSurface.mockResolvedValueOnce('navigated');
      await launcher.open(REQUEST);
      requestCanvasTab.mockClear();

      await expect(launcher.open(REQUEST)).resolves.toMatchObject({
        ok: false,
        superseded: true,
      });
      expect(tabs.findTabByIdAcrossWorkspaces(TAB_1)?.workspacePath).toBe(WS_A);
      expect(requestCanvasTab).not.toHaveBeenCalled();
    });

    it('shows no error for a chat link', async () => {
      await launcher.openFromChat(BOT_ID);
      expect(tabs.findTabByIdAcrossWorkspaces(TAB_1)).toBeNull();
      expect(showError).not.toHaveBeenCalled();
    });
  });

  it('accepts another spelling of the shown workspace path', async () => {
    await expect(
      launcher.open({ ...REQUEST, workspaceRoot: `${WS_A}/` }),
    ).resolves.toEqual({ ok: true, tabId: TAB_1 });
    expect(activateFolder).not.toHaveBeenCalled();
  });

  it('reports a tab that sits in the tab set of another workspace', async () => {
    tabs.switchWorkspace(WS_B);
    tabs.openBotTab({
      tabId: TAB_1,
      sessionId: null,
      title: 'Helper',
      bot: {
        botId: BOT_ID,
        botName: 'Helper',
        workspaceRoot: WS_A,
        conversationId: CONVERSATION_ID,
      },
    });
    tabs.switchWorkspace(WS_A);

    await expect(launcher.open(REQUEST)).resolves.toEqual({
      ok: false,
      message:
        'The tab of this bot is open in another workspace. Close it there, then try again.',
    });
    expect(requestCanvasTab).not.toHaveBeenCalled();
  });

  it('opens nothing when the navigation is cancelled', async () => {
    navigateToSurface.mockResolvedValue('cancelled');

    await expect(launcher.open(REQUEST)).resolves.toMatchObject({ ok: false });
    expect(tabs.tabs()).toHaveLength(0);
  });

  it.each([
    ['BOT_DISABLED', 'This bot is disabled. Enable it on the Bots page first.'],
    [
      'BOT_ARCHIVED',
      'This bot is archived. Restore it on the Bots page first.',
    ],
    ['BOT_NOT_FOUND', 'This bot no longer exists.'],
    [undefined, 'Could not open Helper. Try again.'],
  ] as const)('explains the %s refusal', async (code, message) => {
    call.mockResolvedValue(new RpcResult(false, undefined, 'raw text', code));

    await expect(launcher.open(REQUEST)).resolves.toEqual({
      ok: false,
      message,
    });
    expect(navigateToSurface).not.toHaveBeenCalled();
  });

  it('turns a thrown error into a message', async () => {
    call.mockRejectedValue(new Error('raw text'));

    await expect(launcher.open(REQUEST)).resolves.toEqual({
      ok: false,
      message: 'Could not open Helper. Try again.',
    });
  });

  it('opens a chat link in the shown workspace and reports only a failure', async () => {
    await launcher.openFromChat(BOT_ID);
    expect(tabs.activeTabId()).toBe(TAB_1);
    expect(showError).not.toHaveBeenCalled();

    call.mockResolvedValue(
      new RpcResult(false, undefined, 'raw text', 'BOT_NOT_FOUND'),
    );
    await launcher.openFromChat(BOT_ID);
    expect(showError).toHaveBeenCalledWith('This bot no longer exists.');
  });

  it('asks for a workspace when none is open', async () => {
    await expect(
      launcher.open({ ...REQUEST, workspaceRoot: null }),
    ).resolves.toEqual({
      ok: false,
      message: 'Open a workspace before you talk to a bot.',
    });
    expect(call).not.toHaveBeenCalled();
  });
});
