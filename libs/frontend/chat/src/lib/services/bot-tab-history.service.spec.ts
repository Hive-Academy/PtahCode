import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService, VSCodeService } from '@ptah-extension/core';
import { provideSurfaceActiveTesting } from '@ptah-extension/core/testing';
import {
  MODEL_REFRESH_CONTROL,
  TabManagerService,
} from '@ptah-extension/chat-state';
import { SessionManager } from '@ptah-extension/chat-streaming';
import { createEmptyStreamingState } from '@ptah-extension/chat-types';
import {
  SessionId,
  createExecutionChatMessage,
  type FlatStreamEventUnion,
} from '@ptah-extension/shared';
import { BotTabHistoryService } from './bot-tab-history.service';
import { SessionHistoryReplayer } from './chat-store/session-history-replayer.service';
import { SessionLivenessReconcilerService } from './chat-store/session-liveness-reconciler.service';
import { SessionLoaderService } from './chat-store/session-loader.service';
import { StreamViewportController } from './stream-viewport-controller.service';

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

  it('retries on the next activation when the load fails after the user left the tab', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    let fail: (error: Error) => void = () => undefined;
    switchSession.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (fail = reject)),
    );
    open();
    activate(other);
    fail(new Error('no events'));
    for (let i = 0; i < 5; i++) await Promise.resolve();
    TestBed.tick();
    expect(switchSession).toHaveBeenCalledTimes(1);

    activate(TAB);
    expect(switchSession).toHaveBeenCalledTimes(2);
  });

  it('ignores a late failure of a load that started before the tab closed', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation();
    let failOld: (error: Error) => void = () => undefined;
    switchSession.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (failOld = reject)),
    );
    open();
    tabs.forceCloseTab(TAB);
    TestBed.tick();
    open();
    expect(switchSession).toHaveBeenCalledTimes(2);

    failOld(new Error('tab closed'));
    for (let i = 0; i < 5; i++) await Promise.resolve();
    activate(other);
    activate(TAB);

    // A failure mark on the new tab would allow a third load here.
    expect(switchSession).toHaveBeenCalledTimes(2);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('BotTabHistoryService with the real session loader', () => {
  type Reply = { success: boolean; data?: unknown; error?: string };
  interface Deferred {
    readonly promise: Promise<Reply>;
    readonly resolve: (reply: Reply) => void;
    readonly reject: (error: Error) => void;
  }

  let tabs: TabManagerService;
  let rpcCall: jest.Mock;
  /** Replies to use, in order, before the default reply of a method. */
  let queued: Map<string, Promise<Reply>[]>;

  const deferred = (): Deferred => {
    let resolve: Deferred['resolve'] = () => undefined;
    let reject: Deferred['reject'] = () => undefined;
    const promise = new Promise<Reply>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
  const history = (text: string, padding = 0): Reply => {
    const event = (
      id: string,
      eventType: string,
      details: Record<string, unknown> = {},
    ): FlatStreamEventUnion =>
      ({
        id,
        eventType,
        timestamp: 1,
        sessionId: SESSION,
        messageId: 'reply',
        source: 'history',
        ...details,
      }) as FlatStreamEventUnion;
    return {
      success: true,
      data: {
        success: true,
        events: [
          event('start', 'message_start', { role: 'assistant' }),
          event('text', 'text_delta', { blockIndex: 0, delta: text }),
          ...Array.from({ length: padding }, (_, index) =>
            event(`pad-${index}`, 'text_delta', { blockIndex: 0, delta: '.' }),
          ),
          event('end', 'message_complete'),
        ],
      },
    };
  };
  /** Queues the replies of the first and the second load of the bot tab. */
  const queueReplies = (method: string, replies: Promise<Reply>[]): void => {
    // The loader's restored-tab check sends the first `chat:resume` of a new
    // binding, before the load itself does.
    const check =
      method === 'chat:resume' ? [Promise.resolve(history('checked'))] : [];
    queued.set(method, [...check, ...replies]);
  };
  const loads = (): number =>
    rpcCall.mock.calls.filter(([method]) => method === 'session:load').length;
  const tab = () => tabs.tabs().find((candidate) => candidate.id === TAB);
  const shown = (): string => JSON.stringify(tab()?.messages ?? []);
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      TestBed.tick();
    }
  };
  const open = (): void => {
    tabs.openBotTab({
      tabId: TAB,
      sessionId: SESSION,
      bot: {
        botId: 'helper',
        botName: 'Helper',
        workspaceRoot: '/ws',
        conversationId: 'conversation-1',
      },
      title: 'Helper',
    });
    TestBed.tick();
  };
  const close = (): void => {
    tabs.forceCloseTab(TAB);
    TestBed.tick();
  };

  beforeEach(() => {
    localStorage.clear();
    jest.spyOn(console, 'debug').mockImplementation();
    queued = new Map();
    rpcCall = jest.fn(
      (method: string) =>
        queued.get(method)?.shift() ??
        Promise.resolve(
          method === 'chat:resume'
            ? history('stored answer')
            : { success: true, data: {} },
        ),
    );
    TestBed.configureTestingModule({
      providers: [
        provideSurfaceActiveTesting(),
        {
          provide: MODEL_REFRESH_CONTROL,
          useValue: { refreshModels: jest.fn().mockResolvedValue(undefined) },
        },
        { provide: ClaudeRpcService, useValue: { call: rpcCall } },
        {
          provide: VSCodeService,
          useValue: { config: () => ({ workspaceRoot: '/ws' }) },
        },
        {
          provide: StreamViewportController,
          useValue: { requestStreamResync: jest.fn() },
        },
        {
          provide: SessionLivenessReconcilerService,
          useValue: { reconcileTab: jest.fn() },
        },
      ],
    });
    tabs = TestBed.inject(TabManagerService);
    tabs.switchWorkspace('/ws');
    tabs.switchTab(tabs.createTab('other'));
    // The loader exists before the tab opens, as in the running app.
    TestBed.inject(SessionLoaderService);
    TestBed.inject(BotTabHistoryService).start();
    TestBed.tick();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    localStorage.clear();
  });

  it('shows the history again after the tab is closed and opened again', async () => {
    open();
    await settle();
    expect(shown()).toContain('stored answer');
    const before = loads();

    close();
    open();
    expect(shown()).toBe('[]');
    await settle();

    expect(loads()).toBe(before + 1);
    expect(shown()).toContain('stored answer');
    expect(tab()?.status).toBe('loaded');
  });

  it('stops the replay of the closed tab and leaves no session resuming', async () => {
    const sessions = TestBed.inject(SessionManager);
    const next = deferred();
    queueReplies('chat:resume', [
      Promise.resolve(history('old answer', 600)),
      next.promise,
    ]);
    const replayer = TestBed.inject(SessionHistoryReplayer);
    open();
    for (let i = 0; i < 50 && !replayer.isReplaying(TAB); i++) {
      await Promise.resolve();
    }
    expect(replayer.isReplaying(TAB)).toBe(true);

    close();
    expect(sessions.status()).toBe('loaded');
    open();
    await settle();
    expect(shown()).toBe('[]');

    next.resolve(history('new answer'));
    await settle();
    expect(shown()).toContain('new answer');
    expect(shown()).not.toContain('old answer');
    expect(sessions.status()).toBe('loaded');
  });

  it('drops an old transcript that arrives before the new load owns the tab', async () => {
    const oldResume = deferred();
    const newLoad = deferred();
    queueReplies('chat:resume', [oldResume.promise]);
    queueReplies('session:load', [
      Promise.resolve({ success: true, data: {} }),
      newLoad.promise,
    ]);
    open();
    await settle();
    close();
    open();
    await settle();

    oldResume.resolve(history('old answer'));
    await settle();
    expect(shown()).toBe('[]');

    newLoad.resolve({ success: true, data: {} });
    await settle();
    expect(shown()).toContain('stored answer');
  });

  describe.each(['session:load', 'chat:resume'])(
    'when the tab is closed and opened again while %s runs',
    (method) => {
      it.each([
        ['resolves', (old: Deferred) => old.resolve(history('old answer'))],
        ['fails', (old: Deferred) => old.resolve({ success: false })],
        ['rejects', (old: Deferred) => old.reject(new Error('lost'))],
      ] as const)(
        'the new tab loads for itself and the old load, which %s, does not touch it',
        async (_name, finishOld) => {
          const warn = jest.spyOn(console, 'warn').mockImplementation();
          const old = deferred();
          const current = deferred();
          queueReplies(method, [old.promise, current.promise]);
          open();
          await settle();
          close();
          open();
          await settle();
          expect(loads()).toBe(2);
          const status = tab()?.status;

          finishOld(old);
          await settle();
          expect(tab()?.status).toBe(status);
          expect(shown()).toBe('[]');

          current.resolve(history('new answer'));
          await settle();
          expect(tab()?.status).toBe('loaded');
          expect(shown()).toContain(
            method === 'chat:resume' ? 'new answer' : 'stored answer',
          );
          expect(shown()).not.toContain('old answer');
          expect(loads()).toBe(2);
          expect(warn).not.toHaveBeenCalled();
        },
      );
    },
  );
});
