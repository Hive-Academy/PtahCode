import { TestBed } from '@angular/core/testing';
import {
  BotTabStateStore,
  MODEL_REFRESH_CONTROL,
  TabManagerService,
} from '@ptah-extension/chat-state';
import {
  AppStateManager,
  ClaudeRpcService,
  LoggingService,
  RpcResult,
} from '@ptah-extension/core';
import type { BotConversation, RpcUserErrorCode } from '@ptah-extension/shared';
import { BotTabSyncService } from './bot-tab-sync.service';
import { ComposerDraftStore } from './composer-draft.store';

const WS_A = '/ws/a';
const WS_B = '/ws/b';
const TAB_1 = '11111111-1111-4111-8111-111111111111';
const TAB_2 = '22222222-2222-4222-8222-222222222222';
const SESSION_1 = '33333333-3333-4333-8333-333333333333';
const SESSION_2 = '44444444-4444-4444-8444-444444444444';
const BOT_ID = '55555555-5555-4555-8555-555555555555';
const CONVERSATION_ID = '66666666-6666-4666-8666-666666666666';

function conversation(
  tabId: string,
  sessionId: string | null = null,
  overrides: Partial<BotConversation> = {},
): BotConversation {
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
      sessionId,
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
    ...overrides,
  };
}

function success(value: BotConversation) {
  return new RpcResult(true, {
    conversation: value,
    tabId: value.activeLink?.tabId ?? '',
  });
}

function failure(code?: RpcUserErrorCode) {
  return new RpcResult(false, undefined, 'refused', code);
}

describe('BotTabSyncService', () => {
  const call = jest.fn();
  const requestCanvasTab = jest.fn(async () => true);
  let tabs: TabManagerService;
  let store: BotTabStateStore;
  let drafts: ComposerDraftStore;
  let sync: BotTabSyncService;

  const openTab = (sessionId: string | null = null) =>
    tabs.openBotTab({
      tabId: TAB_1,
      sessionId,
      title: 'Helper',
      bot: {
        botId: BOT_ID,
        botName: 'Helper',
        workspaceRoot: WS_A,
        conversationId: CONVERSATION_ID,
      },
    });
  const snapshot = () => store.get(CONVERSATION_ID)();
  const settle = async () => {
    TestBed.tick();
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };

  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    call.mockReset();
    requestCanvasTab.mockClear();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: MODEL_REFRESH_CONTROL,
          useValue: { refreshModels: jest.fn(async () => undefined) },
        },
        { provide: ClaudeRpcService, useValue: { call } },
        { provide: AppStateManager, useValue: { requestCanvasTab } },
      ],
    });
    tabs = TestBed.inject(TabManagerService);
    tabs.switchWorkspace(WS_A);
    store = TestBed.inject(BotTabStateStore);
    drafts = TestBed.inject(ComposerDraftStore);
    sync = TestBed.inject(BotTabSyncService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.useRealTimers();
    localStorage.clear();
  });

  describe('apply', () => {
    it('only stores the snapshot when no tab shows the conversation', () => {
      sync.apply(conversation(TAB_2));

      expect(snapshot()?.activeLink?.tabId).toBe(TAB_2);
      expect(tabs.tabs()).toHaveLength(0);
      expect(requestCanvasTab).not.toHaveBeenCalled();
    });

    it('keeps the tab when its id is still the active one', () => {
      openTab();
      sync.apply(conversation(TAB_1, SESSION_1, { phase: 'working' }));

      expect(tabs.tabs().map((tab) => tab.id)).toEqual([TAB_1]);
      expect(snapshot()?.phase).toBe('working');
      expect(requestCanvasTab).not.toHaveBeenCalled();
    });

    it('replaces the tab after a rollover and keeps focus and the draft', () => {
      openTab(SESSION_1);
      const draft = { text: 'unsent', files: [], images: [] };
      drafts.save(TAB_1, draft);

      sync.apply(conversation(TAB_2, SESSION_2));

      expect(tabs.activeTab()).toMatchObject({
        id: TAB_2,
        claudeSessionId: SESSION_2,
      });
      expect(drafts.get(TAB_1)).toBeUndefined();
      expect(drafts.get(TAB_2)).toEqual(draft);
      expect(requestCanvasTab).toHaveBeenCalledWith(
        TAB_2,
        WS_A,
        'Helper',
        true,
      );
    });

    it('gives an unbound tab the session of a pushed snapshot', () => {
      openTab();

      sync.apply(conversation(TAB_1, SESSION_1, { phase: 'working' }));

      expect(tabs.activeTab()).toMatchObject({
        id: TAB_1,
        claudeSessionId: SESSION_1,
      });
    });

    it('does not carry a draft that is being sent', () => {
      openTab(SESSION_1);
      const draft = { text: '/rollover', files: [], images: [] };
      drafts.save(TAB_1, draft);
      store.beginSubmit(TAB_1, draft);

      sync.apply(conversation(TAB_2, SESSION_2));

      expect(tabs.activeTabId()).toBe(TAB_2);
      expect(drafts.get(TAB_2)).toBeUndefined();
    });

    it('keeps the tab and logs a warning when the new tab id is in use', () => {
      openTab(SESSION_1);
      tabs.openBotTab({
        tabId: TAB_2,
        sessionId: null,
        title: 'Other',
        bot: {
          botId: 'other',
          botName: 'Other',
          workspaceRoot: WS_A,
          conversationId: 'other-conversation',
        },
      });
      const warn = jest
        .spyOn(TestBed.inject(LoggingService), 'warn')
        .mockImplementation(() => undefined);

      sync.apply(conversation(TAB_2, SESSION_2));

      expect(tabs.tabs().map((tab) => tab.id)).toEqual([TAB_1, TAB_2]);
      expect(store.isRebound(CONVERSATION_ID)).toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        'BotTabSync',
        expect.stringContaining('already in use'),
        {
          conversationId: CONVERSATION_ID,
          tabId: TAB_1,
          newTabId: TAB_2,
        },
      );
    });

    it('marks only a replaced tab as moved to a new session', () => {
      openTab(SESSION_1);
      sync.apply(conversation(TAB_1, SESSION_1));
      expect(store.isRebound(CONVERSATION_ID)).toBe(false);
      sync.apply(conversation(TAB_2, SESSION_2));
      expect(store.isRebound(CONVERSATION_ID)).toBe(true);
    });

    it('forgets the state of a conversation when its tab closes', async () => {
      openTab();
      sync.apply(conversation(TAB_1));
      tabs.createTab('chat');
      await tabs.closeTab(TAB_1);
      expect(snapshot()).toBeNull();
    });

    it('does not take focus from another tab', () => {
      openTab();
      tabs.createTab('chat');

      sync.apply(conversation(TAB_2));

      expect(requestCanvasTab).toHaveBeenCalledWith(
        TAB_2,
        WS_A,
        'Helper',
        false,
      );
    });

    it('tiles a tab replaced in the background once its workspace is shown', async () => {
      openTab();
      tabs.switchWorkspace(WS_B);
      sync.start();
      await settle();

      sync.apply(conversation(TAB_2));
      expect(requestCanvasTab).not.toHaveBeenCalled();

      call.mockResolvedValue(failure());
      tabs.switchWorkspace(WS_A);
      await settle();
      expect(requestCanvasTab).toHaveBeenCalledWith(
        TAB_2,
        WS_A,
        'Helper',
        true,
      );
    });
  });

  describe('restore', () => {
    it('refreshes each bot tab once and ignores ordinary tabs', async () => {
      openTab();
      tabs.createTab('chat');
      call.mockResolvedValue(success(conversation(TAB_1)));

      sync.start();
      sync.start();
      await settle();
      tabs.switchWorkspace(WS_B);
      await settle();
      tabs.switchWorkspace(WS_A);
      await settle();

      expect(call).toHaveBeenCalledTimes(1);
      expect(call).toHaveBeenCalledWith('bots:open', {
        botId: BOT_ID,
        workspaceRoot: WS_A,
      });
      expect(snapshot()?.botState).toBe('enabled');
    });

    it('moves the tab to the ids of a newer session', async () => {
      openTab(SESSION_1);
      call.mockResolvedValue(success(conversation(TAB_2, SESSION_2)));

      sync.start();
      await settle();

      expect(tabs.tabs()).toHaveLength(1);
      expect(tabs.activeTab()?.claudeSessionId).toBe(SESSION_2);
    });

    it('fills in a session id that the saved tab lacks', async () => {
      openTab();
      call.mockResolvedValue(success(conversation(TAB_1, SESSION_1)));

      sync.start();
      await settle();

      expect(tabs.activeTab()).toMatchObject({
        id: TAB_1,
        claudeSessionId: SESSION_1,
      });
    });

    it('ignores a reply that is older than a push', async () => {
      openTab(SESSION_1);
      let reply: (value: unknown) => void = () => undefined;
      call.mockReturnValue(new Promise((done) => (reply = done)));
      sync.start();
      await settle();

      sync.apply(conversation(TAB_2, SESSION_2, { phase: 'working' }));
      reply(success(conversation(TAB_1, SESSION_1)));
      await settle();

      expect(tabs.activeTabId()).toBe(TAB_2);
      expect(snapshot()?.phase).toBe('working');
    });

    it.each([
      ['BOT_NOT_FOUND', 'deleted'],
      ['BOT_ARCHIVED', 'archived'],
      ['BOT_DISABLED', 'disabled'],
    ] as const)(
      'keeps the tab and marks the bot unavailable on %s',
      async (code, reason) => {
        openTab();
        call.mockResolvedValue(failure(code));

        sync.start();
        await settle();

        expect(tabs.tabs()).toHaveLength(1);
        expect(store.unavailability(tabs.activeTab())).toBe(reason);
      },
    );

    it('asks again on the next workspace switch after another failure', async () => {
      openTab();
      call.mockRejectedValueOnce(new Error('host is starting'));
      sync.start();
      await settle();
      expect(snapshot()).toBeNull();

      call.mockResolvedValue(success(conversation(TAB_1)));
      tabs.switchWorkspace(WS_B);
      await settle();
      tabs.switchWorkspace(WS_A);
      await settle();

      expect(call).toHaveBeenCalledTimes(2);
      expect(snapshot()?.id).toBe(CONVERSATION_ID);
    });
  });

  describe('refreshConversation', () => {
    it('moves a tab to the next session even after the tab was refreshed before', async () => {
      openTab(SESSION_1);
      call.mockResolvedValue(success(conversation(TAB_1, SESSION_1)));
      sync.start();
      await settle();
      call.mockClear();
      call.mockResolvedValue(success(conversation(TAB_2, SESSION_2)));

      await sync.refreshConversation(CONVERSATION_ID);

      expect(call).toHaveBeenCalledTimes(1);
      expect(tabs.activeTabId()).toBe(TAB_2);
      expect(tabs.activeTab()?.claudeSessionId).toBe(SESSION_2);
    });

    it('ignores a reply that is older than a push', async () => {
      openTab(SESSION_1);
      let reply: (value: unknown) => void = () => undefined;
      call.mockReturnValue(new Promise((done) => (reply = done)));

      const refreshing = sync.refreshConversation(CONVERSATION_ID);
      sync.apply(conversation(TAB_2, SESSION_2, { phase: 'working' }));
      reply(success(conversation(TAB_1, SESSION_1)));
      await refreshing;

      expect(tabs.activeTabId()).toBe(TAB_2);
      expect(snapshot()?.phase).toBe('working');
    });

    it('does nothing when no tab shows the conversation', async () => {
      await sync.refreshConversation(CONVERSATION_ID);

      expect(call).not.toHaveBeenCalled();
    });
  });

  describe('applyBotChange', () => {
    it.each(['deleted', 'archived'] as const)(
      'marks a %s bot in a background workspace and keeps its snapshot',
      (state) => {
        openTab();
        sync.apply(conversation(TAB_1, SESSION_1));
        tabs.switchWorkspace(WS_B);

        sync.applyBotChange({ botId: BOT_ID, state });

        expect(
          store.unavailability(tabs.findBotTabByConversation(CONVERSATION_ID)),
        ).toBe(state);
        expect(snapshot()?.activeLink?.sessionId).toBe(SESSION_1);
      },
    );

    it('reads the host again only when the state differs', async () => {
      openTab();
      sync.apply(conversation(TAB_1));
      call.mockResolvedValue(
        success(conversation(TAB_1, null, { botState: 'disabled' })),
      );

      sync.applyBotChange({ botId: BOT_ID, state: 'enabled' });
      expect(call).not.toHaveBeenCalled();

      sync.applyBotChange({ botId: BOT_ID, state: 'disabled' });
      await settle();
      expect(snapshot()?.botState).toBe('disabled');
    });

    it('ignores a bot without an open tab', () => {
      sync.applyBotChange({ botId: BOT_ID, state: 'deleted' });
      expect(snapshot()).toBeNull();
    });
  });
});
