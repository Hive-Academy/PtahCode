import { TestBed } from '@angular/core/testing';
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
  TabManagerService,
  TabSessionBinding,
} from '@ptah-extension/chat-state';
import {
  SessionManager,
  StreamingHandlerService,
} from '@ptah-extension/chat-streaming';
import { MessageValidationService } from './message-validation.service';
import { MessageSenderService } from './message-sender.service';
import { UltracodeStateService } from './ultracode-state.service';

import { SessionId } from '@ptah-extension/shared';

describe('Command Center sender', () => {
  const delegated = COMMAND_CENTER_PERSONA + '\n\n' + COMMAND_CENTER_ORCHESTRATOR_RULES;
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
  const tabs = [marked, plain, markedNew, plainNew, hands,
    { ...markedNew, id: 'hands-new', commandCenterHandsOn: true }];
  const call = jest.fn((method: string, _params: object) =>
    Promise.resolve(
      method === 'session:validate'
        ? { success: true, data: { exists: true } }
        : { success: true, data: { success: true, sessionRoleEnforced: enforced, sessionRolePending: pending } },
    ),
  );
  let sender: MessageSenderService;
  let lock: CommandCenterSendLockService;

  beforeEach(() => {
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
            setCommandCenterRoleUnenforced: setHint,
            setCommandCenterRolePending: setPending,
            activeTabId: () => 'root',
            activeTab: () => marked,
            activeWorkspacePath: '/repo',
            findTabByIdAcrossWorkspaces: (id: string) => ({
              tab: tabs.find((t) => t.id === id),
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
          provide: AuthStateService,
          useValue: { flagAuthRequired: jest.fn() },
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
      expect.objectContaining({ systemPrompt: delegated, sessionRole: 'command-center' }),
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
      expect.objectContaining({ systemPrompt: delegated, sessionRole: 'command-center' }),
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
  const queue = (tabId: string) => sender.submitQueuedFollowUp({
    content: 'Status',
    tabId,
    sessionId: SessionId.from('00000000-0000-4000-8000-000000000001'),
    clientMessageId: 'queued',
    options: { commandCenterStatusContext: context },
  });

  it('sends the role and status context on a queued turn', async () => {
    await queue('root');
    expect(continueParams()[0]).toMatchObject({
      sessionRole: 'command-center', systemPrompt: delegated, prompt: 'Status' + reminder,
    });
  });

  it.each([['plain', 'new-plain'], ['hands', 'hands-new']])(
    'omits the role across all sends for %s', async (tabId, fresh) => {
      await sender.send('Start', { tabId: fresh });
      await sender.send('Continue', { tabId });
      await queue(tabId);
      const messages = call.mock.calls.filter(([method]) => method.startsWith('chat:'));
      expect(messages).toHaveLength(3);
      for (const [, params] of messages) expect(params).not.toHaveProperty('sessionRole');
      if (tabId === 'hands') {
        expect(messages[0][1]).toHaveProperty('options.systemPrompt', COMMAND_CENTER_PERSONA);
        expect(continueParams().map(p => p.systemPrompt)).toEqual([COMMAND_CENTER_PERSONA, COMMAND_CENTER_PERSONA]);
      }
    },
  );

  it('sets and clears pending role feedback on direct and queued continuations', async () => {
    pending = true;
    await sender.send('Edit', { tabId: 'hands' });
    await queue('root');
    pending = undefined;
    await sender.send('Retry', { tabId: 'hands' });
    await queue('root');
    expect(setPending.mock.calls).toEqual([
      ['hands', true], ['root', true], ['hands', false], ['root', false],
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
    expect(params.every((p) => p.systemPrompt === delegated)).toBe(
      true,
    );
  });

  it('carries the context in the prompt on the first start of a marked tab', async () => {
    await sender.send('Status', {
      tabId: 'new-root',
      commandCenterStatusContext: context,
    });
    const start = call.mock.calls.find(([method]) => method === 'chat:start')?.[1] as {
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
});
