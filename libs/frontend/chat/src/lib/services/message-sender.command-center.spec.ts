import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import {
  AuthStateService,
  ClaudeRpcService,
  EffortStateService,
  ModelStateService,
  PtahCliStateService,
  VSCodeService,
} from '@ptah-extension/core';
import {
  CommandCenterSendLockService,
  COMMAND_CENTER_PERSONA,
  COMMAND_CENTER_ORCHESTRATOR_RULES,
  ConversationRegistry,
  QueuedFollowUpStore,
  TabManagerService,
  TabSessionBinding,
} from '@ptah-extension/chat-state';
import { ComposerRestoreService } from './composer-restore.service';
import {
  SessionManager,
  StreamingHandlerService,
} from '@ptah-extension/chat-streaming';
import { FollowUpQueueService } from './chat-store/follow-up-queue.service';
import { MessageValidationService } from './message-validation.service';
import { MessageSenderService } from './message-sender.service';
import { StreamViewportController } from './stream-viewport-controller.service';
import { UltracodeStateService } from './ultracode-state.service';

import { SessionId } from '@ptah-extension/shared';

describe('Command Center sender', () => {
  const delegated =
    COMMAND_CENTER_PERSONA + '\n\n' + COMMAND_CENTER_ORCHESTRATOR_RULES;
  const setHint = jest.fn();
  const setPending = jest.fn();
  let pending: boolean | undefined;
  let enforced: boolean | undefined;
  const marked = {
    id: 'root',
    claudeSessionId: 'sdk',
    status: 'loaded',
    name: 'Root',
    messages: [],
    commandCenterOrigin: { workspaceId: '/repo', createdAt: 1, version: 1 },
  };
  const plain = {
    ...marked,
    id: 'plain',
    claudeSessionId: 'other',
    commandCenterOrigin: undefined,
  };
  const markedNew = { ...marked, id: 'new-root', claudeSessionId: null };
  const plainNew = { ...plain, id: 'new-plain', claudeSessionId: null };
  const hands = { ...marked, id: 'hands', commandCenterHandsOn: true };
  const tabs = [
    marked,
    plain,
    markedNew,
    plainNew,
    hands,
    { ...markedNew, id: 'hands-new', commandCenterHandsOn: true },
  ];
  const tabsSignal = signal(tabs);
  const call = jest.fn((method: string, _params: object) =>
    Promise.resolve(
      method === 'session:validate'
        ? { success: true, data: { exists: true } }
        : {
            success: true,
            data: {
              success: true,
              sessionRoleEnforced: enforced,
              sessionRolePending: pending,
            },
          },
    ),
  );
  let sender: MessageSenderService;
  let lock: CommandCenterSendLockService;

  beforeEach(() => {
    markedNew.claudeSessionId = null;
    markedNew.messages = [];
    tabsSignal.set([...tabs]);
    call.mockClear();
    setHint.mockClear();
    setPending.mockClear();
    pending = undefined;
    enforced = undefined;
    TestBed.configureTestingModule({
      providers: [
        MessageSenderService,
        CommandCenterSendLockService,
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: VSCodeService,
          useValue: { config: () => ({ workspaceRoot: '/repo' }) },
        },
        {
          provide: TabManagerService,
          useValue: {
            tabs: tabsSignal.asReadonly(),
            backgroundTabsRevision: signal(0),
            streamingTabIds: signal(new Set<string>()),
            removedWorkspace$: signal(null),
            isTabStreaming: () => false,
            findBackgroundTabsBySessionId: () => [],
            onTabClosed: () => () => undefined,
            setCommandCenterRoleUnenforced: setHint,
            setCommandCenterRolePending: setPending,
            activeTabId: () => 'root',
            activeTab: () => marked,
            activeWorkspacePath: '/repo',
            findTabByIdAcrossWorkspaces: (id: string) => ({
              tab: tabsSignal().find((t) => t.id === id),
              workspacePath: '/repo',
            }),
            createAbortController: () => new AbortController().signal,
            getAbortSignal: () => undefined,
            setMessages: jest.fn(),
            markResuming: jest.fn(),
            markStreaming: jest.fn(),
            markLoaded: jest.fn(),
            markTabIdle: jest.fn(),
            markTabStreaming: jest.fn(),
            applyNewConversationStreaming: jest.fn(),
            appendUserMessageAndResetStreaming: jest.fn(),
            consumeFirstMessagePreamble: () => undefined,
          },
        },
        {
          provide: SessionManager,
          useValue: {
            setStatus: jest.fn(),
            clearNodeMaps: jest.fn(),
            setSessionId: jest.fn(),
            failSession: jest.fn(),
          },
        },
        {
          provide: StreamingHandlerService,
          useValue: { recordUserPromptBoundary: jest.fn() },
        },
        {
          provide: MessageValidationService,
          useValue: {
            validate: () => ({ valid: true }),
            sanitize: (s: string) => s,
          },
        },
        {
          provide: ModelStateService,
          useValue: {
            currentModel: () => 'model',
            availableModels: () => [{ id: 'model', isSelected: true }],
          },
        },
        {
          provide: EffortStateService,
          useValue: { currentEffort: () => undefined },
        },
        {
          provide: PtahCliStateService,
          useValue: { selectedAgentId: () => null },
        },
        {
          provide: StreamViewportController,
          useValue: { tierFor: () => 'focused' },
        },
        {
          provide: AuthStateService,
          useValue: {
            flagAuthRequired: jest.fn(),
            activeProviderId: signal('anthropic'),
          },
        },
        {
          provide: UltracodeStateService,
          useValue: { applyKeyword: (s: string) => s },
        },
        { provide: ConversationRegistry, useValue: {} },
        { provide: TabSessionBinding, useValue: {} },
      ],
    });
    sender = TestBed.inject(MessageSenderService);
    TestBed.inject(FollowUpQueueService);
    lock = TestBed.inject(CommandCenterSendLockService);
  });

  afterEach(() => TestBed.resetTestingModule());

  it('rejects direct sends during a lock, then permits the owner', async () => {
    lock.engage('root', 'sdk', 'owner');
    expect((await sender.send('blocked', { tabId: 'root' })).success).toBe(
      false,
    );
    expect(call).not.toHaveBeenCalled();
    await sender.send('allowed', { tabId: 'root', ownerToken: 'owner' });
    expect(call).toHaveBeenCalledWith(
      'chat:continue',
      expect.objectContaining({
        systemPrompt: delegated,
        sessionRole: 'command-center',
      }),
      expect.anything(),
    );
  });

  it('adds persona on a restored marked tab and omits the key on another tab', async () => {
    await sender.send('root text', { tabId: 'root' });
    await sender.send('plain text', { tabId: 'plain' });
    const params = call.mock.calls
      .filter(([method]) => method === 'chat:continue')
      .map(([, p]) => p);
    expect(params[0]).toEqual(
      expect.objectContaining({
        systemPrompt: delegated,
        sessionRole: 'command-center',
      }),
    );
    expect(params[1]).not.toHaveProperty('systemPrompt');
  });

  it('uses the same persona on the first start of a marked tab', async () => {
    await sender.send('new objective', { tabId: 'new-root' });
    const start = call.mock.calls.find(([method]) => method === 'chat:start');
    expect(start?.[1]).toEqual(
      expect.objectContaining({
        sessionRole: 'command-center',
        options: expect.objectContaining({
          systemPrompt: delegated,
        }),
      }),
    );
  });

  const context =
    '<COMMAND_CENTER_STATUS_CONTEXT>\nroot:root | running | 3s\n</COMMAND_CENTER_STATUS_CONTEXT>';
  const continueParams = () =>
    call.mock.calls
      .filter(([method]) => method === 'chat:continue')
      .map(([, p]) => p as { prompt: string; systemPrompt?: string });

  const reminder = `\n\n<system-reminder>\n${context}\n</system-reminder>`;
  const queue = (tabId: string) =>
    sender.submitQueuedFollowUp({
      content: 'Status',
      tabId,
      sessionId: SessionId.from('00000000-0000-4000-8000-000000000001'),
      clientMessageId: 'queued',
      options: { commandCenterStatusContext: context },
    });

  it('sends the role and status context on a queued turn', async () => {
    await queue('root');
    expect(continueParams()[0]).toMatchObject({
      sessionRole: 'command-center',
      systemPrompt: delegated,
      prompt: 'Status' + reminder,
    });
  });

  it.each([
    ['plain', 'new-plain'],
    ['hands', 'hands-new'],
  ])('omits the role across all sends for %s', async (tabId, fresh) => {
    await sender.send('Start', { tabId: fresh });
    await sender.send('Continue', { tabId });
    await queue(tabId);
    const messages = call.mock.calls.filter(([method]) =>
      method.startsWith('chat:'),
    );
    expect(messages).toHaveLength(3);
    for (const [, params] of messages)
      expect(params).not.toHaveProperty('sessionRole');
    if (tabId === 'hands') {
      expect(messages[0][1]).toHaveProperty(
        'options.systemPrompt',
        COMMAND_CENTER_PERSONA,
      );
      expect(continueParams().map((p) => p.systemPrompt)).toEqual([
        COMMAND_CENTER_PERSONA,
        COMMAND_CENTER_PERSONA,
      ]);
    }
  });

  it('sets and clears pending role feedback on direct and queued continuations', async () => {
    pending = true;
    await sender.send('Edit', { tabId: 'hands' });
    await queue('root');
    pending = undefined;
    await sender.send('Retry', { tabId: 'hands' });
    await queue('root');
    expect(setPending.mock.calls).toEqual([
      ['hands', true],
      ['root', true],
      ['hands', false],
      ['root', false],
    ]);
    expect(setHint).not.toHaveBeenCalled();
  });

  it('preserves pending feedback on a slash command unless pending is explicit', async () => {
    pending = true;
    await sender.send('/review', { tabId: 'root' });
    pending = undefined;
    await sender.send('/review', { tabId: 'root' });
    expect(continueParams()).toHaveLength(2);
    expect(setPending.mock.calls).toEqual([['root', true]]);
  });

  it('never sets or clears pending feedback on ordinary tabs', async () => {
    pending = true;
    await sender.send('Continue', { tabId: 'plain' });
    pending = undefined;
    await queue('plain');
    expect(continueParams()).toHaveLength(2);
    expect(setPending).not.toHaveBeenCalled();
  });

  it('clears pending feedback only on a Command Center start', async () => {
    await sender.send('Start', { tabId: 'new-plain' });
    await sender.send('Start', { tabId: 'new-root' });
    expect(setPending.mock.calls).toEqual([['new-root', false]]);
  });

  it('updates the provider warning only for explicit results', async () => {
    enforced = false;
    await sender.send('Start', { tabId: 'new-root' });
    expect(setHint).toHaveBeenLastCalledWith('new-root', true);
    await queue('root');
    expect(setHint).toHaveBeenLastCalledWith('root', true);
    enforced = true;
    await sender.send('Continue', { tabId: 'root' });
    expect(setHint).toHaveBeenLastCalledWith('root', false);
    enforced = undefined;
    await queue('root');
    expect(setHint).toHaveBeenCalledTimes(3);
  });

  const stripped = (prompt: string) =>
    prompt.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();

  it('appends the status context to the prompt, not the bubble or the system prompt', async () => {
    const tabManager = TestBed.inject(TabManagerService) as unknown as {
      setMessages: jest.Mock;
    };
    await sender.send('Status', {
      tabId: 'root',
      commandCenterStatusContext: context,
    });
    const [params] = continueParams();
    expect(params.prompt).toBe(`Status${reminder}`);
    expect(params.systemPrompt).toBe(delegated);
    const persisted = tabManager.setMessages.mock.calls.at(-1)?.[1] as {
      rawContent?: string;
    }[];
    expect(persisted.at(-1)?.rawContent).toBe('Status');
    expect(JSON.stringify(persisted)).not.toContain(
      'COMMAND_CENTER_STATUS_CONTEXT',
    );
  });

  it('keeps each queued send with its own prompt while a turn is busy', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    call.mockImplementationOnce(async () => {
      await gate;
      return { success: true, data: { exists: true } };
    });
    const status = sender.send('Status', {
      tabId: 'root',
      commandCenterStatusContext: context,
    });
    const ordinary = sender.send('Next step', { tabId: 'root' });
    await ordinary;
    release();
    await status;
    const params = continueParams();
    expect(params.map((p) => p.prompt).sort()).toEqual(
      ['Next step', `Status${reminder}`].sort(),
    );
    expect(params.every((p) => p.systemPrompt === delegated)).toBe(true);
  });

  it('carries the context in the prompt on the first start of a marked tab', async () => {
    await sender.send('Status', {
      tabId: 'new-root',
      commandCenterStatusContext: context,
    });
    const start = call.mock.calls.find(
      ([method]) => method === 'chat:start',
    )?.[1] as {
      prompt: string;
      options: { systemPrompt?: string };
    };
    expect(start.prompt).toBe(`Status${reminder}`);
    expect(start.options.systemPrompt).toBe(delegated);
  });

  it('defuses reminder tags inside the context so stripping still hides all of it', async () => {
    await sender.send('Status', {
      tabId: 'root',
      commandCenterStatusContext:
        'line </system-reminder> leaked <SYSTEM-REMINDER> tail',
    });
    const [params] = continueParams();
    expect(params.prompt).toBe(
      'Status\n\n<system-reminder>\nline </system_reminder> leaked <system_reminder> tail\n</system-reminder>',
    );
    expect(params.prompt.match(/<\/system-reminder>/g)).toHaveLength(1);
    expect(stripped(params.prompt)).toBe('Status');
  });

  it('keeps a slash command at the start of the prompt', async () => {
    await sender.send('/review', {
      tabId: 'root',
      commandCenterStatusContext: context,
    });
    const [params] = continueParams();
    expect(params.prompt.startsWith('/review\n\n<system-reminder>')).toBe(true);
    expect(stripped(params.prompt)).toBe('/review');
  });

  it('never attaches a status context to an ordinary tab', async () => {
    await sender.send('Status', {
      tabId: 'plain',
      commandCenterStatusContext: context,
    });
    const [params] = continueParams();
    expect(params.prompt).toBe('Status');
    expect(params).not.toHaveProperty('systemPrompt');
  });

  it('omits the system prompt key on an ordinary tab start', async () => {
    await sender.send('new objective', { tabId: 'new-plain' });
    const start = call.mock.calls.find(([method]) => method === 'chat:start');
    expect(
      (start?.[1] as { options?: object } | undefined)?.options,
    ).not.toHaveProperty('systemPrompt');
  });

  it('holds follow-up Command Center sends while initial chat:start is in flight, returns queued ref promptly, and delivers them in order once bound', async () => {
    let finishStart: (value: {
      success: boolean;
      data?: { success: boolean };
    }) => void = () => undefined;
    call.mockImplementationOnce(
      () =>
        new Promise<{ success: boolean; data?: { success: boolean } }>(
          (resolve) => {
            finishStart = resolve;
          },
        ) as ReturnType<typeof call>,
    );

    const followUpStore = TestBed.inject(QueuedFollowUpStore);
    const first = sender.send('Initial goal', { tabId: 'new-root' });
    await Promise.resolve();
    const secondOutcome = await sender.send('Status', {
      tabId: 'new-root',
      commandCenterStatusContext: context,
    });
    const thirdOutcome = await sender.send('Keep going', { tabId: 'new-root' });

    expect(secondOutcome).toEqual({
      success: true,
      queued: {
        clientMessageId: expect.any(String),
        tabId: 'new-root',
        sessionId: null,
      },
    });
    expect(thirdOutcome).toEqual({
      success: true,
      queued: {
        clientMessageId: expect.any(String),
        tabId: 'new-root',
        sessionId: null,
      },
    });

    expect(
      call.mock.calls.filter(([method]) => method === 'chat:start'),
    ).toHaveLength(1);
    expect(continueParams()).toHaveLength(0);
    expect(
      followUpStore.forTab('new-root').map((e) => [e.content, e.phase]),
    ).toEqual([
      ['Status', 'held'],
      ['Keep going', 'held'],
    ]);

    markedNew.claudeSessionId = 'sdk-new' as unknown as null;
    tabsSignal.set([...tabs]);
    finishStart({ success: true, data: { success: true } });
    await expect(first).resolves.toEqual({ success: true });
    TestBed.tick();
    for (let i = 0; i < 10; i++) await Promise.resolve();

    expect(
      call.mock.calls.filter(([method]) => method === 'chat:start'),
    ).toHaveLength(1);
    expect(continueParams()).toEqual([
      expect.objectContaining({
        sessionRole: 'command-center',
        systemPrompt: delegated,
        prompt: `Status${reminder}`,
        queueIntent: 'next-turn',
      }),
      expect.objectContaining({
        sessionRole: 'command-center',
        systemPrompt: delegated,
        prompt: 'Keep going',
        queueIntent: 'next-turn',
      }),
    ]);
  });

  it('restores held Command Center sends and attachments to draft when initial chat:start fails', async () => {
    let finishStart: (value: {
      success: boolean;
      data?: { success: boolean; error?: string };
    }) => void = () => undefined;
    call.mockImplementationOnce(
      () =>
        new Promise<{
          success: boolean;
          data?: { success: boolean; error?: string };
        }>((resolve) => {
          finishStart = resolve;
        }) as ReturnType<typeof call>,
    );

    const restore = TestBed.inject(ComposerRestoreService);
    const first = sender.send('Initial goal', { tabId: 'new-root' });
    await Promise.resolve();
    const secondOutcome = await sender.send('Follow up', {
      tabId: 'new-root',
      files: ['/repo/notes.md'],
    });
    expect(secondOutcome.success).toBe(true);
    expect(secondOutcome.queued?.tabId).toBe('new-root');

    finishStart({
      success: true,
      data: { success: false, error: 'Start failed' },
    });
    await expect(first).resolves.toEqual({
      success: false,
      error: 'Start failed',
    });
    expect(continueParams()).toHaveLength(0);
    expect(restore.pendingFor('new-root')).toBe('Follow up');
    expect(
      restore.pendingAttachmentsFor('new-root')?.files.map((f) => f.path),
    ).toEqual(['/repo/notes.md']);
  });
});

describe('Command Center sender + real FollowUpQueueService (Decision D1)', () => {
  const delegated =
    COMMAND_CENTER_PERSONA + '\n\n' + COMMAND_CENTER_ORCHESTRATOR_RULES;
  const context =
    '<COMMAND_CENTER_STATUS_CONTEXT>\nroot:root | running | 3s\n</COMMAND_CENTER_STATUS_CONTEXT>';
  const reminder = `\n\n<system-reminder>\n${context}\n</system-reminder>`;
  const sdkId = '00000000-0000-4000-8000-000000000001' as SessionId;

  function setupQueueSender(
    rpcImpl?: (method: string, params: object) => Promise<unknown>,
  ) {
    TestBed.resetTestingModule();
    const streamingTabIds = new Set<string>();
    const streamingTabIdsSignal = signal<ReadonlySet<string>>(streamingTabIds);
    const tabsSignal = signal([
      {
        id: 'root',
        claudeSessionId: sdkId,
        status: 'loaded' as string,
        name: 'Root',
        messages: [] as unknown[],
        streamingState: null,
        currentMessageId: null,
        commandCenterOrigin: { workspaceId: '/repo', createdAt: 1, version: 1 },
      },
    ]);
    const patchTab = (id: string, patch: Record<string, unknown>) => {
      tabsSignal.update((list) =>
        list.map((t) => (t.id === id ? { ...t, ...patch } : t)),
      );
    };
    const call = jest.fn(
      rpcImpl ??
        ((method: string, _params: object) =>
          Promise.resolve(
            method === 'session:validate'
              ? { success: true, data: { exists: true } }
              : {
                  success: true,
                  data: { success: true, queueState: 'queued' },
                },
          )),
    );
    const tabManager = {
      tabs: tabsSignal.asReadonly(),
      backgroundTabsRevision: signal(0),
      streamingTabIds: streamingTabIdsSignal.asReadonly(),
      removedWorkspace$: signal(null),
      isTabStreaming: jest.fn((id: string) => streamingTabIds.has(id)),
      findBackgroundTabsBySessionId: () => [],
      onTabClosed: () => () => undefined,
      setCommandCenterRoleUnenforced: jest.fn(),
      setCommandCenterRolePending: jest.fn(),
      activeTabId: () => 'root',
      activeTab: () => tabsSignal()[0],
      activeWorkspacePath: '/repo',
      findTabByIdAcrossWorkspaces: (id: string) => {
        const tab = tabsSignal().find((t) => t.id === id);
        return tab ? { tab, workspacePath: '/repo' } : null;
      },
      createAbortController: () => new AbortController().signal,
      getAbortSignal: () => undefined,
      setMessages: jest.fn((id: string, messages: unknown[]) =>
        patchTab(id, { messages }),
      ),
      setStatus: jest.fn((id: string, status: string) =>
        patchTab(id, { status }),
      ),
      markResuming: jest.fn((id: string) =>
        patchTab(id, { status: 'resuming' }),
      ),
      markStreaming: jest.fn((id: string) =>
        patchTab(id, { status: 'streaming' }),
      ),
      markLoaded: jest.fn((id: string) => patchTab(id, { status: 'loaded' })),
      markTabIdle: jest.fn((id: string) => {
        streamingTabIds.delete(id);
        streamingTabIdsSignal.set(new Set(streamingTabIds));
      }),
      markTabStreaming: jest.fn((id: string) => {
        streamingTabIds.add(id);
        streamingTabIdsSignal.set(new Set(streamingTabIds));
      }),
      applyNewConversationStreaming: jest.fn(),
      appendUserMessageAndResetStreaming: jest.fn(),
      consumeFirstMessagePreamble: () => undefined,
    };
    const streamingHandler = {
      recordUserPromptBoundary: jest.fn(),
      removeUserPromptBoundary: jest.fn(),
      retirePendingPrompt: jest.fn(),
    };
    const sessionManager = {
      setStatus: jest.fn(),
      clearNodeMaps: jest.fn(),
      setSessionId: jest.fn(),
      failSession: jest.fn(),
    };

    TestBed.configureTestingModule({
      providers: [
        MessageSenderService,
        FollowUpQueueService,
        CommandCenterSendLockService,
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: VSCodeService,
          useValue: { config: () => ({ workspaceRoot: '/repo' }) },
        },
        { provide: TabManagerService, useValue: tabManager },
        { provide: SessionManager, useValue: sessionManager },
        { provide: StreamingHandlerService, useValue: streamingHandler },
        {
          provide: MessageValidationService,
          useValue: {
            validate: () => ({ valid: true }),
            sanitize: (s: string) => s,
          },
        },
        {
          provide: ModelStateService,
          useValue: {
            currentModel: () => 'model',
            availableModels: () => [{ id: 'model', isSelected: true }],
          },
        },
        {
          provide: EffortStateService,
          useValue: { currentEffort: () => undefined },
        },
        {
          provide: PtahCliStateService,
          useValue: { selectedAgentId: () => null },
        },
        {
          provide: StreamViewportController,
          useValue: { tierFor: () => 'focused' },
        },
        {
          provide: AuthStateService,
          useValue: {
            flagAuthRequired: jest.fn(),
            activeProviderId: signal('anthropic'),
          },
        },
        {
          provide: UltracodeStateService,
          useValue: { applyKeyword: (s: string) => s },
        },
        { provide: ConversationRegistry, useValue: {} },
        { provide: TabSessionBinding, useValue: {} },
      ],
    });

    const sender = TestBed.inject(MessageSenderService);
    const followUps = TestBed.inject(FollowUpQueueService);
    const followUpStore = TestBed.inject(QueuedFollowUpStore);
    const lock = TestBed.inject(CommandCenterSendLockService);

    const flush = async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve();
      TestBed.tick();
      for (let i = 0; i < 6; i++) await Promise.resolve();
    };

    return {
      sender,
      followUps,
      followUpStore,
      lock,
      call,
      tabsSignal,
      patchTab,
      tabManager,
      streamingHandler,
      sessionManager,
      flush,
    };
  }

  afterEach(() => TestBed.resetTestingModule());

  it.each([
    { label: 'status streaming', patch: { status: 'streaming' }, flag: false },
    { label: 'status resuming', patch: { status: 'resuming' }, flag: false },
    { label: 'streaming flag', patch: { status: 'loaded' }, flag: true },
  ])(
    'queues a Command Center send with ownerToken when the bound tab is running ($label), bypasses the lock, and delivers with queueIntent next-turn',
    async ({ patch, flag }) => {
      const ctx = setupQueueSender();
      ctx.lock.engage('root', sdkId, 'cc-owner');
      ctx.patchTab('root', patch);
      if (flag) ctx.tabManager.markTabStreaming('root');

      const outcome = await ctx.sender.send('Check lane status', {
        tabId: 'root',
        ownerToken: 'cc-owner',
        commandCenterStatusContext: context,
      });

      expect(outcome).toEqual({
        success: true,
        queued: {
          clientMessageId: expect.any(String),
          tabId: 'root',
          sessionId: sdkId,
        },
      });
      await ctx.flush();

      const clientMessageId = outcome.queued?.clientMessageId ?? '';
      expect(ctx.followUpStore.get(clientMessageId)?.phase).toBe('queued');
      const continueCalls = ctx.call.mock.calls.filter(
        ([method]) => method === 'chat:continue',
      );
      expect(continueCalls).toHaveLength(1);
      expect(continueCalls[0][1]).toMatchObject({
        tabId: 'root',
        sessionId: sdkId,
        clientMessageId,
        queueIntent: 'next-turn',
        sessionRole: 'command-center',
        systemPrompt: delegated,
        prompt: `Check lane status${reminder}`,
      });
    },
  );

  it('returns queued promptly even before the queued chat:continue RPC settles', async () => {
    let resolveRpc!: (v: unknown) => void;
    const ctx = setupQueueSender(
      () => new Promise((resolve) => (resolveRpc = resolve)),
    );
    ctx.lock.engage('root', sdkId, 'cc-owner');
    ctx.patchTab('root', { status: 'streaming' });

    const outcome = await ctx.sender.send('Prompt while slow RPC', {
      tabId: 'root',
      ownerToken: 'cc-owner',
      commandCenterStatusContext: context,
    });

    expect(outcome).toEqual({
      success: true,
      queued: {
        clientMessageId: expect.any(String),
        tabId: 'root',
        sessionId: sdkId,
      },
    });
    const queuedId = outcome.queued?.clientMessageId ?? '';
    expect(ctx.followUpStore.get(queuedId)?.phase).toBe('submitting');

    resolveRpc({
      success: true,
      data: { success: true, queueState: 'queued' },
    });
    await ctx.flush();
    expect(ctx.followUpStore.get(queuedId)?.phase).toBe('queued');
  });

  it('starts the conversation of an unbound tab despite a held composer item, and sends that item after bind and lock release', async () => {
    const ctx = setupQueueSender();
    ctx.patchTab('root', { claudeSessionId: null });
    ctx.lock.engage('root', null, 'cc-owner');
    const composerRef = ctx.followUps.enqueue('root', 'Composer first');

    const outcome = await ctx.sender.send('CC goal', {
      tabId: 'root',
      ownerToken: 'cc-owner',
    });

    expect(outcome).toEqual({ success: true });
    const calls = (name: string) =>
      ctx.call.mock.calls.filter(([method]) => method === name);
    expect(calls('chat:start')).toHaveLength(1);
    expect(calls('chat:start')[0][1]).toMatchObject({ prompt: 'CC goal' });

    ctx.patchTab('root', { claudeSessionId: sdkId, status: 'loaded' });
    await ctx.flush();
    expect(calls('chat:continue')).toHaveLength(0);

    ctx.lock.release('cc-owner');
    await ctx.flush();
    expect(calls('chat:start')).toHaveLength(1);
    expect(calls('chat:continue').map(([, params]) => params)).toEqual([
      expect.objectContaining({
        clientMessageId: composerRef?.clientMessageId,
        prompt: 'Composer first',
      }),
    ]);
  });

  it('allows Command Center send with ownerToken to pass a held composer item while keeping composer held until lock release (Decision D2)', async () => {
    const ctx = setupQueueSender();
    ctx.lock.engage('root', sdkId, 'cc-owner');
    ctx.patchTab('root', { status: 'streaming' });

    const composerRef = ctx.followUps.enqueue('root', 'Composer first');
    const ccOutcome = await ctx.sender.send('CC second', {
      tabId: 'root',
      ownerToken: 'cc-owner',
      commandCenterStatusContext: context,
    });
    await ctx.flush();

    expect(ccOutcome.success).toBe(true);
    expect(
      ctx.followUpStore.forTab('root').map((e) => [e.clientMessageId, e.phase]),
    ).toEqual([
      [composerRef?.clientMessageId, 'held'],
      [ccOutcome.queued?.clientMessageId, 'queued'],
    ]);

    const continueParamsBeforeRelease = ctx.call.mock.calls
      .filter(([method]) => method === 'chat:continue')
      .map(
        ([, params]) =>
          params as {
            clientMessageId: string;
            prompt: string;
            queueIntent?: string;
          },
      );
    expect(continueParamsBeforeRelease).toHaveLength(1);
    expect(continueParamsBeforeRelease[0]).toMatchObject({
      clientMessageId: ccOutcome.queued?.clientMessageId,
      prompt: `CC second${reminder}`,
      queueIntent: 'next-turn',
    });

    ctx.lock.release('cc-owner');
    await ctx.flush();

    const continueParams = ctx.call.mock.calls
      .filter(([method]) => method === 'chat:continue')
      .map(
        ([, params]) =>
          params as {
            clientMessageId: string;
            prompt: string;
            queueIntent?: string;
          },
      );
    expect(continueParams).toHaveLength(2);
    expect(continueParams[0]).toMatchObject({
      clientMessageId: ccOutcome.queued?.clientMessageId,
      prompt: `CC second${reminder}`,
      queueIntent: 'next-turn',
    });
    expect(continueParams[1]).toMatchObject({
      clientMessageId: composerRef?.clientMessageId,
      prompt: 'Composer first',
      queueIntent: 'next-turn',
    });
  });

  it('keeps plain chat:continue on idle bound tabs with nothing pending, and keeps slash commands on their current path', async () => {
    const ctx = setupQueueSender();
    ctx.lock.engage('root', sdkId, 'cc-owner');

    const idleOutcome = await ctx.sender.send('Idle message', {
      tabId: 'root',
      ownerToken: 'cc-owner',
      commandCenterStatusContext: context,
    });
    expect(idleOutcome).toEqual({ success: true });

    ctx.patchTab('root', { status: 'streaming' });
    const slashOutcome = await ctx.sender.send('/compact', {
      tabId: 'root',
      ownerToken: 'cc-owner',
    });
    expect(slashOutcome).toEqual({ success: true });

    const continueCalls = ctx.call.mock.calls
      .filter(([method]) => method === 'chat:continue')
      .map(([, p]) => p as Record<string, unknown>);
    expect(continueCalls).toHaveLength(2);
    expect(continueCalls[0]).not.toHaveProperty('queueIntent');
    expect(continueCalls[0]).toMatchObject({
      prompt: `Idle message${reminder}`,
      sessionRole: 'command-center',
      systemPrompt: delegated,
    });
    expect(continueCalls[1]).not.toHaveProperty('queueIntent');
    expect(continueCalls[1]).toMatchObject({ prompt: '/compact' });
  });

  it('preserves Claude-like immediate enqueue result when queued send is admitted at once', async () => {
    const ctx = setupQueueSender((method) =>
      Promise.resolve(
        method === 'session:validate'
          ? { success: true, data: { exists: true } }
          : { success: true, data: { success: true, enqueued: true } },
      ),
    );
    ctx.lock.engage('root', sdkId, 'cc-owner');
    ctx.patchTab('root', { status: 'streaming' });

    const outcome = await ctx.sender.send('Claude follow up', {
      tabId: 'root',
      ownerToken: 'cc-owner',
      commandCenterStatusContext: context,
    });
    expect(outcome).toEqual({
      success: true,
      queued: {
        clientMessageId: expect.any(String),
        tabId: 'root',
        sessionId: sdkId,
      },
    });

    await ctx.flush();
    const id = outcome.queued?.clientMessageId ?? '';
    expect(id).not.toBe('');
    expect(ctx.followUpStore.isPending(id)).toBe(false);
    expect(ctx.tabsSignal()[0].messages).toEqual([
      expect.objectContaining({
        id,
        role: 'user',
        rawContent: 'Claude follow up',
      }),
    ]);
    expect(ctx.tabManager.markStreaming).toHaveBeenCalledWith('root');
  });

  it.each(['CODEX_BUSY', 'PROVIDER_SESSION_BUSY', 'TURN_IN_FLIGHT'] as const)(
    're-queues once via FollowUpQueueService on an idle-looking %s refusal without calling markLoaded or markTabIdle',
    async (errorCode) => {
      let plainContinueCount = 0;
      const ctx = setupQueueSender((method, params) => {
        if (method === 'session:validate') {
          return Promise.resolve({ success: true, data: { exists: true } });
        }
        if (
          method === 'chat:continue' &&
          !(params as { queueIntent?: string }).queueIntent
        ) {
          plainContinueCount++;
          // Simulate turn_state arriving mid-RPC while the Codex turn runs.
          ctx.patchTab('root', { status: 'streaming' });
          return Promise.resolve({
            success: true,
            data: { success: false, errorCode, error: 'busy' },
          });
        }
        return Promise.resolve({
          success: true,
          data: { success: true, queueState: 'queued' },
        });
      });
      ctx.lock.engage('root', sdkId, 'cc-owner');

      const outcome = await ctx.sender.send('Race follow up', {
        tabId: 'root',
        ownerToken: 'cc-owner',
        commandCenterStatusContext: context,
      });

      expect(outcome).toEqual({
        success: true,
        queued: {
          clientMessageId: expect.any(String),
          tabId: 'root',
          sessionId: sdkId,
        },
      });
      await ctx.flush();

      expect(plainContinueCount).toBe(1);
      const continueCalls = ctx.call.mock.calls
        .filter(([method]) => method === 'chat:continue')
        .map(([, p]) => p as Record<string, unknown>);
      expect(continueCalls).toHaveLength(2);
      expect(continueCalls[0]).not.toHaveProperty('queueIntent');
      const queuedId = outcome.queued?.clientMessageId ?? '';
      expect(continueCalls[1]).toMatchObject({
        clientMessageId: queuedId,
        queueIntent: 'next-turn',
        sessionRole: 'command-center',
        systemPrompt: delegated,
        prompt: `Race follow up${reminder}`,
      });
      expect(ctx.followUpStore.get(queuedId)?.phase).toBe('queued');
      expect(ctx.tabsSignal()[0].messages).toEqual([]);
      expect(ctx.tabsSignal()[0].status).toBe('streaming');
      expect(
        ctx.streamingHandler.removeUserPromptBoundary,
      ).toHaveBeenCalledTimes(1);
      expect(ctx.tabManager.markLoaded).not.toHaveBeenCalled();
      expect(ctx.tabManager.markTabIdle).not.toHaveBeenCalled();
    },
  );

  it('re-queues a busy-refused Command Center send A at the head ahead of a later queued send B', async () => {
    let resolveDirectA: (value: unknown) => void = () => undefined;
    const ctx = setupQueueSender((method, params) => {
      if (method === 'session:validate') {
        return Promise.resolve({ success: true, data: { exists: true } });
      }
      if (
        method === 'chat:continue' &&
        !(params as { queueIntent?: string }).queueIntent
      ) {
        return new Promise((resolve) => {
          resolveDirectA = resolve;
        });
      }
      return Promise.resolve({
        success: true,
        data: { success: true, queueState: 'queued' },
      });
    });
    ctx.lock.engage('root', sdkId, 'cc-owner');

    const sendA = ctx.sender.send('Voice A', {
      tabId: 'root',
      ownerToken: 'cc-owner',
      commandCenterStatusContext: context,
    });
    await ctx.flush();

    const outcomeB = await ctx.sender.send('Voice B', {
      tabId: 'root',
      ownerToken: 'cc-owner',
      commandCenterStatusContext: context,
    });
    expect(outcomeB.queued).toBeDefined();
    await ctx.flush();

    resolveDirectA({
      success: true,
      data: { success: false, errorCode: 'CODEX_BUSY', error: 'busy' },
    });
    const outcomeA = await sendA;
    expect(outcomeA.queued).toBeDefined();
    await ctx.flush();

    const queuedPrompts = ctx.call.mock.calls
      .filter(
        ([m, p]) =>
          m === 'chat:continue' &&
          (p as { queueIntent?: string }).queueIntent === 'next-turn',
      )
      .map(([, p]) => (p as { prompt: string }).prompt);
    expect(queuedPrompts).toEqual([`Voice A${reminder}`, `Voice B${reminder}`]);
  });

  it('keeps Command Center send A held at head when queued resubmit is also refused busy and delivers A before B after turn end', async () => {
    let resolveDirectA: (value: unknown) => void = () => undefined;
    let queuedBusyOnce = true;
    const ctx = setupQueueSender((method, params) => {
      if (method === 'session:validate') {
        return Promise.resolve({ success: true, data: { exists: true } });
      }
      if (
        method === 'chat:continue' &&
        !(params as { queueIntent?: string }).queueIntent
      ) {
        return new Promise((resolve) => {
          resolveDirectA = resolve;
        });
      }
      if (queuedBusyOnce) {
        queuedBusyOnce = false;
        return Promise.resolve({
          success: true,
          data: { success: false, errorCode: 'CODEX_BUSY', error: 'busy' },
        });
      }
      return Promise.resolve({
        success: true,
        data: { success: true, queueState: 'admitted', enqueued: true },
      });
    });
    ctx.lock.engage('root', sdkId, 'cc-owner');

    const sendA = ctx.sender.send('Voice A', {
      tabId: 'root',
      ownerToken: 'cc-owner',
      commandCenterStatusContext: context,
    });
    await ctx.flush();

    const outcomeB = await ctx.sender.send('Voice B', {
      tabId: 'root',
      ownerToken: 'cc-owner',
      commandCenterStatusContext: context,
    });
    expect(outcomeB.queued).toBeDefined();
    await ctx.flush();

    ctx.patchTab('root', { status: 'streaming' });
    resolveDirectA({
      success: true,
      data: { success: false, errorCode: 'CODEX_BUSY', error: 'busy' },
    });
    const outcomeA = await sendA;
    expect(outcomeA.queued).toBeDefined();
    await ctx.flush();

    expect(
      ctx.followUpStore.get(outcomeA.queued?.clientMessageId ?? '')?.phase,
    ).toBe('held');
    expect(
      ctx.followUpStore.get(outcomeB.queued?.clientMessageId ?? '')?.phase,
    ).toBe('held');
    expect(
      ctx.call.mock.calls
        .filter(
          ([m, p]) =>
            m === 'chat:continue' &&
            (p as { queueIntent?: string }).queueIntent === 'next-turn',
        )
        .map(([, p]) => (p as { prompt: string }).prompt),
    ).toEqual([`Voice A${reminder}`]);

    ctx.patchTab('root', { status: 'loaded' });
    await ctx.flush();

    expect(
      ctx.call.mock.calls
        .filter(
          ([m, p]) =>
            m === 'chat:continue' &&
            (p as { queueIntent?: string }).queueIntent === 'next-turn',
        )
        .map(([, p]) => (p as { prompt: string }).prompt),
    ).toEqual([
      `Voice A${reminder}`,
      `Voice A${reminder}`,
      `Voice B${reminder}`,
    ]);
    expect(ctx.tabsSignal()[0].messages.map((m) => m.rawContent)).toEqual([
      'Voice A',
      'Voice B',
    ]);
  });

  it('enqueues Command Center send B while A is awaiting session:validate so B reaches the backend after A', async () => {
    let resolveValidateA: (value: unknown) => void = () => undefined;
    const ctx = setupQueueSender((method) => {
      if (method === 'session:validate') {
        return new Promise((resolve) => {
          resolveValidateA = resolve;
        });
      }
      return Promise.resolve({
        success: true,
        data: { success: true, queueState: 'queued' },
      });
    });
    ctx.lock.engage('root', sdkId, 'cc-owner');

    const sendA = ctx.sender.send('Voice A', {
      tabId: 'root',
      ownerToken: 'cc-owner',
      commandCenterStatusContext: context,
    });
    await ctx.flush();
    expect(ctx.tabManager.markResuming).not.toHaveBeenCalled();

    const outcomeB = await ctx.sender.send('Voice B', {
      tabId: 'root',
      ownerToken: 'cc-owner',
      commandCenterStatusContext: context,
    });
    expect(outcomeB.queued).toBeDefined();
    await ctx.flush();

    expect(ctx.call.mock.calls.filter(([m]) => m === 'chat:continue')).toEqual(
      [],
    );

    resolveValidateA({ success: true, data: { exists: true } });
    const outcomeA = await sendA;
    expect(outcomeA).toEqual({ success: true });
    await ctx.flush();

    const continueCalls = ctx.call.mock.calls
      .filter(([m]) => m === 'chat:continue')
      .map(([, p]) => p as { prompt: string; queueIntent?: string });
    expect(continueCalls).toEqual([
      expect.objectContaining({ prompt: `Voice A${reminder}` }),
      expect.objectContaining({
        prompt: `Voice B${reminder}`,
        queueIntent: 'next-turn',
      }),
    ]);
    expect(continueCalls[0].queueIntent).toBeUndefined();
  });

  it('does not re-enqueue a Command Center direct continue refused busy after Stop, settles without composer restore, and sends normally after Stop', async () => {
    let resolveDirectA: (value: unknown) => void = () => undefined;
    const ctx = setupQueueSender((method, params) => {
      if (method === 'session:validate') {
        return Promise.resolve({ success: true, data: { exists: true } });
      }
      const payload = params as
        { queueIntent?: string; prompt?: string } | undefined;
      if (
        method === 'chat:continue' &&
        !payload?.queueIntent &&
        payload?.prompt === `Voice A${reminder}`
      ) {
        return new Promise((resolve) => {
          resolveDirectA = resolve;
        });
      }
      return Promise.resolve({
        success: true,
        data: { success: true, queueState: 'admitted', enqueued: true },
      });
    });
    const composerRestore = TestBed.inject(ComposerRestoreService);

    const sendA = ctx.sender.send('Voice A', {
      tabId: 'root',
      ownerToken: 'cc-owner',
      commandCenterStatusContext: context,
    });
    await ctx.flush();

    const heldTexts = ctx.followUps.takeHeldForStop('root', sdkId);
    ctx.followUps.beginStop(sdkId);
    const pushed = ctx.followUps.endStop(sdkId);
    ctx.followUps.restoreAfterStop('root', pushed, heldTexts);

    resolveDirectA({
      success: true,
      data: { success: false, errorCode: 'CODEX_BUSY', error: 'busy' },
    });
    const outcomeA = await sendA;
    await ctx.flush();

    expect(outcomeA).toEqual(
      expect.objectContaining({ success: false, cancelled: true }),
    );
    expect(ctx.followUpStore.entries()).toEqual([]);
    expect(
      ctx.call.mock.calls.filter(
        ([m, p]) =>
          m === 'chat:continue' &&
          (p as { queueIntent?: string }).queueIntent === 'next-turn',
      ),
    ).toEqual([]);
    expect(composerRestore.pendingFor('root')).toBeNull();

    // After Stop has ended, a new send works normally.
    ctx.patchTab('root', { status: 'loaded' });
    const outcomeC = await ctx.sender.send('Voice C', {
      tabId: 'root',
      ownerToken: 'cc-owner',
      commandCenterStatusContext: context,
    });
    expect(outcomeC).toEqual({ success: true });
  });

  it('does not re-enqueue a Command Center direct continue refused busy after chat:error (draftHeld) and ends it as failed', async () => {
    let resolveDirectA: (value: unknown) => void = () => undefined;
    const ctx = setupQueueSender((method, params) => {
      if (method === 'session:validate') {
        return Promise.resolve({ success: true, data: { exists: true } });
      }
      if (
        method === 'chat:continue' &&
        !(params as { queueIntent?: string }).queueIntent
      ) {
        return new Promise((resolve) => {
          resolveDirectA = resolve;
        });
      }
      return Promise.resolve({
        success: true,
        data: { success: true, queueState: 'queued' },
      });
    });
    const composerRestore = TestBed.inject(ComposerRestoreService);

    const sendA = ctx.sender.send('Voice A', {
      tabId: 'root',
      ownerToken: 'cc-owner',
      commandCenterStatusContext: context,
    });
    await ctx.flush();

    ctx.followUps.draftHeld('root');

    resolveDirectA({
      success: true,
      data: { success: false, errorCode: 'CODEX_BUSY', error: 'busy' },
    });
    const outcomeA = await sendA;
    await ctx.flush();

    expect(outcomeA.success).toBe(false);
    expect(outcomeA.cancelled).not.toBe(true);
    expect(outcomeA.error).toBeTruthy();
    expect(ctx.followUpStore.entries()).toEqual([]);
    expect(
      ctx.call.mock.calls.filter(
        ([m, p]) =>
          m === 'chat:continue' &&
          (p as { queueIntent?: string }).queueIntent === 'next-turn',
      ),
    ).toEqual([]);
    expect(composerRestore.pendingFor('root')).toBeNull();
  });

  it('submits a Command Center message queued during Stop after endStop when idle arrived before endStop', async () => {
    const ctx = setupQueueSender(() =>
      Promise.resolve({
        success: true,
        data: { success: true, queueState: 'queued' },
      }),
    );
    ctx.patchTab('root', { status: 'streaming' });
    ctx.followUps.beginStop(sdkId);

    const outcome = await ctx.sender.send('During stop', {
      tabId: 'root',
      ownerToken: 'cc-owner',
      commandCenterStatusContext: context,
    });
    expect(outcome.queued).toBeDefined();
    await ctx.flush();
    expect(ctx.call).not.toHaveBeenCalled();

    // Idle arrives before endStop.
    ctx.patchTab('root', { status: 'loaded' });
    await ctx.flush();
    expect(ctx.call).not.toHaveBeenCalled();

    ctx.followUps.endStop(sdkId);
    await ctx.flush();

    expect(
      ctx.call.mock.calls.filter(([m]) => m === 'chat:continue'),
    ).toHaveLength(1);
    expect(
      ctx.followUpStore.get(outcome.queued?.clientMessageId ?? '')?.phase,
    ).toBe('queued');
  });
});
