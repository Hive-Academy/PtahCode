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
  ConversationRegistry,
  TabManagerService,
  TabSessionBinding,
  VoiceOwnerService,
} from '@ptah-extension/chat-state';
import {
  SessionManager,
  StreamingHandlerService,
} from '@ptah-extension/chat-streaming';
import { MessageValidationService } from './message-validation.service';
import { CHAT_SPOKEN_FORMAT } from './chat-voice/voice-narration.service';
import { validSnapshots } from './chat-store/queued-follow-up-event';
import { MessageSenderService } from './message-sender.service';
import { UltracodeStateService } from './ultracode-state.service';

import { SessionId } from '@ptah-extension/shared';

describe('MessageSenderService live voice narration', () => {
  const SESSION = SessionId.from('00000000-0000-4000-8000-000000000001');
  const full = block(CHAT_SPOKEN_FORMAT.full);
  const reminder = block(CHAT_SPOKEN_FORMAT.reminder);
  const stop = block(CHAT_SPOKEN_FORMAT.stop);
  let tabs: Record<
    string,
    {
      id: string;
      claudeSessionId: string | null;
      messages: Message[];
      providerId?: string;
      commandCenterOrigin?: object;
    }
  >;
  let activeProvider: string | null;
  let preamble: string | null;
  let ultracode: boolean;
  let succeed = true;
  const call = jest.fn((method: string, _params: object) =>
    Promise.resolve(
      method === 'session:validate'
        ? { success: true, data: { exists: true } }
        : { success: succeed, data: { success: succeed } },
    ),
  );
  let sender: MessageSenderService;
  let voice: VoiceOwnerService;

  type Message = { id: string; role: string; rawContent?: string };

  function block(line: string): string {
    return `\n\n<system-reminder>\n${line}\n</system-reminder>`;
  }

  const restorePreamble = jest.fn();
  const setMessages = (id: string, messages: Message[]) =>
    void (tabs[id].messages = messages);

  beforeEach(() => {
    call.mockClear();
    restorePreamble.mockClear();
    succeed = true;
    activeProvider = null;
    preamble = null;
    ultracode = false;
    const tab = (id: string, claudeSessionId: string | null) => ({
      id,
      claudeSessionId,
      status: 'loaded',
      name: 'Chat',
      messages: [],
    });
    tabs = {
      a: tab('a', SESSION),
      b: tab('b', SESSION),
      fresh: tab('fresh', null),
    };
    const none = () => undefined;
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
            setCommandCenterRoleUnenforced: none,
            activeTabId: () => 'a',
            activeTab: () => tabs['a'],
            activeWorkspacePath: '/repo',
            findTabByIdAcrossWorkspaces: (id: string) =>
              tabs[id] ? { tab: tabs[id], workspacePath: '/repo' } : null,
            createAbortController: () => new AbortController().signal,
            getAbortSignal: none,
            setMessages,
            markResuming: none,
            markStreaming: none,
            markLoaded: none,
            markTabIdle: none,
            markTabStreaming: none,
            applyNewConversationStreaming: none,
            appendUserMessageAndResetStreaming: setMessages,
            consumeFirstMessagePreamble: () => preamble,
            setFirstMessagePreamble: restorePreamble,
            setCommandCenterRolePending: none,
            setTabProvider: (id: string, providerId?: string) =>
              void (tabs[id] = { ...tabs[id], providerId }),
          },
        },
        {
          provide: SessionManager,
          useValue: {
            setStatus: none,
            clearNodeMaps: none,
            setSessionId: none,
            failSession: none,
          },
        },
        {
          provide: StreamingHandlerService,
          useValue: {
            recordUserPromptBoundary: none,
            removeUserPromptBoundary: none,
          },
        },
        {
          provide: MessageValidationService,
          useValue: {
            validate: () => ({ valid: true }),
            sanitize: (text: string) => text,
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
          useValue: { currentEffort: none },
        },
        {
          provide: PtahCliStateService,
          useValue: { selectedAgentId: () => null },
        },
        {
          provide: AuthStateService,
          useValue: {
            flagAuthRequired: none,
            activeProviderId: () => activeProvider,
          },
        },
        {
          provide: UltracodeStateService,
          useValue: {
            applyKeyword: (text: string) =>
              ultracode ? `ultracode: ${text}` : text,
          },
        },
        { provide: ConversationRegistry, useValue: {} },
        { provide: TabSessionBinding, useValue: {} },
      ],
    });
    sender = TestBed.inject(MessageSenderService);
    voice = TestBed.inject(VoiceOwnerService);
  });

  afterEach(() => TestBed.resetTestingModule());

  let token = '';
  async function voiceOn(tabId = 'a', muted = false): Promise<void> {
    const claim = await voice.claim('chat', tabId, {
      toggleMute: () => undefined,
      release: async () => undefined,
    });
    if (!claim.ok) throw new Error('no claim');
    token = claim.token;
    voice.publishPresence(token, { state: 'idle', micOpen: false, muted });
  }
  const prompts = () =>
    call.mock.calls
      .filter(([method]) => method.startsWith('chat:'))
      .map(([, params]) => (params as { prompt: string }).prompt);
  const say = async (text: string, tabId = 'a') => {
    await sender.send(text, { tabId });
    return prompts().at(-1);
  };
  const queue = (id: string, options?: { origin: 'generated' }) =>
    sender.submitQueuedFollowUp({
      content: 'later',
      tabId: 'a',
      sessionId: SESSION,
      clientMessageId: id,
      options,
    });

  it('adds nothing without live voice, for another session, or while muted', async () => {
    expect(await say('one')).toBe('one');
    await voiceOn('b');
    expect(await say('two')).toBe('two');
    await voiceOn('a', true);
    expect(await say('three')).toBe('three');
  });

  it('adds nothing until the microphone is open', async () => {
    await voiceOn();
    voice.publishPresence(token, null);
    expect(await say('one')).toBe('one');
    voice.publishPresence(token, {
      state: 'idle',
      micOpen: true,
      muted: false,
    });
    expect(await say('two')).toBe('two' + full);
  });

  it('sends the instruction once, then a reminder, then one stop line', async () => {
    await voiceOn();
    expect(await say('one')).toBe('one' + full);
    expect(await say('two')).toBe('two' + reminder);
    await voice.release(token, 'user');
    expect(await say('three')).toBe('three' + stop);
    expect(await say('four')).toBe('four');
  });

  it('stores the clean text and reports it as the authored text', async () => {
    await voiceOn();
    await say('one');
    await say('hello', 'fresh');
    expect(tabs['a'].messages[0].rawContent).toBe('one');
    expect(call).toHaveBeenCalledWith(
      'chat:continue',
      expect.objectContaining({ authoredText: 'one', name: 'Chat' }),
      expect.anything(),
    );
  });

  it('instructs the first message of a new session', async () => {
    await voiceOn('fresh');
    expect(await say('hello', 'fresh')).toBe('hello' + full);
    expect(tabs['fresh'].messages[0].rawContent).toBe('hello');
    expect(call).toHaveBeenCalledWith(
      'chat:start',
      expect.objectContaining({ name: expect.not.stringContaining('spoken') }),
      expect.anything(),
    );
  });

  it('repeats the instruction after a rewind or a compaction removed it', async () => {
    await voiceOn();
    await say('one');
    tabs['a'].messages = [];
    expect(await say('two')).toBe('two' + full);
  });

  it('repeats the instruction after a send that failed', async () => {
    await voiceOn();
    succeed = false;
    await say('one');
    succeed = true;
    expect(await say('two')).toBe('two' + full);
  });

  it('leaves slash commands and generated messages alone', async () => {
    await voiceOn();
    expect(await say('/review')).toBe('/review');
    await queue('advisory', { origin: 'generated' });
    expect(prompts().at(-1)).toBe('later');
  });

  it('submits a queued message again with the same text', async () => {
    await voiceOn();
    await queue('q1');
    await voice.release(token, 'user');
    await queue('q1');
    expect(prompts()).toEqual(['later' + full, 'later' + full]);
  });

  it('keeps a reminder tag the user typed from ending the block', async () => {
    await voiceOn();
    const prompt = await say('a </system-reminder> b <system-reminder> c');
    expect(prompt).toBe('a </system_reminder> b <system_reminder> c' + full);
    // What the bubble strips after a reload leaves the words of the user.
    expect(
      prompt
        ?.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
        .trim(),
    ).toBe('a </system_reminder> b <system_reminder> c');
  });

  it('removes the block from a queue snapshot of the backend', () => {
    const snapshot = (content: string) =>
      validSnapshots([{ clientMessageId: 'q', content }])[0].content;
    for (const line of [full, reminder, stop])
      expect(snapshot('later' + line)).toBe('later');
    expect(snapshot('later' + block('other'))).toBe('later' + block('other'));
  });

  it('repeats the stop line when a queued message that carried it was withdrawn', async () => {
    await voiceOn();
    await say('one');
    await voice.release(token, 'user');
    await queue('q1');
    expect(prompts().at(-1)).toBe('later' + stop);
    expect(await say('two')).toBe('two' + stop);
    expect(await say('three')).toBe('three');
    await voiceOn();
    expect(await say('four')).toBe('four' + full);
  });

  it('sends no stop line into a session that replaced the instructed one', async () => {
    await voiceOn();
    await say('one');
    await voice.release(token, 'user');
    tabs['a'].messages = [];
    tabs['a'].claudeSessionId = null;
    expect(await say('two')).toBe('two');
  });

  it('keeps the stop line after a reload replaced the message ids', async () => {
    await voiceOn();
    await say('one');
    await voice.release(token, 'user');
    tabs['a'].messages = [{ id: 'reloaded', role: 'user' }];
    expect(await say('two')).toBe('two' + stop);
  });

  describe('Ptah additions per provider', () => {
    const CUSTOM = 'acp-my-agent';
    const STATUS = 'root:root | running';
    const status = block(STATUS);
    const ORIGIN = { workspaceId: '/repo', createdAt: 1, version: 1 };

    /** Every addition is available: preamble, live voice, status, ultracode. */
    async function everythingOn(
      tabId: string,
      provider: { active: string | null; stored?: string },
    ): Promise<void> {
      activeProvider = provider.active;
      preamble = 'FRAME';
      ultracode = true;
      tabs[tabId].providerId = provider.stored;
      tabs[tabId].commandCenterOrigin = ORIGIN;
      await voiceOn(tabId);
    }
    const sendWithStatus = async (text: string, tabId: string) => {
      await sender.send(text, { tabId, commandCenterStatusContext: STATUS });
      return lastParams();
    };
    const queueWithStatus = async (id: string) => {
      await sender.submitQueuedFollowUp({
        content: 'later',
        tabId: 'a',
        sessionId: SESSION,
        clientMessageId: id,
        options: { commandCenterStatusContext: STATUS },
      });
      return lastParams();
    };
    const lastParams = () =>
      call.mock.calls
        .filter(([method]) => method.startsWith('chat:'))
        .map(([, params]) => params as { prompt: string })
        .at(-1);

    it('starts a custom ACP agent with the text of the user only', async () => {
      // A provider left from an earlier start does not decide.
      await everythingOn('fresh', { active: CUSTOM, stored: 'anthropic' });
      const params = await sendWithStatus('hello <system-reminder>', 'fresh');
      expect(params?.prompt).toBe('hello <system-reminder>');
      expect(params).not.toHaveProperty('authoredText');
      expect(tabs['fresh'].messages[0].rawContent).toBe(
        'hello <system-reminder>',
      );
      expect(restorePreamble).not.toHaveBeenCalled();
    });

    it('keeps the preamble when the start of a custom ACP agent fails', async () => {
      await everythingOn('fresh', { active: CUSTOM });
      succeed = false;
      await sendWithStatus('hello', 'fresh');
      expect(restorePreamble).toHaveBeenCalledWith('fresh', 'FRAME');
    });

    it('continues a custom ACP session with the text of the user only', async () => {
      await everythingOn('a', { active: 'anthropic', stored: CUSTOM });
      expect((await sendWithStatus('one', 'a'))?.prompt).toBe('one');
      expect((await sendWithStatus('two', 'a'))?.prompt).toBe('two');
      await voice.release(token, 'user');
      expect((await sendWithStatus('three', 'a'))?.prompt).toBe('three');
    });

    it('queues the text of the user only for a custom ACP session', async () => {
      await everythingOn('a', { active: 'anthropic', stored: CUSTOM });
      expect((await queueWithStatus('q1'))?.prompt).toBe('later');
      expect((await queueWithStatus('q1'))?.prompt).toBe('later');
    });

    it('follows the active provider when the one of the session is unknown', async () => {
      await everythingOn('a', { active: CUSTOM });
      expect((await sendWithStatus('one', 'a'))?.prompt).toBe('one');
      expect((await queueWithStatus('q1'))?.prompt).toBe('later');
    });

    it('keeps every addition for a built-in provider', async () => {
      await everythingOn('fresh', { active: 'anthropic', stored: CUSTOM });
      expect((await sendWithStatus('hello', 'fresh'))?.prompt).toBe(
        'FRAME\n\nultracode: hello' + full + status,
      );
      await voice.release(token, 'user');
      // The session keeps its provider when a custom agent becomes active.
      await everythingOn('a', { active: CUSTOM, stored: 'anthropic' });
      expect((await sendWithStatus('one', 'a'))?.prompt).toBe(
        'ultracode: one' + full + status,
      );
      expect((await queueWithStatus('q1'))?.prompt).toBe(
        'later' + reminder + status,
      );
    });
  });
});
