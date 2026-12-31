import { TestBed } from '@angular/core/testing';
import {
  MODEL_REFRESH_CONTROL,
  TabManagerService,
} from '@ptah-extension/chat-state';
import { createEmptyStreamingState } from '@ptah-extension/chat-types';
import { SessionId, createExecutionChatMessage } from '@ptah-extension/shared';
import { BotTabHistoryService } from './bot-tab-history.service';
import { SessionLoaderService } from './chat-store/session-loader.service';

const TAB = '11111111-1111-4111-8111-111111111111';
const SESSION = '22222222-2222-4222-8222-222222222222';

describe('BotTabHistoryService', () => {
  let tabs: TabManagerService;
  let other: string;
  let switchSession: jest.Mock;

  const open = (sessionId: string | null = SESSION, focus = true): void => {
    tabs.openBotTab(
      {
        tabId: TAB,
        sessionId,
        bot: {
          botId: 'helper',
          botName: 'Helper',
          workspaceRoot: '/ws',
          conversationId: 'conversation-1',
        },
        title: 'Helper',
      },
      { focus },
    );
    TestBed.tick();
  };
  const activate = (tabId: string): void => {
    tabs.switchTab(tabId);
    TestBed.tick();
  };

  beforeEach(() => {
    localStorage.clear();
    switchSession = jest.fn().mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        {
          provide: MODEL_REFRESH_CONTROL,
          useValue: { refreshModels: jest.fn().mockResolvedValue(undefined) },
        },
        { provide: SessionLoaderService, useValue: { switchSession } },
      ],
    });
    tabs = TestBed.inject(TabManagerService);
    other = tabs.createTab('other');
    tabs.switchTab(other);
    const service = TestBed.inject(BotTabHistoryService);
    service.start();
    service.start();
    TestBed.tick();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    localStorage.clear();
  });

  it('loads the history once, on the first activation, without activating the session', () => {
    open(SESSION, false);
    expect(switchSession).not.toHaveBeenCalled();

    activate(TAB);
    activate(other);
    activate(TAB);

    expect(switchSession.mock.calls).toEqual([[SESSION, { targetTabId: TAB }]]);
  });

  it('loads the history again when the tab is closed and opened again', async () => {
    open();
    await Promise.resolve();
    expect(switchSession).toHaveBeenCalledTimes(1);

    tabs.forceCloseTab(TAB);
    TestBed.tick();
    open();

    expect(switchSession.mock.calls).toEqual([
      [SESSION, { targetTabId: TAB }],
      [SESSION, { targetTabId: TAB }],
    ]);
  });

  it('skips a bot tab without a session', () => {
    open(null);
    expect(switchSession).not.toHaveBeenCalled();
  });

  it('skips a tab that already shows messages or a live turn', () => {
    open(null);
    tabs.setMessages(TAB, [
      createExecutionChatMessage({ id: 'u1', role: 'user', rawContent: 'hi' }),
    ]);
    tabs.attachSession(TAB, SESSION);
    TestBed.tick();
    expect(switchSession).not.toHaveBeenCalled();

    tabs.setMessages(TAB, []);
    tabs.markStreaming(TAB);
    tabs.markLoaded(TAB);
    TestBed.tick();
    expect(switchSession).not.toHaveBeenCalled();
  });

  it('skips ordinary tabs', () => {
    tabs.attachSession(other, SESSION);
    tabs.markLoaded(other);
    TestBed.tick();
    expect(switchSession).not.toHaveBeenCalled();
  });

  it('retries a failed load on the next activation, not in a loop', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    // The real loader passes through `resuming` and back to `loaded`.
    switchSession.mockImplementationOnce(async () => {
      await Promise.resolve();
      tabs.applyResumingSession(TAB, {
        sessionId: SessionId.from(SESSION),
        name: 'Helper',
        title: 'Helper',
        streamingState: createEmptyStreamingState(),
      });
      TestBed.tick();
      tabs.applyResumeFailure(TAB);
      throw new Error('no events');
    });
    open();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    TestBed.tick();
    expect(switchSession).toHaveBeenCalledTimes(1);

    activate(other);
    activate(TAB);
    expect(switchSession).toHaveBeenCalledTimes(2);
  });
});
