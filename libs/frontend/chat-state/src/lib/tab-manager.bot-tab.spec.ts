import { TestBed } from '@angular/core/testing';
import type { BotTabBinding, TabState } from '@ptah-extension/chat-types';
import { createExecutionChatMessage, MessageId } from '@ptah-extension/shared';
import { MODEL_REFRESH_CONTROL } from './model-refresh-control';
import { TabManagerService, type ClosedTabEvent } from './tab-manager.service';
import { projectTabForPersist, sanitizeRestoredTab } from './tab-persistence';
import { TabWorkspacePartitionService } from './tab-workspace-partition.service';

const WS_A = '/ws/a';
const WS_B = '/ws/b';
const TAB_1 = '11111111-1111-4111-8111-111111111111';
const TAB_2 = '22222222-2222-4222-8222-222222222222';
const SESSION_1 = '33333333-3333-4333-8333-333333333333';
const SESSION_2 = '44444444-4444-4444-8444-444444444444';

const BOT: BotTabBinding = {
  botId: 'helper',
  botName: 'Helper',
  workspaceRoot: WS_A,
  conversationId: 'conversation-1',
};

function userMessage() {
  return createExecutionChatMessage({
    id: MessageId.create(),
    role: 'user',
    rawContent: 'Hello',
  });
}

describe('TabManagerService bot tabs', () => {
  let service: TabManagerService;
  let partition: TabWorkspacePartitionService;
  let closed: ClosedTabEvent[];

  function setup(): void {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: MODEL_REFRESH_CONTROL,
          useValue: { refreshModels: jest.fn().mockResolvedValue(undefined) },
        },
      ],
    });
    service = TestBed.inject(TabManagerService);
    partition = TestBed.inject(TabWorkspacePartitionService);
    service.switchWorkspace(WS_A);
    closed = [];
    service.onTabClosed((event) => closed.push(event));
  }

  function open(
    overrides: Partial<Parameters<TabManagerService['openBotTab']>[0]> = {},
    options?: { focus?: boolean },
  ) {
    return service.openBotTab(
      {
        tabId: TAB_1,
        sessionId: null,
        bot: BOT,
        title: 'Helper',
        ...overrides,
      },
      options,
    );
  }

  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    setup();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.useRealTimers();
    localStorage.clear();
  });

  describe('openBotTab', () => {
    it('creates and focuses an idle tab without a session', () => {
      service.createTab('chat');

      expect(open()).toEqual({ tabId: TAB_1, status: 'created' });

      expect(service.activeTabId()).toBe(TAB_1);
      expect(service.activeTab()).toMatchObject({
        id: TAB_1,
        claudeSessionId: null,
        status: 'loaded',
        title: 'Helper',
        titleOrigin: 'user',
        order: 1,
        messages: [],
        bot: BOT,
      });
      expect(service.activeTab()?.hasLiveSession).toBeFalsy();
    });

    it('binds a known session and indexes it for cross-workspace routing', () => {
      open({ sessionId: SESSION_1 });
      service.switchWorkspace(WS_B);

      expect(
        service.findTabBySessionIdAcrossWorkspaces(SESSION_1),
      ).toMatchObject({ tab: { id: TAB_1 }, workspacePath: WS_A });
    });

    it('leaves the active tab alone when focus is false', () => {
      const chat = service.createTab('chat');

      open({}, { focus: false });

      expect(service.activeTabId()).toBe(chat);
      expect(service.tabs()).toHaveLength(2);
    });

    it('returns and focuses the tab that already has the id', () => {
      open();
      service.createTab('chat');

      expect(open({ title: 'Renamed' })).toEqual({
        tabId: TAB_1,
        status: 'exists',
      });

      expect(service.tabs()).toHaveLength(2);
      expect(service.activeTabId()).toBe(TAB_1);
      expect(service.activeTab()?.title).toBe('Helper');
    });

    it('reuses the tab of the same bot and workspace', () => {
      open();
      service.createTab('chat');

      expect(open({ tabId: TAB_2 })).toEqual({
        tabId: TAB_1,
        status: 'exists',
      });
      expect(service.activeTabId()).toBe(TAB_1);
    });

    it('opens a second tab for the same bot in another workspace', () => {
      open();

      expect(
        open({
          tabId: TAB_2,
          bot: { ...BOT, workspaceRoot: WS_B, conversationId: 'other' },
        }).status,
      ).toBe('created');
    });

    it('finds a tab parked in a background workspace without a switch', () => {
      open();
      service.switchWorkspace(WS_B);
      const chat = service.createTab('chat');

      expect(open()).toEqual({ tabId: TAB_1, status: 'exists' });
      expect(service.activeWorkspacePath).toBe(WS_B);
      expect(service.activeTabId()).toBe(chat);
    });

    it('puts a lost binding back on a tab that has the id', () => {
      const stored = { ...TAB_WITHOUT_BINDING };
      localStorage.setItem(
        partition.getStorageKeyForWorkspace(WS_B),
        JSON.stringify({ version: 2, activeTabId: TAB_2, tabs: [stored] }),
      );
      service.switchWorkspace(WS_B);
      expect(service.activeTab()?.bot).toBeUndefined();

      open({ tabId: TAB_2 });

      expect(service.activeTab()?.bot).toEqual(BOT);
    });
  });

  describe('lookups', () => {
    it('finds by bot and workspace and by conversation', () => {
      open();

      expect(service.findBotTab('helper', WS_A)?.id).toBe(TAB_1);
      expect(service.findBotTab('helper', WS_B)).toBeNull();
      expect(service.findBotTabByConversation('conversation-1')?.id).toBe(
        TAB_1,
      );
      expect(service.findBotTabByConversation('other')).toBeNull();
    });
  });

  describe('rebindBotTab', () => {
    const request = {
      conversationId: BOT.conversationId,
      newTabId: TAB_2,
      newSessionId: SESSION_2,
    };

    it('replaces the active tab in place with an empty one and keeps focus', () => {
      const before = service.createTab('before');
      open({ sessionId: SESSION_1 });
      const after = service.createTab('after');
      service.switchTab(TAB_1);
      service.setMessages(TAB_1, [userMessage()]);
      service.markTabStreaming(TAB_1);
      const signal = service.createAbortController(TAB_1);

      expect(service.rebindBotTab(request)).toBe(true);

      expect(service.tabs().map((tab) => tab.id)).toEqual([
        before,
        TAB_2,
        after,
      ]);
      expect(service.tabs().map((tab) => tab.order)).toEqual([0, 1, 2]);
      expect(service.activeTabId()).toBe(TAB_2);
      expect(service.activeTab()).toMatchObject({
        claudeSessionId: SESSION_2,
        status: 'loaded',
        title: 'Helper',
        messages: [],
        bot: BOT,
      });
      expect(service.isTabStreaming(TAB_1)).toBe(false);
      expect(signal.aborted).toBe(false);
      expect(closed).toEqual([
        {
          tabId: TAB_1,
          sessionId: SESSION_1,
          kind: 'forceClose',
          replacedByTabId: TAB_2,
        },
      ]);
      expect(service.findTabBySessionIdAcrossWorkspaces(SESSION_1)).toBeNull();
    });

    it('does not take focus when the old tab was inactive', () => {
      open();
      const chat = service.createTab('chat');

      service.rebindBotTab({ ...request, newSessionId: null });

      expect(service.activeTabId()).toBe(chat);
      expect(service.tabs()[0]).toMatchObject({
        id: TAB_2,
        claudeSessionId: null,
      });
    });

    it('replaces a tab in a background workspace and keeps its place', () => {
      service.createTab('before');
      open({ sessionId: SESSION_1 });
      service.createTab('after');
      service.switchTab(TAB_1);
      service.switchWorkspace(WS_B);

      expect(service.rebindBotTab(request)).toBe(true);

      expect(service.tabs()).toHaveLength(0);
      expect(
        service.findTabBySessionIdAcrossWorkspaces(SESSION_2),
      ).toMatchObject({ tab: { id: TAB_2 }, workspacePath: WS_A });
      service.switchWorkspace(WS_A);
      expect(service.tabs()).toHaveLength(3);
      expect(service.tabs()[1].id).toBe(TAB_2);
      expect(service.activeTabId()).toBe(TAB_2);
    });

    it('does nothing when no tab shows the conversation', () => {
      service.createTab('chat');
      const before = service.tabs();

      expect(service.rebindBotTab(request)).toBe(false);
      expect(service.tabs()).toBe(before);
    });

    it.each([SESSION_1, SESSION_2, null])(
      'keeps the transcript when the tab id is unchanged (session %s)',
      (newSessionId) => {
        open({ sessionId: SESSION_1 });
        service.setMessages(TAB_1, [userMessage()]);
        const before = service.tabs();

        expect(
          service.rebindBotTab({ ...request, newTabId: TAB_1, newSessionId }),
        ).toBe(false);
        expect(service.tabs()).toBe(before);
        expect(closed).toEqual([]);
      },
    );
  });

  describe('persistence', () => {
    it('restores the binding from storage without a live session', () => {
      open({ sessionId: SESSION_1 });
      service.markStreaming(TAB_1);
      service.flushPendingSave();

      TestBed.resetTestingModule();
      setup();

      expect(service.activeTab()).toMatchObject({
        id: TAB_1,
        claudeSessionId: SESSION_1,
        status: 'loaded',
        hasLiveSession: false,
        bot: BOT,
      });
      expect(service.findBotTab('helper', WS_A)?.id).toBe(TAB_1);
    });

    it.each([
      ['a string', 'helper'],
      ['null', null],
      ['a missing field', { ...BOT, conversationId: undefined }],
      ['an empty field', { ...BOT, botId: '' }],
      ['a wrong field type', { ...BOT, workspaceRoot: 7 }],
    ])('drops a binding that is %s', (_name, bot) => {
      const stored = {
        ...TAB_WITHOUT_BINDING,
        hasLiveSession: true,
        bot,
      } as unknown as TabState;

      const restored = sanitizeRestoredTab(stored);

      expect(restored.bot).toBeUndefined();
      expect(restored.hasLiveSession).toBe(true);
    });

    it('keeps only the known fields of a stored binding', () => {
      const stored = {
        ...TAB_WITHOUT_BINDING,
        bot: { ...BOT, extra: 'x' },
      } as unknown as TabState;

      expect(sanitizeRestoredTab(projectTabForPersist(stored)).bot).toEqual(
        BOT,
      );
    });
  });

  it('ignores a reset to a fresh chat', () => {
    open({ sessionId: SESSION_1 });
    service.setMessages(TAB_1, [userMessage()]);

    service.resetTabToFresh(TAB_1);

    const tab = service.tabs()[0];
    expect(tab.bot).toEqual(BOT);
    expect(tab.claudeSessionId).toBe(SESSION_1);
    expect(tab.messages).toHaveLength(1);
    expect(closed).toEqual([]);
  });
});

const TAB_WITHOUT_BINDING = {
  id: TAB_2,
  claudeSessionId: null,
  name: 'Helper',
  title: 'Helper',
  order: 0,
  status: 'loaded',
  isDirty: false,
  lastActivityAt: 0,
  messages: [],
  streamingState: null,
};
